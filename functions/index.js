'use strict';

const crypto = require('crypto');
const { setGlobalOptions } = require('firebase-functions/v2');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

// Cost guardrails: colocate with Firestore (us-east1), cap scaling, minimal RAM
setGlobalOptions({
  region: 'us-east1',
  maxInstances: 3,
  memory: '256MiB',
  timeoutSeconds: 60
});

initializeApp();
const db = getFirestore();

// Universal starter campus zones (no fabricated room numbers)
const STARTER_LOCATIONS = [
  { name: 'Front Office', category: 'Office' },
  { name: 'Health Clinic', category: 'Office' },
  { name: 'Counseling Office', category: 'Office' },
  { name: 'Media Center', category: 'Common Area' },
  { name: 'Cafeteria', category: 'Common Area' },
  { name: 'Gymnasium', category: 'Common Area' },
  { name: 'Bus Loop', category: 'Exterior / Transit' },
  { name: 'Faculty Workroom', category: 'Common Area' },
  { name: 'Main Hallway / Commons', category: 'Common Area' },
  { name: 'Roaming / Campus-Wide', category: 'Exterior / Transit' }
];

function generateJoinCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out.slice(0, 4) + '-' + out.slice(4);
}

function normalizeCustomJoinCode(raw) {
  const cleaned = String(raw || '').toUpperCase().replace(/[^A-Z0-9-]/g, '').replace(/^-+|-+$/g, '');
  if (!cleaned) return '';
  if (cleaned.length < 6 || cleaned.length > 20) {
    throw new HttpsError('invalid-argument', 'Join codes must be 6 to 20 letters, numbers, or hyphens.');
  }
  return cleaned;
}

function sanitizeStr(val, maxLen) {
  return String(val || '').trim().slice(0, maxLen);
}

async function getMember(schoolId, uid) {
  const snap = await db.doc(`schools/${schoolId}/members/${uid}`).get();
  return snap.exists ? snap.data() : null;
}

async function writeAuditLog(schoolId, entry) {
  await db.collection(`schools/${schoolId}/auditLogs`).add({
    ...entry,
    createdAt: FieldValue.serverTimestamp()
  });
}

async function collectTokensForUids(uids) {
  const tokens = [];
  const tokenRefs = [];
  const uniqueUids = [...new Set(uids.filter(Boolean))];
  for (const uid of uniqueUids) {
    const snap = await db.collection(`users/${uid}/fcmTokens`).get();
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data && data.token) {
        tokens.push(data.token);
        tokenRefs.push(docSnap.ref);
      }
    });
  }
  return { tokens, tokenRefs };
}

async function sendMulticastPush(uids, payload, schoolId, alertLevel) {
  if (!uids.length) return;
  const { tokens, tokenRefs } = await collectTokensForUids(uids);
  if (!tokens.length) return;

  const messaging = getMessaging();
  // Batch in chunks of 500 (FCM limit)
  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    const refChunk = tokenRefs.slice(i, i + 500);
    const res = await messaging.sendEachForMulticast({
      tokens: chunk,
      notification: {
        title: payload.title,
        body: payload.body
      },
      data: {
        schoolId: String(schoolId || ''),
        alertLevel: String(alertLevel || 'standard'),
        reqId: String(payload.reqId || ''),
        url: './'
      },
      webpush: {
        headers: {
          Urgency: alertLevel === 'lockdown' || alertLevel === 'urgent' ? 'high' : 'normal'
        },
        notification: {
          icon: './icon-192.png',
          badge: './icon-192.png',
          tag: payload.tag || `fw-${alertLevel}-${Date.now()}`,
          requireInteraction: alertLevel === 'lockdown' || alertLevel === 'urgent'
        }
      }
    });
    // Prune invalid/expired tokens
    const deletes = [];
    res.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const code = resp.error && resp.error.code;
        if (code === 'messaging/invalid-registration-token' || code === 'messaging/registration-token-not-registered') {
          deletes.push(refChunk[idx].delete());
        }
      }
    });
    await Promise.allSettled(deletes);
  }
}

