const { app, BrowserWindow, ipcMain, dialog, session, Menu, shell, powerSaveBlocker, powerMonitor } = require('electron');

async function withPowerSaveBlock(fn) {
  let blockerId = null;
  try {
    blockerId = powerSaveBlocker.start('prevent-display-sleep');
  } catch (_) {
    blockerId = null;
  }
  try {
    return await fn();
  } finally {
    if (blockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(blockerId)) powerSaveBlocker.stop(blockerId);
      } catch (_) {}
    }
  }
}
const path = require('path');
const fs = require('fs');
const net = require('net');
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');
const ftdiFlasher = require('./src/main/ftdiFlasher');
const appUpdater = require('./src/main/autoUpdater');
const licenseManager = require('./src/main/licenseManager');
const HondaRom = require('./src/core/hondaRom');
const HondaEcuDb = require('./src/core/hondaEcuDb');
const ReleaseConfig = require('./src/core/releaseConfig');
const XdfParser = require('./src/core/xdfParser');
const EcmLibrary = require('./src/server/ecmLibrary');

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
} catch (err) {
  koffi = null;
  PassThruMsg = null;
}

let mainWindow = null;
let preferredSerialCom = null;
let wifiSocket = null;
let wifiRxBuffer = '';
let wifiPending = null;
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
  protocol: 'ISO15765 (CAN 500kbps)',
  funcs: null
};

function createWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
    backgroundColor: '#F6F7F9',
    icon: path.join(__dirname, 'src', 'ui', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    title: 'ProNaluedon Moto Monitor - โปรแกรมดูค่าสดรถจักรยานยนต์',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'ui', 'index.html'));

  if (process.argv.includes('--smoke-test')) {
    mainWindow.webContents.once('did-finish-load', () => {
      console.log('ELECTRON_SMOKE_OK');
      setTimeout(() => app.quit(), 400);
    });
  }
}

app.whenReady().then(() => {
  // Enable Web Serial API permissions for ELM327 USB / Bluetooth COM ports
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    if (permission === 'serial') return true;
    return false;
  });

  session.defaultSession.setDevicePermissionHandler((details) => {
    if (details.deviceType === 'serial') return true;
    return false;
  });

  session.defaultSession.on('select-serial-port', (event, portList, _webContents, callback) => {
    event.preventDefault();
    if (!portList || portList.length === 0) {
      callback('');
      return;
    }
    if (preferredSerialCom) {
      const target = preferredSerialCom.toUpperCase();
      const match = portList.find(
        (p) => (p.portName && p.portName.toUpperCase() === target) ||
               (p.displayName && p.displayName.toUpperCase().includes(target))
      );
      if (match) {
        callback(match.portId);
        return;
      }
    }
    callback(portList[0].portId);
  });

  createWindow();
  licenseManager.initLicenseManager(app.getPath('userData'));
  if (!process.argv.includes('--smoke-test')) {
    appUpdater.initAutoUpdater(app, () => mainWindow, app.getPath('userData'));
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  cleanupConnections();
  if (process.platform !== 'darwin') app.quit();
});

function cleanupConnections() {
  try { ftdiFlasher.stopFtdiLiveSession('app_quit'); } catch (_) {}
  if (wifiSocket) {
    try { wifiSocket.destroy(); } catch (_) {}
    wifiSocket = null;
  }
  j2534Disconnect();
}

// ---------- File Dialogs ----------
ipcMain.handle('dialog:openFile', async (_event, options = {}) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: options.title || 'เลือกไฟล์',
    properties: ['openFile'],
    filters: options.filters || [
      { name: 'ECU / Definition (.bin, .xdf)', extensions: ['bin', 'xdf'] }
    ]
  });
  if (result.canceled || !result.filePaths.length) {
    return { canceled: true };
  }
  const filePath = result.filePaths[0];
  const fileName = path.basename(filePath);
  const dirPath = path.dirname(filePath);
  const buf = fs.readFileSync(filePath);
  if (options.asText) {
    const text = XdfParser.decodeXdfBytes(buf);
    return { canceled: false, filePath, fileName, dirPath, text };
  }
  return { canceled: false, filePath, fileName, dirPath, bytes: Array.from(buf) };
});

ipcMain.handle('dialog:saveNewBin', async (_event, options = {}) => {
  const { title, defaultDir, originalPath, originalName, protectedPaths = [], bytes = [] } = options;
  let targetDir = app.getPath('documents');
  const routedDir = originalPath ? HondaRom.resolveModifiedSaveDir(originalPath) : '';

  if (routedDir) {
    try {
      fs.mkdirSync(routedDir, { recursive: true });
      if (fs.existsSync(routedDir) && fs.statSync(routedDir).isDirectory()) {
        targetDir = routedDir;
      }
    } catch (_) {}
  } else if (defaultDir && fs.existsSync(defaultDir)) {
    try {
      if (fs.statSync(defaultDir).isDirectory()) targetDir = defaultDir;
    } catch (_) {}
  } else if (originalPath && fs.existsSync(path.dirname(originalPath))) {
    targetDir = path.dirname(originalPath);
  }

  let existingNames = [];
  try {
    existingNames = fs.readdirSync(targetDir);
  } catch (_) {}

  const baseName = originalName || (originalPath ? path.basename(originalPath) : 'honda_rom.bin');
  const suggestedName = HondaRom.suggestNextTunedFileName(baseName, existingNames);

  const result = await dialog.showSaveDialog(mainWindow, {
    title: title || 'บันทึกไฟล์จูนเป็นไฟล์ใหม่ (.bin — ไม่ทับไฟล์เดิม)',
    defaultPath: path.join(targetDir, suggestedName),
    filters: [{ name: 'ECU Binary (.bin)', extensions: ['bin'] }]
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, canceled: true };
  }

  const targetPath = path.resolve(result.filePath);
  const protectedSet = new Set(
    [originalPath, ...(Array.isArray(protectedPaths) ? protectedPaths : [])]
      .filter(Boolean)
      .map((p) => path.resolve(p).toLowerCase())
  );
  if (protectedSet.has(targetPath.toLowerCase())) {
    return {
      ok: false,
      canceled: false,
      error: 'ห้ามบันทึกทับไฟล์ต้นฉบับที่เปิดมา กรุณาตั้งชื่อไฟล์ใหม่ที่ไม่ซ้ำเดิม'
    };
  }
  if (fs.existsSync(targetPath)) {
    return {
      ok: false,
      canceled: false,
      error: 'พบไฟล์ชื่อนี้อยู่แล้วบนเครื่อง ห้ามบันทึกทับไฟล์เดิม กรุณาตั้งชื่อไฟล์ใหม่'
    };
  }

  try {
    fs.writeFileSync(targetPath, Buffer.from(bytes || []), { flag: 'wx' });
    return {
      ok: true,
      canceled: false,
      filePath: targetPath,
      fileName: path.basename(targetPath),
      dirPath: path.dirname(targetPath)
    };
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      return {
        ok: false,
        canceled: false,
        error: 'พบไฟล์ชื่อนี้อยู่แล้วบนเครื่อง ห้ามบันทึกทับไฟล์เดิม กรุณาตั้งชื่อไฟล์ใหม่'
      };
    }
    return { ok: false, canceled: false, error: `บันทึกไฟล์ไม่สำเร็จ: ${err.message}` };
  }
});

