'use strict';

const ONLINE_MS = 35 * 1000;  // <= 35s = Online (green)
const IDLE_MS = 95 * 1000;    // 35s..95s = Idle (amber), > 95s = Offline/pruned

const TAB_LABELS_TH = {
  dashboard: 'หน้าปัดดูค่าสด',
  logger: 'กราฟ Log & ตาราง 2D',
  dtc: 'สแกน/ลบโค้ด DTC',
  tune: 'เขียน / จูนไฟล์ ECU',
  ecui: 'ดูด / อัดกล่อง ECU',
  health: 'ตรวจสุขภาพเครื่องยนต์',
  garage: 'สมุดรถ My Garage',
  settings: 'ตั้งค่า & เชื่อมต่อสาย',
  download: 'ดาวน์โหลด .exe / iOS',
  admin: 'หน้าจัดการระบบ Admin'
};

function parseDeviceLabel(userAgent, platform) {
  if (platform === 'desktop') return 'Windows Desktop (.exe)';
  const ua = String(userAgent || '');
  let os = 'Web';
  if (/iPad/i.test(ua)) os = 'iPad';
  else if (/iPhone/i.test(ua)) os = 'iPhone';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';

  return browser ? `${os} • ${browser}` : os;
}

function getTabLabelTh(tabId) {
  const clean = String(tabId || '').trim().toLowerCase();
  return TAB_LABELS_TH[clean] || (clean ? clean : 'หน้าปัดดูค่าสด');
}

