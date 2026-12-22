/**
 * KwanEdge Cloud Sync Backend — Google Apps Script (Single-User Personal Edition)
 * Version: 2.1.0
 *
 * IMPORTANT: Create this as a SEPARATE Apps Script project (do NOT paste inside KwanPlanner)
 * so both apps stay cleanly isolated, easier to debug, and independently deployable.
 *
 * Google Drive folder layout created automatically in your Drive root:
 *   KwanEdge_Cloud/
 *     ├── paper_trades.json     (Paper Trading — Live Market, isolated DB)
 *     ├── replay_trades.json    (Replay Trading — Backtest, isolated DB)
 *     ├── plans_shared.json     (Shared 5 Plans + Playbook checklists)
 *     └── charts/
 *         ├── paper/            (WebP/JPEG chart images for Paper trades)
 *         └── replay/           (WebP/JPEG chart images for Replay trades)
 *
 * Setup steps:
 *   1. Go to https://script.google.com -> New Project -> Name it "KwanEdge_Sync"
 *   2. Replace Code.gs contents with this file.
 *   3. Change SECRET_TOKEN below to your own strong personal password/token.
 *   4. Click Deploy -> New deployment -> Select type: Web app
 *      - Execute as: Me
 *      - Who has access: Anyone
 *   5. Copy the Web App URL (https://script.google.com/macros/s/.../exec)
 *      and paste it + your SECRET_TOKEN into KwanEdge Extension & PWA Settings.
 */