ipcMain.handle('dialog:saveFile', async (_event, options = {}) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: options.title || 'บันทึกไฟล์',
    defaultPath: options.defaultPath || 'output.bin',
    filters: options.filters || [{ name: 'ECU / Definition (.bin, .xdf)', extensions: ['bin', 'xdf'] }]
  });
  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }
  if (options.isText) {
    fs.writeFileSync(result.filePath, String(options.text || ''), 'utf-8');
  } else {
    const buf = Buffer.from(options.bytes || []);
    fs.writeFileSync(result.filePath, buf);
  }
  return { canceled: false, filePath: result.filePath, fileName: path.basename(result.filePath) };
});

// ---------- My Garage Local Persistence ----------
function getGarageFilePath() {
  return path.join(app.getPath('userData'), 'garage.json');
}

ipcMain.handle('garage:load', () => {
  try {
    const fp = getGarageFilePath();
    if (!fs.existsSync(fp)) {
      return { activeVehicleId: null, vehicles: [] };
    }
    const raw = fs.readFileSync(fp, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      activeVehicleId: parsed.activeVehicleId || null,
      vehicles: Array.isArray(parsed.vehicles) ? parsed.vehicles : []
    };
  } catch (_) {
    return { activeVehicleId: null, vehicles: [] };
  }
});

ipcMain.handle('garage:save', (_event, data) => {
  try {
    const fp = getGarageFilePath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, JSON.stringify(data || { activeVehicleId: null, vehicles: [] }, null, 2), 'utf-8');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ---------- Serial COM Ports Discovery ----------
ipcMain.handle('serial:setPreferredPort', (_event, comName) => {
  preferredSerialCom = comName || null;
  return true;
});

ipcMain.handle('ports:list', () => {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }
    const psCmd = `Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | Select-Object Name, Manufacturer | ConvertTo-Json -Compress`;
    execFile('powershell.exe', ['-NoProfile', '-Command', psCmd], { timeout: 6000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) {
        resolve([]);
        return;
      }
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
});

// ---------- ELM327 Wi-Fi TCP (Ultra-Low-Latency Event-Driven + TCP_NODELAY) ----------
function settleWifiPending(result) {
  if (!wifiPending) return;
  const p = wifiPending;
  wifiPending = null;
  clearTimeout(p.timer);
  p.resolve(result);
}

ipcMain.handle('elmWifi:connect', (_event, { host = '192.168.0.10', port = 35000 } = {}) => {
  if (!licenseManager.isActivated()) {
    return { ok: false, locked: true, error: 'กรุณาล็อกอินด้วย License Key (HWID) ก่อนเชื่อมต่อสาย' };
  }
  return new Promise((resolve) => {
    settleWifiPending({ ok: false, error: 'กำลังเชื่อมต่อใหม่' });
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
        // Disable Nagle's algorithm so every short OBD command flushes immediately (saves 40-200ms/packet)
        try { socket.setNoDelay(true); } catch (_) {}
        try { socket.setKeepAlive(true, 10000); } catch (_) {}
        wifiSocket = socket;
        resolve({ ok: true, message: `เชื่อมต่อ Wi-Fi ELM327 (${host}:${port}) สำเร็จ` });
      }
    });

    socket.on('data', (chunk) => {
      wifiRxBuffer += chunk.toString('ascii');
      if (wifiPending && wifiRxBuffer.includes('>')) {
        const out = wifiRxBuffer;
        wifiRxBuffer = '';
        settleWifiPending({ ok: true, response: out });
      }
    });

    socket.on('timeout', () => {
      if (!settled) {
        settled = true;
        socket.destroy();
        resolve({ ok: false, error: `หมดเวลาการเชื่อมต่อ ${host}:${port} — ตรวจสอบว่าต่อ Wi-Fi ของตัวอ่าน OBD-II แล้ว` });
      }
    });

    socket.on('error', (err) => {
      settleWifiPending({ ok: false, error: err.message });
      if (!settled) {
        settled = true;
        resolve({ ok: false, error: `ไม่สามารถเชื่อมต่อ Wi-Fi ELM327: ${err.message}` });
      }
    });

    socket.on('close', () => {
      settleWifiPending({ ok: false, error: 'การเชื่อมต่อ Wi-Fi ELM327 หลุด' });
      if (wifiSocket === socket) wifiSocket = null;
    });
  });
});

