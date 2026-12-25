/* =========================================================================
 * FacultyWell Live Firebase Web Adapter (fw-firebase.js)
 * Automatically activates when window.FACULTYWELL_IS_FIREBASE_CONFIGURED()
 * is true (i.e. once firebase-config.js has your Firebase project keys).
 *
 * Uses Firebase v11 Modular Web SDK via CDN:
 * - Auth (Google Sign-In + Email/Password)
 * - Firestore real-time onSnapshot listeners (per-school tenant isolation)
 * - Cloud Functions v2 (createSchool, joinSchoolByCode, regenerateJoinCode,
 *   setMemberRole, sendLockdownAlert, liftLockdownAlert)
 * - FCM Web Push token registration (uses sw.js push handler)
 * ========================================================================= */
(async function () {
  'use strict';

  if (!window.FACULTYWELL_IS_FIREBASE_CONFIGURED || !window.FACULTYWELL_IS_FIREBASE_CONFIGURED()) {
    return; // Stay cleanly in Preview Mode until firebase-config.js is populated
  }

  const fw = window.fwPlatform;
  if (!fw) return;

  const CDN = 'https://www.gstatic.com/firebasejs/11.0.2';
  const [
    { initializeApp },
    authMod,
    fsMod,
    fnMod,
    msgMod
  ] = await Promise.all([
    import(`${CDN}/firebase-app.js`),
    import(`${CDN}/firebase-auth.js`),
    import(`${CDN}/firebase-firestore.js`),
    import(`${CDN}/firebase-functions.js`),
    import(`${CDN}/firebase-messaging.js`).catch(() => null)
  ]);

  const app = initializeApp(window.FACULTYWELL_FIREBASE_CONFIG);
  const auth = authMod.getAuth(app);
  const db = fsMod.getFirestore(app);
  const functions = fnMod.getFunctions(app, 'us-east1');
  let messaging = null;
  if (msgMod && 'Notification' in window && 'serviceWorker' in navigator) {
    try {
      const supported = await msgMod.isSupported();
      if (supported) messaging = msgMod.getMessaging(app);
    } catch (e) { }
  }

  const fns = {
    createSchool: fnMod.httpsCallable(functions, 'createSchool'),
    joinSchoolByCode: fnMod.httpsCallable(functions, 'joinSchoolByCode'),
    regenerateJoinCode: fnMod.httpsCallable(functions, 'regenerateJoinCode'),
    setMemberRole: fnMod.httpsCallable(functions, 'setMemberRole'),
    sendLockdownAlert: fnMod.httpsCallable(functions, 'sendLockdownAlert'),
    liftLockdownAlert: fnMod.httpsCallable(functions, 'liftLockdownAlert')
  };

  let activeUnsubs = [];
  let knownRequestIds = new Set();
  let initialRequestsLoaded = false;

  function clearListeners() {
    activeUnsubs.forEach((u) => {
      try { u(); } catch (e) { }
    });
    activeUnsubs = [];
    initialRequestsLoaded = false;
    knownRequestIds.clear();
  }

  async function ensureSignedInAuth(email, password) {
    if (auth.currentUser) return auth.currentUser;
    if (!email) throw new Error('Please sign in with Google or enter your email and password.');
    if (!password || password.length < 6) {
      throw new Error('Password must be at least 6 characters (or click Sign in with Google).');
    }
    try {
      const res = await authMod.signInWithEmailAndPassword(auth, email, password);
      return res.user;
    } catch (err) {
      if (err.code === 'auth/user-not-found' || err.code === 'auth/invalid-credential') {
        try {
          const res = await authMod.createUserWithEmailAndPassword(auth, email, password);
          return res.user;
        } catch (createErr) {
          throw err;
        }
      }
      throw err;
    }
  }

  async function signInWithGoogle() {
    const provider = new authMod.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const res = await authMod.signInWithPopup(auth, provider);
    if (window.showToast) window.showToast(`Signed in with Google as ${res.user.email}`, 'success');
    const emailEl = document.getElementById('loginEmail');
    const nameEl = document.getElementById('loginName');
    if (emailEl && !emailEl.value) emailEl.value = res.user.email || '';
    if (nameEl && !nameEl.value) nameEl.value = res.user.displayName || '';
    loadActiveSchoolsDirectory();
    return res.user;
  }

  async function loadActiveSchoolsDirectory() {
    if (!auth.currentUser) return;
    try {
      const snap = await fsMod.getDocs(fsMod.collection(db, 'schoolDirectory'));
      const schools = [];
      snap.forEach((docSnap) => {
        const d = docSnap.data();
        schools.push({ id: docSnap.id, name: d.name, district: d.district || '' });
      });
      schools.sort((a, b) => a.name.localeCompare(b.name));
      fw.activeSchoolsDirectory = schools;
      if (window.renderActiveSchoolsDirectory) window.renderActiveSchoolsDirectory();
    } catch (e) { }
  }

  function ensureLocalSchoolShell(schoolId, name) {
    if (!fw.store.schools[schoolId]) {
      fw.store.schools[schoolId] = {
        id: schoolId,
        name: name || 'School',
        district: '',
        joinCode: '',
        allowedDomains: [],
        activeLockdown: null,
        rooms: [],
        members: {},
        requests: [],
        helpers: [],
        kudos: [],
        lockdownAlerts: [],
        auditLogs: []
      };
    }
    return fw.store.schools[schoolId];
  }

  function subscribeToSchool(schoolId) {
    clearListeners();
    if (!schoolId || !auth.currentUser) return;
    const uid = auth.currentUser.uid;
    fw.session.schoolId = schoolId;
    fw.session.uid = uid;
    fw.session.email = auth.currentUser.email || '';
    ensureLocalSchoolShell(schoolId, 'Loading...');

    const schoolRef = fsMod.doc(db, 'schools', schoolId);
    activeUnsubs.push(
      fsMod.onSnapshot(schoolRef, (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        const s = ensureLocalSchoolShell(schoolId, d.name);
        s.name = d.name;
        s.district = d.district || '';
        const prevLockId = s.activeLockdown && s.activeLockdown.alertId;
        s.activeLockdown = d.activeLockdown
          ? {
              ...d.activeLockdown,
              triggeredAt: d.activeLockdown.triggeredAt?.toMillis?.() || Date.now()
            }
          : null;
        if (s.activeLockdown && s.activeLockdown.alertId !== prevLockId) {
          window.fwAudio.mutedLocalLockdownAlertId = null;
          window.fwAudio.startLockdownAlarm(s.activeLockdown.alertId);
        } else if (!s.activeLockdown && prevLockId) {
          window.fwAudio.stopLockdownAlarm();
        }
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );

    activeUnsubs.push(
      fsMod.onSnapshot(fsMod.collection(db, 'schools', schoolId, 'members'), (snap) => {
        const s = ensureLocalSchoolShell(schoolId);
        const members = {};
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          members[docSnap.id] = {
            ...d,
            uid: docSnap.id,
            presenceUpdatedAt: d.presenceUpdatedAt?.toMillis?.() || null,
            joinedAt: d.joinedAt?.toMillis?.() || null,
            updatedAt: d.updatedAt?.toMillis?.() || null
          };
        });
        s.members = members;
        const me = members[uid];
        if (me && me.role === 'admin') {
          subscribeAdminExtras(schoolId);
        }
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );

    activeUnsubs.push(
      fsMod.onSnapshot(fsMod.collection(db, 'schools', schoolId, 'rooms'), (snap) => {
        const s = ensureLocalSchoolShell(schoolId);
        const rooms = [];
        snap.forEach((docSnap) => {
          rooms.push({ id: docSnap.id, ...docSnap.data() });
        });
        rooms.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        s.rooms = rooms;
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );

    const reqQuery = fsMod.query(
      fsMod.collection(db, 'schools', schoolId, 'requests'),
      fsMod.orderBy('createdAt', 'desc'),
      fsMod.limit(50)
    );
    activeUnsubs.push(
      fsMod.onSnapshot(reqQuery, (snap) => {
        const s = ensureLocalSchoolShell(schoolId);
        const list = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          list.push({
            id: docSnap.id,
            createdByUid: d.createdByUid,
            teacher: d.requesterName || 'Staff Member',
            requesterPosition: d.requesterPosition || '',
            room: d.room || '',
            category: d.category || 'general',
            options: d.options || [],
            note: d.note || '',
            urgent: Boolean(d.urgent),
            status: d.status || 'Open',
            claimedBy: d.claimedByName || null,
            claimedByUid: d.claimedByUid || null,
            claimedAt: d.claimedAt?.toMillis?.() || null,
            deleteAt: d.expiresAt?.toMillis?.() || null,
            fallbackRoutedTo: d.fallbackRoutedTo || null,
            createdAt: d.createdAt?.toMillis?.() || Date.now()
          });
        });

        // Play alert sounds ONLY for newly arriving requests after initial load
        if (initialRequestsLoaded) {
          list.forEach((req) => {
            if (!knownRequestIds.has(req.id) && req.createdByUid !== uid && req.status === 'Open') {
              if (req.urgent) window.fwAudio.playUrgentAlert();
              else if (fw.shouldPlayStandardForMe(req)) window.fwAudio.playStandardChime();
            }
          });
        }
        knownRequestIds = new Set(list.map((r) => r.id));
        initialRequestsLoaded = true;
        s.requests = list;
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );

    activeUnsubs.push(
      fsMod.onSnapshot(fsMod.collection(db, 'schools', schoolId, 'helpers'), (snap) => {
        const s = ensureLocalSchoolShell(schoolId);
        const helpers = [];
        snap.forEach((docSnap) => {
          helpers.push({ id: docSnap.id, uid: docSnap.id, ...docSnap.data() });
        });
        s.helpers = helpers;
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );

    activeUnsubs.push(
      fsMod.onSnapshot(
        fsMod.query(
          fsMod.collection(db, 'schools', schoolId, 'kudos'),
          fsMod.orderBy('createdAt', 'desc'),
          fsMod.limit(30)
        ),
        (snap) => {
        const s = ensureLocalSchoolShell(schoolId);
        const kudos = [];
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          kudos.push({ id: docSnap.id, to: d.to, from: d.from, message: d.message, time: 'Campus Kudos' });
        });
        s.kudos = kudos;
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );

    // Private per-user SMART goals & journal
    activeUnsubs.push(
      fsMod.onSnapshot(fsMod.collection(db, 'users', uid, 'goals'), (snap) => {
        const goals = [];
        snap.forEach((docSnap) => goals.push({ id: docSnap.id, ...docSnap.data() }));
        if (!fw.store.privateByEmail) fw.store.privateByEmail = {};
        const key = (auth.currentUser.email || uid).toLowerCase();
        fw.store.privateByEmail[key] = fw.store.privateByEmail[key] || { goals: [], journalEntries: [] };
        fw.store.privateByEmail[key].goals = goals;
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );
  }

  let adminExtraBoundFor = null;
  function subscribeAdminExtras(schoolId) {
    if (adminExtraBoundFor === schoolId) return;
    adminExtraBoundFor = schoolId;
    activeUnsubs.push(
      fsMod.onSnapshot(fsMod.doc(db, 'schools', schoolId, 'adminSettings', 'config'), (snap) => {
        if (!snap.exists()) return;
        const s = ensureLocalSchoolShell(schoolId);
        s.joinCode = snap.data().joinCode || '';
        s.allowedDomains = snap.data().allowedDomains || [];
        if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      })
    );
    activeUnsubs.push(
      fsMod.onSnapshot(
        fsMod.query(
          fsMod.collection(db, 'schools', schoolId, 'auditLogs'),
          fsMod.orderBy('createdAt', 'desc'),
          fsMod.limit(25)
        ),
        (snap) => {
          const s = ensureLocalSchoolShell(schoolId);
          const logs = [];
          snap.forEach((d) => {
            const data = d.data();
            logs.push({ id: d.id, ...data, createdAt: data.createdAt?.toMillis?.() || Date.now() });
          });
          s.auditLogs = logs;
          if (window.fwRefreshAllUI) window.fwRefreshAllUI();
        }
      )
    );
  }

  async function registerPushToken() {
    if (!messaging || !auth.currentUser) return false;
    const vapidKey = window.FACULTYWELL_FIREBASE_CONFIG.vapidKey;
    if (!vapidKey) return false;
    const reg = await navigator.serviceWorker.ready;
    const token = await msgMod.getToken(messaging, { vapidKey, serviceWorkerRegistration: reg });
    if (!token) return false;
    const tokenId = token.slice(-24).replace(/[^a-zA-Z0-9_-]/g, '_');
    await fsMod.setDoc(fsMod.doc(db, 'users', auth.currentUser.uid, 'fcmTokens', tokenId), {
      token,
      platform: navigator.userAgent.slice(0, 120),
      createdAt: fsMod.serverTimestamp(),
      updatedAt: fsMod.serverTimestamp()
    }, { merge: true });
    return true;
  }

  // Expose live Firebase adapter methods onto fwPlatform.firebase
  fw.firebase = {
    signInWithGoogle,
    loadActiveSchoolsDirectory,
    registerPushToken,
    async createSchoolFlow(payload) {
      try {
        await ensureSignedInAuth(payload.email, payload.password);
        const res = await fns.createSchool(payload);
        subscribeToSchool(res.data.schoolId);
        if (window.showToast) window.showToast(`Created ${res.data.schoolName}! Join Code: ${res.data.joinCode}`, 'success');
      } catch (e) {
        if (window.showToast) window.showToast(e.message || 'Could not create school.', 'error');
        throw e;
      }
    },
    async joinSchoolFlow(payload) {
      try {
        await ensureSignedInAuth(payload.email, payload.password);
        const res = await fns.joinSchoolByCode(payload);
        subscribeToSchool(res.data.schoolId);
        if (res.data.deptHeadStatus === 'pending') {
          window.showToast(`Joined ${res.data.schoolName}! Department Head request awaiting Admin approval.`, 'info');
        } else {
          window.showToast(`Joined ${res.data.schoolName}! Live campus sync active.`, 'success');
        }
      } catch (e) {
        if (window.showToast) window.showToast(e.message || 'Could not join school.', 'error');
        throw e;
      }
    },
    async regenerateJoinCode(schoolId, customJoinCode) {
      const res = await fns.regenerateJoinCode({ schoolId, customJoinCode: customJoinCode || '' });
      if (window.showToast) window.showToast(`New Join Code active: ${res.data.joinCode}`, 'success');
      return res.data.joinCode;
    },
    async setMemberRole(schoolId, targetUid, role, deptHeadStatus) {
      await fns.setMemberRole({ schoolId, targetUid, role, deptHeadStatus });
    },
    async updateMyMember(schoolId, uid, patch) {
      await fsMod.updateDoc(fsMod.doc(db, 'schools', schoolId, 'members', uid), {
        ...patch,
        ...(patch.presenceStatus ? { presenceUpdatedAt: fsMod.serverTimestamp() } : {}),
        updatedAt: fsMod.serverTimestamp()
      });
    },
    async addRoom(schoolId, loc) {
      if (!auth.currentUser) return;
      await fsMod.addDoc(fsMod.collection(db, 'schools', schoolId, 'rooms'), {
        name: loc.name,
        normalized: String(loc.normalized || loc.name).toLowerCase(),
        category: loc.category || 'Common Area',
        addedByUid: auth.currentUser.uid,
        addedByName: loc.addedByName || 'Staff',
        isStarter: false,
        createdAt: fsMod.serverTimestamp()
      });
    },
    async deleteRoom(schoolId, roomId) {
      await fsMod.deleteDoc(fsMod.doc(db, 'schools', schoolId, 'rooms', roomId));
    },
    async createRequest(schoolId, req) {
      await fsMod.addDoc(fsMod.collection(db, 'schools', schoolId, 'requests'), {
        createdByUid: auth.currentUser.uid,
        requesterName: req.teacher,
        requesterPosition: req.requesterPosition || '',
        room: req.room,
        category: req.category || 'general',
        options: req.options,
        note: req.note || '',
        urgent: Boolean(req.urgent),
        status: 'Open',
        claimedByUid: null,
        claimedByName: null,
        claimedByPosition: null,
        claimedAt: null,
        expiresAt: null,
        fallbackRoutedTo: null, // Computed server-side by onRequestCreated Cloud Function
        createdAt: fsMod.serverTimestamp(),
        updatedAt: fsMod.serverTimestamp()
      });
    },
    async claimRequest(schoolId, reqId, req) {
      const ref = fsMod.doc(db, 'schools', schoolId, 'requests', reqId);
      await fsMod.runTransaction(db, async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists() || snap.data().status !== 'Open') {
          throw new Error('This request was already claimed by a colleague.');
        }
        const m = fw.getMember();
        tx.update(ref, {
          status: 'Claimed',
          claimedByUid: auth.currentUser.uid,
          claimedByName: m ? `${m.name} (On the way)` : 'Colleague (On the way)',
          claimedByPosition: m ? m.position : '',
          claimedAt: fsMod.serverTimestamp(),
          expiresAt: fsMod.Timestamp.fromMillis(Date.now() + 10 * 60 * 1000),
          updatedAt: fsMod.serverTimestamp()
        });
      });
    },
    async resolveRequest(schoolId, reqId) {
      await fsMod.updateDoc(fsMod.doc(db, 'schools', schoolId, 'requests', reqId), {
        status: 'Resolved',
        updatedAt: fsMod.serverTimestamp()
      });
    },
    async saveHelper(schoolId, entry) {
      await fsMod.setDoc(fsMod.doc(db, 'schools', schoolId, 'helpers', auth.currentUser.uid), {
        uid: auth.currentUser.uid,
        name: entry.name,
        position: entry.position || '',
        room: entry.room,
        slots: entry.slots,
        rightNowExpiresAt: entry.rightNowExpiresAt || null,
        capabilities: entry.capabilities || [],
        active: true,
        updatedAt: fsMod.serverTimestamp()
      });
    },
    async sendLockdown(schoolId, alertObj) {
      await fns.sendLockdownAlert({
        schoolId,
        type: alertObj.type,
        location: alertObj.location,
        detail: alertObj.detail
      });
    },
    async liftLockdown(schoolId, alertId) {
      await fns.liftLockdownAlert({ schoolId, alertId });
    },
    async signOut() {
      clearListeners();
      adminExtraBoundFor = null;
      await authMod.signOut(auth);
    }
  };

  authMod.onAuthStateChanged(auth, async (user) => {
    if (!user) {
      clearListeners();
      fw.session.uid = null;
      fw.session.email = null;
      if (window.fwRefreshAllUI) window.fwRefreshAllUI();
      return;
    }
    loadActiveSchoolsDirectory();
    const userDoc = await fsMod.getDoc(fsMod.doc(db, 'users', user.uid));
    if (userDoc.exists() && userDoc.data().defaultSchoolId) {
      subscribeToSchool(userDoc.data().defaultSchoolId);
    }
    registerPushToken().catch(() => { });
  });
})();
