'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { addCalendarMonths } = require('../core/licenseCrypto');

const SESSION_COOKIE_NAME = 'pnd_web_session';
const MAX_SESSION_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RATE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes
const RATE_MAX_FAILS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function hashPassword(plainPassword) {
  const pw = String(plainPassword || '');
  if (pw.length < 4) {
    throw new Error('รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(plainPassword, storedHash) {
  const pw = String(plainPassword || '');
  const parts = String(storedHash || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  try {
    const derivedBuf = crypto.scryptSync(pw, salt, 64);
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (derivedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derivedBuf, expectedBuf);
  } catch (_) {
    return false;
  }
}

function generateRandomPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return `PND-${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

function parseCookies(cookieHeader) {
  const out = {};
  const raw = String(cookieHeader || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch (_) {
      out[key] = val;
    }
  }
  return out;
}

function buildSessionCookie(token, { maxAgeSec = 0, isHttps = false } = {}) {
  const cleanMaxAge = Math.max(0, Math.floor(Number(maxAgeSec) || 0));
  const attrs = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(String(token || ''))}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${cleanMaxAge}`
  ];
  if (isHttps) attrs.push('Secure');
  return attrs.join('; ');
}

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const txt = fs.readFileSync(filePath, 'utf8');
    if (!txt.trim()) return fallback;
    return JSON.parse(txt);
  } catch (_) {
    return fallback;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function normalizeUsername(raw) {
  return String(raw || '').trim().toLowerCase();
}

function validateUsername(username) {
  return /^[a-z0-9._-]{3,32}$/.test(username);
}

function computeUserMeta(user, sessions, nowMs) {
  const isLifetime = user.plan === 'lifetime' || user.expiresAt === null || user.expiresAt === undefined;
  const expiresAt = isLifetime ? null : Number(user.expiresAt);
  const isExpired = !isLifetime && Number.isFinite(expiresAt) && nowMs > expiresAt;
  const daysRemaining = isLifetime
    ? null
    : (isExpired ? 0 : Math.max(0, Math.ceil((expiresAt - nowMs) / DAY_MS)));
  const expiringSoon = !isLifetime && !isExpired && daysRemaining !== null && daysRemaining <= 7;
  const activeSessionCount = (sessions || []).filter(
    (s) => s.userId === user.id && s.sessionExpiresAt > nowMs
  ).length;

  let status = 'active';
  if (user.enabled === false) status = 'disabled';
  else if (isExpired) status = 'expired';
  else if (expiringSoon) status = 'expiring_soon';

  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName || user.username,
    role: user.role === 'admin' ? 'admin' : 'member',
    enabled: user.enabled !== false,
    plan: isLifetime ? 'lifetime' : 'months',
    months: isLifetime ? null : (Number(user.months) || null),
    isLifetime,
    expiresAt,
    isExpired,
    daysRemaining,
    expiringSoon,
    maxDevices: Number(user.maxDevices) || 1,
    activeSessionCount,
    status,
    note: user.note || '',
    createdAt: user.createdAt || null,
    lastLoginAt: user.lastLoginAt || null,
    lastLoginIp: user.lastLoginIp || ''
  };
}