ipcMain.handle('elmWifi:command', (_event, cmdArg, timeoutArg) => {
  return new Promise((resolve) => {
    if (!wifiSocket || wifiSocket.destroyed) {
      resolve({ ok: false, error: 'ไม่ได้เชื่อมต่อ ELM327 Wi-Fi' });
      return;
    }
    const isObj = cmdArg && typeof cmdArg === 'object';
    const cmdStr = isObj ? String(cmdArg.cmd || '') : String(cmdArg || '');
    const rawTimeout = isObj ? cmdArg.timeoutMs : timeoutArg;
    const timeoutMs = Number.isFinite(Number(rawTimeout)) && Number(rawTimeout) >= 80
      ? Number(rawTimeout)
      : (/^ATZ$/i.test(cmdStr.trim()) ? 2200 : 1200);

    // Flush any stale pending waiter before sending next command
    if (wifiPending) {
      settleWifiPending({ ok: false, error: 'คำสั่งก่อนหน้าถูกยกเลิก' });
    }
    wifiRxBuffer = '';

    const timer = setTimeout(() => {
      const out = wifiRxBuffer;
      wifiRxBuffer = '';
      settleWifiPending({ ok: true, response: out, timedOut: true });
    }, timeoutMs);

    wifiPending = { resolve, timer };

    try {
      wifiSocket.write(cmdStr.trim() + '\r');
    } catch (err) {
      settleWifiPending({ ok: false, error: err.message });
    }
  });
});

ipcMain.handle('elmWifi:disconnect', () => {
  settleWifiPending({ ok: false, error: 'ตัดการเชื่อมต่อแล้ว' });
  if (wifiSocket) {
    try { wifiSocket.destroy(); } catch (_) {}
    wifiSocket = null;
  }
  return { ok: true };
});

// ---------- J2534 PassThru Discovery & Connection ----------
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

ipcMain.handle('j2534:discover', () => {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve([]);
      return;
    }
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
      if (err || !stdout || !stdout.trim()) {
        resolve([]);
        return;
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        const arr = Array.isArray(parsed) ? parsed : [parsed];
        const drivers = arr.filter(d => d && (d.Name || d.FunctionLibrary)).map((d) => {
          const dllPath = d.FunctionLibrary || '';
          const arch = inspectPeArchitecture(dllPath);
          return {
            name: d.Name || path.basename(dllPath),
            vendor: d.Vendor || '-',
            functionLibrary: dllPath,
            arch,
            isWow64: String(d.RegPath || '').includes('WOW6432Node'),
            protocols: [
              d.CAN ? 'CAN' : null,
              d.ISO15765 ? 'ISO15765' : null,
              d.ISO9141 ? 'ISO9141' : null,
              d.ISO14230 ? 'KWP2000' : null
            ].filter(Boolean)
          };
        });
        resolve(drivers);
      } catch (_) {
        resolve([]);
      }
    });
  });
});

function j2534Disconnect() {
  if (j2534State.connected && j2534State.lib) {
    try {
      if (j2534State.channelId !== null && j2534State.funcs && j2534State.funcs.PassThruDisconnect) {
        j2534State.funcs.PassThruDisconnect(j2534State.channelId);
      }
    } catch (_) {}
    try {
      if (j2534State.deviceId !== null) {
        const PassThruClose = (j2534State.funcs && j2534State.funcs.PassThruClose)
          || j2534State.lib.func('long __stdcall PassThruClose(uint32 DeviceID)');
        PassThruClose(j2534State.deviceId);
      }
    } catch (_) {}
  }
  j2534State = {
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
}

function makePassThruMsg(protocolId, txFlags, dataBytes) {
  const data = new Array(4128).fill(0);
  for (let i = 0; i < dataBytes.length && i < 4128; i++) {
    data[i] = dataBytes[i] & 0xff;
  }
  return {
    ProtocolID: protocolId,
    RxStatus: 0,
    TxFlags: txFlags,
    Timestamp: 0,
    DataSize: dataBytes.length,
    ExtraDataIndex: 0,
    Data: data
  };
}

function readCString(buf) {
  const zero = buf.indexOf(0);
  return buf.slice(0, zero === -1 ? buf.length : zero).toString('ascii').trim();
}

ipcMain.handle('j2534:connect', (_event, { dllPath, driverName } = {}) => {
  if (!licenseManager.isActivated()) {
    return { ok: false, locked: true, error: 'กรุณาล็อกอินด้วย License Key (HWID) ก่อนเชื่อมต่อสาย J2534' };
  }
  j2534Disconnect();
  if (!dllPath || !fs.existsSync(dllPath)) {
    return { ok: false, error: 'ไม่พบไฟล์ไดรเวอร์ DLL ของสาย J2534 ในเครื่องนี้' };
  }
  const arch = inspectPeArchitecture(dllPath);
  if (arch === 'x86' && process.arch === 'x64') {
    return {
      ok: false,
      archMismatch: true,
      error: `ไดรเวอร์ "${driverName || path.basename(dllPath)}" เป็นแบบ 32-bit (x86) เช่น สาย Mini-VCI รุ่นเก่า ซึ่งโหลดตรงเข้าแอป 64-bit ไม่ได้ — แนะนำใช้ไดรเวอร์ J2534 แบบ 64-bit (เช่น Tactrix OpenPort 2.0 64-bit) หรือเชื่อมต่อผ่าน ELM327 แทน`
    };
  }
  if (!koffi || !PassThruMsg) {
    return { ok: false, error: 'ไม่พบโมดูล koffi สำหรับโหลดไดรเวอร์ J2534 DLL' };
  }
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
    if (rcOpen !== 0) {
      return {
        ok: false,
        error: `โหลดไดรเวอร์ ${driverName} สำเร็จ แต่สายไม่ได้เสียบอยู่หรือเปิดอุปกรณ์ไม่สำเร็จ (J2534 Error Code: ${rcOpen})`
      };
    }
    const deviceId = devIdBuf[0];

    // Read real adapter versions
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

    // Open ISO15765 (ProtocolID = 6) at 500 kbps
    const chanIdBuf = [0];
    const rcConn = PassThruConnect(deviceId, 6, 0, 500000, chanIdBuf);
    if (rcConn !== 0) {
      try { PassThruClose(deviceId); } catch (_) {}
      return {
        ok: false,
        error: `เปิดสาย J2534 ได้แต่เชื่อมต่อช่อง CAN ISO15765 ไม่สำเร็จ (Error: ${rcConn}) — ตรวจสอบว่าบิดกุญแจ ON แล้ว`
      };
    }
    const channelId = chanIdBuf[0];

    // Setup ISO15765 Flow Control Filter (0x7E0 -> 0x7E8)
    const maskMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xff]);
    const patternMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xe8]);
    const fcMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xe0]);
    const filterIdBuf = [0];
    const rcFilter = PassThruStartMsgFilter(channelId, 3, maskMsg, patternMsg, fcMsg, filterIdBuf);
    if (rcFilter !== 0) {
      try { PassThruDisconnect(channelId); } catch (_) {}
      try { PassThruClose(deviceId); } catch (_) {}
      return {
        ok: false,
        error: `ตั้งค่า Flow Control Filter ISO15765 ไม่สำเร็จ (Error: ${rcFilter})`
      };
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
      funcs: {
        PassThruClose,
        PassThruDisconnect,
        PassThruWriteMsgs,
        PassThruReadMsgs
      }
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
    return { ok: false, error: `ไม่สามารถโหลด J2534 DLL: ${err.message}` };
  }
});

