// KwanEdge v2.0 — Main Application Controller
(() => {
  'use strict';

  const { DB, Analytics, Charts, Reviewer, Sync } = window.KE;
  const APP_VERSION = DB.APP_VERSION || '2.2.1';
  const IS_EXTENSION = (typeof chrome !== 'undefined' && chrome.runtime && !!chrome.runtime.id);
  let deferredInstallPrompt = null;
  const $ = (id) => document.getElementById(id);

  // ================= STATE =================
  let plans = [];
  let sessions = [];
  let paperTrades = [];
  let replayTrades = [];
  let settings = { paper: { ...DB.DEFAULT_SETTINGS.paper }, replay: { ...DB.DEFAULT_SETTINGS.replay } };
  let backupMeta = { paperLastCount: 0, replayLastCount: 0, dismissed: false };

  let currentView = 'hub'; // 'hub' | 'paper' | 'replay' | 'compare'
  let currentTab = 'dashboard'; // 'dashboard' | 'quant' | 'time' | 'trades' | 'settings'
  let tradesViewMode = 'gallery';
  let eqMode = 'R';
  let onlyFollowed = false;
  let cmpOnlyFollowed = false;

  // Calendar state
  const nowDate = new Date();
  let calYear = nowDate.getFullYear();
  let calMonth = nowDate.getMonth();

  // Trade Modal state
  let editingTradeId = null;
  let modalPlanIds = new Set();
  let modalSessionIds = new Set();
  let modalDir = 'long';
  let modalExitType = 'TP';
  let modalReachedTp = 'unknown';
  let modalMistakes = new Set();
  let modalChecklist = new Set();
  let modalLegs = [];
  let modalSlots = [
    { tag: 'چارت ورود (LTF)', id: '', dataUrl: '' },
    { tag: 'چارت تایم بالا (HTF)', id: '', dataUrl: '' },
    { tag: 'نتیجه نهایی (Aftermath)', id: '', dataUrl: '' }
  ];
  let activeSlotIdx = 0;

  // ================= FORMATTERS =================
  function esc(str) {
    return String(str ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtR(n) { return Number.isFinite(n) ? ((n > 0 ? '+' : '') + n.toFixed(2) + 'R') : '—'; }
  function fmtUsd(n) {
    if (!Number.isFinite(n)) return '—';
    const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return (n < 0 ? '-$' : (n > 0 ? '+$' : '$')) + abs;
  }
  function fmtBal(n) { return Number.isFinite(n) ? ('$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })) : '$0.00'; }
  function fmtPrice(n) { return Number.isFinite(n) ? Number(n).toLocaleString('en-US', { maximumFractionDigits: 5 }) : '—'; }
  function wsTitle(ws) { return ws === 'replay' ? 'ریپلی تریدینگ (بک‌تست)' : 'پیپر تریدینگ (لایو بازار)'; }
  function getPlan(id) { return plans.find((p) => p.id === id) || { id: id || '', name: 'بدون پلن', color: '#64748b', checklist: [] }; }
  function getTradePlans(t) {
    const ids = Analytics.getTradePlanIds(t);
    return ids.length ? ids.map(getPlan) : [getPlan('')];
  }
  function renderPlanBadgesHtml(t) {
    return getTradePlans(t).map((p) => `<span class="badge badge-plan" style="border-color:${p.color};color:${p.color}">${esc(p.name)}</span>`).join(' ');
  }
  function renderSessionBadgesHtml(t) {
    const objs = Analytics.getTradeSessionObjects(t, sessions);
    if (!objs.length) return '<span class="badge badge-sess" style="color:#94a3b8">خارج از سشن</span>';
    return objs.map((s) => `<span class="badge badge-sess" style="border-color:${s.color || '#10B981'};color:${s.color || '#6ee7b7'}">${esc(s.name)}</span>`).join(' ');
  }
  function getActiveTrades() { return currentView === 'replay' ? replayTrades : paperTrades; }
  function gradeClass(g) { return g === 'A+' ? 'grade-Ap' : (g === 'A' ? 'grade-A' : (g === 'B' ? 'grade-B' : (g === 'C' ? 'grade-C' : ''))); }

  function toast(msg, ms = 2800) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(window.__keToastTimer);
    window.__keToastTimer = setTimeout(() => el.classList.add('hidden'), ms);
  }

  function focusChartyfi() {
    if (IS_EXTENSION && chrome.runtime.sendMessage) {
      chrome.runtime.sendMessage({ type: 'FOCUS_CHARTYFI' });
    } else {
      window.open('https://chartyfi.ir/', '_blank');
    }
  }

  // ================= LOAD ALL =================
  async function loadAllData() {
    plans = await DB.getMeta('plans', DB.DEFAULT_PLANS);
    if (!Array.isArray(plans) || !plans.length) {
      plans = JSON.parse(JSON.stringify(DB.DEFAULT_PLANS));
      await DB.putMeta('plans', plans);
      await DB.putMeta('plans_ts', new Date().toISOString());
      if (Sync) Sync.scheduleAutoSync(currentView === 'replay' ? 'replay' : 'paper');
    } else {
      plans = plans.map((p) => {
        if (Array.isArray(p.checklist) && p.checklist.length) return p;
        const def = DB.DEFAULT_PLANS.find((d) => d.id === p.id);
        return { ...p, checklist: def ? def.checklist : ['هم‌جهت با بایاس HTF', 'داخل کیل‌زون معتبر', 'رعایت کامل قوانین'] };
      });
    }
    sessions = await DB.getMeta('sessions', null);
    if (!Array.isArray(sessions) || !sessions.length) {
      sessions = JSON.parse(JSON.stringify(DB.DEFAULT_SESSIONS));
      await DB.putMeta('sessions', sessions);
    }
    const ps = await DB.getMeta('paper_settings', DB.DEFAULT_SETTINGS.paper);
    const rs = await DB.getMeta('replay_settings', DB.DEFAULT_SETTINGS.replay);
    settings.paper = { ...DB.DEFAULT_SETTINGS.paper, ...(ps || {}) };
    settings.replay = { ...DB.DEFAULT_SETTINGS.replay, ...(rs || {}) };
    backupMeta = await DB.getMeta('backup_meta', { paperLastCount: 0, replayLastCount: 0, dismissed: false });

    paperTrades = (await DB.getAll('paper_trades')).sort(Analytics.sortDesc);
    replayTrades = (await DB.getAll('replay_trades')).sort(Analytics.sortDesc);
    updateCountsUI();
  }

  function updateCountsUI() {
    $('cntPaper').textContent = paperTrades.length;
    $('cntReplay').textContent = replayTrades.length;
    $('hubPaperCount').textContent = paperTrades.length;
    $('hubReplayCount').textContent = replayTrades.length;

    const pSt = Analytics.computeStats(paperTrades, settings.paper.startingBalance);
    const rSt = Analytics.computeStats(replayTrades, settings.replay.startingBalance);

    $('hubPaperWr').textContent = pSt.winRate !== null ? pSt.winRate.toFixed(1) + '%' : '—';
    $('hubPaperR').textContent = fmtR(pSt.totalR);
    $('hubPaperR').className = 'val num ' + (pSt.totalR >= 0 ? 'text-win' : 'text-loss');

    $('hubReplayWr').textContent = rSt.winRate !== null ? rSt.winRate.toFixed(1) + '%' : '—';
    $('hubReplayR').textContent = fmtR(rSt.totalR);
    $('hubReplayR').className = 'val num ' + (rSt.totalR >= 0 ? 'text-win' : 'text-loss');
  }

  function checkBackupReminder() {
    const bar = $('backupReminderBar');
    if (currentView !== 'paper' && currentView !== 'replay') { bar.classList.add('hidden'); return; }
    if (backupMeta.dismissed) { bar.classList.add('hidden'); return; }
    const count = getActiveTrades().length;
    const last = currentView === 'replay' ? (backupMeta.replayLastCount || 0) : (backupMeta.paperLastCount || 0);
    if (count >= 10 && count - last >= 10) {
      $('backupReminderText').textContent = `💾 یادآور امنیتی: ${count - last} معامله جدید در «${wsTitle(currentView)}» ثبت شده و هنوز بکاپ نگرفته‌اید.`;
      bar.classList.remove('hidden');
    } else {
      bar.classList.add('hidden');
    }
  }

  // ================= VIEW & TAB SWITCHING =================
  function switchView(view) {
    currentView = view;
    if (view === 'hub') {
      document.body.dataset.ws = 'paper';
      $('hubScreen').classList.remove('hidden');
      $('appShell').classList.add('hidden');
      updateCountsUI();
      return;
    }

    document.body.dataset.ws = view;
    $('hubScreen').classList.add('hidden');
    $('appShell').classList.remove('hidden');

    document.querySelectorAll('.sb-ws-btn').forEach((b) => b.classList.toggle('active', b.dataset.switchWs === view));

    if (view === 'compare') {
      $('sbWsSub').textContent = 'مقایسه کنار هم';
      $('topWsIndicator').innerHTML = '⚖️';
      $('topWsHeading').textContent = 'مقایسه کنار هم (بدون ادغام)';
      $('wsBalanceBadge').classList.add('hidden');
      $('adherenceWrap').classList.add('hidden');
      $('newTradeBtn').classList.add('hidden');
      $('sbNav').classList.add('hidden');
      $('sbNavLbl').classList.add('hidden');
      $('workspaceView').classList.add('hidden');
      $('compareView').classList.remove('hidden');
      $('backupReminderBar').classList.add('hidden');
      renderCompareView();
      return;
    }

    const isReplay = view === 'replay';
    $('sbWsSub').textContent = isReplay ? 'ریپلی (بک‌تست)' : 'پیپر (لایو)';
    $('topWsIndicator').innerHTML = isReplay ? '🗂️' : '<span class="live-pulse"></span>';
    $('topWsHeading').textContent = isReplay ? 'دفترچه ریپلی تریدینگ (بک‌تست)' : 'دفترچه پیپر تریدینگ (لایو بازار)';
    $('wsBalanceBadge').classList.remove('hidden');
    $('newTradeBtn').classList.remove('hidden');
    $('sbNav').classList.remove('hidden');
    $('sbNavLbl').classList.remove('hidden');
    $('compareView').classList.add('hidden');
    $('workspaceView').classList.remove('hidden');

    $('settingsTitle').textContent = isReplay ? '⚙️ تنظیمات اختصاصی حساب ریپلی تریدینگ' : '⚙️ تنظیمات اختصاصی حساب پیپر تریدینگ';
    $('backupWsName').textContent = wsTitle(view);

    // Sync calendar month to most recent trade in this workspace
    const list = getActiveTrades();
    if (list[0]?.date && /^\d{4}-\d{2}/.test(list[0].date)) {
      calYear = parseInt(list[0].date.slice(0, 4), 10);
      calMonth = parseInt(list[0].date.slice(5, 7), 10) - 1;
    }

    populateFilterPlans();
    loadSettingsForm();
    setTab(currentTab);
  }

  function setTab(tab) {
    currentTab = tab;
    document.querySelectorAll('.sb-nav-btn, #mobileBottomBar button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    ['Dashboard', 'Quant', 'Time', 'Trades', 'Settings'].forEach((name) => {
      $('tab' + name).classList.toggle('hidden', name.toLowerCase() !== tab);
    });
    $('adherenceWrap').classList.toggle('hidden', tab === 'settings');
    renderActiveWorkspace();
  }

  function renderEmptyBox(targetId) {
    $(targetId).innerHTML = `
      <div class="empty-state">
        <h3>هنوز معامله‌ای در «${wsTitle(currentView)}» ثبت نشده است</h3>
        <p>مستقیماً از پنجره «جزئیات معامله» در <b class="ltr">chartyfi.ir</b> با اکستنشن <b>KwanEdge v2</b> ثبت کنید، دستی وارد کنید یا داده‌های نمونه تستی را بارگذاری کنید.</p>
        <div class="empty-actions">
          <button type="button" class="btn btn-primary" data-empty-act="chartyfi">⚡ دریافت خودکار از چارتیفای</button>
          <button type="button" class="btn" data-empty-act="manual">+ ثبت دستی</button>
          <button type="button" class="btn btn-warn" data-empty-act="sample">🧪 بارگذاری داده نمونه (${currentView === 'replay' ? '۱۰ معامله ریپلی' : '۸ معامله پیپر'})</button>
        </div>
      </div>`;
    $(targetId).querySelector('[data-empty-act="chartyfi"]').onclick = focusChartyfi;
    $(targetId).querySelector('[data-empty-act="manual"]').onclick = () => openTradeModal(null);
    $(targetId).querySelector('[data-empty-act="sample"]').onclick = () => loadSampleData(currentView);
  }

  function renderActiveWorkspace() {
    if (currentView !== 'paper' && currentView !== 'replay') return;
    const rawList = getActiveTrades();
    const s = settings[currentView];
    const stAll = Analytics.computeStats(rawList, s.startingBalance);
    $('wsBalanceBadge').textContent = `موجودی: ${fmtBal(stAll.endingBalance)} (${fmtUsd(stAll.totalUsd)})`;
    checkBackupReminder();

    const filtered = onlyFollowed ? rawList.filter((t) => t.followedPlan !== false) : rawList;

    if (currentTab === 'dashboard') renderDashboard(rawList, filtered, s);
    else if (currentTab === 'quant') renderQuantTab(rawList, filtered);
    else if (currentTab === 'time') renderTimeTab(rawList, filtered);
    else if (currentTab === 'trades') renderTradesTab(rawList);
    else if (currentTab === 'settings') loadSettingsForm();
  }

  // ================= TAB 1: DASHBOARD =================
  function renderDashboard(rawList, filtered, s) {
    if (!rawList.length) {
      $('dashContent').classList.add('hidden');
      renderEmptyBox('dashEmpty');
      return;
    }
    $('dashEmpty').innerHTML = '';
    $('dashContent').classList.remove('hidden');

    const st = Analytics.computeStats(filtered, s.startingBalance);
    const pfStr = st.profitFactor === Infinity ? '∞' : (st.profitFactor !== null ? st.profitFactor.toFixed(2) : '—');
    const excluded = rawList.length - filtered.length;
    $('matrixSubLabel').textContent = onlyFollowed && excluded > 0
      ? `(${excluded} معامله خطای رفتاری حذف شده)`
      : `مجموع: ${filtered.length} معامله`;

    // Hero 3 KPIs (Visual hierarchy!)
    const heroKpis = [
      { lbl: 'امید ریاضی هر معامله (Expectancy)', val: fmtR(st.expectancyR), sub: `از ${st.rCount} معامله دارای SL اولیه معتبر`, cls: (st.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss' },
      { lbl: 'مجموع ریوارد خالص (Total R)', val: fmtR(st.totalR), sub: `سود/زیان دلاری: ${fmtUsd(st.totalUsd)}`, cls: st.totalR >= 0 ? 'text-win' : 'text-loss' },
      { lbl: 'وین‌ریت واقعی (Win Rate)', val: st.winRate !== null ? st.winRate.toFixed(1) + '%' : '—', sub: `${st.wins} برد • ${st.losses} باخت • ${st.bes} BE`, cls: (st.winRate ?? 0) >= 50 ? 'text-win' : 'text-warn' }
    ];
    $('kpiHeroRow').innerHTML = heroKpis.map((k) => `
      <div class="card card-glass kpi-hero">
        <div class="lbl">${k.lbl}</div>
        <div class="val num ${k.cls}">${k.val}</div>
        <div class="sub">${k.sub}</div>
      </div>`).join('');

    // Secondary 4 KPIs
    const subKpis = [
      { lbl: 'پرافیت فکتور', val: pfStr, sub: `هدف میانگین: ${st.avgPlannedR !== null ? st.avgPlannedR.toFixed(2) + 'R' : '—'}`, cls: (st.profitFactor ?? 0) >= 1.5 ? 'text-win' : '' },
      { lbl: 'میانگین برد / باخت (R)', val: `${st.avgWinR !== null ? '+' + st.avgWinR.toFixed(2) : '—'} / ${st.avgLossR !== null ? '-' + st.avgLossR.toFixed(2) : '—'}`, sub: 'نسبت تقارن برد و باخت', cls: '' },
      { lbl: 'حداکثر افت سرمایه (Max DD)', val: `-${st.maxDdR.toFixed(2)}R`, sub: fmtUsd(-st.maxDdUsd), cls: st.maxDdR > 0 ? 'text-loss' : '' },
      { lbl: 'شاخص پایداری (SQN)', val: st.sqn !== null ? st.sqn.toFixed(2) : '—', sub: st.sqn !== null ? (st.sqn >= 2 ? 'پایداری عالی' : st.sqn >= 1 ? 'قابل قبول' : 'نوسانی') : 'حداقل ۵ معامله', cls: (st.sqn ?? 0) >= 2 ? 'text-win' : '' }
    ];
    $('kpiSubRow').innerHTML = subKpis.map((k) => `
      <div class="card kpi-mini">
        <div class="lbl">${k.lbl}</div>
        <div class="val num ${k.cls}">${k.val}</div>
        <div class="sub">${k.sub}</div>
      </div>`).join('');

    // 5-Plan Matrix with Sample Size Guard & Stability Score
    $('planMatrixBody').innerHTML = plans.map((p) => {
      const pList = filtered.filter((t) => Analytics.getTradePlanIds(t).includes(p.id));
      const ps = Analytics.computeStats(pList, 0);
      const sg = Analytics.sampleGuard(ps.n);
      const pf = ps.profitFactor === Infinity ? '∞' : (ps.profitFactor !== null ? ps.profitFactor.toFixed(2) : '—');
      const wrW = ps.winRate !== null ? Math.min(100, Math.max(0, ps.winRate)) : 0;
      const avgWL = (ps.avgWinR !== null || ps.avgLossR !== null)
        ? `<span class="text-win">${ps.avgWinR !== null ? '+' + ps.avgWinR.toFixed(1) : '—'}</span> / <span class="text-loss">${ps.avgLossR !== null ? '-' + ps.avgLossR.toFixed(1) : '—'}</span>`
        : '—';
      return `
        <tr>
          <td><span style="display:inline-flex;align-items:center;gap:7px;direction:ltr"><i style="width:10px;height:10px;border-radius:3px;background:${p.color};display:inline-block"></i><b>${esc(p.name)}</b></span></td>
          <td class="num">${ps.n}</td>
          <td><span class="badge ${sg.cls}">${sg.label}</span></td>
          <td class="num"><span class="text-win">${ps.wins}</span> / <span class="text-loss">${ps.losses}</span> / <span style="color:#94a3b8">${ps.bes}</span></td>
          <td>${ps.winRate !== null ? `<span class="num">${ps.winRate.toFixed(1)}%</span><span class="mini-bar"><span style="width:${wrW}%;background:${p.color}"></span></span>` : '—'}</td>
          <td class="num">${avgWL}</td>
          <td class="num ${(ps.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(ps.expectancyR)}</b></td>
          <td class="num">${pf}</td>
          <td class="num">${ps.sqn !== null ? ps.sqn.toFixed(2) : '—'}</td>
          <td class="num ${ps.totalR >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(ps.totalR)}</b></td>
          <td class="num ${ps.totalUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(ps.totalUsd)}</td>
        </tr>`;
    }).join('');

    // Render Multi-Plan Confluence Combination Table
    const combos = Analytics.computePlanCombinations(filtered, plans);
    if (combos.length && $('planComboCard') && $('planComboBody')) {
      $('planComboCard').classList.remove('hidden');
      $('planComboBody').innerHTML = combos.map((c) => {
        const cs = c.stats;
        const badges = c.plans.map((p) => `<span class="badge badge-plan" style="border-color:${p.color};color:${p.color}">${esc(p.name)}</span>`).join(' <span style="color:var(--text-muted)">+</span> ');
        return `
          <tr>
            <td><div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">${badges}</div></td>
            <td class="num">${cs.n}</td>
            <td class="num"><span class="text-win">${cs.wins}</span> / <span class="text-loss">${cs.losses}</span> / <span style="color:#94a3b8">${cs.bes}</span></td>
            <td class="num">${cs.winRate !== null ? cs.winRate.toFixed(1) + '%' : '—'}</td>
            <td class="num ${(cs.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(cs.expectancyR)}</b></td>
            <td class="num ${cs.totalR >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(cs.totalR)}</b></td>
            <td class="num ${cs.totalUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(cs.totalUsd)}</td>
          </tr>`;
      }).join('');
    } else if ($('planComboCard')) {
      $('planComboCard').classList.add('hidden');
    }

    $('streakBox').innerHTML = `
      <div style="background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.28);border-radius:10px;padding:8px 10px;text-align:center">
        <div style="font-size:10.5px;color:var(--text-dim)">بیشترین برد متوالی</div>
        <b class="num text-win" style="font-size:17px">${st.maxWinStreak} معامله</b>
      </div>
      <div style="background:rgba(244,63,94,0.1);border:1px solid rgba(244,63,94,0.28);border-radius:10px;padding:8px 10px;text-align:center">
        <div style="font-size:10.5px;color:var(--text-dim)">بیشترین باخت متوالی</div>
        <b class="num text-loss" style="font-size:17px">${st.maxLossStreak} معامله</b>
      </div>`;

    const buckets = Analytics.computeRDistribution(filtered);
    requestAnimationFrame(() => {
      Charts.drawEquity($('equityCanvas'), $('equityTooltip'), $('equityLegend'), filtered, plans, eqMode, () => renderActiveWorkspace());
      Charts.drawRHistogram($('rDistCanvas'), buckets);
    });
  }

  // ================= TAB 2: QUANT, SET & FORGET, GRADES, MISTAKES =================
  function renderQuantTab(rawList, filtered) {
    if (!rawList.length) {
      $('quantContent').classList.add('hidden');
      renderEmptyBox('quantEmpty');
      return;
    }
    $('quantEmpty').innerHTML = '';
    $('quantContent').classList.remove('hidden');

    const sf = Analytics.computeSetAndForget(filtered);
    const verdict = sf.deltaR > 0.1
      ? `مدیریت معامله تو +${sf.deltaR.toFixed(2)}R سود اضافه ساخته است`
      : (sf.deltaR < -0.1 ? `مدیریت زودهنگام ${sf.deltaR.toFixed(2)}R از سودت را کاهش داده است` : 'عملکرد تقریباً برابر با Set & Forget');

    $('sfSummaryRow').innerHTML = `
      <div class="card kpi-mini"><div class="lbl">مجموع R واقعی تو</div><div class="val num ${sf.totalActual >= 0 ? 'text-win' : 'text-loss'}">${fmtR(sf.totalActual)}</div><div class="sub">${sf.managedCount} معامله مدیریت‌شده</div></div>
      <div class="card kpi-mini"><div class="lbl">مجموع R سناریو Set &amp; Forget</div><div class="val num" style="color:#fbbf24">${fmtR(sf.totalSf)}</div><div class="sub">اگر پس از ورود دست نمی‌زدی</div></div>
      <div class="card kpi-mini"><div class="lbl">ارزش افزوده مدیریت (Delta)</div><div class="val num ${sf.deltaR >= 0 ? 'text-win' : 'text-loss'}">${fmtR(sf.deltaR)}</div><div class="sub">${verdict}</div></div>
      <div class="card kpi-mini"><div class="lbl">نجات از ضرر / جا ماندن از TP</div><div class="val num"><span class="text-win">${sf.savedCount}</span> / <span class="text-warn">${sf.cutShortCount}</span></div><div class="sub">برای دقت، «رسیدن به TP» را ثبت کن</div></div>
    `;

    // Grade Breakdown
    const grades = ['A+', 'A', 'B', 'C', 'بدون گرید'];
    $('gradeTableBody').innerHTML = grades.map((g) => {
      const gl = filtered.filter((t) => (t.grade || 'بدون گرید') === g);
      if (!gl.length) return '';
      const gs = Analytics.computeStats(gl, 0);
      return `
        <tr>
          <td>${g === 'بدون گرید' ? '<span style="color:var(--text-muted)">بدون گرید</span>' : `<span class="badge badge-grade ${gradeClass(g)}">${g}</span>`}</td>
          <td class="num">${gs.n}</td>
          <td class="num">${gs.winRate !== null ? gs.winRate.toFixed(1) + '%' : '—'}</td>
          <td class="num ${(gs.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(gs.expectancyR)}</b></td>
          <td class="num ${gs.totalR >= 0 ? 'text-win' : 'text-loss'}">${fmtR(gs.totalR)}</td>
          <td class="num ${gs.totalUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(gs.totalUsd)}</td>
        </tr>`;
    }).filter(Boolean).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">هنوز چک‌لیست ستاپ برای معاملات تیک نخورده است</td></tr>';

    // Exit Types
    $('exitTypeBody').innerHTML = Object.keys(Analytics.EXIT_LABELS).map((ek) => {
      const el = filtered.filter((t) => (t.exitType || 'TP') === ek);
      if (!el.length) return '';
      const es = Analytics.computeStats(el, 0);
      return `
        <tr>
          <td>${Analytics.EXIT_LABELS[ek]}</td>
          <td class="num">${es.n}</td>
          <td class="num ${(es.avgR ?? 0) >= 0 ? 'text-win' : 'text-loss'}">${fmtR(es.avgR)}</td>
          <td class="num ${es.totalR >= 0 ? 'text-win' : 'text-loss'}">${fmtR(es.totalR)}</td>
          <td class="num ${es.totalUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(es.totalUsd)}</td>
        </tr>`;
    }).filter(Boolean).join('');

    // Behavioral Mistake Cost (always evaluated on rawList so user sees real cost!)
    const beh = Analytics.computeBehavioral(rawList);
    $('mistakeTotalCost').innerHTML = beh.mistakeTrades
      ? `هزینه کل (${beh.mistakeTrades} معامله): <b class="num text-loss">${fmtR(beh.totalMistakeR)} (${fmtUsd(beh.totalMistakeUsd)})</b>`
      : 'بدون خطای رفتاری ثبت‌شده 🎉';
    $('mistakeTableBody').innerHTML = beh.rows.map((r) => `
      <tr>
        <td><span class="badge badge-mistake">${esc(r.tag)}</span></td>
        <td class="num">${r.count}</td>
        <td class="num ${r.sumR >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(r.sumR)}</b></td>
        <td class="num ${r.sumUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(r.sumUsd)}</td>
      </tr>`).join('') || '<tr><td colspan="4" style="text-align:center;color:var(--text-muted)">خطای رفتاری ثبت نشده است</td></tr>';

    const needFix = rawList.filter((t) => t.needsSlFix || t.initialSl === null).length;
    const unknownSf = rawList.filter((t) => (t.exitType === 'Trailing SL' || t.exitType === 'Partial') && (!t.reachedOriginalTp || t.reachedOriginalTp === 'unknown')).length;
    $('tiltSummary').innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;font-size:12.5px">
        <div style="display:flex;justify-content:space-between;padding:8px 10px;border-radius:9px;background:rgba(8,12,21,0.55)">
          <span>رویدادهای Tilt (خطا بلافاصله پس از باخت در همان روز)</span>
          <b class="num ${beh.tiltEvents ? 'text-loss' : 'text-win'}">${beh.tiltEvents} مورد</b>
        </div>
        <div style="display:flex;justify-content:space-between;padding:8px 10px;border-radius:9px;background:rgba(8,12,21,0.55)">
          <span>معاملات نیازمند اصلاح SL اولیه (1R)</span>
          <b class="num ${needFix ? 'text-warn' : 'text-win'}">${needFix} مورد</b>
        </div>
        <div style="display:flex;justify-content:space-between;padding:8px 10px;border-radius:9px;background:rgba(8,12,21,0.55)">
          <span>معاملات تریل/پله بدون وضعیت «رسیدن به TP»</span>
          <b class="num ${unknownSf ? 'text-warn' : 'text-win'}">${unknownSf} مورد</b>
        </div>
      </div>`;

    requestAnimationFrame(() => {
      Charts.drawSetAndForget($('sfCanvas'), $('sfTooltip'), $('sfLegend'), sf, () => renderActiveWorkspace());
    });
  }

  // ================= TAB 3: KILLZONES, HEATMAP & CALENDAR =================
  function renderTimeTab(rawList, filtered) {
    if (!rawList.length) {
      $('timeContent').classList.add('hidden');
      renderEmptyBox('timeEmpty');
      return;
    }
    $('timeEmpty').innerHTML = '';
    $('timeContent').classList.remove('hidden');

    Charts.renderMonthlyCalendar($('calendarGrid'), $('calMonthLabel'), filtered, calYear, calMonth);

    const kzStats = sessions.map((s) => {
      const list = filtered.filter((t) => Analytics.getTradeSessionIds(t, sessions).includes(s.id));
      return { name: s.name, range: `${s.start} - ${s.end}`, color: s.color || '#10B981', ...Analytics.computeStats(list, 0) };
    });
    const offList = filtered.filter((t) => Analytics.getTradeSessionIds(t, sessions).length === 0);
    if (offList.length > 0) {
      kzStats.push({ name: 'خارج از سشن', range: '—', color: '#64748b', ...Analytics.computeStats(offList, 0) });
    }

    $('kzTableBody').innerHTML = kzStats.map((x) => `
      <tr>
        <td><span style="display:inline-flex;align-items:center;gap:6px"><i style="width:9px;height:9px;border-radius:3px;background:${x.color};display:inline-block"></i><b>${esc(x.name)}</b></span></td>
        <td class="ltr" style="font-size:11px;color:var(--text-dim)">${esc(x.range)}</td>
        <td class="num">${x.n}</td>
        <td class="num">${x.winRate !== null ? x.winRate.toFixed(1) + '%' : '—'}</td>
        <td class="num ${(x.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}">${fmtR(x.expectancyR)}</td>
        <td class="num ${x.totalR >= 0 ? 'text-win' : 'text-loss'}"><b>${fmtR(x.totalR)}</b></td>
      </tr>`).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--text-muted)">داده‌ای ثبت نشده</td></tr>';

    const hm = Analytics.computeDayHourHeatmap(filtered);
    Charts.renderDayHourHeatmap($('dayHourHeatmap'), hm);

    requestAnimationFrame(() => {
      Charts.drawKillzoneBars($('kzCanvas'), kzStats, currentView === 'replay' ? '#38bdf8' : '#10b981');
    });
  }

  // ================= TAB 4: TRADES LOG & LAZY GALLERY =================
  let lastFilteredIds = [];

  async function renderTradesTab(rawList) {
    const q = $('fltSearch').value.trim().toLowerCase();
    const fp = $('fltPlan').value;
    const fs = $('fltSession') ? $('fltSession').value : '';
    const fd = $('fltDir').value;
    const fr = $('fltResult').value;
    const fg = $('fltGrade').value;
    const ff = $('fltFlag').value;

    const list = rawList.filter((t) => {
      if (onlyFollowed && t.followedPlan === false) return false;
      if (fp && !Analytics.getTradePlanIds(t).includes(fp)) return false;
      if (fs) {
        const tSids = Analytics.getTradeSessionIds(t, sessions);
        if (fs === '__off__' && tSids.length > 0) return false;
        if (fs !== '__off__' && !tSids.includes(fs)) return false;
      }
      if (fd && t.direction !== fd) return false;
      if (fr && Analytics.tradeOutcome(t) !== fr) return false;
      if (fg && (t.grade || '') !== fg) return false;
      if (ff === 'slfix' && !(t.needsSlFix || t.initialSl === null)) return false;
      if (ff === 'mistake' && !(t.followedPlan === false || (t.mistakes && t.mistakes.length))) return false;
      if (ff === 'noimg' && t.imageRefs && t.imageRefs.length > 0) return false;
      if (q) {
        const hay = `${t.symbol} ${t.notes} ${t.tradeNo} ${getTradePlans(t).map((x) => x.name).join(' ')} ${Analytics.getTradeSessionObjects(t, sessions).map((x) => x.name).join(' ')} ${(t.mistakes || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    lastFilteredIds = list.map((t) => t.id);

    if (!list.length) {
      $('tradesGallery').innerHTML = '';
      $('tradesTableBody').innerHTML = '';
      $('tradesGallery').classList.add('hidden');
      $('tradesTableWrap').classList.add('hidden');
      $('tradesEmpty').innerHTML = `<div class="empty-state"><h3>معامله‌ای با این فیلتر پیدا نشد</h3><p>فیلترها را پاک کنید یا معامله جدیدی ثبت کنید.</p></div>`;
      return;
    }
    $('tradesEmpty').innerHTML = '';
    $('viewGalleryBtn').classList.toggle('btn-primary', tradesViewMode === 'gallery');
    $('viewTableBtn').classList.toggle('btn-primary', tradesViewMode === 'table');

    if (tradesViewMode === 'gallery') {
      $('tradesTableWrap').classList.add('hidden');
      $('tradesGallery').classList.remove('hidden');
      $('tradesGallery').innerHTML = list.map((t) => {
        const p = getPlan(t.planId);
        const out = Analytics.tradeOutcome(t);
        const rCls = out === 'win' ? 'text-win' : (out === 'loss' ? 'text-loss' : '');
        const imgCount = (t.imageRefs || []).length;
        const firstRefId = t.imageRefs?.[0]?.id || '';
        return `
          <div class="trade-card" data-tid="${t.id}">
            <div class="trade-card-img" data-lazy-img="${esc(firstRefId)}">
              <span>${imgCount ? 'در حال بارگذاری چارت...' : 'بدون تصویر چارت'}</span>
              ${imgCount > 1 ? `<span class="img-count-badge">${imgCount} تصویر</span>` : ''}
            </div>
            <div class="trade-card-body">
              <div class="trade-card-top">
                <b class="ltr">${esc(t.symbol)} <small style="color:var(--text-muted)">${t.tradeNo ? '#' + esc(t.tradeNo) : ''}</small></b>
                <b class="num ${rCls}" style="font-size:15px">${fmtR(t.realizedR)}</b>
              </div>
              <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center">
                <span class="badge ${t.direction === 'short' ? 'badge-short' : 'badge-long'}">${t.direction === 'short' ? 'فروش' : 'خرید'}</span>
                ${renderPlanBadgesHtml(t)}
                ${t.grade ? `<span class="badge badge-grade ${gradeClass(t.grade)}">${esc(t.grade)}</span>` : ''}
                ${(t.needsSlFix || t.initialSl === null) ? '<span class="badge badge-warn">اصلاح SL</span>' : ''}
                ${t.followedPlan === false ? '<span class="badge badge-mistake">خطا</span>' : ''}
              </div>
              <div class="trade-card-meta">
                <span style="display:flex;align-items:center;gap:4px;flex-wrap:wrap"><span class="ltr">${esc(t.date || '')}</span> ${renderSessionBadgesHtml(t)}</span>
                <span class="num ${t.pnlUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(t.pnlUsd)}</span>
              </div>
              <div class="trade-card-meta">
                <span>${Analytics.EXIT_LABELS[t.exitType || 'TP'] || esc(t.exitType)}</span>
                <span>SL اولیه: <b class="num">${fmtPrice(t.initialSl)}</b></span>
              </div>
            </div>
          </div>`;
      }).join('');

      $('tradesGallery').querySelectorAll('.trade-card').forEach((card) => {
        card.onclick = () => Reviewer.open(lastFilteredIds, card.dataset.tid);
      });

      // Lazy-load thumbnails cleanly from `trade_images` store
      const lazyBoxes = [...$('tradesGallery').querySelectorAll('[data-lazy-img]')];
      for (const box of lazyBoxes) {
        const imgId = box.dataset.lazyImg;
        if (!imgId) continue;
        DB.getImageDataUrl(imgId).then((dataUrl) => {
          if (dataUrl && box.isConnected) {
            const badge = box.querySelector('.img-count-badge');
            box.innerHTML = `<img src="${dataUrl}" alt="chart">` + (badge ? badge.outerHTML : '');
          }
        });
      }
    } else {
      $('tradesGallery').classList.add('hidden');
      $('tradesTableWrap').classList.remove('hidden');
      $('tradesTableBody').innerHTML = list.map((t) => {
        const p = getPlan(t.planId);
        const out = Analytics.tradeOutcome(t);
        const rCls = out === 'win' ? 'text-win' : (out === 'loss' ? 'text-loss' : '');
        return `
          <tr style="cursor:pointer" data-tid="${t.id}">
            <td class="ltr">${esc(t.date || '')}</td>
            <td class="num">${esc(t.tradeNo || '—')}</td>
            <td class="ltr"><b>${esc(t.symbol)}</b></td>
            <td><span class="badge ${t.direction === 'short' ? 'badge-short' : 'badge-long'}">${t.direction === 'short' ? 'فروش' : 'خرید'}</span></td>
            <td><div style="display:flex;gap:4px;flex-wrap:wrap">${renderPlanBadgesHtml(t)}</div></td>
            <td>${t.grade ? `<span class="badge badge-grade ${gradeClass(t.grade)}">${esc(t.grade)}</span>` : '—'}</td>
            <td class="ltr">${fmtPrice(t.entry)} → ${fmtPrice(t.exit)}</td>
            <td class="num ${(t.needsSlFix || t.initialSl === null) ? 'text-warn' : ''}">${fmtPrice(t.initialSl)}</td>
            <td>${Analytics.EXIT_LABELS[t.exitType || 'TP'] || esc(t.exitType)}</td>
            <td class="num ${rCls}"><b>${fmtR(t.realizedR)}</b></td>
            <td class="num ${t.pnlUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(t.pnlUsd)}</td>
            <td>
              ${(t.needsSlFix || t.initialSl === null) ? '<span class="badge badge-warn">SL</span> ' : ''}
              ${t.followedPlan === false ? '<span class="badge badge-mistake">خطا</span>' : '<span style="color:#6ee7b7">✓</span>'}
            </td>
          </tr>`;
      }).join('');
      $('tradesTableBody').querySelectorAll('tr').forEach((r) => {
        r.onclick = () => Reviewer.open(lastFilteredIds, r.dataset.tid);
      });
    }
  }

  // ================= COMPARE VIEW =================
  function renderCompareView() {
    const pList = cmpOnlyFollowed ? paperTrades.filter((t) => t.followedPlan !== false) : paperTrades;
    const rList = cmpOnlyFollowed ? replayTrades.filter((t) => t.followedPlan !== false) : replayTrades;
    const ps = Analytics.computeStats(pList, settings.paper.startingBalance);
    const rs = Analytics.computeStats(rList, settings.replay.startingBalance);

    const cardHtml = (title, accent, st, note) => `
      <div class="card" style="border-color:${accent}">
        <div class="card-title"><span style="color:${accent}">${title}</span><span class="badge" style="background:rgba(8,12,21,0.75)">${note}</span></div>
        <div class="form-grid-3">
          <div><div style="font-size:11px;color:var(--text-dim)">تعداد</div><b class="num" style="font-size:20px">${st.n}</b></div>
          <div><div style="font-size:11px;color:var(--text-dim)">وین‌ریت</div><b class="num" style="font-size:20px">${st.winRate !== null ? st.winRate.toFixed(1) + '%' : '—'}</b></div>
          <div><div style="font-size:11px;color:var(--text-dim)">امید ریاضی</div><b class="num ${(st.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}" style="font-size:20px">${fmtR(st.expectancyR)}</b></div>
          <div><div style="font-size:11px;color:var(--text-dim)">مجموع R</div><b class="num ${st.totalR >= 0 ? 'text-win' : 'text-loss'}">${fmtR(st.totalR)}</b></div>
          <div><div style="font-size:11px;color:var(--text-dim)">سود/زیان ($)</div><b class="num ${st.totalUsd >= 0 ? 'text-win' : 'text-loss'}">${fmtUsd(st.totalUsd)}</b></div>
          <div><div style="font-size:11px;color:var(--text-dim)">Max DD (R)</div><b class="num text-loss">-${st.maxDdR.toFixed(2)}R</b></div>
        </div>
      </div>`;
    $('compareCards').innerHTML =
      cardHtml('🔵 ریپلی تریدینگ (بک‌تست)', '#38bdf8', rs, 'replay_trades') +
      cardHtml('🟢 پیپر تریدینگ (لایو)', '#10b981', ps, 'paper_trades');

    $('comparePlanBody').innerHTML = plans.map((p) => {
      const rp = Analytics.computeStats(rList.filter((t) => Analytics.getTradePlanIds(t).includes(p.id)), 0);
      const pp = Analytics.computeStats(pList.filter((t) => Analytics.getTradePlanIds(t).includes(p.id)), 0);
      const delta = (pp.winRate !== null && rp.winRate !== null) ? (pp.winRate - rp.winRate) : null;
      return `
        <tr>
          <td><span style="display:inline-flex;align-items:center;gap:6px;direction:ltr"><i style="width:9px;height:9px;border-radius:3px;background:${p.color};display:inline-block"></i><b>${esc(p.name)}</b></span></td>
          <td class="num">${rp.n}</td>
          <td class="num">${rp.winRate !== null ? rp.winRate.toFixed(1) + '%' : '—'}</td>
          <td class="num ${(rp.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}">${fmtR(rp.expectancyR)}</td>
          <td class="num">${pp.n}</td>
          <td class="num">${pp.winRate !== null ? pp.winRate.toFixed(1) + '%' : '—'}</td>
          <td class="num ${(pp.expectancyR ?? 0) >= 0 ? 'text-win' : 'text-loss'}">${fmtR(pp.expectancyR)}</td>
          <td class="num ${delta === null ? '' : (delta >= 0 ? 'text-win' : 'text-loss')}">${delta !== null ? (delta > 0 ? '+' : '') + delta.toFixed(1) + '%' : '—'}</td>
        </tr>`;
    }).join('');
  }

  // ================= REVIEWER SIDE RENDERER =================
  function renderReviewerSide(t) {
    const p = getPlan(t.planId);
    const otherWs = currentView === 'paper' ? 'replay' : 'paper';
    $('revTitle').textContent = `${t.symbol} ${t.tradeNo ? '#' + t.tradeNo : ''} — ${wsTitle(currentView)}`;
    $('revMoveWsBtn').textContent = `⇄ انتقال به ${otherWs === 'replay' ? 'ریپلی' : 'پیپر'}`;

    $('quickSlInput').value = t.initialSl ?? '';
    const updatePreview = () => {
      const sl = Analytics.toNum($('quickSlInput').value);
      const legs = t.exitLegs?.length ? t.exitLegs : (t.exit !== null ? [{ qty: t.qty || 1, price: t.exit }] : []);
      const m = Analytics.calcMetrics(t.entry, sl, t.tp, t.direction, t.qty || 1, legs);
      $('quickSlPreview').innerHTML = (m.invalidSl || sl === null)
        ? `⚠️ حد ضرر اولیه باید ${t.direction === 'short' ? 'بالاتر' : 'پایین‌تر'} از ورود (${fmtPrice(t.entry)}) باشد.`
        : `1R: <b class="num">${m.riskPts.toFixed(2)} pt</b> • هدف: <b class="num">${m.plannedR !== null ? m.plannedR.toFixed(2) + 'R' : '—'}</b> • واقعی: <b class="num">${fmtR(m.realizedR)}</b>`;
    };
    updatePreview();
    $('quickSlInput').oninput = updatePreview;

    $('quickSlSaveBtn').onclick = async () => {
      const newSl = Analytics.toNum($('quickSlInput').value);
      const legs = t.exitLegs?.length ? t.exitLegs : (t.exit !== null ? [{ qty: t.qty || 1, price: t.exit }] : []);
      const m = Analytics.calcMetrics(t.entry, newSl, t.tp, t.direction, t.qty || 1, legs);
      const next = {
        ...t,
        initialSl: newSl,
        riskPoints: (!m.invalidSl && m.riskPts > 0) ? m.riskPts : null,
        plannedR: m.plannedR,
        realizedR: m.realizedR,
        needsSlFix: m.invalidSl || newSl === null,
        updatedAt: new Date().toISOString()
      };
      await DB.putOne(DB.getStoreName(currentView), next);
      await loadAllData();
      renderActiveWorkspace();
      Reviewer.refreshCurrent();
      if (Sync) Sync.scheduleAutoSync(currentView);
      toast('حد ضرر اولیه اصلاح و R:R کل داشبورد بازمحاسبه شد.');
    };

    // Quick Set & Forget toggle pills
    $('revSfPills').querySelectorAll('.seg-pill').forEach((btn) => {
      btn.classList.toggle('active', (t.reachedOriginalTp || 'unknown') === btn.dataset.val);
      btn.onclick = async () => {
        const next = { ...t, reachedOriginalTp: btn.dataset.val, updatedAt: new Date().toISOString() };
        await DB.putOne(DB.getStoreName(currentView), next);
        await loadAllData();
        renderActiveWorkspace();
        Reviewer.refreshCurrent();
        if (Sync) Sync.scheduleAutoSync(currentView);
        toast('وضعیت Set & Forget به‌روزرسانی شد.');
      };
    });

    const out = Analytics.tradeOutcome(t);
    const rCls = out === 'win' ? 'text-win' : (out === 'loss' ? 'text-loss' : '');
    $('revInfoCard').innerHTML = `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12px">
        <div><span style="color:var(--text-muted)">پلن‌ها و گرید:</span><br>
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px">
            ${renderPlanBadgesHtml(t)}
            ${t.grade ? `<span class="badge badge-grade ${gradeClass(t.grade)}">${esc(t.grade)}</span>` : ''}
          </div>
        </div>
        <div><span style="color:var(--text-muted)">نتیجه واقعی:</span><br><b class="num ${rCls}" style="font-size:15px">${fmtR(t.realizedR)} (${fmtUsd(t.pnlUsd)})</b></div>
        <div><span style="color:var(--text-muted)">ورود → خروج:</span><br><b class="ltr">${fmtPrice(t.entry)} → ${fmtPrice(t.exit)}</b></div>
        <div><span style="color:var(--text-muted)">R:R هدف پلن:</span><br><b class="num" style="color:#38bdf8">${Number.isFinite(t.plannedR) ? t.plannedR.toFixed(2) + 'R' : '—'}</b></div>
        <div><span style="color:var(--text-muted)">SL اولیه / تریل:</span><br><b class="ltr">${fmtPrice(t.initialSl)} / ${fmtPrice(t.trailingSl)}</b></div>
        <div><span style="color:var(--text-muted)">حد سود (TP):</span><br><b class="num">${fmtPrice(t.tp)}</b></div>
        <div><span style="color:var(--text-muted)">خروج / مدت:</span><br><b>${Analytics.EXIT_LABELS[t.exitType || 'TP'] || esc(t.exitType)}</b> ${t.duration ? `<small class="ltr">(${esc(t.duration)})</small>` : ''}</div>
        <div><span style="color:var(--text-muted)">سشن / ماکرو (NY):</span><br><div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:3px">${renderSessionBadgesHtml(t)}</div></div>
      </div>
      ${(t.mistakes && t.mistakes.length) ? `<div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px">${t.mistakes.map((m) => `<span class="badge badge-mistake">${esc(m)}</span>`).join('')}</div>` : ''}
    `;

    if (t.exitLegs && t.exitLegs.length > 1) {
      const m = Analytics.calcMetrics(t.entry, t.initialSl, t.tp, t.direction, t.qty || 1, t.exitLegs);
      $('revLegsCard').classList.remove('hidden');
      $('revLegsCard').innerHTML = `<b style="font-size:12px;display:block;margin-bottom:5px">پله‌های خروج (${t.exitLegs.length})</b>` +
        m.legRs.map((l, i) => `<div style="display:flex;justify-content:space-between;font-size:11.5px;padding:3px 0;border-bottom:1px solid var(--border)">
          <span>پله ${i + 1}: <b class="num">${l.qty} لات</b> در <b class="num">${fmtPrice(l.price)}</b></span>
          <b class="num ${(l.r ?? 0) >= 0 ? 'text-win' : 'text-loss'}">${fmtR(l.r)}</b>
        </div>`).join('');
    } else {
      $('revLegsCard').classList.add('hidden');
    }

    $('revNotesCard').innerHTML = `<b style="color:#e2e8f0;display:block;margin-bottom:4px">یادداشت تحلیلی</b>${t.notes ? esc(t.notes).replace(/\n/g, '<br>') : 'یادداشتی ثبت نشده است.'}`;
  }

  // ================= TRADE MODAL (PILLS + CHECKLIST + MULTI-IMAGE) =================
  function populateFilterPlans() {
    $('fltPlan').innerHTML = '<option value="">همه پلن‌ها</option>' +
      plans.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    if ($('fltSession')) {
      $('fltSession').innerHTML = '<option value="">همه سشن‌ها</option>' +
        sessions.map((s) => `<option value="${esc(s.id)}">${esc(s.name)} (${esc(s.start)}-${esc(s.end)})</option>`).join('') +
        '<option value="__off__">خارج از سشن</option>';
    }
  }

  function getMergedChecklistItems() {
    const out = [];
    const seen = new Set();
    for (const pid of modalPlanIds) {
      const p = getPlan(pid);
      for (const item of (p.checklist || [])) {
        if (item && !seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
    }
    return out;
  }

  function renderModalPlanPills() {
    if ($('tmPlanCount')) $('tmPlanCount').textContent = `${modalPlanIds.size} پلن انتخاب شده`;
    $('tmPlanPills').innerHTML = plans.map((p) => {
      const act = modalPlanIds.has(p.id) ? 'active' : '';
      return `<button type="button" class="seg-pill ltr ${act}" data-pid="${esc(p.id)}" style="${act ? `border-color:${p.color};color:${p.color}` : ''}">${act ? '✓ ' : ''}${esc(p.name)}</button>`;
    }).join('');
    $('tmPlanPills').querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => {
        const pid = b.dataset.pid;
        if (modalPlanIds.has(pid)) {
          if (modalPlanIds.size > 1) modalPlanIds.delete(pid);
        } else {
          modalPlanIds.add(pid);
        }
        renderModalPlanPills();
        renderModalChecklist();
      };
    });
  }

  function renderModalSessionPills() {
    const box = $('tmSessionPills');
    if (!box) return;
    box.innerHTML = sessions.map((s) => {
      const act = modalSessionIds.has(s.id) ? 'active' : '';
      const clr = s.color || '#10B981';
      return `<button type="button" class="seg-pill ${act}" data-sid="${esc(s.id)}" style="${act ? `border-color:${clr};color:${clr}` : ''}">${act ? '✓ ' : ''}${esc(s.name)} <small class="ltr" style="opacity:0.75">(${esc(s.start)}-${esc(s.end)})</small></button>`;
    }).join('');
    box.querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => {
        const sid = b.dataset.sid;
        if (modalSessionIds.has(sid)) {
          modalSessionIds.delete(sid);
        } else {
          modalSessionIds.add(sid);
          const sessObj = sessions.find((x) => x.id === sid);
          if (sessObj && /ماکرو|macro/i.test(sessObj.name)) {
            const morning = sessions.find((x) => x.id === 'sess-morning' || x.name.includes('صبح'));
            if (morning) modalSessionIds.add(morning.id);
          }
        }
        renderModalSessionPills();
      };
    });
  }

  function renderModalChecklist() {
    const items = getMergedChecklistItems();
    const box = $('tmChecklistBox');
    if (!items.length) {
      box.innerHTML = '<span style="font-size:12px;color:var(--text-muted)">برای پلن‌های انتخاب‌شده چک‌لیستی تعریف نشده است.</span>';
      $('tmGradeBadge').textContent = '';
      $('tmGradeBadge').className = 'badge badge-grade';
      return;
    }
    // Keep only checked items that belong to current merged checklist
    const validSet = new Set(items);
    const activeCheckedCount = () => [...modalChecklist].filter((x) => validSet.has(x)).length;

    box.innerHTML = items.map((txt, idx) => `
      <label style="display:flex;align-items:center;gap:8px;font-size:12.5px;cursor:pointer">
        <input type="checkbox" class="tm-chk" data-ci="${idx}" ${modalChecklist.has(txt) ? 'checked' : ''} style="accent-color:var(--ws);width:15px;height:15px">
        <span>${esc(txt)}</span>
      </label>`).join('');
    const updateBadge = () => {
      const cnt = activeCheckedCount();
      const grade = cnt ? Analytics.computeGrade(cnt, items.length) : '';
      $('tmGradeBadge').textContent = grade ? `گرید: ${grade}` : 'تیک بزنید';
      $('tmGradeBadge').className = 'badge badge-grade ' + gradeClass(grade);
    };
    updateBadge();
    box.querySelectorAll('.tm-chk').forEach((chk) => {
      chk.onchange = () => {
        const txt = items[+chk.dataset.ci];
        if (chk.checked) modalChecklist.add(txt);
        else modalChecklist.delete(txt);
        updateBadge();
      };
    });
  }

  function renderModalExitPills() {
    $('tmExitPills').innerHTML = Object.entries(Analytics.EXIT_LABELS).map(([k, lbl]) => `
      <button type="button" class="seg-pill ${modalExitType === k ? 'active' : ''}" data-val="${k}">${lbl}</button>
    `).join('');
    $('tmExitPills').querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => { modalExitType = b.dataset.val; renderModalExitPills(); };
    });
  }

  function renderModalMistakes() {
    $('tmMistakePills').innerHTML = Analytics.MISTAKE_TAGS.map((tag) => `
      <button type="button" class="seg-pill mistake ${modalMistakes.has(tag) ? 'active' : ''}" data-m="${esc(tag)}">${esc(tag)}</button>
    `).join('');
    $('tmMistakePills').querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => {
        const m = b.dataset.m;
        if (modalMistakes.has(m)) modalMistakes.delete(m);
        else modalMistakes.add(m);
        if (modalMistakes.size > 0) $('tmFollowed').checked = false;
        renderModalMistakes();
      };
    });
  }

  function renderModalImgSlots() {
    $('tmImgSlots').innerHTML = modalSlots.map((slot, i) => `
      <div class="img-slot ${i === activeSlotIdx ? 'active-slot' : ''}" data-si="${i}">
        <div class="slot-tag">${esc(slot.tag)}</div>
        ${slot.dataUrl
          ? `<img src="${slot.dataUrl}" alt="chart"><div style="margin-top:6px"><button type="button" class="btn btn-sm btn-danger slot-del" data-si="${i}">حذف</button></div>`
          : `<div style="font-size:11px;color:var(--text-muted);margin-top:16px">کلیک برای انتخاب<br>یا انتخاب کادر + Ctrl+V</div>`}
      </div>`).join('');
    $('tmImgSlots').querySelectorAll('.img-slot').forEach((el) => {
      el.onclick = (e) => {
        if (e.target.classList.contains('slot-del')) return;
        const idx = +el.dataset.si;
        if (activeSlotIdx === idx) {
          $('tmImgFile').click();
        } else {
          activeSlotIdx = idx;
          renderModalImgSlots();
        }
      };
      el.ondblclick = () => { activeSlotIdx = +el.dataset.si; $('tmImgFile').click(); };
    });
    $('tmImgSlots').querySelectorAll('.slot-del').forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const i = +btn.dataset.si;
        modalSlots[i] = { ...modalSlots[i], id: '', dataUrl: '' };
        renderModalImgSlots();
      };
    });
  }

  function renderModalLegs() {
    $('legsContainer').innerHTML = modalLegs.map((leg, i) => `
      <div class="leg-row" data-li="${i}">
        <input type="number" step="any" class="ltr leg-qty" placeholder="لات" value="${leg.qty ?? ''}"
          style="background:var(--bg-input);color:#fff;border:1px solid var(--border-metal);border-radius:8px;padding:6px 8px;font-size:12px">
        <input type="number" step="any" class="ltr leg-price" placeholder="قیمت خروج پله ${i + 1}" value="${leg.price ?? ''}"
          style="background:var(--bg-input);color:#fff;border:1px solid var(--border-metal);border-radius:8px;padding:6px 8px;font-size:12px">
        <div class="quick-fills">
          <button type="button" class="qf-be">BE</button>
          <button type="button" class="qf-tp">TP</button>
          <button type="button" class="qf-sl">SL</button>
        </div>
        <span class="num leg-r" style="text-align:center;font-size:12px;font-weight:700;color:var(--text-dim)">—</span>
        <button type="button" class="btn btn-sm btn-danger leg-del" ${modalLegs.length <= 1 ? 'disabled style="opacity:0.35"' : ''}>×</button>
      </div>`).join('');

    $('legsContainer').querySelectorAll('.leg-row').forEach((row) => {
      const idx = +row.dataset.li;
      row.querySelector('.leg-qty').oninput = (e) => { modalLegs[idx].qty = Analytics.toNum(e.target.value); updateModalLiveCalc(); };
      row.querySelector('.leg-price').oninput = (e) => { modalLegs[idx].price = Analytics.toNum(e.target.value); updateModalLiveCalc(); };
      row.querySelector('.qf-be').onclick = () => { const v = Analytics.toNum($('tmEntry').value); if (v !== null) { modalLegs[idx].price = v; renderModalLegs(); updateModalLiveCalc(); } };
      row.querySelector('.qf-tp').onclick = () => { const v = Analytics.toNum($('tmTp').value); if (v !== null) { modalLegs[idx].price = v; renderModalLegs(); updateModalLiveCalc(); } };
      row.querySelector('.qf-sl').onclick = () => { const v = Analytics.toNum($('tmInitSl').value); if (v !== null) { modalLegs[idx].price = v; renderModalLegs(); updateModalLiveCalc(); } };
      row.querySelector('.leg-del').onclick = () => { if (modalLegs.length > 1) { modalLegs.splice(idx, 1); renderModalLegs(); updateModalLiveCalc(); } };
    });
  }

  function updateModalLiveCalc() {
    const entry = Analytics.toNum($('tmEntry').value);
    const initSl = Analytics.toNum($('tmInitSl').value);
    const tp = Analytics.toNum($('tmTp').value);
    const qty = Analytics.toNum($('tmQty').value) ?? 1;
    const m = Analytics.calcMetrics(entry, initSl, tp, modalDir, qty, modalLegs);

    $('legsContainer').querySelectorAll('.leg-row').forEach((row, i) => {
      const el = row.querySelector('.leg-r');
      const lp = Analytics.toNum(modalLegs[i]?.price);
      if (!m.invalidSl && m.riskPts > 0 && lp !== null) {
        const lr = (modalDir === 'short' ? (entry - lp) : (lp - entry)) / m.riskPts;
        el.textContent = fmtR(lr);
        el.style.color = lr > 0 ? '#34d399' : (lr < 0 ? '#fb7185' : '#94a3b8');
      } else { el.textContent = '—'; el.style.color = '#64748b'; }
    });

    const diff = qty - m.sumQty;
    $('legsQtyInfo').innerHTML = Math.abs(diff) < 0.0001
      ? `<span class="text-win">✓ ${m.sumQty} / ${qty} لات</span>`
      : `<span class="text-warn">${m.sumQty} از ${qty} لات</span>`;
    $('tmTrailWarn').classList.toggle('hidden', !m.invalidSl);
    $('tmInitSl').classList.toggle('warn-input', m.invalidSl);
    $('tmRiskPts').textContent = (!m.invalidSl && m.riskPts > 0) ? m.riskPts.toFixed(2) + ' pt' : '—';
    $('tmAvgExit').textContent = m.avgExit !== null ? fmtPrice(m.avgExit) : '—';
    $('tmPlannedR').textContent = m.plannedR !== null ? m.plannedR.toFixed(2) + 'R' : '—';
    const rEl = $('tmRealizedR');
    rEl.textContent = fmtR(m.realizedR);
    rEl.className = 'val num ' + (m.realizedR === null ? '' : (m.realizedR > 0 ? 'text-win' : m.realizedR < 0 ? 'text-loss' : ''));
  }

  async function openTradeModal(trade) {
    editingTradeId = trade ? trade.id : null;
    const s = settings[currentView];
    $('tradeModalTitle').textContent = trade ? `ویرایش معامله (${trade.symbol})` : `ثبت دستی در ${wsTitle(currentView)}`;
    $('tmWsNotice').textContent = currentView === 'replay' ? '🔵 دیتابیس مستقل ریپلی تریدینگ' : '🟢 دیتابیس مستقل پیپر تریدینگ';

    const initPids = trade ? Analytics.getTradePlanIds(trade) : (plans[0]?.id ? [plans[0].id] : []);
    modalPlanIds = new Set(initPids.length ? initPids : (plans[0]?.id ? [plans[0].id] : []));
    modalSessionIds = new Set(trade ? Analytics.getTradeSessionIds(trade, sessions) : []);
    modalDir = trade?.direction || 'long';
    modalExitType = trade?.exitType || 'TP';
    modalReachedTp = trade?.reachedOriginalTp || 'unknown';
    modalMistakes = new Set(trade?.mistakes || []);
    modalChecklist = new Set(trade?.checklistChecked || []);

    $('tmSymbol').value = trade?.symbol || s.defaultSymbol || 'MNQH2027';
    $('tmQty').value = trade?.qty ?? 1;
    $('tmDate').value = trade?.date || new Date().toISOString().slice(0, 10);
    $('tmEntry').value = trade?.entry ?? '';
    $('tmInitSl').value = trade?.initialSl ?? '';
    $('tmTp').value = trade?.tp ?? '';
    $('tmTrailSl').value = trade?.trailingSl ?? '';
    $('tmPnl').value = trade?.pnlUsd ?? '';
    $('tmEntryTime').value = trade?.entryTime || '';
    $('tmDuration').value = trade?.duration || '';
    $('tmFollowed').checked = trade ? trade.followedPlan !== false : true;
    $('tmNotes').value = trade?.notes || '';

    $('tmDirPills').querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b.dataset.val === modalDir));
    $('tmReachedTpPills').querySelectorAll('.seg-pill').forEach((b) => b.classList.toggle('active', b.dataset.val === modalReachedTp));

    if (trade?.exitLegs?.length) modalLegs = trade.exitLegs.map((l) => ({ ...l }));
    else if (trade && trade.exit !== null && trade.exit !== undefined) modalLegs = [{ qty: trade.qty || 1, price: trade.exit, label: trade.exitType || '' }];
    else modalLegs = [{ qty: 1, price: '', label: 'پله ۱' }];

    // Populate 3 image slots
    const defaults = ['چارت ورود (LTF)', 'چارت تایم بالا (HTF)', 'نتیجه نهایی (Aftermath)'];
    modalSlots = defaults.map((tag) => ({ tag, id: '', dataUrl: '' }));
    if (trade) {
      const loadedImgs = await DB.getImagesForTrade(trade);
      loadedImgs.slice(0, 3).forEach((im, idx) => {
        modalSlots[idx] = { tag: im.tag || defaults[idx], id: im.id, dataUrl: im.dataUrl };
      });
    }
    activeSlotIdx = 0;

    renderModalPlanPills();
    renderModalSessionPills();
    renderModalChecklist();
    renderModalExitPills();
    renderModalMistakes();
    renderModalLegs();
    renderModalImgSlots();
    updateModalLiveCalc();
    $('tradeModal').classList.remove('hidden');
  }

  async function saveTradeFromModal() {
    const entry = Analytics.toNum($('tmEntry').value);
    const initSl = Analytics.toNum($('tmInitSl').value);
    const tp = Analytics.toNum($('tmTp').value);
    const trailingSl = Analytics.toNum($('tmTrailSl').value);
    const qty = Analytics.toNum($('tmQty').value) ?? 1;
    const cleanLegs = modalLegs.filter((l) => Analytics.toNum(l.qty) > 0 && Analytics.toNum(l.price) !== null)
      .map((l) => ({ qty: Analytics.toNum(l.qty), price: Analytics.toNum(l.price), label: l.label || '' }));
    const m = Analytics.calcMetrics(entry, initSl, tp, modalDir, qty, cleanLegs);

    let exitType = modalExitType;
    if (cleanLegs.length > 1 && exitType === 'TP') exitType = 'Partial';

    const finalPlanIds = [...modalPlanIds].filter(Boolean);
    if (!finalPlanIds.length && plans[0]?.id) finalPlanIds.push(plans[0].id);
    const chkItems = getMergedChecklistItems();
    const validChkSet = new Set(chkItems);
    const cleanChecked = [...modalChecklist].filter((x) => validChkSet.has(x));
    const grade = cleanChecked.length ? Analytics.computeGrade(cleanChecked.length, chkItems.length) : '';

    const finalSessionIds = [...modalSessionIds].filter(Boolean);
    const finalSessionNames = sessions.filter((s) => finalSessionIds.includes(s.id)).map((s) => s.name);

    const existing = editingTradeId ? getActiveTrades().find((t) => t.id === editingTradeId) : null;
    const nowIso = new Date().toISOString();

    const record = {
      ...(existing || {}),
      id: editingTradeId || `${currentView}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      workspace: currentView,
      symbol: $('tmSymbol').value.trim() || 'MNQH2027',
      direction: modalDir,
      planId: finalPlanIds[0] || '',
      planIds: finalPlanIds,
      qty,
      entry,
      exit: m.avgExit,
      initialSl: initSl,
      trailingSl,
      tp,
      exitLegs: cleanLegs,
      riskPoints: (!m.invalidSl && m.riskPts > 0) ? m.riskPts : null,
      plannedR: m.plannedR,
      realizedR: m.realizedR,
      needsSlFix: m.invalidSl || initSl === null,
      pnlUsd: Analytics.toNum($('tmPnl').value) ?? 0,
      exitType,
      reachedOriginalTp: modalReachedTp,
      sessionIds: finalSessionIds,
      sessionNames: finalSessionNames,
      session: finalSessionNames[0] || 'خارج از سشن',
      killzone: finalSessionNames.length ? finalSessionNames.join(' + ') : 'خارج از سشن',
      entryTime: $('tmEntryTime').value.trim(),
      duration: $('tmDuration').value.trim(),
      date: $('tmDate').value || new Date().toISOString().slice(0, 10),
      followedPlan: $('tmFollowed').checked,
      mistakes: [...modalMistakes],
      checklistChecked: cleanChecked,
      grade,
      notes: $('tmNotes').value.trim(),
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    };

    const imgsToSave = modalSlots.filter((s) => s.dataUrl);
    await DB.saveTradeWithImages(currentView, record, imgsToSave);
    await loadAllData();
    const savedRec = getActiveTrades().find((x) => x.id === record.id);
    const inlineImgs = [];
    if (savedRec?.imageRefs?.length && imgsToSave.length) {
      for (let i = 0; i < Math.min(3, savedRec.imageRefs.length); i++) {
        const ref = savedRec.imageRefs[i];
        const du = imgsToSave[i]?.dataUrl;
        if (ref?.id && du) inlineImgs.push({ workspace: currentView, id: ref.id, dataUrl: du });
      }
    }
    $('tradeModal').classList.add('hidden');
    renderActiveWorkspace();
    if (Sync) Sync.scheduleAutoSync(currentView, 450, inlineImgs.length ? { inlineImages: inlineImgs } : {});
    toast(editingTradeId ? 'معامله ویرایش شد.' : `در «${wsTitle(currentView)}» ثبت شد.`);
  }

  // ================= PLAN PLAYBOOK MANAGER =================
  function openPlansModal() {
    $('plansList').innerHTML = plans.map((p) => `
      <div class="plan-edit-card" data-id="${esc(p.id)}">
        <div class="plan-edit-top">
          <input type="color" class="pe-color" value="${esc(p.color || '#10B981')}">
          <input type="text" class="pe-name ltr" value="${esc(p.name)}" placeholder="نام پلن"
            style="background:var(--bg-input);color:#fff;border:1px solid var(--border-metal);border-radius:7px;padding:6px 8px;font-size:12.5px">
          <input type="text" class="pe-desc" value="${esc(p.desc || '')}" placeholder="توضیح کوتاه"
            style="background:var(--bg-input);color:#fff;border:1px solid var(--border-metal);border-radius:7px;padding:6px 8px;font-size:12px">
          <button type="button" class="btn btn-sm btn-danger pe-del">×</button>
        </div>
        <textarea class="pe-chk" rows="2" placeholder="شروط چک‌لیست این پلن (هر شرط در یک خط)"
          style="width:100%;background:var(--bg-input);color:#cbd5e1;border:1px solid var(--border);border-radius:7px;padding:6px 8px;font-size:11.5px">${esc((p.checklist || []).join('\n'))}</textarea>
      </div>`).join('');
    $('plansList').querySelectorAll('.pe-del').forEach((b) => { b.onclick = () => b.closest('.plan-edit-card').remove(); });
    $('plansModal').classList.remove('hidden');
  }


  // ================= CUSTOM NY SESSIONS MANAGER =================
  function renderSessionEditorRows(list) {
    $('sessionsList').innerHTML = list.map((s) => `
      <div class="sess-edit-row" data-id="${esc(s.id)}">
        <input type="color" class="se-color" value="${esc(s.color || '#10B981')}">
        <input type="text" class="se-name" value="${esc(s.name)}" placeholder="نام سشن (مثلاً سشن صبح)">
        <input type="time" class="se-start ltr" value="${esc(s.start || '09:30')}" title="ساعت شروع (NY)">
        <input type="time" class="se-end ltr" value="${esc(s.end || '12:00')}" title="ساعت پایان (NY)">
        <button type="button" class="btn btn-sm btn-danger se-del">×</button>
      </div>`).join('');
    $('sessionsList').querySelectorAll('.se-del').forEach((b) => {
      b.onclick = () => b.closest('.sess-edit-row').remove();
    });
  }

  function openSessionsModal() {
    renderSessionEditorRows(sessions);
    $('sessionsModal').classList.remove('hidden');
  }

  // ================= SETTINGS, BACKUP, CSV, SAMPLES =================
  function loadSettingsForm() {
    const s = settings[currentView];
    if (!s) return;
    $('setBalance').value = s.startingBalance ?? 20000;
    $('setSymbol').value = s.defaultSymbol ?? 'MNQH2027';
    $('setComm').value = s.defaultCommission ?? 0;
    $('setNotes').value = s.notes ?? '';
    if (Sync) {
      Sync.getConfig().then((cfg) => {
        if ($('syncUrlInput')) $('syncUrlInput').value = cfg.scriptUrl || '';
        if ($('syncTokenInput')) $('syncTokenInput').value = cfg.token || '';
        if ($('syncAutoToggle')) $('syncAutoToggle').checked = cfg.autoSync !== false;
        const box = $('syncSettingsStatus');
        if (!box) return;
        if (!Sync.isConfigured(cfg)) {
          box.className = 'sync-status-line';
          box.textContent = 'وضعیت: غیرفعال (داده‌ها فقط روی این دستگاه ذخیره می‌شوند)';
        } else if (cfg.lastStatus === 'error') {
          box.className = 'sync-status-line err';
          box.textContent = `آخرین خطای سینک: ${cfg.lastError || 'نامشخص'}`;
        } else if (cfg.lastSyncAt) {
          box.className = 'sync-status-line ok';
          box.textContent = `متصل به Google Drive ✓ | آخرین همگام‌سازی: ${new Date(cfg.lastSyncAt).toLocaleString('en-US', { hour12: false })}`;
        } else {
          box.className = 'sync-status-line ok';
          box.textContent = 'پیکربندی ذخیره شده — برای شروع روی «همگام‌سازی کامل» بزنید.';
        }
      });
    }
  }

  async function exportWorkspaceJSON() {
    const ws = currentView;
    const payload = await DB.exportWorkspaceJSON(ws, plans, settings[ws], sessions);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `KwanEdge_v2_${ws}_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    if (ws === 'replay') backupMeta.replayLastCount = replayTrades.length;
    else backupMeta.paperLastCount = paperTrades.length;
    backupMeta.dismissed = false;
    await DB.putMeta('backup_meta', backupMeta);
    checkBackupReminder();
    toast(`بکاپ کامل JSON برای ${wsTitle(ws)} دانلود شد.`);
  }

  function exportWorkspaceCSV() {
    const ws = currentView;
    const plansMap = new Map(plans.map((p) => [p.id, p]));
    const csv = DB.buildCSV(getActiveTrades(), plansMap, sessions);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `KwanEdge_${ws}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast(`فایل اکسل/CSV برای ${wsTitle(ws)} دانلود شد.`);
  }

  async function loadSampleData(ws) {
    const mk = (d) => {
      const legs = d.exitLegs || [{ qty: d.qty || 1, price: d.exit, label: d.exitType }];
      const m = Analytics.calcMetrics(d.entry, d.initialSl, d.tp, d.direction, d.qty || 1, legs);
      return {
        id: `${ws}_s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        workspace: ws, source: 'sample', symbol: 'MNQH2027', commission: 0, duration: '4m 12s',
        planIds: Array.isArray(d.planIds) && d.planIds.length ? d.planIds : [d.planId],
        sessionIds: Analytics.matchCustomSessions(d.entryTime, sessions),
        killzone: Analytics.matchCustomSessions(d.entryTime, sessions).map((id) => sessions.find((s) => s.id === id)?.name).filter(Boolean).join(' + ') || 'خارج از سشن',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        ...d,
        exit: m.avgExit,
        riskPoints: (!m.invalidSl && m.riskPts > 0) ? m.riskPts : null,
        plannedR: m.plannedR, realizedR: m.realizedR,
        needsSlFix: m.invalidSl || d.initialSl === null
      };
    };

    const samples = ws === 'paper' ? [
      mk({ tradeNo: '1', date: '2026-12-08', entryTime: '2026-12-08 09:55:00', direction: 'short', planId: 'plan-fvg-ob', planIds: ['plan-fvg-ob', 'plan-mss-fvg'], grade: 'A+', qty: 1, entry: 28242, initialSl: 28267, trailingSl: 28216.75, tp: 28147.25, exit: 28147.25, pnlUsd: 189.5, exitType: 'TP', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'ستاپ تمیز A+ در NY AM.' }),
      mk({ tradeNo: '2', date: '2026-12-09', entryTime: '2026-12-09 10:15:00', direction: 'long', planId: 'plan-double-ob', grade: 'A', qty: 2, entry: 28100, initialSl: 28080, trailingSl: 28100, tp: 28160, exitLegs: [{ qty: 1, price: 28140, label: 'TP1' }, { qty: 1, price: 28100, label: 'BE' }], pnlUsd: 80, exitType: 'Partial', reachedOriginalTp: 'no', followedPlan: true, mistakes: [], notes: 'تریل استاپ باعث نجات از برگشت قیمت شد.' }),
      mk({ tradeNo: '3', date: '2026-12-10', entryTime: '2026-12-10 03:20:00', direction: 'long', planId: 'plan-mss-fvg', grade: 'A+', qty: 1, entry: 28190, initialSl: 28170, trailingSl: 28210, tp: 28250, exit: 28210, pnlUsd: 40, exitType: 'Trailing SL', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'تریل زودهنگام روی +1R در حالی که تارگت +3R خورد.' }),
      mk({ tradeNo: '4', date: '2026-12-11', entryTime: '2026-12-11 12:30:00', direction: 'short', planId: 'plan-mit-25', grade: 'C', qty: 1, entry: 28310, initialSl: 28330, tp: 28250, exit: 28330, pnlUsd: -40, exitType: 'Initial SL', reachedOriginalTp: 'no', followedPlan: false, mistakes: ['خارج از کیل‌زون', 'FOMO / تعقیب قیمت'], notes: 'ورود عجولانه وسط ناهار نیویورک.' }),
      mk({ tradeNo: '5', date: '2026-12-11', entryTime: '2026-12-11 12:50:00', direction: 'long', planId: 'plan-mit-25', grade: 'C', qty: 1, entry: 28325, initialSl: 28305, tp: 28385, exit: 28305, pnlUsd: -40, exitType: 'Initial SL', reachedOriginalTp: 'no', followedPlan: false, mistakes: ['معامله انتقامی (Revenge)'], notes: 'معامله انتقامی بلافاصله بعد از استاپ قبلی (Tilt).' }),
      mk({ tradeNo: '6', date: '2026-12-15', entryTime: '2026-12-15 09:45:00', direction: 'long', planId: 'plan-mit-ob', grade: 'A+', qty: 1, entry: 28040, initialSl: 28020, tp: 28100, exit: 28100, pnlUsd: 120, exitType: 'TP', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'اجرای بی‌نقص.' }),
      mk({ tradeNo: '7', date: '2026-12-17', entryTime: '2026-12-17 10:58:00', direction: 'short', planId: 'plan-fvg-ob', planIds: ['plan-fvg-ob', 'plan-mit-ob'], grade: 'A', qty: 1, entry: 28280, initialSl: 28300, tp: 28220, exit: 28240, pnlUsd: 80, exitType: 'Trailing SL', reachedOriginalTp: 'no', followedPlan: true, mistakes: [], notes: 'استاپ در +2R تریل شد و از برگشت نجات یافت.' }),
      mk({ tradeNo: '8', date: '2026-12-18', entryTime: '2026-12-18 14:10:00', direction: 'long', planId: 'plan-double-ob', grade: 'B', qty: 1, entry: 28150, initialSl: 28130, tp: 28210, exit: 28130, pnlUsd: -40, exitType: 'Initial SL', reachedOriginalTp: 'no', followedPlan: true, mistakes: [], notes: 'استاپ استاندارد پلن.' })
    ] : [
      mk({ tradeNo: 'R1', date: '2026-10-05', entryTime: '2026-10-05 09:40:00', direction: 'long', planId: 'plan-fvg-ob', grade: 'A+', qty: 1, entry: 26800, initialSl: 26780, tp: 26860, exit: 26860, pnlUsd: 120, exitType: 'TP', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'بک‌تست اکتبر.' }),
      mk({ tradeNo: 'R2', date: '2026-10-06', entryTime: '2026-10-06 03:15:00', direction: 'short', planId: 'plan-fvg-ob', grade: 'A+', qty: 1, entry: 26920, initialSl: 26940, tp: 26860, exit: 26860, pnlUsd: 120, exitType: 'TP', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'تأییدیه لندن.' }),
      mk({ tradeNo: 'R3', date: '2026-10-08', entryTime: '2026-10-08 10:12:00', direction: 'long', planId: 'plan-double-ob', grade: 'A', qty: 2, entry: 27010, initialSl: 26990, trailingSl: 27030, tp: 27070, exitLegs: [{ qty: 1, price: 27050, label: 'TP1' }, { qty: 1, price: 27070, label: 'TP2' }], pnlUsd: 200, exitType: 'Partial', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'مدیریت دو پله عالی.' }),
      mk({ tradeNo: 'R4', date: '2026-10-12', entryTime: '2026-10-12 14:20:00', direction: 'short', planId: 'plan-mss-fvg', grade: 'B', qty: 1, entry: 27140, initialSl: 27160, tp: 27080, exit: 27160, pnlUsd: -40, exitType: 'Initial SL', reachedOriginalTp: 'no', followedPlan: true, mistakes: [], notes: 'شکست ناموفق.' }),
      mk({ tradeNo: 'R5', date: '2026-10-14', entryTime: '2026-10-14 09:50:00', direction: 'long', planId: 'plan-mit-25', grade: 'A+', qty: 1, entry: 27200, initialSl: 27180, tp: 27260, exit: 27260, pnlUsd: 120, exitType: 'TP', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'واکنش دقیق به ۲۵٪.' }),
      mk({ tradeNo: 'R6', date: '2026-10-16', entryTime: '2026-10-16 03:45:00', direction: 'short', planId: 'plan-mit-ob', grade: 'A', qty: 1, entry: 27310, initialSl: 27330, trailingSl: 27290, tp: 27250, exit: 27290, pnlUsd: 40, exitType: 'Trailing SL', reachedOriginalTp: 'no', followedPlan: true, mistakes: [], notes: 'تریل استاپ در +1R و نجات از برگشت.' }),
      mk({ tradeNo: 'R7', date: '2026-10-20', entryTime: '2026-10-20 10:30:00', direction: 'long', planId: 'plan-double-ob', grade: 'B', qty: 1, entry: 27350, initialSl: 27330, tp: 27410, exit: 27330, pnlUsd: -40, exitType: 'Initial SL', reachedOriginalTp: 'no', followedPlan: true, mistakes: [], notes: 'استاپ اولیه.' }),
      mk({ tradeNo: 'R8', date: '2026-10-22', entryTime: '2026-10-22 09:35:00', direction: 'short', planId: 'plan-mit-ob', grade: 'A+', qty: 1, entry: 27420, initialSl: 27440, tp: 27340, exit: 27340, pnlUsd: 160, exitType: 'TP', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'تارگت 4R در Silver Bullet.' }),
      mk({ tradeNo: 'R9', date: '2026-10-27', entryTime: '2026-10-27 10:05:00', direction: 'long', planId: 'plan-fvg-ob', grade: 'A', qty: 1, entry: 27480, initialSl: 27460, trailingSl: 27500, tp: 27540, exit: 27500, pnlUsd: 40, exitType: 'Trailing SL', reachedOriginalTp: 'yes', followedPlan: true, mistakes: [], notes: 'خروج با تریل +1R (TP اصلی 3R خورد).' }),
      mk({ tradeNo: 'R10', date: '2026-10-29', entryTime: '2026-10-29 12:15:00', direction: 'short', planId: 'plan-mss-fvg', grade: 'C', qty: 1, entry: 27520, initialSl: 27540, tp: 27460, exit: 27540, pnlUsd: -40, exitType: 'Initial SL', reachedOriginalTp: 'no', followedPlan: false, mistakes: ['ورود زودهنگام'], notes: 'تأییدیه ناقص در ریپلی.' })
    ];

    for (const s of samples) await DB.saveTradeWithImages(ws, s, []);
    await loadAllData();
    switchView(ws);
    toast(`${samples.length} معامله نمونه در «${wsTitle(ws)}» بارگذاری شد.`);
  }

  // ================= WIRE EVENTS =================
  function wireEvents() {
    $('enterPaperCard').onclick = () => switchView('paper');
    $('enterReplayCard').onclick = () => switchView('replay');
    $('enterCompareBtn').onclick = () => switchView('compare');
    $('goHubBtn').onclick = () => switchView('hub');
    $('toggleSidebarBtn').onclick = () => $('sidebar').classList.toggle('collapsed');

    document.querySelectorAll('.sb-ws-btn').forEach((b) => { b.onclick = () => switchView(b.dataset.switchWs); });
    document.querySelectorAll('.sb-nav-btn, #mobileBottomBar button').forEach((b) => { b.onclick = () => setTab(b.dataset.tab); });

    $('onlyFollowedToggle').onchange = (e) => { onlyFollowed = e.target.checked; renderActiveWorkspace(); };
    $('cmpOnlyFollowed').onchange = (e) => { cmpOnlyFollowed = e.target.checked; renderCompareView(); };

    $('eqModeR').onclick = () => { eqMode = 'R'; $('eqModeR').classList.add('btn-primary'); $('eqModeUsd').classList.remove('btn-primary'); renderActiveWorkspace(); };
    $('eqModeUsd').onclick = () => { eqMode = 'USD'; $('eqModeUsd').classList.add('btn-primary'); $('eqModeR').classList.remove('btn-primary'); renderActiveWorkspace(); };

    $('calPrevBtn').onclick = () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } renderActiveWorkspace(); };
    $('calNextBtn').onclick = () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } renderActiveWorkspace(); };

    $('viewGalleryBtn').onclick = () => { tradesViewMode = 'gallery'; renderTradesTab(getActiveTrades()); };
    $('viewTableBtn').onclick = () => { tradesViewMode = 'table'; renderTradesTab(getActiveTrades()); };
    $('exportCsvBtn').onclick = exportWorkspaceCSV;
    ['fltSearch', 'fltPlan', 'fltSession', 'fltDir', 'fltResult', 'fltGrade', 'fltFlag'].forEach((id) => {
      $(id).addEventListener('input', () => renderTradesTab(getActiveTrades()));
      $(id).addEventListener('change', () => renderTradesTab(getActiveTrades()));
    });

    $('goChartyfiBtn').onclick = focusChartyfi;
    $('tmGoChartyfiBtn').onclick = () => { $('tradeModal').classList.add('hidden'); focusChartyfi(); };
    $('newTradeBtn').onclick = () => openTradeModal(null);
    $('closeTradeModal').onclick = () => $('tradeModal').classList.add('hidden');
    $('cancelTradeModal').onclick = () => $('tradeModal').classList.add('hidden');
    $('saveTradeBtn').onclick = saveTradeFromModal;
    if ($('tmFollowedLabel')) $('tmFollowedLabel').onclick = (e) => e.stopPropagation();

    $('tmDirPills').querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => {
        modalDir = b.dataset.val;
        $('tmDirPills').querySelectorAll('.seg-pill').forEach((x) => x.classList.toggle('active', x.dataset.val === modalDir));
        updateModalLiveCalc();
      };
    });
    $('tmReachedTpPills').querySelectorAll('.seg-pill').forEach((b) => {
      b.onclick = () => {
        modalReachedTp = b.dataset.val;
        $('tmReachedTpPills').querySelectorAll('.seg-pill').forEach((x) => x.classList.toggle('active', x.dataset.val === modalReachedTp));
      };
    });

    $('addLegBtn').onclick = () => {
      const total = Analytics.toNum($('tmQty').value) ?? 1;
      const used = modalLegs.reduce((a, l) => a + (Analytics.toNum(l.qty) || 0), 0);
      const rem = Math.max(0, +(total - used).toFixed(4));
      modalLegs.push({ qty: rem > 0 ? rem : '', price: '', label: `پله ${modalLegs.length + 1}` });
      renderModalLegs();
      updateModalLiveCalc();
    };
    ['tmQty', 'tmEntry', 'tmInitSl', 'tmTp'].forEach((id) => {
      $(id).addEventListener('input', updateModalLiveCalc);
      $(id).addEventListener('change', updateModalLiveCalc);
    });
    const autoDetectModalSessions = () => {
      const matched = Analytics.matchCustomSessions($('tmEntryTime').value, sessions);
      modalSessionIds = new Set(matched);
      renderModalSessionPills();
    };
    $('tmEntryTime').addEventListener('change', autoDetectModalSessions);
    if ($('tmAutoSessBtn')) $('tmAutoSessBtn').onclick = () => {
      autoDetectModalSessions();
      toast(modalSessionIds.size ? `${modalSessionIds.size} سشن مطابق ساعت NY تشخیص داده شد.` : 'ساعت واردشده داخل بازه سشن‌های تعریف‌شده نیست.');
    };

    // Multi-image file + paste
    $('tmImgFile').onchange = async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const dataUrl = await DB.compressBlobToWebP(f);
      modalSlots[activeSlotIdx] = { ...modalSlots[activeSlotIdx], dataUrl };
      renderModalImgSlots();
      e.target.value = '';
    };
    document.addEventListener('paste', async (e) => {
      if ($('tradeModal').classList.contains('hidden')) return;
      const items = [...(e.clipboardData?.items || [])];
      const imgItem = items.find((i) => i.type.startsWith('image/'));
      if (!imgItem) return;
      const blob = imgItem.getAsFile();
      if (blob) {
        const dataUrl = await DB.compressBlobToWebP(blob);
        modalSlots[activeSlotIdx] = { ...modalSlots[activeSlotIdx], dataUrl };
        renderModalImgSlots();
        toast(`تصویر در «${modalSlots[activeSlotIdx].tag}» پیست شد.`);
      }
    });

    // Reviewer actions
    Reviewer.init({
      getTrade: (id) => getActiveTrades().find((x) => x.id === id),
      renderSide: renderReviewerSide,
      onImageUpdated: async (imgRec) => { renderActiveWorkspace(); toast('حاشیه‌نویسی روی تصویر چارت ذخیره شد.'); if (Sync && imgRec) Sync.uploadSingleImage(currentView, imgRec); }
    });
    $('revEditBtn').onclick = () => {
      const t = Reviewer.getCurrentTrade();
      $('reviewerModal').classList.add('hidden');
      if (t) openTradeModal(t);
    };
    $('revDeleteBtn').onclick = async () => {
      const t = Reviewer.getCurrentTrade();
      if (!t || !confirm('این معامله و تصاویر آن کاملاً حذف شوند؟')) return;
      await DB.deleteTradeCascade(currentView, t.id);
      $('reviewerModal').classList.add('hidden');
      await loadAllData();
      renderActiveWorkspace();
      if (Sync) Sync.scheduleAutoSync(currentView);
      toast('معامله حذف شد.');
    };
    $('revMoveWsBtn').onclick = async () => {
      const t = Reviewer.getCurrentTrade();
      if (!t) return;
      const target = currentView === 'paper' ? 'replay' : 'paper';
      if (!confirm(`این معامله از «${wsTitle(currentView)}» به «${wsTitle(target)}» منتقل شود؟`)) return;
      await DB.moveTradeWorkspace(currentView, target, t.id);
      $('reviewerModal').classList.add('hidden');
      await loadAllData();
      renderActiveWorkspace();
      if (Sync) Sync.scheduleAutoSync(null);
      toast(`معامله به ${wsTitle(target)} منتقل شد.`);
    };

    // Plan Playbook Manager
    $('openPlansBtn').onclick = openPlansModal;
    if ($('openSessionsBtn')) $('openSessionsBtn').onclick = openSessionsModal;
    if ($('timeOpenSessionsBtn')) $('timeOpenSessionsBtn').onclick = openSessionsModal;
    if ($('closeSessionsModal')) $('closeSessionsModal').onclick = () => $('sessionsModal').classList.add('hidden');
    if ($('cancelSessionsModal')) $('cancelSessionsModal').onclick = () => $('sessionsModal').classList.add('hidden');
    if ($('addSessionRowBtn')) $('addSessionRowBtn').onclick = () => {
      const row = document.createElement('div');
      row.className = 'sess-edit-row';
      row.dataset.id = 'sess-' + Date.now();
      row.innerHTML = `
        <input type="color" class="se-color" value="#a78bfa">
        <input type="text" class="se-name" placeholder="نام سشن جدید">
        <input type="time" class="se-start ltr" value="09:30">
        <input type="time" class="se-end ltr" value="11:00">
        <button type="button" class="btn btn-sm btn-danger se-del">×</button>`;
      row.querySelector('.se-del').onclick = () => row.remove();
      $('sessionsList').appendChild(row);
    };
    if ($('resetSessionsBtn')) $('resetSessionsBtn').onclick = () => {
      renderSessionEditorRows(DB.DEFAULT_SESSIONS);
      toast('۳ سشن پیش‌فرض (سشن صبح و ماکرو ۱ و ۲) آماده ذخیره شد.');
    };
    if ($('saveSessionsBtn')) $('saveSessionsBtn').onclick = async () => {
      const next = [...$('sessionsList').querySelectorAll('.sess-edit-row')].map((r) => ({
        id: r.dataset.id || ('sess-' + Date.now()),
        name: r.querySelector('.se-name').value.trim(),
        start: r.querySelector('.se-start').value || '09:30',
        end: r.querySelector('.se-end').value || '12:00',
        color: r.querySelector('.se-color').value || '#10B981'
      })).filter((s) => s.name);
      if (!next.length) { toast('حداقل یک سشن لازم است.'); return; }
      sessions = next;
      await DB.putMeta('sessions', sessions);
      await DB.putMeta('sessions_ts', new Date().toISOString());
      $('sessionsModal').classList.add('hidden');
      populateFilterPlans();
      renderActiveWorkspace();
      if (Sync) Sync.scheduleAutoSync(currentView === 'replay' ? 'replay' : 'paper');
      toast('سشن‌های دلخواه ذخیره و روی تشخیص خودکار اعمال شدند.');
    };
    if ($('retagAllTradesBtn')) $('retagAllTradesBtn').onclick = async () => {
      const next = [...$('sessionsList').querySelectorAll('.sess-edit-row')].map((r) => ({
        id: r.dataset.id || ('sess-' + Date.now()),
        name: r.querySelector('.se-name').value.trim(),
        start: r.querySelector('.se-start').value || '09:30',
        end: r.querySelector('.se-end').value || '12:00',
        color: r.querySelector('.se-color').value || '#10B981'
      })).filter((s) => s.name);
      if (!next.length) { toast('حداقل یک سشن لازم است.'); return; }
      sessions = next;
      await DB.putMeta('sessions', sessions);
      await DB.putMeta('sessions_ts', new Date().toISOString());

      let updatedCount = 0;
      for (const ws of ['paper', 'replay']) {
        const list = await DB.getAll(DB.getStoreName(ws));
        for (const tr of list) {
          if (!tr.entryTime) continue;
          const sids = Analytics.matchCustomSessions(tr.entryTime, sessions);
          const snames = sessions.filter((s) => sids.includes(s.id)).map((s) => s.name);
          await DB.putOne(DB.getStoreName(ws), {
            ...tr,
            sessionIds: sids,
            sessionNames: snames,
            session: snames[0] || 'خارج از سشن',
            killzone: snames.length ? snames.join(' + ') : 'خارج از سشن',
            updatedAt: new Date().toISOString()
          });
          updatedCount++;
        }
      }
      await loadAllData();
      populateFilterPlans();
      $('sessionsModal').classList.add('hidden');
      renderActiveWorkspace();
      if (Sync) Sync.scheduleAutoSync(null);
      toast(`سشن‌ها ذخیره شدند و تگ سشن برای ${updatedCount} معامله مجدد تشخیص داده شد.`);
    };
    $('closePlansModal').onclick = () => $('plansModal').classList.add('hidden');
    $('cancelPlansModal').onclick = () => $('plansModal').classList.add('hidden');
    $('addPlanRowBtn').onclick = () => {
      const div = document.createElement('div');
      div.className = 'plan-edit-card';
      div.dataset.id = 'plan-' + Date.now();
      div.innerHTML = `
        <div class="plan-edit-top">
          <input type="color" class="pe-color" value="#14b8a6">
          <input type="text" class="pe-name ltr" placeholder="نام پلن جدید" style="background:var(--bg-input);color:#fff;border:1px solid var(--border-metal);border-radius:7px;padding:6px 8px;font-size:12.5px">
          <input type="text" class="pe-desc" placeholder="توضیح کوتاه" style="background:var(--bg-input);color:#fff;border:1px solid var(--border-metal);border-radius:7px;padding:6px 8px;font-size:12px">
          <button type="button" class="btn btn-sm btn-danger pe-del">×</button>
        </div>
        <textarea class="pe-chk" rows="2" placeholder="شروط چک‌لیست (هر شرط در یک خط)" style="width:100%;background:var(--bg-input);color:#cbd5e1;border:1px solid var(--border);border-radius:7px;padding:6px 8px;font-size:11.5px"></textarea>`;
      div.querySelector('.pe-del').onclick = () => div.remove();
      $('plansList').appendChild(div);
    };
    $('savePlansBtn').onclick = async () => {
      const next = [...$('plansList').querySelectorAll('.plan-edit-card')].map((c) => ({
        id: c.dataset.id || ('plan-' + Date.now()),
        name: c.querySelector('.pe-name').value.trim(),
        color: c.querySelector('.pe-color').value || '#10b981',
        desc: c.querySelector('.pe-desc').value.trim(),
        checklist: c.querySelector('.pe-chk').value.split('\n').map((s) => s.trim()).filter(Boolean)
      })).filter((p) => p.name);
      if (!next.length) { toast('حداقل یک پلن لازم است.'); return; }
      plans = next;
      await DB.putMeta('plans', plans);
      await DB.putMeta('plans_ts', new Date().toISOString());
      if (Sync) Sync.scheduleAutoSync(currentView === 'replay' ? 'replay' : 'paper');
      $('plansModal').classList.add('hidden');
      populateFilterPlans();
      renderActiveWorkspace();
      toast('پلن‌ها و چک‌لیست‌ها ذخیره شدند.');
    };

    // Cloud Sync (Google Drive Apps Script)
    const updateSyncPill = (state, text) => {
      const btn = $('syncStatusBtn');
      if (!btn) return;
      btn.className = 'sync-pill state-' + state;
      if ($('syncStatusText')) $('syncStatusText').textContent = text;
    };
    if (Sync) {
      Sync.onStatus(updateSyncPill);
      Sync.onDataUpdated(async (info) => {
        if (info?.imagesDownloaded > 0) {
          await loadAllData();
          if (currentView === 'paper' || currentView === 'replay') renderActiveWorkspace();
        }
      });
    }
    const runFullSync = async (fullImages = false) => {
      if (!Sync) return;
      const res = await Sync.syncAll({ force: true, fullImages, awaitImages: true });
      if (res.offline) {
        setTab('settings');
        toast('لطفاً ابتدا لینک Google Apps Script و کلید امنیتی را در تنظیمات وارد کنید.');
        return;
      }
      if (res.skipped) return;
      if (res.ok) {
        await loadAllData();
        if (currentView === 'compare') renderCompareView();
        else if (currentView === 'hub') updateCountsUI();
        else renderActiveWorkspace();
        loadSettingsForm();
        toast(res.unchanged
          ? 'همه‌چیز به‌روز است ✓ (بررسی سریع بدون تغییر جدید)'
          : `همگام‌سازی ${res.turbo ? 'سریع ' : ''}کامل ✓ (آپلود چارت: ${res.uploadedImgs} | دانلود چارت: ${res.downloadedImgs})`);
      } else {
        loadSettingsForm();
        toast('خطای همگام‌سازی: ' + (res.error || 'نامشخص'), 4500);
      }
    };
    if ($('syncStatusBtn')) $('syncStatusBtn').onclick = () => runFullSync(false);
    if ($('syncNowBtn')) $('syncNowBtn').onclick = () => runFullSync(true);
    if ($('syncSaveTestBtn')) $('syncSaveTestBtn').onclick = async () => {
      const url = $('syncUrlInput').value.trim();
      const token = $('syncTokenInput').value.trim();
      const autoSync = $('syncAutoToggle').checked;
      const box = $('syncSettingsStatus');
      if (!url || !token) {
        box.className = 'sync-status-line err';
        box.textContent = 'هر دو فیلد آدرس Web App و کلید امنیتی الزامی هستند.';
        return;
      }
      box.className = 'sync-status-line';
      box.textContent = 'در حال تست اتصال به Google Drive...';
      try {
        const res = await Sync.ping({ scriptUrl: url, token });
        await Sync.saveConfig({ scriptUrl: url, token, autoSync, lastStatus: 'ok', lastError: '' });
        box.className = 'sync-status-line ok';
        box.textContent = `اتصال برقرار شد ✓ | سرور v${res.version}${res.turbo ? ' (حالت سریع فعال ⚡)' : ' (سرور قدیمی — Code.gs را آپدیت کنید)'} | پیپر: ${res.counts?.paper ?? 0} | ریپلی: ${res.counts?.replay ?? 0}`;
        updateSyncPill('ok', 'متصل ✓');
        toast('اتصال به Google Drive با موفقیت تأیید شد.');
      } catch (err) {
        box.className = 'sync-status-line err';
        box.textContent = 'خطا در اتصال: ' + (err?.message || String(err));
        updateSyncPill('error', 'خطای اتصال');
      }
    };
    if ($('syncAutoToggle')) $('syncAutoToggle').onchange = async (e) => {
      if (Sync) await Sync.saveConfig({ autoSync: e.target.checked });
    };
    if ($('syncDisconnectBtn')) $('syncDisconnectBtn').onclick = async () => {
      if (!confirm('اتصال به Google Drive روی این دستگاه قطع شود؟ (دیتای محلی و دیتای روی گوگل درایو هیچ‌کدام پاک نمی‌شوند)')) return;
      await Sync.saveConfig({ scriptUrl: '', token: '', lastSyncAt: null, lastStatus: 'offline', lastError: '', knownRevs: null });
      loadSettingsForm();
      updateSyncPill('offline', 'آفلاین');
      toast('اتصال ابری قطع شد.');
    };

    // PWA Install Prompt (only shows when running as web app in Chrome/Edge/Android)
    const triggerInstall = async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      if ($('hubInstallPwaBtn')) $('hubInstallPwaBtn').classList.add('hidden');
      if ($('topInstallPwaBtn')) $('topInstallPwaBtn').classList.add('hidden');
    };
    if ($('hubInstallPwaBtn')) $('hubInstallPwaBtn').onclick = triggerInstall;
    if ($('topInstallPwaBtn')) $('topInstallPwaBtn').onclick = triggerInstall;
    window.addEventListener('beforeinstallprompt', (e) => {
      if (IS_EXTENSION) return;
      e.preventDefault();
      deferredInstallPrompt = e;
      if ($('hubInstallPwaBtn')) $('hubInstallPwaBtn').classList.remove('hidden');
      if ($('topInstallPwaBtn')) $('topInstallPwaBtn').classList.remove('hidden');
    });

    // Settings, Backup, Smart Merge, CSV
    $('saveSettingsBtn').onclick = async () => {
      settings[currentView] = {
        startingBalance: Analytics.toNum($('setBalance').value) ?? 20000,
        defaultSymbol: $('setSymbol').value.trim() || 'MNQH2027',
        defaultCommission: Analytics.toNum($('setComm').value) ?? 0,
        notes: $('setNotes').value.trim()
      };
      await DB.putMeta(`${currentView}_settings`, settings[currentView]);
      await DB.putMeta(`${currentView}_settings_ts`, new Date().toISOString());
      if (Sync) Sync.scheduleAutoSync(currentView);
      renderActiveWorkspace();
      toast('تنظیمات دفترچه ذخیره شد.');
    };
    $('exportWsBtn').onclick = exportWorkspaceJSON;
    $('exportWsCsvBtn').onclick = exportWorkspaceCSV;
    $('reminderExportBtn').onclick = exportWorkspaceJSON;
    $('reminderDismissBtn').onclick = async () => {
      backupMeta.dismissed = true;
      await DB.putMeta('backup_meta', backupMeta);
      $('backupReminderBar').classList.add('hidden');
    };
    $('importWsInput').onchange = async (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!data || !Array.isArray(data.trades)) { toast('فایل JSON نامعتبر است.'); return; }
        if (data.workspace && data.workspace !== currentView) {
          if (!confirm(`این بکاپ مربوط به «${wsTitle(data.workspace)}» است اما شما داخل «${wsTitle(currentView)}» هستید. ایمپورت شود؟`)) return;
        }
        const res = await DB.importWorkspaceSmartMerge(currentView, data);
        await loadAllData();
        renderActiveWorkspace();
        toast(`Smart Merge انجام شد: ${res.added} معامله جدید اضافه، ${res.skipped} تکراری رد شد.`);
      } catch (_) { toast('خطا در خواندن فایل بکاپ.'); }
    };
    $('loadSampleWsBtn').onclick = () => loadSampleData(currentView);
    $('clearWsBtn').onclick = async () => {
      const other = currentView === 'paper' ? 'ریپلی' : 'پیپر';
      if (!confirm(`تمام معاملات و عکس‌ها فقط در «${wsTitle(currentView)}» پاک می‌شوند (دیتابیس ${other} کاملاً امن می‌ماند). ادامه می‌دهید؟`)) return;
      await DB.clearWorkspaceCascade(currentView);
      await loadAllData();
      renderActiveWorkspace();
      if (Sync) Sync.scheduleAutoSync(currentView);
      toast(`دیتابیس ${wsTitle(currentView)} پاکسازی شد.`);
    };

    window.addEventListener('resize', () => {
      if ((currentView === 'paper' || currentView === 'replay') && ['dashboard', 'quant', 'time'].includes(currentTab)) {
        renderActiveWorkspace();
      }
    });

    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      // IMPORTANT: Listener MUST be synchronous (must NOT return a Promise!)
      // otherwise Chrome MV3 resolves content-script sendMessage() with undefined!
      chrome.runtime.onMessage.addListener((msg) => {
        if (!msg || msg.target !== 'app') return;
        if (msg.type === 'TRADES_UPDATED') {
          (async () => {
            await loadAllData();
            if (currentView === 'compare') renderCompareView();
            else if (currentView === 'hub') updateCountsUI();
            else if (currentView === msg.workspace) renderActiveWorkspace();
            toast(`معامله جدید از چارتیفای در «${wsTitle(msg.workspace)}» ثبت شد!`);
          })();
        } else if (msg.type === 'SWITCH_WORKSPACE' && msg.workspace) {
          switchView(msg.workspace);
        }
      });
    }
  }

  // ================= BOOT =================
  async function init() {
    await DB.openDB();
    const migrated = await DB.migrateV1ToV2();
    await loadAllData();
    wireEvents();

    // Stamp centralized version badges
    ['hubVersionTag', 'sbVerBadge', 'topVerBadge'].forEach((id) => {
      if ($(id)) $(id).textContent = 'v' + APP_VERSION;
    });
    document.title = `KwanEdge v${APP_VERSION}`;

    // Adapt ChartyFi button text cleanly for standalone PWA vs Chrome Extension
    if (!IS_EXTENSION && $('goChartyfiBtn')) {
      $('goChartyfiBtn').textContent = '↗ chartyfi.ir';
      $('goChartyfiBtn').classList.remove('btn-primary');
    }

    const params = new URLSearchParams(location.search);
    const wsParam = params.get('ws');
    if (wsParam === 'paper' || wsParam === 'replay' || wsParam === 'compare') switchView(wsParam);
    else switchView('hub');

    if (migrated > 0) {
      toast(`ارتقا به دیتابیس v2 با موفقیت انجام شد (${migrated} چارت به انبار سریع منتقل شد).`, 4200);
    }

    // Gentle startup cloud sync (pull latest trades/deletes if configured)
    if (Sync) {
      const cfg = await Sync.getConfig();
      if (Sync.isConfigured(cfg)) {
        const hm = cfg.lastSyncAt ? new Date(cfg.lastSyncAt).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit' }) : '';
        if ($('syncStatusBtn')) {
          $('syncStatusBtn').className = 'sync-pill state-' + (cfg.lastStatus === 'error' ? 'error' : 'ok');
          if ($('syncStatusText')) $('syncStatusText').textContent = cfg.lastStatus === 'error' ? 'خطای سینک' : (hm ? `همگام ✓ ${hm}` : 'متصل');
        }
        if (cfg.autoSync) {
          Sync.syncAll({ force: false, skipImages: false }).then(async (res) => {
            if (res && res.ok) {
              await loadAllData();
              if (currentView === 'compare') renderCompareView();
              else if (currentView === 'hub') updateCountsUI();
              else renderActiveWorkspace();
            }
          }).catch(() => {});
        }
      }
    }
  }

  init().catch((err) => {
    console.error('KwanEdge v2 boot error:', err);
    toast('خطا در راه‌اندازی دیتابیس مرورگر.');
  });
})();