// ---------------------------------------------------------------------------
// 1. CREATE SCHOOL (atomic: school + joinCode + creator as admin + starter zones)
// ---------------------------------------------------------------------------
exports.createSchool = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in first.');
  const uid = request.auth.uid;
  const email = sanitizeStr(request.auth.token.email, 160);
  const schoolName = sanitizeStr(request.data.schoolName, 120);
  const district = sanitizeStr(request.data.district, 120);
  const periodCount = Math.max(4, Math.min(10, Math.round(Number(request.data.periodCount) || 7)));
  const name = sanitizeStr(request.data.name || email.split('@')[0], 100);
  const position = sanitizeStr(request.data.position || 'Administrator', 80);
  const positionCustom = sanitizeStr(request.data.positionCustom, 80);
  const department = sanitizeStr(request.data.department, 80);
  const room = sanitizeStr(request.data.room, 100);

  if (!schoolName) throw new HttpsError('invalid-argument', 'School name is required.');

  const schoolRef = db.collection('schools').doc();
  const schoolId = schoolRef.id;
  const requestedCustom = normalizeCustomJoinCode(request.data.customJoinCode);
  const joinCode = requestedCustom || generateJoinCode();

  await db.runTransaction(async (tx) => {
    const codeRef = db.doc(`schoolJoinCodes/${joinCode}`);
    const existing = await tx.get(codeRef);
    if (existing.exists) {
      throw new HttpsError('already-exists', requestedCustom ? 'That join code is already in use. Choose another or generate a random code.' : 'Please retry school creation.');
    }

    tx.set(schoolRef, {
      name: schoolName,
      district,
      periodCount,
      createdBy: uid,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      activeLockdown: null
    });

    // Public-safe active schools directory (NO emails, codes, rooms, or requests)
    tx.set(db.doc(`schoolDirectory/${schoolId}`), {
      name: schoolName,
      district,
      createdAt: FieldValue.serverTimestamp()
    });

    tx.set(codeRef, {
      schoolId,
      createdAt: FieldValue.serverTimestamp()
    });

    tx.set(db.doc(`schools/${schoolId}/adminSettings/config`), {
      joinCode,
      allowedDomains: [],
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.set(db.doc(`schools/${schoolId}/members/${uid}`), {
      uid,
      email,
      name,
      position,
      positionCustom,
      department,
      room,
      role: 'admin',
      requestedDeptHead: false,
      deptHeadStatus: 'none',
      presenceStatus: 'available',
      presenceUpdatedAt: FieldValue.serverTimestamp(),
      active: true,
      joinedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });

    tx.set(
      db.doc(`users/${uid}`),
      {
        uid,
        email,
        name,
        defaultSchoolId: schoolId,
        schoolIds: FieldValue.arrayUnion(schoolId),
        updatedAt: FieldValue.serverTimestamp()
      },
      { merge: true }
    );
  });

  // Seed universal starter locations
  const batch = db.batch();
  STARTER_LOCATIONS.forEach((loc) => {
    const ref = db.collection(`schools/${schoolId}/rooms`).doc();
    batch.set(ref, {
      name: loc.name,
      normalized: loc.name.toLowerCase(),
      category: loc.category,
      addedByUid: uid,
      addedByName: name,
      isStarter: true,
      createdAt: FieldValue.serverTimestamp()
    });
  });
  await batch.commit();

  await writeAuditLog(schoolId, {
    action: 'school_created',
    actorUid: uid,
    actorName: name,
    detail: `Created ${schoolName}`
  });

  return { schoolId, schoolName, joinCode, role: 'admin' };
});