ipcMain.handle('j2534:obdRequest', (_event, cmdHex) => {
  if (!j2534State.connected || j2534State.channelId === null || !j2534State.funcs) {
    return { ok: false, error: 'ไม่ได้เชื่อมต่อสาย J2534' };
  }
  const clean = String(cmdHex || '').replace(/[^0-9A-Fa-f]/g, '');
  if (clean.length < 2 || clean.length % 2 !== 0) {
    return { ok: false, error: 'คำสั่ง OBD-II ไม่ถูกต้อง' };
  }
  const cmdBytes = [];
  for (let i = 0; i < clean.length; i += 2) {
    cmdBytes.push(parseInt(clean.slice(i, i + 2), 16));
  }

  try {
    const txMsg = makePassThruMsg(6, 0x40, [0x00, 0x00, 0x07, 0xe0, ...cmdBytes]);
    const numTx = [1];
    const rcWrite = j2534State.funcs.PassThruWriteMsgs(j2534State.channelId, txMsg, numTx, 500);
    if (rcWrite !== 0) {
      return { ok: false, error: `ส่งคำสั่ง OBD-II ผ่าน J2534 ไม่สำเร็จ (Error: ${rcWrite})` };
    }

    for (let attempt = 0; attempt < 8; attempt++) {
      const rxMsg = makePassThruMsg(6, 0, []);
      const numRx = [1];
      const rcRead = j2534State.funcs.PassThruReadMsgs(j2534State.channelId, rxMsg, numRx, 250);
      if (rcRead !== 0 && numRx[0] === 0) break;
      if (numRx[0] > 0) {
        // Ignore TX echo (0x01) and ISO15765 First Frame indicator (0x02)
        if ((rxMsg.RxStatus & 0x01) !== 0 || (rxMsg.RxStatus & 0x02) !== 0) continue;
        if (rxMsg.DataSize > 4) {
          const payload = Array.from(rxMsg.Data).slice(4, rxMsg.DataSize);
          const hexStr = payload.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
          return { ok: true, response: hexStr };
        }
      }
    }
    return { ok: false, error: 'NO DATA' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('j2534:disconnect', () => {
  j2534Disconnect();
  return { ok: true };
});

// ---------- Desktop-Only Tune Library, Temp ROM & FTDI / HondaECU Flasher ----------
function getTunePrefsPath() {
  return path.join(app.getPath('userData'), 'tune-prefs.json');
}

function loadTunePrefs() {
  try {
    const fp = getTunePrefsPath();
    if (!fs.existsSync(fp)) return {};
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_) {
    return {};
  }
}

function saveTunePrefs(prefs) {
  try {
    const fp = getTunePrefsPath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, JSON.stringify(prefs || {}, null, 2), 'utf-8');
    return true;
  } catch (_) {
    return false;
  }
}

const SKIP_REPO_DIRS = new Set(['node_modules', 'dist-web', 'rom-backups', 'tune-staging']);

function scanRomDirectory(folderPath) {
  try {
    if (!folderPath || !fs.existsSync(folderPath)) {
      return { ok: false, error: 'ไม่พบโฟลเดอร์ที่เลือก', folderPath: folderPath || '', binFiles: [], xdfFiles: [] };
    }
    const dirStat = fs.statSync(folderPath);
    if (!dirStat.isDirectory()) {
      return { ok: false, error: 'เส้นทางที่เลือกไม่ใช่โฟลเดอร์', folderPath, binFiles: [], xdfFiles: [] };
    }

    const binFiles = [];
    const xdfFiles = [];
    const MAX_DEPTH = 6;

    function walkDir(currentDir, depth) {
      let entries;
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch (_) {
        return;
      }

      for (const entry of entries) {
        if (entry.isSymbolicLink && entry.isSymbolicLink()) continue;
        const fullPath = path.join(currentDir, entry.name);

        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH && !entry.name.startsWith('.') && !SKIP_REPO_DIRS.has(entry.name)) {
            walkDir(fullPath, depth + 1);
          }
          continue;
        }
        if (!entry.isFile()) continue;

        const ext = path.extname(entry.name).toLowerCase();
        if (ext !== '.bin' && ext !== '.xdf') continue;

        let stat;
        try {
          stat = fs.statSync(fullPath);
        } catch (_) {
          continue;
        }

        const relPath = path.relative(folderPath, fullPath).replace(/\\/g, '/');
        const relDirRaw = path.dirname(relPath).replace(/\\/g, '/');
        const relDir = relDirRaw === '.' ? '' : relDirRaw;

        if (ext === '.bin') {
          if (stat.size <= 0 || stat.size > 16 * 1024 * 1024) continue;
          try {
            const buf = fs.readFileSync(fullPath);
            const info = HondaRom.inspectHondaRom(buf);
            const codeInfo = HondaRom.extractEcuCode(entry.name, relPath);
            const variant = HondaRom.classifyRomVariant(entry.name, relPath);
            binFiles.push({
              filePath: fullPath,
              fileName: entry.name,
              dirPath: currentDir,
              relativePath: relPath,
              relativeDir: relDir,
              ecuCode: codeInfo.ecuCode,
              ecuGroup: codeInfo.ecuGroup,
              variant,
              sizeBytes: info.sizeBytes,
              sizeKb: info.sizeKb,
              mcu: info.mcu,
              isStandardSize: info.isStandardSize,
              has5A5ATail: info.has5A5ATail,
              checksumOffsetHex: info.checksumOffsetHex,
              checksumValid: info.checksumValid,
              sum8: info.sum8,
              mtimeMs: stat.mtimeMs
            });
          } catch (_) {}
        } else {
          if (stat.size <= 0 || stat.size > 10 * 1024 * 1024) continue;
          const codeInfo = HondaRom.extractEcuCode(entry.name, relPath);
          xdfFiles.push({
            filePath: fullPath,
            fileName: entry.name,
            dirPath: currentDir,
            relativePath: relPath,
            relativeDir: relDir,
            ecuCode: codeInfo.ecuCode,
            ecuGroup: codeInfo.ecuGroup,
            sizeBytes: stat.size,
            mtimeMs: stat.mtimeMs
          });
        }
      }
    }

    walkDir(folderPath, 0);

    binFiles.forEach((b) => {
      b.matchedXdfCount = HondaRom.findMatchingXdfs(b, xdfFiles).length;
    });

    const variantOrder = { stock: 0, modified: 1, unknown: 2 };
    binFiles.sort((a, b) => {
      const gCmp = String(a.ecuGroup || '').localeCompare(String(b.ecuGroup || ''));
      if (gCmp !== 0) return gCmp;
      const vCmp = (variantOrder[a.variant] ?? 2) - (variantOrder[b.variant] ?? 2);
      if (vCmp !== 0) return vCmp;
      return b.mtimeMs - a.mtimeMs;
    });
    xdfFiles.sort((a, b) => a.fileName.localeCompare(b.fileName));

    return { ok: true, folderPath, binFiles, xdfFiles };
  } catch (err) {
    return { ok: false, error: err.message, folderPath: folderPath || '', binFiles: [], xdfFiles: [] };
  }
}

ipcMain.handle('romLibrary:initTemplate', async (_event, options = {}) => {
  const prefs = loadTunePrefs();
  let rootFolder = options && options.rootFolder ? String(options.rootFolder).trim() : '';
  if (!rootFolder || !fs.existsSync(rootFolder)) {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'เลือกโฟลเดอร์หลักสำหรับสร้างโครงสร้างคลังไฟล์จูน',
      defaultPath: (prefs.lastRomFolder && fs.existsSync(prefs.lastRomFolder)) ? prefs.lastRomFolder : undefined,
      properties: ['openDirectory', 'createDirectory']
    });
    if (result.canceled || !result.filePaths.length) {
      return { canceled: true };
    }
    rootFolder = result.filePaths[0];
  }

  const rawCode = String((options && options.ecuCode) || '30400-K3MH-T71').trim();
  const cleanCode = rawCode.replace(/[<>:"/\\|?*]+/g, '-').replace(/^-+|-+$/g, '') || '30400-K3MH-T71';

  try {
    const stockDir = path.join(rootFolder, 'BINs', cleanCode, 'Stock');
    const modDir = path.join(rootFolder, 'BINs', cleanCode, 'Modified');
    const xdfDir = path.join(rootFolder, 'XDFs');
    fs.mkdirSync(stockDir, { recursive: true });
    fs.mkdirSync(modDir, { recursive: true });
    fs.mkdirSync(xdfDir, { recursive: true });

    const readmePath = path.join(rootFolder, 'README_REPO.txt');
    if (!fs.existsSync(readmePath)) {
      const readmeText = [
        'ProNaluedon Moto - โครงสร้างคลังไฟล์จูนมาตรฐาน (อ้างอิงโครงสร้าง BINs/XDFs)',
        '========================================================================',
        '',
        `1. BINs/${cleanCode}/Stock/      -> วางไฟล์รอมเดิมโรงงาน (.bin)`,
        `2. BINs/${cleanCode}/Modified/   -> ไฟล์จูนใหม่ (.bin) จะถูกเซฟมาที่นี่อัตโนมัติ (ไม่ทับไฟล์เดิม)`,
        '3. XDFs/                         -> วางไฟล์นิยามตาราง (.xdf XML) โดยตั้งชื่อให้มีรหัสกล่อง เช่น K3MH-T71 เพื่อให้โปรแกรมจับคู่อัตโนมัติ',
        ''
      ].join('\r\n');
      fs.writeFileSync(readmePath, readmeText, 'utf-8');
    }

    saveTunePrefs(Object.assign({}, prefs, { lastRomFolder: rootFolder }));
    return Object.assign({ canceled: false, createdEcuCode: cleanCode }, scanRomDirectory(rootFolder));
  } catch (err) {
    return { canceled: false, ok: false, error: `สร้างโครงสร้างคลังไม่สำเร็จ: ${err.message}` };
  }
});

ipcMain.handle('romLibrary:pickFolder', async () => {
  const prefs = loadTunePrefs();
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'เลือกโฟลเดอร์คลังไฟล์จูน (.bin / .xdf)',
    defaultPath: (prefs.lastRomFolder && fs.existsSync(prefs.lastRomFolder)) ? prefs.lastRomFolder : undefined,
    properties: ['openDirectory']
  });
  if (result.canceled || !result.filePaths.length) {
    return { canceled: true };
  }
  const folderPath = result.filePaths[0];
  saveTunePrefs(Object.assign({}, prefs, { lastRomFolder: folderPath }));
  return Object.assign({ canceled: false }, scanRomDirectory(folderPath));
});

