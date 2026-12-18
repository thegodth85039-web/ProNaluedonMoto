(function (root) {
  'use strict';

  // Only activate in browser mode when Electron preload bridge is absent
  if (typeof root.ecuAPI !== 'undefined') return;

  const LS_GARAGE_KEY = 'pronaluedon_garage_v1';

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

    elmWifiCommand: async (cmd) => {
      try {
        return await apiJson('/api/elm-wifi/command', {
          method: 'POST',
          body: JSON.stringify({ cmd })
        });
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },

    elmWifiDisconnect: async () => {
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
    ftdiDiscover: async () => ({ dllLoaded: false, devices: [] }),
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
      currentVersion: (root.ReleaseConfig && root.ReleaseConfig.APP_VERSION) || '1.2.0',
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
