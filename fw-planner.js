/**
 * FacultyWell — Calm Weekly Lesson Organizer (Option 2)
 * Lightweight Mon–Fri × dynamic Period 1..N organizer built around
 * educator wellbeing, Google Docs/Drive workflows, and emergency sub readiness.
 * Strictly private to the signed-in user's account (localStorage; ready for Firestore sync).
 */
(function () {
  const PLAN_KEY = 'fw_v3_weekly_plans';
  const DAYS = [
    { key: 'Mon', label: 'Monday', short: 'Mon' },
    { key: 'Tue', label: 'Tuesday', short: 'Tue' },
    { key: 'Wed', label: 'Wednesday', short: 'Wed' },
    { key: 'Thu', label: 'Thursday', short: 'Thu' },
    { key: 'Fri', label: 'Friday', short: 'Fri' }
  ];
  const STATUS_META = {
    idea: { label: 'Idea', activeCls: 'bg-[#55868C] text-white border-[#55868C]', badgeCls: 'bg-[#EDF3EF] text-[#26413C] border-[#5B7F70]/30' },
    drafting: { label: 'Drafting', activeCls: 'bg-amber-600 text-white border-amber-600', badgeCls: 'bg-amber-50 text-amber-800 border-amber-200' },
    ready: { label: 'Ready', activeCls: 'bg-[#001F54] text-white border-[#001F54]', badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
  };

  let viewMode = 'day'; // 'day' | 'week'
  let activeDay = getInitialWeekday();
  let weekOffset = 0;

  function fwRef() { return window.fwPlatform; }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function safeUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    return /^https?:\/\//i.test(s) ? s : '';
  }

  function getInitialWeekday() {
    const d = new Date().getDay();
    if (d >= 1 && d <= 5) return DAYS[d - 1].key;
    return 'Mon';
  }

  function getMondayOfOffset(offset) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = d.getDay();
    const diffToMon = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + diffToMon + offset * 7);
    return d;
  }

  function getWeekKey(offset) {
    const mon = getMondayOfOffset(offset);
    const y = mon.getFullYear();
    const m = String(mon.getMonth() + 1).padStart(2, '0');
    const dt = String(mon.getDate()).padStart(2, '0');
    return `${y}-${m}-${dt}`;
  }

  function formatWeekLabel(offset) {
    const mon = getMondayOfOffset(offset);
    const fri = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 4);
    const fmt = (dt) => dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `${fmt(mon)} – ${fmt(fri)}, ${fri.getFullYear()}`;
  }

  function getPeriodLabels() {
    const fw = fwRef();
    const count = fw && fw.getPeriodCount ? fw.getPeriodCount() : 7;
    const arr = [];
    for (let i = 1; i <= count; i++) arr.push(`Period ${i}`);
    return arr;
  }

  function getContext() {
    const fw = fwRef();
    const sid = fw && fw.getSchoolId ? fw.getSchoolId() : 'default';
    const m = fw && fw.getMember ? fw.getMember() : null;
    const email = m && m.email ? m.email.toLowerCase() : '__guest__';
    return { sid, email };
  }

  function loadAll() {
    try {
      const raw = localStorage.getItem(PLAN_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) { return {}; }
  }

  function saveAll(data) {
    try { localStorage.setItem(PLAN_KEY, JSON.stringify(data)); } catch (e) { }
  }

  function getUserBucket() {
    const { sid, email } = getContext();
    const all = loadAll();
    if (!all[sid]) all[sid] = {};
    if (!all[sid][email]) all[sid][email] = { courses: {}, weeks: {} };
    return { all, bucket: all[sid][email], sid, email };
  }

  function getCell(weekKey, dayKey, periodLabel) {
    const { bucket } = getUserBucket();
    const wk = (bucket.weeks && bucket.weeks[weekKey]) || {};
    const dayObj = wk[dayKey] || {};
    return dayObj[periodLabel] || { topic: '', link: '', status: 'idea', tasks: [], coverNote: '' };
  }

  function mutateCell(weekKey, dayKey, periodLabel, updater) {
    const { all, bucket } = getUserBucket();
    if (!bucket.weeks) bucket.weeks = {};
    if (!bucket.weeks[weekKey]) bucket.weeks[weekKey] = {};
    if (!bucket.weeks[weekKey][dayKey]) bucket.weeks[weekKey][dayKey] = {};
    const cur = bucket.weeks[weekKey][dayKey][periodLabel] || { topic: '', link: '', status: 'idea', tasks: [], coverNote: '' };
    bucket.weeks[weekKey][dayKey][periodLabel] = updater({ ...cur, tasks: Array.isArray(cur.tasks) ? cur.tasks.map((t) => ({ ...t })) : [] });
    saveAll(all);
  }

  function renderPeriodCard(weekKey, dayKey, periodLabel, courseName, cell) {
    const safeLink = safeUrl(cell.link);
    const pid = periodLabel.replace(/\s+/g, '_');
    const tasks = Array.isArray(cell.tasks) ? cell.tasks : [];

    return `
      <div class="p-4 sm:p-5 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-1 min-w-[200px]">
            <span class="px-2.5 py-1 rounded-lg bg-[#EFF5F6] text-[#001F54] text-xs font-extrabold whitespace-nowrap border border-[#55868C]/25">${esc(periodLabel)}</span>
            <input type="text" value="${esc(courseName)}" placeholder="Course or block (e.g., Algebra I, Prep)"
              aria-label="${esc(periodLabel)} course name"
              onchange="fwPlanner.setCourse('${esc(periodLabel)}', this.value)"
              class="flex-1 min-w-[140px] px-2.5 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 bg-slate-50/70 focus:outline-none focus:ring-2 focus:ring-[#55868C]">
          </div>
          <div class="flex items-center gap-1" role="group" aria-label="Lesson status">
            ${['idea', 'drafting', 'ready'].map((st) => {
              const meta = STATUS_META[st];
              const active = (cell.status || 'idea') === st;
              return `<button type="button" onclick="fwPlanner.setStatus('${esc(periodLabel)}', '${st}')"
                class="px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ${active ? meta.activeCls : 'bg-white text-slate-600 border-slate-200 hover:bg-[#EFF5F6]'}">${meta.label}</button>`;
            }).join('')}
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1">Topic / Focus</label>
            <input type="text" value="${esc(cell.topic)}" placeholder="Main objective or activity"
              onchange="fwPlanner.setField('${esc(periodLabel)}', 'topic', this.value)"
              class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#55868C]">
          </div>
          <div>
            <label class="block text-[11px] font-bold text-slate-600 mb-1">Google Doc / Slides / Drive Link</label>
            <div class="flex gap-1.5">
              <input type="url" value="${esc(cell.link)}" placeholder="https://docs.google.com/..."
                onchange="fwPlanner.setField('${esc(periodLabel)}', 'link', this.value)"
                class="flex-1 min-w-0 px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#55868C]">
              ${safeLink ? `<a href="${esc(safeLink)}" target="_blank" rel="noopener noreferrer"
                class="px-2.5 py-2 rounded-xl bg-[#001F54] text-white text-[11px] font-bold whitespace-nowrap flex items-center gap-1 hover:bg-[#0A1128]">Open &#8599;</a>` : ''}
            </div>
          </div>
        </div>

        <div>
          <label class="block text-[11px] font-bold text-slate-600 mb-1">Quick-Cover / While I&rsquo;m Out Note <span class="font-normal text-slate-400">(no student names)</span></label>
          <input type="text" value="${esc(cell.coverNote)}" placeholder="e.g., Blue tray on front desk; silent reading + exit ticket"
            onchange="fwPlanner.setField('${esc(periodLabel)}', 'coverNote', this.value)"
            class="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 bg-slate-50/60 focus:outline-none focus:ring-2 focus:ring-[#55868C]">
        </div>

        <div class="pt-2 border-t border-slate-100 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-bold text-slate-500">Prep Checklist (${tasks.filter((t) => t.done).length}/${tasks.length}, max 3)</span>
          </div>
          ${tasks.length ? `<div class="space-y-1.5">${tasks.map((t) => `
            <div class="flex items-center gap-2 text-xs">
              <button type="button" onclick="fwPlanner.toggleTask('${esc(periodLabel)}', '${esc(t.id)}')"
                class="w-4 h-4 rounded border flex items-center justify-center flex-shrink-0 ${t.done ? 'bg-[#55868C] border-[#55868C] text-white' : 'bg-white border-slate-300'}"
                aria-label="Toggle prep item">${t.done ? '&#10003;' : ''}</button>
              <span class="flex-1 ${t.done ? 'line-through text-slate-400' : 'text-slate-700'}">${esc(t.text)}</span>
              <button type="button" onclick="fwPlanner.removeTask('${esc(periodLabel)}', '${esc(t.id)}')"
                class="text-slate-400 hover:text-rose-600 px-1 text-xs font-bold" aria-label="Remove item">&times;</button>
            </div>`).join('')}</div>` : ''}
          ${tasks.length < 3 ? `
            <form class="flex gap-1.5" onsubmit="event.preventDefault(); fwPlanner.addTask('${esc(periodLabel)}', 'task-in-${pid}');">
              <input type="text" id="task-in-${pid}" maxlength="90" placeholder="Add a quick prep step (e.g., print 25 copies)"
                class="flex-1 min-w-0 px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#55868C]">
              <button type="submit" class="px-3 py-1.5 rounded-lg bg-[#EFF5F6] text-[#001F54] border border-[#55868C]/30 text-xs font-bold whitespace-nowrap hover:bg-[#001F54] hover:text-white transition-colors">+ Add</button>
            </form>` : ''}
        </div>
      </div>
    `;
  }

  function renderWeekOverview(weekKey, periods, courses) {
    return `
      <div class="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
        <table class="w-full text-left border-collapse min-w-[680px]">
          <thead>
            <tr class="bg-[#EDF3EF] text-[#26413C] text-xs">
              <th class="p-3 border-b border-slate-200 font-bold w-32">Period</th>
              ${DAYS.map((d) => `<th class="p-3 border-b border-slate-200 font-bold">${d.short}</th>`).join('')}
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 text-xs">
            ${periods.map((p) => `
              <tr>
                <td class="p-3 align-top bg-slate-50/60">
                  <div class="font-extrabold text-[#001F54]">${esc(p)}</div>
                  ${courses[p] ? `<div class="text-[11px] text-slate-500 mt-0.5">${esc(courses[p])}</div>` : ''}
                </td>
                ${DAYS.map((d) => {
                  const c = getCell(weekKey, d.key, p);
                  const meta = STATUS_META[c.status || 'idea'];
                  const hasContent = Boolean(c.topic || c.coverNote || c.link || (c.tasks && c.tasks.length));
                  return `<td class="p-2.5 align-top border-l border-slate-100 cursor-pointer hover:bg-[#EFF5F6]/50 transition-colors"
                    onclick="fwPlanner.jumpToDay('${d.key}')">
                    ${hasContent
                      ? `<span class="inline-block px-1.5 py-0.5 rounded border text-[9px] font-bold mb-1 ${meta.badgeCls}">${meta.label}</span>
                         <p class="font-semibold text-[#0A1128] leading-snug">${esc(c.topic || 'Untitled lesson')}</p>
                         ${c.coverNote ? `<p class="text-[10px] text-slate-500 mt-1 truncate" title="${esc(c.coverNote)}">Sub: ${esc(c.coverNote)}</p>` : ''}`
                      : `<span class="text-[11px] text-slate-300">+ Plan</span>`}
                  </td>`;
                }).join('')}
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function render() {
    const root = document.getElementById('weeklyPlannerContainer');
    if (!root) return;
    const fw = fwRef();
    const school = fw && fw.getSchool ? fw.getSchool() : null;
    const periods = getPeriodLabels();
    const weekKey = getWeekKey(weekOffset);
    const { bucket } = getUserBucket();
    const courses = bucket.courses || {};

    let readyCount = 0;
    const totalSlots = periods.length * DAYS.length;
    periods.forEach((p) => {
      DAYS.forEach((d) => {
        if (getCell(weekKey, d.key, p).status === 'ready') readyCount++;
      });
    });

    root.innerHTML = `
      <div class="glass-card rounded-3xl p-5 sm:p-8 border border-slate-200 shadow-sm space-y-5">
        <div class="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <h3 class="text-xl font-bold text-[#0A1128] flex items-center gap-2">
              <i data-lucide="calendar-days" class="w-5 h-5 text-[#55868C]"></i>
              Calm Weekly Lesson Organizer
            </h3>
            <p class="text-xs text-[#627282] mt-0.5">${esc(school ? school.name : 'Your Campus')} &middot; <strong>${periods.length} Periods</strong> &middot; ${readyCount}/${totalSlots} blocks marked Ready</p>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" onclick="fwPlanner.setViewMode('day')"
              class="px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${viewMode === 'day' ? 'bg-[#001F54] text-white border-[#001F54]' : 'bg-white text-slate-700 border-slate-200 hover:bg-[#EFF5F6]'}">Day View</button>
            <button type="button" onclick="fwPlanner.setViewMode('week')"
              class="px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${viewMode === 'week' ? 'bg-[#001F54] text-white border-[#001F54]' : 'bg-white text-slate-700 border-slate-200 hover:bg-[#EFF5F6]'}">Week Grid</button>
          </div>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] px-3.5 py-2.5 rounded-xl bg-[#EDF3EF] border border-[#5B7F70]/25 text-[#26413C]">
          <span><strong>Private to your account:</strong> Administrators cannot view your lesson plans. Keep entries free of student names, IEPs, or grades.</span>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-1.5">
            <button type="button" onclick="fwPlanner.shiftWeek(-1)" class="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 hover:bg-[#EFF5F6]" aria-label="Previous week">&larr;</button>
            <span class="px-3 py-1.5 rounded-xl bg-[#EFF5F6] border border-[#55868C]/25 text-xs font-extrabold text-[#001F54] whitespace-nowrap">${esc(formatWeekLabel(weekOffset))}</span>
            <button type="button" onclick="fwPlanner.shiftWeek(1)" class="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-bold text-slate-700 hover:bg-[#EFF5F6]" aria-label="Next week">&rarr;</button>
            ${weekOffset !== 0 ? `<button type="button" onclick="fwPlanner.resetWeek()" class="px-2.5 py-1.5 rounded-xl bg-white border border-slate-200 text-[11px] font-bold text-[#55868C] hover:bg-[#EFF5F6]">This Week</button>` : ''}
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <button type="button" onclick="fwPlanner.copyWeekToGoogleDocs()"
              class="px-3 py-1.5 rounded-xl bg-[#001F54] text-white text-xs font-bold hover:bg-[#0A1128] whitespace-nowrap">Copy to Google Docs</button>
            <button type="button" onclick="fwPlanner.printSubSheet()"
              class="px-3 py-1.5 rounded-xl bg-[#55868C] text-white text-xs font-bold hover:opacity-95 whitespace-nowrap">Print Sub Sheet</button>
          </div>
        </div>

        ${viewMode === 'day' ? `
          <div class="grid grid-cols-5 gap-1.5">
            ${DAYS.map((d) => `
              <button type="button" onclick="fwPlanner.setDay('${d.key}')"
                class="py-2 px-1 rounded-xl text-xs font-bold border transition-colors ${activeDay === d.key ? 'bg-[#001F54] text-white border-[#001F54]' : 'bg-white text-slate-700 border-slate-200 hover:bg-[#EFF5F6]'}">${d.short}</button>
            `).join('')}
          </div>
          <div class="space-y-3">
            ${periods.map((p) => renderPeriodCard(weekKey, activeDay, p, courses[p] || '', getCell(weekKey, activeDay, p))).join('')}
          </div>
        ` : renderWeekOverview(weekKey, periods, courses)}

        <div class="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" onclick="fwPlanner.copyPrevWeek()"
              class="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-700 font-bold hover:bg-[#EFF5F6]">Carry Over Last Week</button>
            <button type="button" onclick="fwPlanner.clearWeek()"
              class="px-3 py-1.5 rounded-xl border border-rose-200 bg-white text-rose-700 font-bold hover:bg-rose-50">Clear This Week</button>
          </div>
          <span class="text-[11px] text-slate-400">Saved automatically on this device &middot; Courses persist across weeks</span>
        </div>
      </div>
    `;
    if (window.lucide) lucide.createIcons();
  }

  function buildExportHtml(singleDayOnly) {
    const fw = fwRef();
    const school = fw && fw.getSchool ? fw.getSchool() : null;
    const periods = getPeriodLabels();
    const weekKey = getWeekKey(weekOffset);
    const { bucket } = getUserBucket();
    const courses = bucket.courses || {};
    const targetDays = singleDayOnly ? DAYS.filter((d) => d.key === activeDay) : DAYS;

    const rows = periods.map((p) => {
      const cells = targetDays.map((d) => {
        const c = getCell(weekKey, d.key, p);
        const st = STATUS_META[c.status || 'idea'].label;
        const link = safeUrl(c.link);
        const tasks = (c.tasks || []).map((t) => `${t.done ? '☑' : '☐'} ${esc(t.text)}`).join('<br>');
        return `<td style="padding:6pt 8pt;border:1pt solid #CBD5E1;vertical-align:top;font-size:9.5pt;">
          ${c.topic ? `<strong>${esc(c.topic)}</strong> <span style="color:#5E6B66;">(${st})</span>` : '<span style="color:#94A3B8;">—</span>'}
          ${c.coverNote ? `<br><span style="color:#26413C;"><em>Sub note:</em> ${esc(c.coverNote)}</span>` : ''}
          ${link ? `<br><a href="${esc(link)}" style="color:#26413C;">Lesson Link</a>` : ''}
          ${tasks ? `<br><span style="font-size:8.5pt;color:#475569;">${tasks}</span>` : ''}
        </td>`;
      }).join('');
      return `<tr><td style="padding:6pt 8pt;border:1pt solid #CBD5E1;vertical-align:top;font-size:9.5pt;background:#F8FAFC;"><strong>${esc(p)}</strong>${courses[p] ? `<br><span style="color:#5E6B66;">${esc(courses[p])}</span>` : ''}</td>${cells}</tr>`;
    }).join('');

    return `
      <div style="font-family:Georgia,serif;color:#1F2B28;max-width:960px;">
        <h1 style="color:#26413C;border-bottom:2pt solid #5B7F70;padding-bottom:4pt;margin-bottom:4pt;">
          ${singleDayOnly ? `Emergency Sub Sheet — ${targetDays[0].label}` : 'Weekly Lesson Plan'}
        </h1>
        <p style="font-size:10pt;color:#5E6B66;margin-top:0;"><strong>School:</strong> ${esc(school ? school.name : 'Campus')} &nbsp;|&nbsp; <strong>Week:</strong> ${esc(formatWeekLabel(weekOffset))}</p>
        <table style="width:100%;border-collapse:collapse;margin-top:10pt;">
          <tr style="background:#EDF3EF;color:#26413C;font-weight:bold;">
            <th style="padding:6pt 8pt;border:1pt solid #CBD5E1;text-align:left;width:16%;">Period</th>
            ${targetDays.map((d) => `<th style="padding:6pt 8pt;border:1pt solid #CBD5E1;text-align:left;">${d.label}</th>`).join('')}
          </tr>
          ${rows}
        </table>
        <p style="font-size:8.5pt;color:#64748B;margin-top:12pt;">Prepared in FacultyWell. Reminder: keep plans free of student names, IEPs, or confidential records.</p>
      </div>
    `;
  }

  window.fwPlanner = {
    render,
    setDay(dayKey) { activeDay = dayKey; render(); },
    jumpToDay(dayKey) { activeDay = dayKey; viewMode = 'day'; render(); },
    setViewMode(m) { viewMode = m === 'week' ? 'week' : 'day'; render(); },
    shiftWeek(delta) { weekOffset += delta; render(); },
    resetWeek() { weekOffset = 0; render(); },
    setCourse(periodLabel, val) {
      const { all, bucket } = getUserBucket();
      if (!bucket.courses) bucket.courses = {};
      bucket.courses[periodLabel] = String(val || '').trim().slice(0, 60);
      saveAll(all);
    },
    setStatus(periodLabel, status) {
      if (!STATUS_META[status]) return;
      mutateCell(getWeekKey(weekOffset), activeDay, periodLabel, (c) => ({ ...c, status }));
      render();
    },
    setField(periodLabel, field, val) {
      if (!['topic', 'link', 'coverNote'].includes(field)) return;
      mutateCell(getWeekKey(weekOffset), activeDay, periodLabel, (c) => ({ ...c, [field]: String(val || '').trim().slice(0, 300) }));
      if (field === 'link') render();
    },
    addTask(periodLabel, inputId) {
      const el = document.getElementById(inputId);
      const text = el ? el.value.trim().slice(0, 90) : '';
      if (!text) return;
      mutateCell(getWeekKey(weekOffset), activeDay, periodLabel, (c) => {
        if (c.tasks.length >= 3) return c;
        c.tasks.push({ id: 't-' + Date.now() + '-' + Math.floor(Math.random() * 999), text, done: false });
        return c;
      });
      render();
    },
    toggleTask(periodLabel, taskId) {
      mutateCell(getWeekKey(weekOffset), activeDay, periodLabel, (c) => {
        c.tasks = c.tasks.map((t) => t.id === taskId ? { ...t, done: !t.done } : t);
        return c;
      });
      render();
    },
    removeTask(periodLabel, taskId) {
      mutateCell(getWeekKey(weekOffset), activeDay, periodLabel, (c) => {
        c.tasks = c.tasks.filter((t) => t.id !== taskId);
        return c;
      });
      render();
    },
    copyPrevWeek() {
      const prevKey = getWeekKey(weekOffset - 1);
      const curKey = getWeekKey(weekOffset);
      const { all, bucket } = getUserBucket();
      const prevWk = (bucket.weeks && bucket.weeks[prevKey]) || null;
      if (!prevWk) {
        if (window.showToast) window.showToast('No plans found in the previous week to carry over.', 'info');
        return;
      }
      if (!bucket.weeks[curKey]) bucket.weeks[curKey] = {};
      let copied = 0;
      Object.entries(prevWk).forEach(([dayKey, pMap]) => {
        if (!bucket.weeks[curKey][dayKey]) bucket.weeks[curKey][dayKey] = {};
        Object.entries(pMap).forEach(([pLabel, cell]) => {
          const existing = bucket.weeks[curKey][dayKey][pLabel];
          if (!existing || (!existing.topic && !existing.link && !existing.coverNote)) {
            bucket.weeks[curKey][dayKey][pLabel] = {
              topic: cell.topic || '',
              link: cell.link || '',
              status: 'idea',
              coverNote: cell.coverNote || '',
              tasks: (cell.tasks || []).map((t) => ({ id: 't-' + Date.now() + Math.random(), text: t.text, done: false }))
            };
            copied++;
          }
        });
      });
      saveAll(all);
      render();
      if (window.showToast) window.showToast(copied ? `Carried over ${copied} block(s) from last week as Ideas.` : 'Current week already has plans in every slot.', 'info');
    },
    clearWeek() {
      if (!confirm('Clear all lesson entries for this week? (Your course labels will stay saved.)')) return;
      const curKey = getWeekKey(weekOffset);
      const { all, bucket } = getUserBucket();
      if (bucket.weeks && bucket.weeks[curKey]) delete bucket.weeks[curKey];
      saveAll(all);
      render();
      if (window.showToast) window.showToast('Cleared this week’s lesson entries.', 'info');
    },
    copyWeekToGoogleDocs() {
      const html = buildExportHtml(false);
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
      if (window.showToast) window.showToast('Weekly Lesson Plan copied — paste straight into Google Docs!', 'success');
      const modal = document.getElementById('googleDocsExportModal');
      if (modal) modal.classList.remove('hidden');
    },
    printSubSheet() {
      const win = window.open('', '_blank', 'width=900,height=800');
      if (!win) {
        if (window.showToast) window.showToast('Allow pop-ups to print the emergency sub sheet.', 'error');
        return;
      }
      win.document.write(`<html><head><title>FacultyWell Emergency Sub Sheet</title></head><body style="padding:32px;">${buildExportHtml(viewMode === 'day')}</body></html>`);
      win.document.close();
      win.focus();
      setTimeout(() => win.print(), 250);
    },
    clearUserData(sid, email) {
      const all = loadAll();
      if (all[sid] && all[sid][email]) {
        delete all[sid][email];
        saveAll(all);
      }
      render();
    }
  };

  window.addEventListener('DOMContentLoaded', () => {
    setTimeout(render, 120);
  });
})();