// ---------------------------------------------------------------------------
// 2. JOIN SCHOOL BY CODE (multi-school isolation regardless of email domain)
// ---------------------------------------------------------------------------
exports.joinSchoolByCode = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Please sign in first.');
  const uid = request.auth.uid;
  const email = sanitizeStr(request.auth.token.email, 160).toLowerCase();
  const joinCode = sanitizeStr(request.data.joinCode, 32).toUpperCase().replace(/\s+/g, '');
  const name = sanitizeStr(request.data.name || email.split('@')[0], 100);
  const position = sanitizeStr(request.data.position || 'Teacher', 80);
  const positionCustom = sanitizeStr(request.data.positionCustom, 80);
  const department = sanitizeStr(request.data.department, 80);
  const room = sanitizeStr(request.data.room, 100);
  const requestedDeptHead = Boolean(request.data.requestedDeptHead);

  if (!joinCode) throw new HttpsError('invalid-argument', 'A school join code is required.');

  const codeSnap = await db.doc(`schoolJoinCodes/${joinCode}`).get();
  if (!codeSnap.exists) {
    throw new HttpsError('not-found', 'Invalid school join code. Check with your school administrator.');
  }
  const { schoolId } = codeSnap.data();
  const expectedSchoolId = sanitizeStr(request.data.schoolId, 80);
  if (expectedSchoolId && expectedSchoolId !== schoolId) {
    throw new HttpsError('permission-denied', 'That join code does not match the selected school.');
  }

  const settingsSnap = await db.doc(`schools/${schoolId}/adminSettings/config`).get();
  const allowedDomains = (settingsSnap.exists && settingsSnap.data().allowedDomains) || [];
  if (allowedDomains.length > 0) {
    const emailDomain = email.split('@')[1] || '';
    if (!allowedDomains.map((d) => String(d).toLowerCase()).includes(emailDomain)) {
      throw new HttpsError('permission-denied', `This school only allows email addresses ending in: ${allowedDomains.join(', ')}`);
    }
  }

  const memberRef = db.doc(`schools/${schoolId}/members/${uid}`);
  const existing = await memberRef.get();
  if (!existing.exists) {
    await memberRef.set({
      uid,
      email,
      name,
      position,
      positionCustom,
      department,
      room,
      role: 'staff', // Always starts as staff; Dept Head lockdown rights require admin approval
      requestedDeptHead,
      deptHeadStatus: requestedDeptHead ? 'pending' : 'none',
      presenceStatus: 'available',
      presenceUpdatedAt: FieldValue.serverTimestamp(),
      active: true,
      joinedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
  } else {
    // Re-save profile fields without escalating role
    await memberRef.update({
      name,
      position,
      positionCustom,
      department,
      room,
      requestedDeptHead: requestedDeptHead || Boolean(existing.data().requestedDeptHead),
      deptHeadStatus:
        existing.data().role === 'department_head' || existing.data().role === 'admin'
          ? existing.data().deptHeadStatus
          : requestedDeptHead
            ? 'pending'
            : existing.data().deptHeadStatus || 'none',
      updatedAt: FieldValue.serverTimestamp()
    });
  }

  await db.doc(`users/${uid}`).set(
    {
      uid,
      email,
      name,
      defaultSchoolId: schoolId,
      schoolIds: FieldValue.arrayUnion(schoolId),
      updatedAt: FieldValue.serverTimestamp()
    },
    { merge: true }
  );

  // Notify school admins when someone registers requesting Department Head access
  if (requestedDeptHead && (!existing.exists || existing.data().role === 'staff')) {
    const adminsSnap = await db
      .collection(`schools/${schoolId}/members`)
      .where('active', '==', true)
      .where('role', '==', 'admin')
      .get();
    const adminUids = adminsSnap.docs.map((d) => d.id);
    await sendMulticastPush(
      adminUids,
      {
        title: 'Department Head Approval Needed',
        body: `${name} (${position}) requested Department Head lockdown permissions.`,
        tag: `dept-head-${uid}`
      },
      schoolId,
      'standard'
    );
  }

  const schoolSnap = await db.doc(`schools/${schoolId}`).get();
  return {
    schoolId,
    schoolName: schoolSnap.exists ? schoolSnap.data().name : 'School',
    deptHeadStatus: requestedDeptHead ? 'pending' : 'none'
  };
});

