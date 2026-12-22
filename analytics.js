// KwanEdge v2.0 — Quant, ICT Killzone, Counterfactual Set & Forget & Behavioral Analytics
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
    'خارج از کیل‌زون',
    'خلاف جهت HTF',
    'اورتریدینگ (Overtrading)'
  ];

  const KILLZONES = [
    'Asian Range (20-01)',
    'London Open (02-05)',
    'NY AM Killzone (8:30-11)',
    'Silver Bullet (10-11)',
    'NY Lunch (12-13:30)',
    'NY PM (13:30-16)',
    'Off-Session'
  ];

  function toNum(v) {
    if (v === '' || v === null || v === undefined) return null;
    const n = parseFloat(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  }

  function sortDesc(a, b) {
    const ka = (a.date || '') + ' ' + (a.entryTime || a.createdAt || '');
    const kb = (b.date || '') + ' ' + (b.entryTime || b.createdAt || '');
    return kb.localeCompare(ka);
  }

  function sortAsc(a, b) { return -sortDesc(a, b); }

  function classifyKillzone(entryTime, fallbackSession) {
    const m = String(entryTime || '').match(/(\d{2}):(\d{2})/);
    if (!m) {
      if (fallbackSession === 'London') return 'London Open (02-05)';
      if (fallbackSession === 'NY PM') return 'NY PM (13:30-16)';
      if (fallbackSession === 'Asian') return 'Asian Range (20-01)';
      return 'NY AM Killzone (8:30-11)';
    }
    const mins = parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
    if (mins >= 1200 || mins < 60) return 'Asian Range (20-01)';
    if (mins >= 120 && mins < 300) return 'London Open (02-05)';
    if (mins >= 600 && mins < 660) return 'Silver Bullet (10-11)';
    if (mins >= 510 && mins < 660) return 'NY AM Killzone (8:30-11)';
    if (mins >= 720 && mins < 810) return 'NY Lunch (12-13:30)';
    if (mins >= 810 && mins < 960) return 'NY PM (13:30-16)';
    return 'Off-Session';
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

    // SQN-style stability score: sqrt(N) * mean(R) / std(R)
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

  // R-Distribution Buckets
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

  // Counterfactual Set & Forget vs Actual Trailing/Partial Engine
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
          sf = -1.0; // Would have hit initial SL if untouched!
          if (act > sf + 0.05) savedCount++;
        } else {
          // Unknown: keep conservative parity so unknown doesn't skew delta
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
      deltaR: accAct - accSf, // Positive => trailing/partial ADDED value!
      managedCount, savedCount, cutShortCount
    };
  }

  // Behavioral Mistake Cost & Tilt Detector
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

    // Tilt Detector: losses followed within <= 25 minutes or same day with mistake flag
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

  // Day-of-week x Hour (NY) Heatmap
  function computeDayHourHeatmap(list) {
    const days = ['دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه'];
    const hours = [2, 3, 4, 7, 8, 9, 10, 11, 12, 13, 14, 15];
    const grid = {};
    for (let d = 1; d <= 5; d++) {
      grid[d] = {};
      for (const h of hours) grid[d][h] = { sumR: 0, count: 0 };
    }
    for (const t of list) {
      if (!t.date) continue;
      const dt = new Date(t.date + 'T12:00:00');
      const dow = dt.getDay(); // 1..5 = Mon..Fri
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
    EXIT_LABELS, MISTAKE_TAGS, KILLZONES,
    toNum, sortDesc, sortAsc, classifyKillzone, computeGrade,
    calcMetrics, tradeOutcome, sampleGuard, computeStats,
    computeRDistribution, computeSetAndForget, computeBehavioral, computeDayHourHeatmap
  };
})();
