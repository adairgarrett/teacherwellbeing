/* =========================================================================
 * FacultyWell Wellness & Experience Engine (fw-wellness.js)
 * - PERMA Pre / Post Likert Assessment (10 plain-language items, N>=5 privacy)
 * - After-Incident Recovery Card + District EAP / 988 Support Directory
 * - Google Docs-ready Anonymized Impact Report (zero Microsoft/Sheets needed)
 * - 1-Tap "Need 5-Min Cover Now" + 5-sec Undo + Cancel My Request
 * - Helper ETA Chips ("1 min away", "2-3 min away", "Bringing supplies", etc.)
 * - Auto-Escalation Safety Net (60s urgent / 3m standard)
 * - Bell Schedule Presets + Default Weekly Availability + End-of-Day Expiry
 * - Sleek Printable Faculty Lounge Onboarding Poster (with scannable QR code)
 * - Quiet Hours Schedule (auto-mutes standard chimes outside school hours)
 * - Gentle-on-the-Eyes Low-Glare Mode
 * - Personal Data Export (Google Docs-ready) & Delete Controls
 * ========================================================================= */
(function () {
  'use strict';

  const THEME_KEY = 'fw_v3_theme';
  const QUIET_KEY = 'fw_v3_quiet_hours';
  const DEFAULT_AVAIL_KEY = 'fw_v3_default_avail_slots';
  const PERMA_KEY = 'fw_v3_perma_responses'; // { [schoolId]: [ { email, phase: 'pre'|'mid'|'post', scores, domainMeans, totalMean, createdAt } ] }
  const PERMA_WINDOW_KEY = 'fw_v3_perma_windows'; // { [schoolId]: { midOpen: bool, postOpen: bool, midOpenedAt, postOpenedAt } }
  const PULSE_KEY = 'fw_v3_weekly_pulse'; // { [schoolId]: [ { email, weekKey, score, tag, updatedAt } ] }
  const PULSE_TAGS = ['Coverage gaps', 'Student behavior', 'Workload', 'Transitions', 'Feeling supported'];
  const EAP_KEY = 'fw_v3_eap_config';
  const BELL_KEY = 'fw_v3_bell_schedule';
  const CAMPUS_GOAL_KEY = 'fw_v3_campus_goal';
  const MILESTONES_KEY = 'fw_v3_milestones';
  const METRICS_KEY = 'fw_v3_metrics'; // response times & fulfilled counts

  const ESCALATE_URGENT_MS = 60 * 1000;
  const ESCALATE_STANDARD_MS = 3 * 60 * 1000;

  // 10-item single-concept educator survey inspired by Seligman's PERMA framework.
  // Uniform reference frame ("Over the past two weeks at this school..."),
  // zero double-barreled clauses, no cross-domain bleed, role-inclusive wording.
  const PERMA_ITEMS = [
    { id: 'P1', domain: 'P', domainName: 'Positive Emotion', text: 'I felt joyful at work.' },
    { id: 'P2', domain: 'P', domainName: 'Positive Emotion', text: 'I felt hopeful about the school year.' },
    { id: 'E1', domain: 'E', domainName: 'Engagement', text: 'I felt fully focused on my work.' },
    { id: 'E2', domain: 'E', domainName: 'Engagement', text: 'I was able to regain focus after a demanding moment.' },
    { id: 'R1', domain: 'R', domainName: 'Relationships', text: 'I felt comfortable asking a colleague for help when I needed it.' },
    { id: 'R2', domain: 'R', domainName: 'Relationships', text: 'I felt supported by my coworkers.' },
    { id: 'M1', domain: 'M', domainName: 'Meaning', text: 'My work felt meaningful.' },
    { id: 'M2', domain: 'M', domainName: 'Meaning', text: 'My daily work felt connected to a larger purpose.' },
    { id: 'A1', domain: 'A', domainName: 'Accomplishment', text: 'I made progress toward my work goals.' },
    { id: 'A2', domain: 'A', domainName: 'Accomplishment', text: 'I was able to maintain healthy boundaries between work and personal time.' }
  ];

  const LIKERT_OPTIONS = [
    { val: 1, label: 'Strongly Disagree' },
    { val: 2, label: 'Disagree' },
    { val: 3, label: 'Neither Agree nor Disagree' },
    { val: 4, label: 'Agree' },
    { val: 5, label: 'Strongly Agree' }
  ];

  const BELL_PRESETS = {
    regular: {
      name: 'Regular Day',
      periods: [
        'Period 1 (8:15–9:05)',
        'Period 2 (9:10–10:00)',
        'Period 3 (10:05–10:55)',
        'Period 4 (11:00–11:50)',
        'Lunch (11:55–12:35)',
        'Period 5 (12:40–1:30)',
        'Period 6 (1:35–2:25)',
        'Period 7 (2:30–3:20)',
        'After School (3:20–4:00)'
      ]
    },
    assembly: {
      name: 'Assembly Schedule',
      periods: [
        'Period 1 (8:15–8:55)',
        'Period 2 (9:00–9:40)',
        'Assembly (9:45–10:30)',
        'Period 3 (10:35–11:15)',
        'Period 4 (11:20–12:00)',
        'Lunch (12:05–12:40)',
        'Period 5 (12:45–1:25)',
        'Period 6 (1:30–2:10)',
        'Period 7 (2:15–3:00)'
      ]
    },
    early: {
      name: 'Early Release',
      periods: [
        'Period 1 (8:15–8:45)',
        'Period 2 (8:50–9:20)',
        'Period 3 (9:25–9:55)',
        'Period 4 (10:00–10:30)',
        'Period 5 (10:35–11:05)',
        'Period 6 (11:10–11:40)',
        'Period 7 (11:45–12:15)',
        'Dismissal / Lunch (12:15–12:45)'
      ]
    }
  };

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function readJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }

  function writeJson(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { }
  }

  function fwRef() { return window.fwPlatform; }

  // =========================================================================
  // 1. GENTLE-ON-THE-EYES MODE (Low-glare warm moss-slate theme)
  // =========================================================================
  function applyTheme(theme) {
    const isGentle = theme === 'gentle';
    document.documentElement.setAttribute('data-theme', isGentle ? 'gentle' : 'warm');
    localStorage.setItem(THEME_KEY, isGentle ? 'gentle' : 'warm');

    const icon = document.getElementById('gentleModeIcon');
    const lbl = document.getElementById('gentleModeLabel');
    const mobileBtn = document.getElementById('mobileGentleModeBtn');
    if (icon) icon.setAttribute('data-lucide', isGentle ? 'sun' : 'moon');
    if (lbl) lbl.textContent = isGentle ? 'Warm Light' : 'Gentle Mode';
    if (mobileBtn) mobileBtn.textContent = isGentle ? 'Switch to Warm Light Mode' : 'Switch to Gentle Low-Glare Mode';
    if (window.lucide) lucide.createIcons();
  }

  window.toggleGentleMode = function () {
    const cur = document.documentElement.getAttribute('data-theme');
    const next = cur === 'gentle' ? 'warm' : 'gentle';
    applyTheme(next);
    if (window.showToast) {
      window.showToast(next === 'gentle' ? 'Gentle low-glare mode on.' : 'Warm daylight mode on.', 'info');
    }
  };

  // =========================================================================
  // 2. QUIET HOURS SCHEDULE (Auto-mutes standard chimes outside school hours)
  // =========================================================================
  function getQuietHours() {
    return readJson(QUIET_KEY, {
      enabled: true,
      start: '16:30',
      end: '07:00',
      weekends: true,
      allowUrgentThrough: true,
      allowLockdownThrough: true
    });
  }

  window.isWithinQuietHours = function (alertLevel) {
    const q = getQuietHours();
    if (!q.enabled) return false;
    if (alertLevel === 'lockdown' && q.allowLockdownThrough) return false;
    if (alertLevel === 'urgent' && q.allowUrgentThrough) return false;

    const now = new Date();
    const day = now.getDay();
    if (q.weekends && (day === 0 || day === 6)) return true;

    const curMins = now.getHours() * 60 + now.getMinutes();
    const [sh, sm] = String(q.start || '16:30').split(':').map(Number);
    const [eh, em] = String(q.end || '07:00').split(':').map(Number);
    const startMins = (sh || 0) * 60 + (sm || 0);
    const endMins = (eh || 0) * 60 + (em || 0);

    if (startMins <= endMins) return curMins >= startMins && curMins < endMins;
    return curMins >= startMins || curMins < endMins;
  };

  window.saveQuietHoursPrefs = function () {
    const q = {
      enabled: Boolean(document.getElementById('quietHoursEnabled') && document.getElementById('quietHoursEnabled').checked),
      start: (document.getElementById('quietHoursStart') && document.getElementById('quietHoursStart').value) || '16:30',
      end: (document.getElementById('quietHoursEnd') && document.getElementById('quietHoursEnd').value) || '07:00',
      weekends: Boolean(document.getElementById('quietHoursWeekends') && document.getElementById('quietHoursWeekends').checked),
      allowUrgentThrough: Boolean(document.getElementById('quietAllowUrgent') && document.getElementById('quietAllowUrgent').checked),
      allowLockdownThrough: true
    };
    writeJson(QUIET_KEY, q);
    if (window.showToast) window.showToast('Quiet hours saved.', 'info');
  };

  function hydrateQuietHoursUI() {
    const q = getQuietHours();
    const en = document.getElementById('quietHoursEnabled');
    const st = document.getElementById('quietHoursStart');
    const ed = document.getElementById('quietHoursEnd');
    const wk = document.getElementById('quietHoursWeekends');
    const ur = document.getElementById('quietAllowUrgent');
    if (en) en.checked = Boolean(q.enabled);
    if (st) st.value = q.start || '16:30';
    if (ed) ed.value = q.end || '07:00';
    if (wk) wk.checked = Boolean(q.weekends);
    if (ur) ur.checked = Boolean(q.allowUrgentThrough);
  }

  // Wrap fwAudio sound methods to respect Quiet Hours gracefully
  function patchAudioForQuietHours() {
    if (!window.fwAudio || window.fwAudio._quietPatched) return;
    window.fwAudio._quietPatched = true;
    const origStd = window.fwAudio.playStandardChime.bind(window.fwAudio);
    const origUrg = window.fwAudio.playUrgentAlert.bind(window.fwAudio);
    window.fwAudio.playStandardChime = function (force) {
      if (!force && window.isWithinQuietHours('standard')) return;
      return origStd(force);
    };
    window.fwAudio.playUrgentAlert = function (force) {
      if (!force && window.isWithinQuietHours('urgent')) return;
      return origUrg(force);
    };
  }

  // =========================================================================
  // 3. PERMA PRE / POST ASSESSMENT (Survey-design standard, N>=5 anonymity)
  // =========================================================================
  let currentPermaPhase = 'pre';
  let currentPermaAnswers = {};

  function getSchoolPermaList() {
    const fw = fwRef();
    const all = readJson(PERMA_KEY, {});
    return all[fw ? fw.getSchoolId() : 'default'] || [];
  }

  function savePermaEntry(entry) {
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const all = readJson(PERMA_KEY, {});
    if (!all[sid]) all[sid] = [];
    // Keep latest entry per user+phase for clean pre/post pairing
    all[sid] = all[sid].filter((e) => !(e.email === entry.email && e.phase === entry.phase));
    all[sid].push(entry);
    writeJson(PERMA_KEY, all);
  }

  function getPermaWindow() {
    const fw = fwRef();
    const all = readJson(PERMA_WINDOW_KEY, {});
    return all[fw ? fw.getSchoolId() : 'default'] || { midOpen: false, postOpen: false, midOpenedAt: null, postOpenedAt: null };
  }

  window.togglePermaWindow = function (phase) {
    const fw = fwRef();
    if (!fw || !fw.isAdmin()) return;
    const key = phase === 'mid' ? 'mid' : 'post';
    const sid = fw.getSchoolId();
    const all = readJson(PERMA_WINDOW_KEY, {});
    const cur = all[sid] || { midOpen: false, postOpen: false, midOpenedAt: null, postOpenedAt: null };
    const field = key === 'mid' ? 'midOpen' : 'postOpen';
    const tsField = key === 'mid' ? 'midOpenedAt' : 'postOpenedAt';
    const nextOpen = !cur[field];
    all[sid] = { ...cur, [field]: nextOpen, [tsField]: nextOpen ? Date.now() : cur[tsField] };
    writeJson(PERMA_WINDOW_KEY, all);
    renderPermaSnapshot();
    renderAdminPermaSummary();
    if (window.showToast) {
      const lbl = key === 'mid' ? 'Mid-Year Check-In' : 'End-of-Year Post-Assessment';
      window.showToast(nextOpen ? `${lbl} window is now OPEN for staff.` : `${lbl} window closed.`, 'info');
    }
  };

  window.togglePostAssessmentWindow = function () {
    window.togglePermaWindow('post');
  };

  function getUserPermaEntries() {
    const fw = fwRef();
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    const entries = getSchoolPermaList().filter((e) => e.email === email);
    return {
      email,
      pre: entries.find((e) => e.phase === 'pre') || null,
      mid: entries.find((e) => e.phase === 'mid') || null,
      post: entries.find((e) => e.phase === 'post') || null
    };
  }

  window.openPermaModal = function (phase) {
    currentPermaPhase = phase === 'mid' ? 'mid' : (phase === 'post' ? 'post' : 'pre');
    const { pre, mid, post } = getUserPermaEntries();
    const win = getPermaWindow();

    // Enforce survey integrity: one-time Pre; Admin-gated one-time Mid-Year & Post
    if (currentPermaPhase === 'pre' && pre) {
      if (window.showToast) window.showToast(`Pre-Assessment completed on ${new Date(pre.createdAt).toLocaleDateString()} (locked to protect your baseline).`, 'info');
      return;
    }
    if (currentPermaPhase === 'mid' && mid) {
      if (window.showToast) window.showToast(`Mid-Year Check-In already completed on ${new Date(mid.createdAt).toLocaleDateString()}.`, 'info');
      return;
    }
    if (currentPermaPhase === 'mid' && !win.midOpen) {
      if (window.showToast) window.showToast('Mid-Year Check-In opens when your school administrator starts the Semester 1 window.', 'info');
      return;
    }
    if (currentPermaPhase === 'post' && post) {
      if (window.showToast) window.showToast(`Post-Assessment already completed on ${new Date(post.createdAt).toLocaleDateString()}.`, 'info');
      return;
    }
    if (currentPermaPhase === 'post' && !win.postOpen) {
      if (window.showToast) window.showToast('End-of-Year Post-Assessment opens when your school administrator starts the final window.', 'info');
      return;
    }

    currentPermaAnswers = {};

    const title = document.getElementById('permaModalTitle');
    const sub = document.getElementById('permaModalSubtitle');
    if (title) {
      title.textContent = currentPermaPhase === 'mid'
        ? 'Mid-Year Wellbeing Check-In'
        : (currentPermaPhase === 'post' ? 'End-of-Year Post-Assessment' : 'Pre-Use Wellbeing Baseline');
    }
    if (sub) {
      sub.textContent = currentPermaPhase === 'pre'
        ? 'One-time baseline (~60 sec). Locked after submitting so your true starting point is preserved. Private to your account.'
        : 'One-time snapshot for this evaluation wave. Please answer based on the past two weeks at this school. Private to your account.';
    }

    const body = document.getElementById('permaQuestionsContainer');
    if (body) {
      const stem = `<div class="px-3 py-2 rounded-xl bg-[#EDF3EF] border border-[#5B7F70]/25 text-xs font-bold text-[#26413C]">Over the past two weeks at this school&hellip;</div>`;
      body.innerHTML = stem + PERMA_ITEMS.map((item, idx) => `
        <div class="p-3 rounded-2xl bg-white border border-slate-200 space-y-2">
          <p class="text-xs font-bold text-[#0A1128] leading-snug">
            <span class="text-[#55868C] mr-1">${idx + 1}.</span>${esc(item.text)}
          </p>
          <div class="grid grid-cols-5 gap-1">
            ${LIKERT_OPTIONS.map((opt) => `
              <button type="button" data-q="${item.id}" data-val="${opt.val}" onclick="selectPermaAnswer('${item.id}', ${opt.val}, this)"
                class="perma-likert-btn py-1.5 px-1 rounded-xl border border-slate-200 bg-slate-50 text-[10px] font-semibold text-slate-600 hover:bg-[#EFF5F6] transition-colors text-center leading-tight">
                <span class="block text-xs font-extrabold text-[#0A1128]">${opt.val}</span>
                <span class="hidden sm:block text-[9px] leading-tight mt-0.5">${esc(opt.label.replace('Strongly ', 'Str. ').replace('Neither Agree nor Disagree', 'Neither'))}</span>
              </button>
            `).join('')}
          </div>
        </div>
      `).join('') + `<p class="text-[10px] text-slate-500 text-center">Scale: 1 = Strongly Disagree &middot; 2 = Disagree &middot; 3 = Neither Agree nor Disagree &middot; 4 = Agree &middot; 5 = Strongly Agree</p>`;
    }

    const countEl = document.getElementById('permaProgressCount');
    if (countEl) countEl.textContent = `0 / ${PERMA_ITEMS.length} answered`;
    const modal = document.getElementById('permaModal');
    if (modal) modal.classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  };

  window.closePermaModal = function () {
    const modal = document.getElementById('permaModal');
    if (modal) modal.classList.add('hidden');
  };

  window.selectPermaAnswer = function (qId, val, btn) {
    currentPermaAnswers[qId] = val;
    const group = btn.parentElement;
    if (group) {
      group.querySelectorAll('.perma-likert-btn').forEach((b) => {
        b.classList.remove('bg-[#001F54]', 'text-white', 'border-[#001F54]');
        b.classList.add('bg-slate-50', 'text-slate-600', 'border-slate-200');
        const num = b.querySelector('span');
        if (num) num.classList.add('text-[#0A1128]');
      });
    }
    btn.classList.remove('bg-slate-50', 'text-slate-600', 'border-slate-200');
    btn.classList.add('bg-[#001F54]', 'text-white', 'border-[#001F54]');
    const num = btn.querySelector('span');
    if (num) num.classList.remove('text-[#0A1128]');

    const countEl = document.getElementById('permaProgressCount');
    if (countEl) countEl.textContent = `${Object.keys(currentPermaAnswers).length} / ${PERMA_ITEMS.length} answered`;
  };

  function computeDomainMeans(scores) {
    const domains = ['P', 'E', 'R', 'M', 'A'];
    const means = {};
    let total = 0;
    let totalCount = 0;
    domains.forEach((d) => {
      const vals = PERMA_ITEMS.filter((i) => i.domain === d).map((i) => Number(scores[i.id] || 0)).filter(Boolean);
      means[d] = vals.length ? Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2)) : 0;
      total += vals.reduce((a, b) => a + b, 0);
      totalCount += vals.length;
    });
    return { domainMeans: means, totalMean: totalCount ? Number((total / totalCount).toFixed(2)) : 0 };
  }

  window.submitPermaAssessment = function () {
    const missing = PERMA_ITEMS.filter((i) => !currentPermaAnswers[i.id]);
    if (missing.length > 0) {
      if (window.showToast) window.showToast(`Please answer all ${PERMA_ITEMS.length} questions (${missing.length} left).`, 'error');
      return;
    }
    const fw = fwRef();
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    const { domainMeans, totalMean } = computeDomainMeans(currentPermaAnswers);
    savePermaEntry({
      email,
      phase: currentPermaPhase,
      scores: { ...currentPermaAnswers },
      domainMeans,
      totalMean,
      createdAt: Date.now()
    });
    window.closePermaModal();
    renderPermaSnapshot();
    renderAdminPermaSummary();
    if (window.showToast) {
      const label = currentPermaPhase === 'mid' ? 'Mid-Year Check-In' : (currentPermaPhase === 'post' ? 'Post-Assessment' : 'Pre-Assessment');
      window.showToast(`${label} saved privately!`, 'success');
    }
  };

  function renderPermaSnapshot() {
    const el = document.getElementById('myPermaSnapshot');
    const preBtn = document.getElementById('wellbeingPreBtn');
    const midBtn = document.getElementById('wellbeingMidBtn');
    const postBtn = document.getElementById('wellbeingPostBtn');
    const profilePostBtn = document.getElementById('profilePostBtn');
    const { pre, mid, post } = getUserPermaEntries();
    const win = getPermaWindow();

    if (preBtn) {
      preBtn.disabled = Boolean(pre);
      preBtn.textContent = pre ? 'Pre ✓' : 'Pre (Baseline)';
      preBtn.className = pre
        ? 'px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold border border-slate-200 cursor-not-allowed'
        : 'px-2.5 py-1.5 rounded-xl bg-[#EFF5F6] text-[#001F54] text-xs font-bold border border-[#55868C]/30';
    }
    const midLocked = Boolean(mid) || !win.midOpen;
    if (midBtn) {
      midBtn.disabled = midLocked;
      midBtn.textContent = mid ? 'Mid ✓' : (win.midOpen ? 'Mid-Year' : 'Mid (Locked)');
      midBtn.className = midLocked
        ? 'px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold border border-slate-200 cursor-not-allowed'
        : 'px-2.5 py-1.5 rounded-xl bg-[#55868C] text-white text-xs font-bold';
    }
    const postLocked = Boolean(post) || !win.postOpen;
    if (postBtn) {
      postBtn.disabled = postLocked;
      postBtn.textContent = post ? 'Post ✓' : (win.postOpen ? 'Post (EOY)' : 'Post (Locked)');
      postBtn.className = postLocked
        ? 'px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-500 text-xs font-semibold border border-slate-200 cursor-not-allowed'
        : 'px-2.5 py-1.5 rounded-xl bg-[#001F54] text-white text-xs font-bold';
    }
    if (profilePostBtn) {
      profilePostBtn.disabled = postLocked;
      profilePostBtn.textContent = post ? 'Post Completed ✓' : (win.postOpen ? 'Take Post Check-In' : 'Post (Locked Until Window Opens)');
    }

    if (!el) return;

    const names = { P: 'Positive Emotion', E: 'Engagement', R: 'Relationships', M: 'Meaning', A: 'Accomplishment' };
    if (!pre && !mid && !post) {
      el.innerHTML = `<p class="text-xs text-slate-500">No baseline saved yet. Take your one-time <strong>Pre</strong> baseline now. <strong>Mid-Year</strong> and <strong>Post</strong> unlock when your school opens each evaluation window.</p>`;
      return;
    }
    const rows = ['P', 'E', 'R', 'M', 'A'].map((d) => {
      const pVal = pre ? pre.domainMeans[d] : null;
      const mVal = mid ? mid.domainMeans[d] : null;
      const qVal = post ? post.domainMeans[d] : null;
      const latest = qVal != null ? qVal : (mVal != null ? mVal : pVal);
      const parts = [];
      if (pVal != null) parts.push(`Pre ${pVal.toFixed(1)}`);
      if (mVal != null) parts.push(`Mid ${mVal.toFixed(1)}`);
      if (qVal != null) parts.push(`Post ${qVal.toFixed(1)}`);
      return `
        <div class="space-y-1">
          <div class="flex items-center justify-between text-xs gap-2">
            <span class="font-bold text-[#0A1128]">${names[d]}</span>
            <span class="text-[#55868C] font-semibold whitespace-nowrap">${parts.join(' &middot; ')}</span>
          </div>
          <div class="w-full h-2 rounded-full bg-slate-200 overflow-hidden flex">
            <div class="h-full bg-[#55868C]" style="width: ${(latest / 5) * 100}%"></div>
          </div>
        </div>
      `;
    }).join('');
    const overallParts = [];
    if (pre) overallParts.push(`<strong>Pre ${pre.totalMean.toFixed(2)}</strong>`);
    if (mid) overallParts.push(`<strong>Mid ${mid.totalMean.toFixed(2)}</strong>`);
    if (post) overallParts.push(`<strong>Post ${post.totalMean.toFixed(2)}</strong>`);
    el.innerHTML = `
      <div class="space-y-2.5">${rows}</div>
      <p class="text-[11px] text-slate-500 pt-2 border-t border-slate-100">
        Overall (1–5): ${overallParts.join(' &rarr; ')}.
        <em>Personal reflection snapshot inspired by Seligman&rsquo;s PERMA framework (not a clinical diagnosis).</em>
      </p>
    `;
  }

  function computeAggregatePerma() {
    const entries = getSchoolPermaList();
    const preList = entries.filter((e) => e.phase === 'pre');
    const midList = entries.filter((e) => e.phase === 'mid');
    const postList = entries.filter((e) => e.phase === 'post');
    function avg(list, keyFn) {
      if (!list.length) return null;
      return Number((list.reduce((s, x) => s + keyFn(x), 0) / list.length).toFixed(2));
    }
    const domains = ['P', 'E', 'R', 'M', 'A'];
    const summary = { preCount: preList.length, midCount: midList.length, postCount: postList.length, domains: {} };
    if (preList.length >= 5) summary.preOverall = avg(preList, (x) => x.totalMean);
    if (midList.length >= 5) summary.midOverall = avg(midList, (x) => x.totalMean);
    if (postList.length >= 5) summary.postOverall = avg(postList, (x) => x.totalMean);
    domains.forEach((d) => {
      summary.domains[d] = {
        pre: preList.length >= 5 ? avg(preList, (x) => x.domainMeans[d]) : null,
        mid: midList.length >= 5 ? avg(midList, (x) => x.domainMeans[d]) : null,
        post: postList.length >= 5 ? avg(postList, (x) => x.domainMeans[d]) : null
      };
    });
    return summary;
  }

  // Optional 1-Tap Weekly Pulse (strictly separate from PERMA, n>=5 anonymous)
  function getIsoWeekKey(dateObj) {
    const d = new Date(Date.UTC(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
    return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  let selectedPulseTag = '';
  let selectedPulseCtx = '';

  function getPulseContext() {
    const fw = fwRef();
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    return `${fw ? fw.getSchoolId() : 'default'}|${email}|${getIsoWeekKey(new Date())}`;
  }

  window.selectPulseTag = function (tag, btn) {
    const ctx = getPulseContext();
    if (selectedPulseCtx !== ctx) {
      selectedPulseCtx = ctx;
      selectedPulseTag = '';
    }
    selectedPulseTag = selectedPulseTag === tag ? '' : tag;
    document.querySelectorAll('.pulse-tag-btn').forEach((b) => {
      const active = b.getAttribute('data-tag') === selectedPulseTag;
      b.className = active
        ? 'pulse-tag-btn px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#26413C] text-white border border-[#26413C]'
        : 'pulse-tag-btn px-2.5 py-1 rounded-full text-[11px] font-semibold bg-white text-slate-600 border border-slate-200 hover:bg-[#EFF5F6]';
    });
  };

  window.submitWeeklyPulse = function (score) {
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    const weekKey = getIsoWeekKey(new Date());
    const ctx = `${sid}|${email}|${weekKey}`;
    if (selectedPulseCtx !== ctx) {
      selectedPulseCtx = ctx;
      selectedPulseTag = '';
    }
    const all = readJson(PULSE_KEY, {});
    if (!all[sid]) all[sid] = [];
    all[sid] = all[sid].filter((e) => !(e.email === email && e.weekKey === weekKey));
    all[sid].push({ email, weekKey, score: Number(score), tag: selectedPulseTag || '', updatedAt: Date.now() });
    writeJson(PULSE_KEY, all);
    incrementMyMilestone('mindful');
    renderWeeklyPulseUI();
    renderAdminPermaSummary();
    if (window.showToast) window.showToast('Anonymous weekly pulse saved. Thank you!', 'success');
  };

  function getWeeklyPulseAggregate(weekKey) {
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const list = (readJson(PULSE_KEY, {})[sid] || []).filter((e) => e.weekKey === weekKey);
    const mean = list.length >= 5 ? Number((list.reduce((s, e) => s + e.score, 0) / list.length).toFixed(2)) : null;
    const tagCounts = {};
    if (list.length >= 5) {
      list.forEach((e) => { if (e.tag) tagCounts[e.tag] = (tagCounts[e.tag] || 0) + 1; });
    }
    const topTag = Object.entries(tagCounts).sort((a, b) => b[1] - a[1])[0];
    return { weekKey, count: list.length, mean, topTag: topTag ? topTag[0] : '' };
  }

  function renderWeeklyPulseUI() {
    const box = document.getElementById('weeklyPulseWidget');
    if (!box) return;
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    const weekKey = getIsoWeekKey(new Date());
    const ctx = `${sid}|${email}|${weekKey}`;
    const mine = (readJson(PULSE_KEY, {})[sid] || []).find((e) => e.email === email && e.weekKey === weekKey);
    if (selectedPulseCtx !== ctx) {
      selectedPulseCtx = ctx;
      selectedPulseTag = (mine && mine.tag) ? mine.tag : '';
    }

    const labels = { 1: 'Drained', 2: 'Stretched', 3: 'Steady', 4: 'Good', 5: 'Energized' };
    box.innerHTML = `
      <div class="grid grid-cols-5 gap-1.5">
        ${[1, 2, 3, 4, 5].map((n) => `
          <button type="button" onclick="submitWeeklyPulse(${n})"
            class="py-2 rounded-xl border text-center transition-colors ${mine && mine.score === n ? 'bg-[#001F54] text-white border-[#001F54] font-extrabold' : 'bg-white text-[#0A1128] border-slate-200 hover:bg-[#EFF5F6] font-bold'}">
            <span class="block text-sm">${n}</span>
            <span class="block text-[9px] font-medium opacity-85">${labels[n]}</span>
          </button>
        `).join('')}
      </div>
      <div class="flex flex-wrap gap-1.5 pt-1">
        ${PULSE_TAGS.map((t) => `
          <button type="button" data-tag="${esc(t)}" onclick="selectPulseTag('${esc(t)}', this)"
            class="pulse-tag-btn px-2.5 py-1 rounded-full text-[11px] font-semibold border ${selectedPulseTag === t ? 'bg-[#26413C] text-white border-[#26413C]' : 'bg-white text-slate-600 border-slate-200 hover:bg-[#EFF5F6]'}">${esc(t)}</button>
        `).join('')}
      </div>
      <p class="text-[11px] text-slate-500">${mine ? `Recorded for ${weekKey} (${mine.score}/5${mine.tag ? ' • ' + esc(mine.tag) : ''}). Tap any number to update.` : `Optional &amp; anonymous (${weekKey}). Kept separate from your PERMA snapshots.`}</p>
    `;
  }

  function renderAdminPermaSummary() {
    const el = document.getElementById('adminPermaAggregate');
    const midBtn = document.getElementById('adminToggleMidWindowBtn');
    const winBtn = document.getElementById('adminTogglePostWindowBtn');
    const win = getPermaWindow();
    if (midBtn) {
      midBtn.textContent = win.midOpen ? 'Close Mid-Year Window' : 'Open Mid-Year Window';
      midBtn.className = win.midOpen
        ? 'px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold whitespace-nowrap'
        : 'px-3 py-1.5 rounded-xl bg-[#55868C] text-white text-xs font-bold whitespace-nowrap';
    }
    if (winBtn) {
      winBtn.textContent = win.postOpen ? 'Close Post Window' : 'Open Post Window';
      winBtn.className = win.postOpen
        ? 'px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold whitespace-nowrap'
        : 'px-3 py-1.5 rounded-xl bg-[#26413C] text-white text-xs font-bold whitespace-nowrap';
    }
    if (!el) return;
    const agg = computeAggregatePerma();
    const weekAgg = getWeeklyPulseAggregate(getIsoWeekKey(new Date()));
    const statusLine = `<p class="text-[11px] font-semibold mb-2 text-slate-600">Windows: <strong>Pre</strong> (open at signup) &middot; <strong>Mid-Year</strong> (${win.midOpen ? '<span class="text-emerald-700">OPEN</span>' : 'locked'}) &middot; <strong>Post</strong> (${win.postOpen ? '<span class="text-emerald-700">OPEN</span>' : 'locked'})</p>`;
    const pulseLine = weekAgg.count >= 5
      ? `<p class="text-xs text-[#26413C] bg-[#EDF3EF] border border-[#5B7F70]/25 rounded-xl px-3 py-2 mb-2"><strong>This Week&rsquo;s Anonymous Pulse (${weekAgg.weekKey}):</strong> ${weekAgg.mean}/5 across ${weekAgg.count} staff${weekAgg.topTag ? ` &middot; Top note: <strong>${esc(weekAgg.topTag)}</strong>` : ''}</p>`
      : `<p class="text-[11px] text-slate-500 mb-2">Weekly Pulse (${weekAgg.weekKey}): ${weekAgg.count} of 5 anonymous responses needed to display average.</p>`;

    if (agg.preCount < 5 && agg.midCount < 5 && agg.postCount < 5) {
      el.innerHTML = statusLine + pulseLine + `<p class="text-xs text-slate-500">PERMA waves unlock at <strong>5 respondents</strong> each to protect privacy (currently ${agg.preCount} pre, ${agg.midCount} mid, ${agg.postCount} post).</p>`;
      return;
    }
    const labels = { P: 'Positive Emotion', E: 'Engagement', R: 'Relationships', M: 'Meaning', A: 'Accomplishment' };
    el.innerHTML = statusLine + pulseLine + `
      <p class="text-xs text-slate-600 mb-2"><strong>PERMA Responses:</strong> ${agg.preCount} Pre &nbsp;|&nbsp; ${agg.midCount} Mid &nbsp;|&nbsp; ${agg.postCount} Post</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
        ${['P', 'E', 'R', 'M', 'A'].map((d) => {
          const item = agg.domains[d];
          return `<div class="p-2.5 rounded-xl bg-slate-50 border border-slate-200 flex justify-between gap-2"><span>${labels[d]}</span><span class="font-bold text-[#001F54] whitespace-nowrap">${item.pre != null ? 'Pre ' + item.pre : '—'} / ${item.mid != null ? 'Mid ' + item.mid : '—'} / ${item.post != null ? 'Post ' + item.post : '—'}</span></div>`;
        }).join('')}
      </div>
    `;
  }

  // =========================================================================
  // 4. AFTER-INCIDENT RECOVERY CARD + DISTRICT EAP / 988 RESOURCES
  // =========================================================================
  function getEapConfig() {
    const fw = fwRef();
    const all = readJson(EAP_KEY, {});
    return all[fw ? fw.getSchoolId() : 'default'] || {
      name: 'District Employee Assistance Program (EAP)',
      phone: '',
      url: '',
      counselorContact: ''
    };
  }

  window.saveEapConfig = function () {
    const fw = fwRef();
    if (!fw || !fw.isAdmin()) return;
    const all = readJson(EAP_KEY, {});
    all[fw.getSchoolId()] = {
      name: (document.getElementById('adminEapName').value || '').trim() || 'District EAP',
      phone: (document.getElementById('adminEapPhone').value || '').trim(),
      url: (document.getElementById('adminEapUrl').value || '').trim(),
      counselorContact: (document.getElementById('adminCounselorContact').value || '').trim()
    };
    writeJson(EAP_KEY, all);
    renderEapResources();
    if (window.showToast) window.showToast('Staff support & EAP info saved.', 'success');
  };

  function renderEapResources() {
    const eap = getEapConfig();
    const targets = [document.getElementById('wellbeingEapList'), document.getElementById('recoveryEapList')];
    const html = `
      <div class="p-3 rounded-xl bg-[#EFF5F6] border border-[#55868C]/25 text-xs space-y-1">
        <p class="font-bold text-[#0A1128]">${esc(eap.name)}</p>
        ${eap.phone ? `<p class="text-[#001F54]">Phone: <strong>${esc(eap.phone)}</strong></p>` : '<p class="text-slate-500">Admin can add your district EAP phone &amp; portal in the Admin Panel.</p>'}
        ${eap.url ? `<a href="${esc(eap.url)}" target="_blank" rel="noopener noreferrer" class="text-[#55868C] font-bold underline">Open EAP Portal</a>` : ''}
        ${eap.counselorContact ? `<p class="text-slate-600">School Contact: ${esc(eap.counselorContact)}</p>` : ''}
      </div>
      <div class="p-3 rounded-xl bg-white border border-slate-200 text-xs space-y-1">
        <p class="font-bold text-[#0A1128]">Confidential 24/7 Crisis Support</p>
        <p class="text-slate-600"><strong>988</strong> — Call or text 988 (Suicide &amp; Crisis Lifeline)</p>
        <p class="text-slate-600"><strong>741741</strong> — Text HOME to 741741 (Crisis Text Line)</p>
      </div>
    `;
    targets.forEach((t) => { if (t) t.innerHTML = html; });

    const nm = document.getElementById('adminEapName');
    const ph = document.getElementById('adminEapPhone');
    const ur = document.getElementById('adminEapUrl');
    const cc = document.getElementById('adminCounselorContact');
    if (nm) nm.value = eap.name || '';
    if (ph) ph.value = eap.phone || '';
    if (ur) ur.value = eap.url || '';
    if (cc) cc.value = eap.counselorContact || '';
  }

  window.openRecoveryModal = function (reason) {
    const lbl = document.getElementById('recoveryReasonLabel');
    if (lbl) lbl.textContent = reason || 'Take two quiet minutes to steady yourself after an intense moment.';
    renderEapResources();
    const modal = document.getElementById('recoveryModal');
    if (modal) modal.classList.remove('hidden');
    if (window.lucide) lucide.createIcons();
  };

  window.closeRecoveryModal = function () {
    const modal = document.getElementById('recoveryModal');
    if (modal) modal.classList.add('hidden');
  };

  window.recoveryRequestReset = function () {
    window.closeRecoveryModal();
    window.navigateTo('request-help');
    if (window.toggleRequestOption) window.toggleRequestOption('mindful-reset');
  };

  // =========================================================================
  // 5. BELL SCHEDULE PRESETS + DEFAULT WEEKLY AVAILABILITY + AUTO-EXPIRY
  // =========================================================================
  function getBellConfig() {
    const fw = fwRef();
    const all = readJson(BELL_KEY, {});
    return all[fw ? fw.getSchoolId() : 'default'] || { activePreset: 'regular', customName: 'Regular Day', periods: BELL_PRESETS.regular.periods };
  }

  window.setBellSchedulePreset = function (presetKey) {
    const fw = fwRef();
    if (!fw || !fw.isAdmin()) return;
    const preset = BELL_PRESETS[presetKey];
    if (!preset) return;
    const all = readJson(BELL_KEY, {});
    all[fw.getSchoolId()] = { activePreset: presetKey, customName: preset.name, periods: preset.periods };
    writeJson(BELL_KEY, all);
    renderBellScheduleUI();
    if (window.showToast) window.showToast(`Bell schedule set to ${preset.name}.`, 'success');
  };

  function renderBellScheduleUI() {
    const cfg = getBellConfig();
    const fw = fwRef();
    const pCount = fw && fw.getPeriodCount ? fw.getPeriodCount() : 7;
    const badge = document.getElementById('activeBellBadge');
    if (badge) badge.textContent = `${cfg.customName || 'Regular Day'} (${pCount} periods)`;
    ['regular', 'assembly', 'early'].forEach((k) => {
      const btn = document.getElementById('bell-preset-' + k);
      if (!btn) return;
      const active = cfg.activePreset === k;
      btn.className = active
        ? 'px-3 py-1.5 rounded-xl bg-[#001F54] text-white text-xs font-bold'
        : 'px-3 py-1.5 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50';
    });
  }

  window.saveMyDefaultAvailability = function () {
    const slots = [];
    document.querySelectorAll('#availTimeSlots .active-slot span').forEach((el) => slots.push(el.textContent.trim()));
    writeJson(DEFAULT_AVAIL_KEY, slots);
    if (window.showToast) window.showToast(`Saved ${slots.length} default planning slot(s).`, 'success');
  };

  function applyDefaultAvailabilityToSlots() {
    const defaults = readJson(DEFAULT_AVAIL_KEY, null);
    if (!defaults || !defaults.length) return;
    document.querySelectorAll('#availTimeSlots button').forEach((btn) => {
      const span = btn.querySelector('span');
      const label = span ? span.textContent.trim() : '';
      const shouldBeActive = defaults.includes(label);
      const isActive = btn.classList.contains('active-slot');
      if (shouldBeActive !== isActive && window.toggleAvailSlot) {
        window.toggleAvailSlot(btn, label);
      }
    });
  }

  // Auto-expire standby availability posted on a previous calendar day
  function expireStaleHelpers() {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    if (!school || !school.helpers || !school.helpers.length) return;
    const now = new Date();
    const before = school.helpers.length;
    school.helpers = school.helpers.filter((h) => {
      if (!h.updatedAt) return true;
      const d = new Date(h.updatedAt);
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    });
    if (school.helpers.length !== before && fw.mode === 'local' && window.persistState) {
      window.persistState();
    }
  }

  // =========================================================================
  // 6. 1-TAP 5-MIN COVER, CANCEL MY REQUEST, 5-SEC UNDO, ETA CHIPS, ESCALATION
  // =========================================================================
  function recordFulfilledMetric(req, claimTimeMs) {
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const all = readJson(METRICS_KEY, {});
    if (!all[sid]) all[sid] = { fulfilled: 0, responseTimesSec: [], byCategory: {}, byHour: {}, kudosCount: 0 };
    const m = all[sid];
    m.fulfilled += 1;
    if (claimTimeMs >= 0 && claimTimeMs < 3600000) m.responseTimesSec.push(Math.round(claimTimeMs / 1000));
    const cat = (req.options && req.options[0]) || 'General';
    m.byCategory[cat] = (m.byCategory[cat] || 0) + 1;
    const hr = new Date(req.createdAt || Date.now()).getHours();
    m.byHour[hr] = (m.byHour[hr] || 0) + 1;
    writeJson(METRICS_KEY, all);
  }

  window.quickFiveMinCover = function () {
    const fw = fwRef();
    const m = fw && fw.getMember();
    if (!m || !m.room) {
      if (window.showToast) window.showToast('Sign in and save your room # in My Profile to use 1-tap cover.', 'info');
      if (window.openProfileModal && m) window.openProfileModal();
      else if (window.openLoginModal) window.openLoginModal();
      return;
    }
    window.navigateTo('request-help');
    if (window.deselectAllRequestOptions) window.deselectAllRequestOptions();
    if (window.toggleRequestOption) window.toggleRequestOption('watch-class');
    if (window.setWatchMinutes) window.setWatchMinutes(5);
    const roomEl = document.getElementById('reqRoomNumber');
    if (roomEl) roomEl.value = m.room;
    const noteEl = document.getElementById('reqNotes');
    if (noteEl && !noteEl.value) noteEl.value = 'Quick 5-minute break requested.';
    window.submitHelpRequest();
    const latest = window.state && window.state.requests && window.state.requests[0];
    if (latest) showUndoBar(latest.id);
  };

  function showUndoBar(reqId) {
    const existing = document.getElementById('fwUndoBanner');
    if (existing) existing.remove();
    const bar = document.createElement('div');
    bar.id = 'fwUndoBanner';
    bar.className = 'fixed bottom-24 lg:bottom-6 left-1/2 -translate-x-1/2 z-50 bg-[#0A1128] text-white text-xs font-semibold px-4 py-2.5 rounded-2xl shadow-xl flex items-center gap-3';
    bar.innerHTML = `<span>Request sent.</span><button type="button" onclick="cancelMyRequest('${esc(reqId)}'); this.parentElement.remove();" class="px-2.5 py-1 rounded-lg bg-[#55868C] text-white font-bold">Undo</button>`;
    document.body.appendChild(bar);
    setTimeout(() => bar.remove(), 5500);
  }

  window.cancelMyRequest = function (reqId) {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    if (!school) return;
    school.requests = (school.requests || []).filter((r) => r.id !== reqId);
    if (window.persistState) window.persistState();
    if (window.fwRefreshAllUI) window.fwRefreshAllUI();
    if (window.showToast) window.showToast('Request canceled.', 'info');
  };

  window.setHelperEta = function (reqId, etaText) {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    if (!school) return;
    const req = (school.requests || []).find((r) => r.id === reqId);
    if (!req) return;
    req.etaNote = etaText;
    if (window.persistState) window.persistState();
    if (fw.channel) fw.channel.postMessage({ type: 'eta_updated', schoolId: school.id, reqId, etaText });
    if (window.fwRefreshAllUI) window.fwRefreshAllUI();
    if (window.showToast) window.showToast(`ETA shared: ${etaText}`, 'success');
  };

  function checkEscalations() {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    if (!school || !school.requests || !school.requests.length) return;
    const now = Date.now();
    let changed = false;
    school.requests.forEach((r) => {
      if (r.status === 'Open' && !r.escalated && r.createdAt) {
        const age = now - r.createdAt;
        const threshold = r.urgent ? ESCALATE_URGENT_MS : ESCALATE_STANDARD_MS;
        if (age >= threshold) {
          r.escalated = true;
          r.fallbackRoutedTo = r.fallbackRoutedTo || 'Admin / Office Escalation';
          changed = true;
          if (fw.isAdmin() && window.fwAudio) {
            window.fwAudio.playUrgentAlert();
          }
          if (window.showToast) window.showToast(`Unclaimed request escalated to Admin: ${r.room}`, 'error');
        }
      }
    });
    if (changed) {
      if (window.persistState) window.persistState();
      if (window.fwRefreshAllUI) window.fwRefreshAllUI();
    }
  }

  // Decorate rendered request cards with Cancel, ETA chips, and Escalation badge
  function enhanceRenderedRequestCards() {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    const m = fw && fw.getMember();
    if (!school || !school.requests) return;
    const feed = document.getElementById('requestsFeedList');
    if (!feed) return;

    const cards = feed.querySelectorAll(':scope > div');
    // Match against current filtered array in order
    const allReqs = window.state.requests || [];
    let filtered = allReqs;
    if (window.state.boardFilter === 'coverage') filtered = allReqs.filter((r) => (r.options || []).some((o) => o.includes('Watch')));
    else if (window.state.boardFilter === 'urgent') filtered = allReqs.filter((r) => r.urgent || (r.options || []).some((o) => o.includes('Urgent') || o.includes('Nurse') || o.includes('Medical')));
    else if (window.state.boardFilter === 'resolved') filtered = allReqs.filter((r) => r.status === 'Resolved');

    filtered.forEach((req, idx) => {
      const card = cards[idx];
      if (!card || card.dataset.fwEnhanced === '1') return;
      card.dataset.fwEnhanced = '1';

      if (req.escalated && req.status === 'Open') {
        const escBadge = document.createElement('div');
        escBadge.className = 'text-[11px] font-bold text-amber-900 bg-amber-50 border border-amber-300 rounded-lg px-2.5 py-1';
        escBadge.textContent = 'Unclaimed — escalated to Admin / Office';
        card.insertBefore(escBadge, card.lastElementChild);
      }

      if (req.status === 'Open' && m && req.createdByUid === m.uid) {
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'px-2.5 py-1 rounded-xl border border-slate-300 text-slate-600 hover:bg-rose-50 hover:text-rose-700 text-[11px] font-bold';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.onclick = () => window.cancelMyRequest(req.id);
        card.lastElementChild.appendChild(cancelBtn);
      }

      if (req.status === 'Claimed') {
        if (req.etaNote) {
          const etaPill = document.createElement('div');
          etaPill.className = 'text-[11px] font-bold text-[#001F54] bg-[#EFF5F6] border border-[#55868C]/30 rounded-lg px-2.5 py-1';
          etaPill.textContent = `Helper Update: ${req.etaNote}`;
          card.insertBefore(etaPill, card.lastElementChild);
        }
        if (m && req.claimedByUid === m.uid) {
          const etaBar = document.createElement('div');
          etaBar.className = 'flex flex-wrap gap-1 pt-1';
          ['1 min away', '2–3 min away', 'Bringing supplies', 'Delayed — need backup'].forEach((label) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = `px-2 py-0.5 rounded-lg text-[10px] font-bold border ${req.etaNote === label ? 'bg-[#001F54] text-white border-[#001F54]' : 'bg-white text-[#001F54] border-[#55868C]/30 hover:bg-[#EFF5F6]'}`;
            b.textContent = label;
            b.onclick = () => window.setHelperEta(req.id, label);
            etaBar.appendChild(b);
          });
          card.insertBefore(etaBar, card.lastElementChild);
        }
      }
    });
  }

  // Wrap claimHelpRequest, resolveHelpRequest, liftActiveLockdown to track metrics + gentle recovery card
  function patchCoreHooks() {
    if (window.claimHelpRequest && !window.claimHelpRequest._wPatched) {
      const origClaim = window.claimHelpRequest;
      window.claimHelpRequest = async function (reqId) {
        const undoBar = document.getElementById('fwUndoBanner');
        if (undoBar) undoBar.remove();
        const school = fwRef() && fwRef().getSchool();
        const req = school && (school.requests || []).find((r) => r.id === reqId);
        await origClaim(reqId);
        if (req) {
          recordFulfilledMetric(req, Date.now() - (req.createdAt || Date.now()));
          incrementCampusGoal();
          incrementMyMilestone('claims');
        }
      };
      window.claimHelpRequest._wPatched = true;
    }

    if (window.submitGratitudeNote && !window.submitGratitudeNote._wPatched) {
      const origKudos = window.submitGratitudeNote;
      window.submitGratitudeNote = function () {
        const fw = fwRef();
        const beforeCount = (fw && fw.getSchool && (fw.getSchool().kudos || []).length) || 0;
        const ret = origKudos();
        const afterCount = (fw && fw.getSchool && (fw.getSchool().kudos || []).length) || 0;
        if (afterCount > beforeCount) {
          incrementCampusGoal();
          incrementMyMilestone('kudos');
        }
        return ret;
      };
      window.submitGratitudeNote._wPatched = true;
    }

    if (window.resolveHelpRequest && !window.resolveHelpRequest._wPatched) {
      const origRes = window.resolveHelpRequest;
      window.resolveHelpRequest = async function (reqId) {
        const school = fwRef() && fwRef().getSchool();
        const req = school && (school.requests || []).find((r) => r.id === reqId);
        const wasUrgent = req && req.urgent;
        await origRes(reqId);
        if (wasUrgent) window.openRecoveryModal('That urgent moment is resolved. Take a quiet breath if you need to reset.');
      };
      window.resolveHelpRequest._wPatched = true;
    }

    if (window.liftActiveLockdown && !window.liftActiveLockdown._wPatched) {
      const origLift = window.liftActiveLockdown;
      window.liftActiveLockdown = async function () {
        await origLift();
        window.openRecoveryModal('All Clear has been issued. Take a brief grounding moment before resuming.');
      };
      window.liftActiveLockdown._wPatched = true;
    }

    if (window.renderRequestsFeed && !window.renderRequestsFeed._wPatched) {
      const origRender = window.renderRequestsFeed;
      window.renderRequestsFeed = function () {
        origRender();
        enhanceRenderedRequestCards();
      };
      window.renderRequestsFeed._wPatched = true;
    }
  }

  // =========================================================================
  // 7. GOOGLE DOCS-READY ANONYMIZED IMPACT REPORT (No Microsoft/Sheets needed)
  // =========================================================================
  function buildImpactReportHtml() {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    const sid = school ? school.id : 'default';
    const metrics = readJson(METRICS_KEY, {})[sid] || { fulfilled: 0, responseTimesSec: [], byCategory: {}, byHour: {} };
    const sorted = [...(metrics.responseTimesSec || [])].sort((a, b) => a - b);
    const medianSec = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
    const kudosCount = school && school.kudos ? school.kudos.length : 0;
    const membersArr = school && school.members ? Object.values(school.members).filter((m) => m.active !== false) : [];
    const memberCount = membersArr.length;
    const posCounts = {};
    membersArr.forEach((m) => {
      const pos = m.position || 'Unspecified';
      posCounts[pos] = (posCounts[pos] || 0) + 1;
    });
    const posRows = Object.entries(posCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<tr><td style="padding:5pt 10pt;border:1pt solid #CBD5E1;">${esc(k)}</td><td style="padding:5pt 10pt;border:1pt solid #CBD5E1;font-weight:bold;">${v}</td></tr>`)
      .join('') || `<tr><td colspan="2" style="padding:5pt 10pt;border:1pt solid #CBD5E1;color:#64748B;">No profiles registered yet.</td></tr>`;
    const agg = computeAggregatePerma();

    const peakHour = Object.entries(metrics.byHour || {}).sort((a, b) => b[1] - a[1])[0];
    const peakLabel = peakHour ? `${((Number(peakHour[0]) + 11) % 12) + 1}:00 ${Number(peakHour[0]) >= 12 ? 'PM' : 'AM'} (${peakHour[1]} requests)` : 'Not enough data yet';

    const catRows = Object.entries(metrics.byCategory || {})
      .map(([k, v]) => `<tr><td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">${esc(k)}</td><td style="padding:6pt 10pt;border:1pt solid #CBD5E1;font-weight:bold;">${v}</td></tr>`)
      .join('') || `<tr><td colspan="2" style="padding:6pt 10pt;border:1pt solid #CBD5E1;color:#64748B;">No fulfilled requests logged yet.</td></tr>`;

    const permaSection = (agg.preCount >= 5 || agg.midCount >= 5 || agg.postCount >= 5)
      ? `<table style="width:100%;border-collapse:collapse;margin-top:8pt;">
          <tr style="background:#EDF3EF;color:#26413C;font-weight:bold;">
            <td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">PERMA Domain</td>
            <td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">Pre (n=${agg.preCount})</td>
            <td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">Mid-Year (n=${agg.midCount})</td>
            <td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">Post (n=${agg.postCount})</td>
          </tr>
          ${['P', 'E', 'R', 'M', 'A'].map((d) => {
            const label = { P: 'Positive Emotion', E: 'Engagement', R: 'Relationships', M: 'Meaning', A: 'Accomplishment' }[d];
            const item = agg.domains[d];
            return `<tr><td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">${label}</td><td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">${item.pre != null ? item.pre : 'n<5'}</td><td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">${item.mid != null ? item.mid : 'n<5'}</td><td style="padding:6pt 10pt;border:1pt solid #CBD5E1;">${item.post != null ? item.post : 'n<5'}</td></tr>`;
          }).join('')}
        </table>`
      : `<p style="font-size:10pt;color:#5E6B66;"><em>Hidden to protect privacy until at least 5 educators complete a wave (currently ${agg.preCount} pre, ${agg.midCount} mid, ${agg.postCount} post).</em></p>`;

    const weekAgg = getWeeklyPulseAggregate(getIsoWeekKey(new Date()));
    const pulseSummaryHtml = weekAgg.count >= 5
      ? `<p style="font-size:10pt;color:#26413C;"><strong>Current Weekly Pulse (${weekAgg.weekKey}):</strong> ${weekAgg.mean}/5 across ${weekAgg.count} educators${weekAgg.topTag ? ` (top note: ${esc(weekAgg.topTag)})` : ''}.</p>`
      : `<p style="font-size:10pt;color:#5E6B66;"><em>Weekly Pulse (${weekAgg.weekKey}): hidden until 5 anonymous responses are logged (${weekAgg.count} of 5 so far).</em></p>`;

    return `
      <div style="font-family:Georgia,serif;max-width:780px;color:#1F2B28;line-height:1.5;">
        <h1 style="color:#26413C;border-bottom:2pt solid #5B7F70;padding-bottom:6pt;margin-bottom:6pt;">FacultyWell Anonymized Campus Impact Summary</h1>
        <p style="font-size:10.5pt;color:#5E6B66;margin-top:0;"><strong>School:</strong> ${esc(school ? school.name : '')} &nbsp;|&nbsp; <strong>Generated:</strong> ${new Date().toLocaleDateString()} &nbsp;|&nbsp; <strong>Registered Staff:</strong> ${memberCount}</p>
        <p style="font-size:9.5pt;color:#5E6B66;">This summary contains strictly anonymized, aggregate metrics — no individual teacher names, rooms, journals, or student information.</p>

        <h2 style="color:#26413C;margin-top:16pt;">Key Highlights</h2>
        <table style="width:100%;border-collapse:collapse;">
          <tr style="background:#EDF3EF;color:#26413C;font-weight:bold;">
            <td style="padding:8pt;border:1pt solid #CBD5E1;">Requests Fulfilled</td>
            <td style="padding:8pt;border:1pt solid #CBD5E1;">Median Response Time</td>
            <td style="padding:8pt;border:1pt solid #CBD5E1;">Peer Kudos Posted</td>
            <td style="padding:8pt;border:1pt solid #CBD5E1;">Peak Demand Hour</td>
          </tr>
          <tr>
            <td style="padding:8pt;border:1pt solid #CBD5E1;font-size:14pt;font-weight:bold;">${metrics.fulfilled}</td>
            <td style="padding:8pt;border:1pt solid #CBD5E1;font-size:14pt;font-weight:bold;">${medianSec != null ? `${Math.floor(medianSec / 60)}m ${medianSec % 60}s` : '—'}</td>
            <td style="padding:8pt;border:1pt solid #CBD5E1;font-size:14pt;font-weight:bold;">${kudosCount}</td>
            <td style="padding:8pt;border:1pt solid #CBD5E1;font-size:11pt;">${esc(peakLabel)}</td>
          </tr>
        </table>

        <h2 style="color:#26413C;margin-top:16pt;">Requests by Support Category</h2>
        <table style="width:100%;border-collapse:collapse;">${catRows}</table>

        <h2 style="color:#26413C;margin-top:16pt;">Registered Staff by Position (Counts Only)</h2>
        <table style="width:100%;border-collapse:collapse;">${posRows}</table>

        <h2 style="color:#26413C;margin-top:16pt;">Anonymized PERMA Pre / Mid-Year / Post Snapshot (1–5 Scale)</h2>
        ${permaSection}
        ${pulseSummaryHtml}
        <p style="font-size:8.5pt;color:#64748B;margin-top:16pt;">FacultyWell — Research Framework: Dr. Angela Adair, Ph.D., Educational Leadership &amp; Program Evaluation.</p>
      </div>
    `;
  }

  window.openImpactReportGoogleDocs = function () {
    const html = buildImpactReportHtml();
    const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' })
          })
        ]).catch(() => navigator.clipboard.writeText(plain).catch(() => { }));
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(plain).catch(() => { });
      }
    } catch (e) { }
    if (window.showToast) window.showToast('Formatted Impact Report copied — paste straight into Google Docs!', 'success');
    const modal = document.getElementById('googleDocsExportModal');
    if (modal) modal.classList.remove('hidden');
  };

  window.printImpactReport = function () {
    const win = window.open('', '_blank', 'width=820,height=900');
    if (!win) {
      window.showToast('Allow pop-ups to print the summary report.', 'error');
      return;
    }
    win.document.write(`<html><head><title>FacultyWell Impact Report</title></head><body style="padding:36px;">${buildImpactReportHtml()}</body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
  };

  window.downloadImpactReportWordDoc = function () {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    const docHtml = `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'>
<head><meta charset='utf-8'><title>FacultyWell Impact Report</title></head>
<body style="margin:0.8in;">${buildImpactReportHtml()}</body></html>`;
    const blob = new Blob(['\ufeff', docHtml], { type: 'application/msword;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(school ? school.name : 'FacultyWell').replace(/\s+/g, '_')}_Impact_Report.doc`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    if (window.showToast) window.showToast('Downloaded anonymized Impact Report (.doc)!', 'success');
  };

  // Strictly de-identified CSV (no names, emails, or room numbers; gated at n>=5 per phase)
  window.downloadDeidentifiedPermaCsv = function () {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    const entries = getSchoolPermaList();
    const preEntries = entries.filter((e) => e.phase === 'pre');
    const midEntries = entries.filter((e) => e.phase === 'mid');
    const postEntries = entries.filter((e) => e.phase === 'post');
    const eligible = [
      ...(preEntries.length >= 5 ? preEntries : []),
      ...(midEntries.length >= 5 ? midEntries : []),
      ...(postEntries.length >= 5 ? postEntries : [])
    ];
    if (!eligible.length) {
      if (window.showToast) window.showToast(`Needs at least 5 responses in a wave to export anonymized data (${preEntries.length} pre, ${midEntries.length} mid, ${postEntries.length} post).`, 'info');
      return;
    }
    const membersByEmail = {};
    Object.values((school && school.members) || {}).forEach((m) => {
      if (m.email) membersByEmail[m.email.toLowerCase()] = m.position || 'Unspecified';
    });
    // Stable anonymous IDs per school export without exposing emails
    const anonMap = {};
    let seq = 1;
    const header = ['anon_id', 'phase', 'position', 'P1', 'P2', 'E1', 'E2', 'R1', 'R2', 'M1', 'M2', 'A1', 'A2', 'mean_P', 'mean_E', 'mean_R', 'mean_M', 'mean_A', 'overall_mean'];
    const lines = [header.join(',')];
    eligible.forEach((e) => {
      if (!anonMap[e.email]) anonMap[e.email] = 'P' + String(seq++).padStart(3, '0');
      const pos = String(membersByEmail[e.email] || 'Unspecified').replace(/,/g, ' ');
      const s = e.scores || {};
      const dm = e.domainMeans || {};
      lines.push([
        anonMap[e.email], e.phase, `"${pos}"`,
        s.P1 || '', s.P2 || '', s.E1 || '', s.E2 || '', s.R1 || '', s.R2 || '', s.M1 || '', s.M2 || '', s.A1 || '', s.A2 || '',
        dm.P || '', dm.E || '', dm.R || '', dm.M || '', dm.A || '', e.totalMean || ''
      ].join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(school ? school.name : 'FacultyWell').replace(/\s+/g, '_')}_PERMA_Deidentified.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    if (window.showToast) window.showToast('Downloaded de-identified PERMA CSV (no names, emails, or rooms).', 'success');
  };

  // =========================================================================
  // 8. SLEEK PRINTABLE FACULTY LOUNGE ONBOARDING POSTER (QR Code, Zero Fluff)
  // =========================================================================
  window.openOnboardingPoster = function () {
    const fw = fwRef();
    const school = fw && fw.getSchool();
    const url = 'https://adairgarrett.github.io/teacherwellbeing/';
    const sName = document.getElementById('posterSchoolName');
    const sCode = document.getElementById('posterJoinCode');
    const sUrl = document.getElementById('posterUrlText');
    const qrBox = document.getElementById('posterQrContainer');
    if (sName) sName.textContent = school ? school.name : 'FacultyWell Campus';
    if (sCode) sCode.textContent = school ? school.joinCode : '----';
    if (sUrl) sUrl.textContent = url.replace('https://', '');
    if (qrBox) {
      qrBox.innerHTML = '';
      if (window.QRCode) {
        new window.QRCode(qrBox, { text: url, width: 148, height: 148, colorDark: '#1F2B28', colorLight: '#FFFFFF', correctLevel: window.QRCode.CorrectLevel.M });
      } else {
        qrBox.innerHTML = `<img src="https://api.qrserver.com/v1/create-qr-code/?size=160x160&data=${encodeURIComponent(url)}" alt="QR Code" width="148" height="148" style="border-radius:8px;">`;
      }
    }
    const modal = document.getElementById('onboardingPosterModal');
    if (modal) modal.classList.remove('hidden');
  };

  window.closeOnboardingPoster = function () {
    const modal = document.getElementById('onboardingPosterModal');
    if (modal) modal.classList.add('hidden');
  };

  window.printOnboardingPoster = function () {
    document.body.classList.add('fw-print-poster');
    window.print();
    setTimeout(() => document.body.classList.remove('fw-print-poster'), 500);
  };

  // =========================================================================
  // 9. PERSONAL DATA EXPORT (Google Docs-ready) & DELETE CONTROLS
  // =========================================================================
  window.exportMyPersonalData = function () {
    const fw = fwRef();
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    const priv = (fw && fw.store && fw.store.privateByEmail && fw.store.privateByEmail[email]) || { goals: [], journalEntries: [] };
    const perma = getSchoolPermaList().filter((e) => e.email === email);

    const html = `
      <div style="font-family:Georgia,serif;color:#1F2B28;max-width:760px;">
        <h1 style="color:#26413C;border-bottom:2pt solid #5B7F70;padding-bottom:4pt;">My FacultyWell Personal Data Export</h1>
        <p><strong>Name:</strong> ${esc(m ? m.name : 'Guest')} &nbsp;|&nbsp; <strong>Position:</strong> ${esc(m ? m.position : '—')} &nbsp;|&nbsp; <strong>Room:</strong> ${esc(m ? m.room : '—')}</p>
        <h2 style="color:#26413C;">SMART Goals (${(priv.goals || []).length})</h2>
        ${(priv.goals || []).map((g, i) => `<p><strong>Goal ${i + 1}:</strong> ${esc(g.specific)} (${g.progress || 0}%)</p>`).join('') || '<p>None saved.</p>'}
        <h2 style="color:#26413C;">Brain Dump Journal (${(priv.journalEntries || []).length})</h2>
        ${(priv.journalEntries || []).map((j) => `<p><em>${esc(j.date || '')}:</em> ${esc(j.text)}</p>`).join('') || '<p>None saved.</p>'}
        <h2 style="color:#26413C;">PERMA Snapshots (${perma.length})</h2>
        ${perma.map((p) => `<p><strong>${p.phase.toUpperCase()}:</strong> Overall ${p.totalMean}/5 (P:${p.domainMeans.P}, E:${p.domainMeans.E}, R:${p.domainMeans.R}, M:${p.domainMeans.M}, A:${p.domainMeans.A})</p>`).join('') || '<p>None saved.</p>'}
      </div>
    `;
    try {
      if (navigator.clipboard && window.ClipboardItem) {
        navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([html.replace(/<[^>]+>/g, ' ')], { type: 'text/plain' }) })]).catch(() => { });
      }
    } catch (e) { }
    if (window.showToast) window.showToast('Personal data copied — paste straight into Google Docs!', 'success');
    const modal = document.getElementById('googleDocsExportModal');
    if (modal) modal.classList.remove('hidden');
  };

  window.deleteMyPersonalData = function () {
    if (!confirm('Permanently delete your private SMART Goals, Brain Dump Journal, and PERMA survey responses from this device?')) return;
    const fw = fwRef();
    const m = fw && fw.getMember();
    const email = m ? m.email.toLowerCase() : '__guest__';
    if (fw && fw.store && fw.store.privateByEmail) {
      fw.store.privateByEmail[email] = { goals: [], journalEntries: [] };
    }
    const sid = fw ? fw.getSchoolId() : 'default';
    const allPerma = readJson(PERMA_KEY, {});
    if (allPerma[sid]) {
      allPerma[sid] = allPerma[sid].filter((e) => e.email !== email);
      writeJson(PERMA_KEY, allPerma);
    }
    const allPulse = readJson(PULSE_KEY, {});
    if (allPulse[sid]) {
      allPulse[sid] = allPulse[sid].filter((e) => e.email !== email);
      writeJson(PULSE_KEY, allPulse);
    }
    selectedPulseTag = '';
    selectedPulseCtx = '';
    if (window.fwPlanner && window.fwPlanner.clearUserData) window.fwPlanner.clearUserData(sid, email);
    const allMs = readJson(MILESTONES_KEY, {});
    if (allMs[sid] && allMs[sid][email]) {
      delete allMs[sid][email];
      writeJson(MILESTONES_KEY, allMs);
    }
    localStorage.removeItem(DEFAULT_AVAIL_KEY);
    if (window.persistState) window.persistState();
    if (window.fwRefreshAllUI) window.fwRefreshAllUI();
    renderPermaSnapshot();
    renderWeeklyPulseUI();
    renderMyMilestonesUI();
    renderAdminPermaSummary();
    if (window.showToast) window.showToast('Your private goals, journal, PERMA, and pulse entries were deleted.', 'info');
  };

  // =========================================================================
  // 10. COLLECTIVE CAMPUS GOAL METER (#1) & PRIVATE MILESTONE BADGES (#4)
  // =========================================================================
  function getMonthKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  function getCampusGoalState() {
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const all = readJson(CAMPUS_GOAL_KEY, {});
    const mk = getMonthKey();
    const cfg = all[sid] || { target: 25, reward: 'Faculty coffee bar', counts: {} };
    if (!cfg.counts) cfg.counts = {};
    return { all, sid, mk, cfg, count: Number(cfg.counts[mk] || 0) };
  }

  function incrementCampusGoal() {
    const { all, sid, mk, cfg, count } = getCampusGoalState();
    cfg.counts[mk] = count + 1;
    all[sid] = cfg;
    writeJson(CAMPUS_GOAL_KEY, all);
    renderCampusGoalUI();
  }

  window.saveCampusGoalSettings = function () {
    const fw = fwRef();
    if (!fw || !fw.isAdmin()) return;
    const tEl = document.getElementById('adminCampusGoalTarget');
    const rEl = document.getElementById('adminCampusGoalReward');
    const target = Math.max(5, Math.min(500, Math.round(Number(tEl ? tEl.value : 25) || 25)));
    const reward = String(rEl ? rEl.value : '').trim().slice(0, 60);
    const { all, sid, cfg } = getCampusGoalState();
    cfg.target = target;
    cfg.reward = reward;
    all[sid] = cfg;
    writeJson(CAMPUS_GOAL_KEY, all);
    renderCampusGoalUI();
    if (window.showToast) window.showToast(`Monthly campus goal updated (${target} acts of care).`, 'success');
  };

  function renderCampusGoalUI() {
    const box = document.getElementById('campusGoalCardContainer');
    const { cfg, count } = getCampusGoalState();
    const target = Math.max(5, Number(cfg.target || 25));
    const pct = Math.min(100, Math.round((count / target) * 100));
    const reached = count >= target;
    const monthLabel = new Date().toLocaleDateString(undefined, { month: 'long' });

    const tEl = document.getElementById('adminCampusGoalTarget');
    const rEl = document.getElementById('adminCampusGoalReward');
    if (tEl && document.activeElement !== tEl) tEl.value = String(target);
    if (rEl && document.activeElement !== rEl) rEl.value = cfg.reward || '';

    if (!box) return;
    box.innerHTML = `
      <div class="p-4 sm:p-5 rounded-3xl bg-[#EDF3EF] border border-[#5B7F70]/30 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <span class="text-xs font-extrabold text-[#26413C] flex items-center gap-1.5">
            <span>${esc(monthLabel)} Acts of Care</span>
          </span>
          <span class="text-xs font-bold text-[#001F54]">${count} / ${target}</span>
        </div>
        <div class="w-full h-2.5 rounded-full bg-white/90 border border-[#5B7F70]/20 overflow-hidden">
          <div class="h-full bg-[#55868C] rounded-full transition-all duration-300" style="width: ${pct}%;"></div>
        </div>
        <p class="text-[11px] text-[#35423E]">
          ${reached
            ? `Goal reached! Thank you for lifting each other up this month${cfg.reward ? ` — <strong>${esc(cfg.reward)}</strong> unlocked` : ''}!`
            : `Every peer help or kudos counts together${cfg.reward ? ` &middot; Goal: <strong>${esc(cfg.reward)}</strong>` : ''}.`}
        </p>
      </div>
    `;
  }

  function getMyMilestones() {
    const fw = fwRef();
    const sid = fw ? fw.getSchoolId() : 'default';
    const m = fw && fw.getMember();
    const email = m && m.email ? m.email.toLowerCase() : '__guest__';
    const all = readJson(MILESTONES_KEY, {});
    const data = (all[sid] && all[sid][email]) || { claims: 0, kudos: 0, mindful: 0 };
    return { all, sid, email, data };
  }

  function incrementMyMilestone(kind) {
    const { all, sid, email, data } = getMyMilestones();
    if (!all[sid]) all[sid] = {};
    data[kind] = Number(data[kind] || 0) + 1;
    all[sid][email] = data;
    writeJson(MILESTONES_KEY, all);
    renderMyMilestonesUI();
  }

  function renderMyMilestonesUI() {
    const box = document.getElementById('myMilestonesCardContainer');
    if (!box) return;
    const { data } = getMyMilestones();
    const defs = [
      { id: 'first-step', title: 'First Step-In', desc: 'Claim 1 request', cur: data.claims || 0, need: 1 },
      { id: 'steady', title: 'Steady Helper', desc: 'Claim 5 requests', cur: data.claims || 0, need: 5 },
      { id: 'kind', title: 'Kind Words', desc: 'Send 1 kudos', cur: data.kudos || 0, need: 1 },
      { id: 'culture', title: 'Culture Builder', desc: 'Send 5 kudos', cur: data.kudos || 0, need: 5 },
      { id: 'pause', title: 'Mindful Pause', desc: 'Complete 1 check-in', cur: data.mindful || 0, need: 1 }
    ];
    const unlockedCount = defs.filter((b) => b.cur >= b.need).length;
    box.innerHTML = `
      <div class="glass-card rounded-3xl p-6 sm:p-7 border border-slate-200 space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-lg font-bold text-[#0A1128]">My Quiet Milestones</h3>
            <p class="text-xs text-[#627282]">Personal markers of care — just for you, no rankings.</p>
          </div>
          <span class="px-2.5 py-1 rounded-full text-xs font-bold bg-[#EDF3EF] text-[#26413C] border border-[#5B7F70]/25">${unlockedCount} / ${defs.length} unlocked</span>
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
          ${defs.map((b) => {
            const done = b.cur >= b.need;
            const shown = Math.min(b.cur, b.need);
            return `
              <div class="p-3 rounded-2xl border text-center space-y-1 ${done ? 'bg-[#EDF3EF] border-[#5B7F70]/45' : 'bg-slate-50/70 border-slate-200 opacity-75'}">
                <div class="text-sm font-extrabold ${done ? 'text-[#26413C]' : 'text-slate-400'}">${done ? '&#10003;' : '&#9675;'}</div>
                <p class="text-xs font-bold text-[#0A1128]">${esc(b.title)}</p>
                <p class="text-[10px] text-[#627282]">${esc(b.desc)}</p>
                <p class="text-[10px] font-bold ${done ? 'text-[#4C6D5F]' : 'text-slate-400'}">${shown} / ${b.need}</p>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  }

  function updateQuickCoverButton() {
    const btn = document.getElementById('quickFiveMinCoverBtn');
    const fw = fwRef();
    const m = fw && fw.getMember();
    if (!btn) return;
    btn.classList.toggle('hidden', !(m && m.room));
  }

  function refreshWellnessUI() {
    hydrateQuietHoursUI();
    renderPermaSnapshot();
    renderWeeklyPulseUI();
    renderMyMilestonesUI();
    renderCampusGoalUI();
    renderAdminPermaSummary();
    renderEapResources();
    renderBellScheduleUI();
    updateQuickCoverButton();
  }

  window.fwRefreshWellnessUI = function () {
    refreshWellnessUI();
    enhanceRenderedRequestCards();
  };

  window.addEventListener('DOMContentLoaded', () => {
    const savedTheme = localStorage.getItem(THEME_KEY) || 'warm';
    applyTheme(savedTheme);
    setTimeout(() => {
      patchAudioForQuietHours();
      patchCoreHooks();
      expireStaleHelpers();
      applyDefaultAvailabilityToSlots();
      refreshWellnessUI();
      enhanceRenderedRequestCards();
      setInterval(checkEscalations, 5000);
    }, 50);

    // Keep wellness UI synced whenever main refresh runs
    if (window.fwRefreshAllUI && !window.fwRefreshAllUI._wHooked) {
      const origRefresh = window.fwRefreshAllUI;
      window.fwRefreshAllUI = function () {
        origRefresh();
        refreshWellnessUI();
      };
      window.fwRefreshAllUI._wHooked = true;
    }
  });
})();
