'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const LicenseCrypto = require('../core/licenseCrypto');

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return parsed !== null && parsed !== undefined ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

function writeJsonFile(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function createAdminExtras({
  privateKeyPath,
  keysHistoryPath,
  announcementsPath
}) {
  const privPath = path.resolve(privateKeyPath);
  const histPath = path.resolve(keysHistoryPath);
  const annPath = path.resolve(announcementsPath);

  function isPrivateKeyReady() {
    return fs.existsSync(privPath);
  }

  function loadKeysHistory() {
    const arr = readJsonFile(histPath, []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveKeysHistory(list) {
    writeJsonFile(histPath, Array.isArray(list) ? list : []);
  }

  function listHwidKeys() {
    const now = Date.now();
    const list = loadKeysHistory().map((item) => {
      const isLifetime = item.plan === 'lifetime' || !item.expiresAt;
      const expired = !isLifetime && now > Number(item.expiresAt);
      const daysRemaining = isLifetime
        ? null
        : Math.max(0, Math.ceil((Number(item.expiresAt) - now) / 86400000));
      return Object.assign({}, item, {
        isLifetime,
        expired,
        daysRemaining
      });
    });
    return {
      ok: true,
      privateKeyReady: isPrivateKeyReady(),
      keys: list
    };
  }

  function generateHwidKey({ hwid = '', customer = '', plan = 'months', months = 1, note = '', createdBy = 'admin' } = {}) {
    if (!isPrivateKeyReady()) {
      return { ok: false, error: 'ไม่พบไฟล์กุญแจส่วนตัว private-keys/license-private.pem บนเครื่องเซิร์ฟเวอร์' };
    }
    const normHwid = LicenseCrypto.normalizeHwid(hwid);
    if (!normHwid || normHwid.length < 8) {
      return { ok: false, error: 'กรุณาระบุรหัสเครื่อง HWID ที่ถูกต้อง (เช่น PND-9729-4012-341D-CEB0)' };
    }
    const cleanCustomer = String(customer || '').trim() || 'ลูกค้า';
    const isLifetime = String(plan || '').toLowerCase() === 'lifetime';
    const monthNum = isLifetime ? 0 : Math.max(1, Math.min(120, Math.round(Number(months) || 1)));

    try {
      const privPem = fs.readFileSync(privPath, 'utf8');
      const signed = LicenseCrypto.signLicensePayload({
        hwid: normHwid,
        customer: cleanCustomer,
        plan: isLifetime ? 'lifetime' : 'months',
        months: monthNum
      }, privPem);

      const record = {
        id: `key_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        hwid: signed.payload.hwid,
        customer: cleanCustomer,
        plan: isLifetime ? 'lifetime' : 'months',
        months: isLifetime ? 0 : monthNum,
        issuedAt: signed.payload.iat,
        expiresAt: signed.payload.exp || null,
        note: String(note || '').trim().slice(0, 200),
        key: signed.key,
        createdBy: String(createdBy || 'admin')
      };

      const history = loadKeysHistory();
      history.unshift(record);
      if (history.length > 500) history.length = 500;
      saveKeysHistory(history);

      return {
        ok: true,
        record: Object.assign({}, record, {
          isLifetime,
          expired: false,
          daysRemaining: isLifetime ? null : Math.max(0, Math.ceil((record.expiresAt - Date.now()) / 86400000))
        })
      };
    } catch (err) {
      return { ok: false, error: `สร้างคีย์ไม่สำเร็จ: ${err.message}` };
    }
  }

  function deleteHwidKey(id) {
    const targetId = String(id || '').trim();
    if (!targetId) return { ok: false, error: 'ไม่ได้ระบุรหัสประวัติคีย์' };
    const history = loadKeysHistory();
    const next = history.filter((k) => k.id !== targetId);
    if (next.length === history.length) return { ok: false, error: 'ไม่พบประวัติคีย์ที่ต้องการลบ' };
    saveKeysHistory(next);
    return { ok: true };
  }

  // ---------- Announcements / Broadcasts ----------
  function loadAnnouncements() {
    const arr = readJsonFile(annPath, []);
    return Array.isArray(arr) ? arr : [];
  }

  function saveAnnouncements(list) {
    writeJsonFile(annPath, Array.isArray(list) ? list : []);
  }

  function listAnnouncements() {
    const now = Date.now();
    const items = loadAnnouncements().map((a) => Object.assign({}, a, {
      expired: Boolean(a.expiresAt && now > Number(a.expiresAt))
    }));
    return { ok: true, announcements: items };
  }

  function createAnnouncement({
    title = '',
    message = '',
    level = 'info', // 'info' | 'important' | 'urgent'
    targetType = 'all', // 'all' | 'web' | 'desktop' | 'user' | 'hwid'
    targetValue = '',
    linkUrl = '',
    expiresHours = 0,
    createdBy = 'admin'
  } = {}) {
    const cleanTitle = String(title || '').trim();
    const cleanMsg = String(message || '').trim();
    if (!cleanTitle || !cleanMsg) {
      return { ok: false, error: 'กรุณาระบุหัวข้อและข้อความแจ้งเตือน' };
    }

    const validLevels = new Set(['info', 'important', 'urgent']);
    const normLevel = validLevels.has(String(level).toLowerCase()) ? String(level).toLowerCase() : 'info';
    const validTargets = new Set(['all', 'web', 'desktop', 'user', 'hwid']);
    const normTarget = validTargets.has(String(targetType).toLowerCase()) ? String(targetType).toLowerCase() : 'all';

    let cleanTargetVal = String(targetValue || '').trim();
    if (normTarget === 'user' && !cleanTargetVal) {
      return { ok: false, error: 'กรุณาระบุชื่อผู้ใช้เว็บเป้าหมาย' };
    }
    if (normTarget === 'hwid') {
      cleanTargetVal = LicenseCrypto.normalizeHwid(cleanTargetVal);
      if (!cleanTargetVal || cleanTargetVal.length < 8) {
        return { ok: false, error: 'กรุณาระบุรหัสเครื่อง HWID เป้าหมายให้ถูกต้อง' };
      }
    }

    let cleanLink = String(linkUrl || '').trim();
    if (cleanLink && !/^https?:\/\//i.test(cleanLink)) {
      cleanLink = '';
    }

    const now = Date.now();
    const hrs = Number(expiresHours) || 0;
    const expiresAt = hrs > 0 ? now + Math.round(hrs * 3600000) : null;

    const item = {
      id: `ann_${now}_${crypto.randomBytes(3).toString('hex')}`,
      title: cleanTitle.slice(0, 120),
      message: cleanMsg.slice(0, 1000),
      level: normLevel,
      targetType: normTarget,
      targetValue: (normTarget === 'user' || normTarget === 'hwid') ? cleanTargetVal : '',
      linkUrl: cleanLink.slice(0, 300),
      active: true,
      createdAt: now,
      expiresAt,
      createdBy: String(createdBy || 'admin')
    };

    const list = loadAnnouncements();
    list.unshift(item);
    if (list.length > 100) list.length = 100;
    saveAnnouncements(list);

    return { ok: true, announcement: item };
  }

  function toggleAnnouncement(id, active) {
    const targetId = String(id || '').trim();
    const list = loadAnnouncements();
    const found = list.find((a) => a.id === targetId);
    if (!found) return { ok: false, error: 'ไม่พบประกาศแจ้งเตือนนี้' };
    found.active = active !== undefined ? Boolean(active) : !found.active;
    saveAnnouncements(list);
    return { ok: true, announcement: found };
  }

  function deleteAnnouncement(id) {
    const targetId = String(id || '').trim();
    const list = loadAnnouncements();
    const next = list.filter((a) => a.id !== targetId);
    if (next.length === list.length) return { ok: false, error: 'ไม่พบประกาศที่ต้องการลบ' };
    saveAnnouncements(next);
    return { ok: true };
  }

  function getActiveAnnouncementsForClient({ platform = 'web', username = '', hwid = '' } = {}) {
    const now = Date.now();
    const normPlatform = String(platform || 'web').toLowerCase() === 'desktop' ? 'desktop' : 'web';
    const normUser = String(username || '').trim().toLowerCase();
    const normHwid = hwid ? LicenseCrypto.normalizeHwid(hwid) : '';

    const matched = loadAnnouncements().filter((a) => {
      if (!a || !a.active) return false;
      if (a.expiresAt && now > Number(a.expiresAt)) return false;
      if (a.targetType === 'all') return true;
      if (a.targetType === 'web') return normPlatform === 'web';
      if (a.targetType === 'desktop') return normPlatform === 'desktop';
      if (a.targetType === 'user') {
        return Boolean(normUser && String(a.targetValue || '').trim().toLowerCase() === normUser);
      }
      if (a.targetType === 'hwid') {
        return Boolean(normHwid && LicenseCrypto.normalizeHwid(a.targetValue || '') === normHwid);
      }
      return false;
    });

    return {
      ok: true,
      serverTime: now,
      announcements: matched.map((a) => ({
        id: a.id,
        title: a.title,
        message: a.message,
        level: a.level,
        targetType: a.targetType,
        linkUrl: a.linkUrl || '',
        createdAt: a.createdAt,
        expiresAt: a.expiresAt || null
      }))
    };
  }

  return {
    isPrivateKeyReady,
    listHwidKeys,
    generateHwidKey,
    deleteHwidKey,
    listAnnouncements,
    createAnnouncement,
    toggleAnnouncement,
    deleteAnnouncement,
    getActiveAnnouncementsForClient
  };
}

module.exports = {
  createAdminExtras
};
