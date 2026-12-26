/* =========================================================================
 * FacultyWell Platform Engine (fw-platform.js)
 * - Schema v3 migration (purges legacy imaginary people from localStorage)
 * - 3-Tier Audible Alert Engine (Standard chime / Urgent pulse / Lockdown)
 * - Multi-School tenant isolation (Join Code, works across any email domain)
 * - Self-service Staff Profiles (position, editable room, Dept Head request)
 * - Organic crowdsourced Campus Locations / Classroom # list
 * - Nurse & Counselor live On-Campus / Busy / Away status + fallback routing
 * - Admin Panel & server-enforced (Firebase-ready) Lockdown RBAC
 * - Live BroadcastChannel sync in Local Preview Mode; auto-switches to live
 *   Firebase Auth + Firestore + Cloud Functions + FCM when configured.
 * ========================================================================= */
(function () {
  'use strict';

  const FW_SCHEMA_VERSION = 'v3';
  const LEGACY_KEYS = [
    'fw_requests',
    'fw_helpers',
    'fw_kudos',
    'fw_goals',
    'fw_journal',
    'fw_user',
    'fw_notifications'
  ];

  const STORE_KEY = 'fw_v3_store';
  const SESSION_KEY = 'fw_v3_session';
  const SOUND_KEY = 'fw_v3_sound_prefs';
  const SYNC_CHANNEL_NAME = 'facultywell-sync-v3';

  const STAFF_POSITIONS = [
    'Teacher',
    'Administrator',
    'Counselor',
    'School Nurse / Clinic Staff',
    'Secretary / Front Office',
    'Custodian / Facilities',
    'Lunchroom / Nutrition Staff',
    'Bus Driver / Transportation',
    'Paraprofessional / Aide',
    'Media Specialist',
    'Security / SRO',
    'Substitute',
    'Other'
  ];

  // Universal starter campus zones only — ZERO fabricated room numbers
  const STARTER_LOCATIONS = [
    { id: 'loc-front-office', name: 'Front Office', category: 'Office', isStarter: true },
    { id: 'loc-clinic', name: 'Health Clinic', category: 'Office', isStarter: true },
    { id: 'loc-counseling', name: 'Counseling Office', category: 'Office', isStarter: true },
    { id: 'loc-media', name: 'Media Center', category: 'Common Area', isStarter: true },
    { id: 'loc-cafeteria', name: 'Cafeteria', category: 'Common Area', isStarter: true },
    { id: 'loc-gym', name: 'Gymnasium', category: 'Common Area', isStarter: true },
    { id: 'loc-bus-loop', name: 'Bus Loop', category: 'Exterior / Transit', isStarter: true },
    { id: 'loc-workroom', name: 'Faculty Workroom', category: 'Common Area', isStarter: true },
    { id: 'loc-commons', name: 'Main Hallway / Commons', category: 'Common Area', isStarter: true },
    { id: 'loc-roaming', name: 'Roaming / Campus-Wide', category: 'Exterior / Transit', isStarter: true }
  ];

  const DEFAULT_SOUND_PREFS = {
    enabled: true,
    volume: 70,
    standardMode: 'always', // 'available' | 'always' | 'off'
    urgentEnabled: true,
    lockdownEnabled: true,
    notifWhenAvailable: true,
    notifSchoolWide: true
  };

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function normalizeRoomKey(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/^rm\.?\s*/i, 'room ')
      .replace(/\s+/g, ' ');
  }

  function formatRoomLabel(raw) {
    const cleaned = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!cleaned) return '';
    if (/^\d+[a-z]?$/i.test(cleaned)) return 'Room ' + cleaned.toUpperCase();
    if (/^rm\.?\s*(\d+[a-z]?)$/i.test(cleaned)) {
      return 'Room ' + cleaned.replace(/^rm\.?\s*/i, '').toUpperCase();
    }
    return cleaned;
  }

  function generateCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let out = '';
    for (let i = 0; i < 8; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out.slice(0, 4) + '-' + out.slice(4);
  }

  function relativeTime(ts) {
    if (!ts) return 'Just now';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 45) return 'Just now';
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
  }

  function isToday(ts) {
    if (!ts) return false;
    const d = new Date(ts);
    const n = new Date();
    return d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  }

  function makeStarterRooms() {
    return STARTER_LOCATIONS.map((l) => ({
      ...l,
      normalized: normalizeRoomKey(l.name),
      addedByName: 'Campus Default',
      createdAt: Date.now()
    }));
  }

  function defaultLocalStore() {
    return {
      schemaVersion: FW_SCHEMA_VERSION,
      schools: {
        'hillcrest-hs': {
          id: 'hillcrest-hs',
          name: 'Hillcrest High School',
          district: 'Local Pilot',
          joinCode: 'HCHS-2026',
          periodCount: 7,
          allowedDomains: [],
          createdAt: Date.now(),
          activeLockdown: null,
          rooms: makeStarterRooms(),
          members: {},
          requests: [],
          helpers: [],
          kudos: [],
          lockdownAlerts: [],
          auditLogs: []
        }
      },
      privateByEmail: {} // { [email]: { goals: [], journalEntries: [] } }
    };
  }

  // Purge legacy unversioned localStorage keys so returning devices immediately
  // drop original imaginary people and fabricated room data.
  function runSchemaMigration() {
    try {
      const currentVer = localStorage.getItem('fw_schema_version');
      if (currentVer !== FW_SCHEMA_VERSION) {
        LEGACY_KEYS.forEach((k) => localStorage.removeItem(k));
        localStorage.setItem('fw_schema_version', FW_SCHEMA_VERSION);
      }
    } catch (e) { }
  }

  function loadSoundPrefs() {
    try {
      const raw = localStorage.getItem(SOUND_KEY);
      if (raw) return { ...DEFAULT_SOUND_PREFS, ...JSON.parse(raw) };
    } catch (e) { }
    return { ...DEFAULT_SOUND_PREFS };
  }

  function saveSoundPrefs() {
    try {
      localStorage.setItem(SOUND_KEY, JSON.stringify(fw.soundPrefs));
    } catch (e) { }
  }

  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.schemaVersion === FW_SCHEMA_VERSION && parsed.schools) {
          return parsed;
        }
      }
    } catch (e) { }
    const fresh = defaultLocalStore();
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(fresh));
    } catch (e) { }
    return fresh;
  }

  function loadSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { }
    return { uid: null, email: null, schoolId: 'hillcrest-hs' };
  }

  // =========================================================================
  // 3-TIER AUDIBLE ALERT ENGINE (Web Audio API — calm, dignified, iOS-safe)
  // =========================================================================
  const fwAudio = {
    ctx: null,
    unlocked: false,
    lockdownInterval: null,
    mutedLocalLockdownAlertId: null,

    ensureContext() {
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;
      if (!this.ctx) this.ctx = new AudioCtor();
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => { });
      }
      return this.ctx;
    },

    unlock() {
      const ctx = this.ensureContext();
      if (!ctx) return false;
      try {
        // Silent tiny buffer unlocks iOS Safari audio pipeline on user gesture
        const buffer = ctx.createBuffer(1, 1, 22050);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(0);
        this.unlocked = ctx.state === 'running';
      } catch (e) { }
      return true;
    },

    volumeGain(base = 0.25) {
      const v = Math.max(0, Math.min(100, Number(fw.soundPrefs.volume) || 70)) / 100;
      return v * base;
    },

    playTone(freq, startOffset, duration, type = 'sine', peak = 0.2) {
      const ctx = this.ensureContext();
      if (!ctx) return;
      try {
        const now = ctx.currentTime + startOffset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(Math.max(0.001, peak), now + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + duration + 0.03);
      } catch (e) { }
    },

    // Tier 1: Calm, dignified two-note harmonic bell chime for everyday requests
    playStandardChime(force = false) {
      if (!force && (!fw.soundPrefs.enabled || fw.soundPrefs.standardMode === 'off')) return;
      const g = this.volumeGain(0.24);
      if (g <= 0.001) return;
      this.playTone(523.25, 0, 0.55, 'sine', g);        // C5
      this.playTone(1046.5, 0, 0.35, 'triangle', g * 0.2);
      this.playTone(783.99, 0.2, 0.65, 'sine', g * 0.9); // G5
      if (navigator.vibrate) try { navigator.vibrate([120, 60, 120]); } catch (e) { }
    },

    // Soft ascending confirmation when someone claims your request
    playClaimChime() {
      if (!fw.soundPrefs.enabled) return;
      const g = this.volumeGain(0.22);
      this.playTone(659.25, 0, 0.35, 'sine', g);        // E5
      this.playTone(987.77, 0.14, 0.55, 'sine', g);     // B5
      if (navigator.vibrate) try { navigator.vibrate([80, 40, 140]); } catch (e) { }
    },

    // Tier 2: Distinct triple-pulse alert tone for urgent / medical / de-escalation
    playUrgentAlert(force = false) {
      if (!force && (!fw.soundPrefs.enabled || !fw.soundPrefs.urgentEnabled)) return;
      const g = this.volumeGain(0.32);
      if (g <= 0.001) return;
      [0, 0.32, 0.64].forEach((offset) => {
        this.playTone(880, offset, 0.22, 'triangle', g);
        this.playTone(659.25, offset, 0.22, 'sine', g * 0.6);
      });
      if (navigator.vibrate) try { navigator.vibrate([250, 120, 250, 120, 250]); } catch (e) { }
    },

    // Tier 3: Unmistakable repeating lockdown tone
    playLockdownBurst(force = false) {
      if (!force && !fw.soundPrefs.lockdownEnabled) return;
      const g = this.volumeGain(0.4);
      if (g <= 0.001) return;
      this.playTone(932.33, 0, 0.28, 'sawtooth', g * 0.45);
      this.playTone(622.25, 0.3, 0.28, 'sawtooth', g * 0.45);
      this.playTone(932.33, 0.6, 0.28, 'sawtooth', g * 0.45);
      this.playTone(622.25, 0.9, 0.32, 'sawtooth', g * 0.45);
      if (navigator.vibrate) try { navigator.vibrate([450, 150, 450, 150, 600]); } catch (e) { }
    },

    startLockdownAlarm(alertId) {
      if (this.mutedLocalLockdownAlertId === alertId) return;
      if (this.lockdownInterval) return;
      this.playLockdownBurst();
      this.lockdownInterval = setInterval(() => {
        if (this.mutedLocalLockdownAlertId === alertId) {
          this.stopLockdownAlarm();
          return;
        }
        this.playLockdownBurst();
      }, 4500);
    },

    stopLockdownAlarm() {
      if (this.lockdownInterval) {
        clearInterval(this.lockdownInterval);
        this.lockdownInterval = null;
      }
    }
  };

  // =========================================================================
  // CORE PLATFORM STATE
  // =========================================================================
  runSchemaMigration();

  const fw = {
    mode: window.FACULTYWELL_IS_FIREBASE_CONFIGURED && window.FACULTYWELL_IS_FIREBASE_CONFIGURED() ? 'firebase' : 'local',
    store: loadStore(),
    session: loadSession(),
    soundPrefs: loadSoundPrefs(),
    channel: typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(SYNC_CHANNEL_NAME) : null,
    firebase: null,
    unsubs: [],
    swWaiting: null,

    getSchoolId() {
      if (this.session.schoolId && this.store.schools[this.session.schoolId]) {
        return this.session.schoolId;
      }
      const firstId = Object.keys(this.store.schools)[0] || 'hillcrest-hs';
      this.session.schoolId = firstId;
      return firstId;
    },

    getSchool() {
      return this.store.schools[this.getSchoolId()];
    },

    getMember() {
      const school = this.getSchool();
      if (!school || !this.session.uid) return null;
      return (school.members && school.members[this.session.uid]) || null;
    },

    isAdmin() {
      const m = this.getMember();
      return Boolean(m && m.active !== false && m.role === 'admin');
    },

    isLockdownAuthorized() {
      const m = this.getMember();
      return Boolean(m && m.active !== false && (m.role === 'admin' || m.role === 'department_head'));
    },

    isSignedIn() {
      return Boolean(this.getMember());
    },

    isUserMarkedAvailable() {
      const m = this.getMember();
      const s = this.getSchool();
      if (!m || !s) return false;
      return (s.helpers || []).some((h) => h.uid === m.uid && h.active !== false);
    },

    shouldPlayStandardForMe(req) {
      const m = this.getMember();
      if (this.soundPrefs.standardMode === 'off') return false;
      if (req.urgent) return this.soundPrefs.urgentEnabled;
      const opts = (req.options || []).join(' ').toLowerCase();
      if (m && opts.includes('nurse') && m.position === 'School Nurse / Clinic Staff' && m.presenceStatus !== 'away') return true;
      if (m && opts.includes('counselor') && m.position === 'Counselor' && m.presenceStatus !== 'away') return true;
      if (m && req.fallbackRoutedTo && (m.position === 'Secretary / Front Office' || m.role === 'admin')) return true;
      if (this.soundPrefs.standardMode === 'available') {
        return this.isUserMarkedAvailable();
      }
      return true;
    }
  };

  function persistStore(broadcastMsg) {
    if (fw.mode === 'firebase') return;
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(fw.store));
      localStorage.setItem(SESSION_KEY, JSON.stringify(fw.session));
    } catch (e) { }
    if (broadcastMsg && fw.channel) {
      try {
        fw.channel.postMessage({ ...broadcastMsg, schoolId: fw.getSchoolId(), ts: Date.now() });
      } catch (e) { }
    }
  }

  function persistSession() {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(fw.session));
    } catch (e) { }
  }

  function addAuditLog(school, action, detail, actor) {
    if (!school.auditLogs) school.auditLogs = [];
    school.auditLogs.unshift({
      id: 'log-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
      action,
      detail,
      actorName: actor ? actor.name : 'System',
      actorRole: actor ? actor.role : 'system',
      createdAt: Date.now()
    });
    school.auditLogs = school.auditLogs.slice(0, 100);
  }

  // Sync legacy global `state` object used by SMART goals, Brain Dump & views
  function syncLegacyStateFromStore() {
    if (!window.state) window.state = {};
    const school = fw.getSchool();
    const m = fw.getMember();
    window.state.currentSchool = school ? school.name : 'FacultyWell Campus';
    window.state.currentSchoolCode = school ? school.joinCode : '';
    window.state.requests = school ? (school.requests || []) : [];
    window.state.helpers = school ? (school.helpers || []).filter((h) => h.active !== false) : [];
    window.state.kudos = school ? (school.kudos || []) : [];
    window.state.currentUser = m
      ? {
          uid: m.uid,
          email: m.email,
          name: m.name,
          position: m.position,
          positionCustom: m.positionCustom || '',
          department: m.department || '',
          room: m.room || '',
          role: m.role,
          deptHeadStatus: m.deptHeadStatus || 'none',
          presenceStatus: m.presenceStatus || 'available',
          school: school.name
        }
      : null;

    // Load private SMART goals & journal per signed-in user (or guest local slot)
    const privKey = m ? m.email.toLowerCase() : '__guest__';
    if (!fw.store.privateByEmail) fw.store.privateByEmail = {};
    if (!fw.store.privateByEmail[privKey]) {
      fw.store.privateByEmail[privKey] = { goals: [], journalEntries: [] };
    }
    window.state.goals = fw.store.privateByEmail[privKey].goals || [];
    window.state.journalEntries = fw.store.privateByEmail[privKey].journalEntries || [];
  }

  // Override global persistState() so goals/journal/requests save cleanly to v3 store
  window.persistState = function () {
    const school = fw.getSchool();
    const m = fw.getMember();
    const privKey = m ? m.email.toLowerCase() : '__guest__';
    if (!fw.store.privateByEmail) fw.store.privateByEmail = {};
    fw.store.privateByEmail[privKey] = {
      goals: window.state.goals || [],
      journalEntries: window.state.journalEntries || []
    };
    if (school && fw.mode === 'local') {
      school.requests = window.state.requests || [];
      school.helpers = window.state.helpers || [];
      school.kudos = window.state.kudos || [];
    }
    persistStore();
  };

  window.loadSavedState = function () {
    syncLegacyStateFromStore();
  };

  // =========================================================================
  // DYNAMIC CAMPUS LOCATIONS / CLASSROOM # LIST (CROWDSOURCED)
  // =========================================================================
  function getSchoolRooms() {
    const school = fw.getSchool();
    if (!school) return STARTER_LOCATIONS;
    if (!school.rooms || school.rooms.length === 0) {
      school.rooms = makeStarterRooms();
    }
    return school.rooms;
  }

  function addRoomToSchool(rawName, category) {
    const formatted = formatRoomLabel(rawName);
    if (!formatted) return null;
    const norm = normalizeRoomKey(formatted);
    const school = fw.getSchool();
    if (!school) return formatted;
    if (!school.rooms) school.rooms = makeStarterRooms();

    const existing = school.rooms.find((r) => normalizeRoomKey(r.name) === norm);
    if (existing) return existing.name;

    const actor = fw.getMember();
    const isClassroom = /^room\s+\d/i.test(formatted) || /lab|portable/i.test(formatted);
    const newLoc = {
      id: 'loc-' + Date.now() + '-' + Math.floor(Math.random() * 999),
      name: formatted,
      normalized: norm,
      category: category || (isClassroom ? 'Classroom' : 'Common Area'),
      addedByName: actor ? actor.name : 'Staff Member',
      addedByUid: actor ? actor.uid : 'local',
      isStarter: false,
      createdAt: Date.now()
    };

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.addRoom) {
      fw.firebase.addRoom(school.id, newLoc);
    } else {
      school.rooms.push(newLoc);
      school.rooms.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      persistStore({ type: 'rooms_updated' });
    }
    return formatted;
  }

  function attachLocationCombobox(inputId) {
    const input = document.getElementById(inputId);
    if (!input || input.dataset.fwComboBound === '1') return;
    input.dataset.fwComboBound = '1';

    const parent = input.parentElement;
    if (!parent) return;
    parent.classList.add('relative');

    const dropdown = document.createElement('div');
    dropdown.className = 'fw-room-dropdown hidden mt-1.5 bg-white border border-slate-200 rounded-2xl shadow-lg max-h-40 overflow-y-auto py-1';
    parent.appendChild(dropdown);

    function renderList() {
      const q = input.value.trim();
      const qNorm = normalizeRoomKey(q);
      const rooms = getSchoolRooms();
      const matches = rooms.filter((r) => !qNorm || normalizeRoomKey(r.name).includes(qNorm) || r.name.toLowerCase().includes(q.toLowerCase()));
      const exactExists = qNorm && rooms.some((r) => normalizeRoomKey(r.name) === qNorm);

      let html = '';
      if (q && !exactExists) {
        const pretty = formatRoomLabel(q);
        html += `
          <button type="button" data-action="add" data-val="${escapeHtml(pretty)}"
            class="w-full text-left px-3 py-2 text-xs font-bold text-[#001F54] bg-[#EFF5F6] hover:bg-[#DCE7E9] flex items-center gap-2 border-b border-slate-100">
            <span class="text-[#55868C] text-sm">+</span>
            <span>Add &ldquo;${escapeHtml(pretty)}&rdquo; to ${escapeHtml(fw.getSchool().name)} locations</span>
          </button>
        `;
      }

      matches.slice(0, 20).forEach((r) => {
        html += `
          <button type="button" data-action="pick" data-val="${escapeHtml(r.name)}"
            class="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 flex items-center justify-between gap-2 text-slate-800">
            <span class="font-semibold truncate">${escapeHtml(r.name)}</span>
            <span class="text-[10px] text-slate-400 flex-shrink-0">${escapeHtml(r.category || 'Location')}</span>
          </button>
        `;
      });

      if (!html) {
        html = `<p class="px-3 py-2 text-xs text-slate-400">Type any classroom # or campus spot to add it.</p>`;
      }

      dropdown.innerHTML = html;
      dropdown.classList.remove('hidden');

      dropdown.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('mousedown', (ev) => {
          ev.preventDefault();
          const val = btn.getAttribute('data-val');
          if (btn.getAttribute('data-action') === 'add') {
            addRoomToSchool(val);
            if (window.showToast) window.showToast(`Added "${val}" to ${fw.getSchool().name}'s location list!`, 'success');
          }
          input.value = val;
          dropdown.classList.add('hidden');
          input.dispatchEvent(new Event('change'));
        });
      });
    }

    input.addEventListener('focus', renderList);
    input.addEventListener('input', renderList);
    input.addEventListener('blur', () => {
      setTimeout(() => dropdown.classList.add('hidden'), 150);
    });
  }

  function bindAllLocationComboboxes() {
    ['reqRoomNumber', 'helperLocationInput', 'emLocationInput', 'loginRoomInput', 'profileRoomInput'].forEach(attachLocationCombobox);
  }

  // =========================================================================
  // NURSE & COUNSELOR ON-CAMPUS PRESENCE
  // =========================================================================
  function getRolePresenceSummary(positionMatch) {
    const school = fw.getSchool();
    if (!school) return { total: 0, available: 0, busy: 0, away: 0 };
    const members = Object.values(school.members || {}).filter(
      (m) => m.active !== false && m.position === positionMatch
    );
    let available = 0, busy = 0, away = 0;
    members.forEach((m) => {
      const fresh = isToday(m.presenceUpdatedAt);
      const st = fresh ? (m.presenceStatus || 'available') : 'unconfirmed';
      if (st === 'available') available++;
      else if (st === 'busy') busy++;
      else if (st === 'away') away++;
    });
    return { total: members.length, available, busy, away };
  }

  function renderPresenceBadgeHTML(positionMatch, label) {
    const s = getRolePresenceSummary(positionMatch);
    if (s.total === 0) {
      return `<span class="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-500">Status not posted yet</span>`;
    }
    if (s.available > 0) {
      return `<span class="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>${escapeHtml(label)}: On Campus (${s.available})</span>`;
    }
    if (s.busy > 0) {
      return `<span class="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>${escapeHtml(label)}: Busy (Urgent still alerts)</span>`;
    }
    if (s.away === s.total) {
      return `<span class="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>${escapeHtml(label)}: Away — routes to Front Office</span>`;
    }
    return `<span class="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600">${escapeHtml(label)}: Unconfirmed today</span>`;
  }

  function renderPresenceUI() {
    const nurseSlot = document.getElementById('nursePresenceBadge');
    const counselorSlot = document.getElementById('counselorPresenceBadge');
    if (nurseSlot) nurseSlot.innerHTML = renderPresenceBadgeHTML('School Nurse / Clinic Staff', 'Nurse');
    if (counselorSlot) counselorSlot.innerHTML = renderPresenceBadgeHTML('Counselor', 'Counselor');

    const banner = document.getElementById('dutyPresenceBanner');
    if (!banner) return;
    const m = fw.getMember();
    const isDutyRole = m && (m.position === 'School Nurse / Clinic Staff' || m.position === 'Counselor' || m.position === 'Secretary / Front Office' || m.position === 'Security / SRO');
    if (!isDutyRole) {
      banner.classList.add('hidden');
      return;
    }

    banner.classList.remove('hidden');
    const roleLabel = document.getElementById('dutyPresenceRoleLabel');
    const updatedLabel = document.getElementById('dutyPresenceUpdated');
    if (roleLabel) roleLabel.textContent = `${m.position} Status:`;
    const activeStatus = isToday(m.presenceUpdatedAt) ? (m.presenceStatus || 'available') : 'unconfirmed';
    if (updatedLabel) {
      updatedLabel.textContent = m.presenceUpdatedAt
        ? (isToday(m.presenceUpdatedAt) ? `Updated ${relativeTime(m.presenceUpdatedAt)}` : 'Unconfirmed today — please tap')
        : 'Set your status for today';
    }

    ['available', 'busy', 'away'].forEach((st) => {
      const btn = document.getElementById('presence-btn-' + st);
      if (!btn) return;
      btn.classList.remove('bg-emerald-600', 'text-white', 'border-emerald-600', 'bg-amber-500', 'border-amber-500', 'bg-rose-600', 'border-rose-600', 'bg-white', 'text-slate-700', 'border-slate-200');
      if (st === activeStatus) {
        if (st === 'available') btn.classList.add('bg-emerald-600', 'text-white', 'border-emerald-600');
        if (st === 'busy') btn.classList.add('bg-amber-500', 'text-white', 'border-amber-500');
        if (st === 'away') btn.classList.add('bg-rose-600', 'text-white', 'border-rose-600');
      } else {
        btn.classList.add('bg-white', 'text-slate-700', 'border-slate-200');
      }
    });
  }

  window.setMyPresenceStatus = async function (status) {
    const m = fw.getMember();
    if (!m) {
      window.openLoginModal();
      return;
    }
    const ts = Date.now();
    m.presenceStatus = status;
    m.presenceUpdatedAt = ts;
    m.updatedAt = ts;

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.updateMyMember) {
      await fw.firebase.updateMyMember(fw.getSchoolId(), m.uid, { presenceStatus: status });
    } else {
      persistStore({ type: 'presence_updated', name: m.name, position: m.position, status });
    }

    renderPresenceUI();
    renderAdminPanel();
    const labelMap = { available: 'On Campus / Available', busy: 'Busy (urgent alerts still notify)', away: 'Not Here Today / Off Campus' };
    if (window.showToast) window.showToast(`Status updated: ${labelMap[status] || status}`, 'success');
  };

  // =========================================================================
  // AUTH, MULTI-SCHOOL REGISTRATION & PROFILE EDITING
  // =========================================================================
  function populatePositionSelect(selectId, selectedVal) {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    sel.innerHTML = STAFF_POSITIONS.map(
      (p) => `<option value="${escapeHtml(p)}" ${p === selectedVal ? 'selected' : ''}>${escapeHtml(p)}</option>`
    ).join('');
  }

  window.toggleOtherPositionField = function (selectId, wrapperId) {
    const sel = document.getElementById(selectId);
    const wrap = document.getElementById(wrapperId);
    if (!sel || !wrap) return;
    wrap.classList.toggle('hidden', sel.value !== 'Other');
  };

  window.switchLoginTab = function (tab) {
    const joinSec = document.getElementById('loginJoinSection');
    const createSec = document.getElementById('loginCreateSchoolSection');
    const joinBtn = document.getElementById('tabJoinSchoolBtn');
    const createBtn = document.getElementById('tabCreateSchoolBtn');
    const deptWrap = document.getElementById('loginDeptHeadWrap');
    const submitLabel = document.getElementById('loginSubmitLabel');
    if (tab === 'create') {
      if (joinSec) joinSec.classList.add('hidden');
      if (createSec) createSec.classList.remove('hidden');
      if (deptWrap) deptWrap.classList.add('hidden');
      if (createBtn) createBtn.className = 'flex-1 py-2 text-xs font-bold rounded-lg bg-white text-[#001F54] shadow-sm';
      if (joinBtn) joinBtn.className = 'flex-1 py-2 text-xs font-semibold rounded-lg text-slate-500 hover:text-slate-800';
      if (submitLabel) submitLabel.textContent = 'Create School & Sign In as Admin';
      window._fwLoginMode = 'create';
    } else {
      if (joinSec) joinSec.classList.remove('hidden');
      if (createSec) createSec.classList.add('hidden');
      if (deptWrap) deptWrap.classList.remove('hidden');
      if (joinBtn) joinBtn.className = 'flex-1 py-2 text-xs font-bold rounded-lg bg-white text-[#001F54] shadow-sm';
      if (createBtn) createBtn.className = 'flex-1 py-2 text-xs font-semibold rounded-lg text-slate-500 hover:text-slate-800';
      if (submitLabel) submitLabel.textContent = 'Join School & Sign In';
      window._fwLoginMode = 'join';
    }
  };

  window.renderActiveSchoolsDirectory = function () {
    const listEl = document.getElementById('activeSchoolsList');
    if (!listEl) return;
    const q = ((document.getElementById('activeSchoolsSearch') && document.getElementById('activeSchoolsSearch').value) || '').trim().toLowerCase();
    const selectedId = (document.getElementById('loginSelectedSchoolId') && document.getElementById('loginSelectedSchoolId').value) || '';
    const source = fw.mode === 'firebase' && Array.isArray(fw.activeSchoolsDirectory)
      ? fw.activeSchoolsDirectory
      : Object.values(fw.store.schools || {}).map((s) => ({ id: s.id, name: s.name, district: s.district || '' }));
    const filtered = source.filter((s) => !q || (s.name || '').toLowerCase().includes(q) || (s.district || '').toLowerCase().includes(q));
    if (filtered.length === 0) {
      listEl.innerHTML = `<div class="p-2.5 text-[11px] text-slate-500 text-center">No matching active schools. <button type="button" onclick="switchLoginTab('create')" class="text-[#001F54] font-bold underline">Register New School</button></div>`;
      return;
    }
    listEl.innerHTML = filtered
      .map((s) => {
        const active = s.id === selectedId;
        return `<button type="button" onclick="selectActiveSchool('${escapeHtml(s.id)}', '${escapeHtml(s.name)}')" class="w-full text-left px-3 py-2 text-xs flex items-center justify-between gap-2 ${active ? 'bg-[#EFF5F6] text-[#001F54] font-bold' : 'hover:bg-white text-slate-700'}">
          <span class="truncate">${escapeHtml(s.name)}</span>
          <span class="text-[10px] text-slate-400 flex-shrink-0 truncate max-w-[110px]">${escapeHtml(s.district || '')}</span>
        </button>`;
      })
      .join('');
  };

  window.selectActiveSchool = function (schoolId, schoolName) {
    const idEl = document.getElementById('loginSelectedSchoolId');
    const hint = document.getElementById('selectedSchoolHint');
    if (idEl) idEl.value = schoolId;
    if (hint) hint.textContent = `Selected: ${schoolName}. Enter this school's Join Code to continue.`;
    window.renderActiveSchoolsDirectory();
  };

  window.fwGoogleSignIn = async function () {
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.signInWithGoogle) {
      try { await fw.firebase.signInWithGoogle(); } catch (e) { window.showToast(e.message || 'Google sign-in canceled.', 'error'); }
    }
  };

  window.openLoginModal = function (mode) {
    populatePositionSelect('loginPositionSelect', 'Teacher');
    window.toggleOtherPositionField('loginPositionSelect', 'loginPositionOtherWrap');
    ['loginEmail', 'loginName', 'loginPassword', 'loginDepartment', 'loginRoomInput', 'loginPositionOther', 'loginNewSchoolName', 'loginNewSchoolDistrict', 'loginCustomJoinCode', 'loginSelectedSchoolId', 'activeSchoolsSearch'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const dhChk = document.getElementById('loginRequestDeptHead');
    if (dhChk) dhChk.checked = false;
    const codeInput = document.getElementById('loginSchoolCode');
    if (codeInput) {
      const s = fw.getSchool();
      codeInput.value = s && fw.mode === 'local' ? s.joinCode : '';
    }
    const fbSec = document.getElementById('firebaseAuthSection');
    const fbPw = document.getElementById('firebasePasswordWrap');
    if (fbSec) fbSec.classList.toggle('hidden', fw.mode !== 'firebase');
    if (fbPw) fbPw.classList.toggle('hidden', fw.mode !== 'firebase');
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.loadActiveSchoolsDirectory) {
      fw.firebase.loadActiveSchoolsDirectory();
    }
    window.renderActiveSchoolsDirectory();
    window.switchLoginTab(mode === 'create' ? 'create' : 'join');
    document.getElementById('schoolLoginModal').classList.remove('hidden');
    bindAllLocationComboboxes();
    if (window.fwRefreshWellnessUI) window.fwRefreshWellnessUI();
    if (window.lucide) lucide.createIcons();
  };

  window.closeLoginModal = function () {
    document.getElementById('schoolLoginModal').classList.add('hidden');
  };

  window.handleSchoolLogin = async function (e) {
    if (e) e.preventDefault();
    fwAudio.unlock();

    const mode = window._fwLoginMode || 'join';
    const email = (document.getElementById('loginEmail').value || '').trim().toLowerCase();
    const name = (document.getElementById('loginName').value || '').trim();
    const position = (document.getElementById('loginPositionSelect').value || 'Teacher').trim();
    const positionCustom = position === 'Other' ? (document.getElementById('loginPositionOther').value || '').trim() : '';
    const department = (document.getElementById('loginDepartment').value || '').trim();
    const rawRoom = (document.getElementById('loginRoomInput').value || '').trim();
    const requestedDeptHead = Boolean(document.getElementById('loginRequestDeptHead') && document.getElementById('loginRequestDeptHead').checked);

    if (!email || !email.includes('@')) {
      window.showToast('Please enter a valid school or work email address.', 'error');
      return;
    }
    if (!name) {
      window.showToast('Please enter your name so colleagues recognize your requests.', 'error');
      return;
    }

    const room = rawRoom ? (fw.mode === 'firebase' ? formatRoomLabel(rawRoom) : addRoomToSchool(rawRoom)) : '';

    if (mode === 'create') {
      const newSchoolName = (document.getElementById('loginNewSchoolName').value || '').trim();
      const newDistrict = (document.getElementById('loginNewSchoolDistrict').value || '').trim();
      const rawPeriods = Number((document.getElementById('loginNewSchoolPeriods') && document.getElementById('loginNewSchoolPeriods').value) || 7);
      const periodCount = Math.max(4, Math.min(10, Math.round(rawPeriods || 7)));
      if (!newSchoolName) {
        window.showToast('Please enter your school name.', 'error');
        return;
      }

      if (fw.mode === 'firebase' && fw.firebase && fw.firebase.createSchoolFlow) {
        const password = (document.getElementById('loginPassword') && document.getElementById('loginPassword').value) || '';
        const customJoinCode = (document.getElementById('loginCustomJoinCode') && document.getElementById('loginCustomJoinCode').value) || '';
        await fw.firebase.createSchoolFlow({ email, password, schoolName: newSchoolName, district: newDistrict, periodCount, customJoinCode, name, position, positionCustom, department, room });
        window.closeLoginModal();
        return;
      }

      const schoolId = 'sch-' + Date.now();
      const rawCustom = ((document.getElementById('loginCustomJoinCode') && document.getElementById('loginCustomJoinCode').value) || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (rawCustom && (rawCustom.length < 6 || rawCustom.length > 20)) {
        window.showToast('Custom join code must be 6 to 20 letters, numbers, or hyphens.', 'error');
        return;
      }
      if (rawCustom && Object.values(fw.store.schools).some((s) => (s.joinCode || '').toUpperCase() === rawCustom)) {
        window.showToast('That join code is already in use by another school. Choose another or leave blank for random.', 'error');
        return;
      }
      const joinCode = rawCustom || generateCode();
      const uid = 'usr-' + email.replace(/[^a-z0-9]/g, '_');
      const school = {
        id: schoolId,
        name: newSchoolName,
        district: newDistrict || 'Independent',
        joinCode,
        periodCount,
        allowedDomains: [],
        createdAt: Date.now(),
        activeLockdown: null,
        rooms: makeStarterRooms(),
        members: {},
        requests: [],
        helpers: [],
        kudos: [],
        lockdownAlerts: [],
        auditLogs: []
      };
      if (room) {
        school.rooms.push({
          id: 'loc-' + Date.now(),
          name: room,
          normalized: normalizeRoomKey(room),
          category: 'Classroom',
          addedByName: name,
          isStarter: false,
          createdAt: Date.now()
        });
      }
      const member = {
        uid,
        email,
        name,
        position: position === 'Other' && positionCustom ? positionCustom : position,
        positionRaw: position,
        positionCustom,
        department,
        room,
        role: 'admin',
        requestedDeptHead: false,
        deptHeadStatus: 'approved',
        presenceStatus: 'available',
        presenceUpdatedAt: Date.now(),
        active: true,
        joinedAt: Date.now(),
        updatedAt: Date.now()
      };
      school.members[uid] = member;
      addAuditLog(school, 'school_created', `Created ${newSchoolName} (Join Code: ${joinCode})`, member);

      fw.store.schools[schoolId] = school;
      fw.session = { uid, email, schoolId };
      persistStore({ type: 'school_created' });
      window.closeLoginModal();
      refreshAllUI();
      window.showToast(`Created ${newSchoolName}! Share Join Code ${joinCode} with your staff.`, 'success');
      return;
    }

    // JOIN EXISTING SCHOOL BY CODE
    const enteredCode = (document.getElementById('loginSchoolCode').value || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!enteredCode) {
      window.showToast('Please enter your school Join Code (ask your administrator or use the school pilot code).', 'error');
      return;
    }

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.joinSchoolFlow) {
      const password = (document.getElementById('loginPassword') && document.getElementById('loginPassword').value) || '';
      const selectedSchoolId = (document.getElementById('loginSelectedSchoolId') && document.getElementById('loginSelectedSchoolId').value) || '';
      await fw.firebase.joinSchoolFlow({ email, password, schoolId: selectedSchoolId, joinCode: enteredCode, name, position, positionCustom, department, room, requestedDeptHead });
      window.closeLoginModal();
      return;
    }

    const matchedSchool = Object.values(fw.store.schools).find((s) => (s.joinCode || '').toUpperCase() === enteredCode);
    if (!matchedSchool) {
      window.showToast('Invalid school Join Code. Check the code with your administrator or create a new school.', 'error');
      return;
    }

    // Optional domain restriction check
    const allowed = matchedSchool.allowedDomains || [];
    if (allowed.length > 0) {
      const dom = email.split('@')[1] || '';
      if (!allowed.map((d) => d.toLowerCase()).includes(dom)) {
        window.showToast(`This school restricts access to: ${allowed.join(', ')}`, 'error');
        return;
      }
    }

    fw.session.schoolId = matchedSchool.id;
    const uid = 'usr-' + email.replace(/[^a-z0-9]/g, '_');
    const existing = matchedSchool.members[uid];
    const memberCount = Object.keys(matchedSchool.members).length;

    // In Local Preview Mode, only the first registrant who chooses Administrator becomes Admin
    // so testing Teacher / Other / Staff on a fresh browser accurately hides the Admin Panel.
    let role = existing ? existing.role : (memberCount === 0 && position === 'Administrator' ? 'admin' : 'staff');
    let deptHeadStatus = existing
      ? existing.deptHeadStatus
      : role === 'admin'
        ? 'approved'
        : requestedDeptHead
          ? 'pending'
          : 'none';

    if (existing && existing.role === 'staff' && requestedDeptHead) {
      deptHeadStatus = 'pending';
    }

    const displayPosition = position === 'Other' && positionCustom ? positionCustom : position;
    const member = {
      uid,
      email,
      name,
      position: displayPosition,
      positionRaw: position,
      positionCustom,
      department,
      room: room || (existing ? existing.room : ''),
      role,
      requestedDeptHead: requestedDeptHead || Boolean(existing && existing.requestedDeptHead),
      deptHeadStatus,
      presenceStatus: existing ? existing.presenceStatus : 'available',
      presenceUpdatedAt: existing ? existing.presenceUpdatedAt : Date.now(),
      active: true,
      joinedAt: existing ? existing.joinedAt : Date.now(),
      updatedAt: Date.now()
    };

    matchedSchool.members[uid] = member;
    if (requestedDeptHead && role === 'staff') {
      addAuditLog(matchedSchool, 'dept_head_requested', `${name} (${displayPosition}) requested Department Head lockdown access`, member);
    }

    fw.session = { uid, email, schoolId: matchedSchool.id };
    persistStore({ type: 'member_updated', requestedDeptHead });
    window.closeLoginModal();
    refreshAllUI();

    if (role === 'admin') {
      window.showToast(`Signed in as Admin for ${matchedSchool.name}!`, 'success');
    } else if (deptHeadStatus === 'pending') {
      window.showToast(`Signed in! Your Department Head lockdown request is pending Admin approval.`, 'info');
    } else {
      window.showToast(`Welcome, ${name}! Signed in to ${matchedSchool.name}.`, 'success');
    }
    if (!existing && window.openPermaModal) {
      setTimeout(() => window.openPermaModal('pre'), 350);
    }
  };

  window.logoutUser = async function () {
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.signOut) {
      try { await fw.firebase.signOut(); } catch (e) { }
    }
    fw.session.uid = null;
    fw.session.email = null;
    persistSession();
    fwAudio.stopLockdownAlarm();
    refreshAllUI();
    if (window.showToast) window.showToast('Signed out of FacultyWell.', 'info');
  };

  // Profile Edit Modal
  window.openProfileModal = function () {
    const m = fw.getMember();
    if (!m) {
      window.openLoginModal();
      return;
    }
    populatePositionSelect('profilePositionSelect', m.positionRaw || (STAFF_POSITIONS.includes(m.position) ? m.position : 'Other'));
    document.getElementById('profileEmailDisplay').textContent = m.email;
    document.getElementById('profileNameInput').value = m.name || '';
    document.getElementById('profilePositionOther').value = m.positionCustom || (!STAFF_POSITIONS.includes(m.position) ? m.position : '');
    document.getElementById('profileDepartmentInput').value = m.department || '';
    document.getElementById('profileRoomInput').value = m.room || '';
    window.toggleOtherPositionField('profilePositionSelect', 'profilePositionOtherWrap');

    const roleBadge = document.getElementById('profileRoleBadge');
    if (roleBadge) {
      if (m.role === 'admin') roleBadge.textContent = 'School Admin (Lockdown Authorized)';
      else if (m.role === 'department_head') roleBadge.textContent = 'Department Head (Lockdown Authorized)';
      else if (m.deptHeadStatus === 'pending') roleBadge.textContent = 'Staff (Dept Head Request Pending)';
      else roleBadge.textContent = 'Staff Member';
    }

    const reqBox = document.getElementById('profileRequestDeptHeadWrap');
    const reqChk = document.getElementById('profileRequestDeptHead');
    if (reqBox && reqChk) {
      if (m.role === 'staff') {
        reqBox.classList.remove('hidden');
        reqChk.checked = m.deptHeadStatus === 'pending';
      } else {
        reqBox.classList.add('hidden');
      }
    }

    const modal = document.getElementById('profileModal');
    if (modal) modal.classList.remove('hidden');
    bindAllLocationComboboxes();
    if (window.fwRefreshWellnessUI) window.fwRefreshWellnessUI();
    if (window.lucide) lucide.createIcons();
  };

  window.closeProfileModal = function () {
    const modal = document.getElementById('profileModal');
    if (modal) modal.classList.add('hidden');
  };

  window.saveProfileChanges = async function (e) {
    if (e) e.preventDefault();
    const m = fw.getMember();
    if (!m) return;
    const name = (document.getElementById('profileNameInput').value || '').trim();
    const position = (document.getElementById('profilePositionSelect').value || 'Teacher').trim();
    const positionCustom = position === 'Other' ? (document.getElementById('profilePositionOther').value || '').trim() : '';
    const department = (document.getElementById('profileDepartmentInput').value || '').trim();
    const rawRoom = (document.getElementById('profileRoomInput').value || '').trim();
    const reqChk = document.getElementById('profileRequestDeptHead');
    const requestDeptHead = m.role === 'staff' && reqChk && reqChk.checked;

    if (!name) {
      window.showToast('Name cannot be empty.', 'error');
      return;
    }

    const room = rawRoom ? addRoomToSchool(rawRoom) : '';
    const displayPosition = position === 'Other' && positionCustom ? positionCustom : position;

    m.name = name;
    m.position = displayPosition;
    m.positionRaw = position;
    m.positionCustom = positionCustom;
    m.department = department;
    m.room = room;
    m.updatedAt = Date.now();
    if (requestDeptHead && m.role === 'staff') {
      m.requestedDeptHead = true;
      m.deptHeadStatus = 'pending';
      addAuditLog(fw.getSchool(), 'dept_head_requested', `${name} requested Department Head lockdown access`, m);
    }

    // Keep active helper entry in sync
    const school = fw.getSchool();
    if (school && school.helpers) {
      const h = school.helpers.find((x) => x.uid === m.uid);
      if (h) {
        h.name = name;
        h.position = displayPosition;
        if (room) h.room = room;
        h.updatedAt = Date.now();
      }
    }

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.updateMyMember) {
      await fw.firebase.updateMyMember(school.id, m.uid, {
        name,
        position: displayPosition,
        positionCustom,
        department,
        room,
        requestedDeptHead: m.requestedDeptHead,
        deptHeadStatus: m.deptHeadStatus
      });
    } else {
      persistStore({ type: 'member_updated' });
    }

    // Force-sync form fields to updated profile values
    autoFillFormsFromProfile(true);
    window.closeProfileModal();
    refreshAllUI();
    window.showToast('Profile updated!', 'success');
  };

  function autoFillFormsFromProfile(force = false) {
    const m = fw.getMember();
    if (!m) return;
    const reqName = document.getElementById('reqTeacherName');
    const reqRoom = document.getElementById('reqRoomNumber');
    const helperName = document.getElementById('helperNameInput');
    const helperLoc = document.getElementById('helperLocationInput');
    const emLoc = document.getElementById('emLocationInput');

    if (reqName && (force || !reqName.value)) reqName.value = `${m.name}${m.position ? ' (' + m.position + ')' : ''}`;
    if (reqRoom && m.room && (force || !reqRoom.value)) reqRoom.value = m.room;
    if (helperName && (force || !helperName.value)) helperName.value = m.name;
    if (helperLoc && m.room && (force || !helperLoc.value)) helperLoc.value = m.room;
    if (emLoc && m.room && (force || !emLoc.value)) emLoc.value = m.room;
  }

  // =========================================================================
  // MULTI-SCHOOL SWITCHER / CREATE / JOIN
  // =========================================================================
  window.openNewSchoolModal = function () {
    const dd = document.getElementById('schoolDropdownMenu');
    if (dd) dd.classList.add('hidden');
    window.openLoginModal('create');
  };

  window.switchSchoolById = function (schoolId) {
    if (!fw.store.schools[schoolId]) return;
    fw.session.schoolId = schoolId;
    persistSession();
    const dd = document.getElementById('schoolDropdownMenu');
    if (dd) dd.classList.add('hidden');
    refreshAllUI();
    window.showToast(`Switched to ${fw.getSchool().name}`, 'info');
  };

  function renderSchoolDropdown() {
    const container = document.getElementById('schoolDropdownList');
    const nameEl = document.getElementById('currentSchoolName');
    const badgeEl = document.getElementById('boardSchoolBadge');
    const school = fw.getSchool();
    if (nameEl && school) nameEl.textContent = school.name;
    if (badgeEl && school) badgeEl.textContent = school.name;
    if (!container) return;

    const mySchools = Object.values(fw.store.schools).filter((s) => {
      if (!fw.session.uid) return s.id === fw.getSchoolId();
      return s.id === fw.getSchoolId() || Boolean(s.members && s.members[fw.session.uid]);
    });

    container.innerHTML = mySchools
      .map((s) => {
        const active = s.id === fw.getSchoolId();
        return `
          <button type="button" onclick="switchSchoolById('${escapeHtml(s.id)}')"
            class="w-full text-left px-3 py-2 text-xs flex items-center justify-between ${active ? 'bg-[#EFF5F6] font-bold text-[#001F54]' : 'hover:bg-slate-50 text-slate-700'}">
            <span class="flex items-center gap-2 truncate">
              <span class="w-2 h-2 rounded-full ${active ? 'bg-emerald-500' : 'bg-slate-300'} flex-shrink-0"></span>
              <span class="truncate">${escapeHtml(s.name)}</span>
            </span>
            ${active ? '<span class="text-[10px] text-[#55868C] font-bold">Active</span>' : ''}
          </button>
        `;
      })
      .join('');
  }

  // =========================================================================
  // REQUESTS, HELPERS & CLAIMS (with Sound + Nurse/Counselor fallback routing)
  // =========================================================================
  window.submitHelpRequest = async function () {
    fwAudio.unlock();
    const state = window.state;
    if (state.selectedRequestOptions.size === 0) {
      window.showToast('Please select at least one option of what you need.', 'error');
      return;
    }

    const rawRoom = (document.getElementById('reqRoomNumber').value || '').trim();
    if (!rawRoom) {
      window.showToast('Please enter your room number or campus location.', 'error');
      return;
    }
    const room = addRoomToSchool(rawRoom);
    document.getElementById('reqRoomNumber').value = room;

    const m = fw.getMember();
    const teacher = (document.getElementById('reqTeacherName').value || '').trim() || (m ? m.name : 'Staff Member');
    const notes = (document.getElementById('reqNotes').value || '').trim();
    const isUrgent =
      document.getElementById('urgentPriorityToggle').checked ||
      state.selectedRequestOptions.has('urgent-emergency') ||
      state.selectedRequestOptions.has('medical-emergency');

    const optLabels = [];
    let category = 'general';
    state.selectedRequestOptions.forEach((opt) => {
      category = opt;
      const sub = state.selectedSubOptions[opt];
      if (opt === 'watch-class') {
        const durationLabel = state.watchMinutes === 'Full Period' ? 'Full Period (45-60m)' : `${state.watchMinutes} min`;
        optLabels.push(`Classroom Watch (${durationLabel})`);
      } else if (opt === 'urgent-emergency') {
        optLabels.push(sub ? `Urgent: ${sub}` : 'Urgent / De-escalation');
      } else if (opt === 'medical-emergency') {
        optLabels.push(sub ? `Medical: ${sub}` : 'Medical Emergency');
      } else if (opt === 'need-nurse') {
        optLabels.push(sub ? `Nurse: ${sub}` : 'I Need a Nurse');
      } else if (opt === 'need-counselor') {
        optLabels.push(sub ? `Counselor: ${sub}` : 'I Need a Counselor');
      } else if (opt === 'supplies-copies') {
        optLabels.push(sub ? `Supplies: ${sub}` : 'Supplies / Print Job');
      } else if (opt === 'mindful-reset') {
        optLabels.push(sub ? `Mindful Reset: ${sub}` : '3-Min Mindful Reset');
      }
    });

    // Check Nurse / Counselor live presence for smart fallback routing
    let fallbackRoutedTo = null;
    if (category === 'need-nurse') {
      const s = getRolePresenceSummary('School Nurse / Clinic Staff');
      if (s.total > 0 && s.away === s.total) fallbackRoutedTo = 'Front Office / Admin';
    } else if (category === 'need-counselor') {
      const s = getRolePresenceSummary('Counselor');
      if (s.total > 0 && s.away === s.total) fallbackRoutedTo = 'Front Office / Admin';
    }

    const newReq = {
      id: 'req-' + Date.now() + '-' + Math.floor(Math.random() * 999),
      createdByUid: m ? m.uid : 'local-anon',
      teacher,
      requesterPosition: m ? m.position : '',
      room,
      category,
      options: optLabels,
      note: notes || optLabels.join(' • '),
      createdAt: Date.now(),
      timestamp: 'Just now',
      urgent: isUrgent,
      status: 'Open',
      claimedBy: null,
      claimedByUid: null,
      fallbackRoutedTo
    };

    const school = fw.getSchool();
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.createRequest) {
      await fw.firebase.createRequest(school.id, newReq);
    } else {
      school.requests.unshift(newReq);
      persistStore({ type: 'request_created', req: newReq });
    }

    syncLegacyStateFromStore();
    window.renderRequestsFeed();

    // Audible confirmation alert
    if (isUrgent) {
      fwAudio.playUrgentAlert();
      dispatchLocalSystemNotif(`URGENT ALERT: ${room}`, `${optLabels.join(', ')} — ${teacher}`);
    } else {
      fwAudio.playStandardChime();
      dispatchLocalSystemNotif(`Support Request: ${room}`, `${optLabels.join(', ')} — ${teacher}${fallbackRoutedTo ? ` (Routed to ${fallbackRoutedTo})` : ''}`);
    }

    const routeNote = fallbackRoutedTo ? ` (Routed to ${fallbackRoutedTo} because specialist is marked Away.)` : '';
    window.showToast(`Request sent to ${school.name}!${routeNote}`, isUrgent ? 'error' : 'success');
    document.getElementById('reqNotes').value = '';
    document.getElementById('urgentPriorityToggle').checked = false;
  };

  window.renderRequestsFeed = function () {
    const listEl = document.getElementById('requestsFeedList');
    if (!listEl) return;
    listEl.innerHTML = '';

    const school = fw.getSchool();
    const allReqs = window.state.requests || [];
    let filtered = allReqs;
    if (window.state.boardFilter === 'coverage') {
      filtered = allReqs.filter((r) => (r.options || []).some((o) => o.includes('Watch')));
    } else if (window.state.boardFilter === 'urgent') {
      filtered = allReqs.filter((r) => r.urgent || (r.options || []).some((o) => o.includes('Urgent') || o.includes('Nurse') || o.includes('Medical')));
    } else if (window.state.boardFilter === 'resolved') {
      filtered = allReqs.filter((r) => r.status === 'Resolved');
    }

    const activeCount = allReqs.filter((r) => r.status !== 'Resolved').length;
    const countAll = document.getElementById('count-all');
    const statEl = document.getElementById('liveActiveRequestsStat');
    if (countAll) countAll.textContent = activeCount;
    if (statEl) statEl.textContent = `${activeCount} open`;

    if (filtered.length === 0) {
      listEl.innerHTML = `
        <div class="text-center py-10 px-4 bg-white rounded-2xl border border-slate-200">
          <div class="w-10 h-10 rounded-full bg-[#EFF5F6] text-[#55868C] flex items-center justify-center mx-auto mb-2">
            <i data-lucide="check-circle" class="w-5 h-5"></i>
          </div>
          <h4 class="text-sm font-bold text-[#0A1128]">All Clear at ${escapeHtml(school ? school.name : 'Campus')}</h4>
          <p class="text-xs text-slate-500 mt-1">No open requests right now. New requests appear here instantly with an alert chime.</p>
        </div>
      `;
      if (window.lucide) lucide.createIcons();
      return;
    }

    filtered.forEach((req) => {
      const isUrgent = Boolean(req.urgent);
      const cardBorder = isUrgent
        ? 'border-[#7F636E]/50 bg-[#F7F2F4]/40'
        : req.status === 'Resolved'
          ? 'border-slate-200 bg-slate-50/70 opacity-75'
          : 'border-[#55868C]/25 bg-white';

      let statusBadge = '';
      if (req.status === 'Open') {
        statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#EFF5F6] text-[#55868C] border border-[#55868C]/30 whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-[#55868C] animate-ping"></span> Open</span>`;
      } else if (req.status === 'Claimed') {
        statusBadge = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-bold bg-[#EDF2F8] text-[#001F54] border border-[#001F54]/20"><i data-lucide="check" class="w-3 h-3 flex-shrink-0"></i><span>${escapeHtml(req.claimedBy || 'Claimed')}</span></span>`;
      } else {
        statusBadge = `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600">Resolved</span>`;
      }

      const tagsHtml = (req.options || [])
        .map((opt) => {
          const cls = opt.includes('Watch')
            ? 'bg-[#EDF2F8] text-[#001F54]'
            : opt.includes('Urgent') || opt.includes('Medical') || opt.includes('Lockdown')
              ? 'bg-[#F7F2F4] text-[#7F636E]'
              : 'bg-[#EFF5F6] text-[#55868C]';
          return `<span class="inline-block px-2 py-0.5 rounded-md text-[10px] font-bold ${cls}">${escapeHtml(opt)}</span>`;
        })
        .join(' ');

      const fallbackHtml = req.fallbackRoutedTo
        ? `<div class="text-[11px] font-bold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1">Specialist marked Away — Routed to ${escapeHtml(req.fallbackRoutedTo)}</div>`
        : '';

      let countdownHtml = '';
      if (req.status === 'Claimed' && req.deleteAt) {
        const secLeft = Math.max(0, Math.round((req.deleteAt - Date.now()) / 1000));
        const mm = Math.floor(secLeft / 60);
        const ss = secLeft % 60;
        countdownHtml = `
          <span class="auto-delete-countdown px-2 py-1 rounded-xl bg-[#EFF5F6] text-[#001F54] border border-[#55868C]/30 text-[11px] font-bold flex items-center gap-1 whitespace-nowrap" data-delete-at="${req.deleteAt}">
            <i data-lucide="clock" class="w-3 h-3 text-[#55868C]"></i>
            <span class="countdown-timer-text">Clears in ${mm}:${ss < 10 ? '0' : ''}${ss}</span>
          </span>
        `;
      }

      const actionsHtml =
        req.status === 'Open'
          ? `<button onclick="claimHelpRequest('${escapeHtml(req.id)}')" class="px-3 py-1.5 rounded-xl bg-[#001F54] hover:bg-[#0A1128] text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1 whitespace-nowrap">
              <i data-lucide="hand" class="w-3.5 h-3.5"></i>
              <span>I Can Step In!</span>
            </button>`
          : req.status === 'Claimed'
            ? `<div class="flex flex-wrap items-center justify-end gap-2">
                ${countdownHtml}
                <button onclick="resolveHelpRequest('${escapeHtml(req.id)}')" class="px-3 py-1.5 rounded-xl bg-[#55868C] hover:bg-[#477278] text-white text-xs font-bold transition-all shadow-sm flex items-center gap-1 whitespace-nowrap">
                  <i data-lucide="check-circle" class="w-3.5 h-3.5"></i>
                  <span>Resolve Early</span>
                </button>
              </div>`
            : `<span class="text-[11px] font-semibold text-[#55868C] flex items-center gap-1"><i data-lucide="check-circle-2" class="w-3.5 h-3.5"></i> Covered</span>`;

      const timeStr = req.createdAt ? relativeTime(req.createdAt) : (req.timestamp || 'Just now');
      const card = document.createElement('div');
      card.className = `p-4 rounded-2xl border ${cardBorder} shadow-sm space-y-2.5 transition-all`;
      card.innerHTML = `
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <h4 class="text-sm font-extrabold text-[#0A1128]">${escapeHtml(req.teacher)}</h4>
              ${req.requesterPosition ? `<span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">${escapeHtml(req.requesterPosition)}</span>` : ''}
              ${isUrgent ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-black uppercase tracking-wider bg-[#7F636E] text-white animate-pulse">Urgent</span>' : ''}
            </div>
            <div class="flex items-center gap-1.5 text-xs text-[#1E2B37] font-semibold mt-0.5 flex-wrap">
              <i data-lucide="map-pin" class="w-3.5 h-3.5 text-[#55868C] flex-shrink-0"></i>
              <span>${escapeHtml(req.room)}</span>
              <span class="text-slate-300">•</span>
              <span class="text-slate-400 font-normal">${escapeHtml(timeStr)}</span>
            </div>
          </div>
          <div class="flex-shrink-0 max-w-full">${statusBadge}</div>
        </div>
        <div class="flex flex-wrap gap-1.5">${tagsHtml}</div>
        ${fallbackHtml}
        <p class="text-xs text-slate-600 leading-relaxed bg-slate-50 p-2.5 rounded-xl border border-slate-100 break-words">&ldquo;${escapeHtml(req.note)}&rdquo;</p>
        <div class="pt-2 border-t border-slate-100 flex items-center justify-between gap-2 flex-wrap">
          <span class="text-[10px] text-slate-400">${escapeHtml(school ? school.name : '')}</span>
          ${actionsHtml}
        </div>
      `;
      listEl.appendChild(card);
    });
    if (window.lucide) lucide.createIcons();
  };

  window.claimHelpRequest = async function (reqId) {
    fwAudio.unlock();
    const school = fw.getSchool();
    const target = (school.requests || []).find((r) => r.id === reqId);
    if (!target || target.status !== 'Open') return;

    const m = fw.getMember();
    const claimerName = m ? `${m.name}${m.position ? ' (' + m.position + ')' : ''}` : 'Faculty Colleague';
    const now = Date.now();
    target.status = 'Claimed';
    target.claimedBy = `${claimerName} (On the way)`;
    target.claimedByUid = m ? m.uid : 'local-claimer';
    target.claimedAt = now;
    target.deleteAt = now + 10 * 60 * 1000;

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.claimRequest) {
      await fw.firebase.claimRequest(school.id, reqId, target);
    } else {
      persistStore({ type: 'request_claimed', reqId, room: target.room, claimerName });
    }

    syncLegacyStateFromStore();
    window.renderRequestsFeed();
    fwAudio.playClaimChime();
    window.showToast(`Confirmed! ${target.room} notified. Request clears automatically in 10 minutes.`, 'success');
    dispatchLocalSystemNotif('Colleague Stepping In!', `${claimerName} is heading to ${target.room}. Clears in 10 min.`);
  };

  window.resolveHelpRequest = async function (reqId) {
    const school = fw.getSchool();
    const target = (school.requests || []).find((r) => r.id === reqId);
    if (!target) return;
    target.status = 'Resolved';
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.resolveRequest) {
      await fw.firebase.resolveRequest(school.id, reqId);
    } else {
      persistStore({ type: 'request_resolved', reqId });
    }
    syncLegacyStateFromStore();
    window.renderRequestsFeed();
    window.showToast('Request marked resolved.', 'info');
  };

  window.checkAutoDeleteRequests = function () {
    const school = fw.getSchool();
    if (!school || !school.requests || !school.requests.length) return;
    const now = Date.now();
    let changed = false;
    school.requests = school.requests.filter((r) => {
      if (r.status === 'Claimed' && r.deleteAt && now >= r.deleteAt) {
        changed = true;
        return false;
      }
      return true;
    });
    if (changed) {
      persistStore({ type: 'requests_cleaned' });
      syncLegacyStateFromStore();
      window.renderRequestsFeed();
    } else {
      document.querySelectorAll('.auto-delete-countdown').forEach((el) => {
        const deleteAt = parseInt(el.getAttribute('data-delete-at'), 10);
        if (deleteAt) {
          const secLeft = Math.max(0, Math.round((deleteAt - now) / 1000));
          const mm = Math.floor(secLeft / 60);
          const ss = secLeft % 60;
          const span = el.querySelector('.countdown-timer-text') || el;
          span.textContent = `Clears in ${mm}:${ss < 10 ? '0' : ''}${ss}`;
        }
      });
    }
  };

  // Right Now auto-expiry state (default 30 min; optional custom end time e.g. before 1st period)
  let rightNowPresetMins = 30;
  let rightNowCustomHHMM = '';

  function computeRightNowExpiry() {
    const now = new Date();
    if (rightNowCustomHHMM) {
      const [hh, mm] = rightNowCustomHHMM.split(':').map(Number);
      if (Number.isFinite(hh) && Number.isFinite(mm)) {
        const dt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
        if (dt.getTime() > now.getTime()) return dt.getTime();
        return null; // already passed today
      }
    }
    return now.getTime() + (rightNowPresetMins || 30) * 60000;
  }

  function formatTimeShort(ts) {
    return new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function isRightNowSelected() {
    let found = false;
    document.querySelectorAll('#availTimeSlots .active-slot span').forEach((el) => {
      if (el.textContent.trim() === 'Right Now') found = true;
    });
    return found;
  }

  window.updateRightNowDurationUI = function () {
    const wrap = document.getElementById('rightNowDurationWrap');
    if (!wrap) return;
    const show = isRightNowSelected();
    wrap.classList.toggle('hidden', !show);
    if (!show) return;

    document.querySelectorAll('.rn-preset-btn').forEach((b) => {
      const mins = Number(b.getAttribute('data-mins'));
      const active = !rightNowCustomHHMM && mins === rightNowPresetMins;
      b.className = active
        ? 'rn-preset-btn px-2.5 py-1 rounded-lg text-xs font-bold border border-[#001F54] bg-[#001F54] text-white'
        : 'rn-preset-btn px-2.5 py-1 rounded-lg text-xs font-bold border border-slate-200 bg-white text-slate-700 hover:bg-[#EFF5F6]';
    });

    const preview = document.getElementById('rightNowExpiryPreview');
    if (preview) {
      const exp = computeRightNowExpiry();
      preview.textContent = exp ? `Clears at ${formatTimeShort(exp)}` : 'Pick a future time today';
    }
  };

  window.setRightNowPreset = function (mins) {
    rightNowPresetMins = Number(mins) || 30;
    rightNowCustomHHMM = '';
    const timeEl = document.getElementById('rightNowCustomTime');
    if (timeEl) timeEl.value = '';
    window.updateRightNowDurationUI();
  };

  window.setRightNowCustomTime = function (hhmm) {
    rightNowCustomHHMM = String(hhmm || '').trim();
    window.updateRightNowDurationUI();
  };

  function pruneExpiredRightNowHelpers() {
    const school = fw.getSchool();
    if (!school || !Array.isArray(school.helpers) || !school.helpers.length) return false;
    const now = Date.now();
    let changed = false;
    const nextHelpers = [];
    school.helpers.forEach((h) => {
      const slots = Array.isArray(h.slots) ? [...h.slots] : [];
      const hasRN = slots.includes('Right Now');
      // Default legacy entries without expiry to 30m after updatedAt
      const exp = hasRN ? (h.rightNowExpiresAt || ((h.updatedAt || now) + 30 * 60000)) : null;
      if (hasRN && now >= exp) {
        changed = true;
        const filtered = slots.filter((s) => s !== 'Right Now');
        if (filtered.length > 0) {
          nextHelpers.push({ ...h, slots: filtered, rightNowExpiresAt: null });
        }
      } else {
        nextHelpers.push(h);
      }
    });
    if (changed) {
      school.helpers = nextHelpers;
      if (fw.mode === 'local') persistStore({ type: 'helpers_updated' });
      syncLegacyStateFromStore();
    }
    return changed;
  }

  window.saveHelperAvailability = async function () {
    fwAudio.unlock();
    const m = fw.getMember();
    const name = (document.getElementById('helperNameInput').value || '').trim();
    const rawRoom = (document.getElementById('helperLocationInput').value || '').trim();
    if (!name || !rawRoom) {
      window.showToast('Please enter your name and base room or location.', 'error');
      return;
    }
    const room = addRoomToSchool(rawRoom);
    document.getElementById('helperLocationInput').value = room;

    const activeSlots = [];
    document.querySelectorAll('#availTimeSlots .active-slot span').forEach((el) => activeSlots.push(el.textContent.trim()));
    const checkedCaps = [];
    document.querySelectorAll('.avail-cap-check:checked').forEach((cb) => checkedCaps.push(cb.value));

    if (activeSlots.length === 0) {
      window.showToast('Please select at least one time slot.', 'error');
      return;
    }

    let rightNowExpiresAt = null;
    if (activeSlots.includes('Right Now')) {
      rightNowExpiresAt = computeRightNowExpiry();
      if (!rightNowExpiresAt) {
        window.showToast('That "Right Now" end time has already passed today. Choose a future time or preset.', 'error');
        return;
      }
    }

    const school = fw.getSchool();
    const uid = m ? m.uid : 'local-' + name.toLowerCase().replace(/[^a-z0-9]/g, '_');
    const entry = {
      id: 'h-' + uid,
      uid,
      name,
      position: m ? m.position : 'Staff',
      room,
      slots: activeSlots,
      rightNowExpiresAt,
      capabilities: checkedCaps,
      active: true,
      updatedAt: Date.now()
    };

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.saveHelper) {
      await fw.firebase.saveHelper(school.id, entry);
    } else {
      const idx = (school.helpers || []).findIndex((h) => h.uid === uid);
      if (idx >= 0) school.helpers[idx] = entry;
      else school.helpers.unshift(entry);
      persistStore({ type: 'helpers_updated' });
    }

    syncLegacyStateFromStore();
    window.renderStandbyHelpers();
    const rnNote = rightNowExpiresAt ? ` ("Right Now" clears at ${formatTimeShort(rightNowExpiresAt)})` : '';
    window.showToast(`Your availability is now live${rnNote}!`, 'success');
  };

  window.renderStandbyHelpers = function () {
    pruneExpiredRightNowHelpers();
    const listEl = document.getElementById('standbyHelpersList');
    if (!listEl) return;
    listEl.innerHTML = '';

    const helpers = window.state.helpers || [];
    const badge = document.getElementById('standbyCountBadge');
    const navBadge = document.getElementById('helperBadgeCount');
    const liveStat = document.getElementById('liveHelpersStat');
    if (badge) badge.textContent = `${helpers.length} Available`;
    if (navBadge) navBadge.textContent = helpers.length;
    if (liveStat) liveStat.innerHTML = helpers.length ? `<strong>${helpers.length}</strong> on standby` : '<strong>0</strong> on standby';

    if (helpers.length === 0) {
      listEl.innerHTML = `
        <div class="p-6 rounded-2xl bg-white border border-slate-200 text-center space-y-1.5">
          <p class="text-sm font-bold text-[#0A1128]">No staff posted availability yet</p>
          <p class="text-xs text-slate-500">Use the form on the left to let colleagues know when you can step in today.</p>
        </div>
      `;
      return;
    }

    helpers.forEach((h) => {
      const slotsBadges = (h.slots || []).map((s) => {
        if (s === 'Right Now' && h.rightNowExpiresAt) {
          const minsLeft = Math.max(1, Math.ceil((h.rightNowExpiresAt - Date.now()) / 60000));
          return `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#001F54] text-white">Right Now &middot; until ${escapeHtml(formatTimeShort(h.rightNowExpiresAt))} (${minsLeft}m)</span>`;
        }
        return `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800">${escapeHtml(s)}</span>`;
      }).join(' ');
      const capsList = (h.capabilities || []).slice(0, 3).map((c) => `• ${escapeHtml(c)}`).join(' ');
      const card = document.createElement('div');
      card.className = 'p-4 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-2.5';
      card.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <div>
            <h4 class="text-sm font-bold text-[#0A1128]">${escapeHtml(h.name)}</h4>
            <p class="text-xs text-[#627282] flex items-center gap-1 mt-0.5 flex-wrap">
              ${h.position ? `<span class="font-semibold text-[#55868C]">${escapeHtml(h.position)}</span><span>•</span>` : ''}
              <i data-lucide="map-pin" class="w-3 h-3 text-emerald-600"></i>
              <span>${escapeHtml(h.room)}</span>
            </p>
          </div>
          <span class="w-2.5 h-2.5 rounded-full bg-emerald-500 flex-shrink-0 mt-1" title="Ready to help"></span>
        </div>
        <div class="flex flex-wrap gap-1">${slotsBadges}</div>
        <p class="text-[11px] text-slate-500 leading-snug">${capsList}</p>
        <div class="pt-2 border-t border-slate-100 flex items-center justify-between">
          <span class="text-[10px] text-slate-400">Campus Standby</span>
          <button onclick="pingHelperDirectly('${escapeHtml(h.name)}', '${escapeHtml(h.room)}')" class="px-2.5 py-1 text-xs font-bold text-emerald-700 hover:bg-emerald-50 rounded-lg transition-colors flex items-center gap-1">
            <i data-lucide="bell" class="w-3 h-3"></i>
            <span>Quick Ping</span>
          </button>
        </div>
      `;
      listEl.appendChild(card);
    });
    if (window.lucide) lucide.createIcons();
  };

  window.pingHelperDirectly = function (name, room) {
    fwAudio.playStandardChime();
    window.showToast(`Pinged ${name} (${room}) for quick classroom support.`, 'info');
  };

  window.renderGratitudeNotes = function () {
    const container = document.getElementById('gratitudeNotesList');
    if (!container) return;
    container.innerHTML = '';
    const kudos = window.state.kudos || [];
    if (kudos.length === 0) {
      container.innerHTML = `
        <div class="col-span-full p-6 rounded-2xl bg-white border border-slate-200 text-center text-xs text-slate-500">
          No shout-outs posted yet. Be the first to celebrate a colleague today!
        </div>
      `;
      return;
    }
    kudos.forEach((k) => {
      const card = document.createElement('div');
      card.className = 'p-4 rounded-2xl bg-amber-50/40 border border-amber-200/80 shadow-sm space-y-2';
      card.innerHTML = `
        <div class="flex items-center justify-between text-xs">
          <span class="font-bold text-amber-900">To: ${escapeHtml(k.to)}</span>
          <span class="text-[10px] text-amber-700/70">${escapeHtml(k.time || 'Today')}</span>
        </div>
        <p class="text-xs text-slate-700 leading-relaxed italic">&ldquo;${escapeHtml(k.message)}&rdquo;</p>
        <p class="text-[10px] font-semibold text-amber-800/80">— ${escapeHtml(k.from)}</p>
      `;
      container.appendChild(card);
    });
  };

  // =========================================================================
  // EMERGENCY & LOCKDOWN RBAC (Admin & Approved Department Heads ONLY)
  // =========================================================================
  window.triggerQuickEmergencyModal = function () {
    fwAudio.unlock();
    const emLoc = document.getElementById('emLocationInput');
    const m = fw.getMember();
    if (emLoc && m && m.room && !emLoc.value) emLoc.value = m.room;

    const lockSection = document.getElementById('lockdownAuthorizedSection');
    const lockDenied = document.getElementById('lockdownRestrictedNotice');
    if (fw.isLockdownAuthorized()) {
      if (lockSection) lockSection.classList.remove('hidden');
      if (lockDenied) lockDenied.classList.add('hidden');
    } else {
      if (lockSection) lockSection.classList.add('hidden');
      if (lockDenied) lockDenied.classList.remove('hidden');
    }

    const confirmInput = document.getElementById('lockdownConfirmInput');
    if (confirmInput) confirmInput.value = '';

    document.getElementById('quickEmergencyModal').classList.remove('hidden');
    bindAllLocationComboboxes();
    if (window.fwRefreshWellnessUI) window.fwRefreshWellnessUI();
    if (window.lucide) lucide.createIcons();
  };

  window.sendImmediateEmergency = async function () {
    fwAudio.unlock();
    const emType = document.getElementById('emTypeSelect').value;
    const rawLoc = (document.getElementById('emLocationInput').value || '').trim();
    const emDetail = (document.getElementById('emDetailInput').value || '').trim() || 'Immediate assistance requested';

    if (!rawLoc) {
      window.showToast('Please enter your room number or campus location.', 'error');
      return;
    }
    const emLoc = addRoomToSchool(rawLoc);
    const m = fw.getMember();
    const school = fw.getSchool();

    const emReq = {
      id: 'em-' + Date.now(),
      createdByUid: m ? m.uid : 'local-anon',
      teacher: m ? `${m.name} (URGENT ALERT)` : 'URGENT ALERT (Immediate Staff Backup)',
      requesterPosition: m ? m.position : '',
      room: emLoc,
      category: 'urgent-emergency',
      options: [emType],
      note: emDetail,
      createdAt: Date.now(),
      timestamp: 'Just now',
      urgent: true,
      status: 'Open',
      claimedBy: null,
      claimedByUid: null
    };

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.createRequest) {
      await fw.firebase.createRequest(school.id, emReq);
    } else {
      school.requests.unshift(emReq);
      addAuditLog(school, 'urgent_alert', `${emType} at ${emLoc}`, m);
      persistStore({ type: 'request_created', req: emReq });
    }

    syncLegacyStateFromStore();
    window.renderRequestsFeed();
    window.closeQuickEmergencyModal();
    fwAudio.playUrgentAlert(true);
    dispatchLocalSystemNotif(`URGENT ALERT: ${emType}`, `${emLoc} — ${emDetail}`);
    window.showToast(`URGENT ALERT SENT: Staff alerted to ${emLoc}!`, 'error');
    window.navigateTo('request-help');
  };

  window.triggerLockdownBroadcast = async function () {
    if (!fw.isLockdownAuthorized()) {
      window.showToast('Only Administrators and approved Department Heads can initiate a Lockdown alert.', 'error');
      return;
    }
    const type = (document.getElementById('lockdownTypeSelect').value || 'Active');
    const requiredWord = type === 'Drill' ? 'DRILL' : 'LOCKDOWN';
    const typed = (document.getElementById('lockdownConfirmInput').value || '').trim().toUpperCase();
    if (typed !== requiredWord) {
      window.showToast(`Type ${requiredWord} in the confirmation box to send this campus-wide alert.`, 'error');
      return;
    }
    const rawLoc = (document.getElementById('emLocationInput').value || '').trim() || 'Campus-Wide';
    const detail = (document.getElementById('emDetailInput').value || '').trim() || 'Follow official school lockdown procedures immediately.';
    const m = fw.getMember();
    const school = fw.getSchool();

    const alertObj = {
      alertId: 'ld-' + Date.now(),
      type,
      location: rawLoc,
      detail,
      triggeredByUid: m.uid,
      triggeredByName: m.name,
      triggeredByRole: m.role,
      triggeredAt: Date.now(),
      active: true
    };

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.sendLockdown) {
      await fw.firebase.sendLockdown(school.id, alertObj);
    } else {
      school.activeLockdown = alertObj;
      if (!school.lockdownAlerts) school.lockdownAlerts = [];
      school.lockdownAlerts.unshift(alertObj);
      addAuditLog(school, type === 'Drill' ? 'lockdown_drill_started' : 'lockdown_started', `${rawLoc} — ${detail}`, m);
      persistStore({ type: 'lockdown_started', lockdown: alertObj });
    }

    window.closeQuickEmergencyModal();
    renderLockdownBanner();
    fwAudio.mutedLocalLockdownAlertId = null;
    fwAudio.startLockdownAlarm(alertObj.alertId);
    dispatchLocalSystemNotif(type === 'Drill' ? 'LOCKDOWN DRILL' : 'LOCKDOWN ALERT', `${rawLoc} — ${detail}`);
    renderAdminPanel();
  };

  window.liftActiveLockdown = async function () {
    if (!fw.isLockdownAuthorized()) {
      window.showToast('Only Administrators and approved Department Heads can lift a lockdown.', 'error');
      return;
    }
    const school = fw.getSchool();
    const active = school && school.activeLockdown;
    if (!active) return;
    const m = fw.getMember();

    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.liftLockdown) {
      await fw.firebase.liftLockdown(school.id, active.alertId);
    } else {
      const rec = (school.lockdownAlerts || []).find((a) => a.alertId === active.alertId);
      if (rec) {
        rec.active = false;
        rec.clearedByName = m.name;
        rec.clearedAt = Date.now();
      }
      school.activeLockdown = null;
      addAuditLog(school, 'lockdown_cleared', `All Clear issued by ${m.name}`, m);
      persistStore({ type: 'lockdown_cleared' });
    }

    fwAudio.stopLockdownAlarm();
    renderLockdownBanner();
    renderAdminPanel();
    fwAudio.playClaimChime();
    window.showToast('All Clear issued. Lockdown banner cleared.', 'success');
  };

  window.silenceLockdownLocally = function () {
    const active = fw.getSchool() && fw.getSchool().activeLockdown;
    if (active) fwAudio.mutedLocalLockdownAlertId = active.alertId;
    fwAudio.stopLockdownAlarm();
    window.showToast('Alarm silenced on this device only. Banner remains visible.', 'info');
  };

  function renderLockdownBanner() {
    const banner = document.getElementById('lockdownBanner');
    if (!banner) return;
    const active = fw.getSchool() && fw.getSchool().activeLockdown;
    if (!active) {
      banner.classList.add('hidden');
      fwAudio.stopLockdownAlarm();
      return;
    }
    banner.classList.remove('hidden');
    document.getElementById('lockdownBannerTitle').textContent = active.type === 'Drill' ? 'LOCKDOWN DRILL IN PROGRESS' : 'ACTIVE LOCKDOWN ALERT';
    document.getElementById('lockdownBannerMeta').textContent = `${active.location} • Initiated by ${active.triggeredByName} (${relativeTime(active.triggeredAt)})`;
    document.getElementById('lockdownBannerDetail').textContent = active.detail || 'Follow official school lockdown procedures immediately. Call 911 in an emergency.';
    const liftBtn = document.getElementById('lockdownLiftBtn');
    if (liftBtn) liftBtn.classList.toggle('hidden', !fw.isLockdownAuthorized());
  }

  // =========================================================================
  // ADMIN PANEL (Join Code, Dept Head Approvals, Rooms Manager, Audit Log)
  // =========================================================================
  window.copySchoolJoinCode = function () {
    const school = fw.getSchool();
    if (!school) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(school.joinCode).then(() => {
        window.showToast(`Copied Join Code: ${school.joinCode}`, 'success');
      });
    } else {
      window.showToast(`Join Code: ${school.joinCode}`, 'info');
    }
  };

  window.regenerateSchoolJoinCode = async function (useCustom) {
    if (!fw.isAdmin()) return;
    const school = fw.getSchool();
    const customInput = document.getElementById('adminCustomJoinCodeInput');
    const rawCustom = useCustom && customInput ? customInput.value.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') : '';
    if (useCustom && (!rawCustom || rawCustom.length < 6 || rawCustom.length > 20)) {
      window.showToast('Custom join code must be 6 to 20 letters, numbers, or hyphens.', 'error');
      return;
    }
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.regenerateJoinCode) {
      try {
        await fw.firebase.regenerateJoinCode(school.id, rawCustom);
        if (customInput) customInput.value = '';
      } catch (e) {
        window.showToast(e.message || 'Could not update join code.', 'error');
      }
      return;
    }
    if (rawCustom && Object.values(fw.store.schools).some((s) => s.id !== school.id && (s.joinCode || '').toUpperCase() === rawCustom)) {
      window.showToast('That join code is already used by another school.', 'error');
      return;
    }
    const newCode = rawCustom || generateCode();
    school.joinCode = newCode;
    if (customInput) customInput.value = '';
    addAuditLog(school, 'join_code_rotated', rawCustom ? 'Set custom join code' : 'Generated new random join code', fw.getMember());
    persistStore({ type: 'school_updated' });
    renderAdminPanel();
    window.showToast(`New Join Code active: ${newCode}`, 'success');
  };

  window.setMemberRoleLocal = async function (uid, role, deptHeadStatus) {
    if (!fw.isAdmin()) return;
    const school = fw.getSchool();
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.setMemberRole) {
      try {
        await fw.firebase.setMemberRole(school.id, uid, role, deptHeadStatus);
        window.showToast(`Role updated to ${role.replace('_', ' ')}.`, 'success');
      } catch (e) {
        window.showToast(e.message || 'Could not update role.', 'error');
      }
      return;
    }
    const target = school.members[uid];
    if (!target) return;

    if (target.role === 'admin' && role !== 'admin') {
      const adminCount = Object.values(school.members).filter((m) => m.active !== false && m.role === 'admin').length;
      if (adminCount <= 1) {
        window.showToast('Cannot remove the last active administrator.', 'error');
        return;
      }
    }

    target.role = role;
    target.deptHeadStatus = deptHeadStatus || (role === 'department_head' || role === 'admin' ? 'approved' : 'none');
    target.updatedAt = Date.now();
    addAuditLog(school, 'role_changed', `${target.name} → ${role}`, fw.getMember());
    persistStore({ type: 'member_updated' });
    refreshAllUI();
    window.showToast(`Updated ${target.name} to ${role.replace('_', ' ')}.`, 'success');
  };

  window.deleteSchoolRoom = async function (roomId) {
    if (!fw.isAdmin()) return;
    const school = fw.getSchool();
    if (fw.mode === 'firebase' && fw.firebase && fw.firebase.deleteRoom) {
      await fw.firebase.deleteRoom(school.id, roomId);
      window.showToast('Location removed.', 'info');
      return;
    }
    school.rooms = (school.rooms || []).filter((r) => r.id !== roomId);
    persistStore({ type: 'rooms_updated' });
    renderAdminPanel();
    window.showToast('Location removed.', 'info');
  };

  window.adminAddLocation = function () {
    if (!fw.isAdmin()) return;
    const inp = document.getElementById('adminNewRoomInput');
    const cat = document.getElementById('adminNewRoomCategory').value;
    if (!inp || !inp.value.trim()) return;
    const added = addRoomToSchool(inp.value.trim(), cat);
    inp.value = '';
    renderAdminPanel();
    window.showToast(`Added "${added}" to campus locations.`, 'success');
  };

  const PERIODS_CACHE_KEY = 'fw_v3_school_periods';

  fw.getPeriodCount = function () {
    const s = fw.getSchool();
    const sid = s ? s.id : 'default';
    if (s && Number.isFinite(Number(s.periodCount)) && Number(s.periodCount) >= 4 && Number(s.periodCount) <= 10) {
      return Math.round(Number(s.periodCount));
    }
    try {
      const map = JSON.parse(localStorage.getItem(PERIODS_CACHE_KEY) || '{}');
      if (map[sid] >= 4 && map[sid] <= 10) return Math.round(map[sid]);
    } catch (e) { }
    return 7;
  };

  window.setSchoolPeriodCount = function (rawCount) {
    if (!fw.isAdmin()) {
      window.showToast('Only school admins can change the number of periods.', 'error');
      return;
    }
    const count = Math.max(4, Math.min(10, Math.round(Number(rawCount) || 7)));
    const s = fw.getSchool();
    if (!s) return;
    s.periodCount = count;
    try {
      const map = JSON.parse(localStorage.getItem(PERIODS_CACHE_KEY) || '{}');
      map[s.id] = count;
      localStorage.setItem(PERIODS_CACHE_KEY, JSON.stringify(map));
    } catch (e) { }
    addAuditLog(s, 'periods_updated', `Set school schedule to ${count} periods per day`, fw.getMember());
    persistStore({ type: 'school_updated' });
    renderAvailTimeSlots();
    if (window.fwRefreshWellnessUI) window.fwRefreshWellnessUI();
    if (window.fwPlanner) window.fwPlanner.render();
    window.showToast(`Schedule updated to ${count} periods per day.`, 'success');
  };

  function renderAvailTimeSlots() {
    const wrap = document.getElementById('availTimeSlots');
    if (!wrap) return;
    const sid = fw.getSchoolId();
    const count = fw.getPeriodCount();
    const countLbl = document.getElementById('availPeriodCountLabel');
    if (countLbl) countLbl.textContent = `${count} period${count === 1 ? '' : 's'} configured`;

    const existingActive = new Set();
    if (wrap.dataset.schoolId === sid) {
      wrap.querySelectorAll('.active-slot span').forEach((el) => existingActive.add(el.textContent.trim()));
    } else {
      wrap.dataset.schoolId = sid;
    }
    if (!existingActive.size) {
      try {
        const saved = JSON.parse(localStorage.getItem('fw_v3_default_avail_slots') || '[]');
        if (Array.isArray(saved)) saved.forEach((lbl) => existingActive.add(lbl));
      } catch (e) { }
    }

    const slots = ['Right Now'];
    for (let i = 1; i <= count; i++) slots.push(`Period ${i}`);
    slots.push('Lunch Block', 'After School');

    wrap.innerHTML = slots.map((label) => {
      const active = existingActive.has(label);
      return `<button type="button" onclick="toggleAvailSlot(this, '${escapeHtml(label)}')"
        class="avail-slot-btn ${active ? 'active-slot border-[#001F54] bg-[#001F54] text-white font-bold' : 'border-slate-200 bg-white text-slate-700 font-medium hover:bg-[#F3F7F8]'} px-3 py-2 text-xs rounded-xl border flex items-center justify-between transition-colors">
        <span>${escapeHtml(label)}</span>
        <i data-lucide="${active ? 'check' : 'plus'}" class="w-3.5 h-3.5 ${active ? '' : 'text-slate-400'}"></i>
      </button>`;
    }).join('');
  }

  function renderAdminPanel() {
    const isAdmin = fw.isAdmin();
    ['nav-admin', 'mobile-nav-admin', 'bottom-nav-admin'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('hidden', !isAdmin);
    });

    const panel = document.getElementById('adminPanelContent');
    if (!panel || !isAdmin) return;
    const school = fw.getSchool();
    if (!school) return;

    const joinCodeEl = document.getElementById('adminJoinCodeDisplay');
    const schoolNameEl = document.getElementById('adminSchoolNameDisplay');
    const periodSel = document.getElementById('adminPeriodCountSelect');
    if (joinCodeEl) joinCodeEl.textContent = school.joinCode;
    if (schoolNameEl) schoolNameEl.textContent = school.name;
    if (periodSel) periodSel.value = String(fw.getPeriodCount());

    const members = Object.values(school.members || {}).filter((m) => m.active !== false);
    const pending = members.filter((m) => m.deptHeadStatus === 'pending' && m.role === 'staff');

    const pendingBadge = document.getElementById('adminPendingBadge');
    if (pendingBadge) {
      pendingBadge.textContent = pending.length;
      pendingBadge.classList.toggle('hidden', pending.length === 0);
    }

    const pendingList = document.getElementById('adminPendingList');
    if (pendingList) {
      if (pending.length === 0) {
        pendingList.innerHTML = `<p class="text-xs text-slate-500">No pending Department Head requests right now.</p>`;
      } else {
        pendingList.innerHTML = pending
          .map(
            (m) => `
          <div class="p-3 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-3 flex-wrap">
            <div>
              <p class="text-xs font-bold text-[#0A1128]">${escapeHtml(m.name)} <span class="font-normal text-slate-600">(${escapeHtml(m.position)})</span></p>
              <p class="text-[11px] text-slate-500">${escapeHtml(m.email)}${m.room ? ' • ' + escapeHtml(m.room) : ''}</p>
            </div>
            <div class="flex items-center gap-2">
              <button onclick="setMemberRoleLocal('${escapeHtml(m.uid)}', 'department_head', 'approved')" class="px-3 py-1 rounded-lg bg-[#001F54] text-white text-xs font-bold">Approve</button>
              <button onclick="setMemberRoleLocal('${escapeHtml(m.uid)}', 'staff', 'declined')" class="px-3 py-1 rounded-lg bg-white border border-slate-300 text-slate-700 text-xs font-bold">Decline</button>
            </div>
          </div>`
          )
          .join('');
      }
    }

    const rosterList = document.getElementById('adminMembersList');
    if (rosterList) {
      rosterList.innerHTML = members
        .map((m) => {
          const roleChip =
            m.role === 'admin'
              ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#001F54] text-white">Admin</span>'
              : m.role === 'department_head'
                ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#7F636E] text-white">Dept Head</span>'
                : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">Staff</span>';
          const presChip =
            m.position === 'School Nurse / Clinic Staff' || m.position === 'Counselor'
              ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded ${m.presenceStatus === 'away' ? 'bg-rose-100 text-rose-700' : m.presenceStatus === 'busy' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700'}">${escapeHtml(m.presenceStatus || 'available')}</span>`
              : '';
          return `
            <div class="p-3 rounded-xl bg-white border border-slate-200 flex items-center justify-between gap-3 flex-wrap">
              <div class="min-w-0">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="text-xs font-bold text-[#0A1128]">${escapeHtml(m.name)}</span>
                  ${roleChip}
                  ${presChip}
                </div>
                <p class="text-[11px] text-slate-500 break-all">${escapeHtml(m.position)}${m.room ? ' • ' + escapeHtml(m.room) : ''} • ${escapeHtml(m.email)}</p>
              </div>
              <div class="flex items-center gap-1.5 flex-wrap">
                ${m.role !== 'department_head' && m.role !== 'admin' ? `<button onclick="setMemberRoleLocal('${escapeHtml(m.uid)}', 'department_head', 'approved')" class="px-2.5 py-1 rounded-lg bg-[#EFF5F6] text-[#001F54] text-[11px] font-bold border border-[#55868C]/30">Make Dept Head</button>` : ''}
                ${m.role === 'department_head' ? `<button onclick="setMemberRoleLocal('${escapeHtml(m.uid)}', 'staff', 'none')" class="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-bold">Revoke Dept Head</button>` : ''}
                ${m.role !== 'admin' ? `<button onclick="setMemberRoleLocal('${escapeHtml(m.uid)}', 'admin', 'approved')" class="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-slate-600 text-[11px] font-semibold">Make Admin</button>` : ''}
              </div>
            </div>
          `;
        })
        .join('');
    }

    const roomsList = document.getElementById('adminRoomsList');
    if (roomsList) {
      roomsList.innerHTML = getSchoolRooms()
        .map(
          (r) => `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-800">
          <span class="font-semibold">${escapeHtml(r.name)}</span>
          <button type="button" onclick="deleteSchoolRoom('${escapeHtml(r.id)}')" class="text-slate-400 hover:text-rose-600 font-bold" title="Remove">×</button>
        </span>`
        )
        .join('');
    }

    const auditList = document.getElementById('adminAuditList');
    if (auditList) {
      const logs = school.auditLogs || [];
      auditList.innerHTML = logs.length
        ? logs.slice(0, 25).map((l) => `<div class="text-[11px] text-slate-600 py-1.5 border-b border-slate-100 flex justify-between gap-2"><span><strong>${escapeHtml(l.actorName)}:</strong> ${escapeHtml(l.detail)}</span><span class="text-slate-400 whitespace-nowrap">${relativeTime(l.createdAt)}</span></div>`).join('')
        : `<p class="text-xs text-slate-500">No events logged yet.</p>`;
    }
  }

  // =========================================================================
  // SOUND PREFERENCES & NOTIFICATIONS UI
  // =========================================================================
  function updateSoundToggleUI() {
    const icon = document.getElementById('headerSoundIcon');
    const btn = document.getElementById('headerSoundBtn');
    const enabled = Boolean(fw.soundPrefs.enabled);
    if (btn) {
      btn.title = enabled ? 'Alert sounds ON (tap to mute)' : 'Alert sounds muted (tap to enable)';
      btn.classList.toggle('bg-[#EFF5F6]', enabled);
      btn.classList.toggle('border-[#55868C]/40', enabled);
      btn.classList.toggle('bg-slate-100', !enabled);
    }
    if (icon) {
      const targetIcon = enabled ? 'volume-2' : 'volume-x';
      if (icon.getAttribute('data-lucide') !== targetIcon) {
        icon.setAttribute('data-lucide', targetIcon);
        if (window.lucide) lucide.createIcons({ icons: window.lucide.icons, nameAttr: 'data-lucide' });
      }
    }

    const chkStd = document.getElementById('soundStandardMode');
    const chkUrg = document.getElementById('soundUrgentToggle');
    const chkLock = document.getElementById('soundLockdownToggle');
    const vol = document.getElementById('alertVolumeSlider');
    const volLbl = document.getElementById('alertVolumeValue');
    if (chkStd) chkStd.value = fw.soundPrefs.standardMode;
    if (chkUrg) chkUrg.checked = Boolean(fw.soundPrefs.urgentEnabled);
    if (chkLock) chkLock.checked = Boolean(fw.soundPrefs.lockdownEnabled);
    if (vol) vol.value = fw.soundPrefs.volume;
    if (volLbl) volLbl.textContent = `${fw.soundPrefs.volume}%`;
  }

  window.toggleHeaderAlertSound = function () {
    fwAudio.unlock();
    fw.soundPrefs.enabled = !fw.soundPrefs.enabled;
    saveSoundPrefs();
    updateSoundToggleUI();
    if (fw.soundPrefs.enabled) {
      fwAudio.playStandardChime(true);
      window.showToast('Alert sounds enabled on this device.', 'success');
    } else {
      window.showToast('Alert sounds muted on this device.', 'info');
    }
  };

  window.saveSoundPreferences = function () {
    fwAudio.unlock();
    const std = document.getElementById('soundStandardMode');
    const urg = document.getElementById('soundUrgentToggle');
    const lock = document.getElementById('soundLockdownToggle');
    const vol = document.getElementById('alertVolumeSlider');
    if (std) fw.soundPrefs.standardMode = std.value;
    if (urg) fw.soundPrefs.urgentEnabled = urg.checked;
    if (lock) fw.soundPrefs.lockdownEnabled = lock.checked;
    if (vol) fw.soundPrefs.volume = Number(vol.value);
    fw.soundPrefs.enabled = true;
    saveSoundPrefs();
    updateSoundToggleUI();
  };

  window.testSoundTier = function (tier) {
    fwAudio.unlock();
    if (tier === 'standard') fwAudio.playStandardChime(true);
    else if (tier === 'urgent') fwAudio.playUrgentAlert(true);
    else if (tier === 'lockdown') fwAudio.playLockdownBurst(true);
  };

  function dispatchLocalSystemNotif(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, { body, icon: 'icon-192.png' });
      } catch (e) { }
    }
  }

  // =========================================================================
  // AUTH UI & GLOBAL REFRESH
  // =========================================================================
  window.updateAuthUI = function () {
    const m = fw.getMember();
    const signInBtn = document.getElementById('navSignInBtn');
    const userPill = document.getElementById('navUserPill');
    const userDisplay = document.getElementById('navUserEmailDisplay');
    const mobileDisplay = document.getElementById('mobileUserDisplay');
    const mobileMeta = document.getElementById('mobileUserMeta');
    const mobileSignIn = document.getElementById('mobileSignInBtn');
    const mobileProfile = document.getElementById('mobileProfileBtn');
    const mobileSignOut = document.getElementById('mobileSignOutBtn');
    const syncBadge = document.getElementById('syncModeBadge');

    if (syncBadge) {
      if (fw.mode === 'firebase') {
        syncBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-400 mr-1.5 animate-pulse"></span>Live Cloud Sync`;
      } else {
        syncBadge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-amber-400 mr-1.5"></span>Preview Mode`;
      }
    }

    if (m) {
      if (signInBtn) signInBtn.classList.add('hidden');
      if (userPill) userPill.classList.remove('hidden');
      if (userDisplay) userDisplay.textContent = m.name;
      if (mobileDisplay) mobileDisplay.textContent = m.name;
      if (mobileMeta) mobileMeta.textContent = `${m.position}${m.room ? ' • ' + m.room : ''}`;
      if (mobileSignIn) mobileSignIn.classList.add('hidden');
      if (mobileProfile) mobileProfile.classList.remove('hidden');
      if (mobileSignOut) mobileSignOut.classList.remove('hidden');
      autoFillFormsFromProfile(false);
    } else {
      if (signInBtn) signInBtn.classList.remove('hidden');
      if (userPill) userPill.classList.add('hidden');
      if (mobileDisplay) mobileDisplay.textContent = 'Not Signed In';
      if (mobileMeta) mobileMeta.textContent = 'Sign in to sync profile & alerts';
      if (mobileSignIn) mobileSignIn.classList.remove('hidden');
      if (mobileProfile) mobileProfile.classList.add('hidden');
      if (mobileSignOut) mobileSignOut.classList.add('hidden');
    }
  };

  function refreshAllUI() {
    syncLegacyStateFromStore();
    renderSchoolDropdown();
    window.updateAuthUI();
    renderPresenceUI();
    renderLockdownBanner();
    window.renderRequestsFeed();
    renderAvailTimeSlots();
    if (window.updateRightNowDurationUI) window.updateRightNowDurationUI();
    window.renderStandbyHelpers();
    window.renderGratitudeNotes();
    if (window.renderSavedGoals) window.renderSavedGoals();
    renderAdminPanel();
    updateSoundToggleUI();
    bindAllLocationComboboxes();
    if (window.fwRefreshWellnessUI) window.fwRefreshWellnessUI();
    if (window.fwPlanner) window.fwPlanner.render();
    if (window.lucide) lucide.createIcons();
  }

  // Real-time cross-tab sync in Local Preview Mode
  function handleIncomingSync(msg) {
    if (!msg) return;
    fw.store = loadStore();
    syncLegacyStateFromStore();
    if (msg.schoolId && msg.schoolId !== fw.getSchoolId()) return;

    if (msg.type === 'request_created' && msg.req) {
      if (msg.req.urgent) fwAudio.playUrgentAlert();
      else if (fw.shouldPlayStandardForMe(msg.req)) fwAudio.playStandardChime();
    } else if (msg.type === 'request_claimed') {
      fwAudio.playClaimChime();
    } else if (msg.type === 'lockdown_started' && msg.lockdown) {
      fwAudio.mutedLocalLockdownAlertId = null;
      fwAudio.startLockdownAlarm(msg.lockdown.alertId);
    } else if (msg.type === 'lockdown_cleared') {
      fwAudio.stopLockdownAlarm();
    }
    refreshAllUI();
  }

  if (fw.channel) {
    fw.channel.addEventListener('message', (ev) => handleIncomingSync(ev.data));
  }
  window.addEventListener('storage', (ev) => {
    if (ev.key === STORE_KEY) {
      fw.store = loadStore();
      refreshAllUI();
    }
  });

  // Unlock Web Audio on first user interaction (required on iPhone & Android)
  ['pointerdown', 'keydown'].forEach((evt) => {
    document.addEventListener(
      evt,
      () => {
        if (!fwAudio.unlocked) fwAudio.unlock();
      },
      { once: true, passive: true }
    );
  });

  // Service Worker update notification
  window.applySwUpdate = function () {
    if (fw.swWaiting) {
      fw.swWaiting.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  };

  function setupSwUpdateListener() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('sw.js').then((reg) => {
      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            fw.swWaiting = newWorker;
            const b = document.getElementById('swUpdateBanner');
            if (b) b.classList.remove('hidden');
          }
        });
      });
    }).catch(() => { });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      window.location.reload();
    });
  }

  window.fwPlatform = fw;
  window.fwAudio = fwAudio;
  window.fwRefreshAllUI = refreshAllUI;

  window.addEventListener('DOMContentLoaded', () => {
    setupSwUpdateListener();
    // Clean initial render after index.html's DOMContentLoaded finishes
    setTimeout(refreshAllUI, 0);
    // Prune expired "Right Now" availability windows every 30s
    setInterval(() => {
      if (pruneExpiredRightNowHelpers()) window.renderStandbyHelpers();
    }, 30000);
  });
})();