const SECRET_TOKEN = 'CHANGE_THIS_TO_YOUR_STRONG_SECRET_TOKEN';
const APP_VERSION = '2.1.0';
const ROOT_FOLDER_NAME = 'KwanEdge_Cloud';
const CHARTS_FOLDER_NAME = 'charts';

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function isTokenValid(token) {
  if (!SECRET_TOKEN || SECRET_TOKEN === 'CHANGE_THIS_TO_YOUR_STRONG_SECRET_TOKEN') {
    return false;
  }
  const a = String(token || '').trim();
  const b = String(SECRET_TOKEN).trim();
  if (!a || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getOrCreateFolder(parent, name) {
  const it = parent.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent.createFolder(name);
}

function getFolders() {
  const root = getOrCreateFolder(DriveApp.getRootFolder(), ROOT_FOLDER_NAME);
  const charts = getOrCreateFolder(root, CHARTS_FOLDER_NAME);
  const paperCharts = getOrCreateFolder(charts, 'paper');
  const replayCharts = getOrCreateFolder(charts, 'replay');
  return { root, charts, paperCharts, replayCharts };
}

function getWorkspaceFileName(ws) {
  return ws === 'replay' ? 'replay_trades.json' : 'paper_trades.json';
}

function getChartFolder(folders, ws) {
  return ws === 'replay' ? folders.replayCharts : folders.paperCharts;
}

function readJsonFile(folder, filename, fallback) {
  const it = folder.getFilesByName(filename);
  if (!it.hasNext()) return fallback;
  try {
    const txt = it.next().getBlob().getDataAsString('UTF-8');
    return JSON.parse(txt);
  } catch (err) {
    return fallback;
  }
}

function writeJsonFile(folder, filename, data) {
  const txt = JSON.stringify(data);
  const it = folder.getFilesByName(filename);
  if (it.hasNext()) {
    const file = it.next();
    file.setContent(txt);
    // Keep Drive clean if duplicate files ever appeared
    while (it.hasNext()) {
      try { it.next().setTrashed(true); } catch (_) {}
    }
    return file.getId();
  }
  const file = folder.createFile(filename, txt, MimeType.PLAIN_TEXT);
  return file.getId();
}

function listChartIds(folder) {
  const ids = [];
  const it = folder.getFiles();
  while (it.hasNext()) {
    const f = it.next();
    const nm = f.getName();
    ids.push(nm.replace(/\.(webp|jpg|jpeg|png)$/i, ''));
  }
  return ids;
}

function sanitizeImageId(id) {
  return String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
}

function findChartFileById(folder, rawId) {
  const safeId = sanitizeImageId(rawId);
  if (!safeId) return null;
  for (const ext of ['.webp', '.jpg', '.jpeg', '.png']) {
    const it = folder.getFilesByName(safeId + ext);
    if (it.hasNext()) return it.next();
  }
  return null;
}

function dataUrlToBlob(dataUrl, safeId) {
  const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
  if (!m) throw new Error('Invalid image DataURL format');
  const mime = m[1];
  const b64 = m[2];
  const ext = mime.includes('webp') ? '.webp' : (mime.includes('png') ? '.png' : '.jpg');
  const bytes = Utilities.base64Decode(b64);
  return Utilities.newBlob(bytes, mime, safeId + ext);
}

// Merge remote and local trades by updatedAt (Last-Write-Wins) + deletedIds tombstones
function mergeTradesAndDeletions(remoteData, incomingTrades, incomingDeletedIds) {
  const nowIso = new Date().toISOString();
  const mergedDeleted = Object.assign({}, remoteData.deletedIds || {});
  const incDel = incomingDeletedIds || {};
  for (const id in incDel) {
    if (!Object.prototype.hasOwnProperty.call(incDel, id)) continue;
    const t = incDel[id];
    if (!mergedDeleted[id] || String(t) > String(mergedDeleted[id])) {
      mergedDeleted[id] = t;
    }
  }

  const map = new Map();
  for (const tr of (remoteData.trades || [])) {
    if (tr && tr.id) map.set(tr.id, tr);
  }
  for (const tr of (incomingTrades || [])) {
    if (!tr || !tr.id) continue;
    const existing = map.get(tr.id);
    if (!existing) {
      map.set(tr.id, tr);
    } else {
      const tNew = String(tr.updatedAt || tr.createdAt || '');
      const tOld = String(existing.updatedAt || existing.createdAt || '');
      if (tNew >= tOld) map.set(tr.id, tr);
    }
  }

  // Apply tombstones: remove trade if deletedAt >= trade.updatedAt
  const finalTrades = [];
  map.forEach((tr, id) => {
    const delAt = mergedDeleted[id];
    const updAt = String(tr.updatedAt || tr.createdAt || '');
    if (delAt && String(delAt) >= updAt) {
      return; // stay deleted
    }
    finalTrades.push(tr);
  });

  // Sort newest first by date/entryTime
  finalTrades.sort((a, b) => {
    const ka = String(a.date || '') + ' ' + String(a.entryTime || a.createdAt || '');
    const kb = String(b.date || '') + ' ' + String(b.entryTime || b.createdAt || '');
    return kb.localeCompare(ka);
  });

  return {
    trades: finalTrades,
    deletedIds: mergedDeleted,
    updatedAt: nowIso
  };
}

function doGet(e) {
  return jsonOut({
    ok: true,
    service: 'KwanEdge Cloud Sync',
    version: APP_VERSION,
    message: 'Endpoint is live. Use POST with your SECRET_TOKEN.'
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut({ ok: false, error: 'Empty request body.' });
    }

    const req = JSON.parse(e.postData.contents);
    if (!isTokenValid(req.token)) {
      const msg = (SECRET_TOKEN === 'CHANGE_THIS_TO_YOUR_STRONG_SECRET_TOKEN')
        ? 'Please replace SECRET_TOKEN in Code.gs before deploying.'
        : 'Unauthorized: invalid secret token.';
      return jsonOut({ ok: false, error: msg });
    }

    const action = String(req.action || '');

    // Read-only fast health check (no lock needed)
    if (action === 'ping') {
      const folders = getFolders();
      const paper = readJsonFile(folders.root, 'paper_trades.json', { trades: [], updatedAt: null });
      const replay = readJsonFile(folders.root, 'replay_trades.json', { trades: [], updatedAt: null });
      return jsonOut({
        ok: true,
        version: APP_VERSION,
        serverTime: new Date().toISOString(),
        folderName: ROOT_FOLDER_NAME,
        counts: {
          paper: (paper.trades || []).length,
          replay: (replay.trades || []).length
        }
      });
    }

    lock.waitLock(25000);
    const folders = getFolders();

    if (action === 'sync_workspace') {
      const ws = req.workspace === 'replay' ? 'replay' : 'paper';
      const filename = getWorkspaceFileName(ws);
      const remoteData = readJsonFile(folders.root, filename, {
        workspace: ws, trades: [], deletedIds: {}, settings: null, updatedAt: null
      });

      const merged = mergeTradesAndDeletions(
        remoteData,
        Array.isArray(req.trades) ? req.trades : [],
        req.deletedIds || {}
      );

      let mergedSettings = remoteData.settings || null;
      if (req.settings) {
        const sNew = String(req.settingsUpdatedAt || '');
        const sOld = String(remoteData.settingsUpdatedAt || '');
        if (!mergedSettings || sNew >= sOld) {
          mergedSettings = req.settings;
        }
      }

      const payloadToSave = {
        app: 'KwanEdge',
        version: APP_VERSION,
        workspace: ws,
        trades: merged.trades,
        deletedIds: merged.deletedIds,
        settings: mergedSettings,
        settingsUpdatedAt: req.settingsUpdatedAt || remoteData.settingsUpdatedAt || merged.updatedAt,
        updatedAt: merged.updatedAt
      };
      writeJsonFile(folders.root, filename, payloadToSave);

      // Shared plans sync (Last-Write-Wins on plansUpdatedAt)
      let sharedPlans = readJsonFile(folders.root, 'plans_shared.json', null);
      if (Array.isArray(req.plans) && req.plans.length) {
        const pNew = String(req.plansUpdatedAt || '');
        const pOld = String((sharedPlans && sharedPlans.updatedAt) || '');
        if (!sharedPlans || pNew >= pOld) {
          sharedPlans = { plans: req.plans, updatedAt: pNew || merged.updatedAt };
          writeJsonFile(folders.root, 'plans_shared.json', sharedPlans);
        }
      }

      const chartFolder = getChartFolder(folders, ws);
      const remoteImageIds = listChartIds(chartFolder);

      // Delete chart files belonging to tombstoned trades if requested
      if (Array.isArray(req.deleteImageIds)) {
        for (const imgId of req.deleteImageIds) {
          const f = findChartFileById(chartFolder, imgId);
          if (f) { try { f.setTrashed(true); } catch (_) {} }
        }
      }

      return jsonOut({
        ok: true,
        workspace: ws,
        version: APP_VERSION,
        trades: payloadToSave.trades,
        deletedIds: payloadToSave.deletedIds,
        settings: payloadToSave.settings,
        settingsUpdatedAt: payloadToSave.settingsUpdatedAt,
        plans: sharedPlans ? sharedPlans.plans : null,
        plansUpdatedAt: sharedPlans ? sharedPlans.updatedAt : null,
        remoteImageIds: remoteImageIds,
        serverTime: merged.updatedAt
      });
    }

    if (action === 'upload_image') {
      const ws = req.workspace === 'replay' ? 'replay' : 'paper';
      const safeId = sanitizeImageId(req.id);
      if (!safeId || !req.dataUrl) {
        return jsonOut({ ok: false, error: 'Missing image id or dataUrl.' });
      }
      const chartFolder = getChartFolder(folders, ws);
      // Remove older copy with same id before saving updated annotation/image
      const existing = findChartFileById(chartFolder, safeId);
      if (existing) {
        try { existing.setTrashed(true); } catch (_) {}
      }
      const blob = dataUrlToBlob(req.dataUrl, safeId);
      const created = chartFolder.createFile(blob);
      return jsonOut({ ok: true, id: safeId, fileId: created.getId(), workspace: ws });
    }

    if (action === 'get_image') {
      const ws = req.workspace === 'replay' ? 'replay' : 'paper';
      const chartFolder = getChartFolder(folders, ws);
      const f = findChartFileById(chartFolder, req.id);
      if (!f) return jsonOut({ ok: false, notFound: true, error: 'Image not found.' });
      const blob = f.getBlob();
      const mime = blob.getContentType() || 'image/webp';
      const b64 = Utilities.base64Encode(blob.getBytes());
      return jsonOut({ ok: true, id: sanitizeImageId(req.id), dataUrl: 'data:' + mime + ';base64,' + b64 });
    }

    return jsonOut({ ok: false, error: 'Unknown action: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}
