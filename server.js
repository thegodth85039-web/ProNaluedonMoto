const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const os = require('os');
const { execFile } = require('child_process');
const ReleaseConfig = require('./src/core/releaseConfig');
const WebAuth = require('./src/server/webAuth');
const EcmLibrary = require('./src/server/ecmLibrary');
const AdminExtras = require('./src/server/adminExtras');
const PresenceTracker = require('./src/server/presenceTracker');
let FtdiFlasher = null;
try {
  FtdiFlasher = require('./src/main/ftdiFlasher');
} catch (_) {
  FtdiFlasher = null;
}

let koffi = null;
let PassThruMsg = null;
try {
  koffi = require('koffi');
  PassThruMsg = koffi.struct('PASSTHRU_MSG', {
    ProtocolID: 'uint32',
    RxStatus: 'uint32',
    TxFlags: 'uint32',
    Timestamp: 'uint32',
    DataSize: 'uint32',
    ExtraDataIndex: 'uint32',
    Data: koffi.array('uint8', 4128)
  });
} catch (_) {
  koffi = null;
  PassThruMsg = null;
}

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = path.resolve(__dirname);
const GARAGE_PATH = path.join(ROOT_DIR, 'data', 'garage.json');
const RELEASE_DIR = path.join(ROOT_DIR, 'release');
const UI_ALLOWED_DIR = path.join(ROOT_DIR, 'src', 'ui') + path.sep;
const CORE_ALLOWED_DIR = path.join(ROOT_DIR, 'src', 'core') + path.sep;
const webAuth = WebAuth.createWebAuth({ dataDir: path.join(ROOT_DIR, 'private-keys') });
const ecmLibrary = EcmLibrary.createEcmLibrary({ libraryDir: path.join(ROOT_DIR, 'data', 'ecm-library') });
const adminExtras = AdminExtras.createAdminExtras({
  privateKeyPath: path.join(ROOT_DIR, 'private-keys', 'license-private.pem'),
  keysHistoryPath: path.join(ROOT_DIR, 'private-keys', 'hwid-keys.json'),
  announcementsPath: path.join(ROOT_DIR, 'data', 'announcements.json')
});
const presenceTracker = PresenceTracker.createPresenceTracker();

function findLatestReleaseArtifact(rx) {
  try {
    if (!fs.existsSync(RELEASE_DIR)) return { available: false };
    const entries = fs.readdirSync(RELEASE_DIR, { withFileTypes: true });
    let best = null;
    for (const ent of entries) {
      if (!ent.isFile()) continue;
      const m = ent.name.match(rx);
      if (!m) continue;
      const fullPath = path.join(RELEASE_DIR, ent.name);
      const stat = fs.statSync(fullPath);
      if (!best || stat.mtimeMs > best.mtimeMs) {
        best = {
          available: true,
          fileName: ent.name,
          version: m[1],
          sizeBytes: stat.size,
          sizeMb: Math.round((stat.size / (1024 * 1024)) * 10) / 10,
          mtimeMs: stat.mtimeMs,
          mtimeIso: new Date(stat.mtimeMs).toISOString(),
          downloadUrl: `/downloads/${encodeURIComponent(ent.name)}`
        };
      }
    }
    return best || { available: false };
  } catch (_) {
    return { available: false };
  }
}

function getLatestLocalInstaller() {
  return findLatestReleaseArtifact(/^ProNaluedon-Moto-Setup-([0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.]+)?)\.exe$/i);
}

function getLatestLocalIosIpa() {
  return findLatestReleaseArtifact(/^ProNaluedon-Moto-iOS-([a-zA-Z0-9._-]+)\.ipa$/i);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

let wifiSocket = null;
let wifiRxBuffer = '';
let j2534State = {
  connected: false,
  lib: null,
  deviceId: null,
  channelId: null,
  filterId: null,
  driverName: '',
  firmwareVersion: '',
  dllVersion: '',
  apiVersion: '',
  protocol: '',
  funcs: null
};

function sendJson(res, status, obj, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  }, extraHeaders));
  res.end(body);
}

function isHttpsReq(req) {
  const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return fwdProto === 'https' || Boolean(req.socket && req.socket.encrypted);
}

function getClientIp(req) {
  const raw = req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || (req.socket && req.socket.remoteAddress) || 'unknown';
  return String(raw).split(',')[0].trim();
}

function getReqSessionToken(req) {
  const cookies = WebAuth.parseCookies(req.headers.cookie);
  return cookies[WebAuth.SESSION_COOKIE_NAME] || '';
}

function getReqSession(req) {
  return webAuth.validateToken(getReqSessionToken(req));
}

