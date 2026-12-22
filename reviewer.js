// KwanEdge v2.0 — Cinematic Chart Reviewer (Zoom, Pan, Multi-Image, Keyboard ←/→, Canvas Annotator)
window.KE = window.KE || {};

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let orderedIds = [];
  let curIndex = 0;
  let curTrade = null;
  let curImages = []; // [{ id, tag, dataUrl }]
  let activeImgIdx = 0;
  let baseImg = null;

  // Viewport transform
  let zoom = 1;
  let panX = 0;
  let panY = 0;

  // Annotator
  let tool = 'pan'; // 'pan' | 'arrow' | 'box' | 'text'
  let annotations = []; // [{ type, color, x1, y1, x2, y2, text }]
  let isDrawing = false;
  let dragStart = null;
  let draftAnn = null;
  let dirtyAnn = false;

  let callbacks = {};

  function setTool(t) {
    tool = t;
    ['toolPanBtn', 'toolArrowBtn', 'toolBoxBtn', 'toolTextBtn'].forEach((id) => {
      const b = $(id);
      if (b) b.classList.toggle('btn-primary', b.dataset.tool === t);
    });
    const vp = $('revViewport');
    if (vp) vp.style.cursor = t === 'pan' ? 'grab' : 'crosshair';
  }

  function applyTransform() {
    const c = $('revCanvas');
    if (!c) return;
    c.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
    $('revZoomLbl').textContent = Math.round(zoom * 100) + '%';
  }

  function resetZoom() {
    if (!baseImg) return;
    const vp = $('revViewport').getBoundingClientRect();
    const fitW = (vp.width - 16) / baseImg.width;
    const fitH = (vp.height - 16) / baseImg.height;
    zoom = Math.min(1, Math.max(0.2, Math.min(fitW, fitH)));
    panX = 0; panY = 0;
    applyTransform();
  }

  function drawArrow(ctx, x1, y1, x2, y2, color) {
    const headLen = Math.max(12, Math.min(24, Math.hypot(x2 - x1, y2 - y1) * 0.2));
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath(); ctx.fill();
  }

  function redrawCanvas() {
    const c = $('revCanvas');
    if (!c || !baseImg) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(baseImg, 0, 0);

    const all = draftAnn ? [...annotations, draftAnn] : annotations;
    for (const a of all) {
      if (a.type === 'arrow') {
        drawArrow(ctx, a.x1, a.y1, a.x2, a.y2, a.color);
      } else if (a.type === 'box') {
        ctx.strokeStyle = a.color;
        ctx.lineWidth = 3;
        ctx.fillStyle = a.color + '24';
        const x = Math.min(a.x1, a.x2), y = Math.min(a.y1, a.y2);
        const w = Math.abs(a.x2 - a.x1), h = Math.abs(a.y2 - a.y1);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else if (a.type === 'text') {
        ctx.font = 'bold 20px "Segoe UI", Tahoma, sans-serif';
        const pad = 6;
        const tw = ctx.measureText(a.text).width;
        ctx.fillStyle = 'rgba(8,12,21,0.82)';
        ctx.fillRect(a.x1 - pad, a.y1 - 22, tw + pad * 2, 30);
        ctx.strokeStyle = a.color; ctx.lineWidth = 1.5;
        ctx.strokeRect(a.x1 - pad, a.y1 - 22, tw + pad * 2, 30);
        ctx.fillStyle = a.color;
        ctx.fillText(a.text, a.x1, a.y1);
      }
    }
    $('annSaveBtn').classList.toggle('hidden', !dirtyAnn);
  }

  function canvasPointFromEvent(e) {
    const c = $('revCanvas');
    const rect = c.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * c.width;
    const y = ((e.clientY - rect.top) / rect.height) * c.height;
    return { x, y };
  }

  function loadActiveImage() {
    annotations = [];
    draftAnn = null;
    dirtyAnn = false;
    $('annSaveBtn').classList.add('hidden');

    const imgRec = curImages[activeImgIdx];
    const c = $('revCanvas');
    if (!imgRec || !imgRec.dataUrl) {
      baseImg = null;
      c.classList.add('hidden');
      $('revNoImg').classList.remove('hidden');
      return;
    }
    c.classList.remove('hidden');
    $('revNoImg').classList.add('hidden');

    const img = new Image();
    img.onload = () => {
      baseImg = img;
      c.width = img.width;
      c.height = img.height;
      redrawCanvas();
      requestAnimationFrame(resetZoom);
    };
    img.src = imgRec.dataUrl;
  }

  function renderImgTabs() {
    const el = $('revImgTabs');
    if (!curImages.length) {
      el.innerHTML = '<span style="font-size:11.5px;color:var(--text-muted)">بدون تصویر</span>';
      return;
    }
    el.innerHTML = curImages.map((im, i) => `
      <button type="button" class="seg-pill ${i === activeImgIdx ? 'active' : ''}" data-ii="${i}" style="padding:4px 9px;font-size:11px">${im.tag || ('تصویر ' + (i + 1))}</button>
    `).join('');
    el.querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => { activeImgIdx = +b.dataset.ii; renderImgTabs(); loadActiveImage(); };
    });
  }

  async function showByIndex(idx) {
    if (!orderedIds.length) return;
    curIndex = (idx + orderedIds.length) % orderedIds.length;
    const tradeId = orderedIds[curIndex];
    const trade = callbacks.getTrade(tradeId);
    if (!trade) return;
    curTrade = trade;

    $('revCounter').textContent = `${curIndex + 1} / ${orderedIds.length}`;
    curImages = await window.KE.DB.getImagesForTrade(trade);
    activeImgIdx = 0;
    renderImgTabs();
    loadActiveImage();

    if (callbacks.renderSide) callbacks.renderSide(trade);
  }

  function wireStageEvents() {
    const vp = $('revViewport');
    const c = $('revCanvas');

    vp.onwheel = (e) => {
      if (!baseImg) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1.12 : 0.89;
      zoom = Math.max(0.2, Math.min(4, zoom * delta));
      applyTransform();
    };

    vp.onmousedown = (e) => {
      if (!baseImg) return;
      if (tool === 'pan') {
        isDrawing = true;
        dragStart = { x: e.clientX - panX, y: e.clientY - panY };
        vp.style.cursor = 'grabbing';
        return;
      }
      const pt = canvasPointFromEvent(e);
      const color = $('annColor').value || '#10b981';
      if (tool === 'text') {
        const txt = prompt('متن یادداشت روی چارت:');
        if (txt && txt.trim()) {
          annotations.push({ type: 'text', color, x1: pt.x, y1: pt.y, text: txt.trim() });
          dirtyAnn = true;
          redrawCanvas();
        }
        return;
      }
      isDrawing = true;
      draftAnn = { type: tool, color, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
    };

    window.addEventListener('mousemove', (e) => {
      if (!isDrawing || $('reviewerModal').classList.contains('hidden')) return;
      if (tool === 'pan' && dragStart) {
        panX = e.clientX - dragStart.x;
        panY = e.clientY - dragStart.y;
        applyTransform();
        return;
      }
      if (draftAnn) {
        const pt = canvasPointFromEvent(e);
        draftAnn.x2 = pt.x; draftAnn.y2 = pt.y;
        redrawCanvas();
      }
    });

    window.addEventListener('mouseup', () => {
      if (!isDrawing) return;
      isDrawing = false;
      if (tool === 'pan') {
        vp.style.cursor = 'grab';
        dragStart = null;
        return;
      }
      if (draftAnn) {
        if (Math.hypot(draftAnn.x2 - draftAnn.x1, draftAnn.y2 - draftAnn.y1) > 6) {
          annotations.push(draftAnn);
          dirtyAnn = true;
        }
        draftAnn = null;
        redrawCanvas();
      }
    });

    $('revZoomIn').onclick = () => { zoom = Math.min(4, zoom * 1.2); applyTransform(); };
    $('revZoomOut').onclick = () => { zoom = Math.max(0.2, zoom / 1.2); applyTransform(); };
    $('revZoomReset').onclick = resetZoom;

    ['toolPanBtn', 'toolArrowBtn', 'toolBoxBtn', 'toolTextBtn'].forEach((id) => {
      $(id).onclick = () => setTool($(id).dataset.tool);
    });
    $('annUndoBtn').onclick = () => {
      if (annotations.length) {
        annotations.pop();
        dirtyAnn = annotations.length > 0;
        redrawCanvas();
      }
    };
    $('annSaveBtn').onclick = async () => {
      if (!baseImg || !curImages[activeImgIdx] || !curTrade) return;
      let dataUrl = c.toDataURL('image/webp', 0.84);
      if (!dataUrl.startsWith('data:image/webp')) dataUrl = c.toDataURL('image/jpeg', 0.84);
      const imgRec = curImages[activeImgIdx];
      imgRec.dataUrl = dataUrl;
      await window.KE.DB.saveImageRecord({
        id: imgRec.id,
        tradeId: curTrade.id,
        workspace: curTrade.workspace,
        tag: imgRec.tag,
        dataUrl,
        createdAt: new Date().toISOString()
      });
      dirtyAnn = false;
      annotations = [];
      loadActiveImage();
      if (callbacks.onImageUpdated) callbacks.onImageUpdated(imgRec);
    };

    $('revPrevBtn').onclick = () => showByIndex(curIndex - 1);
    $('revNextBtn').onclick = () => showByIndex(curIndex + 1);
    $('closeReviewerModal').onclick = () => $('reviewerModal').classList.add('hidden');

    // Keyboard ← / → / Esc when reviewer is open
    window.addEventListener('keydown', (e) => {
      if ($('reviewerModal').classList.contains('hidden')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'Escape') $('reviewerModal').classList.add('hidden');
      else if (e.key === 'ArrowLeft') showByIndex(curIndex + 1);
      else if (e.key === 'ArrowRight') showByIndex(curIndex - 1);
    });

    setTool('pan');
  }

  function init(cbs) {
    callbacks = cbs || {};
    wireStageEvents();
  }

  async function open(idsList, startTradeId) {
    orderedIds = idsList && idsList.length ? idsList : [startTradeId];
    const idx = Math.max(0, orderedIds.indexOf(startTradeId));
    $('reviewerModal').classList.remove('hidden');
    await showByIndex(idx);
  }

  function getCurrentTrade() { return curTrade; }

  window.KE.Reviewer = { init, open, getCurrentTrade, refreshCurrent: () => showByIndex(curIndex) };
})();
