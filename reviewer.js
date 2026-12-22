// KwanEdge v2.2.0 — Fixed Cinematic Chart Reviewer & Pro Annotator
// Fixes:
//  - Canvas positioned absolutely inside overflow-hidden viewport so wide images NEVER clip toolbar buttons
//  - RTL-safe centered pill text rendering (works cleanly for both Persian & English labels)
//  - Inline floating text input bar (replaces clunky browser prompt())
//  - Added Horizontal Level Line (hline) & Freehand Pen (pen), stroke thickness, quick swatches & Clear button
//  - Pointer events support for smooth mouse + touch/tablet drawing
window.KE = window.KE || {};

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  let orderedIds = [];
  let curIndex = 0;
  let curTrade = null;
  let curImages = [];
  let activeImgIdx = 0;
  let baseImg = null;

  // Viewport transform
  let zoom = 1;
  let panX = 0;
  let panY = 0;

  // Annotator state
  let tool = 'pan'; // 'pan' | 'arrow' | 'box' | 'hline' | 'pen' | 'text'
  let strokeWidth = 3.5;
  let annotations = [];
  let isDrawing = false;
  let dragStart = null;
  let draftAnn = null;
  let dirtyAnn = false;
  let pendingTextPt = null;

  let callbacks = {};

  function setTool(t) {
    tool = t;
    ['toolPanBtn', 'toolArrowBtn', 'toolBoxBtn', 'toolHlineBtn', 'toolPenBtn', 'toolTextBtn'].forEach((id) => {
      const b = $(id);
      if (b) b.classList.toggle('btn-primary', b.dataset.tool === t);
    });
    const vp = $('revViewport');
    if (vp) vp.style.cursor = t === 'pan' ? 'grab' : 'crosshair';
    hideTextBar();
  }

  function hideTextBar() {
    pendingTextPt = null;
    const bar = $('revTextBar');
    if (bar) bar.classList.add('hidden');
  }

  function showTextBar(pt) {
    pendingTextPt = pt;
    const bar = $('revTextBar');
    const inp = $('revTextInput');
    if (!bar || !inp) return;
    inp.value = '';
    bar.classList.remove('hidden');
    setTimeout(() => inp.focus(), 20);
  }

  function commitTextBar() {
    if (!pendingTextPt) return;
    const inp = $('revTextInput');
    const txt = (inp?.value || '').trim();
    if (txt) {
      const color = $('annColor')?.value || '#10b981';
      annotations.push({ type: 'text', color, width: strokeWidth, x1: pendingTextPt.x, y1: pendingTextPt.y, text: txt });
      dirtyAnn = true;
      redrawCanvas();
    }
    hideTextBar();
  }

  function applyTransform() {
    const c = $('revCanvas');
    if (!c) return;
    c.style.transform = `translate(calc(-50% + ${panX}px), calc(-50% + ${panY}px)) scale(${zoom})`;
    if ($('revZoomLbl')) $('revZoomLbl').textContent = Math.round(zoom * 100) + '%';
  }

  function resetZoom() {
    if (!baseImg) return;
    const vp = $('revViewport').getBoundingClientRect();
    if (!vp.width || !vp.height) return;
    const fitW = (vp.width - 20) / baseImg.width;
    const fitH = (vp.height - 20) / baseImg.height;
    zoom = Math.min(1, Math.max(0.18, Math.min(fitW, fitH)));
    panX = 0; panY = 0;
    applyTransform();
  }

  function drawArrow(ctx, x1, y1, x2, y2, color, lw) {
    const headLen = Math.max(13, Math.min(28, Math.hypot(x2 - x1, y2 - y1) * 0.22));
    const angle = Math.atan2(y2 - y1, x2 - x1);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath(); ctx.fill();
  }

  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function redrawCanvas() {
    const c = $('revCanvas');
    if (!c || !baseImg) return;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.drawImage(baseImg, 0, 0);

    const all = draftAnn ? [...annotations, draftAnn] : annotations;
    for (const a of all) {
      const lw = a.width || 3.5;
      ctx.save();
      if (a.type === 'arrow') {
        drawArrow(ctx, a.x1, a.y1, a.x2, a.y2, a.color, lw);
      } else if (a.type === 'box') {
        ctx.strokeStyle = a.color;
        ctx.lineWidth = lw;
        ctx.fillStyle = a.color + '26';
        const x = Math.min(a.x1, a.x2), y = Math.min(a.y1, a.y2);
        const w = Math.abs(a.x2 - a.x1), h = Math.abs(a.y2 - a.y1);
        ctx.fillRect(x, y, w, h);
        ctx.strokeRect(x, y, w, h);
      } else if (a.type === 'hline') {
        ctx.strokeStyle = a.color;
        ctx.lineWidth = lw;
        ctx.setLineDash([10, 6]);
        ctx.beginPath();
        ctx.moveTo(a.x1, a.y1);
        ctx.lineTo(a.x2, a.y1);
        ctx.stroke();
        ctx.setLineDash([]);
        // Small end caps
        ctx.fillStyle = a.color;
        ctx.beginPath(); ctx.arc(a.x1, a.y1, lw + 1.5, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(a.x2, a.y1, lw + 1.5, 0, Math.PI * 2); ctx.fill();
      } else if (a.type === 'pen' && Array.isArray(a.pts) && a.pts.length > 1) {
        ctx.strokeStyle = a.color;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(a.pts[0].x, a.pts[0].y);
        for (let i = 1; i < a.pts.length; i++) ctx.lineTo(a.pts[i].x, a.pts[i].y);
        ctx.stroke();
      } else if (a.type === 'text') {
        // Explicit LTR/center alignment fixes RTL <html dir="rtl"> canvas text-offset bug!
        const fontSize = Math.max(18, Math.round(16 + lw * 1.5));
        ctx.font = `700 ${fontSize}px "KwanArabic", "Segoe UI", Tahoma, sans-serif`;
        ctx.direction = /[\u0600-\u06FF]/.test(a.text) ? 'rtl' : 'ltr';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const padX = 11, padY = 7;
        const tw = ctx.measureText(a.text).width;
        const bw = tw + padX * 2;
        const bh = fontSize + padY * 2;
        drawRoundedRect(ctx, a.x1 - bw / 2, a.y1 - bh / 2, bw, bh, 8);
        ctx.fillStyle = 'rgba(8, 12, 21, 0.88)';
        ctx.fill();
        ctx.strokeStyle = a.color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.fillStyle = a.color;
        ctx.fillText(a.text, a.x1, a.y1 + 1);
      }
      ctx.restore();
    }

    if ($('annSaveBtn')) $('annSaveBtn').classList.toggle('hidden', !dirtyAnn);
    if ($('annUndoBtn')) $('annUndoBtn').disabled = annotations.length === 0;
    if ($('annClearBtn')) $('annClearBtn').disabled = annotations.length === 0;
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
    hideTextBar();
    if ($('annSaveBtn')) $('annSaveBtn').classList.add('hidden');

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
      requestAnimationFrame(() => requestAnimationFrame(resetZoom));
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
      zoom = Math.max(0.18, Math.min(4.5, zoom * delta));
      applyTransform();
    };

    vp.addEventListener('pointerdown', (e) => {
      if (!baseImg) return;
      if (e.target.closest('#revTextBar')) return;
      if (tool === 'pan') {
        isDrawing = true;
        dragStart = { x: e.clientX - panX, y: e.clientY - panY };
        vp.style.cursor = 'grabbing';
        return;
      }
      const pt = canvasPointFromEvent(e);
      if (tool === 'text') {
        showTextBar(pt);
        return;
      }
      const color = $('annColor')?.value || '#10b981';
      isDrawing = true;
      if (tool === 'pen') {
        draftAnn = { type: 'pen', color, width: strokeWidth, pts: [pt] };
      } else {
        draftAnn = { type: tool, color, width: strokeWidth, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (!isDrawing || $('reviewerModal').classList.contains('hidden')) return;
      if (tool === 'pan' && dragStart) {
        panX = e.clientX - dragStart.x;
        panY = e.clientY - dragStart.y;
        applyTransform();
        return;
      }
      if (draftAnn) {
        const pt = canvasPointFromEvent(e);
        if (draftAnn.type === 'pen') {
          const last = draftAnn.pts[draftAnn.pts.length - 1];
          if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) > 2) draftAnn.pts.push(pt);
        } else {
          draftAnn.x2 = pt.x; draftAnn.y2 = pt.y;
        }
        redrawCanvas();
      }
    });

    window.addEventListener('pointerup', () => {
      if (!isDrawing) return;
      isDrawing = false;
      if (tool === 'pan') {
        vp.style.cursor = 'grab';
        dragStart = null;
        return;
      }
      if (draftAnn) {
        const valid = draftAnn.type === 'pen'
          ? (draftAnn.pts && draftAnn.pts.length > 2)
          : (Math.hypot(draftAnn.x2 - draftAnn.x1, draftAnn.y2 - draftAnn.y1) > 6);
        if (valid) {
          annotations.push(draftAnn);
          dirtyAnn = true;
        }
        draftAnn = null;
        redrawCanvas();
      }
    });

    // Inline text bar events
    if ($('revTextOkBtn')) $('revTextOkBtn').onclick = commitTextBar;
    if ($('revTextCancelBtn')) $('revTextCancelBtn').onclick = hideTextBar;
    if ($('revTextInput')) {
      $('revTextInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); commitTextBar(); }
        else if (e.key === 'Escape') { e.preventDefault(); hideTextBar(); }
      });
    }

    $('revZoomIn').onclick = () => { zoom = Math.min(4.5, zoom * 1.2); applyTransform(); };
    $('revZoomOut').onclick = () => { zoom = Math.max(0.18, zoom / 1.2); applyTransform(); };
    $('revZoomReset').onclick = resetZoom;

    ['toolPanBtn', 'toolArrowBtn', 'toolBoxBtn', 'toolHlineBtn', 'toolPenBtn', 'toolTextBtn'].forEach((id) => {
      const b = $(id);
      if (b) b.onclick = () => setTool(b.dataset.tool);
    });

    // Quick color swatches
    document.querySelectorAll('.ann-swatch').forEach((sw) => {
      sw.onclick = () => {
        if ($('annColor')) $('annColor').value = sw.dataset.color;
        document.querySelectorAll('.ann-swatch').forEach((x) => x.classList.toggle('active', x === sw));
      };
    });

    // Stroke thickness select
    if ($('annWidthSel')) {
      $('annWidthSel').onchange = (e) => { strokeWidth = parseFloat(e.target.value) || 3.5; };
    }

    $('annUndoBtn').onclick = () => {
      if (annotations.length) {
        annotations.pop();
        dirtyAnn = annotations.length > 0;
        redrawCanvas();
      }
    };
    if ($('annClearBtn')) {
      $('annClearBtn').onclick = () => {
        if (!annotations.length) return;
        annotations = [];
        dirtyAnn = false;
        redrawCanvas();
      };
    }

    $('annSaveBtn').onclick = async () => {
      if (!baseImg || !curImages[activeImgIdx] || !curTrade) return;
      let dataUrl = c.toDataURL('image/webp', 0.85);
      if (!dataUrl.startsWith('data:image/webp')) dataUrl = c.toDataURL('image/jpeg', 0.85);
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
    $('closeReviewerModal').onclick = () => { hideTextBar(); $('reviewerModal').classList.add('hidden'); };

    window.addEventListener('keydown', (e) => {
      if ($('reviewerModal').classList.contains('hidden')) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'Escape') { hideTextBar(); $('reviewerModal').classList.add('hidden'); }
      else if (e.key === 'ArrowLeft') showByIndex(curIndex + 1);
      else if (e.key === 'ArrowRight') showByIndex(curIndex - 1);
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && annotations.length) {
        e.preventDefault();
        annotations.pop();
        dirtyAnn = annotations.length > 0;
        redrawCanvas();
      }
    });

    window.addEventListener('resize', () => {
      if (!$('reviewerModal').classList.contains('hidden') && baseImg) resetZoom();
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