// ---------------------------------------------------------------------------
// 3. REGENERATE JOIN CODE (admin only)
// ---------------------------------------------------------------------------
exports.regenerateJoinCode = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const uid = request.auth.uid;
  const schoolId = sanitizeStr(request.data.schoolId, 80);
  const actor = await getMember(schoolId, uid);
  if (!actor || !actor.active || actor.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only school administrators can rotate the join code.');
  }

  const configRef = db.doc(`schools/${schoolId}/adminSettings/config`);
  const oldConfig = await configRef.get();
  const oldCode = oldConfig.exists ? oldConfig.data().joinCode : null;
  const customCode = normalizeCustomJoinCode(request.data.customJoinCode);
  const newCode = customCode || generateJoinCode();

  await db.runTransaction(async (tx) => {
    const newCodeRef = db.doc(`schoolJoinCodes/${newCode}`);
    const existingNew = await tx.get(newCodeRef);
    if (existingNew.exists && newCode !== oldCode) {
      throw new HttpsError('already-exists', 'That join code is already used by another school.');
    }
    if (oldCode && oldCode !== newCode) tx.delete(db.doc(`schoolJoinCodes/${oldCode}`));
    tx.set(newCodeRef, { schoolId, createdAt: FieldValue.serverTimestamp() });
    tx.set(configRef, { joinCode: newCode, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });

  await writeAuditLog(schoolId, {
    action: 'join_code_rotated',
    actorUid: uid,
    actorName: actor.name,
    detail: 'Rotated school join code'
  });

  return { joinCode: newCode };
});

// ---------------------------------------------------------------------------
// 4. REVIEW / ASSIGN ROLES (admin only, guards last active admin)
// ---------------------------------------------------------------------------
exports.setMemberRole = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const uid = request.auth.uid;
  const schoolId = sanitizeStr(request.data.schoolId, 80);
  const targetUid = sanitizeStr(request.data.targetUid, 80);
  const newRole = sanitizeStr(request.data.role, 32); // 'staff' | 'department_head' | 'admin'
  const deptHeadStatus = sanitizeStr(request.data.deptHeadStatus, 32); // 'approved' | 'declined' | 'none'

  if (!['staff', 'department_head', 'admin'].includes(newRole)) {
    throw new HttpsError('invalid-argument', 'Invalid role.');
  }

  const actor = await getMember(schoolId, uid);
  if (!actor || !actor.active || actor.role !== 'admin') {
    throw new HttpsError('permission-denied', 'Only school administrators can change roles.');
  }

  const target = await getMember(schoolId, targetUid);
  if (!target) throw new HttpsError('not-found', 'Member not found.');

  if (target.role === 'admin' && newRole !== 'admin') {
    const adminsSnap = await db
      .collection(`schools/${schoolId}/members`)
      .where('active', '==', true)
      .where('role', '==', 'admin')
      .get();
    if (adminsSnap.size <= 1) {
      throw new HttpsError('failed-precondition', 'Cannot remove the last active administrator.');
    }
  }

  await db.doc(`schools/${schoolId}/members/${targetUid}`).update({
    role: newRole,
    deptHeadStatus:
      deptHeadStatus || (newRole === 'department_head' ? 'approved' : newRole === 'admin' ? 'approved' : 'none'),
    updatedAt: FieldValue.serverTimestamp()
  });

  await writeAuditLog(schoolId, {
    action: 'role_changed',
    actorUid: uid,
    actorName: actor.name,
    targetUid,
    targetName: target.name,
    detail: `Set role to ${newRole}`
  });

  return { ok: true };
});