function serveStaticFile(res, fullPath) {
  fs.readFile(fullPath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store, must-revalidate'
    });
    res.end(content);
  });
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 8 * 1024 * 1024) req.destroy();
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (_) {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function listSerialPorts() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const psCmd = `Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | Select-Object Name, Manufacturer | ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-Command', psCmd], { timeout: 6000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) return resolve([]);
      try {
        const parsed = JSON.parse(stdout.trim());
        const items = Array.isArray(parsed) ? parsed : [parsed];
        const ports = items.map((item) => {
          const name = String(item.Name || '');
          const m = name.match(/\((COM\d+)\)/i);
          return {
            comPort: m ? m[1].toUpperCase() : '',
            description: name,
            manufacturer: item.Manufacturer || ''
          };
        }).filter((p) => p.comPort);
        resolve(ports);
      } catch (_) {
        resolve([]);
      }
    });
  });
}

let serverWifiPending = null;
function settleServerWifiPending(result) {
  if (!serverWifiPending) return;
  const p = serverWifiPending;
  serverWifiPending = null;
  clearTimeout(p.timer);
  p.resolve(result);
}

function elmWifiConnect({ host = '192.168.0.10', port = 35000 } = {}) {
  return new Promise((resolve) => {
    settleServerWifiPending({ ok: false, error: 'กำลังเชื่อมต่อใหม่' });
    if (wifiSocket) {
      try { wifiSocket.destroy(); } catch (_) {}
      wifiSocket = null;
    }
    wifiRxBuffer = '';
    const socket = new net.Socket();
    let settled = false;
    socket.setTimeout(4000);

    socket.connect(Number(port), String(host), () => {
      if (!settled) {
        settled = true;
        socket.setTimeout(0);
        try { socket.setNoDelay(true); } catch (_) {}
        try { socket.setKeepAlive(true, 10000); } catch (_) {}
        wifiSocket = socket;
        resolve({ ok: true, message: `เชื่อมต่อ Wi-Fi ELM327 (${host}:${port}) สำเร็จ` });
      }
    });
    socket.on('data', (chunk) => {
      wifiRxBuffer += chunk.toString('ascii');
      if (serverWifiPending && wifiRxBuffer.includes('>')) {
        const out = wifiRxBuffer;
        wifiRxBuffer = '';
        settleServerWifiPending({ ok: true, response: out });
      }
    });
    socket.on('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve({ ok: false, error: `หมดเวลาการเชื่อมต่อ ${host}:${port}` });
      }
    });
    socket.on('error', (err) => {
      settleServerWifiPending({ ok: false, error: err.message });
      if (!settled) {
        settled = true;
        resolve({ ok: false, error: `ไม่สามารถเชื่อมต่อ Wi-Fi ELM327: ${err.message}` });
      }
    });
    socket.on('close', () => {
      settleServerWifiPending({ ok: false, error: 'การเชื่อมต่อ Wi-Fi ELM327 หลุด' });
      if (wifiSocket === socket) wifiSocket = null;
    });
  });
}

function elmWifiCommand(cmd, timeoutMs) {
  return new Promise((resolve) => {
    if (!wifiSocket || wifiSocket.destroyed) {
      return resolve({ ok: false, error: 'ไม่ได้เชื่อมต่อ ELM327 Wi-Fi' });
    }
    const cmdStr = String(cmd || '').trim();
    const limit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 80
      ? Number(timeoutMs)
      : (/^ATZ$/i.test(cmdStr) ? 2200 : 1200);
    if (serverWifiPending) {
      settleServerWifiPending({ ok: false, error: 'คำสั่งก่อนหน้าถูกยกเลิก' });
    }
    wifiRxBuffer = '';
    const timer = setTimeout(() => {
      const out = wifiRxBuffer;
      wifiRxBuffer = '';
      settleServerWifiPending({ ok: true, response: out, timedOut: true });
    }, limit);
    serverWifiPending = { resolve, timer };
    try {
      wifiSocket.write(cmdStr + '\r');
    } catch (err) {
      settleServerWifiPending({ ok: false, error: err.message });
    }
  });
}

function inspectPeArchitecture(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return 'missing';
    const fd = fs.openSync(filePath, 'r');
    const header = Buffer.alloc(512);
    fs.readSync(fd, header, 0, 512, 0);
    fs.closeSync(fd);
    if (header.readUInt16LE(0) !== 0x5a4d) return 'invalid';
    const peOffset = header.readUInt32LE(0x3c);
    if (peOffset + 6 > 512) return 'unknown';
    const machine = header.readUInt16LE(peOffset + 4);
    if (machine === 0x014c) return 'x86';
    if (machine === 0x8664) return 'x64';
    return 'unknown';
  } catch (_) {
    return 'unknown';
  }
}

function j2534Discover() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve([]);
    const psScript = `
      $paths = @('HKLM:\\SOFTWARE\\WOW6432Node\\PassThruSupport.04.04\\*', 'HKLM:\\SOFTWARE\\PassThruSupport.04.04\\*')
      $res = @()
      foreach ($p in $paths) {
        if (Test-Path $p) {
          Get-ItemProperty $p -ErrorAction SilentlyContinue | ForEach-Object {
            $res += [PSCustomObject]@{
              Name = $_.Name
              Vendor = $_.Vendor
              FunctionLibrary = $_.FunctionLibrary
              RegPath = $_.PSPath
              CAN = $_.CAN
              ISO15765 = $_.ISO15765
              ISO9141 = $_.ISO9141
              ISO14230 = $_.ISO14230
            }
          }
        }
      }
      $res | ConvertTo-Json -Compress
    `;
    execFile('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 6000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) return resolve([]);
      try {
        const parsed = JSON.parse(stdout.trim());
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        resolve(arr.filter((d) => d && (d.Name || d.FunctionLibrary)).map((d) => {
          const dllPath = d.FunctionLibrary || '';
          return {
            name: d.Name || path.basename(dllPath),
            vendor: d.Vendor || '-',
            functionLibrary: dllPath,
            arch: inspectPeArchitecture(dllPath),
            isWow64: String(d.RegPath || '').includes('WOW6432Node'),
            protocols: [
              d.CAN ? 'CAN' : null,
              d.ISO15765 ? 'ISO15765' : null,
              d.ISO9141 ? 'ISO9141' : null,
              d.ISO14230 ? 'KWP2000' : null
            ].filter(Boolean)
          };
        }));
      } catch (_) {
        resolve([]);
      }
    });
  });
}

function makePassThruMsg(protocolId, txFlags, dataBytes) {
  const data = new Array(4128).fill(0);
  for (let i = 0; i < dataBytes.length && i < 4128; i++) data[i] = dataBytes[i] & 0xff;
  return { ProtocolID: protocolId, RxStatus: 0, TxFlags: txFlags, Timestamp: 0, DataSize: dataBytes.length, ExtraDataIndex: 0, Data: data };
}

function readCString(buf) {
  const zero = buf.indexOf(0);
  return buf.slice(0, zero === -1 ? buf.length : zero).toString('ascii').trim();
}

function j2534Disconnect() {
  if (j2534State.connected && j2534State.lib) {
    try {
      if (j2534State.channelId !== null && j2534State.funcs && j2534State.funcs.PassThruDisconnect) {
        j2534State.funcs.PassThruDisconnect(j2534State.channelId);
      }
    } catch (_) {}
    try {
      if (j2534State.deviceId !== null && j2534State.funcs && j2534State.funcs.PassThruClose) {
        j2534State.funcs.PassThruClose(j2534State.deviceId);
      }
    } catch (_) {}
  }
  j2534State = { connected: false, lib: null, deviceId: null, channelId: null, filterId: null, driverName: '', firmwareVersion: '', dllVersion: '', apiVersion: '', protocol: '', funcs: null };
}

function j2534Connect({ dllPath, driverName } = {}) {
  j2534Disconnect();
  if (!dllPath || !fs.existsSync(dllPath)) return { ok: false, error: 'ไม่พบไฟล์ไดรเวอร์ DLL ของสาย J2534' };
  const arch = inspectPeArchitecture(dllPath);
  if (arch === 'x86' && process.arch === 'x64') {
    return {
      ok: false,
      archMismatch: true,
      error: `ไดรเวอร์ "${driverName || path.basename(dllPath)}" เป็นแบบ 32-bit (x86) ซึ่งโหลดตรงเข้า Node 64-bit ไม่ได้`
    };
  }
  if (!koffi || !PassThruMsg) return { ok: false, error: 'ไม่พบโมดูล koffi สำหรับ J2534' };
  try {
    const lib = koffi.load(dllPath);
    const PassThruOpen = lib.func('long __stdcall PassThruOpen(void *pName, _Out_ uint32 *pDeviceID)');
    const PassThruClose = lib.func('long __stdcall PassThruClose(uint32 DeviceID)');
    const PassThruConnect = lib.func('long __stdcall PassThruConnect(uint32 DeviceID, uint32 ProtocolID, uint32 Flags, uint32 BaudRate, _Out_ uint32 *pChannelID)');
    const PassThruDisconnect = lib.func('long __stdcall PassThruDisconnect(uint32 ChannelID)');
    const PassThruReadVersion = lib.func('long __stdcall PassThruReadVersion(uint32 DeviceID, _Out_ uint8 *pFirmwareVersion, _Out_ uint8 *pDllVersion, _Out_ uint8 *pApiVersion)');
    const PassThruStartMsgFilter = lib.func('long __stdcall PassThruStartMsgFilter(uint32 ChannelID, uint32 FilterType, PASSTHRU_MSG *pMaskMsg, PASSTHRU_MSG *pPatternMsg, PASSTHRU_MSG *pFlowControlMsg, _Out_ uint32 *pFilterID)');
    const PassThruWriteMsgs = lib.func('long __stdcall PassThruWriteMsgs(uint32 ChannelID, PASSTHRU_MSG *pMsg, _Inout_ uint32 *pNumMsgs, uint32 Timeout)');
    const PassThruReadMsgs = lib.func('long __stdcall PassThruReadMsgs(uint32 ChannelID, _Out_ PASSTHRU_MSG *pMsg, _Inout_ uint32 *pNumMsgs, uint32 Timeout)');

    const devIdBuf = [0];
    const rcOpen = PassThruOpen(null, devIdBuf);
    if (rcOpen !== 0) return { ok: false, error: `เปิดสาย J2534 ไม่สำเร็จ (Error: ${rcOpen})` };
    const deviceId = devIdBuf[0];

    const fwBuf = Buffer.alloc(80);
    const dllBuf = Buffer.alloc(80);
    const apiBuf = Buffer.alloc(80);
    let firmwareVersion = '';
    let dllVersion = '';
    let apiVersion = '';
    try {
      if (PassThruReadVersion(deviceId, fwBuf, dllBuf, apiBuf) === 0) {
        firmwareVersion = readCString(fwBuf);
        dllVersion = readCString(dllBuf);
        apiVersion = readCString(apiBuf);
      }
    } catch (_) {}

    const chanIdBuf = [0];
    const rcConn = PassThruConnect(deviceId, 6, 0, 500000, chanIdBuf);
    if (rcConn !== 0) {
      try { PassThruClose(deviceId); } catch (_) {}
      return { ok: false, error: `เชื่อมต่อช่อง CAN ISO15765 ไม่สำเร็จ (Error: ${rcConn})` };
    }
    const channelId = chanIdBuf[0];

    const maskMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xff]);
    const patternMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xe8]);
    const fcMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xe0]);
    const filterIdBuf = [0];
    const rcFilter = PassThruStartMsgFilter(channelId, 3, maskMsg, patternMsg, fcMsg, filterIdBuf);
    if (rcFilter !== 0) {
      try { PassThruDisconnect(channelId); } catch (_) {}
      try { PassThruClose(deviceId); } catch (_) {}
      return { ok: false, error: `ตั้งค่า Flow Control Filter ไม่สำเร็จ (Error: ${rcFilter})` };
    }

    j2534State = {
      connected: true,
      lib,
      deviceId,
      channelId,
      filterId: filterIdBuf[0],
      driverName: driverName || path.basename(dllPath),
      firmwareVersion,
      dllVersion,
      apiVersion,
      protocol: 'ISO15765 (CAN 500kbps)',
      funcs: { PassThruClose, PassThruDisconnect, PassThruWriteMsgs, PassThruReadMsgs }
    };
    return {
      ok: true,
      deviceId,
      channelId,
      driverName: j2534State.driverName,
      firmwareVersion,
      dllVersion,
      apiVersion,
      protocol: j2534State.protocol,
      message: `เชื่อมต่อสาย J2534 (${j2534State.driverName}) สำเร็จ`
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function j2534ObdRequest(cmdHex) {
  if (!j2534State.connected || j2534State.channelId === null || !j2534State.funcs) {
    return { ok: false, error: 'ไม่ได้เชื่อมต่อสาย J2534' };
  }
  const clean = String(cmdHex || '').replace(/[^0-9A-Fa-f]/g, '');
  if (clean.length < 2 || clean.length % 2 !== 0) return { ok: false, error: 'คำสั่งไม่ถูกต้อง' };
  const cmdBytes = [];
  for (let i = 0; i < clean.length; i += 2) cmdBytes.push(parseInt(clean.slice(i, i + 2), 16));
  try {
    const txMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xe0, ...cmdBytes]);
    const numTx = [1];
    const rcWrite = j2534State.funcs.PassThruWriteMsgs(j2534State.channelId, txMsg, numTx, 500);
    if (rcWrite !== 0) return { ok: false, error: `Write error ${rcWrite}` };
    for (let attempt = 0; attempt < 8; attempt++) {
      const rxMsg = makePassThruMsg(6, 0, []);
      const numRx = [1];
      const rcRead = j2534State.funcs.PassThruReadMsgs(j2534State.channelId, rxMsg, numRx, 250);
      if (rcRead !== 0 && numRx[0] === 0) break;
      if (numRx[0] > 0) {
        if ((rxMsg.RxStatus & 0x01) !== 0 || (rxMsg.RxStatus & 0x02) !== 0) continue;
        if (rxMsg.DataSize > 4) {
          const payload = Array.from(rxMsg.Data).slice(4, rxMsg.DataSize);
          return { ok: true, response: payload.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ') };
        }
      }
    }
    return { ok: false, error: 'NO DATA' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = urlObj.pathname;

  const hostName = String(req.headers.host || '').split(':')[0].toLowerCase();
  const isPrivateHost = hostName === 'localhost'
    || hostName === '127.0.0.1'
    || /^192\.168\./.test(hostName)
    || /^10\./.test(hostName)
    || /^172\.(1[6-9]|2\d|3[0-1])\./.test(hostName);
  // Public read-only health & release metadata (Desktop auto-updater checks /api/release-info)
  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, mode: 'web', authEnabled: true });
  }
  if (pathname === '/api/release-info' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      appVersion: ReleaseConfig.APP_VERSION,
      productName: ReleaseConfig.PRODUCT_NAME,
      local: getLatestLocalInstaller(),
      localIos: getLatestLocalIosIpa(),
      githubConfigured: ReleaseConfig.isGithubConfigured(),
      githubOwner: ReleaseConfig.GITHUB_OWNER,
      githubRepo: ReleaseConfig.GITHUB_REPO,
      githubReleasesUrl: ReleaseConfig.getGithubReleasesPageUrl(),
      githubLatestApiUrl: ReleaseConfig.getGithubLatestApiUrl()
    });
  }

  if (pathname === '/api/announcements' && req.method === 'GET') {
    const sess = getReqSession(req);
    const platform = urlObj.searchParams.get('platform') || 'web';
    const hwid = urlObj.searchParams.get('hwid') || '';
    const username = (sess && sess.valid && sess.user && sess.user.username) ? sess.user.username : '';
    if (platform === 'desktop' && hwid) {
      presenceTracker.heartbeat({
        platform: 'desktop',
        hwid,
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || ''
      });
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    return sendJson(res, 200, adminExtras.getActiveAnnouncementsForClient({ platform, username, hwid }));
  }

  // Live Presence Heartbeat (Web authenticated users + Desktop .exe HWID clients)
  if (pathname === '/api/presence/heartbeat' && req.method === 'POST') {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const body = await readJsonBody(req);
    const ip = getClientIp(req);
    const userAgent = req.headers['user-agent'] || '';
    const sess = getReqSession(req);
    if (sess && sess.valid && sess.user && body.platform !== 'desktop') {
      const tok = getReqSessionToken(req);
      const sessShort = tok ? tok.slice(0, 12) : 'web';
      const r = presenceTracker.heartbeat({
        platform: 'web',
        userId: sess.user.id,
        sessionKey: sessShort,
        username: sess.user.username,
        displayName: sess.user.displayName,
        role: sess.user.role,
        activeTab: body.activeTab,
        ecuStatus: body.ecuStatus,
        ecuModel: body.ecuModel,
        ecuPartCode: body.ecuPartCode,
        appVersion: body.appVersion || ReleaseConfig.APP_VERSION,
        ip,
        userAgent
      });
      return sendJson(res, r.ok ? 200 : 400, { ok: r.ok });
    }
    if (body.platform === 'desktop' && body.hwid) {
      const r = presenceTracker.heartbeat({
        platform: 'desktop',
        hwid: body.hwid,
        displayName: body.displayName || '',
        activeTab: body.activeTab,
        ecuStatus: body.ecuStatus,
        ecuModel: body.ecuModel,
        ecuPartCode: body.ecuPartCode,
        appVersion: body.appVersion || '',
        ip,
        userAgent
      });
      return sendJson(res, r.ok ? 200 : 400, { ok: r.ok });
    }
    return sendJson(res, 401, { ok: false, error: 'unauthorized_heartbeat' });
  }

  if (pathname === '/api/presence/leave' && req.method === 'POST') {
    const sess = getReqSession(req);
    if (sess && sess.valid && sess.user) {
      const tok = getReqSessionToken(req);
      const sessShort = tok ? tok.slice(0, 12) : 'web';
      presenceTracker.removeClient(`web:${sess.user.id}:${sessShort}`);
    }
    return sendJson(res, 200, { ok: true });
  }

  // Public Web Authentication Routes (accessible locally and over public tunnel)
  if (pathname === '/login' && req.method === 'GET') {
    const sess = getReqSession(req);
    if (sess.valid) {
      res.writeHead(302, { Location: '/src/ui/index.html', 'Cache-Control': 'no-store' });
      return res.end();
    }
    return serveStaticFile(res, path.join(ROOT_DIR, 'src', 'ui', 'login.html'));
  }

  if (req.method === 'GET' && ['/src/ui/assets/logo.svg', '/src/ui/assets/icon.png', '/src/ui/assets/icon.ico'].includes(pathname)) {
    return serveStaticFile(res, path.join(ROOT_DIR, pathname.slice(1)));
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const body = await readJsonBody(req);
    const authRes = webAuth.authenticate(body.username, body.password, {
      ip: getClientIp(req),
      userAgent: req.headers['user-agent'] || ''
    });
    if (!authRes.ok) {
      return sendJson(res, authRes.status || 401, {
        ok: false,
        reason: authRes.reason || 'invalid',
        error: authRes.error || 'เข้าสู่ระบบไม่สำเร็จ'
      });
    }
    const cookieHeader = WebAuth.buildSessionCookie(authRes.token, {
      maxAgeSec: authRes.maxAgeSec,
      isHttps: isHttpsReq(req)
    });
    return sendJson(res, 200, {
      ok: true,
      kickedCount: authRes.kickedCount || 0,
      user: authRes.user
    }, { 'Set-Cookie': cookieHeader });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    const sessBefore = getReqSession(req);
    const tokBefore = getReqSessionToken(req);
    if (sessBefore && sessBefore.valid && sessBefore.user) {
      presenceTracker.removeClient(`web:${sessBefore.user.id}:${tokBefore ? tokBefore.slice(0, 12) : 'web'}`);
    }
    webAuth.logoutToken(tokBefore);
    const clearCookie = WebAuth.buildSessionCookie('', { maxAgeSec: 0, isHttps: isHttpsReq(req) });
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie });
  }

  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { authenticated: false, reason: sess.reason || 'invalid' });
    }
    return sendJson(res, 200, { authenticated: true, user: sess.user });
  }

  if (pathname === '/api/auth/change-password' && req.method === 'POST') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบก่อน' });
    }
    const body = await readJsonBody(req);
    const resChange = webAuth.changeOwnPassword(
      sess.user.id,
      body.currentPassword,
      body.newPassword,
      getReqSessionToken(req)
    );
    return sendJson(res, resChange.ok ? 200 : 400, resChange);
  }

  // Protected Installer Download (requires valid authenticated Web session)
  if (pathname.startsWith('/downloads/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบเว็บก่อนดาวน์โหลดโปรแกรม' });
    }
    let requested = '';
    try {
      requested = decodeURIComponent(pathname.slice('/downloads/'.length));
    } catch (_) {
      return sendJson(res, 400, { ok: false, error: 'Bad Request' });
    }
    const isExe = /^ProNaluedon-Moto-Setup-[a-zA-Z0-9._-]+\.exe$/i.test(requested);
    const isIpa = /^ProNaluedon-Moto-iOS-[a-zA-Z0-9._-]+\.ipa$/i.test(requested);
    if (!isExe && !isIpa) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Not Found');
    }
    const target = path.resolve(RELEASE_DIR, requested);
    if (!target.startsWith(RELEASE_DIR + path.sep) || !fs.existsSync(target)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Installer Not Found');
    }
    const stat = fs.statSync(target);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${requested}"`,
      'Content-Length': stat.size,
      'Cache-Control': 'no-store'
    });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(target).pipe(res);
  }

  // Admin Console & Admin User Management APIs (accessible locally and over public tunnel)
  if (pathname === '/admin' && req.method === 'GET') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      const reasonQ = sess.reason && sess.reason !== 'missing' ? `&reason=${encodeURIComponent(sess.reason)}` : '';
      res.writeHead(302, { Location: `/login?next=/admin${reasonQ}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (sess.user.role !== 'admin') {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Forbidden: ต้องใช้สิทธิ์ผู้ดูแลระบบ (Admin)');
    }
    return serveStaticFile(res, path.join(ROOT_DIR, 'src', 'ui', 'admin.html'));
  }

  if (pathname.startsWith('/api/admin/')) {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบก่อน' });
    }
    if (sess.user.role !== 'admin') {
      return sendJson(res, 403, { ok: false, error: 'ต้องใช้สิทธิ์ผู้ดูแลระบบ (Admin) เท่านั้น' });
    }
    if (pathname === '/api/admin/users' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, users: webAuth.listUsers() });
    }
    if (pathname === '/api/admin/users' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const resCreate = webAuth.createUser(body);
      return sendJson(res, resCreate.ok ? 200 : 400, resCreate);
    }
    if (pathname === '/api/admin/users/update' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const resUpd = webAuth.updateUser(body);
      return sendJson(res, resUpd.ok ? 200 : 400, resUpd);
    }
    if (pathname === '/api/admin/users/kick' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const resKick = webAuth.kickUserSessions(body.id);
      if (resKick && resKick.ok) presenceTracker.removeByUserId(body.id);
      return sendJson(res, resKick.ok ? 200 : 400, resKick);
    }
    if (pathname === '/api/admin/presence' && req.method === 'GET') {
      const hk = adminExtras.listHwidKeys();
      return sendJson(res, 200, presenceTracker.listOnline({ hwidKeys: (hk && hk.keys) || [] }));
    }
    if (pathname === '/api/admin/users/delete' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const resDel = webAuth.deleteUser(body.id, sess.user.id);
      return sendJson(res, resDel.ok ? 200 : 400, resDel);
    }
    if (pathname === '/api/admin/hwid-keys' && req.method === 'GET') {
      return sendJson(res, 200, adminExtras.listHwidKeys());
    }
    if (pathname === '/api/admin/hwid-keys' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const r = adminExtras.generateHwidKey(Object.assign({}, body, { createdBy: sess.user.username || 'admin' }));
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    if (pathname === '/api/admin/hwid-keys/delete' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const r = adminExtras.deleteHwidKey(body.id);
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    if (pathname === '/api/admin/announcements' && req.method === 'GET') {
      return sendJson(res, 200, adminExtras.listAnnouncements());
    }
    if (pathname === '/api/admin/announcements' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const r = adminExtras.createAnnouncement(Object.assign({}, body, { createdBy: sess.user.username || 'admin' }));
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    if (pathname === '/api/admin/announcements/toggle' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const r = adminExtras.toggleAnnouncement(body.id, body.active);
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    if (pathname === '/api/admin/announcements/delete' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const r = adminExtras.deleteAnnouncement(body.id);
      return sendJson(res, r.ok ? 200 : 400, r);
    }
    return sendJson(res, 404, { ok: false, error: 'Unknown admin API endpoint' });
  }

  // Authenticated ECM Library Routes (accessible locally & over public tunnel for Tuning Pro + K-Line Hub)
  if (pathname === '/api/ecm-library' && req.method === 'GET') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบเว็บก่อนเปิดคลัง ECM Library' });
    }
    return sendJson(res, 200, Object.assign({}, ecmLibrary.listCatalog(), { isAdmin: sess.user.role === 'admin' }));
  }

  if (pathname === '/api/ecm-library/file' && req.method === 'GET') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบเว็บก่อนโหลดไฟล์จากคลัง' });
    }
    const reqName = urlObj.searchParams.get('name') || '';
    const asText = urlObj.searchParams.get('asText') === '1';
    const r = ecmLibrary.readLibraryFile(reqName, { asText });
    if (!r.ok) {
      return sendJson(res, 404, { ok: false, error: r.error || 'ไม่พบไฟล์' });
    }
    if (asText) {
      return sendJson(res, 200, { ok: true, fileName: r.fileName, text: r.text });
    }
    const binBuf = Buffer.from(r.bytes || []);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="${r.fileName}"`,
      'Content-Length': binBuf.length,
      'Cache-Control': 'no-store'
    });
    return res.end(binBuf);
  }

  if (pathname === '/api/ecm-library/upload' && req.method === 'POST') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบก่อน' });
    }
    if (sess.user.role !== 'admin') {
      return sendJson(res, 403, { ok: false, error: 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้นที่อัปโหลดเข้าคลังกลางได้' });
    }
    const body = await readJsonBody(req);
    try {
      const upRes = ecmLibrary.uploadLibraryFile(body);
      return sendJson(res, upRes.ok ? 200 : 400, upRes);
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/ecm-library/delete' && req.method === 'POST') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบก่อน' });
    }
    if (sess.user.role !== 'admin') {
      return sendJson(res, 403, { ok: false, error: 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้นที่ลบไฟล์คลังกลางได้' });
    }
    const body = await readJsonBody(req);
    const delRes = ecmLibrary.deleteLibraryFile(body);
    return sendJson(res, delRes.ok ? 200 : 400, delRes);
  }

  const isPublicTunnel = Boolean(
    req.headers['x-forwarded-for'] || req.headers['x-forwarded-host'] || (hostName && !isPrivateHost)
  );
  if (isPublicTunnel && pathname.startsWith('/api/')) {
    return sendJson(res, 403, {
      ok: false,
      error: 'ปิดการใช้งาน API ฮาร์ดแวร์/ไฟล์บนเครื่องโฮสต์สำหรับการเข้าผ่านลิงก์สาธารณะเพื่อความปลอดภัย'
    });
  }

  // Local Hardware & Garage API Routes (also require authenticated session)
  if (pathname.startsWith('/api/')) {
    const sess = getReqSession(req);
    if (!sess.valid) {
      return sendJson(res, 401, { ok: false, error: 'กรุณาเข้าสู่ระบบเว็บก่อนใช้งาน API' });
    }
  }

  // API Routes
  if (pathname === '/api/ports' && req.method === 'GET') {
    return sendJson(res, 200, await listSerialPorts());
  }
  if (pathname === '/api/ecu/hondaecu/status' && req.method === 'GET') {
    if (!FtdiFlasher) {
      return sendJson(res, 200, {
        ok: true,
        bridgeAvailable: false,
        hondaEcu: { found: false, recommendedPath: '', candidates: [], pythonPath: null },
        ftdi: { dllLoaded: false, devices: [] }
      });
    }
    try {
      const hondaEcu = await FtdiFlasher.detectHondaEcuTool();
      let ftdi = { dllLoaded: false, devices: [] };
      try {
        ftdi = FtdiFlasher.discoverFtdiDevices();
      } catch (_) {}
      return sendJson(res, 200, {
        ok: true,
        bridgeAvailable: true,
        hondaEcu,
        ftdi
      });
    } catch (err) {
      return sendJson(res, 200, {
        ok: false,
        bridgeAvailable: false,
        hondaEcu: { found: false, recommendedPath: '', candidates: [], pythonPath: null },
        ftdi: { dllLoaded: false, devices: [] },
        error: err.message
      });
    }
  }
  if (pathname === '/api/ecu/hondaecu/read' && req.method === 'POST') {
    if (!FtdiFlasher) {
      return sendJson(res, 503, { ok: false, error: 'โหมด Local HondaECU Bridge ไม่พร้อมใช้งานบนเซิร์ฟเวอร์นี้' });
    }
    const body = await readJsonBody(req);
    const detected = await FtdiFlasher.detectHondaEcuTool().catch(() => ({ found: false, recommendedPath: '' }));
    const requestedTool = String(body.toolPath || '').trim();
    // Only allow detected HondaECU path or a valid existing HondaECU.exe/HondaECU.py filename
    const safeToolPath = (requestedTool && /(?:^|[\\/])HondaECU\.(?:exe|py)$/i.test(requestedTool) && fs.existsSync(requestedTool))
      ? requestedTool
      : (detected.recommendedPath || '');
    if (!safeToolPath) {
      return sendJson(res, 400, {
        ok: false,
        error: 'ยังไม่พบไฟล์ HondaECU.exe หรือ HondaECU.py บนเครื่องเซิร์ฟเวอร์ กรุณาติดตั้ง HondaECU ก่อนใช้โหมด Local Bridge'
      });
    }
    const romSizeKb = Math.max(48, Math.min(512, Number(body.romSizeKb) || 64));
    const deviceIndex = Math.max(0, Number(body.deviceIndex) || 0);
    const dumpDir = path.join(ROOT_DIR, 'data', 'hondaecu-dumps');
    try {
      fs.mkdirSync(dumpDir, { recursive: true });
    } catch (_) {}
    const outFile = path.join(dumpDir, `web_bridge_read_${romSizeKb}kb_${Date.now()}.bin`);
    const logs = [];
    try {
      const readRes = await FtdiFlasher.runHondaEcuCli(
        {
          toolPath: safeToolPath,
          action: 'read',
          romSizeKb,
          deviceIndex,
          outputPath: outFile
        },
        (p) => {
          if (p && p.message) logs.push(p.message);
        }
      );
      return sendJson(res, readRes && readRes.ok ? 200 : 400, Object.assign({}, readRes, { logs }));
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message, logs });
    }
  }
  if (pathname === '/api/elm-wifi/connect' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, await elmWifiConnect(body));
  }
  if (pathname === '/api/elm-wifi/command' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, await elmWifiCommand(body.cmd, body.timeoutMs));
  }
  if (pathname === '/api/elm-wifi/disconnect' && req.method === 'POST') {
    if (wifiSocket) { try { wifiSocket.destroy(); } catch (_) {} wifiSocket = null; }
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/j2534/discover' && req.method === 'GET') {
    return sendJson(res, 200, await j2534Discover());
  }
  if (pathname === '/api/j2534/connect' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, j2534Connect(body));
  }
  if (pathname === '/api/j2534/obd' && req.method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, j2534ObdRequest(body.cmdHex));
  }
  if (pathname === '/api/j2534/disconnect' && req.method === 'POST') {
    j2534Disconnect();
    return sendJson(res, 200, { ok: true });
  }
  if (pathname === '/api/garage' && req.method === 'GET') {
    try {
      if (!fs.existsSync(GARAGE_PATH)) return sendJson(res, 200, { activeVehicleId: null, vehicles: [] });
      return sendJson(res, 200, JSON.parse(fs.readFileSync(GARAGE_PATH, 'utf-8')));
    } catch (_) {
      return sendJson(res, 200, { activeVehicleId: null, vehicles: [] });
    }
  }
  if (pathname === '/api/garage' && req.method === 'POST') {
    const body = await readJsonBody(req);
    try {
      fs.mkdirSync(path.dirname(GARAGE_PATH), { recursive: true });
      fs.writeFileSync(GARAGE_PATH, JSON.stringify(body, null, 2), 'utf-8');
      return sendJson(res, 200, { ok: true });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err.message });
    }
  }

  // Redirect root to dashboard (or /login when unauthenticated)
  if (pathname === '/' || pathname === '/index.html') {
    const sess = getReqSession(req);
    if (!sess.valid) {
      const q = sess.reason && sess.reason !== 'missing' ? `?reason=${encodeURIComponent(sess.reason)}` : '';
      res.writeHead(302, { Location: `/login${q}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    res.writeHead(302, { Location: '/src/ui/index.html', 'Cache-Control': 'no-store' });
    return res.end();
  }

  // Strictly allow static serving ONLY from src/ui/ and src/core/ (blocks private-keys/, tools/, data/, release/, etc.)
  let safeRel = '';
  try {
    safeRel = decodeURIComponent(pathname).replace(/^\/+/, '');
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Bad Request');
  }
  const fullPath = path.resolve(ROOT_DIR, safeRel);
  const inAllowedDir = fullPath.startsWith(UI_ALLOWED_DIR) || fullPath.startsWith(CORE_ALLOWED_DIR);
  if (!inAllowedDir) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden');
  }

  const sess = getReqSession(req);
  if (!sess.valid) {
    if (pathname.toLowerCase().endsWith('.html')) {
      const q = sess.reason && sess.reason !== 'missing' ? `?reason=${encodeURIComponent(sess.reason)}` : '';
      res.writeHead(302, { Location: `/login${q}`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Unauthorized');
  }

  if (fullPath === path.join(ROOT_DIR, 'src', 'ui', 'admin.html') && sess.user.role !== 'admin') {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Forbidden: Admin Only');
  }

  return serveStaticFile(res, fullPath);
});

const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => {
  console.log(`WEB_SERVER_READY http://localhost:${PORT}`);
  const nets = os.networkInterfaces();
  for (const [iface, addrs] of Object.entries(nets)) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        console.log(`WEB_SERVER_LAN http://${addr.address}:${PORT} (${iface})`);
      }
    }
  }
});
