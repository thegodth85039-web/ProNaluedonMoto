const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const ReleaseConfig = require('../core/releaseConfig');

let electronAutoUpdater = null;
try {
  ({ autoUpdater: electronAutoUpdater } = require('electron-updater'));
} catch (_) {
  electronAutoUpdater = null;
}

const state = {
  currentVersion: ReleaseConfig.APP_VERSION,
  isPackaged: false,
  githubConfigured: ReleaseConfig.isGithubConfigured(),
  githubReleasesUrl: ReleaseConfig.getGithubReleasesPageUrl(),
  customServerUrl: '',
  customDownloadUrl: '',
  recommendUpdate: false,
  phase: 'idle', // 'idle' | 'dev' | 'unconfigured' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
  availableVersion: '',
  releaseNotes: '',
  percent: 0,
  transferred: 0,
  total: 0,
  bytesPerSecond: 0,
  message: 'พร้อมตรวจสอบการอัปเดต',
  error: null,
  checkedAt: null,
  changelogs: ReleaseConfig.CHANGELOGS || []
};

let getMainWinFn = () => null;
let wired = false;
let prefsPath = '';

function compareSemver(a, b) {
  const parse = (v) => String(v || '0.0.0').replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function normalizeServerUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\/[a-zA-Z0-9._-]+(:\d+)?(\/.*)?$/i.test(trimmed)) return null;
  return trimmed;
}

function loadUpdatePrefs() {
  if (!prefsPath || !fs.existsSync(prefsPath)) return {};
  try {
    return JSON.parse(fs.readFileSync(prefsPath, 'utf8')) || {};
  } catch (_) {
    return {};
  }
}

function saveUpdatePrefs(obj) {
  if (!prefsPath) return false;
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    fs.writeFileSync(prefsPath, JSON.stringify(obj || {}, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function broadcastState() {
  const win = typeof getMainWinFn === 'function' ? getMainWinFn() : null;
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send('updater:status', getUpdateState());
  }
}

function normalizeNotes(notes) {
  if (!notes) return '';
  if (typeof notes === 'string') return notes.replace(/<[^>]+>/g, '').trim();
  if (Array.isArray(notes)) {
    return notes.map((n) => (n && n.note ? String(n.note) : String(n || ''))).join('\n').replace(/<[^>]+>/g, '').trim();
  }
  return '';
}

function formatUpdaterError(err) {
  const raw = err && err.message ? String(err.message) : String(err || 'เกิดข้อผิดพลาดระหว่างอัปเดต');
  if (/Cannot find latest\.yml|latest\.yml.*404/i.test(raw)) {
    return 'ไม่พบไฟล์ latest.yml ใน GitHub Release ล่าสุด (ผู้พัฒนาอาจกำลังอัปโหลดไฟล์อัปเดต กรุณาลองใหม่อีกครั้งในภายหลัง)';
  }
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET/i.test(raw)) {
    return 'ไม่สามารถเชื่อมต่ออินเทอร์เน็ตหรือเซิร์ฟเวอร์ GitHub ได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองใหม่';
  }
  if (/HttpError:\s*403|rate limit/i.test(raw)) {
    return 'เซิร์ฟเวอร์ GitHub จำกัดจำนวนคำขอชั่วคราว (HTTP 403) กรุณารอสักครู่แล้วลองใหม่';
  }
  // Strip verbose HTTP headers and stack traces from electron-updater HttpError strings
  const firstLine = raw.split(/\r?\n/)[0].replace(/\s+Headers:\s*\{[\s\S]*$/i, '').trim();
  return firstLine.length > 220 ? `${firstLine.slice(0, 217)}...` : firstLine;
}

function setState(patch) {
  Object.assign(state, patch || {});
  broadcastState();
}

function getUpdateState() {
  return Object.assign({}, state);
}

function fetchJsonUrl(targetUrl, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const client = targetUrl.startsWith('https://') ? https : http;
    const req = client.get(targetUrl, { timeout: timeoutMs }, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 1024 * 1024) req.destroy();
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy(new Error('หมดเวลาการเชื่อมต่อเซิร์ฟเวอร์อัปเดต'));
    });
    req.on('error', reject);
  });
}

