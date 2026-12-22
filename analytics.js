// KwanEdge v2.2.0 — Quant, Custom Overlapping NY Sessions, Multi-Plan Confluence, Set & Forget & Behavioral Analytics
window.KE = window.KE || {};

(() => {
  'use strict';

  const EXIT_LABELS = {
    'TP': 'تارگت کامل (TP)',
    'Trailing SL': 'تریل استاپ در سود',
    'Initial SL': 'استاپ اولیه (SL)',
    'Breakeven': 'ریسک‌فری (BE)',
    'Partial': 'خروج چندمرحله‌ای',
    'Manual': 'خروج دستی'
  };

  const MISTAKE_TAGS = [
    'ورود زودهنگام',
    'FOMO / تعقیب قیمت',
    'بستن زودهنگام از ترس',
    'جابه‌جایی عجولانه استاپ',
    'معامله انتقامی (Revenge)',
    'خارج از سشن مجاز',
    'خلاف جهت HTF',
    'اورتریدینگ (Overtrading)'
  ];

  const DEFAULT_SESSIONS = [
    { id: 'sess-morning', name: 'سشن صبح', start: '09:30', end: '12:00', color: '#10B981' },
    { id: 'sess-macro-1', name: 'ماکرو تایم ۱', start: '09:50', end: '10:10', color: '#F59E0B' },
    { id: 'sess-macro-2', name: 'ماکرو تایم ۲', start: '10:50', end: '11:10', color: '#38BDF8' }
  ];

  function toNum(v) {
    if (v === '' || v === null || v === undefined) return null;
    const n = parseFloat(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  }

  function normDigits(str) {
    if (!str) return '';
    return String(str)
      .replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d))
      .replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
  }

  function sortDesc(a, b) {
    const ka = (a.date || '') + ' ' + (a.entryTime || a.createdAt || '');
    const kb = (b.date || '') + ' ' + (b.entryTime || b.createdAt || '');
    return kb.localeCompare(ka);
  }

  function sortAsc(a, b) { return -sortDesc(a, b); }

  // Multi-plan helper (100% backwards-compatible with v1/v2 single planId)
  function getTradePlanIds(t) {
    if (!t) return [];
    if (Array.isArray(t.planIds) && t.planIds.length) {
      return [...new Set(t.planIds.filter(Boolean))];
    }
    return t.planId ? [t.planId] : [];
  }

  // Parse "HH:MM" or "YYYY-MM-DD HH:MM:SS" -> seconds from midnight
  function parseTimeToSec(str) {
    const m = normDigits(str).match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!m) return null;
    const h = parseInt(m[1], 10), min = parseInt(m[2], 10), sec = m[3] ? parseInt(m[3], 10) : 0;
    if (h < 0 || h > 23 || min < 0 || min > 59) return null;
    return h * 3600 + min * 60 + sec;
  }

  // Matches ALL overlapping custom sessions for a given NY entryTime!
  // Example: 09:55 matches BOTH "سشن صبح" (09:30-12:00) AND "ماکرو تایم ۱" (09:50-10:10).
  function matchCustomSessions(entryTime, sessionsList) {
    const list = (Array.isArray(sessionsList) && sessionsList.length) ? sessionsList : DEFAULT_SESSIONS;
    const tSec = parseTimeToSec(entryTime);
    if (tSec === null) return [];
    const matched = [];
    for (const s of list) {
      const a = parseTimeToSec(s.start);
      const b = parseTimeToSec(s.end);
      if (a === null || b === null) continue;
      const inRange = a <= b ? (tSec >= a && tSec <= b) : (tSec >= a || tSec <= b);
      if (inRange) matched.push(s.id);
    }
    return matched;
  }

  // Returns session IDs for a trade; if legacy trade has no sessionIds, dynamically classifies from entryTime!
  function getTradeSessionIds(t, sessionsList) {
    if (!t) return [];
    const list = (Array.isArray(sessionsList) && sessionsList.length) ? sessionsList : DEFAULT_SESSIONS;
    if (Array.isArray(t.sessionIds)) {
      return [...new Set(t.sessionIds.filter(Boolean))];
    }
    if (t.entryTime) {
      return matchCustomSessions(t.entryTime, list);
    }
    return [];
  }

  function getTradeSessionObjects(t, sessionsList) {
    const list = (Array.isArray(sessionsList) && sessionsList.length) ? sessionsList : DEFAULT_SESSIONS;
    const ids = new Set(getTradeSessionIds(t, list));
    return list.filter((s) => ids.has(s.id));
  }

  function computeGrade(checkedCount, totalCount) {
    if (!totalCount) return '';
    const ratio = checkedCount / totalCount;
    if (ratio >= 0.99) return 'A+';
    if (ratio >= 0.74) return 'A';
    if (ratio >= 0.49) return 'B';
    return 'C';
  }

  function calcMetrics(entry, initialSl, tp, direction, totalQty, legs) {
    const validLegs = (legs || []).filter((l) => toNum(l.qty) > 0 && toNum(l.price) !== null);
    let sumQty = 0, weightedSum = 0;
    for (const l of validLegs) {
      const q = toNum(l.qty), p = toNum(l.price);
      sumQty += q; weightedSum += q * p;
    }
    const avgExit = sumQty > 0 ? weightedSum / sumQty : null;

    let riskPts = null, invalidSl = false;
    if (entry !== null && initialSl !== null) {
      riskPts = direction === 'short' ? (initialSl - entry) : (entry - initialSl);
      if (riskPts <= 0) invalidSl = true;
    }

    let plannedR = null;
    if (!invalidSl && riskPts > 0 && tp !== null) {
      plannedR = (direction === 'short' ? (entry - tp) : (tp - entry)) / riskPts;
    }

    const legRs = validLegs.map((l) => {
      const q = toNum(l.qty), p = toNum(l.price);
      if (invalidSl || !riskPts || riskPts <= 0) return { qty: q, price: p, r: null, label: l.label || '' };
      const lr = (direction === 'short' ? (entry - p) : (p - entry)) / riskPts;
      return { qty: q, price: p, r: lr, label: l.label || '' };
    });

    let realizedR = null;
    if (!invalidSl && riskPts > 0 && avgExit !== null) {
      realizedR = (direction === 'short' ? (entry - avgExit) : (avgExit - entry)) / riskPts;
    }
    return { riskPts, invalidSl, sumQty, avgExit, plannedR, realizedR, legRs };
  }

  function tradeOutcome(t) {
    const metric = Number.isFinite(t.realizedR) ? t.realizedR : (Number.isFinite(t.pnlUsd) ? t.pnlUsd : 0);
    if (Math.abs(metric) < 0.05 && Number.isFinite(t.realizedR)) return 'be';
    if (metric === 0) return 'be';
    return metric > 0 ? 'win' : 'loss';
  }

  function sampleGuard(n) {
    if (n === 0) return { label: 'بدون داده', cls: '', reliable: false };
    if (n < 15) return { label: `نمونه کم (${n}/25)`, cls: 'badge-warn', reliable: false };
    if (n < 25) return { label: `در حال تثبیت (${n}/25)`, cls: 'badge-warn', reliable: false };
    return { label: `معتبر (N=${n})`, cls: 'badge-long', reliable: true };
  }

  function computeStats(list, startBal = 20000) {
    const ordered = [...list].sort(sortAsc);
    const n = ordered.length;
    let wins = 0, losses = 0, bes = 0;
    let grossWinUsd = 0, grossLossUsd = 0, totalUsd = 0;
    let grossWinR = 0, grossLossR = 0, totalR = 0;
    const rValues = [];
    const winRs = [], lossRs = [];
    let sumPlannedR = 0, plannedCount = 0;
    let eq = startBal, peak = startBal, maxDdUsd = 0;
    let eqR = 0, peakR = 0, maxDdR = 0;
    let curWinStreak = 0, maxWinStreak = 0, curLossStreak = 0, maxLossStreak = 0;

    for (const t of ordered) {
      const out = tradeOutcome(t);
      if (out === 'win') {
        wins++; curWinStreak++; curLossStreak = 0;
        if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
      } else if (out === 'loss') {
        losses++; curLossStreak++; curWinStreak = 0;
        if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
      } else {
        bes++; curWinStreak = 0; curLossStreak = 0;
      }

      const usd = Number.isFinite(t.pnlUsd) ? t.pnlUsd : 0;
      totalUsd += usd;
      if (usd > 0) grossWinUsd += usd;
      else if (usd < 0) grossLossUsd += Math.abs(usd);

      eq += usd;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDdUsd) maxDdUsd = peak - eq;

      if (Number.isFinite(t.realizedR)) {
        const r = t.realizedR;
        rValues.push(r);
        totalR += r;
        if (r > 0.05) { grossWinR += r; winRs.push(r); }
        else if (r < -0.05) { grossLossR += Math.abs(r); lossRs.push(Math.abs(r)); }
        eqR += r;
        if (eqR > peakR) peakR = eqR;
        if (peakR - eqR > maxDdR) maxDdR = peakR - eqR;
      }
      if (Number.isFinite(t.plannedR)) { sumPlannedR += t.plannedR; plannedCount++; }
    }

    const rCount = rValues.length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : null;
    const avgR = rCount > 0 ? totalR / rCount : null;
    const avgWinR = winRs.length ? (winRs.reduce((a, b) => a + b, 0) / winRs.length) : null;
    const avgLossR = lossRs.length ? (lossRs.reduce((a, b) => a + b, 0) / lossRs.length) : null;
    const profitFactor = grossLossUsd > 0 ? (grossWinUsd / grossLossUsd)
      : (grossLossR > 0 ? (grossWinR / grossLossR) : (grossWinUsd > 0 || grossWinR > 0 ? Infinity : null));
    const avgPlannedR = plannedCount > 0 ? sumPlannedR / plannedCount : null;

    let sqn = null;
    if (rCount >= 5) {
      const mean = avgR;
      const variance = rValues.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (rCount - 1);
      const sd = Math.sqrt(variance);
      if (sd > 0.0001) sqn = (Math.sqrt(Math.min(rCount, 100)) * mean) / sd;
    }

    return {
      n, wins, losses, bes, winRate, totalUsd, totalR, avgR, expectancyR: avgR,
      avgWinR, avgLossR, profitFactor, maxDdUsd, maxDdR, avgPlannedR,
      endingBalance: startBal + totalUsd, rCount, maxWinStreak, maxLossStreak, sqn
    };
  }

  // Multi-Plan Confluence / Combination Performance
  function computePlanCombinations(list, plans) {
    const planOrder = new Map(plans.map((p, idx) => [p.id, idx]));
    const planMap = new Map(plans.map((p) => [p.id, p]));
    const groups = new Map();

    for (const t of list) {
      const pids = getTradePlanIds(t).sort((a, b) => (planOrder.get(a) ?? 99) - (planOrder.get(b) ?? 99));
      if (pids.length < 2) continue; // Focus specifically on 2+ plan Confluences!
      const key = pids.join('__');
      const cur = groups.get(key) || { key, pids, plans: pids.map((id) => planMap.get(id) || { id, name: id, color: '#64748b' }), trades: [] };
      cur.trades.push(t);
      groups.set(key, cur);
    }

    return [...groups.values()].map((g) => ({
      ...g,
      stats: computeStats(g.trades, 0)
    })).sort((a, b) => b.stats.totalR - a.stats.totalR);
  }

  function computeRDistribution(list) {
    const buckets = [
      { key: '< -1R', min: -Infinity, max: -1.05, count: 0, color: '#e11d48' },
      { key: '-1R', min: -1.05, max: -0.25, count: 0, color: '#f43f5e' },
      { key: 'BE (0R)', min: -0.25, max: 0.25, count: 0, color: '#64748b' },
      { key: '+0.5..1.5R', min: 0.25, max: 1.5, count: 0, color: '#38bdf8' },
      { key: '+1.5..2.5R', min: 1.5, max: 2.5, count: 0, color: '#10b981' },
      { key: '+2.5..4R', min: 2.5, max: 4.0, count: 0, color: '#34d399' },
      { key: '+4R+', min: 4.0, max: Infinity, count: 0, color: '#a78bfa' }
    ];
    for (const t of list) {
      if (!Number.isFinite(t.realizedR)) continue;
      const b = buckets.find((x) => t.realizedR >= x.min && t.realizedR < x.max);
      if (b) b.count++;
    }
    return buckets;
  }

  function computeSetAndForget(list) {
    const ordered = [...list].sort(sortAsc);
    const actualPts = [0];
    const sfPts = [0];
    const meta = [{ label: 'شروع' }];
    let accAct = 0, accSf = 0;
    let managedCount = 0, savedCount = 0, cutShortCount = 0;

    for (const t of ordered) {
      if (!Number.isFinite(t.realizedR)) continue;
      const act = t.realizedR;
      const isManaged = t.exitType === 'Trailing SL' || t.exitType === 'Partial' || t.exitType === 'Breakeven' || t.exitType === 'Manual';

      let sf = act;
      if (t.exitType === 'TP' && Number.isFinite(t.plannedR)) {
        sf = t.plannedR;
      } else if (t.exitType === 'Initial SL') {
        sf = -1.0;
      } else if (isManaged) {
        managedCount++;
        if (t.reachedOriginalTp === 'yes' && Number.isFinite(t.plannedR)) {
          sf = t.plannedR;
          if (act < sf - 0.05) cutShortCount++;
        } else if (t.reachedOriginalTp === 'no') {
          sf = -1.0;
          if (act > sf + 0.05) savedCount++;
        } else {
          sf = act;
        }
      }

      accAct += act;
      accSf += sf;
      actualPts.push(accAct);
      sfPts.push(accSf);
      meta.push({ label: `${t.date || ''} • ${t.symbol}`, act, sf, diff: act - sf, exitType: t.exitType || '' });
    }

    return {
      actualPts, sfPts, meta,
      totalActual: accAct,
      totalSf: accSf,
      deltaR: accAct - accSf,
      managedCount, savedCount, cutShortCount
    };
  }

  function computeBehavioral(list) {
    const ordered = [...list].sort(sortAsc);
    const map = new Map();
    let totalMistakeR = 0, totalMistakeUsd = 0, mistakeTrades = 0;

    for (const t of ordered) {
      const tags = Array.isArray(t.mistakes) && t.mistakes.length
        ? t.mistakes
        : (t.followedPlan === false ? ['خروج از قوانین پلن (عمومی)'] : []);
      if (!tags.length) continue;
      mistakeTrades++;
      const r = Number.isFinite(t.realizedR) ? t.realizedR : 0;
      const u = Number.isFinite(t.pnlUsd) ? t.pnlUsd : 0;
      totalMistakeR += r;
      totalMistakeUsd += u;
      for (const tag of tags) {
        const cur = map.get(tag) || { tag, count: 0, sumR: 0, sumUsd: 0 };
        cur.count++;
        cur.sumR += r;
        cur.sumUsd += u;
        map.set(tag, cur);
      }
    }

    let tiltEvents = 0;
    for (let i = 1; i < ordered.length; i++) {
      const prev = ordered[i - 1];
      const cur = ordered[i];
      if (tradeOutcome(prev) === 'loss' && (cur.followedPlan === false || (cur.mistakes || []).includes('معامله انتقامی (Revenge)'))) {
        if (prev.date && cur.date && prev.date === cur.date) tiltEvents++;
      }
    }

    const rows = [...map.values()].sort((a, b) => a.sumR - b.sumR);
    return { rows, totalMistakeR, totalMistakeUsd, mistakeTrades, tiltEvents };
  }

  function computeDayHourHeatmap(list) {
    const days = ['دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه'];
    const hours = [8, 9, 10, 11, 12, 13, 14, 15];
    const grid = {};
    for (let d = 1; d <= 5; d++) {
      grid[d] = {};
      for (const h of hours) grid[d][h] = { sumR: 0, count: 0 };
    }
    for (const t of list) {
      if (!t.date) continue;
      const dt = new Date(t.date + 'T12:00:00');
      const dow = dt.getDay();
      if (dow < 1 || dow > 5) continue;
      const m = String(t.entryTime || '').match(/(\d{2}):(\d{2})/);
      if (!m) continue;
      const hr = parseInt(m[1], 10);
      if (grid[dow] && grid[dow][hr]) {
        grid[dow][hr].count++;
        if (Number.isFinite(t.realizedR)) grid[dow][hr].sumR += t.realizedR;
      }
    }
    return { days, hours, grid };
  }

  window.KE.Analytics = {
    EXIT_LABELS, MISTAKE_TAGS, DEFAULT_SESSIONS,
    toNum, normDigits, sortDesc, sortAsc,
    getTradePlanIds, parseTimeToSec, matchCustomSessions, getTradeSessionIds, getTradeSessionObjects,
    computeGrade, calcMetrics, tradeOutcome, sampleGuard, computeStats, computePlanCombinations,
    computeRDistribution, computeSetAndForget, computeBehavioral, computeDayHourHeatmap
  };
})();