// ---------------------------------------------------------------------------
// 5. LOCKDOWN ALERT TRIGGER & CLEAR (admin / department_head ONLY)
// ---------------------------------------------------------------------------
exports.sendLockdownAlert = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const uid = request.auth.uid;
  const schoolId = sanitizeStr(request.data.schoolId, 80);
  const type = request.data.type === 'Drill' ? 'Drill' : 'Active';
  const location = sanitizeStr(request.data.location || 'Campus-Wide', 120);
  const detail = sanitizeStr(request.data.detail, 500);

  const actor = await getMember(schoolId, uid);
  if (!actor || !actor.active || !['admin', 'department_head'].includes(actor.role)) {
    throw new HttpsError('permission-denied', 'Only Administrators and approved Department Heads can initiate a lockdown alert.');
  }

  const alertRef = db.collection(`schools/${schoolId}/lockdownAlerts`).doc();
  const payload = {
    type,
    location,
    detail,
    triggeredByUid: uid,
    triggeredByName: actor.name,
    triggeredByRole: actor.role,
    triggeredAt: FieldValue.serverTimestamp(),
    active: true,
    clearedByUid: null,
    clearedByName: null,
    clearedAt: null
  };

  await alertRef.set(payload);
  await db.doc(`schools/${schoolId}`).update({
    activeLockdown: {
      alertId: alertRef.id,
      type,
      location,
      detail,
      triggeredByUid: uid,
      triggeredByName: actor.name,
      triggeredAt: FieldValue.serverTimestamp()
    },
    updatedAt: FieldValue.serverTimestamp()
  });

  await writeAuditLog(schoolId, {
    action: type === 'Drill' ? 'lockdown_drill_started' : 'lockdown_started',
    actorUid: uid,
    actorName: actor.name,
    detail: `${location} — ${detail || 'Lockdown initiated'}`
  });

  // Broadcast to every active member of this school
  const membersSnap = await db.collection(`schools/${schoolId}/members`).where('active', '==', true).get();
  const memberUids = membersSnap.docs.map((d) => d.id);
  await sendMulticastPush(
    memberUids,
    {
      title: type === 'Drill' ? 'LOCKDOWN DRILL — Campus Alert' : 'LOCKDOWN ALERT — Immediate Action',
      body: `${location}${detail ? ': ' + detail : ''}. Follow official campus lockdown procedures immediately.`,
      tag: `lockdown-${schoolId}`
    },
    schoolId,
    'lockdown'
  );

  return { alertId: alertRef.id };
});

exports.liftLockdownAlert = onCall(async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  const uid = request.auth.uid;
  const schoolId = sanitizeStr(request.data.schoolId, 80);
  const alertId = sanitizeStr(request.data.alertId, 80);

  const actor = await getMember(schoolId, uid);
  if (!actor || !actor.active || !['admin', 'department_head'].includes(actor.role)) {
    throw new HttpsError('permission-denied', 'Only Administrators and approved Department Heads can lift a lockdown.');
  }

  if (alertId) {
    await db.doc(`schools/${schoolId}/lockdownAlerts/${alertId}`).update({
      active: false,
      clearedByUid: uid,
      clearedByName: actor.name,
      clearedAt: FieldValue.serverTimestamp()
    });
  }
  await db.doc(`schools/${schoolId}`).update({
    activeLockdown: null,
    updatedAt: FieldValue.serverTimestamp()
  });

  await writeAuditLog(schoolId, {
    action: 'lockdown_cleared',
    actorUid: uid,
    actorName: actor.name,
    detail: `Cleared lockdown alert ${alertId}`
  });

  const membersSnap = await db.collection(`schools/${schoolId}/members`).where('active', '==', true).get();
  await sendMulticastPush(
    membersSnap.docs.map((d) => d.id),
    {
      title: 'ALL CLEAR — Lockdown Lifted',
      body: `Cleared by ${actor.name}. Resume normal campus procedures as directed by administration.`,
      tag: `lockdown-${schoolId}`
    },
    schoolId,
    'standard'
  );

  return { ok: true };
});

