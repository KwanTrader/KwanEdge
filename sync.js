// KwanEdge v2.1.0 — Google Drive Cloud Sync Engine (Single-User Apps Script Backend)
// Uses Content-Type: text/plain;charset=utf-8 to avoid CORS OPTIONS preflight errors on Apps Script Web Apps.
// Paper Trading & Replay Trading remain strictly isolated in separate JSON files & chart folders.
window.KE = window.KE || {};

(() => {
  'use strict';

  const DEFAULT_CONFIG = {
    scriptUrl: '',
    token: '',
    autoSync: true,
    lastSyncAt: null,
    lastStatus: 'offline' // 'offline' | 'ok' | 'syncing' | 'error'
  };

  let isSyncing = false;
  let statusListener = null;

  function onStatus(cb) { statusListener = cb; }
  function emitStatus(state, text) {
    if (statusListener) statusListener(state, text);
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

  async function syncWorkspace(ws, cfg, options = {}) {
    const { DB } = window.KE;
    const storeName = DB.getStoreName(ws);
    const localTrades = await DB.getAll(storeName);
    const deletedIds = await DB.getDeletedMap(ws);
    const delImgIds = await DB.getPendingDeleteImages(ws);
    const wsSettings = await DB.getMeta(`${ws}_settings`, DB.DEFAULT_SETTINGS[ws]);
    const settingsUpdatedAt = await DB.getMeta(`${ws}_settings_ts`, '');
    const plans = await DB.getMeta('plans', DB.DEFAULT_PLANS);
    const plansUpdatedAt = await DB.getMeta('plans_ts', '');
    const sessions = await DB.getMeta('sessions', DB.DEFAULT_SESSIONS);
    const sessionsUpdatedAt = await DB.getMeta('sessions_ts', '');

    // Mirror sessions inside settings payload as backwards-compatible fallback for v2.1 Code.gs deployments
    const settingsPayload = {
      ...wsSettings,
      _sharedSessions: sessions,
      _sharedSessionsTs: sessionsUpdatedAt
    };

    const res = await callApi(cfg, {
      action: 'sync_workspace',
      workspace: ws,
      trades: localTrades,
      deletedIds,
      deleteImageIds: delImgIds,
      settings: settingsPayload,
      settingsUpdatedAt: sessionsUpdatedAt > settingsUpdatedAt ? sessionsUpdatedAt : settingsUpdatedAt,
      plans,
      plansUpdatedAt,
      sessions,
      sessionsUpdatedAt
    });

    if (delImgIds.length) await DB.clearPendingDeleteImages(ws);

    // Apply merged workspace records locally
    await DB.applyMergedWorkspace(ws, res.trades || [], res.deletedIds || {});

    if (res.settings) {
      const rTs = String(res.settingsUpdatedAt || '');
      if (!settingsUpdatedAt || rTs >= settingsUpdatedAt) {
        const cleanSet = { ...res.settings };
        delete cleanSet._sharedSessions;
        delete cleanSet._sharedSessionsTs;
        await DB.putMeta(`${ws}_settings`, cleanSet);
        if (rTs) await DB.putMeta(`${ws}_settings_ts`, rTs);
      }
    }
    if (Array.isArray(res.plans) && res.plans.length) {
      const pTs = String(res.plansUpdatedAt || '');
      if (!plansUpdatedAt || pTs >= plansUpdatedAt) {
        await DB.putMeta('plans', res.plans);
        if (pTs) await DB.putMeta('plans_ts', pTs);
      }
    }
    const remoteSessions = (Array.isArray(res.sessions) && res.sessions.length)
      ? res.sessions
      : (Array.isArray(res.settings?._sharedSessions) && res.settings._sharedSessions.length ? res.settings._sharedSessions : null);
    const remoteSessionsTs = String(res.sessionsUpdatedAt || res.settings?._sharedSessionsTs || '');
    if (remoteSessions) {
      if (!sessionsUpdatedAt || remoteSessionsTs >= sessionsUpdatedAt) {
        await DB.putMeta('sessions', remoteSessions);
        if (remoteSessionsTs) await DB.putMeta('sessions_ts', remoteSessionsTs);
      }
    }

    // Delta Image Sync (only upload/download images that are missing on the other side!)
    let uploadedImgs = 0;
    let downloadedImgs = 0;
    if (!options.skipImages) {
      const remoteSet = new Set(res.remoteImageIds || []);
      const localMap = await DB.getLocalImageIdsForWorkspace(ws);
      const neededIds = [];
      for (const tr of (res.trades || [])) {
        for (const ref of (tr.imageRefs || [])) {
          if (ref && ref.id) neededIds.push({ id: ref.id, tradeId: tr.id, tag: ref.tag || 'چارت' });
        }
      }

      // Upload missing local images (max 15 per sync batch to stay well under Apps Script runtime)
      let upBudget = options.fullImages ? 100 : 15;
      for (const item of neededIds) {
        if (upBudget <= 0) break;
        if (localMap.has(item.id) && !remoteSet.has(item.id)) {
          const dataUrl = await DB.getImageDataUrl(item.id);
          if (dataUrl) {
            await callApi(cfg, { action: 'upload_image', workspace: ws, id: item.id, dataUrl }, 35000);
            uploadedImgs++;
            upBudget--;
          }
        }
      }

      // Download missing remote images (max 15 per sync batch)
      let downBudget = options.fullImages ? 100 : 15;
      for (const item of neededIds) {
        if (downBudget <= 0) break;
        if (!localMap.has(item.id) && remoteSet.has(item.id)) {
          try {
            const imgRes = await callApi(cfg, { action: 'get_image', workspace: ws, id: item.id }, 35000);
            if (imgRes && imgRes.dataUrl) {
              await DB.saveImageRecord({
                id: item.id,
                tradeId: item.tradeId,
                workspace: ws,
                tag: item.tag,
                dataUrl: imgRes.dataUrl,
                createdAt: new Date().toISOString()
              });
              downloadedImgs++;
              downBudget--;
            }
          } catch (_) {}
        }
      }
    }

    return {
      tradesCount: (res.trades || []).length,
      uploadedImgs,
      downloadedImgs,
      serverTime: res.serverTime
    };
  }

  async function uploadSingleImage(ws, imgRec) {
    const cfg = await getConfig();
    if (!isConfigured(cfg) || !cfg.autoSync || !imgRec?.id || !imgRec?.dataUrl) return false;
    try {
      await callApi(cfg, { action: 'upload_image', workspace: ws, id: imgRec.id, dataUrl: imgRec.dataUrl }, 35000);
      return true;
    } catch (_) {
      return false;
    }
  }

  async function syncAll(options = {}) {
    if (isSyncing) return { skipped: true };
    const cfg = await getConfig();
    if (!isConfigured(cfg)) {
      emitStatus('offline', 'آفلاین');
      return { ok: false, offline: true };
    }
    if (!options.force && !cfg.autoSync) {
      return { skipped: true };
    }

    isSyncing = true;
    emitStatus('syncing', 'در حال همگام‌سازی...');
    try {
      const targetList = options.workspace ? [options.workspace] : ['paper', 'replay'];
      let totalUp = 0, totalDown = 0;
      const summary = {};
      for (const ws of targetList) {
        const r = await syncWorkspace(ws, cfg, options);
        summary[ws] = r;
        totalUp += r.uploadedImgs;
        totalDown += r.downloadedImgs;
      }
      const nowIso = new Date().toISOString();
      await saveConfig({ lastSyncAt: nowIso, lastStatus: 'ok', lastError: '' });
      const hm = new Date(nowIso).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' });
      emitStatus('ok', `همگام ✓ ${hm}`);
      return { ok: true, summary, uploadedImgs: totalUp, downloadedImgs: totalDown, lastSyncAt: nowIso };
    } catch (err) {
      const msg = err?.message || String(err);
      await saveConfig({ lastStatus: 'error', lastError: msg });
      emitStatus('error', 'خطای سینک');
      return { ok: false, error: msg };
    } finally {
      isSyncing = false;
    }
  }

  let debounceTimer = null;
  function scheduleAutoSync(ws, delayMs = 900) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      syncAll({ workspace: ws, force: false }).catch(() => {});
    }, delayMs);
  }

  window.KE.Sync = {
    getConfig, saveConfig, isConfigured, onStatus,
    ping, syncAll, uploadSingleImage, scheduleAutoSync
  };
})();
