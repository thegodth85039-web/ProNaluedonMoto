(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ElmBleTransport = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const KNOWN_ELM_BLE_PROFILES = [
    {
      name: 'Vgate / Viecar / ELM327 FFF0',
      serviceUuid: '0000fff0-0000-1000-8000-00805f9b34fb',
      notifyUuid: '0000fff1-0000-1000-8000-00805f9b34fb',
      writeUuid: '0000fff2-0000-1000-8000-00805f9b34fb'
    },
    {
      name: 'HM-10 / Konnwei FFE0',
      serviceUuid: '0000ffe0-0000-1000-8000-00805f9b34fb',
      notifyUuid: '0000ffe1-0000-1000-8000-00805f9b34fb',
      writeUuid: '0000ffe1-0000-1000-8000-00805f9b34fb'
    },
    {
      name: 'Vgate / Carista / OBDLink 18F0',
      serviceUuid: '000018f0-0000-1000-8000-00805f9b34fb',
      notifyUuid: '00002af0-0000-1000-8000-00805f9b34fb',
      writeUuid: '00002af1-0000-1000-8000-00805f9b34fb'
    },
    {
      name: 'Nordic UART / OBDLink CX',
      serviceUuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
      notifyUuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e',
      writeUuid: '6e400002-b5a3-f393-e0a9-e50e24dcca9e'
    },
    {
      name: 'IOS-Vlink BLE',
      serviceUuid: 'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
      notifyUuid: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f',
      writeUuid: 'bef8d6c9-9c21-4c9e-b632-bd58c1009f9f'
    },
    {
      name: 'Microchip / ISSC Transparent UART',
      serviceUuid: '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      notifyUuid: '49535343-1e4d-4bd9-ba61-23c647249616',
      writeUuid: '49535343-8841-43f4-a8d4-ecbe34729bb3'
    },
    {
      name: 'Generic AE00 BLE UART',
      serviceUuid: '0000ae00-0000-1000-8000-00805f9b34fb',
      notifyUuid: '0000ae02-0000-1000-8000-00805f9b34fb',
      writeUuid: '0000ae01-0000-1000-8000-00805f9b34fb'
    }
  ];

  function expandUuid(uuid) {
    const clean = String(uuid || '').trim().toLowerCase();
    if (!clean) return '';
    if (/^[0-9a-f]{4}$/.test(clean)) {
      return `0000${clean}-0000-1000-8000-00805f9b34fb`;
    }
    if (/^[0-9a-f]{8}$/.test(clean)) {
      return `${clean}-0000-1000-8000-00805f9b34fb`;
    }
    return clean;
  }

  function bytesToBleHex(bytes) {
    if (!bytes) return '';
    const arr = Array.isArray(bytes) || ArrayBuffer.isView(bytes) ? Array.from(bytes) : [];
    return arr.map((b) => (b & 0xFF).toString(16).padStart(2, '0')).join('');
  }

  function asciiToUint8Array(str) {
    const text = String(str || '');
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) {
      out[i] = text.charCodeAt(i) & 0xFF;
    }
    return out;
  }

  function bleHexToAscii(value) {
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') {
      const hex = value.replace(/[^0-9a-fA-F]/g, '');
      let out = '';
      for (let i = 0; i + 1 < hex.length; i += 2) {
        const code = parseInt(hex.slice(i, i + 2), 16);
        if (code >= 0x09 && code <= 0x7E) {
          out += String.fromCharCode(code);
        }
      }
      return out;
    }
    if (value instanceof DataView) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      let out = '';
      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b >= 0x09 && b <= 0x7E) out += String.fromCharCode(b);
      }
      return out;
    }
    if (ArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      let out = '';
      for (let i = 0; i < bytes.length; i++) {
        const b = bytes[i];
        if (b >= 0x09 && b <= 0x7E) out += String.fromCharCode(b);
      }
      return out;
    }
    return '';
  }

  function scoreBleDeviceName(name) {
    const s = String(name || '').trim();
    if (!s) return 0;
    if (/vgate|icar|viecar|obdlink|konnwei|vlink|elm327/i.test(s)) return 100;
    if (/obd|ios-vlink|ble-obd|carista|veepeak|bafx/i.test(s)) return 80;
    if (/ble|uart|bt/i.test(s)) return 30;
    return 10;
  }

  function isCharWritable(ch) {
    const p = (ch && ch.properties) || {};
    return Boolean(p.write || p.writeWithoutResponse);
  }

  function isCharNotifiable(ch) {
    const p = (ch && ch.properties) || {};
    return Boolean(p.notify || p.indicate);
  }

  /**
   * Pick the best ELM327 GATT service + write/notify characteristics from discovered services.
   */
  function selectElmBleCharacteristics(services) {
    const list = Array.isArray(services) ? services : [];
    const normalized = list.map((svc) => ({
      uuid: expandUuid(svc && svc.uuid),
      characteristics: Array.isArray(svc && svc.characteristics)
        ? svc.characteristics.map((ch) => Object.assign({}, ch, { uuid: expandUuid(ch && ch.uuid) }))
        : []
    }));

    // 1. Check known ELM327 BLE service profiles in priority order
    for (const prof of KNOWN_ELM_BLE_PROFILES) {
      const svc = normalized.find((s) => s.uuid === prof.serviceUuid);
      if (!svc) continue;
      const writeCh = svc.characteristics.find((c) => c.uuid === prof.writeUuid && isCharWritable(c))
        || svc.characteristics.find((c) => isCharWritable(c));
      const notifyCh = svc.characteristics.find((c) => c.uuid === prof.notifyUuid && isCharNotifiable(c))
        || svc.characteristics.find((c) => isCharNotifiable(c));
      if (writeCh && notifyCh) {
        const props = writeCh.properties || {};
        return {
          profileName: prof.name,
          serviceUuid: svc.uuid,
          writeUuid: writeCh.uuid,
          notifyUuid: notifyCh.uuid,
          writeWithoutResponse: Boolean(props.writeWithoutResponse && !props.write)
        };
      }
    }

    // 2. Fallback: any service having both a writable and a notifiable characteristic
    for (const svc of normalized) {
      const writeCh = svc.characteristics.find((c) => isCharWritable(c));
      const notifyCh = svc.characteristics.find((c) => isCharNotifiable(c));
      if (writeCh && notifyCh) {
        const props = writeCh.properties || {};
        return {
          profileName: 'Generic BLE UART',
          serviceUuid: svc.uuid,
          writeUuid: writeCh.uuid,
          notifyUuid: notifyCh.uuid,
          writeWithoutResponse: Boolean(props.writeWithoutResponse && !props.write)
        };
      }
    }

    return null;
  }

  function defaultGetCapacitorBle() {
    if (typeof window === 'undefined' || !window.Capacitor) return null;
    const isNative = typeof window.Capacitor.isNativePlatform === 'function'
      ? window.Capacitor.isNativePlatform()
      : Boolean(window.Capacitor.isNative);
    const plugin = window.Capacitor.Plugins && window.Capacitor.Plugins.BluetoothLe;
    if (isNative && plugin) return plugin;
    return null;
  }

  function defaultGetWebBluetooth() {
    if (typeof navigator !== 'undefined' && navigator.bluetooth) return navigator.bluetooth;
    return null;
  }

  class ElmBleTransport {
    constructor(options = {}) {
      this._getNativePlugin = typeof options.getNativePlugin === 'function'
        ? options.getNativePlugin
        : defaultGetCapacitorBle;
      this._getWebBluetooth = typeof options.getWebBluetooth === 'function'
        ? options.getWebBluetooth
        : defaultGetWebBluetooth;
      this.mode = 'none'; // 'capacitor' | 'web-bluetooth' | 'none'
      this.connected = false;
      this.deviceId = '';
      this.deviceName = '';
      this.gatt = null;
      this._rxBuffer = '';
      this._rxWaiter = null;
      this._cmdQueue = Promise.resolve();
      this._nativeNotifListener = null;
      this._nativeDiscListener = null;
      this._webCharWrite = null;
      this._webCharNotify = null;
      this._webNotifHandler = null;
      this._webServer = null;
      this._webDevice = null;
      this._onDisconnectCb = typeof options.onDisconnect === 'function' ? options.onDisconnect : null;
      this._initializedNative = false;
    }

    getBackendType() {
      if (this._getNativePlugin()) return 'capacitor';
      if (this._getWebBluetooth()) return 'web-bluetooth';
      return 'none';
    }

    isSupported() {
      return this.getBackendType() !== 'none';
    }

    async _ensureNativeInit(plugin) {
      if (!this._initializedNative) {
        await plugin.initialize({ androidNeverForLocation: true });
        this._initializedNative = true;
      }
    }

    async scan(timeoutMs = 5000) {
      const plugin = this._getNativePlugin();
      if (!plugin) {
        throw new Error('สแกนรายการล่วงหน้าใช้ในแอป iOS (Capacitor) เท่านั้น — บนเบราว์เซอร์กดปุ่ม "เชื่อมต่อ Bluetooth" ได้เลย');
      }
      await this._ensureNativeInit(plugin);

      const found = new Map();
      const scanListener = await plugin.addListener('onScanResult', (res) => {
        const dev = (res && res.device) || res || {};
        const deviceId = String(dev.deviceId || '').trim();
        if (!deviceId) return;
        const name = String(res.localName || dev.name || '').trim() || `BLE Device (${deviceId.slice(0, 6)})`;
        const prev = found.get(deviceId);
        const rssi = typeof res.rssi === 'number' ? res.rssi : (prev ? prev.rssi : -99);
        const score = scoreBleDeviceName(name);
        if (!prev || name.length > prev.name.length || rssi > prev.rssi) {
          found.set(deviceId, { deviceId, name, rssi, score });
        }
      });

      try {
        await plugin.requestLEScan({ allowDuplicates: false });
        await new Promise((r) => setTimeout(r, Math.max(1200, Number(timeoutMs) || 5000)));
      } finally {
        try { await plugin.stopLEScan(); } catch (_) {}
        try { if (scanListener && scanListener.remove) await scanListener.remove(); } catch (_) {}
      }

      return Array.from(found.values()).sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return (b.rssi || -99) - (a.rssi || -99);
      });
    }

    async connect({ deviceId = '', name = '' } = {}) {
      await this.disconnect();
      const plugin = this._getNativePlugin();

      if (plugin) {
        await this._ensureNativeInit(plugin);
        let targetId = String(deviceId || '').trim();
        let targetName = String(name || '').trim();
        if (!targetId) {
          const picked = await plugin.requestDevice({
            optionalServices: KNOWN_ELM_BLE_PROFILES.map((p) => p.serviceUuid)
          });
          targetId = String(picked && picked.deviceId || '').trim();
          targetName = String((picked && picked.name) || targetName || 'ELM327 BLE');
        }
        if (!targetId) throw new Error('ไม่ได้เลือกอุปกรณ์ Bluetooth BLE');

        this._nativeDiscListener = await plugin.addListener(`disconnected|${targetId}`, () => {
          const wasConnected = this.connected;
          this.connected = false;
          this.mode = 'none';
          if (wasConnected && this._onDisconnectCb) {
            try { this._onDisconnectCb(); } catch (_) {}
          }
        });

        await plugin.connect({ deviceId: targetId, timeout: 10000 });
        if (typeof plugin.discoverServices === 'function') {
          try { await plugin.discoverServices({ deviceId: targetId }); } catch (_) {}
        }
        const svcRes = await plugin.getServices({ deviceId: targetId });
        const gatt = selectElmBleCharacteristics((svcRes && svcRes.services) || []);
        if (!gatt) {
          try { await plugin.disconnect({ deviceId: targetId }); } catch (_) {}
          throw new Error('ไม่พบ Service UART/ELM327 BLE ในอุปกรณ์นี้ (ตรวจให้แน่ใจว่าตัวเสียบเป็น BLE 4.0/5.0 ไม่ใช่ Bluetooth 2.0/3.0)');
        }

        const notifKey = `notification|${targetId}|${gatt.serviceUuid}|${gatt.notifyUuid}`;
        this._nativeNotifListener = await plugin.addListener(notifKey, (ev) => {
          const text = bleHexToAscii(ev && ev.value);
          if (text) {
            this._rxBuffer += text;
            if (this._rxWaiter && this._rxBuffer.includes('>')) {
              const w = this._rxWaiter;
              this._rxWaiter = null;
              w();
            }
          }
        });
        await plugin.startNotifications({
          deviceId: targetId,
          service: gatt.serviceUuid,
          characteristic: gatt.notifyUuid
        });

        this.mode = 'capacitor';
        this.connected = true;
        this.deviceId = targetId;
        this.deviceName = targetName || 'ELM327 BLE';
        this.gatt = gatt;
        this._rxBuffer = '';
        return {
          ok: true,
          mode: 'capacitor',
          deviceId: this.deviceId,
          deviceName: this.deviceName,
          profileName: gatt.profileName
        };
      }

      const webBle = this._getWebBluetooth();
      if (webBle) {
        if (typeof window !== 'undefined' && window.isSecureContext === false) {
          throw new Error('Web Bluetooth ต้องเปิดผ่าน HTTPS (เช่น ลิงก์ Cloudflare) หรือ http://localhost:3000 เท่านั้น');
        }
        const optionalServices = KNOWN_ELM_BLE_PROFILES.map((p) => p.serviceUuid);
        const device = await webBle.requestDevice({
          acceptAllDevices: true,
          optionalServices
        });
        const server = await device.gatt.connect();
        const webSvcs = [];
        for (const prof of KNOWN_ELM_BLE_PROFILES) {
          try {
            const svc = await server.getPrimaryService(prof.serviceUuid);
            const chars = await svc.getCharacteristics();
            webSvcs.push({
              uuid: svc.uuid,
              characteristics: chars.map((c) => ({ uuid: c.uuid, properties: c.properties, _ref: c }))
            });
          } catch (_) {}
        }
        let gatt = selectElmBleCharacteristics(webSvcs);
        if (!gatt && typeof server.getPrimaryServices === 'function') {
          try {
            const allSvcs = await server.getPrimaryServices();
            for (const svc of allSvcs || []) {
              const normId = expandUuid(svc.uuid);
              if (webSvcs.some((s) => expandUuid(s.uuid) === normId)) continue;
              try {
                const chars = await svc.getCharacteristics();
                webSvcs.push({
                  uuid: svc.uuid,
                  characteristics: chars.map((c) => ({ uuid: c.uuid, properties: c.properties, _ref: c }))
                });
              } catch (_) {}
            }
            gatt = selectElmBleCharacteristics(webSvcs);
          } catch (_) {}
        }
        if (!gatt) {
          try { server.disconnect(); } catch (_) {}
          throw new Error('ไม่พบ Service ELM327 BLE ในอุปกรณ์นี้ (ตรวจให้แน่ใจว่าตัวเสียบเป็น BLE 4.0/5.0 ไม่ใช่ Bluetooth 2.0/3.0)');
        }
        const matchedSvc = webSvcs.find((s) => expandUuid(s.uuid) === gatt.serviceUuid);
        const writeChObj = matchedSvc.characteristics.find((c) => expandUuid(c.uuid) === gatt.writeUuid)._ref;
        const notifyChObj = matchedSvc.characteristics.find((c) => expandUuid(c.uuid) === gatt.notifyUuid)._ref;

        await notifyChObj.startNotifications();
        this._webNotifHandler = (ev) => {
          const val = ev && ev.target && ev.target.value;
          const text = bleHexToAscii(val);
          if (text) {
            this._rxBuffer += text;
            if (this._rxWaiter && this._rxBuffer.includes('>')) {
              const w = this._rxWaiter;
              this._rxWaiter = null;
              w();
            }
          }
        };
        notifyChObj.addEventListener('characteristicvaluechanged', this._webNotifHandler);

        device.addEventListener('gattserverdisconnected', () => {
          const wasConnected = this.connected;
          this.connected = false;
          this.mode = 'none';
          if (wasConnected && this._onDisconnectCb) {
            try { this._onDisconnectCb(); } catch (_) {}
          }
        });

        this.mode = 'web-bluetooth';
        this.connected = true;
        this.deviceId = device.id || 'web-ble';
        this.deviceName = device.name || 'ELM327 BLE';
        this.gatt = gatt;
        this._webDevice = device;
        this._webServer = server;
        this._webCharWrite = writeChObj;
        this._webCharNotify = notifyChObj;
        this._rxBuffer = '';
        return {
          ok: true,
          mode: 'web-bluetooth',
          deviceId: this.deviceId,
          deviceName: this.deviceName,
          profileName: gatt.profileName
        };
      }

      throw new Error('อุปกรณ์หรือเบราว์เซอร์นี้ไม่รองรับ Bluetooth Low Energy (BLE)');
    }

    sendCommand(cmd, timeoutMs = 1500) {
      const task = this._cmdQueue.then(() => this._execCommand(cmd, timeoutMs));
      this._cmdQueue = task.catch(() => {});
      return task;
    }

    async _execCommand(cmd, timeoutMs = 1500) {
      if (!this.connected || !this.gatt) {
        return 'ERROR: NOT CONNECTED';
      }
      this._rxBuffer = '';
      const rawBytes = asciiToUint8Array(`${String(cmd || '').trim()}\r`);
      const CHUNK = 20;

      if (this.mode === 'capacitor') {
        const plugin = this._getNativePlugin();
        if (!plugin) return 'ERROR: BLE PLUGIN UNAVAILABLE';
        for (let off = 0; off < rawBytes.length; off += CHUNK) {
          const slice = rawBytes.slice(off, off + CHUNK);
          const hexVal = bytesToBleHex(slice);
          const payload = {
            deviceId: this.deviceId,
            service: this.gatt.serviceUuid,
            characteristic: this.gatt.writeUuid,
            value: hexVal
          };
          if (this.gatt.writeWithoutResponse && typeof plugin.writeWithoutResponse === 'function') {
            await plugin.writeWithoutResponse(payload);
          } else {
            await plugin.write(payload);
          }
        }
      } else if (this.mode === 'web-bluetooth' && this._webCharWrite) {
        for (let off = 0; off < rawBytes.length; off += CHUNK) {
          const slice = rawBytes.slice(off, off + CHUNK);
          if (this.gatt.writeWithoutResponse && typeof this._webCharWrite.writeValueWithoutResponse === 'function') {
            await this._webCharWrite.writeValueWithoutResponse(slice);
          } else if (typeof this._webCharWrite.writeValueWithResponse === 'function') {
            await this._webCharWrite.writeValueWithResponse(slice);
          } else if (typeof this._webCharWrite.writeValue === 'function') {
            await this._webCharWrite.writeValue(slice);
          } else {
            throw new Error('Web Bluetooth Characteristic ไม่มีเมธอด writeValue');
          }
        }
      } else {
        return 'ERROR: BLE NOT READY';
      }

      const limit = Math.max(150, Number(timeoutMs) || 1200);
      if (!this._rxBuffer.includes('>')) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (this._rxWaiter === finish) this._rxWaiter = null;
            resolve();
          };
          const timer = setTimeout(finish, limit);
          this._rxWaiter = finish;
          if (this._rxBuffer.includes('>')) finish();
        });
      }
      return this._rxBuffer;
    }

    async disconnect() {
      const prevMode = this.mode;
      const prevDevId = this.deviceId;
      const prevGatt = this.gatt;
      this.connected = false;
      this.mode = 'none';
      this.deviceId = '';
      this.deviceName = '';
      this.gatt = null;
      this._rxBuffer = '';

      if (prevMode === 'capacitor') {
        const plugin = this._getNativePlugin();
        if (plugin && prevDevId) {
          if (prevGatt) {
            try {
              await plugin.stopNotifications({
                deviceId: prevDevId,
                service: prevGatt.serviceUuid,
                characteristic: prevGatt.notifyUuid
              });
            } catch (_) {}
          }
          try { await plugin.disconnect({ deviceId: prevDevId }); } catch (_) {}
        }
        try { if (this._nativeNotifListener && this._nativeNotifListener.remove) await this._nativeNotifListener.remove(); } catch (_) {}
        try { if (this._nativeDiscListener && this._nativeDiscListener.remove) await this._nativeDiscListener.remove(); } catch (_) {}
        this._nativeNotifListener = null;
        this._nativeDiscListener = null;
      } else if (prevMode === 'web-bluetooth') {
        try {
          if (this._webCharNotify && this._webNotifHandler && typeof this._webCharNotify.removeEventListener === 'function') {
            this._webCharNotify.removeEventListener('characteristicvaluechanged', this._webNotifHandler);
          }
        } catch (_) {}
        try { if (this._webCharNotify) await this._webCharNotify.stopNotifications(); } catch (_) {}
        try { if (this._webServer && this._webServer.connected) this._webServer.disconnect(); } catch (_) {}
        this._webCharWrite = null;
        this._webCharNotify = null;
        this._webNotifHandler = null;
        this._webServer = null;
        this._webDevice = null;
      }
      return { ok: true };
    }
  }

  return {
    KNOWN_ELM_BLE_PROFILES,
    expandUuid,
    bytesToBleHex,
    bleHexToAscii,
    scoreBleDeviceName,
    selectElmBleCharacteristics,
    ElmBleTransport
  };
}));