function createWebAuth({ dataDir } = {}) {
  const storeDir = path.resolve(dataDir || path.join(__dirname, '../../private-keys'));
  const usersFile = path.join(storeDir, 'web-users.json');
  const sessionsFile = path.join(storeDir, 'web-sessions.json');
  const initialCredFile = path.join(storeDir, 'web-admin-initial.txt');

  const failAttemptsByIp = new Map();
  let initialAdminCredentials = null;

  function loadUsers() {
    const arr = readJsonSafe(usersFile, []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveUsers(users) {
    writeJsonAtomic(usersFile, users);
  }

  function loadSessions(nowMs = Date.now()) {
    const arr = readJsonSafe(sessionsFile, []);
    if (!Array.isArray(arr)) return [];
    return arr.filter((s) => s && s.tokenHash && s.userId && Number(s.sessionExpiresAt) > nowMs);
  }

  function saveSessions(sessions) {
    writeJsonAtomic(sessionsFile, sessions);
  }

  function init() {
    fs.mkdirSync(storeDir, { recursive: true });
    let users = loadUsers();
    if (!users.length) {
      const initPassword = generateRandomPassword();
      const nowMs = Date.now();
      const adminUser = {
        id: 'usr_' + crypto.randomBytes(6).toString('hex'),
        username: 'admin',
        displayName: 'ผู้ดูแลระบบ (Admin)',
        role: 'admin',
        enabled: true,
        plan: 'lifetime',
        months: null,
        expiresAt: null,
        maxDevices: 5,
        note: 'บัญชีผู้ดูแลเริ่มต้นของระบบ',
        passwordHash: hashPassword(initPassword),
        createdAt: nowMs,
        lastLoginAt: null,
        lastLoginIp: ''
      };
      users = [adminUser];
      saveUsers(users);
      initialAdminCredentials = { username: 'admin', password: initPassword };
      try {
        fs.writeFileSync(
          initialCredFile,
          `ProNaluedon Moto Web Admin (สร้างอัตโนมัติ)\nUsername: admin\nPassword: ${initPassword}\nURL: http://localhost:3000/admin\n(แนะนำให้เปลี่ยนรหัสผ่านหลังจากเข้าสู่ระบบครั้งแรก และอย่าแชร์โฟลเดอร์ private-keys)\n`,
          'utf8'
        );
      } catch (_) {}
    }
    return { userCount: users.length, initialAdminCredentials };
  }

  function getInitialAdminCredentials() {
    return initialAdminCredentials;
  }

  function checkRateLimit(ip, nowMs) {
    const key = String(ip || 'unknown');
    const rec = failAttemptsByIp.get(key);
    if (!rec) return { blocked: false };
    const fresh = rec.filter((t) => nowMs - t < RATE_WINDOW_MS);
    failAttemptsByIp.set(key, fresh);
    if (fresh.length >= RATE_MAX_FAILS) {
      return { blocked: true };
    }
    return { blocked: false };
  }

  function recordFailure(ip, nowMs) {
    const key = String(ip || 'unknown');
    const rec = failAttemptsByIp.get(key) || [];
    const fresh = rec.filter((t) => nowMs - t < RATE_WINDOW_MS);
    fresh.push(nowMs);
    failAttemptsByIp.set(key, fresh);
  }

  function clearFailures(ip) {
    failAttemptsByIp.delete(String(ip || 'unknown'));
  }

  function authenticate(usernameInput, passwordInput, { ip = 'unknown', userAgent = '', nowMs = Date.now() } = {}) {
    const rl = checkRateLimit(ip, nowMs);
    if (rl.blocked) {
      return {
        ok: false,
        status: 429,
        reason: 'rate_limited',
        error: 'ลองเข้าสู่ระบบผิดเกินกำหนด กรุณารอ 5 นาทีแล้วลองใหม่'
      };
    }

    const username = normalizeUsername(usernameInput);
    const password = String(passwordInput || '');
    const users = loadUsers();
    const userIdx = users.findIndex((u) => normalizeUsername(u.username) === username);
    const user = userIdx >= 0 ? users[userIdx] : null;

    if (!user || !verifyPassword(password, user.passwordHash)) {
      recordFailure(ip, nowMs);
      return {
        ok: false,
        status: 401,
        reason: 'bad_credentials',
        error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง'
      };
    }

    if (user.enabled === false) {
      return {
        ok: false,
        status: 403,
        reason: 'disabled',
        error: 'บัญชีนี้ถูกปิดการใช้งาน กรุณาติดต่อแอดมิน'
      };
    }

    if (user.plan !== 'lifetime' && user.expiresAt !== null && nowMs > Number(user.expiresAt)) {
      return {
        ok: false,
        status: 403,
        reason: 'expired',
        error: 'บัญชีนี้หมดอายุการใช้งานแล้ว กรุณาติดต่อแอดมินต่ออายุ'
      };
    }

    clearFailures(ip);

    // Enforce concurrent device cap (default maxDevices = 1 evicts oldest session immediately)
    const maxDevices = Math.max(1, Math.min(10, Number(user.maxDevices) || 1));
    let sessions = loadSessions(nowMs);
    const others = sessions.filter((s) => s.userId !== user.id);
    const mine = sessions
      .filter((s) => s.userId === user.id)
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));

    let kickedCount = 0;
    while (mine.length >= maxDevices) {
      mine.shift();
      kickedCount += 1;
    }

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const maxLifetimeEnd = nowMs + MAX_SESSION_AGE_MS;
    const sessionExpiresAt = user.plan !== 'lifetime' && user.expiresAt
      ? Math.min(maxLifetimeEnd, Number(user.expiresAt))
      : maxLifetimeEnd;
    const maxAgeSec = Math.max(60, Math.floor((sessionExpiresAt - nowMs) / 1000));

    const newSession = {
      id: 'ses_' + crypto.randomBytes(6).toString('hex'),
      tokenHash,
      userId: user.id,
      ip: String(ip || ''),
      userAgent: String(userAgent || '').slice(0, 180),
      createdAt: nowMs,
      lastSeenAt: nowMs,
      sessionExpiresAt
    };

    sessions = [...others, ...mine, newSession];
    saveSessions(sessions);

    users[userIdx] = Object.assign({}, user, {
      lastLoginAt: nowMs,
      lastLoginIp: String(ip || '')
    });
    saveUsers(users);

    return {
      ok: true,
      token: rawToken,
      maxAgeSec,
      kickedCount,
      user: computeUserMeta(users[userIdx], sessions, nowMs)
    };
  }

  function validateToken(token, { nowMs = Date.now() } = {}) {
    const raw = String(token || '').trim();
    if (!raw) return { valid: false, reason: 'missing' };

    const tokenHash = sha256Hex(raw);
    const allSessions = readJsonSafe(sessionsFile, []);
    const arr = Array.isArray(allSessions) ? allSessions : [];
    const sess = arr.find((s) => s && s.tokenHash === tokenHash);
    if (!sess) {
      return { valid: false, reason: 'kicked' };
    }

    if (Number(sess.sessionExpiresAt) <= nowMs) {
      saveSessions(arr.filter((s) => s && s.tokenHash !== tokenHash && Number(s.sessionExpiresAt) > nowMs));
      return { valid: false, reason: 'expired' };
    }

    const users = loadUsers();
    const user = users.find((u) => u.id === sess.userId);
    if (!user) return { valid: false, reason: 'invalid' };
    if (user.enabled === false) return { valid: false, reason: 'disabled' };
    if (user.plan !== 'lifetime' && user.expiresAt !== null && nowMs > Number(user.expiresAt)) {
      return { valid: false, reason: 'expired' };
    }

    return {
      valid: true,
      user: computeUserMeta(user, arr, nowMs),
      session: sess
    };
  }

  function logoutToken(token) {
    const raw = String(token || '').trim();
    if (!raw) return false;
    const tokenHash = sha256Hex(raw);
    const sessions = loadSessions(Date.now());
    const next = sessions.filter((s) => s.tokenHash !== tokenHash);
    if (next.length !== sessions.length) {
      saveSessions(next);
      return true;
    }
    return false;
  }

  function listUsers({ nowMs = Date.now() } = {}) {
    const users = loadUsers();
    const sessions = loadSessions(nowMs);
    return users
      .map((u) => computeUserMeta(u, sessions, nowMs))
      .sort((a, b) => {
        if (a.role !== b.role) return a.role === 'admin' ? -1 : 1;
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
  }

  function createUser({
    username: rawUsername,
    password: rawPassword,
    displayName,
    role = 'member',
    plan = 'months',
    months = 1,
    maxDevices = 1,
    note = '',
    nowMs = Date.now()
  } = {}) {
    const username = normalizeUsername(rawUsername);
    if (!validateUsername(username)) {
      return { ok: false, error: 'ชื่อผู้ใช้ต้องเป็น a-z, 0-9, ., _, - ความยาว 3–32 ตัวอักษร' };
    }

    const users = loadUsers();
    if (users.some((u) => normalizeUsername(u.username) === username)) {
      return { ok: false, error: `มีชื่อผู้ใช้ "${username}" อยู่ในระบบแล้ว` };
    }

    const cleanRole = role === 'admin' ? 'admin' : 'member';
    const cleanPlan = plan === 'lifetime' ? 'lifetime' : 'months';
    let cleanMonths = null;
    let expiresAt = null;
    if (cleanPlan === 'months') {
      const m = Number(months);
      if (!Number.isInteger(m) || m < 1 || m > 120) {
        return { ok: false, error: 'จำนวนเดือนต้องอยู่ระหว่าง 1 ถึง 120 เดือน' };
      }
      cleanMonths = m;
      expiresAt = addCalendarMonths(nowMs, m);
    }

    const cleanMaxDev = Math.max(1, Math.min(10, Math.round(Number(maxDevices) || 1)));
    const plainPassword = String(rawPassword || '').trim() || generateRandomPassword();
    if (plainPassword.length < 4) {
      return { ok: false, error: 'รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร' };
    }

    const newUser = {
      id: 'usr_' + crypto.randomBytes(6).toString('hex'),
      username,
      displayName: String(displayName || '').trim() || username,
      role: cleanRole,
      enabled: true,
      plan: cleanPlan,
      months: cleanMonths,
      expiresAt,
      maxDevices: cleanMaxDev,
      note: String(note || '').trim(),
      passwordHash: hashPassword(plainPassword),
      createdAt: nowMs,
      lastLoginAt: null,
      lastLoginIp: ''
    };

    users.push(newUser);
    saveUsers(users);

    return {
      ok: true,
      plainPassword,
      user: computeUserMeta(newUser, loadSessions(nowMs), nowMs)
    };
  }

  function updateUser({
    id,
    displayName,
    enabled,
    role,
    plan,
    months,
    resetFromNow = false,
    maxDevices,
    note,
    newPassword,
    nowMs = Date.now()
  } = {}) {
    const users = loadUsers();
    const idx = users.findIndex((u) => u.id === id);
    if (idx < 0) return { ok: false, error: 'ไม่พบผู้ใช้ที่ต้องการแก้ไข' };

    const cur = Object.assign({}, users[idx]);
    let sessions = loadSessions(nowMs);
    let revokeAllSessions = false;

    if (displayName !== undefined) cur.displayName = String(displayName || '').trim() || cur.username;
    if (note !== undefined) cur.note = String(note || '').trim();
    if (role !== undefined) cur.role = role === 'admin' ? 'admin' : 'member';
    if (enabled !== undefined) {
      cur.enabled = Boolean(enabled);
      if (!cur.enabled) revokeAllSessions = true;
    }
    if (maxDevices !== undefined) {
      cur.maxDevices = Math.max(1, Math.min(10, Math.round(Number(maxDevices) || 1)));
    }
    if (plan !== undefined) {
      if (plan === 'lifetime') {
        cur.plan = 'lifetime';
        cur.months = null;
        cur.expiresAt = null;
      } else {
        const m = Number(months || cur.months || 1);
        if (!Number.isInteger(m) || m < 1 || m > 120) {
          return { ok: false, error: 'จำนวนเดือนต้องอยู่ระหว่าง 1 ถึง 120 เดือน' };
        }
        cur.plan = 'months';
        cur.months = m;
        const baseTime = resetFromNow
          ? nowMs
          : Math.max(nowMs, Number(cur.expiresAt) || nowMs);
        cur.expiresAt = addCalendarMonths(baseTime, m);
      }
    } else if (months !== undefined && cur.plan === 'months') {
      const m = Number(months);
      if (!Number.isInteger(m) || m < 1 || m > 120) {
        return { ok: false, error: 'จำนวนเดือนต้องอยู่ระหว่าง 1 ถึง 120 เดือน' };
      }
      cur.months = m;
      const baseTime = resetFromNow ? nowMs : Math.max(nowMs, Number(cur.expiresAt) || nowMs);
      cur.expiresAt = addCalendarMonths(baseTime, m);
    }

    let updatedPlainPassword = null;
    if (newPassword !== undefined && String(newPassword).trim()) {
      const np = String(newPassword).trim();
      if (np.length < 4) return { ok: false, error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร' };
      cur.passwordHash = hashPassword(np);
      updatedPlainPassword = np;
      revokeAllSessions = true;
    }

    if (revokeAllSessions) {
      sessions = sessions.filter((s) => s.userId !== cur.id);
    } else {
      const others = sessions.filter((s) => s.userId !== cur.id);
      const mine = sessions
        .filter((s) => s.userId === cur.id)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      while (mine.length > cur.maxDevices) mine.shift();
      sessions = [...others, ...mine];
    }

    users[idx] = cur;
    saveUsers(users);
    saveSessions(sessions);

    return {
      ok: true,
      plainPassword: updatedPlainPassword,
      user: computeUserMeta(cur, sessions, nowMs)
    };
  }

  function kickUserSessions(id) {
    const users = loadUsers();
    if (!users.some((u) => u.id === id)) {
      return { ok: false, error: 'ไม่พบบัญชีผู้ใช้' };
    }
    const sessions = loadSessions(Date.now());
    const kept = sessions.filter((s) => s.userId !== id);
    const kickedCount = sessions.length - kept.length;
    saveSessions(kept);
    return { ok: true, kickedCount };
  }

  function deleteUser(id, actorUserId) {
    if (id === actorUserId) {
      return { ok: false, error: 'ไม่สามารถลบบัญชีแอดมินที่กำลังใช้งานอยู่ได้' };
    }
    const users = loadUsers();
    const nextUsers = users.filter((u) => u.id !== id);
    if (nextUsers.length === users.length) {
      return { ok: false, error: 'ไม่พบบัญชีผู้ใช้ที่ต้องการลบ' };
    }
    saveUsers(nextUsers);
    const sessions = loadSessions(Date.now());
    saveSessions(sessions.filter((s) => s.userId !== id));
    return { ok: true };
  }

  function changeOwnPassword(userId, currentPassword, newPassword, currentToken = '') {
    const users = loadUsers();
    const idx = users.findIndex((u) => u.id === userId);
    if (idx < 0) return { ok: false, error: 'ไม่พบบัญชีผู้ใช้' };
    const user = users[idx];
    if (!verifyPassword(currentPassword, user.passwordHash)) {
      return { ok: false, error: 'รหัสผ่านเดิมไม่ถูกต้อง' };
    }
    const cleanNew = String(newPassword || '').trim();
    if (cleanNew.length < 4) {
      return { ok: false, error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร' };
    }
    users[idx] = Object.assign({}, user, { passwordHash: hashPassword(cleanNew) });
    saveUsers(users);

    // Keep current session active while revoking other stale sessions
    if (currentToken) {
      const keepHash = sha256Hex(currentToken);
      const sessions = loadSessions(Date.now());
      saveSessions(sessions.filter((s) => s.userId !== userId || s.tokenHash === keepHash));
    }
    return { ok: true };
  }

  const initInfo = init();

  return {
    SESSION_COOKIE_NAME,
    initInfo,
    getInitialAdminCredentials,
    authenticate,
    validateToken,
    logoutToken,
    listUsers,
    createUser,
    updateUser,
    kickUserSessions,
    deleteUser,
    changeOwnPassword
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  hashPassword,
  verifyPassword,
  generateRandomPassword,
  parseCookies,
  buildSessionCookie,
  createWebAuth
};
