'use strict';

const crypto = require('crypto');

const KEY_PREFIX = 'PND2';
const HWID_VERSION = 2;

function normalizeHwid(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
  if (/^PND-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(clean)) {
    return clean;
  }
  const hexOnly = clean.replace(/^PND/i, '').replace(/[^0-9A-F]/g, '');
  if (/^[0-9A-F]{16}$/.test(hexOnly)) {
    return `PND-${hexOnly.slice(0, 4)}-${hexOnly.slice(4, 8)}-${hexOnly.slice(8, 12)}-${hexOnly.slice(12, 16)}`;
  }
  return '';
}

function computeHwidFromParts({ machineGuid = '', boardProduct = '', cpuModel = '', arch = '', fallbackHost = '' } = {}) {
  const seed = [
    'PND-MOTO-HWID-V2',
    String(machineGuid || '').trim().toLowerCase(),
    String(boardProduct || '').trim().toLowerCase(),
    String(cpuModel || '').trim().toLowerCase(),
    String(arch || '').trim().toLowerCase(),
    machineGuid ? '' : String(fallbackHost || '').trim().toLowerCase()
  ].join('|');

  const digest = crypto.createHash('sha256').update(seed, 'utf8').digest('hex').toUpperCase();
  const h = digest.slice(0, 16);
  return `PND-${h.slice(0, 4)}-${h.slice(4, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}`;
}

function addCalendarMonths(startMs, months) {
  const m = Number(months);
  if (!Number.isInteger(m) || m < 1 || m > 120) {
    throw new Error('จำนวนเดือนต้องเป็นเลขจำนวนเต็มระหว่าง 1 ถึง 120 เดือน');
  }
  const d = new Date(Number(startMs) || Date.now());
  const origDay = d.getUTCDate();
  const targetYear = d.getUTCFullYear();
  const targetMonthZero = d.getUTCMonth() + m;
  const firstOfTarget = new Date(Date.UTC(targetYear, targetMonthZero, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
  const daysInTargetMonth = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate();
  firstOfTarget.setUTCDate(Math.min(origDay, daysInTargetMonth));
  return firstOfTarget.getTime();
}

function generateKeyPairPem() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
  });
  return { publicKeyPem: publicKey, privateKeyPem: privateKey };
}

function signLicensePayload({ hwid, customer = '', note = '', plan = 'months', months = 1, issuedAt = Date.now(), id = '' } = {}, privateKeyPem) {
  if (!privateKeyPem) {
    throw new Error('ไม่พบ Private Key สำหรับเซ็น License Key');
  }
  const normHwid = normalizeHwid(hwid);
  if (!normHwid) {
    throw new Error('รูปแบบ HWID ไม่ถูกต้อง (ต้องเป็น PND-XXXX-XXXX-XXXX-XXXX)');
  }
  const cleanPlan = plan === 'lifetime' ? 'lifetime' : 'months';
  const iat = Number.isFinite(Number(issuedAt)) ? Number(issuedAt) : Date.now();
  let exp = null;
  let validMonths = null;
  if (cleanPlan === 'months') {
    const mNum = Number(months);
    if (!Number.isInteger(mNum) || mNum < 1 || mNum > 120) {
      throw new Error('จำนวนเดือนต้องเป็นเลขจำนวนเต็มระหว่าง 1 ถึง 120 เดือน');
    }
    validMonths = mNum;
    exp = addCalendarMonths(iat, mNum);
  }

  const licId = String(id || '').trim() || ('LIC-' + crypto.randomBytes(4).toString('hex').toUpperCase());
  const payload = {
    v: HWID_VERSION,
    id: licId,
    hwid: normHwid,
    cust: String(customer || '').trim() || 'ลูกค้า ProNaluedon',
    note: String(note || '').trim(),
    plan: cleanPlan,
    months: validMonths,
    iat,
    exp
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = crypto.sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem).toString('base64url');
  return {
    key: `${KEY_PREFIX}.${payloadB64}.${sigB64}`,
    payload
  };
}