ipcMain.handle('romLibrary:scanFolder', (_event, folderPath) => {
  const prefs = loadTunePrefs();
  const target = folderPath || prefs.lastRomFolder || '';
  if (!target || !fs.existsSync(target)) {
    return { ok: true, folderPath: '', binFiles: [], xdfFiles: [] };
  }
  const res = scanRomDirectory(target);
  if (res.ok && folderPath && folderPath !== prefs.lastRomFolder) {
    saveTunePrefs(Object.assign({}, prefs, { lastRomFolder: target }));
  }
  return res;
});

ipcMain.handle('romLibrary:readFile', (_event, { filePath = '', asText = false } = {}) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: 'ไม่พบไฟล์ที่ระบุบนดิสก์' };
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return { ok: false, error: 'เส้นทางที่ระบุไม่ใช่ไฟล์' };
    }
    const fileName = path.basename(filePath);
    const dirPath = path.dirname(filePath);
    const buf = fs.readFileSync(filePath);
    if (asText) {
      const text = XdfParser.decodeXdfBytes(buf);
      return { ok: true, filePath, fileName, dirPath, sizeBytes: stat.size, mtimeMs: stat.mtimeMs, text };
    }
    return {
      ok: true,
      filePath,
      fileName,
      dirPath,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      bytes: Array.from(buf)
    };
  } catch (err) {
    return { ok: false, error: `อ่านไฟล์ไม่สำเร็จ: ${err.message}` };
  }
});

