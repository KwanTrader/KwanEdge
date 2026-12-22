// KwanEdge v2.0 — Interactive Canvas Charts, Heatmaps & Monthly Calendar
window.KE = window.KE || {};

(() => {
  'use strict';

  const hiddenSeries = new Set();

  function setupCanvas(canvas) {
    const rect = canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(180, Math.floor(rect.height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function fmtR(n) {
    if (!Number.isFinite(n)) return '—';
    return (n > 0 ? '+' : '') + n.toFixed(2) + 'R';
  }
  function fmtUsd(n) {
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? '-$' : (n > 0 ? '+$' : '$')) + abs;
  }

  // Interactive Multi-Series Line Chart (with Crosshair + Floating Tooltip + Clickable Legend)
  function renderInteractiveLineChart(canvas, tooltipEl, legendEl, seriesList, xMeta, mode, onToggleRedraw) {
    const visible = seriesList.filter((s) => !hiddenSeries.has(s.key));
    const draw = (hoverIdx = -1) => {
      const { ctx, w, h } = setupCanvas(canvas);
      const pad = { top: 18, right: 16, bottom: 26, left: 54 };
      const plotW = w - pad.left - pad.right;
      const plotH = h - pad.top - pad.bottom;

      const activeSet = visible.length ? visible : seriesList.slice(0, 1);
      const allVals = activeSet.flatMap((s) => s.pts);
      let minV = Math.min(0, ...allVals);
      let maxV = Math.max(0, ...allVals);
      if (minV === maxV) { maxV += 1; minV -= 1; }
      const range = maxV - minV;
      minV -= range * 0.08;
      maxV += range * 0.1;

      const maxLen = Math.max(1, (activeSet[0]?.pts.length || 2) - 1);
      const xOf = (i) => pad.left + (i / maxLen) * plotW;
      const yOf = (v) => pad.top + ((maxV - v) / (maxV - minV)) * plotH;

      // Grid lines
      ctx.strokeStyle = 'rgba(148,163,184,0.11)';
      ctx.lineWidth = 1;
      ctx.fillStyle = '#64748b';
      ctx.font = '10.5px "Segoe UI", sans-serif';
      ctx.textAlign = 'right';
      for (let i = 0; i <= 4; i++) {
        const val = minV + ((maxV - minV) * i) / 4;
        const y = yOf(val);
        ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(w - pad.right, y); ctx.stroke();
        ctx.fillText(mode === 'R' ? val.toFixed(1) + 'R' : '$' + Math.round(val), pad.left - 6, y + 3.5);
      }

      // Zero line
      const y0 = yOf(0);
      ctx.strokeStyle = 'rgba(148,163,184,0.34)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(pad.left, y0); ctx.lineTo(w - pad.right, y0); ctx.stroke();
      ctx.setLineDash([]);

      // Draw series
      for (const s of activeSet) {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = s.width || 2.1;
        ctx.setLineDash(s.dash || []);
        ctx.beginPath();
        s.pts.forEach((v, i) => {
          const x = xOf(i), y = yOf(v);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);

        // End dot
        const last = s.pts[s.pts.length - 1];
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(xOf(s.pts.length - 1), yOf(last), 3.2, 0, Math.PI * 2);
        ctx.fill();
      }

      // Hover crosshair & highlighted dots
      if (hoverIdx >= 0 && hoverIdx <= maxLen) {
        const hx = xOf(hoverIdx);
        ctx.strokeStyle = 'rgba(226,232,240,0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, h - pad.bottom); ctx.stroke();
        ctx.setLineDash([]);

        for (const s of activeSet) {
          const v = s.pts[hoverIdx];
          if (!Number.isFinite(v)) continue;
          ctx.fillStyle = '#080c15';
          ctx.strokeStyle = s.color;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(hx, yOf(v), 4.5, 0, Math.PI * 2);
          ctx.fill(); ctx.stroke();
        }
      }

      ctx.fillStyle = '#64748b';
      ctx.textAlign = 'center';
      ctx.fillText('ترتیب زمانی معاملات (ماوس را برای جزئیات حرکت دهید)', pad.left + plotW / 2, h - 6);
    };

    draw(-1);

    // Mouse interaction
    canvas.onmousemove = (e) => {
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const padL = 54, padR = 16;
      const plotW = Math.max(1, rect.width - padL - padR);
      const maxLen = Math.max(1, (seriesList[0]?.pts.length || 2) - 1);
      const ratio = Math.max(0, Math.min(1, (mx - padL) / plotW));
      const idx = Math.round(ratio * maxLen);

      draw(idx);
      if (!tooltipEl) return;
      const m = xMeta[idx] || { label: `معامله #${idx}` };
      const rows = (visible.length ? visible : seriesList.slice(0, 1)).map((s) => {
        const val = s.pts[idx];
        const txt = mode === 'R' ? fmtR(val) : fmtUsd(val);
        return `<div style="display:flex;justify-content:space-between;gap:10px;margin-top:3px">
          <span style="color:${s.color};direction:ltr">● ${s.name}</span>
          <b class="num">${txt}</b>
        </div>`;
      }).join('');
      tooltipEl.innerHTML = `<div style="font-weight:700;border-bottom:1px solid rgba(148,163,184,0.2);padding-bottom:4px;margin-bottom:4px">${m.label}</div>${m.extra ? `<div style="font-size:10.5px;color:#94a3b8;margin-bottom:4px">${m.extra}</div>` : ''}${rows}`;
      tooltipEl.classList.remove('hidden');

      const tipW = tooltipEl.offsetWidth || 180;
      const left = mx + 14 + tipW > rect.width ? Math.max(6, mx - tipW - 14) : mx + 14;
      tooltipEl.style.left = left + 'px';
      tooltipEl.style.top = '10px';
    };

    canvas.onmouseleave = () => {
      draw(-1);
      if (tooltipEl) tooltipEl.classList.add('hidden');
    };

    if (legendEl) {
      legendEl.innerHTML = seriesList.map((s) => {
        const end = s.pts[s.pts.length - 1];
        const lbl = mode === 'R' ? fmtR(end) : fmtUsd(end);
        const muted = hiddenSeries.has(s.key) ? 'muted' : '';
        return `<button type="button" class="legend-pill ${muted}" data-skey="${s.key}"><i style="background:${s.color}"></i>${s.name} (${lbl})</button>`;
      }).join('');
      legendEl.querySelectorAll('.legend-pill').forEach((btn) => {
        btn.onclick = () => {
          const k = btn.dataset.skey;
          if (hiddenSeries.has(k)) hiddenSeries.delete(k);
          else hiddenSeries.add(k);
          if (onToggleRedraw) onToggleRedraw();
        };
      });
    }
  }

  function drawEquity(canvas, tooltipEl, legendEl, list, plans, mode, onToggleRedraw) {
    const ordered = [...list].sort(window.KE.Analytics.sortAsc);
    const series = [];
    const totalPts = [0];
    const xMeta = [{ label: 'نقطه شروع' }];
    let acc = 0;

    const getPids = window.KE.Analytics.getTradePlanIds;
    for (const t of ordered) {
      const v = mode === 'R' ? (Number.isFinite(t.realizedR) ? t.realizedR : 0) : (Number.isFinite(t.pnlUsd) ? t.pnlUsd : 0);
      acc += v;
      totalPts.push(acc);
      const pids = getPids(t);
      const pName = pids.map((id) => plans.find((p) => p.id === id)?.name).filter(Boolean).join(' + ') || '—';
      xMeta.push({
        label: `${t.date || ''} • ${t.symbol} ${t.tradeNo ? '#' + t.tradeNo : ''}`,
        extra: `${pName} • ${mode === 'R' ? fmtR(v) : fmtUsd(v)}`
      });
    }
    series.push({ key: 'eq_total', name: 'کل دفترچه', color: '#f8fafc', pts: totalPts, width: 2.7, dash: [5, 4] });

    for (const p of plans) {
      if (!ordered.some((t) => getPids(t).includes(p.id))) continue;
      const pts = [0];
      let pa = 0;
      for (const t of ordered) {
        if (getPids(t).includes(p.id)) {
          pa += mode === 'R' ? (Number.isFinite(t.realizedR) ? t.realizedR : 0) : (Number.isFinite(t.pnlUsd) ? t.pnlUsd : 0);
        }
        pts.push(pa);
      }
      series.push({ key: 'eq_' + p.id, name: p.name, color: p.color, pts, width: 2.0, dash: [] });
    }

    renderInteractiveLineChart(canvas, tooltipEl, legendEl, series, xMeta, mode, onToggleRedraw);
  }

  function drawSetAndForget(canvas, tooltipEl, legendEl, sfData, onToggleRedraw) {
    const series = [
      { key: 'sf_actual', name: 'عملکرد واقعی تو (با تریل/پله)', color: '#10b981', pts: sfData.actualPts, width: 2.8, dash: [] },
      { key: 'sf_ideal', name: 'سناریوی Set & Forget (بدون دستکاری)', color: '#f59e0b', pts: sfData.sfPts, width: 2.4, dash: [6, 4] }
    ];
    const xMeta = sfData.meta.map((m) => ({
      label: m.label,
      extra: m.exitType ? `خروج: ${m.exitType} | اختلاف: ${fmtR(m.diff)}` : ''
    }));
    renderInteractiveLineChart(canvas, tooltipEl, legendEl, series, xMeta, 'R', onToggleRedraw);
  }

  function drawRHistogram(canvas, buckets) {
    const { ctx, w, h } = setupCanvas(canvas);
    const pad = { top: 20, right: 12, bottom: 32, left: 32 };
    const maxC = Math.max(1, ...buckets.map((b) => b.count));
    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const slot = plotW / buckets.length;
    const bw = Math.min(44, slot * 0.64);

    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    for (let i = 0; i <= 3; i++) {
      const y = pad.top + (plotH * i) / 3;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(w - pad.right, y); ctx.stroke();
    }

    ctx.font = '10px "Segoe UI", sans-serif';
    buckets.forEach((b, i) => {
      const cx = pad.left + slot * i + slot / 2;
      const bh = (b.count / maxC) * plotH;
      const y = pad.top + plotH - bh;
      ctx.fillStyle = b.color;
      ctx.fillRect(cx - bw / 2, y, bw, Math.max(2, bh));

      ctx.fillStyle = '#e2e8f0';
      ctx.textAlign = 'center';
      if (b.count > 0) ctx.fillText(String(b.count), cx, y - 5);
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(b.key, cx, h - 10);
    });
  }

  function drawKillzoneBars(canvas, kzStats, accentColor) {
    const { ctx, w, h } = setupCanvas(canvas);
    const data = kzStats.length ? kzStats : [];
    if (!data.length) return;
    const pad = { top: 22, right: 14, bottom: 34, left: 44 };
    const vals = data.map((d) => d.totalR);
    let minV = Math.min(0, ...vals), maxV = Math.max(0, ...vals);
    if (minV === maxV) { maxV += 1; minV -= 1; }
    const range = maxV - minV;
    minV -= range * 0.14; maxV += range * 0.2;

    const plotW = w - pad.left - pad.right;
    const plotH = h - pad.top - pad.bottom;
    const yOf = (v) => pad.top + ((maxV - v) / (maxV - minV)) * plotH;
    const y0 = yOf(0);

    ctx.strokeStyle = 'rgba(148,163,184,0.32)';
    ctx.beginPath(); ctx.moveTo(pad.left, y0); ctx.lineTo(w - pad.right, y0); ctx.stroke();

    ctx.font = '10.5px "KwanArabic", "Segoe UI", Tahoma, sans-serif';
    ctx.fillStyle = '#64748b'; ctx.textAlign = 'right';
    ctx.fillText(maxV.toFixed(1) + 'R', pad.left - 6, pad.top + 6);
    ctx.fillText('0R', pad.left - 6, y0 + 3.5);
    ctx.fillText(minV.toFixed(1) + 'R', pad.left - 6, h - pad.bottom);

    const slot = plotW / data.length;
    const bw = Math.min(52, slot * 0.52);
    data.forEach((d, i) => {
      const cx = pad.left + slot * i + slot / 2;
      const yv = yOf(d.totalR);
      const top = Math.min(y0, yv);
      const bh = Math.max(3, Math.abs(yv - y0));
      ctx.fillStyle = d.totalR >= 0 ? (d.color || accentColor) : '#f43f5e';
      ctx.fillRect(cx - bw / 2, top, bw, bh);

      ctx.fillStyle = d.totalR >= 0 ? '#a7f3d0' : '#fda4af';
      ctx.textAlign = 'center';
      ctx.fillText(fmtR(d.totalR), cx, d.totalR >= 0 ? top - 6 : top + bh + 13);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillText(d.name.slice(0, 16), cx, h - 10);
    });
  }

  function renderMonthlyCalendar(containerEl, labelEl, list, year, month) {
    // month is 0..11
    const monthStr = `${year}-${String(month + 1).padStart(2, '0')}`;
    labelEl.textContent = monthStr;

    const dayMap = new Map();
    for (const t of list) {
      if (!t.date || !t.date.startsWith(monthStr)) continue;
      const d = parseInt(t.date.slice(8, 10), 10);
      const cur = dayMap.get(d) || { sumR: 0, sumUsd: 0, count: 0 };
      cur.count++;
      if (Number.isFinite(t.realizedR)) cur.sumR += t.realizedR;
      if (Number.isFinite(t.pnlUsd)) cur.sumUsd += t.pnlUsd;
      dayMap.set(d, cur);
    }

    const dows = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
    const firstDow = (new Date(year, month, 1).getDay() + 1) % 7; // Saturday = 0
    const daysInMonth = new Date(year, month + 1, 0).getDate();

    let html = dows.map((d) => `<div class="cal-dow">${d}</div>`).join('');
    for (let i = 0; i < firstDow; i++) html += `<div class="cal-cell empty"></div>`;

    for (let day = 1; day <= daysInMonth; day++) {
      const info = dayMap.get(day);
      if (!info) {
        html += `<div class="cal-cell"><span class="day num">${day}</span><span class="cnt"></span></div>`;
      } else {
        const cls = info.sumR > 0.01 ? 'win' : (info.sumR < -0.01 ? 'loss' : '');
        const txtCls = info.sumR > 0.01 ? 'text-win' : (info.sumR < -0.01 ? 'text-loss' : '');
        html += `
          <div class="cal-cell ${cls}" title="${monthStr}-${String(day).padStart(2, '0')}: ${info.count} معامله | ${fmtR(info.sumR)} | ${fmtUsd(info.sumUsd)}">
            <div style="display:flex;justify-content:space-between"><span class="day num">${day}</span><span class="cnt">${info.count} معامله</span></div>
            <div class="val num ${txtCls}">${fmtR(info.sumR)}</div>
            <div class="cnt num">${fmtUsd(info.sumUsd)}</div>
          </div>`;
      }
    }
    containerEl.innerHTML = html;
  }

  function renderDayHourHeatmap(containerEl, hmData) {
    const { days, hours, grid } = hmData;
    const head = `<tr><th>روز / ساعت NY</th>${hours.map((h) => `<th class="ltr" style="text-align:center">${String(h).padStart(2, '0')}:00</th>`).join('')}</tr>`;
    const body = days.map((dName, idx) => {
      const dow = idx + 1;
      const cells = hours.map((h) => {
        const c = grid[dow][h];
        if (!c.count) return `<td class="hm-cell" style="color:var(--text-muted)">—</td>`;
        const intensity = Math.min(0.65, 0.14 + Math.abs(c.sumR) * 0.12);
        const bg = c.sumR > 0 ? `rgba(16,185,129,${intensity})` : (c.sumR < 0 ? `rgba(244,63,94,${intensity})` : 'rgba(148,163,184,0.14)');
        const clr = c.sumR > 0 ? '#a7f3d0' : (c.sumR < 0 ? '#fecdd3' : '#cbd5e1');
        return `<td class="hm-cell num" style="background:${bg};color:${clr}" title="${dName} ساعت ${h}:00 NY — ${c.count} معامله (${fmtR(c.sumR)})">${fmtR(c.sumR)}<div style="font-size:9px;opacity:0.75">(${c.count})</div></td>`;
      }).join('');
      return `<tr><td><b>${dName}</b></td>${cells}</tr>`;
    }).join('');
    containerEl.innerHTML = `<table><thead>${head}</thead><tbody>${body}</tbody></table>`;
  }

  window.KE.Charts = {
    drawEquity, drawSetAndForget, drawRHistogram, drawKillzoneBars,
    renderMonthlyCalendar, renderDayHourHeatmap
  };
})();