// ---------------------------------------------------------------------------
// 6. REAL-TIME PUSH TRIGGERS FOR REQUESTS & CLAIMS
// ---------------------------------------------------------------------------
exports.onRequestCreated = onDocumentCreated('schools/{schoolId}/requests/{reqId}', async (event) => {
  const data = event.data && event.data.data();
  if (!data) return;
  const { schoolId, reqId } = event.params;

  const membersSnap = await db.collection(`schools/${schoolId}/members`).where('active', '==', true).get();
  const helpersSnap = await db.collection(`schools/${schoolId}/helpers`).where('active', '==', true).get();
  const availableHelperUids = new Set(helpersSnap.docs.map((d) => d.id));

  const targetUids = [];
  const optsText = (data.options || []).join(' ').toLowerCase();
  const needsNurse = optsText.includes('nurse') || optsText.includes('medical');
  const needsCounselor = optsText.includes('counselor');

  // Server-compute Nurse/Counselor Away -> Front Office / Admin fallback routing
  let fallbackRoutedTo = data.fallbackRoutedTo || null;
  if (!fallbackRoutedTo && (needsNurse || needsCounselor)) {
    const targetPos = needsNurse ? 'School Nurse / Clinic Staff' : 'Counselor';
    const specialists = membersSnap.docs.map((d) => d.data()).filter((m) => m.position === targetPos);
    if (specialists.length > 0 && specialists.every((m) => m.presenceStatus === 'away')) {
      fallbackRoutedTo = 'Front Office / Admin';
      await event.data.ref.update({ fallbackRoutedTo, updatedAt: FieldValue.serverTimestamp() });
    }
  }

  membersSnap.forEach((docSnap) => {
    const m = docSnap.data();
    if (m.uid === data.createdByUid) return;
    if (data.urgent) {
      targetUids.push(m.uid);
      return;
    }
    if (needsNurse && m.position === 'School Nurse / Clinic Staff' && m.presenceStatus !== 'away') {
      targetUids.push(m.uid);
      return;
    }
    if (needsCounselor && m.position === 'Counselor' && m.presenceStatus !== 'away') {
      targetUids.push(m.uid);
      return;
    }
    if (fallbackRoutedTo && (m.position === 'Secretary / Front Office' || m.role === 'admin')) {
      targetUids.push(m.uid);
      return;
    }
    if (availableHelperUids.has(m.uid)) {
      targetUids.push(m.uid);
    }
  });

  await sendMulticastPush(
    targetUids,
    {
      title: data.urgent ? `URGENT Alert: ${data.room}` : `Support Needed: ${data.room}`,
      body: `${(data.options || []).join(', ')} — ${data.requesterName}${fallbackRoutedTo ? ` (Routed to ${fallbackRoutedTo})` : ''}`,
      reqId,
      tag: `req-${reqId}`
    },
    schoolId,
    data.urgent ? 'urgent' : 'standard'
  );
});

exports.onRequestUpdated = onDocumentUpdated('schools/{schoolId}/requests/{reqId}', async (event) => {
  const before = event.data.before.data();
  const after = event.data.after.data();
  if (!before || !after) return;
  const { schoolId, reqId } = event.params;

  if (before.status === 'Open' && after.status === 'Claimed' && after.createdByUid) {
    await sendMulticastPush(
      [after.createdByUid],
      {
        title: 'Help Is On The Way!',
        body: `${after.claimedByName || 'A colleague'} stepped in for ${after.room}. Clears automatically in 10 min.`,
        reqId,
        tag: `claim-${reqId}`
      },
      schoolId,
      'standard'
    );
  }
});

// ---------------------------------------------------------------------------
// 7. AUTO-ARCHIVE CLAIMED REQUESTS AFTER 10 MINUTES (server-side)
// ---------------------------------------------------------------------------
// Runs every 15 min during weekday school hours (Central Time) to keep
// idle Cloud Scheduler & Firestore reads minimal while clients hide expired
// 10-minute requests instantly in real time.
exports.cleanupExpiredRequests = onSchedule(
  { schedule: '*/15 6-18 * * 1-5', timeZone: 'America/Chicago' },
  async () => {
    const now = Timestamp.now();
    const expiredSnap = await db
      .collectionGroup('requests')
      .where('status', '==', 'Claimed')
      .where('expiresAt', '<=', now)
      .limit(200)
      .get();

    if (expiredSnap.empty) return;
    const batch = db.batch();
    expiredSnap.docs.forEach((docSnap) => {
      batch.delete(docSnap.ref);
    });
    await batch.commit();
  }
);