ipcMain.handle('tune:writeTempRom', (_event, { fileName = 'tune_rom.bin', bytes = [] } = {}) => {
  try {
    const dir = path.join(app.getPath('userData'), 'tune-staging');
    fs.mkdirSync(dir, { recursive: true });
    const safeName = path.basename(String(fileName || 'tune_rom.bin')).replace(/[^a-zA-Z0-9._-]/g, '_');
    const filePath = path.join(dir, safeName);
    fs.writeFileSync(filePath, Buffer.from(bytes || []));
    return { ok: true, filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

function getCustomEcuDbPath() {
  return path.join(app.getPath('userData'), 'custom-ecu-db.json');
}

function loadCustomEcuDb() {
  try {
    const p = getCustomEcuDbPath();
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (_) {
    return {};
  }
}

function saveCustomEcuDb(db) {
  try {
    const p = getCustomEcuDbPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(db || {}, null, 2), 'utf-8');
    return true;
  } catch (_) {
    return false;
  }
}

ipcMain.handle('ecuDb:list', () => {
  return {
    ok: true,
    customDb: loadCustomEcuDb(),
    builtinCount: Object.keys(HondaEcuDb.BUILTIN_ECMID_DB).length
  };
});

ipcMain.handle('ecuDb:register', (_event, { ecmidHex = '', partNumber = '', model = '', expectedRomKb = null, note = '' } = {}) => {
  const norm = HondaEcuDb.normalizeEcmidHex(ecmidHex);
  if (!norm.valid) {
    return { ok: false, error: 'รหัส ECMID ไม่ถูกต้อง (ต้องเป็นเลขฐาน 16 ความยาว 4–8 ไบต์ และไม่ใช่ 00/FF ล้วน)' };
  }
  const parsedPart = HondaEcuDb.parsePartNumber(partNumber);
  if (!parsedPart.ecuCode) {
    return { ok: false, error: 'กรุณากรอกรหัสพาร์ทกล่อง ECU ที่ถูกต้อง (เช่น 30400-K3MH-T71 หรือ 38770-K58-T81)' };
  }

  const db = loadCustomEcuDb();
  const romKbNum = Number(expectedRomKb) > 0 ? Number(expectedRomKb) : (parsedPart.defaultRomKb || null);
  const entry = {
    ecmidCompact: norm.compact,
    ecmidHex: norm.spaced,
    partNumber: parsedPart.fullPartNumber,
    ecuCode: parsedPart.ecuCode,
    partPrefix: parsedPart.partPrefix || '',
    vendor: parsedPart.vendor || parsedPart.defaultVendor || 'Honda ECU',
    model: String(model || '').trim() || parsedPart.model || `Honda ECU (${parsedPart.ecuCode})`,
    expectedRomKb: romKbNum,
    note: String(note || '').trim(),
    updatedAt: Date.now()
  };

  db[norm.compact] = entry;
  if (!saveCustomEcuDb(db)) {
    return { ok: false, error: 'ไม่สามารถบันทึกลงไฟล์ custom-ecu-db.json ได้' };
  }
  ftdiFlasher.updateFtdiLiveCustomDb(db);
  return { ok: true, entry, customDb: db };
});

ipcMain.handle('ecuDb:remove', (_event, ecmidInput = '') => {
  const norm = HondaEcuDb.normalizeEcmidHex(ecmidInput);
  const key = norm.valid ? norm.compact : String(ecmidInput || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
  const db = loadCustomEcuDb();
  if (key && db[key]) {
    delete db[key];
    saveCustomEcuDb(db);
    ftdiFlasher.updateFtdiLiveCustomDb(db);
  }
  return { ok: true, customDb: db };
});

function ensureLicensed() {
  if (!licenseManager.isActivated()) {
    return { ok: false, locked: true, error: 'กรุณาล็อกอินด้วย License Key (HWID) ก่อนเชื่อมต่อสายจูนหรืออัดไฟล์' };
  }
  return null;
}

ipcMain.handle('license:getStatus', () => {
  return licenseManager.getLicenseStatus();
});

ipcMain.handle('license:activate', (_event, keyString) => {
  return licenseManager.activateLicenseKey(keyString);
});

ipcMain.handle('license:deactivate', () => {
  try { ftdiFlasher.stopFtdiLiveSession('license_deactivated'); } catch (_) {}
  return licenseManager.deactivateLicense();
});

ipcMain.handle('ftdi:discover', () => {
  return ftdiFlasher.discoverFtdiDevices();
});

ipcMain.handle('ftdiLive:start', async (_event, opts = {}) => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return ftdiFlasher.startFtdiLiveSession(
    Object.assign({}, opts, { customDb: loadCustomEcuDb() }),
    (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('ftdiLive:event', payload);
      }
    }
  );
});

ipcMain.handle('ftdiLive:stop', async () => {
  return ftdiFlasher.stopFtdiLiveSession('user');
});

ipcMain.handle('ftdiLive:status', () => {
  return ftdiFlasher.getFtdiLiveStatus();
});

ipcMain.handle('ftdiLive:readDtcs', async () => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return ftdiFlasher.ftdiLiveReadDtcs();
});

ipcMain.handle('ftdiLive:clearDtcs', async () => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return ftdiFlasher.ftdiLiveClearDtcs();
});

ipcMain.handle('ftdiLive:rescan', async () => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return ftdiFlasher.ftdiLiveRescan(loadCustomEcuDb());
});