function verifyLicenseKey(keyString, expectedHwid, { publicKeyPem, nowMs = Date.now(), maxSeenTimeMs = 0 } = {}) {
  if (!publicKeyPem) {
    return { valid: false, reasonCode: 'missing_public_key', error: 'ไม่พบ Public Key สำหรับตรวจสอบ License' };
  }
  const clean = String(keyString || '').replace(/[\r\n\s]+/g, '').trim();
  if (!clean) {
    return { valid: false, reasonCode: 'empty', error: 'กรุณากรอกรหัส License Key ก่อนเข้าสู่ระบบ' };
  }

  const parts = clean.split('.');
  if (parts.length === 3 && parts[0] === 'PND1') {
    return {
      valid: false,
      reasonCode: 'legacy_key_revoked',
      error: 'คีย์รุ่นเก่า (PND1) ถูกยกเลิกหลังรีเซ็ตระบบ HWID ใหม่ใน v1.4.0 — กรุณาส่งรหัส HWID ใหม่ให้แอดมินเพื่อรับคีย์ใหม่'
    };
  }
  if (parts.length !== 3 || parts[0] !== KEY_PREFIX || !parts[1] || !parts[2]) {
    return { valid: false, reasonCode: 'malformed', error: `รูปแบบ License Key ไม่ถูกต้อง (ต้องขึ้นต้นด้วย ${KEY_PREFIX}.)` };
  }

  const [, payloadB64, sigB64] = parts;
  let sigValid = false;
  try {
    sigValid = crypto.verify(
      null,
      Buffer.from(payloadB64, 'utf8'),
      publicKeyPem,
      Buffer.from(sigB64, 'base64url')
    );
  } catch (_) {
    sigValid = false;
  }

  if (!sigValid) {
    return { valid: false, reasonCode: 'invalid_signature', error: 'รหัส License Key ไม่ถูกต้องหรือถูกแก้ไข' };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch (_) {
    return { valid: false, reasonCode: 'malformed_payload', error: 'ข้อมูลภายใน License Key เสียหาย' };
  }

  if (!payload || payload.v !== HWID_VERSION || !normalizeHwid(payload.hwid)) {
    return { valid: false, reasonCode: 'malformed_payload', error: 'โครงสร้างข้อมูล License Key ไม่รองรับหรือเป็นเวอร์ชันเก่า' };
  }

  if (expectedHwid) {
    const expHwid = normalizeHwid(expectedHwid);
    if (!expHwid || normalizeHwid(payload.hwid) !== expHwid) {
      return {
        valid: false,
        reasonCode: 'hwid_mismatch',
        error: 'คีย์นี้ผูกไว้กับเครื่องอื่น (HWID ไม่ตรงกับเครื่องนี้)',
        payload
      };
    }
  }

  const now = Number(nowMs) || Date.now();
  const maxSeen = Number(maxSeenTimeMs) || 0;
  if (maxSeen > 0 && now + 300000 < maxSeen) {
    return {
      valid: false,
      reasonCode: 'clock_tampered',
      error: 'ตรวจพบการปรับวันที่/เวลาเครื่องย้อนหลัง กรุณาตั้งเวลา Windows ให้ตรงปัจจุบัน',
      payload
    };
  }
  if (Number.isFinite(Number(payload.iat)) && now + 86400000 < Number(payload.iat)) {
    return {
      valid: false,
      reasonCode: 'clock_tampered',
      error: 'วันที่ของเครื่องคอมพิวเตอร์ต่ำกว่าวันที่ออกคีย์ กรุณาตั้งวันที่ Windows ให้ตรงปัจจุบัน',
      payload
    };
  }

  const isLifetime = payload.plan === 'lifetime' || payload.exp === null;
  if (isLifetime) {
    return {
      valid: true,
      isLifetime: true,
      status: 'active',
      daysRemaining: null,
      expiringSoon: false,
      payload
    };
  }

  const effectiveNow = Math.max(now, maxSeen);
  const msLeft = Number(payload.exp) - effectiveNow;
  if (!Number.isFinite(msLeft) || msLeft <= 0) {
    return {
      valid: false,
      reasonCode: 'expired',
      isLifetime: false,
      daysRemaining: 0,
      expiringSoon: false,
      error: 'License Key หมดอายุแล้ว — กรุณาติดต่อแอดมินเพื่อขอคีย์ต่ออายุ',
      payload
    };
  }

  const daysRemaining = Math.ceil(msLeft / 86400000);
  const expiringSoon = daysRemaining <= 7;
  return {
    valid: true,
    isLifetime: false,
    status: expiringSoon ? 'expiring_soon' : 'active',
    daysRemaining,
    expiringSoon,
    payload
  };
}

module.exports = {
  KEY_PREFIX,
  HWID_VERSION,
  normalizeHwid,
  computeHwidFromParts,
  addCalendarMonths,
  generateKeyPairPem,
  signLicensePayload,
  verifyLicenseKey
};
