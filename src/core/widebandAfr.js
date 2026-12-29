/**
 * Wideband AFR USB/Serial Protocol Parser & Stream Manager
 * Supports real hardware wideband controllers over a dedicated second Serial/Web Serial port:
 *  - AEM UEGO (30-4110) / AEM X-Series (30-0300, 30-0310): 9600 baud ASCII
 *  - Innovate Motorsports MTS ISP2 Binary (LC-1, LC-2, MTX-L, LM-2): 19200 baud binary
 *  - 14Point7 Spartan 2 / Spartan 3 / Spartan 3 Lite: 19200 or 115200 baud ASCII
 *  - Generic Serial ASCII (AFR or Lambda): configurable baud
 *
 * STRICT HARDWARE TRUTH RULE:
 *  - Never fabricates or extrapolates AFR values.
 *  - Out-of-range, warmup, calibration, free-air, or corrupt frames never return fake ready AFR.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.WidebandAfr = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FUEL_PRESETS = Object.freeze({
    gasoline: { id: 'gasoline', label: 'เบนซิน E0 (14.7)', stoich: 14.7 },
    e10: { id: 'e10', label: 'แก๊สโซฮอล์ 91/95 E10 (14.1)', stoich: 14.1 },
    e20: { id: 'e20', label: 'แก๊สโซฮอล์ E20 (13.8)', stoich: 13.8 },
    e85: { id: 'e85', label: 'น้ำมัน E85 (9.8)', stoich: 9.8 }
  });

  const PROTOCOL_PROFILES = Object.freeze({
    aem: {
      id: 'aem',
      name: 'AEM UEGO / X-Series (30-4110 / 30-0300)',
      defaultBaud: 9600,
      mode: 'ascii',
      hint: 'ต่อสาย RS-232/Serial สีน้ำเงินของเกจ AEM ผ่าน USB-to-Serial (9600 baud, 8N1)'
    },
    innovate: {
      id: 'innovate',
      name: 'Innovate LC-1 / LC-2 / MTX-L / LM-2 (MTS Binary)',
      defaultBaud: 19200,
      mode: 'binary',
      hint: 'ต่อสาย Serial OUT ของกล่อง Innovate ผ่าน USB-to-Serial (19200 baud, MTS ISP2 Binary)'
    },
    spartan: {
      id: 'spartan',
      name: '14Point7 Spartan 2 / Spartan 3',
      defaultBaud: 19200,
      mode: 'ascii',
      hint: 'ต่อพอร์ต USB/Serial ของ Spartan 2/3 (19200 หรือ 115200 baud ASCII)'
    },
    generic: {
      id: 'generic',
      name: 'Wideband ASCII ทั่วไป (AFR / Lambda)',
      defaultBaud: 9600,
      mode: 'ascii',
      hint: 'อ่านค่าตัวเลข AFR (เช่น 13.25) หรือ Lambda (เช่น 0.90) ทีละบรรทัดจากพอร์ต Serial'
    }
  });

  function resolveStoich(fuelType, customStoich) {
    const custom = Number(customStoich);
    if (Number.isFinite(custom) && custom >= 6.0 && custom <= 20.0) {
      return Math.round(custom * 100) / 100;
    }
    const preset = FUEL_PRESETS[String(fuelType || 'gasoline').toLowerCase()];
    return preset ? preset.stoich : 14.7;
  }

  function clampRound(val, digits = 2) {
    const factor = Math.pow(10, digits);
    return Math.round(val * factor) / factor;
  }

  function bytesToHex(bytes) {
    if (!bytes || !bytes.length) return '';
    const out = [];
    for (let i = 0; i < bytes.length; i++) {
      out.push((bytes[i] & 0xFF).toString(16).toUpperCase().padStart(2, '0'));
    }
    return out.join(' ');
  }

  /**
   * Parse a single ASCII line from AEM, Spartan, or Generic wideband serial controllers.
   * Returns null if line is empty/corrupt/unrecognized, or a structured reading object.
   */
  function parseAsciiLine(line, options = {}) {
    const raw = String(line || '').replace(/[\r\n\0]+/g, '').trim();
    if (!raw) return null;

    const protocol = String(options.protocol || 'aem').toLowerCase();
    const stoich = resolveStoich(options.fuelType, options.stoich);

    // Check explicit sensor warmup / error / free-air status strings
    if (/warm|heat|htr/i.test(raw)) {
      return {
        valid: false,
        status: 'warmup',
        statusText: 'กำลังอุ่นหัววัด O2 (Warmup)',
        afr: null,
        lambda: null,
        stoich,
        rawText: raw
      };
    }
    if (/err|fault|open|short/i.test(raw)) {
      return {
        valid: false,
        status: 'error',
        statusText: `หัววัดแจ้งข้อผิดพลาด (${raw.slice(0, 28)})`,
        afr: null,
        lambda: null,
        stoich,
        rawText: raw
      };
    }
    if (/air|o2%|free/i.test(raw)) {
      return {
        valid: false,
        status: 'free_air',
        statusText: 'อากาศอิสระ / Free Air (Lean เกินช่วง)',
        afr: null,
        lambda: null,
        stoich,
        rawText: raw
      };
    }

    // 14Point7 Spartan 3 format: "0:a:14.70" or "0:l:1.000" or "AFR 14.70" or "Lambda 0.90"
    let spartanMatch = raw.match(/^(?:\d+:)?([al])\s*[:=\s]\s*(-?\d+(?:\.\d+)?)$/i);
    if (spartanMatch) {
      const kind = spartanMatch[1].toLowerCase();
      const num = Number(spartanMatch[2]);
      if (!Number.isFinite(num)) return null;
      if (kind === 'l') {
        if (num < 0.45 || num > 2.20) return null;
        return {
          valid: true,
          status: 'ready',
          statusText: 'พร้อมใช้งาน (Wideband)',
          afr: clampRound(num * stoich, 2),
          lambda: clampRound(num, 3),
          stoich,
          rawText: raw
        };
      }
      if (num < 6.0 || num > 25.0) return null;
      return {
        valid: true,
        status: 'ready',
        statusText: 'พร้อมใช้งาน (Wideband)',
        afr: clampRound(num, 2),
        lambda: clampRound(num / stoich, 3),
        stoich,
        rawText: raw
      };
    }

    // Tagged ASCII: "AFR:13.25", "AFR=13.2", "AFR 13.2", "LAMBDA:0.90", "LAM=0.89"
    const lamTag = raw.match(/(?:lambda|lam)\s*[:=\s]\s*(\d+(?:\.\d+)?)/i);
    if (lamTag) {
      const lam = Number(lamTag[1]);
      if (Number.isFinite(lam) && lam >= 0.45 && lam <= 2.20) {
        return {
          valid: true,
          status: 'ready',
          statusText: 'พร้อมใช้งาน (Wideband)',
          afr: clampRound(lam * stoich, 2),
          lambda: clampRound(lam, 3),
          stoich,
          rawText: raw
        };
      }
      return null;
    }

    const afrTag = raw.match(/afr\s*[:=\s]\s*(\d+(?:\.\d+)?)/i);
    if (afrTag) {
      const afrVal = Number(afrTag[1]);
      if (Number.isFinite(afrVal) && afrVal >= 6.0 && afrVal <= 25.0) {
        return {
          valid: true,
          status: 'ready',
          statusText: 'พร้อมใช้งาน (Wideband)',
          afr: clampRound(afrVal, 2),
          lambda: clampRound(afrVal / stoich, 3),
          stoich,
          rawText: raw
        };
      }
      return null;
    }

    // Plain numeric or CSV line (e.g. AEM "14.7", "13.25", "0.90", or "13.25,0.90")
    const firstToken = raw.split(/[,\t; ]+/)[0];
    if (!/^\d+(?:\.\d+)?$/.test(firstToken)) return null;
    const val = Number(firstToken);
    if (!Number.isFinite(val)) return null;

    // Auto-detect Lambda (0.50 .. 1.99) vs AFR (6.5 .. 24.5)
    if (val >= 0.50 && val <= 1.99) {
      // AEM / Generic configured in Lambda mode
      return {
        valid: true,
        status: 'ready',
        statusText: 'พร้อมใช้งาน (Wideband Lambda)',
        afr: clampRound(val * stoich, 2),
        lambda: clampRound(val, 3),
        stoich,
        rawText: raw
      };
    }
    if (val >= 6.5 && val <= 24.5) {
      // Note: AEM 30-4110 outputs gasoline-scaled AFR (stoich 14.7). If user chose E20/E85,
      // convert via gasoline lambda when protocol === 'aem' and user selected non-gasoline fuel.
      if (protocol === 'aem' && Math.abs(stoich - 14.7) > 0.05) {
        const lam = val / 14.7;
        return {
          valid: true,
          status: 'ready',
          statusText: 'พร้อมใช้งาน (AEM Wideband)',
          afr: clampRound(lam * stoich, 2),
          lambda: clampRound(lam, 3),
          stoich,
          rawText: raw
        };
      }
      return {
        valid: true,
        status: 'ready',
        statusText: 'พร้อมใช้งาน (Wideband)',
        afr: clampRound(val, 2),
        lambda: clampRound(val / stoich, 3),
        stoich,
        rawText: raw
      };
    }

    return null;
  }

  /**
   * Parse one complete Innovate Motorsports MTS ISP2 binary packet (header + payload bytes).
   * Header (2 bytes): (b0 & 0xA2) === 0xA2 and (b1 & 0x80) === 0x80
   *   wordCount = ((b0 & 0x01) << 7) | (b1 & 0x7F)
   *   totalLength = 2 + wordCount * 2
   * LC-1 / LC-2 / MTX-L channel block (4 bytes inside payload):
   *   (p0 & 0xC2) === 0x42 (bit7=0, bit6=1, bit1=1)
   *   statusFunc = (p0 >> 2) & 0x07
   *   afMult = ((p0 & 0x01) << 7) | (p1 & 0x7F)  (device stoich * 10, e.g. 147 = 14.7)
   *   raw13 = ((p2 & 0x3F) << 7) | (p3 & 0x7F)
   *   when statusFunc === 0: Lambda = (raw13 + 500) / 1000
   */
  function parseInnovateMtsPacket(packetBytes, options = {}) {
    if (!packetBytes || packetBytes.length < 6) return null;
    const b0 = packetBytes[0] & 0xFF;
    const b1 = packetBytes[1] & 0xFF;
    if ((b0 & 0xA2) !== 0xA2 || (b1 & 0x80) !== 0x80) return null;

    const wordCount = ((b0 & 0x01) << 7) | (b1 & 0x7F);
    const totalLen = 2 + wordCount * 2;
    if (wordCount < 2 || packetBytes.length < totalLen) return null;

    const userStoich = options.customStoich || options.fuelType
      ? resolveStoich(options.fuelType, options.stoich)
      : null;

    // Scan 2-byte words in payload for an LC-1/LC-2/MTX-L 2-word (4-byte) lambda block
    for (let off = 2; off + 3 < totalLen; off += 2) {
      const p0 = packetBytes[off] & 0xFF;
      const p1 = packetBytes[off + 1] & 0xFF;
      const p2 = packetBytes[off + 2] & 0xFF;
      const p3 = packetBytes[off + 3] & 0xFF;
      // Payload bytes in ISP2 must all have MSB = 0
      if ((p0 & 0x80) || (p1 & 0x80) || (p2 & 0x80) || (p3 & 0x80)) continue;
      // LC-1 / LC-2 wideband header signature: bit6=1, bit1=1 => (p0 & 0x42) === 0x42
      if ((p0 & 0x42) !== 0x42) continue;

      const statusFunc = (p0 >> 2) & 0x07;
      const afMult = ((p0 & 0x01) << 7) | (p1 & 0x7F);
      const deviceStoich = (afMult >= 60 && afMult <= 200) ? (afMult / 10) : 14.7;
      const stoich = userStoich !== null ? userStoich : deviceStoich;
      const raw13 = ((p2 & 0x3F) << 7) | (p3 & 0x7F);
      const rawHex = bytesToHex(packetBytes.slice(0, totalLen));

      if (statusFunc === 0) {
        const lambda = (raw13 + 500) / 1000;
        if (lambda < 0.45 || lambda > 2.20) {
          return {
            valid: false,
            status: 'free_air',
            statusText: `Innovate นอกช่วงวัด (λ=${lambda.toFixed(3)})`,
            afr: null,
            lambda: null,
            stoich,
            rawHex
          };
        }
        return {
          valid: true,
          status: 'ready',
          statusText: 'พร้อมใช้งาน (Innovate MTS)',
          afr: clampRound(lambda * stoich, 2),
          lambda: clampRound(lambda, 3),
          stoich,
          deviceStoich,
          rawHex
        };
      }
      if (statusFunc === 1) {
        const o2Pct = clampRound(raw13 / 10, 1);
        return {
          valid: false,
          status: 'free_air',
          statusText: `Innovate อากาศอิสระ (O2 ${o2Pct}%)`,
          afr: null,
          lambda: null,
          o2Pct,
          stoich,
          rawHex
        };
      }
      if (statusFunc === 2) {
        return {
          valid: false,
          status: 'calibrating',
          statusText: 'Innovate กำลัง Calibrate อากาศอิสระ...',
          afr: null,
          lambda: null,
          stoich,
          rawHex
        };
      }
      if (statusFunc === 3) {
        return {
          valid: false,
          status: 'calibrating',
          statusText: 'Innovate ต้องทำ Free-Air Calibration',
          afr: null,
          lambda: null,
          stoich,
          rawHex
        };
      }
      if (statusFunc === 4) {
        const heatPct = Math.min(100, Math.round(raw13 / 10));
        return {
          valid: false,
          status: 'warmup',
          statusText: `Innovate กำลังอุ่นหัววัด (${heatPct}%)`,
          afr: null,
          lambda: null,
          heatPct,
          stoich,
          rawHex
        };
      }
      if (statusFunc === 5) {
        return {
          valid: false,
          status: 'warmup',
          statusText: 'Innovate กำลัง Calibrate Heater...',
          afr: null,
          lambda: null,
          stoich,
          rawHex
        };
      }
      if (statusFunc === 6) {
        return {
          valid: false,
          status: 'error',
          statusText: `Innovate Error Code E${raw13}`,
          errorCode: raw13,
          afr: null,
          lambda: null,
          stoich,
          rawHex
        };
      }
    }

    return null;
  }

  /**
   * Stateful byte-chunk stream parser for both ASCII and Innovate MTS Binary protocols.
   */
  function createStreamParser(protocol = 'aem', options = {}) {
    let curProtocol = String(protocol || 'aem').toLowerCase();
    let curFuelType = options.fuelType || 'gasoline';
    let curStoich = resolveStoich(curFuelType, options.stoich);
    let asciiBuf = '';
    let binBuf = [];

    function setConfig(cfg = {}) {
      if (cfg.protocol) {
        curProtocol = String(cfg.protocol).toLowerCase();
        asciiBuf = '';
        binBuf = [];
      }
      if (cfg.fuelType !== undefined || cfg.stoich !== undefined) {
        if (cfg.fuelType !== undefined) curFuelType = cfg.fuelType;
        curStoich = resolveStoich(curFuelType, cfg.stoich);
      }
    }

    function reset() {
      asciiBuf = '';
      binBuf = [];
    }

    function feed(chunk) {
      const readings = [];
      if (!chunk || !chunk.length) return readings;
      const u8 = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);

      if (curProtocol === 'innovate') {
        for (let i = 0; i < u8.length; i++) {
          binBuf.push(u8[i] & 0xFF);
        }
        // Prevent unbounded buffer growth on garbage input
        if (binBuf.length > 512) {
          binBuf = binBuf.slice(binBuf.length - 128);
        }

        while (binBuf.length >= 6) {
          // Locate 2-byte MTS sync header: (b0 & 0xA2) === 0xA2 && (b1 & 0x80) === 0x80
          const b0 = binBuf[0];
          const b1 = binBuf[1];
          if ((b0 & 0xA2) !== 0xA2 || (b1 & 0x80) !== 0x80) {
            binBuf.shift();
            continue;
          }
          const wordCount = ((b0 & 0x01) << 7) | (b1 & 0x7F);
          if (wordCount < 2 || wordCount > 32) {
            binBuf.shift();
            continue;
          }
          const totalLen = 2 + wordCount * 2;
          if (binBuf.length < totalLen) {
            // Wait for remaining bytes in next USB chunk
            break;
          }
          // Verify no unexpected sync byte inside payload
          let syncInside = -1;
          for (let k = 2; k < totalLen; k++) {
            if (binBuf[k] & 0x80) {
              syncInside = k;
              break;
            }
          }
          if (syncInside >= 0) {
            binBuf.splice(0, syncInside);
            continue;
          }
          const pkt = binBuf.splice(0, totalLen);
          const parsed = parseInnovateMtsPacket(pkt, { fuelType: curFuelType, stoich: curStoich, customStoich: true });
          if (parsed) readings.push(parsed);
        }
        return readings;
      }

      // ASCII mode (aem / spartan / generic)
      let text = '';
      for (let i = 0; i < u8.length; i++) {
        const ch = u8[i];
        if (ch === 10 || ch === 13 || (ch >= 32 && ch <= 126)) {
          text += String.fromCharCode(ch);
        }
      }
      asciiBuf += text;
      if (asciiBuf.length > 1024) {
        asciiBuf = asciiBuf.slice(-256);
      }

      const lines = asciiBuf.split(/[\r\n]+/);
      // Keep the trailing incomplete segment unless buffer ended with CR/LF
      if (/[\r\n]$/.test(asciiBuf)) {
        asciiBuf = '';
      } else {
        asciiBuf = lines.pop() || '';
      }

      for (const ln of lines) {
        const parsed = parseAsciiLine(ln, {
          protocol: curProtocol,
          fuelType: curFuelType,
          stoich: curStoich
        });
        if (parsed) readings.push(parsed);
      }
      return readings;
    }

    return { feed, setConfig, reset };
  }

  /**
   * Independent Web Serial Wideband AFR Manager (runs on a separate COM/USB port from K-Line/ELM327).
   */
  function createWidebandManager() {
    let port = null;
    let reader = null;
    let readingLoopActive = false;
    let parser = null;
    let sampleTimestamps = [];

    const state = {
      connected: false,
      protocol: 'aem',
      baudRate: 9600,
      fuelType: 'gasoline',
      stoich: 14.7,
      comPort: '',
      status: 'disconnected', // disconnected | connecting | waiting | ready | warmup | free_air | calibrating | error
      statusText: 'ยังไม่เชื่อมต่อหัววัด Wideband',
      afr: null,
      lambda: null,
      hz: 0,
      packetCount: 0,
      lastRaw: '',
      lastUpdatedMs: 0
    };

    function dispatch(name, detail) {
      try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent(name, { detail }));
        }
      } catch (_) {}
    }

    function syncGlobal() {
      try {
        if (typeof window !== 'undefined') {
          window.__PND_WIDEBAND_STATE__ = Object.assign({}, state);
        }
      } catch (_) {}
    }

    function emitStatus() {
      syncGlobal();
      dispatch('wideband:status', Object.assign({}, state));
    }

    function emitData(reading) {
      syncGlobal();
      dispatch('wideband:data', Object.assign({}, state, { reading }));
    }

    function resetReadings(status, statusText) {
      state.status = status;
      state.statusText = statusText;
      state.afr = null;
      state.lambda = null;
      state.hz = 0;
      state.lastUpdatedMs = 0;
      sampleTimestamps = [];
    }

    async function disconnect(reasonText) {
      readingLoopActive = false;
      if (reader) {
        try { await reader.cancel(); } catch (_) {}
        try { reader.releaseLock(); } catch (_) {}
        reader = null;
      }
      if (port) {
        try { await port.close(); } catch (_) {}
        port = null;
      }
      state.connected = false;
      state.comPort = '';
      state.packetCount = 0;
      state.lastRaw = '';
      resetReadings('disconnected', reasonText || 'ตัดการเชื่อมต่อหัววัด Wideband แล้ว');
      emitStatus();
      return { ok: true };
    }

    async function connect(opts = {}) {
      if (typeof navigator === 'undefined' || !('serial' in navigator)) {
        return {
          ok: false,
          error: 'เบราว์เซอร์นี้ไม่รองรับ Web Serial API (กรุณาใช้ Google Chrome, Microsoft Edge หรือแอป Desktop)'
        };
      }

      if (state.connected || port) {
        await disconnect();
      }

      const protocol = String(opts.protocol || state.protocol || 'aem').toLowerCase();
      const profile = PROTOCOL_PROFILES[protocol] || PROTOCOL_PROFILES.aem;
      const baudRate = Number(opts.baudRate) > 0 ? Number(opts.baudRate) : profile.defaultBaud;
      const fuelType = opts.fuelType || state.fuelType || 'gasoline';
      const stoich = resolveStoich(fuelType, opts.stoich);
      const chosenCom = String(opts.comPort || '').trim();

      state.protocol = protocol;
      state.baudRate = baudRate;
      state.fuelType = fuelType;
      state.stoich = stoich;
      state.comPort = chosenCom;
      state.status = 'connecting';
      state.statusText = `กำลังเปิดพอร์ต Wideband (${profile.name} @ ${baudRate} baud)...`;
      emitStatus();

      try {
        if (typeof window !== 'undefined' && window.ecuAPI && typeof window.ecuAPI.setPreferredSerialPort === 'function') {
          await window.ecuAPI.setPreferredSerialPort(chosenCom || null);
        }
        port = await navigator.serial.requestPort();
        await port.open({ baudRate, dataBits: 8, stopBits: 1, parity: 'none' });
      } catch (err) {
        port = null;
        const msg = err && err.name === 'NotFoundError'
          ? 'ยกเลิกการเลือกพอร์ต Wideband'
          : `เปิดพอร์ต Wideband ไม่สำเร็จ: ${(err && err.message) || err}`;
        resetReadings('disconnected', msg);
        emitStatus();
        return { ok: false, error: msg };
      }

      parser = createStreamParser(protocol, { fuelType, stoich });
      state.connected = true;
      state.packetCount = 0;
      state.lastRaw = '';
      state.status = 'waiting';
      state.statusText = `เชื่อมต่อแล้ว (${profile.id.toUpperCase()} @ ${baudRate}) — กำลังรอสัญญาณ AFR...`;
      emitStatus();

      readingLoopActive = true;
      (async () => {
        try {
          reader = port.readable.getReader();
          while (readingLoopActive && port && port.readable) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value || !value.length) continue;

            const readings = parser.feed(value);
            if (!readings.length) {
              // Still record short raw preview so user can diagnose wrong baud/protocol
              if (state.packetCount === 0) {
                state.lastRaw = profile.mode === 'binary'
                  ? bytesToHex(value.slice(0, 16))
                  : String.fromCharCode(...Array.from(value.slice(0, 32)).map((b) => (b >= 32 && b <= 126 ? b : 46)));
              }
              continue;
            }

            const now = Date.now();
            for (const r of readings) {
              state.packetCount += 1;
              state.status = r.status;
              state.statusText = r.statusText;
              state.lastRaw = r.rawText || r.rawHex || '';
              if (r.valid && Number.isFinite(r.afr)) {
                state.afr = r.afr;
                state.lambda = r.lambda;
                state.lastUpdatedMs = now;
                sampleTimestamps.push(now);
              } else {
                // Non-ready frame (warmup/free-air/error) must NOT keep stale AFR active
                state.afr = null;
                state.lambda = null;
              }
            }
            const cutoff = now - 2000;
            while (sampleTimestamps.length && sampleTimestamps[0] < cutoff) {
              sampleTimestamps.shift();
            }
            state.hz = sampleTimestamps.length >= 2
              ? clampRound((sampleTimestamps.length - 1) / Math.max(0.25, (sampleTimestamps[sampleTimestamps.length - 1] - sampleTimestamps[0]) / 1000), 1)
              : (sampleTimestamps.length ? 1 : 0);

            emitData(readings[readings.length - 1]);
          }
        } catch (readErr) {
          if (readingLoopActive) {
            await disconnect(`สาย Wideband หลุดการเชื่อมต่อ (${(readErr && readErr.message) || 'USB unplugged'})`);
          }
        } finally {
          if (reader) {
            try { reader.releaseLock(); } catch (_) {}
            reader = null;
          }
        }
      })();

      return { ok: true, state: Object.assign({}, state) };
    }

    function setFuelType(fuelType, customStoich) {
      state.fuelType = fuelType || 'gasoline';
      state.stoich = resolveStoich(state.fuelType, customStoich);
      if (parser) parser.setConfig({ fuelType: state.fuelType, stoich: state.stoich });
      emitStatus();
      return state.stoich;
    }

    function getLiveReading(maxAgeMs = 2500) {
      if (!state.connected || state.status !== 'ready') return null;
      if (!Number.isFinite(state.afr) || !state.lastUpdatedMs) return null;
      if (Date.now() - state.lastUpdatedMs > maxAgeMs) return null;
      return {
        afr: state.afr,
        lambda: state.lambda,
        stoich: state.stoich,
        protocol: state.protocol,
        hz: state.hz,
        ageMs: Date.now() - state.lastUpdatedMs
      };
    }

    function getState() {
      return Object.assign({}, state);
    }

    syncGlobal();

    return {
      connect,
      disconnect,
      setFuelType,
      getLiveReading,
      getState
    };
  }

  return {
    FUEL_PRESETS,
    PROTOCOL_PROFILES,
    resolveStoich,
    parseAsciiLine,
    parseInnovateMtsPacket,
    createStreamParser,
    createWidebandManager
  };
}));
