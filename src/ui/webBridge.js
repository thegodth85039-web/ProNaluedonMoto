(function (root) {
  'use strict';

  // Only activate in browser mode when Electron preload bridge is absent
  if (typeof root.ecuAPI !== 'undefined') return;

  const LS_GARAGE_KEY = 'pronaluedon_garage_v1';
  let cancelPendingOpenFile = null;

  async function apiJson(url, options) {
    const res = await fetch(url, Object.assign({
      headers: { 'Content-Type': 'application/json' }
    }, options || {}));
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }

  root.ecuAPI = {
    isDesktop: false,
    getPathForFile: () => '',
    openFile: (options = {}) => {
      if (typeof cancelPendingOpenFile === 'function') {
        cancelPendingOpenFile();
        cancelPendingOpenFile = null;
      }
      return new Promise((resolve) => {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.style.display = 'none';
        if (options.filters && options.filters.length) {
          let hasWildcard = false;
          const exts = [];
          options.filters.forEach((f) => {
            (f.extensions || []).forEach((e) => {
              const s = String(e || '').trim();
              if (!s) return;
              if (s === '*' || s === '*.*') {
                hasWildcard = true;
              } else {
                const clean = s.replace(/^\./, '');
                exts.push(`.${clean.toLowerCase()}`, `.${clean.toUpperCase()}`);
              }
            });
          });
          if (!hasWildcard && exts.length) {
            inp.accept = Array.from(new Set(exts)).join(',');
          }
        }
        let finished = false;
        const cleanup = () => {
          if (cancelPendingOpenFile === cancelSelf) cancelPendingOpenFile = null;
          if (inp.parentNode) inp.parentNode.removeChild(inp);
        };
        const cancelSelf = () => {
          if (finished) return;
          finished = true;
          cleanup();
          resolve({ canceled: true });
        };
        cancelPendingOpenFile = cancelSelf;
        inp.addEventListener('cancel', cancelSelf);
        inp.addEventListener('change', async () => {
          if (finished) return;
          finished = true;
          const file = inp.files && inp.files[0];
          if (!file) {
            cleanup();
            return resolve({ canceled: true });
          }
          try {
            const buf = new Uint8Array(await file.arrayBuffer());
            cleanup();
            if (options.asText) {
              const text = root.XdfParser
                ? root.XdfParser.decodeXdfBytes(buf)
                : new TextDecoder('utf-8').decode(buf);
              return resolve({ canceled: false, filePath: '', fileName: file.name, dirPath: '', text });
            }
            return resolve({ canceled: false, filePath: '', fileName: file.name, dirPath: '', bytes: Array.from(buf) });
          } catch (err) {
            cleanup();
            resolve({ canceled: true, error: err.message });
          }
        });
        document.body.appendChild(inp);
        inp.click();
      });
    },
    saveNewBin: async (options = {}) => {
      const baseName = options.originalName || 'honda_rom.bin';
      const suggested = root.HondaRom
        ? root.HondaRom.suggestNextTunedFileName(baseName, [])
        : `tuned_${baseName}`;
      const blob = new Blob([new Uint8Array(options.bytes || [])], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = suggested;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return { ok: true, canceled: false, filePath: '', fileName: suggested, dirPath: '' };
    },
    romLibraryScanFolder: async () => ({ ok: false, binFiles: [], xdfFiles: [] }),
    ecmLibraryList: async () => {
      try {
        return await apiJson('/api/ecm-library');
      } catch (err) {
        return { ok: false, totalModels: 0, readyCount: 0, entries: [], isAdmin: false, error: err.message };
      }
    },
    ecmLibraryReadFile: async ({ fileName = '', asText = false } = {}) => {
      try {
        const q = `/api/ecm-library/file?name=${encodeURIComponent(fileName)}&asText=${asText ? '1' : '0'}`;
        const res = await fetch(q);
        if (!res.ok) {
          let errMsg = `HTTP ${res.status}`;
          try {
            const j = await res.json();
            if (j && j.error) errMsg = j.error;
          } catch (_) {}
          return { ok: false, error: errMsg };
        }
        if (asText) {
          return await res.json();
        }
        const buf = new Uint8Array(await res.arrayBuffer());
        return { ok: true, fileName, sizeBytes: buf.length, bytes: Array.from(buf) };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },
    ecmLibraryUpload: async (payload = {}) => {
      try {
        const res = await fetch('/api/ecm-library/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        return await res.json();
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },
    ecmLibraryDelete: async (payload = {}) => {
      try {
        const res = await fetch('/api/ecm-library/delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
        return await res.json();
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },
    saveFile: async (options = {}) => {
      const fileName = options.defaultPath || 'download.txt';
      const blob = options.isText
        ? new Blob([String(options.text || '')], { type: 'text/plain;charset=utf-8' })
        : new Blob([new Uint8Array(options.bytes || [])], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      return { canceled: false, fileName };
    },

    listSerialPorts: async () => {
      try {
        return await apiJson('/api/ports');
      } catch (_) {
        return [];
      }
    },

    setPreferredSerialPort: async () => true,

    elmWifiConnect: async (opts) => {
      const nativeElmWifi = root.Capacitor &&
        ((typeof root.Capacitor.isNativePlatform === 'function' && root.Capacitor.isNativePlatform()) || root.Capacitor.isNative) &&
        root.Capacitor.Plugins && root.Capacitor.Plugins.ElmWifi;
      if (nativeElmWifi) {
        try {
          return await nativeElmWifi.connect({
            host: (opts && opts.host) ? String(opts.host).trim() : '192.168.0.10',
            port: Number(opts && opts.port) || 35000,
            autoScan: opts && opts.autoScan !== undefined ? Boolean(opts.autoScan) : true,
            keepAwake: opts && opts.keepAwake !== undefined ? Boolean(opts.keepAwake) : true
          });
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      }
      try {
        return await apiJson('/api/elm-wifi/connect', {
          method: 'POST',
          body: JSON.stringify(opts || {})
        });
      } catch (err) {
        return {
          ok: false,
          error: `ELM327 Wi-Fi TCP ใช้งานได้เมื่อเปิดผ่านโปรแกรม Desktop หรือ Local Server (${err.message}) — บนหน้าเว็บสาธารณะ HTTPS สามารถต่อสาย USB/Bluetooth ผ่านปุ่ม "เชื่อมต่อ COM" บน Chrome/Edge หรือใช้โหมดจำลองได้ทันที`
        };
      }
    },

    elmWifiAutoScan: async (opts) => {
      const nativeElmWifi = root.Capacitor &&
        ((typeof root.Capacitor.isNativePlatform === 'function' && root.Capacitor.isNativePlatform()) || root.Capacitor.isNative) &&
        root.Capacitor.Plugins && root.Capacitor.Plugins.ElmWifi;
      if (nativeElmWifi && typeof nativeElmWifi.autoScan === 'function') {
        try {
          return await nativeElmWifi.autoScan({
            host: (opts && opts.host) ? String(opts.host).trim() : '192.168.0.10',
            port: Number(opts && opts.port) || 35000
          });
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      }
      return {
        ok: false,
        error: 'การสแกนหา IP ELM327 Wi-Fi อัตโนมัติรองรับเต็มรูปแบบบนแอป iOS (.ipa) — บนเว็บกรุณากรอก IP เช่น 192.168.0.10 พอร์ต 35000'
      };
    },

    elmWifiCommand: async (cmd, timeoutMs) => {
      const nativeElmWifi = root.Capacitor &&
        ((typeof root.Capacitor.isNativePlatform === 'function' && root.Capacitor.isNativePlatform()) || root.Capacitor.isNative) &&
        root.Capacitor.Plugins && root.Capacitor.Plugins.ElmWifi;
      if (nativeElmWifi) {
        try {
          const payload = { cmd: String(cmd || '') };
          if (Number.isFinite(Number(timeoutMs))) payload.timeoutMs = Number(timeoutMs);
          return await nativeElmWifi.command(payload);
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err) };
        }
      }
      try {
        const bodyObj = { cmd };
        if (Number.isFinite(Number(timeoutMs))) bodyObj.timeoutMs = Number(timeoutMs);
        return await apiJson('/api/elm-wifi/command', {
          method: 'POST',
          body: JSON.stringify(bodyObj)
        });
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    elmWifiCommandBatch: async (commands, timeoutMs) => {
      const list = Array.isArray(commands) ? commands.filter(Boolean) : [];
      if (!list.length) return { ok: true, results: [], totalMs: 0, avgRttMs: 0 };
      const nativeElmWifi = root.Capacitor &&
        ((typeof root.Capacitor.isNativePlatform === 'function' && root.Capacitor.isNativePlatform()) || root.Capacitor.isNative) &&
        root.Capacitor.Plugins && root.Capacitor.Plugins.ElmWifi;
      if (nativeElmWifi && typeof nativeElmWifi.commandBatch === 'function') {
        try {
          const payload = { commands: list };
          if (Number.isFinite(Number(timeoutMs))) payload.timeoutMs = Number(timeoutMs);
          return await nativeElmWifi.commandBatch(payload);
        } catch (err) {
          return { ok: false, error: err && err.message ? err.message : String(err), results: [] };
        }
      }
      // Graceful fallback on Web/Desktop server
      const results = [];
      const t0 = Date.now();
      for (const c of list) {
        const st = Date.now();
        const r = await root.ecuAPI.elmWifiCommand(c, timeoutMs);
        results.push({ cmd: c, ok: Boolean(r && r.ok), response: (r && r.response) || '', error: (r && r.error) || '', rttMs: Date.now() - st });
      }
      const totalMs = Math.max(1, Date.now() - t0);
      return { ok: true, results, totalMs, avgRttMs: Math.round((totalMs / list.length) * 10) / 10 };
    },

    onElmWifiDisconnected: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const nativeElmWifi = root.Capacitor &&
        ((typeof root.Capacitor.isNativePlatform === 'function' && root.Capacitor.isNativePlatform()) || root.Capacitor.isNative) &&
        root.Capacitor.Plugins && root.Capacitor.Plugins.ElmWifi;
      if (nativeElmWifi && typeof nativeElmWifi.addListener === 'function') {
        let handle = null;
        try {
          const p = nativeElmWifi.addListener('wifiDisconnected', (ev) => cb(ev || {}));
          if (p && typeof p.then === 'function') {
            p.then((h) => { handle = h; }).catch(() => {});
          } else {
            handle = p;
          }
        } catch (_) {}
        return () => {
          try { if (handle && typeof handle.remove === 'function') handle.remove(); } catch (_) {}
        };
      }
      return () => {};
    },

    elmWifiDisconnect: async () => {
      const nativeElmWifi = root.Capacitor &&
        ((typeof root.Capacitor.isNativePlatform === 'function' && root.Capacitor.isNativePlatform()) || root.Capacitor.isNative) &&
        root.Capacitor.Plugins && root.Capacitor.Plugins.ElmWifi;
      if (nativeElmWifi) {
        try {
          return await nativeElmWifi.disconnect();
        } catch (_) {
          return { ok: true };
        }
      }
      try {
        return await apiJson('/api/elm-wifi/disconnect', { method: 'POST' });
      } catch (_) {
        return { ok: true };
      }
    },

    j2534Discover: async () => {
      try {
        return await apiJson('/api/j2534/discover');
      } catch (_) {
        return [];
      }
    },

    j2534Connect: async (opts) => {
      try {
        return await apiJson('/api/j2534/connect', {
          method: 'POST',
          body: JSON.stringify(opts || {})
        });
      } catch (err) {
        return {
          ok: false,
          error: `สาย J2534 PassThru ต้องใช้งานผ่านโปรแกรม Desktop บน Windows (${err.message}) — บนหน้าเว็บสาธารณะ HTTPS แนะนำต่อสาย ELM327 USB/Bluetooth ผ่าน "เชื่อมต่อ COM" หรือใช้งานโหมดจำลอง`
        };
      }
    },

    j2534ObdRequest: async (cmdHex) => {
      try {
        return await apiJson('/api/j2534/obd', {
          method: 'POST',
          body: JSON.stringify({ cmdHex })
        });
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    j2534Disconnect: async () => {
      try {
        return await apiJson('/api/j2534/disconnect', { method: 'POST' });
      } catch (_) {
        return { ok: true };
      }
    },

    ecuDbList: async () => ({ ok: true, customDb: {}, builtinCount: 0 }),
    ecuDbRegister: async () => ({ ok: false, error: 'การลงทะเบียนกล่อง ECU ทำได้เฉพาะในโปรแกรม Desktop (.exe)' }),
    ftdiDiscover: async () => {
      try {
        const r = await apiJson('/api/ecu/hondaecu/status');
        return (r && r.ftdi) ? r.ftdi : { dllLoaded: false, devices: [] };
      } catch (_) {
        return { dllLoaded: false, devices: [] };
      }
    },
    ftdiProbe: async () => ({ ok: false, error: 'ใช้โหมด Web Serial K-Line บนหน้าเว็บแทน' }),
    ftdiReadRom: async () => ({ ok: false, blocked: true, error: 'ใช้ปุ่มดูดผ่าน Web Serial หรือ Local HondaECU Bridge แทน' }),
    ftdiCancelReadRom: async () => ({ ok: true }),
    hondaEcuDetect: async () => {
      try {
        const r = await apiJson('/api/ecu/hondaecu/status');
        if (r && r.hondaEcu) {
          return Object.assign({ bridgeAvailable: Boolean(r.bridgeAvailable), ftdi: r.ftdi || { devices: [] } }, r.hondaEcu);
        }
        return { found: false, bridgeAvailable: false, recommendedPath: '', candidates: [], pythonPath: null };
      } catch (_) {
        return { found: false, bridgeAvailable: false, recommendedPath: '', candidates: [], pythonPath: null };
      }
    },
    hondaEcuRun: async (opts = {}) => {
      if (String(opts.action || '').toLowerCase() !== 'read') {
        return { ok: false, blocked: true, error: 'การอัดไฟล์ลงกล่องผ่าน HondaECU ใช้งานได้เฉพาะบนโปรแกรม Desktop (.exe) เพื่อความปลอดภัย' };
      }
      try {
        const res = await fetch('/api/ecu/hondaecu/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            toolPath: opts.toolPath || '',
            romSizeKb: opts.romSizeKb || 64,
            deviceIndex: opts.deviceIndex || 0
          })
        });
        const j = await res.json().catch(() => null);
        if (j) return j;
        return { ok: false, error: `Local HondaECU Bridge ตอบกลับผิดพลาด (HTTP ${res.status})` };
      } catch (err) {
        return { ok: false, error: `ไม่สามารถติดต่อ Local HondaECU Bridge ได้: ${err.message}` };
      }
    },
    hondaEcuOpenDownloadGuide: async () => {
      try { window.open('https://github.com/MCUInnovations/HondaECU/releases', '_blank', 'noopener,noreferrer'); } catch (_) {}
      return { ok: true };
    },
    getPowerState: async () => {
      try {
        if (navigator.getBattery) {
          const b = await navigator.getBattery();
          return { ok: true, onBattery: !b.charging, level: b.level };
        }
      } catch (_) {}
      return { ok: true, onBattery: false };
    },
    ftdiLiveStart: async () => ({ ok: false, error: 'การเชื่อมต่อสาย FTDI D2XX โดยตรงใช้งานได้เฉพาะในโปรแกรม Desktop (.exe)' }),
    ftdiLiveStop: async () => ({ ok: true, wasActive: false }),
    ftdiLiveStatus: async () => ({ active: false }),
    ftdiLiveReadDtcs: async () => ({ ok: false }),
    ftdiLiveClearDtcs: async () => ({ ok: false }),
    ftdiLiveRescan: async () => ({ ok: false }),
    onFtdiLiveEvent: () => () => {},
    licenseGetStatus: async () => ({ activated: true, mode: 'web' }),
    licenseActivate: async () => ({ ok: true, status: { activated: true, mode: 'web' } }),
    licenseDeactivate: async () => ({ ok: true, status: { activated: true, mode: 'web' } }),
    updaterGetState: async () => ({
      currentVersion: (root.ReleaseConfig && root.ReleaseConfig.APP_VERSION) || '1.6.3',
      isPackaged: false,
      phase: 'web',
      recommendUpdate: false,
      message: 'บนเว็บอัปเดตอัตโนมัติเสมอเมื่อรีเฟรชหน้า',
      changelogs: (root.ReleaseConfig && root.ReleaseConfig.CHANGELOGS) || []
    }),
    updaterCheck: async () => ({ ok: true }),
    updaterSetServerUrl: async () => ({ ok: false }),
    updaterOpenCustomDownload: async () => ({ ok: false }),
    updaterDownload: async () => ({ ok: false }),
    updaterInstall: async () => ({ ok: false }),
    updaterOpenReleases: async () => ({ ok: false }),
    onUpdaterStatus: () => () => {},
    fetchAnnouncements: async () => {
      try {
        return await apiJson('/api/announcements?platform=web');
      } catch (_) {
        return { ok: false, announcements: [] };
      }
    },
    sendPresenceHeartbeat: async (payload = {}) => {
      try {
        const res = await fetch('/api/presence/heartbeat', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({ platform: 'web' }, payload || {}))
        });
        return { ok: res.ok };
      } catch (_) {
        return { ok: false };
      }
    },
    openExternalUrl: async (url) => {
      const clean = String(url || '').trim();
      if (!/^https?:\/\//i.test(clean)) return { ok: false };
      try { window.open(clean, '_blank', 'noopener,noreferrer'); } catch (_) {}
      return { ok: true };
    },

    garageLoad: async () => {
      try {
        return await apiJson('/api/garage');
      } catch (_) {
        try {
          const raw = localStorage.getItem(LS_GARAGE_KEY);
          return raw ? JSON.parse(raw) : { activeVehicleId: null, vehicles: [] };
        } catch (__) {
          return { activeVehicleId: null, vehicles: [] };
        }
      }
    },

    garageSave: async (data) => {
      try {
        localStorage.setItem(LS_GARAGE_KEY, JSON.stringify(data || { activeVehicleId: null, vehicles: [] }));
      } catch (_) {}
      try {
        return await apiJson('/api/garage', {
          method: 'POST',
          body: JSON.stringify(data || {})
        });
      } catch (_) {
        return { ok: true };
      }
    }
  };
}(typeof self !== 'undefined' ? self : this));