function createPresenceTracker({ onlineMs = ONLINE_MS, idleMs = IDLE_MS } = {}) {
  const entries = new Map(); // clientKey -> record

  function prune(nowMs = Date.now()) {
    for (const [key, rec] of entries.entries()) {
      if (nowMs - rec.lastSeenAt > idleMs) {
        entries.delete(key);
      }
    }
  }

  function heartbeat(payload = {}, { nowMs = Date.now() } = {}) {
    prune(nowMs);
    const platform = payload.platform === 'desktop' ? 'desktop' : 'web';
    const userId = String(payload.userId || '').trim();
    const hwid = String(payload.hwid || '').trim().toUpperCase();
    const sessionKey = String(payload.sessionKey || '').trim();

    let clientKey = '';
    if (platform === 'web') {
      if (!userId) return { ok: false, error: 'missing_user_id' };
      clientKey = `web:${userId}:${sessionKey || 'default'}`;
    } else {
      if (!hwid || !/^PND-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/.test(hwid)) {
        return { ok: false, error: 'invalid_hwid' };
      }
      clientKey = `desktop:${hwid}`;
    }

    const prev = entries.get(clientKey);
    const activeTab = String(payload.activeTab || (prev && prev.activeTab) || 'dashboard').slice(0, 32);
    const ecuStatusRaw = String(payload.ecuStatus || (prev && prev.ecuStatus) || 'idle').toLowerCase();
    const ecuStatus = (ecuStatusRaw === 'connected' || ecuStatusRaw === 'sim') ? ecuStatusRaw : 'idle';

    const rec = {
      clientKey,
      platform,
      userId: platform === 'web' ? userId : '',
      username: String(payload.username || (prev && prev.username) || (platform === 'desktop' ? hwid : '')).slice(0, 64),
      displayName: String(payload.displayName || (prev && prev.displayName) || '').slice(0, 80),
      role: payload.role === 'admin' ? 'admin' : 'member',
      hwid: platform === 'desktop' ? hwid : '',
      appVersion: String(payload.appVersion || (prev && prev.appVersion) || '').slice(0, 24),
      activeTab,
      tabLabelTh: getTabLabelTh(activeTab),
      ecuStatus,
      ecuModel: String(payload.ecuModel || (ecuStatus === 'connected' && prev ? prev.ecuModel : '') || '').slice(0, 80),
      ecuPartCode: String(payload.ecuPartCode || (ecuStatus === 'connected' && prev ? prev.ecuPartCode : '') || '').slice(0, 40),
      ip: String(payload.ip || (prev && prev.ip) || '').slice(0, 64),
      userAgent: String(payload.userAgent || (prev && prev.userAgent) || '').slice(0, 180),
      deviceLabel: parseDeviceLabel(payload.userAgent || (prev && prev.userAgent) || '', platform),
      connectedAt: prev ? prev.connectedAt : nowMs,
      lastSeenAt: nowMs
    };

    entries.set(clientKey, rec);
    return { ok: true, clientKey, record: rec };
  }

  function removeClient(clientKey) {
    if (!clientKey) return false;
    return entries.delete(String(clientKey));
  }

  function removeByUserId(userId) {
    const uid = String(userId || '').trim();
    if (!uid) return 0;
    let removed = 0;
    for (const [key, rec] of entries.entries()) {
      if (rec.userId === uid) {
        entries.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  function listOnline({ nowMs = Date.now(), hwidKeys = [] } = {}) {
    prune(nowMs);
    const keyByHwid = new Map();
    if (Array.isArray(hwidKeys)) {
      for (const k of hwidKeys) {
        if (k && k.hwid) {
          const norm = String(k.hwid).trim().toUpperCase();
          if (!keyByHwid.has(norm)) keyByHwid.set(norm, k);
        }
      }
    }

    const clients = [];
    const byUserId = {};
    let webCount = 0;
    let desktopCount = 0;
    let ecuConnectedCount = 0;
    let activeOnlineCount = 0;

    for (const rec of entries.values()) {
      const ageMs = Math.max(0, nowMs - rec.lastSeenAt);
      const presenceState = ageMs <= onlineMs ? 'online' : 'idle';
      if (presenceState === 'online') activeOnlineCount += 1;
      if (rec.platform === 'web') webCount += 1;
      else desktopCount += 1;
      if (rec.ecuStatus === 'connected') ecuConnectedCount += 1;

      let resolvedName = rec.displayName || rec.username;
      let planLabel = '';
      if (rec.platform === 'desktop' && rec.hwid && keyByHwid.has(rec.hwid)) {
        const matchedKey = keyByHwid.get(rec.hwid);
        if (matchedKey.customer) resolvedName = matchedKey.customer;
        planLabel = matchedKey.isLifetime ? '★ ถาวร' : `${matchedKey.months || '-'} เดือน`;
      }

      const item = Object.assign({}, rec, {
        displayName: resolvedName || (rec.platform === 'desktop' ? rec.hwid : rec.username),
        planLabel,
        presenceState,
        ageSec: Math.floor(ageMs / 1000),
        durationSec: Math.floor(Math.max(0, nowMs - rec.connectedAt) / 1000)
      });
      clients.push(item);

      if (rec.userId) {
        const cur = byUserId[rec.userId];
        if (!cur || (cur.presenceState !== 'online' && presenceState === 'online') || rec.lastSeenAt > cur.lastSeenAt) {
          byUserId[rec.userId] = {
            presenceState,
            platform: rec.platform,
            activeTab: rec.activeTab,
            tabLabelTh: rec.tabLabelTh,
            ecuStatus: rec.ecuStatus,
            ecuModel: rec.ecuModel,
            ecuPartCode: rec.ecuPartCode,
            deviceLabel: rec.deviceLabel,
            ageSec: item.ageSec,
            lastSeenAt: rec.lastSeenAt
          };
        }
      }
    }

    // Sort: online first, then ECU connected, then most recently seen
    clients.sort((a, b) => {
      if (a.presenceState !== b.presenceState) return a.presenceState === 'online' ? -1 : 1;
      if ((a.ecuStatus === 'connected') !== (b.ecuStatus === 'connected')) {
        return a.ecuStatus === 'connected' ? -1 : 1;
      }
      return b.lastSeenAt - a.lastSeenAt;
    });

    return {
      ok: true,
      serverTime: nowMs,
      totalCount: clients.length,
      onlineCount: activeOnlineCount,
      idleCount: clients.length - activeOnlineCount,
      webCount,
      desktopCount,
      ecuConnectedCount,
      clients,
      byUserId
    };
  }

  return {
    heartbeat,
    removeClient,
    removeByUserId,
    listOnline
  };
}

module.exports = {
  createPresenceTracker,
  parseDeviceLabel,
  getTabLabelTh,
  TAB_LABELS_TH
};