function wireAutoUpdaterEvents() {
  if (wired || !electronAutoUpdater) return;
  wired = true;

  electronAutoUpdater.autoDownload = false;
  electronAutoUpdater.autoInstallOnAppQuit = true;

  electronAutoUpdater.on('checking-for-update', () => {
    setState({
      phase: 'checking',
      error: null,
      message: 'กำลังตรวจสอบเวอร์ชันใหม่จาก GitHub Releases...'
    });
  });

  electronAutoUpdater.on('update-available', (info) => {
    const ver = (info && info.version) ? String(info.version) : '';
    setState({
      phase: 'available',
      availableVersion: ver,
      recommendUpdate: true,
      releaseNotes: normalizeNotes(info && info.releaseNotes),
      percent: 0,
      error: null,
      checkedAt: Date.now(),
      message: `แนะนำให้อัปเดตเป็น v${ver} — กด "ดาวน์โหลดอัปเดต" ได้เลย`
    });
  });

  electronAutoUpdater.on('update-not-available', () => {
    setState({
      phase: 'not-available',
      availableVersion: '',
      recommendUpdate: false,
      percent: 0,
      error: null,
      checkedAt: Date.now(),
      message: `คุณกำลังใช้งานเวอร์ชันล่าสุดแล้ว (v${state.currentVersion})`
    });
  });

  electronAutoUpdater.on('download-progress', (p) => {
    const pct = p && Number.isFinite(p.percent) ? Math.round(p.percent * 10) / 10 : 0;
    setState({
      phase: 'downloading',
      percent: pct,
      transferred: (p && p.transferred) || 0,
      total: (p && p.total) || 0,
      bytesPerSecond: (p && p.bytesPerSecond) || 0,
      error: null,
      message: `กำลังดาวน์โหลดอัปเดต v${state.availableVersion || ''} (${pct}%)...`
    });
  });

  electronAutoUpdater.on('update-downloaded', (info) => {
    const ver = (info && info.version) ? String(info.version) : state.availableVersion;
    setState({
      phase: 'downloaded',
      availableVersion: ver,
      recommendUpdate: true,
      percent: 100,
      error: null,
      message: `ดาวน์โหลด v${ver} เสร็จสมบูรณ์! กด "รีสตาร์ตเพื่อติดตั้ง" เพื่ออัปเดตทันที`
    });
  });

  electronAutoUpdater.on('error', (err) => {
    const msg = formatUpdaterError(err);
    setState({
      phase: 'error',
      error: msg,
      checkedAt: Date.now(),
      message: `ตรวจหา/โหลดอัปเดตไม่สำเร็จ: ${msg}`
    });
  });
}

function initAutoUpdater(appObj, getMainWindow, userDataDir = '') {
  getMainWinFn = typeof getMainWindow === 'function' ? getMainWindow : () => null;
  if (userDataDir) {
    prefsPath = path.join(userDataDir, 'update-prefs.json');
  } else if (appObj && typeof appObj.getPath === 'function') {
    try {
      prefsPath = path.join(appObj.getPath('userData'), 'update-prefs.json');
    } catch (_) {}
  }

  const prefs = loadUpdatePrefs();
  const currentVersion = appObj && typeof appObj.getVersion === 'function'
    ? String(appObj.getVersion())
    : ReleaseConfig.APP_VERSION;
  const isPackaged = Boolean(appObj && appObj.isPackaged);
  const githubConfigured = ReleaseConfig.isGithubConfigured();

  state.currentVersion = currentVersion;
  state.isPackaged = isPackaged;
  state.githubConfigured = githubConfigured;
  state.githubReleasesUrl = ReleaseConfig.getGithubReleasesPageUrl();
  state.customServerUrl = prefs.customServerUrl || '';
  state.customDownloadUrl = '';
  state.availableVersion = '';
  state.recommendUpdate = false;
  state.percent = 0;
  state.error = null;
  state.changelogs = ReleaseConfig.CHANGELOGS || [];

  if (state.customServerUrl) {
    setState({
      phase: 'idle',
      message: `เวอร์ชันปัจจุบัน v${currentVersion} — พร้อมตรวจอัปเดตจาก ${state.customServerUrl}`
    });
    const timer = setTimeout(() => { checkForUpdates().catch(() => {}); }, 4500);
    if (typeof timer.unref === 'function') timer.unref();
    return getUpdateState();
  }

  if (!isPackaged) {
    setState({
      phase: 'dev',
      message: `โหมดพัฒนา (v${currentVersion}) — ระบบอัปเดตอัตโนมัติพร้อมใช้เมื่อแพ็ก .exe หรือระบุ URL เซิร์ฟเวอร์อัปเดต`
    });
    return getUpdateState();
  }

  if (!githubConfigured) {
    setState({
      phase: 'unconfigured',
      message: 'ยังไม่ได้ตั้งค่า GitHub Releases หรือ URL เซิร์ฟเวอร์อัปเดต (สามารถใส่ URL เซิร์ฟเวอร์ของคุณในศูนย์อัปเดตได้)'
    });
    return getUpdateState();
  }

  if (!electronAutoUpdater) {
    setState({
      phase: 'error',
      error: 'ไม่พบโมดูล electron-updater',
      message: 'ไม่พบโมดูล electron-updater สำหรับตรวจอัปเดต'
    });
    return getUpdateState();
  }

  wireAutoUpdaterEvents();
  setState({
    phase: 'idle',
    message: `เวอร์ชันปัจจุบัน v${currentVersion} — เตรียมตรวจหาอัปเดตอัตโนมัติ...`
  });

  const timer = setTimeout(() => {
    checkForUpdates().catch(() => {});
  }, 5000);
  if (typeof timer.unref === 'function') timer.unref();

  return getUpdateState();
}