ipcMain.handle('ftdi:probe', async (_event, opts = {}) => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return ftdiFlasher.ftdiProbeEcu(Object.assign({}, opts, { customDb: loadCustomEcuDb() }), (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('flash:progress', payload);
    }
  });
});

ipcMain.handle('ftdi:preFlight', async (_event, opts = {}) => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return ftdiFlasher.ftdiPreFlightCheck(Object.assign({}, opts, { customDb: loadCustomEcuDb() }), (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('flash:progress', payload);
    }
  });
});

ipcMain.handle('ftdi:flash', async (_event, opts = {}) => {
  const denied = ensureLicensed();
  if (denied) return denied;
  const backupDir = path.join(app.getPath('userData'), 'rom-backups');
  return withPowerSaveBlock(() => ftdiFlasher.ftdiFlashRom(Object.assign({}, opts, { backupDir, customDb: loadCustomEcuDb() }), (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('flash:progress', payload);
    }
  }));
});

ipcMain.handle('ftdi:readRom', async (_event, opts = {}) => {
  const denied = ensureLicensed();
  if (denied) return denied;
  return withPowerSaveBlock(() => ftdiFlasher.ftdiReadRom(Object.assign({}, opts, { customDb: loadCustomEcuDb() }), (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('flash:progress', payload);
    }
  }));
});

ipcMain.handle('ftdi:cancelReadRom', () => {
  return ftdiFlasher.cancelFtdiReadRom();
});

ipcMain.handle('hondaEcu:detect', () => {
  return ftdiFlasher.detectHondaEcuTool();
});

ipcMain.handle('hondaEcu:run', async (_event, opts = {}) => {
  const denied = ensureLicensed();
  if (denied) return denied;
  const backupDir = path.join(app.getPath('userData'), 'rom-backups');
  let targetOut = opts.outputPath || '';
  if (opts.action === 'read' && !targetOut) {
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      targetOut = path.join(backupDir, `hondaecu_read_${Date.now()}.bin`);
    } catch (_) {}
  }
  return withPowerSaveBlock(() => ftdiFlasher.runHondaEcuCli(Object.assign({}, opts, {
    backupDir,
    outputPath: targetOut || opts.outputPath,
    customDb: loadCustomEcuDb()
  }), (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('flash:progress', payload);
    }
  }));
});

ipcMain.handle('system:getPowerState', () => {
  try {
    return {
      ok: true,
      onBattery: typeof powerMonitor.isOnBatteryPower === 'function' ? powerMonitor.isOnBatteryPower() : false,
      platform: process.platform
    };
  } catch (_) {
    return { ok: true, onBattery: false, platform: process.platform };
  }
});

