// KwanEdge v2.2.1 — Turbo Google Drive Cloud Sync Engine
// Upgrades:
//  - Single-roundtrip `sync_all` syncs both isolated Paper & Replay workspaces + plans + sessions in 1 POST
//  - Fast-path `checkOnlyIfClean` + `knownRevs` skips Drive reads when idle (~1s)
//  - Bundles up to 3 new WebP chart images (`inlineImages`) directly inside trade sync POST
//  - Batch image upload & lock-free batch download (up to 5 images per POST) running non-blocking in background
//  - Automatic fallback to legacy `sync_workspace` if user hasn't updated Code.gs to v2.2.1 yet
window.KE = window.KE || {};

(() => {
  'use strict';

  const DEFAULT_CONFIG = {
    scriptUrl: '',
    token: '',
    autoSync: true,
    lastSyncAt: null,
    lastStatus: 'offline',
    knownRevs: null
  };

  let isSyncing = false;
  let isImgSyncing = false;
  let statusListener = null;
  let dataUpdatedListener = null;
  let queuedSync = null;

  // Track local dirty state (in-memory + persisted in meta so reloads preserve dirty state)
  const dirtyFlags = { paper: false, replay: false, plans: false, sessions: false };

  function onStatus(cb) { statusListener = cb; }
  function onDataUpdated(cb) { dataUpdatedListener = cb; }
  function emitStatus(state, text) { if (statusListener) statusListener(state, text); }

  async function markDirty(scope) {
    if (scope === 'paper' || scope === 'replay' || scope === 'plans' || scope === 'sessions') {
      dirtyFlags[scope] = true;
    } else {
      dirtyFlags.paper = true;
      dirtyFlags.replay = true;
    }
    try { await window.KE.DB.putMeta('sync_dirty', { ...dirtyFlags }); } catch (_) {}
  }

  async function loadDirtyFlags() {
    try {
      const saved = await window.KE.DB.getMeta('sync_dirty', null);
      if (saved) {
        dirtyFlags.paper = !!saved.paper || dirtyFlags.paper;
        dirtyFlags.replay = !!saved.replay || dirtyFlags.replay;
        dirtyFlags.plans = !!saved.plans || dirtyFlags.plans;
        dirtyFlags.sessions = !!saved.sessions || dirtyFlags.sessions;
      }
    } catch (_) {}
  }

  async function clearDirtyFlags(scopes) {
    for (const s of scopes) dirtyFlags[s] = false;
    try { await window.KE.DB.putMeta('sync_dirty', { ...dirtyFlags }); } catch (_) {}
  }

  function hasAnyDirty() {
    return dirtyFlags.paper || dirtyFlags.replay || dirtyFlags.plans || dirtyFlags.sessions;
  }

  async function getConfig() {
    const saved = await window.KE.DB.getMeta('sync_config', null);
    return { ...DEFAULT_CONFIG, ...(saved || {}) };
  }

  async function saveConfig(partial) {
    const cur = await getConfig();
    const next = { ...cur, ...(partial || {}) };
    await window.KE.DB.putMeta('sync_config', next);
    return next;
  }

  function isConfigured(cfg) {
    return !!(cfg && cfg.scriptUrl && cfg.scriptUrl.startsWith('https://') && cfg.token && cfg.token.trim().length >= 4);
  }

  async function callApi(cfg, payload, timeoutMs = 45000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(cfg.scriptUrl.trim(), {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...payload, token: cfg.token.trim() }),
        signal: ctrl.signal
      });
      const text = await resp.text();
      let data = null;
      try { data = JSON.parse(text); } catch (_) {
        throw new Error('پاسخ نامعتبر از Google Apps Script دریافت شد. مطمئن شوید Deployment روی Anyone است.');
      }
      if (!resp.ok || !data.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      return data;
    } catch (err) {
      if (err && err.name === 'AbortError') throw new Error('زمان پاسخ‌دهی Google Drive تمام شد (Timeout).');
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function ping(overrideCfg) {
    const cfg = overrideCfg || (await getConfig());
    if (!isConfigured(cfg)) throw new Error('لینک Web App یا کلید امنیتی هنوز وارد نشده است.');
    return callApi(cfg, { action: 'ping' }, 20000);
  }

  async function gatherWorkspacePayload(ws) {
    const { DB } = window.KE;
    const storeName = DB.getStoreName(ws);
    const localTrades = await DB.getAll(storeName);
    const deletedIds = await DB.getDeletedMap(ws);
    const delImgIds = await DB.getPendingDeleteImages(ws);
    const wsSettings = await DB.getMeta(`${ws}_settings`, DB.DEFAULT_SETTINGS[ws]);
    const settingsUpdatedAt = await DB.getMeta(`${ws}_settings_ts`, '');
    const sessions = await DB.getMeta('sessions', DB.DEFAULT_SESSIONS);
    const sessionsUpdatedAt = await DB.getMeta('sessions_ts', '');
    return {
      trades: localTrades,
      deletedIds,
      deleteImageIds: delImgIds,
      settings: {
        ...wsSettings,
        _sharedSessions: sessions,
        _sharedSessionsTs: sessionsUpdatedAt
      },
      settingsUpdatedAt: sessionsUpdatedAt > settingsUpdatedAt ? sessionsUpdatedAt : settingsUpdatedAt,
      _rawDelImgIds: delImgIds,
      _rawSettingsTs: settingsUpdatedAt
    };
  }

  async function applyWorkspaceResponse(ws, wsRes, rawSettingsTs, rawDelImgIds) {
    const { DB } = window.KE;
    if (rawDelImgIds && rawDelImgIds.length) await DB.clearPendingDeleteImages(ws);
    await DB.applyMergedWorkspace(ws, wsRes.trades || [], wsRes.deletedIds || {});

    if (wsRes.settings) {
      const rTs = String(wsRes.settingsUpdatedAt || '');
      if (!rawSettingsTs || rTs >= rawSettingsTs) {
        const cleanSet = { ...wsRes.settings };
        delete cleanSet._sharedSessions;
        delete cleanSet._sharedSessionsTs;
        await DB.putMeta(`${ws}_settings`, cleanSet);
        if (rTs) await DB.putMeta(`${ws}_settings_ts`, rTs);
      }
    }
  }

  async function applySharedResponse(res, plansUpdatedAt, sessionsUpdatedAt) {
    const { DB } = window.KE;
    if (Array.isArray(res.plans) && res.plans.length) {
      const pTs = String(res.plansUpdatedAt || '');
      if (!plansUpdatedAt || pTs >= plansUpdatedAt) {
        await DB.putMeta('plans', res.plans);
        if (pTs) await DB.putMeta('plans_ts', pTs);
      }
    }
    const remoteSessions = (Array.isArray(res.sessions) && res.sessions.length)
      ? res.sessions
      : (Array.isArray(res.paper?.settings?._sharedSessions) ? res.paper.settings._sharedSessions
        : (Array.isArray(res.settings?._sharedSessions) ? res.settings._sharedSessions : null));
    const remoteSessionsTs = String(
      res.sessionsUpdatedAt || res.paper?.settings?._sharedSessionsTs || res.settings?._sharedSessionsTs || ''
    );
    if (remoteSessions && remoteSessions.length) {
      if (!sessionsUpdatedAt || remoteSessionsTs >= sessionsUpdatedAt) {
        await DB.putMeta('sessions', remoteSessions);
        if (remoteSessionsTs) await DB.putMeta('sessions_ts', remoteSessionsTs);
      }
    }
  }

  // Batched Image Delta Sync (up to 5 images per POST, lock-free downloads!)
  async function syncMissingImagesBatched(cfg, wsPairs, options = {}, isTurboServer = true) {
    if (isImgSyncing || options.skipImages) return { uploadedImgs: 0, downloadedImgs: 0 };
    isImgSyncing = true;
    const { DB } = window.KE;
    let uploadedImgs = 0;
    let downloadedImgs = 0;

    try {
      const toUpload = [];
      const toDownload = [];

      for (const { ws, trades, remoteImageIds } of wsPairs) {
        const remoteSet = new Set(remoteImageIds || []);
        const localSet = await DB.getLocalImageIdsForWorkspace(ws);
        for (const tr of (trades || [])) {
          for (const ref of (tr.imageRefs || [])) {
            if (!ref || !ref.id) continue;
            if (localSet.has(ref.id) && !remoteSet.has(ref.id)) {
              toUpload.push({ workspace: ws, id: ref.id, tradeId: tr.id, tag: ref.tag || 'چارت' });
            } else if (!localSet.has(ref.id) && remoteSet.has(ref.id)) {
              toDownload.push({ workspace: ws, id: ref.id, tradeId: tr.id, tag: ref.tag || 'چارت' });
            }
          }
        }
      }

      const maxItems = options.fullImages ? 120 : 25;
      const upSlice = toUpload.slice(0, maxItems);
      const downSlice = toDownload.slice(0, maxItems);

      // Batch uploads (5 images per POST, cap ~2.5MB per batch)
      if (upSlice.length) {
        if (isTurboServer) {
          let batch = [];
          let batchChars = 0;
          const flushUp = async () => {
            if (!batch.length) return;
            try {
              const r = await callApi(cfg, { action: 'upload_images_batch', items: batch }, 45000);
              uploadedImgs += (r.uploaded || []).length;
              if (r.revs) await saveConfig({ knownRevs: r.revs });
            } catch (_) {}
            batch = [];
            batchChars = 0;
          };
          for (const it of upSlice) {
            const dataUrl = await DB.getImageDataUrl(it.id);
            if (!dataUrl) continue;
            if (batch.length >= 5 || (batch.length > 0 && batchChars + dataUrl.length > 2600000)) {
              await flushUp();
            }
            batch.push({ workspace: it.workspace, id: it.id, dataUrl });
            batchChars += dataUrl.length;
          }
          await flushUp();
        } else {
          for (const it of upSlice) {
            const dataUrl = await DB.getImageDataUrl(it.id);
            if (!dataUrl) continue;
            try {
              await callApi(cfg, { action: 'upload_image', workspace: it.workspace, id: it.id, dataUrl }, 35000);
              uploadedImgs++;
            } catch (_) {}
          }
        }
      }

      // Batch downloads (5 images per lock-free POST!)
      if (downSlice.length) {
        if (isTurboServer) {
          for (let i = 0; i < downSlice.length; i += 5) {
            const chunk = downSlice.slice(i, i + 5);
            try {
              const r = await callApi(cfg, {
                action: 'get_images_batch',
                items: chunk.map((x) => ({ workspace: x.workspace, id: x.id }))
              }, 45000);
              for (const im of (r.images || [])) {
                const meta = chunk.find((c) => c.id === im.id) || { tradeId: '', tag: 'چارت', workspace: im.workspace };
                if (im.dataUrl) {
                  await DB.saveImageRecord({
                    id: im.id,
                    tradeId: meta.tradeId,
                    workspace: meta.workspace,
                    tag: meta.tag,
                    dataUrl: im.dataUrl,
                    createdAt: new Date().toISOString()
                  });
                  downloadedImgs++;
                }
              }
            } catch (_) {}
          }
        } else {
          for (const it of downSlice) {
            try {
              const imgRes = await callApi(cfg, { action: 'get_image', workspace: it.workspace, id: it.id }, 35000);
              if (imgRes && imgRes.dataUrl) {
                await DB.saveImageRecord({
                  id: it.id, tradeId: it.tradeId, workspace: it.workspace,
                  tag: it.tag, dataUrl: imgRes.dataUrl, createdAt: new Date().toISOString()
                });
                downloadedImgs++;
              }
            } catch (_) {}
          }
        }
        if (downloadedImgs > 0 && dataUpdatedListener) {
          dataUpdatedListener({ imagesDownloaded: downloadedImgs });
        }
      }
    } finally {
      isImgSyncing = false;
    }
    return { uploadedImgs, downloadedImgs };
  }

  // Legacy fallback if user hasn't redeployed Code.gs to v2.2.1 yet
  async function syncAllLegacy(cfg, targetList, options) {
    const { DB } = window.KE;
    const plans = await DB.getMeta('plans', DB.DEFAULT_PLANS);
    const plansUpdatedAt = await DB.getMeta('plans_ts', '');
    const sessions = await DB.getMeta('sessions', DB.DEFAULT_SESSIONS);
    const sessionsUpdatedAt = await DB.getMeta('sessions_ts', '');
    const wsPairs = [];
    const summary = {};

    for (const ws of targetList) {
      const p = await gatherWorkspacePayload(ws);
      const res = await callApi(cfg, {
        action: 'sync_workspace',
        workspace: ws,
        trades: p.trades,
        deletedIds: p.deletedIds,
        deleteImageIds: p.deleteImageIds,
        settings: p.settings,
        settingsUpdatedAt: p.settingsUpdatedAt,
        plans, plansUpdatedAt, sessions, sessionsUpdatedAt
      });
      await applyWorkspaceResponse(ws, res, p._rawSettingsTs, p._rawDelImgIds);
      await applySharedResponse(res, plansUpdatedAt, sessionsUpdatedAt);
      wsPairs.push({ ws, trades: res.trades || [], remoteImageIds: res.remoteImageIds || [] });
      summary[ws] = { tradesCount: (res.trades || []).length };
    }

    await clearDirtyFlags([...targetList, 'plans', 'sessions']);
    const imgRes = await syncMissingImagesBatched(cfg, wsPairs, options, false);
    return { ok: true, turbo: false, summary, uploadedImgs: imgRes.uploadedImgs, downloadedImgs: imgRes.downloadedImgs };
  }

  async function uploadSingleImage(ws, imgRec) {
    const cfg = await getConfig();
    if (!isConfigured(cfg) || !cfg.autoSync || !imgRec?.id || !imgRec?.dataUrl) return false;
    try {
      const r = await callApi(cfg, { action: 'upload_image', workspace: ws, id: imgRec.id, dataUrl: imgRec.dataUrl }, 35000);
      if (r.revs) await saveConfig({ knownRevs: r.revs });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function syncAll(options = {}) {
    if (isSyncing) {
      queuedSync = options;
      return { skipped: true };
    }
    const cfg = await getConfig();
    if (!isConfigured(cfg)) {
      emitStatus('offline', 'آفلاین');
      return { ok: false, offline: true };
    }
    if (!options.force && !cfg.autoSync) {
      return { skipped: true };
    }

    await loadDirtyFlags();
    isSyncing = true;
    emitStatus('syncing', 'همگام‌سازی...');

    try {
      const { DB } = window.KE;
      const targetList = options.workspace ? [options.workspace] : ['paper', 'replay'];
      const inlineImages = Array.isArray(options.inlineImages) ? options.inlineImages.slice(0, 3) : [];
      const localClean = !hasAnyDirty() && !inlineImages.length && !options.fullImages;

      // Fast-path check when no local edits exist & we know server revs (runs in ~1s without touching Drive!)
      if (localClean && cfg.knownRevs && !options.workspace) {
        try {
          const quick = await callApi(cfg, {
            action: 'sync_all',
            checkOnlyIfClean: true,
            knownRevs: cfg.knownRevs
          }, 20000);
          if (quick && quick.unchanged) {
            const nowIso = new Date().toISOString();
            await saveConfig({ lastSyncAt: nowIso, lastStatus: 'ok', lastError: '', knownRevs: quick.revs || cfg.knownRevs });
            const hm = new Date(nowIso).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
            emitStatus('ok', `همگام ✓ ${hm}`);
            return { ok: true, unchanged: true, turbo: true, uploadedImgs: 0, downloadedImgs: 0, lastSyncAt: nowIso };
          }
        } catch (err) {
          // If old server doesn't know `sync_all`, fall through to legacy path below
          if (!String(err?.message || '').includes('Unknown action')) throw err;
        }
      }

      const plans = await DB.getMeta('plans', DB.DEFAULT_PLANS);
      const plansUpdatedAt = await DB.getMeta('plans_ts', '');
      const sessions = await DB.getMeta('sessions', DB.DEFAULT_SESSIONS);
      const sessionsUpdatedAt = await DB.getMeta('sessions_ts', '');

      const reqBody = {
        action: 'sync_all',
        plans, plansUpdatedAt,
        sessions, sessionsUpdatedAt,
        inlineImages
      };
      const gathered = {};
      for (const ws of targetList) {
        gathered[ws] = await gatherWorkspacePayload(ws);
        reqBody[ws] = {
          trades: gathered[ws].trades,
          deletedIds: gathered[ws].deletedIds,
          deleteImageIds: gathered[ws].deleteImageIds,
          settings: gathered[ws].settings,
          settingsUpdatedAt: gathered[ws].settingsUpdatedAt
        };
      }

      let res = null;
      let usedTurbo = true;
      try {
        res = await callApi(cfg, reqBody, 45000);
      } catch (err) {
        if (String(err?.message || '').includes('Unknown action')) {
          usedTurbo = false;
          const legacyRes = await syncAllLegacy(cfg, targetList, options);
          const nowIso = new Date().toISOString();
          await saveConfig({ lastSyncAt: nowIso, lastStatus: 'ok', lastError: '' });
          const hm = new Date(nowIso).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
          emitStatus('ok', `همگام ✓ ${hm}`);
          return { ...legacyRes, lastSyncAt: nowIso };
        }
        throw err;
      }

      const wsPairs = [];
      const summary = {};
      let inlineCount = 0;

      for (const ws of targetList) {
        if (!res[ws]) continue;
        await applyWorkspaceResponse(ws, res[ws], gathered[ws]._rawSettingsTs, gathered[ws]._rawDelImgIds);
        wsPairs.push({ ws, trades: res[ws].trades || [], remoteImageIds: res[ws].remoteImageIds || [] });
        summary[ws] = { tradesCount: (res[ws].trades || []).length };
        inlineCount += (res[ws].inlineUploaded || []).length;
      }
      await applySharedResponse(res, plansUpdatedAt, sessionsUpdatedAt);
      await clearDirtyFlags([...targetList, 'plans', 'sessions']);

      const nowIso = new Date().toISOString();
      await saveConfig({ lastSyncAt: nowIso, lastStatus: 'ok', lastError: '', knownRevs: res.revs || cfg.knownRevs });

      // Notify UI immediately with merged trades BEFORE background image batches!
      if (dataUpdatedListener) dataUpdatedListener({ tradesMerged: true });

      // Run remaining missing image delta sync:
      // - If fullImages/manual button clicked, await it so user gets exact counts
      // - If background/autoSync, run non-blocking so badge turns green right away!
      let uploadedImgs = inlineCount;
      let downloadedImgs = 0;
      if (!options.skipImages) {
        if (options.fullImages || options.awaitImages) {
          emitStatus('syncing', 'همگام‌سازی چارت‌ها...');
          const imgRes = await syncMissingImagesBatched(cfg, wsPairs, options, usedTurbo);
          uploadedImgs += imgRes.uploadedImgs;
          downloadedImgs += imgRes.downloadedImgs;
        } else {
          syncMissingImagesBatched(cfg, wsPairs, options, usedTurbo).catch(() => {});
        }
      }

      const hm = new Date(nowIso).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
      emitStatus('ok', `همگام ✓ ${hm}`);
      return { ok: true, turbo: usedTurbo, summary, uploadedImgs, downloadedImgs, lastSyncAt: nowIso };
    } catch (err) {
      const msg = err?.message || String(err);
      await saveConfig({ lastStatus: 'error', lastError: msg });
      emitStatus('error', 'خطای سینک');
      return { ok: false, error: msg };
    } finally {
      isSyncing = false;
      if (queuedSync) {
        const nextOpts = queuedSync;
        queuedSync = null;
        setTimeout(() => { syncAll(nextOpts).catch(() => {}); }, 250);
      }
    }
  }

  let debounceTimer = null;
  function scheduleAutoSync(ws, delayMs = 650, extraOptions = {}) {
    markDirty(ws || 'all');
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      syncAll({ workspace: ws, force: false, ...extraOptions }).catch(() => {});
    }, delayMs);
  }

  window.KE.Sync = {
    getConfig, saveConfig, isConfigured, onStatus, onDataUpdated, markDirty,
    ping, syncAll, uploadSingleImage, scheduleAutoSync
  };
})();