function setUpdateServerUrl(rawUrl) {
  const norm = normalizeServerUrl(rawUrl);
  if (norm === null) {
    return { ok: false, error: 'รูปแบบ URL ไม่ถูกต้อง (ต้องขึ้นต้นด้วย http:// หรือ https://)' };
  }
  const prefs = loadUpdatePrefs();
  prefs.customServerUrl = norm;
  saveUpdatePrefs(prefs);
  setState({
    customServerUrl: norm,
    customDownloadUrl: '',
    error: null,
    message: norm ? `ตั้งค่าเซิร์ฟเวอร์อัปเดตเป็น ${norm} แล้ว` : 'ล้าง URL เซิร์ฟเวอร์อัปเดตกำหนดเองแล้ว'
  });
  return { ok: true, state: getUpdateState() };
}

async function checkForUpdates() {
  // Priority 1: Check custom update server URL if configured
  if (state.customServerUrl) {
    setState({
      phase: 'checking',
      error: null,
      message: `กำลังตรวจสอบเวอร์ชันล่าสุดจาก ${state.customServerUrl}...`
    });
    try {
      const info = await fetchJsonUrl(`${state.customServerUrl}/api/release-info`);
      const latestVer = String((info && info.local && info.local.version) || (info && info.appVersion) || state.currentVersion);
      const cmp = compareSemver(latestVer, state.currentVersion);
      const dlRel = (info && info.local && info.local.available && info.local.downloadUrl) ? info.local.downloadUrl : '';
      const dlFull = dlRel ? `${state.customServerUrl}${dlRel}` : '';

      if (cmp > 0) {
        setState({
          phase: 'available',
          availableVersion: latestVer,
          recommendUpdate: true,
          customDownloadUrl: dlFull,
          checkedAt: Date.now(),
          message: `แนะนำให้อัปเดต! พบเวอร์ชันใหม่ v${latestVer} (คุณใช้ v${state.currentVersion})`
        });
      } else {
        setState({
          phase: 'not-available',
          availableVersion: latestVer,
          recommendUpdate: false,
          customDownloadUrl: dlFull,
          checkedAt: Date.now(),
          message: `คุณกำลังใช้งานเวอร์ชันล่าสุดแล้ว (v${state.currentVersion})`
        });
      }
      return { ok: true, state: getUpdateState() };
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      setState({
        phase: 'error',
        error: msg,
        checkedAt: Date.now(),
        message: `เช็กอัปเดตจาก ${state.customServerUrl} ไม่สำเร็จ: ${msg}`
      });
      return { ok: false, state: getUpdateState(), error: msg };
    }
  }

  if (!state.isPackaged) {
    setState({
      phase: 'dev',
      message: `กำลังรันจากโค้ดพัฒนา (v${state.currentVersion}) — สามารถใส่ URL เซิร์ฟเวอร์ด้านล่างเพื่อทดสอบเช็กเวอร์ชันได้`
    });
    return { ok: false, state: getUpdateState(), message: state.message };
  }
  if (!state.githubConfigured) {
    setState({
      phase: 'unconfigured',
      message: 'ยังไม่ได้ตั้งค่า GitHub Repo — แนะนำใส่ URL เซิร์ฟเวอร์ของคุณในช่องด้านล่างเพื่อตรวจอัปเดต'
    });
    return { ok: false, state: getUpdateState(), message: state.message };
  }
  if (!electronAutoUpdater) {
    return { ok: false, state: getUpdateState(), message: 'ไม่พบโมดูล electron-updater' };
  }

  try {
    wireAutoUpdaterEvents();
    await electronAutoUpdater.checkForUpdates();
    return { ok: true, state: getUpdateState() };
  } catch (err) {
    const msg = formatUpdaterError(err);
    setState({ phase: 'error', error: msg, message: `ตรวจหาอัปเดตไม่สำเร็จ: ${msg}` });
    return { ok: false, state: getUpdateState(), error: msg };
  }
}

async function downloadUpdate() {
  if (!state.isPackaged || !state.githubConfigured || !electronAutoUpdater) {
    return { ok: false, state: getUpdateState(), message: state.message };
  }
  try {
    setState({
      phase: 'downloading',
      percent: 0,
      error: null,
      message: `กำลังเริ่มดาวน์โหลดเวอร์ชัน v${state.availableVersion || ''}...`
    });
    await electronAutoUpdater.downloadUpdate();
    return { ok: true, state: getUpdateState() };
  } catch (err) {
    const msg = formatUpdaterError(err);
    setState({ phase: 'error', error: msg, message: `ดาวน์โหลดอัปเดตไม่สำเร็จ: ${msg}` });
    return { ok: false, state: getUpdateState(), error: msg };
  }
}

function quitAndInstall() {
  if (!state.isPackaged || !electronAutoUpdater || state.phase !== 'downloaded') {
    return { ok: false, error: 'ยังไม่มีแพ็กเกจอัปเดตที่ดาวน์โหลดเสร็จพร้อมติดตั้ง' };
  }
  setImmediate(() => {
    electronAutoUpdater.quitAndInstall(false, true);
  });
  return { ok: true };
}

module.exports = {
  compareSemver,
  formatUpdaterError,
  initAutoUpdater,
  getUpdateState,
  setUpdateServerUrl,
  checkForUpdates,
  downloadUpdate,
  quitAndInstall
};
