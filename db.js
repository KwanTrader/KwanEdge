// KwanEdge v2.0 — IndexedDB v2 Storage & Migration Layer
window.KE = window.KE || {};

(() => {
  'use strict';

  const DB_NAME = 'KwanEdgeDB';
  const APP_VERSION = '2.2.0';
  const DB_VERSION = 2;

  const DEFAULT_PLANS = [
    {
      id: 'plan-fvg-ob', name: 'FVG/OB Confirm', color: '#10B981',
      desc: 'تأییدیه در ناحیه همپوشانی FVG و Order Block',
      checklist: ['هم‌جهت با بایاس تایم‌فریم بالا (HTF)', 'سوئیپ نقدینگی قبل از ورود', 'داخل کیل‌زون معتبر', 'تأییدیه چرخش ساختار (MSS/CISD)']
    },
    {
      id: 'plan-double-ob', name: 'Double OB Confirm', color: '#38BDF8',
      desc: 'ساختار دو اردر بلاک پشت‌سرهم با تأییدیه',
      checklist: ['هم‌جهت با بایاس تایم‌فریم بالا (HTF)', 'تشکیل دو OB تمیز و معتبر', 'داخل کیل‌زون معتبر', 'عدم وجود خبر قرمز نزدیک ورود']
    },
    {
      id: 'plan-mss-fvg', name: 'MSS in FVG', color: '#A78BFA',
      desc: 'شکست ساختار (MSS) داخل محدوده FVG',
      checklist: ['واکنش دقیق به FVG تایم بالاتر', 'شکست ساختار همراه با جابه‌جایی (Displacement)', 'داخل کیل‌زون معتبر', 'ریسک‌به‌ریوارد هدف حداقل 2R']
    },
    {
      id: 'plan-mit-25', name: 'Mitigation in 25%', color: '#F59E0B',
      desc: 'میتیگیشن در تراز ۲۵ درصد ناحیه مرجع',
      checklist: ['ناحیه مرجع معتبر و دست‌نخورده', 'برگشت دقیق به تراز ۲۵٪', 'داخل کیل‌زون معتبر', 'تأییدیه کندلی یا مومنتوم']
    },
    {
      id: 'plan-mit-ob', name: 'Mitigation OB Confirm', color: '#F43F5E',
      desc: 'میتیگیشن روی Order Block همراه با تأییدیه',
      checklist: ['هم‌جهت با بایاس تایم‌فریم بالا (HTF)', 'تست دقیق بدنه یا ۵۰٪ اردر بلاک', 'داخل کیل‌زون معتبر', 'تأییدیه ورود بدون عجله']
    }
  ];

  const DEFAULT_SESSIONS = [
    { id: 'sess-morning', name: 'سشن صبح', start: '09:30', end: '12:00', color: '#10B981' },
    { id: 'sess-macro-1', name: 'ماکرو تایم ۱', start: '09:50', end: '10:10', color: '#F59E0B' },
    { id: 'sess-macro-2', name: 'ماکرو تایم ۲', start: '10:50', end: '11:10', color: '#38BDF8' }
  ];

  const DEFAULT_SETTINGS = {
    paper: { startingBalance: 20000, defaultSymbol: 'MNQH2027', defaultCommission: 0, notes: 'معاملات پیپر تریدینگ روی بازار زنده (لایو)' },
    replay: { startingBalance: 20000, defaultSymbol: 'MNQH2027', defaultCommission: 0, notes: 'معاملات ریپلی تریدینگ و بک‌تست روی گذشته چارت' }
  };

  let db = null;
  const imgCache = new Map(); // id -> dataUrl

  function openDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('paper_trades')) d.createObjectStore('paper_trades', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('replay_trades')) d.createObjectStore('replay_trades', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('trade_images')) {
          const is = d.createObjectStore('trade_images', { keyPath: 'id' });
          is.createIndex('tradeId', 'tradeId', { unique: false });
        }
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'key' });
      };
      req.onsuccess = () => { db = req.result; db.onversionchange = () => { try { db.close(); } catch (_) {} }; resolve(db); };
      req.onerror = () => reject(req.error);
    });
  }

  function getStoreName(ws) { return ws === 'replay' ? 'replay_trades' : 'paper_trades'; }

  function getAll(storeName) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  function getOne(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  function putOne(storeName, obj) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(obj);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  function deleteOne(storeName, key) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async function getMeta(key, fallback) {
    const res = await getOne('meta', key);
    return res ? res.value : fallback;
  }

  async function putMeta(key, value) {
    return putOne('meta', { key, value });
  }

  // Seamless v1 -> v2 migration: moves inline `chartImage` into `trade_images` store
  async function migrateV1ToV2() {
    let migrated = 0;
    for (const storeName of ['paper_trades', 'replay_trades']) {
      const list = await getAll(storeName);
      const targets = list.filter((t) => t && t.chartImage && typeof t.chartImage === 'string' && t.chartImage.length > 50);
      if (!targets.length) continue;

      await new Promise((resolve, reject) => {
        const tx = db.transaction([storeName, 'trade_images'], 'readwrite');
        const ts = tx.objectStore(storeName);
        const is = tx.objectStore('trade_images');
        for (const tr of targets) {
          const imgId = `img_${tr.id}_0`;
          is.put({
            id: imgId,
            tradeId: tr.id,
            workspace: storeName === 'replay_trades' ? 'replay' : 'paper',
            tag: 'چارت ورود (LTF)',
            dataUrl: tr.chartImage,
            createdAt: tr.createdAt || new Date().toISOString()
          });
          const next = { ...tr };
          delete next.chartImage;
          next.imageRefs = [{ id: imgId, tag: 'چارت ورود (LTF)' }];
          ts.put(next);
          migrated++;
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    return migrated;
  }

  async function getImageDataUrl(imgId) {
    if (!imgId) return '';
    if (imgCache.has(imgId)) return imgCache.get(imgId);
    const rec = await getOne('trade_images', imgId);
    const dataUrl = rec?.dataUrl || '';
    if (dataUrl) imgCache.set(imgId, dataUrl);
    return dataUrl;
  }

  async function getImagesForTrade(trade) {
    if (!trade) return [];
    const refs = Array.isArray(trade.imageRefs) ? trade.imageRefs : [];
    const out = [];
    for (const ref of refs) {
      const dataUrl = await getImageDataUrl(ref.id);
      if (dataUrl) out.push({ id: ref.id, tag: ref.tag || 'چارت', dataUrl });
    }
    return out;
  }

  async function saveImageRecord(imgRec) {
    await putOne('trade_images', imgRec);
    if (imgRec.dataUrl) imgCache.set(imgRec.id, imgRec.dataUrl);
  }

  async function saveTradeWithImages(ws, trade, imagesList) {
    const storeName = getStoreName(ws);
    const prev = await getOne(storeName, trade.id);
    const prevIds = new Set((prev?.imageRefs || []).map((r) => r.id));

    const nextRefs = [];
    const toPutImgs = [];
    const keepIds = new Set();

    for (let i = 0; i < (imagesList || []).length; i++) {
      const im = imagesList[i];
      if (!im || !im.dataUrl) continue;
      const imgId = im.id || `img_${trade.id}_${i}_${Date.now().toString(36)}`;
      keepIds.add(imgId);
      nextRefs.push({ id: imgId, tag: im.tag || `تصویر ${i + 1}` });
      toPutImgs.push({
        id: imgId,
        tradeId: trade.id,
        workspace: ws,
        tag: im.tag || `تصویر ${i + 1}`,
        dataUrl: im.dataUrl,
        createdAt: new Date().toISOString()
      });
    }

    const cleanTrade = { ...trade, workspace: ws, imageRefs: nextRefs };
    delete cleanTrade.chartImage;

    await new Promise((resolve, reject) => {
      const tx = db.transaction([storeName, 'trade_images'], 'readwrite');
      tx.objectStore(storeName).put(cleanTrade);
      const is = tx.objectStore('trade_images');
      for (const oldId of prevIds) {
        if (!keepIds.has(oldId)) {
          is.delete(oldId);
          imgCache.delete(oldId);
        }
      }
      for (const rec of toPutImgs) {
        is.put(rec);
        imgCache.set(rec.id, rec.dataUrl);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getDeletedMap(ws) {
    return (await getMeta(`${ws}_deleted`, {})) || {};
  }

  async function markDeleted(ws, ids) {
    const map = await getDeletedMap(ws);
    const nowIso = new Date().toISOString();
    for (const id of ids) {
      if (id) map[id] = nowIso;
    }
    await putMeta(`${ws}_deleted`, map);
    return map;
  }

  async function unmarkDeleted(ws, id) {
    const map = await getDeletedMap(ws);
    if (map[id]) {
      delete map[id];
      await putMeta(`${ws}_deleted`, map);
    }
  }

  async function saveDeletedMap(ws, map) {
    await putMeta(`${ws}_deleted`, map || {});
  }

  async function getPendingDeleteImages(ws) {
    return (await getMeta(`${ws}_del_imgs`, [])) || [];
  }

  async function addPendingDeleteImages(ws, imgIds) {
    if (!imgIds || !imgIds.length) return;
    const cur = new Set(await getPendingDeleteImages(ws));
    imgIds.forEach((id) => { if (id) cur.add(id); });
    await putMeta(`${ws}_del_imgs`, [...cur]);
  }

  async function clearPendingDeleteImages(ws) {
    await putMeta(`${ws}_del_imgs`, []);
  }

  async function deleteTradeCascade(ws, tradeId) {
    const storeName = getStoreName(ws);
    const tr = await getOne(storeName, tradeId);
    const imgIds = (tr?.imageRefs || []).map((r) => r.id);
    await new Promise((resolve, reject) => {
      const tx = db.transaction([storeName, 'trade_images'], 'readwrite');
      tx.objectStore(storeName).delete(tradeId);
      const is = tx.objectStore('trade_images');
      for (const id of imgIds) {
        is.delete(id);
        imgCache.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await markDeleted(ws, [tradeId]);
    await addPendingDeleteImages(ws, imgIds);
  }

  async function moveTradeWorkspace(fromWs, toWs, tradeId) {
    const fromStore = getStoreName(fromWs);
    const toStore = getStoreName(toWs);
    const tr = await getOne(fromStore, tradeId);
    if (!tr) return false;
    const next = { ...tr, workspace: toWs, updatedAt: new Date().toISOString() };
    await new Promise((resolve, reject) => {
      const tx = db.transaction([fromStore, toStore, 'trade_images'], 'readwrite');
      tx.objectStore(fromStore).delete(tradeId);
      tx.objectStore(toStore).put(next);
      const is = tx.objectStore('trade_images');
      for (const ref of (tr.imageRefs || [])) {
        const g = is.get(ref.id);
        g.onsuccess = () => {
          if (g.result) is.put({ ...g.result, workspace: toWs });
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await markDeleted(fromWs, [tradeId]);
    await unmarkDeleted(toWs, tradeId);
    return true;
  }

  async function clearWorkspaceCascade(ws) {
    const storeName = getStoreName(ws);
    const list = await getAll(storeName);
    await new Promise((resolve, reject) => {
      const tx = db.transaction([storeName, 'trade_images'], 'readwrite');
      tx.objectStore(storeName).clear();
      const is = tx.objectStore('trade_images');
      for (const tr of list) {
        for (const ref of (tr.imageRefs || [])) {
          is.delete(ref.id);
          imgCache.delete(ref.id);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    if (list.length) {
      await markDeleted(ws, list.map((t) => t.id));
      const allImgIds = list.flatMap((t) => (t.imageRefs || []).map((r) => r.id));
      await addPendingDeleteImages(ws, allImgIds);
    }
  }

  async function applyMergedWorkspace(ws, mergedTrades, mergedDeletedIds) {
    const storeName = getStoreName(ws);
    await new Promise((resolve, reject) => {
      const tx = db.transaction([storeName, 'trade_images'], 'readwrite');
      const ts = tx.objectStore(storeName);
      const is = tx.objectStore('trade_images');
      const keepIds = new Set((mergedTrades || []).map((t) => t.id));
      const getAllReq = ts.getAll();
      getAllReq.onsuccess = () => {
        for (const oldTr of (getAllReq.result || [])) {
          if (!keepIds.has(oldTr.id)) {
            ts.delete(oldTr.id);
            for (const ref of (oldTr.imageRefs || [])) {
              is.delete(ref.id);
              imgCache.delete(ref.id);
            }
          }
        }
        for (const tr of (mergedTrades || [])) {
          ts.put({ ...tr, workspace: ws });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await saveDeletedMap(ws, mergedDeletedIds || {});
  }

  async function getLocalImageIdsForWorkspace(ws) {
    const list = await getAll('trade_images');
    const set = new Set();
    for (const im of list) {
      if (im && im.id && (!im.workspace || im.workspace === ws)) {
        if (im.dataUrl) set.add(im.id);
      }
    }
    return set;
  }

  // Export workspace JSON (includes all images for that workspace only!)
  async function exportWorkspaceJSON(ws, plans, wsSettings, sessions) {
    const trades = await getAll(getStoreName(ws));
    const images = {};
    for (const tr of trades) {
      for (const ref of (tr.imageRefs || [])) {
        const dataUrl = await getImageDataUrl(ref.id);
        if (dataUrl) images[ref.id] = { id: ref.id, tradeId: tr.id, tag: ref.tag, dataUrl };
      }
    }
    return {
      app: 'KwanEdge',
      version: APP_VERSION,
      workspace: ws,
      exportedAt: new Date().toISOString(),
      settings: wsSettings,
      plans,
      sessions: sessions || DEFAULT_SESSIONS,
      trades,
      images
    };
  }

  // Smart Merge import (deduplicates by id OR sourceKey, supports both v1 & v2 backups)
  async function importWorkspaceSmartMerge(ws, payload) {
    const storeName = getStoreName(ws);
    const existing = await getAll(storeName);
    const existingIds = new Set(existing.map((t) => t.id));
    const existingKeys = new Set(existing.filter((t) => t.sourceKey).map((t) => t.sourceKey));
    const imgMap = payload.images || {};

    let added = 0, skipped = 0;
    for (const tr of (payload.trades || [])) {
      if (existingIds.has(tr.id) || (tr.sourceKey && existingKeys.has(tr.sourceKey))) {
        skipped++;
        continue;
      }
      const imgs = [];
      if (Array.isArray(tr.imageRefs) && tr.imageRefs.length) {
        for (const ref of tr.imageRefs) {
          if (imgMap[ref.id]?.dataUrl) {
            imgs.push({ id: ref.id, tag: ref.tag, dataUrl: imgMap[ref.id].dataUrl });
          }
        }
      } else if (tr.chartImage && tr.chartImage.length > 50) {
        imgs.push({ tag: 'چارت ورود (LTF)', dataUrl: tr.chartImage });
      }
      await saveTradeWithImages(ws, { ...tr, workspace: ws }, imgs);
      existingIds.add(tr.id);
      if (tr.sourceKey) existingKeys.add(tr.sourceKey);
      added++;
    }
    return { added, skipped };
  }

  // UTF-8 BOM CSV Export for Excel
  function buildCSV(trades, plansMap, sessionsList) {
    const headers = [
      'تاریخ', 'شماره', 'محیط', 'نماد', 'جهت', 'پلن‌ها', 'گرید', 'ساعت ورود (NY)', 'سشن‌ها / ماکرو', 'مدت معامله',
      'حجم', 'ورود', 'خروج', 'حد ضرر اولیه', 'استاپ تریل‌شده', 'حد سود (TP)',
      'R هدف', 'R واقعی', 'سود/زیان ($)', 'نوع خروج', 'رسیدن به TP اولیه', 'مطابق قوانین', 'خطاهای رفتاری', 'یادداشت'
    ];
    const escCsv = (v) => {
      const s = String(v ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };
    const sessMap = new Map((sessionsList || DEFAULT_SESSIONS).map((s) => [s.id, s.name]));
    const rows = [headers.map(escCsv).join(',')];
    for (const t of trades) {
      const pids = (Array.isArray(t.planIds) && t.planIds.length) ? t.planIds : (t.planId ? [t.planId] : []);
      const pName = pids.map((id) => plansMap.get(id)?.name || id).filter(Boolean).join(' + ') || 'بدون پلن';
      const sids = Array.isArray(t.sessionIds) ? t.sessionIds : [];
      const sName = sids.length
        ? sids.map((id) => sessMap.get(id) || id).filter(Boolean).join(' + ')
        : (t.killzone || t.session || 'خارج از سشن');
      rows.push([
        t.date || '', t.tradeNo || '', t.workspace === 'replay' ? 'ریپلی (بک‌تست)' : 'پیپر (لایو)',
        t.symbol || '', t.direction === 'short' ? 'فروش' : 'خرید', pName, t.grade || '',
        t.entryTime || '', sName, t.duration || '',
        t.qty ?? '', t.entry ?? '', t.exit ?? '', t.initialSl ?? '', t.trailingSl ?? '', t.tp ?? '',
        Number.isFinite(t.plannedR) ? t.plannedR.toFixed(2) : '',
        Number.isFinite(t.realizedR) ? t.realizedR.toFixed(2) : '',
        Number.isFinite(t.pnlUsd) ? t.pnlUsd.toFixed(2) : '',
        t.exitType || '', t.reachedOriginalTp || '', t.followedPlan !== false ? 'بله' : 'خیر',
        (t.mistakes || []).join(' | '), (t.notes || '').replace(/\n/g, ' ')
      ].map(escCsv).join(','));
    }
    return '\uFEFF' + rows.join('\r\n');
  }

  function compressBlobToWebP(blob) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxW = 1360;
          const scale = img.width > maxW ? (maxW / img.width) : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          let out = canvas.toDataURL('image/webp', 0.80);
          if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/jpeg', 0.80);
          resolve(out);
        };
        img.onerror = () => resolve(reader.result);
        img.src = reader.result;
      };
      reader.readAsDataURL(blob);
    });
  }

  window.KE.DB = {
    APP_VERSION, DEFAULT_PLANS, DEFAULT_SESSIONS, DEFAULT_SETTINGS,
    openDB, migrateV1ToV2, getStoreName, getAll, getOne, putOne, deleteOne,
    getMeta, putMeta, getImageDataUrl, getImagesForTrade, saveImageRecord,
    saveTradeWithImages, deleteTradeCascade, moveTradeWorkspace, clearWorkspaceCascade,
    getDeletedMap, saveDeletedMap, getPendingDeleteImages, clearPendingDeleteImages,
    applyMergedWorkspace, getLocalImageIdsForWorkspace,
    exportWorkspaceJSON, importWorkspaceSmartMerge, buildCSV, compressBlobToWebP
  };
})();