ipcMain.handle('hondaEcu:openDownloadGuide', async () => {
  try {
    await shell.openExternal('https://github.com/MCUInnovations/HondaECU/releases');
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ---------- App Auto-Updater IPC ----------
ipcMain.handle('updater:getState', () => {
  return appUpdater.getUpdateState();
});

ipcMain.handle('updater:check', () => {
  return appUpdater.checkForUpdates();
});

ipcMain.handle('updater:setServerUrl', (_event, url) => {
  return appUpdater.setUpdateServerUrl(url);
});

ipcMain.handle('updater:openCustomDownload', async () => {
  const st = appUpdater.getUpdateState();
  const target = st && st.customDownloadUrl ? String(st.customDownloadUrl) : '';
  if (!/^https?:\/\//i.test(target)) {
    return { ok: false, error: 'ยังไม่มีลิงก์ดาวน์โหลดจากเซิร์ฟเวอร์' };
  }
  await shell.openExternal(target);
  return { ok: true };
});

ipcMain.handle('updater:download', () => {
  return appUpdater.downloadUpdate();
});

ipcMain.handle('updater:install', () => {
  return appUpdater.quitAndInstall();
});

ipcMain.handle('updater:openReleases', async () => {
  if (!ReleaseConfig.isGithubConfigured()) {
    return {
      ok: false,
      error: 'ยังไม่ได้ตั้งค่าชื่อ GitHub Username / Repo ใน releaseConfig.js (ดูวิธีตั้งค่าใน RELEASE_GUIDE.md)'
    };
  }
  await shell.openExternal(ReleaseConfig.getGithubReleasesPageUrl());
  return { ok: true };
});

// ---------- Desktop Shared ECM Library (111 Models) ----------
let desktopEcmLib = null;
function getDesktopEcmLibrary() {
  if (desktopEcmLib) return desktopEcmLib;
  const dir = app.isPackaged
    ? path.join(app.getPath('userData'), 'ecm-library')
    : path.join(__dirname, 'data', 'ecm-library');
  desktopEcmLib = EcmLibrary.createEcmLibrary({ libraryDir: dir });
  return desktopEcmLib;
}

ipcMain.handle('ecmLibrary:list', () => {
  return Object.assign({}, getDesktopEcmLibrary().listCatalog(), { isAdmin: true });
});

ipcMain.handle('ecmLibrary:readFile', (_event, { fileName = '', asText = false } = {}) => {
  return getDesktopEcmLibrary().readLibraryFile(fileName, { asText });
});

ipcMain.handle('ecmLibrary:upload', (_event, payload = {}) => {
  try {
    return getDesktopEcmLibrary().uploadLibraryFile(payload);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('ecmLibrary:delete', (_event, payload = {}) => {
  return getDesktopEcmLibrary().deleteLibraryFile(payload);
});

// ---------- Admin Broadcast Announcements Fetcher (Desktop -> Server) ----------
function fetchJsonWithTimeout(targetUrl, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (_) {
      resolve(null);
      return;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      resolve(null);
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    const done = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const req = mod.get(parsed, {
      timeout: timeoutMs,
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' }
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        done(null);
        return;
      }
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        raw += chunk;
        if (raw.length > 512 * 1024) {
          req.destroy();
          done(null);
        }
      });
      res.on('end', () => {
        try {
          done(JSON.parse(raw));
        } catch (_) {
          done(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      done(null);
    });
    req.on('error', () => done(null));
  });
}

ipcMain.handle('announcements:fetch', async () => {
  const updState = appUpdater.getUpdateState() || {};
  const candidates = [];
  if (updState.customServerUrl && /^https?:\/\//i.test(String(updState.customServerUrl).trim())) {
    candidates.push(String(updState.customServerUrl).trim().replace(/\/+$/, ''));
  }
  const defaultUrl = String(ReleaseConfig.DEFAULT_NOTIFY_SERVER_URL || 'http://127.0.0.1:3000').trim().replace(/\/+$/, '');
  if (defaultUrl && !candidates.includes(defaultUrl)) {
    candidates.push(defaultUrl);
  }

  let hwid = '';
  try {
    const info = licenseManager.getMachineHwid();
    hwid = (info && info.hwid) ? String(info.hwid) : '';
  } catch (_) {}

  for (const base of candidates) {
    const url = `${base}/api/announcements?platform=desktop&hwid=${encodeURIComponent(hwid)}`;
    const data = await fetchJsonWithTimeout(url, 4000);
    if (data && data.ok && Array.isArray(data.announcements)) {
      return {
        ok: true,
        serverUrl: base,
        serverTime: data.serverTime || Date.now(),
        announcements: data.announcements
      };
    }
  }
  return { ok: false, serverUrl: candidates[0] || '', announcements: [] };
});

ipcMain.handle('presence:heartbeat', async (_event, payload = {}) => {
  const updState = appUpdater.getUpdateState() || {};
  const candidates = [];
  if (updState.customServerUrl && /^https?:\/\//i.test(String(updState.customServerUrl).trim())) {
    candidates.push(String(updState.customServerUrl).trim().replace(/\/+$/, ''));
  }
  const defaultUrl = String(ReleaseConfig.DEFAULT_NOTIFY_SERVER_URL || 'http://127.0.0.1:3000').trim().replace(/\/+$/, '');
  if (defaultUrl && !candidates.includes(defaultUrl)) {
    candidates.push(defaultUrl);
  }
  let hwid = '';
  try {
    const info = licenseManager.getMachineHwid();
    hwid = (info && info.hwid) ? String(info.hwid) : '';
  } catch (_) {}
  if (!hwid) return { ok: false };

  const bodyStr = JSON.stringify({
    platform: 'desktop',
    hwid,
    appVersion: ReleaseConfig.APP_VERSION || app.getVersion(),
    activeTab: String(payload.activeTab || 'dashboard'),
    ecuStatus: String(payload.ecuStatus || 'idle'),
    ecuModel: String(payload.ecuModel || ''),
    ecuPartCode: String(payload.ecuPartCode || '')
  });

  for (const base of candidates) {
    const ok = await new Promise((resolve) => {
      try {
        const u = new URL(`${base}/api/presence/heartbeat`);
        const mod = u.protocol === 'https:' ? require('https') : require('http');
        const req = mod.request(u, {
          method: 'POST',
          timeout: 3500,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(bodyStr)
          }
        }, (res) => {
          res.resume();
          resolve(res.statusCode >= 200 && res.statusCode < 300);
        });
        req.on('timeout', () => { req.destroy(); resolve(false); });
        req.on('error', () => resolve(false));
        req.write(bodyStr);
        req.end();
      } catch (_) {
        resolve(false);
      }
    });
    if (ok) return { ok: true, serverUrl: base };
  }
  return { ok: false };
});

ipcMain.handle('system:openExternal', async (_event, url) => {
  const clean = String(url || '').trim();
  if (!/^https?:\/\//i.test(clean)) return { ok: false, error: 'Invalid URL' };
  try {
    await shell.openExternal(clean);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
