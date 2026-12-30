(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ObdProtocol = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ELM_INIT_COMMANDS = [
    'ATZ',
    'ATE0',
    'ATL0',
    'ATS0',
    'ATH0',
    'ATSP0'
  ];

  // Aggressive low-latency ELM327 init (ATAT2 adaptive timing + ATST10 ~64ms max wait)
  const ELM_TURBO_INIT_COMMANDS = [
    'ATZ',
    'ATE0',
    'ATL0',
    'ATS0',
    'ATH0',
    'ATAT2',
    'ATST10',
    'ATSP0'
  ];

  // Apply aggressive timing ONLY AFTER protocol handshake succeeds (prevents ATST10 from cutting off ATSP0/CAN/KWP search)
  const ELM_TURBO_BOOST_COMMANDS = [
    'ATAT2',
    'ATST10'
  ];

  // Safer timing for 10400-baud KWP2000 / ISO9141 bikes (ATST19 = 100ms timeout so K-Line replies aren't cut off)
  const ELM_TURBO_BOOST_KLINE_COMMANDS = [
    'ATAT2',
    'ATST19'
  ];

  const ELM_WIFI_DEFAULT_ENDPOINTS = Object.freeze([
    { host: '192.168.0.10', port: 35000 },
    { host: '192.168.0.10', port: 23 },
    { host: '192.168.0.1', port: 35000 },
    { host: '192.168.4.1', port: 35000 },
    { host: '192.168.0.11', port: 35000 }
  ]);

  const ELM_PROTOCOL_HUNT_LIST = [
    { cmd: 'ATSP6', label: 'ISO 15765-4 CAN 11-bit 500k (Euro 5)' },
    { cmd: 'ATSP7', label: 'ISO 15765-4 CAN 29-bit 500k (Honda Euro 5)' },
    { cmd: 'ATSP5', label: 'ISO 14230-4 KWP Fast Init (10400)' },
    { cmd: 'ATSP4', label: 'ISO 14230-4 KWP 5-Baud Init' },
    { cmd: 'ATSP3', label: 'ISO 9141-2' }
  ];

  const POLL_PIDS = [
    { key: 'rpm', cmd: '010C' },
    { key: 'speed', cmd: '010D' },
    { key: 'coolant', cmd: '0105' },
    { key: 'load', cmd: '0104' },
    { key: 'timing', cmd: '010E' },
    { key: 'stft', cmd: '0106' },
    { key: 'ltft', cmd: '0107' },
    { key: 'throttle', cmd: '0111' },
    { key: 'maf', cmd: '0110' },
    { key: 'map', cmd: '010B' },
    { key: 'iat', cmd: '010F' },
    { key: 'o2Voltage', cmd: '0114' },
    { key: 'railPressure', cmd: '0123' },
    { key: 'egr', cmd: '012C' },
    { key: 'baro', cmd: '0133' },
    { key: 'voltage', cmd: 'ATRV' }
  ];

  const MOTORCYCLE_POLL_PIDS = [
    { key: 'rpm', cmd: '010C' },
    { key: 'speed', cmd: '010D' },
    { key: 'coolant', cmd: '0105' },
    { key: 'timing', cmd: '010E' },
    { key: 'throttle', cmd: '0111' },
    { key: 'map', cmd: '010B' },
    { key: 'iat', cmd: '010F' },
    { key: 'o2Voltage', cmd: '0114' },
    { key: 'stft', cmd: '0106' },
    { key: 'ltft', cmd: '0107' },
    { key: 'load', cmd: '0104' },
    { key: 'baro', cmd: '0133' },
    { key: 'voltage', cmd: 'ATRV' }
  ];

  const MOTO_FAST_PIDS = [
    { key: 'rpm', cmd: '010C' },
    { key: 'throttle', cmd: '0111' },
    { key: 'timing', cmd: '010E' },
    { key: 'o2Voltage', cmd: '0114' },
    { key: 'map', cmd: '010B' },
    { key: 'speed', cmd: '010D' }
  ];

  // Ultra-fast 4-PID race/tuning set for maximum Hz during dyno/logging
  const MOTO_RACE_PIDS = [
    { key: 'rpm', cmd: '010C' },
    { key: 'throttle', cmd: '0111' },
    { key: 'timing', cmd: '010E' },
    { key: 'o2Voltage', cmd: '0114' }
  ];

  // Slow-changing sensors polled every ~10 fast cycles
  const MOTO_SLOW_PIDS = [
    { key: 'coolant', cmd: '0105' },
    { key: 'iat', cmd: '010F' },
    { key: 'stft', cmd: '0106' },
    { key: 'ltft', cmd: '0107' },
    { key: 'load', cmd: '0104' },
    { key: 'baro', cmd: '0133' },
    { key: 'voltage', cmd: 'ATRV' }
  ];

  const PID_DATA_BYTES = {
    0x04: 1, 0x05: 1, 0x06: 1, 0x07: 1, 0x0B: 1, 0x0C: 2, 0x0D: 1,
    0x0E: 1, 0x0F: 1, 0x10: 2, 0x11: 1, 0x14: 2, 0x23: 2, 0x2C: 1,
    0x33: 1, 0x42: 2
  };

  const HONDA_KLINE_INIT_COMMANDS = [
    'ATZ',
    'ATE0',
    'ATL0',
    'ATS0',
    'ATH0',
    'ATSP5',
    'ATIB10',
    'ATKW0'
  ];

  const HONDA_KLINE_TURBO_INIT_COMMANDS = [
    'ATZ',
    'ATE0',
    'ATL0',
    'ATS0',
    'ATH0',
    'ATAT2',
    'ATST19',
    'ATSP5',
    'ATIB10',
    'ATKW0'
  ];

  const HONDA_KLINE_ELM_WAKEUP_COMMANDS = [
    'FE 04 72 8C',
    '72 05 00 F0 99'
  ];

  function hondaChecksum(bytes) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i++) {
      sum = (sum + (bytes[i] & 0xFF)) & 0xFF;
    }
    return (0x100 - sum) & 0xFF;
  }

  const HONDA_KLINE_FRAMES = {
    WAKEUP: [0xFE, 0x04, 0x72, 0x8C],
    INIT: [0x72, 0x05, 0x00, 0xF0, 0x99],
    TABLE_11: [0x72, 0x05, 0x71, 0x11, 0x07],
    TABLE_17: [0x72, 0x05, 0x71, 0x17, 0x01],
    TABLE_10: [0x72, 0x05, 0x71, 0x10, 0x08],
    TABLE_13: [0x72, 0x05, 0x71, 0x13, 0x05],
    TABLE_20: [0x72, 0x05, 0x71, 0x20, 0xF8],
    TABLE_21: [0x72, 0x05, 0x71, 0x21, 0xF7],
    TABLE_D0: [0x72, 0x05, 0x71, 0xD0, 0x48],
    TABLE_D1: [0x72, 0x05, 0x71, 0xD1, 0x47],
    ECU_ID: [0x72, 0x05, 0x71, 0x00, 0x18],
    READ_DTC: [0x72, 0x05, 0x74, 0x01, 0x14],
    READ_STORED_DTC: [0x72, 0x05, 0x74, 0x02, 0x13],
    CLEAR_DTC: [0x72, 0x05, 0x60, 0x00, 0x29]
  };

  const HONDA_KLINE_POLL_CMD = '72 05 71 11 07';

  function extractHexBytes(rawResponse) {
    const clean = String(rawResponse || '')
      .replace(/[\r\n>]/g, ' ')
      .replace(/SEARCHING\.\.\./gi, '')
      .trim();

    if (!clean || /NO DATA|UNABLE TO CONNECT|ERROR|\?/i.test(clean)) {
      return null;
    }

    // Remove spaces so both "41 0C 1A F8" and "410C1AF8" work
    const compact = clean.replace(/[^0-9A-Fa-f]/g, '');
    if (compact.length < 4 || compact.length % 2 !== 0) {
      // Try tokenizing hex pairs if there's mixed text
      const tokens = clean.match(/\b[0-9A-Fa-f]{2}\b/g);
      if (!tokens || tokens.length < 2) return null;
      return tokens.map(t => parseInt(t, 16));
    }

    const bytes = [];
    for (let i = 0; i < compact.length; i += 2) {
      bytes.push(parseInt(compact.slice(i, i + 2), 16));
    }
    return bytes;
  }

  function decodePidResponse(pidCmd, rawResponse) {
    const cmd = String(pidCmd || '').trim().toUpperCase();
    if (cmd === 'ATRV') {
      const m = String(rawResponse || '').match(/(\d+(?:\.\d+)?)\s*V?/i);
      if (!m) return null;
      return { key: 'voltage', value: parseFloat(m[1]) };
    }

    const bytes = extractHexBytes(rawResponse);
    if (!bytes || bytes.length < 3) return null;

    // Locate Mode 01 positive response (0x41) + PID byte
    const pidByte = parseInt(cmd.slice(2, 4), 16);
    let idx = -1;
    for (let i = 0; i < bytes.length - 2; i++) {
      if (bytes[i] === 0x41 && bytes[i + 1] === pidByte) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return null;

    const A = bytes[idx + 2];
    const B = idx + 3 < bytes.length ? bytes[idx + 3] : 0;

    switch (pidByte) {
      case 0x0C: // RPM = (256*A + B) / 4
        return { key: 'rpm', value: Math.round(((A * 256) + B) / 4) };
      case 0x0D: // Speed = A km/h
        return { key: 'speed', value: A };
      case 0x05: // Coolant = A - 40
        return { key: 'coolant', value: A - 40 };
      case 0x04: // Load = A * 100 / 255
        return { key: 'load', value: Math.round((A * 100 / 255) * 10) / 10 };
      case 0x0E: // Timing Advance = (A / 2) - 64
        return { key: 'timing', value: Math.round(((A / 2) - 64) * 10) / 10 };
      case 0x06: // STFT = (A - 128) * 100 / 128
        return { key: 'stft', value: Math.round(((A - 128) * 100 / 128) * 10) / 10 };
      case 0x07: // LTFT = (A - 128) * 100 / 128
        return { key: 'ltft', value: Math.round(((A - 128) * 100 / 128) * 10) / 10 };
      case 0x11: // Throttle = A * 100 / 255
        return { key: 'throttle', value: Math.round((A * 100 / 255) * 10) / 10 };
      case 0x10: // MAF = (256*A + B) / 100 g/s
        return { key: 'maf', value: Math.round((((A * 256) + B) / 100) * 100) / 100 };
      case 0x0B: // MAP = A kPa
        return { key: 'map', value: A };
      case 0x0F: // IAT = A - 40
        return { key: 'iat', value: A - 40 };
      case 0x14: // O2 Bank 1 Sensor 1 Voltage = A / 200 (0..1.275V)
        return { key: 'o2Voltage', value: Math.round((A / 200) * 1000) / 1000 };
      case 0x23: // Fuel Rail Gauge Pressure = ((256*A + B) * 10) kPa => /1000 MPa
        return { key: 'railPressure', value: Math.round((((A * 256) + B) * 0.01) * 10) / 10 };
      case 0x2C: // Commanded EGR = A * 100 / 255 %
        return { key: 'egr', value: Math.round((A * 100 / 255) * 10) / 10 };
      case 0x33: // Barometric Pressure = A kPa
        return { key: 'baro', value: A };
      case 0x42: // Control Module Voltage = (256*A + B) / 1000
        return { key: 'voltage', value: Math.round((((A * 256) + B) / 1000) * 100) / 100 };
      default:
        return null;
    }
  }

  function decodeSinglePidBytes(pidByte, A, B = 0) {
    switch (pidByte) {
      case 0x0C: return { key: 'rpm', value: Math.round(((A * 256) + B) / 4) };
      case 0x0D: return { key: 'speed', value: A };
      case 0x05: return { key: 'coolant', value: A - 40 };
      case 0x04: return { key: 'load', value: Math.round((A * 100 / 255) * 10) / 10 };
      case 0x0E: return { key: 'timing', value: Math.round(((A / 2) - 64) * 10) / 10 };
      case 0x06: return { key: 'stft', value: Math.round(((A - 128) * 100 / 128) * 10) / 10 };
      case 0x07: return { key: 'ltft', value: Math.round(((A - 128) * 100 / 128) * 10) / 10 };
      case 0x11: return { key: 'throttle', value: Math.round((A * 100 / 255) * 10) / 10 };
      case 0x10: return { key: 'maf', value: Math.round((((A * 256) + B) / 100) * 100) / 100 };
      case 0x0B: return { key: 'map', value: A };
      case 0x0F: return { key: 'iat', value: A - 40 };
      case 0x14: return { key: 'o2Voltage', value: Math.round((A / 200) * 1000) / 1000 };
      case 0x23: return { key: 'railPressure', value: Math.round((((A * 256) + B) * 0.01) * 10) / 10 };
      case 0x2C: return { key: 'egr', value: Math.round((A * 100 / 255) * 10) / 10 };
      case 0x33: return { key: 'baro', value: A };
      case 0x42: return { key: 'voltage', value: Math.round((((A * 256) + B) / 1000) * 100) / 100 };
      default: return null;
    }
  }

  function isElmAdapterError(rawResponse) {
    const s = String(rawResponse || '').replace(/[\r\n>]/g, ' ').trim();
    if (!s) return true;
    return /\b(NO DATA|UNABLE TO CONNECT|BUS INIT|CAN ERROR|STOPPED|BUFFER FULL|DATA ERROR|FB ERROR|ERROR)\b|^\?$/i.test(s);
  }

  /**
   * Append '1' (expected response frame count) to standard 4-char Mode 01 PIDs (e.g. '010C' -> '010C1')
   * so ELM327 returns immediately upon receiving 1 ECU frame instead of waiting for ATST timeout.
   */
  function formatFastElmCmd(cmd, expectOneFrame = true) {
    const c = String(cmd || '').trim().toUpperCase();
    if (!expectOneFrame) return c;
    if (/^01[0-9A-F]{2}$/.test(c)) return `${c}1`;
    return c;
  }

  /**
   * Build ISO 15765 CAN multi-PID request (e.g. ['010C', '0111', '010E'] -> '010C110E1').
   */
  function buildMultiPidCmd(pidCmds, expectOneFrame = true) {
    const list = (Array.isArray(pidCmds) ? pidCmds : [])
      .map((c) => String(c || '').trim().toUpperCase())
      .filter((c) => /^01[0-9A-F]{2}$/.test(c))
      .slice(0, 6);
    if (!list.length) return '';
    return `01${list.map((c) => c.slice(2, 4)).join('')}${expectOneFrame ? '1' : ''}`;
  }

  /**
   * Parse OBD-II supported PID bitmask response from '0100' (base 0x00) or '0120' (base 0x20).
   * Returns a Set of supported '01XX' uppercase PID command strings (or null if invalid/NO DATA).
   */
  function parseSupportedPidBitmap(rawResponse, basePid = 0x00) {
    const bytes = extractHexBytes(rawResponse);
    if (!bytes || bytes.length < 6) return null;
    let idx = -1;
    for (let i = 0; i <= bytes.length - 6; i++) {
      if (bytes[i] === 0x41 && bytes[i + 1] === (basePid & 0xFF)) {
        idx = i;
        break;
      }
    }
    if (idx === -1) return null;
    const supported = new Set();
    for (let byteOffset = 0; byteOffset < 4; byteOffset++) {
      const b = bytes[idx + 2 + byteOffset];
      for (let bit = 0; bit < 8; bit++) {
        if (b & (0x80 >> bit)) {
          const pidNum = basePid + byteOffset * 8 + bit + 1;
          supported.add(`01${pidNum.toString(16).toUpperCase().padStart(2, '0')}`);
        }
      }
    }
    return supported;
  }

  /**
   * Decode a CAN ISO 15765 multi-PID Mode 01 response (e.g. 41 0C 0F A0 11 40 0E 88).
   * Handles optional ISO-TP multi-frame line prefixes (0: / 1: / 00A) automatically.
   */
  function decodeMultiPidResponse(rawResponse, expectedPidCmds = []) {
    if (isElmAdapterError(rawResponse)) return null;
    // Strip ISO-TP frame headers like "00A", "0:", "1:", "2:" if present
    const lines = String(rawResponse || '')
      .replace(/\r/g, '\n')
      .split('\n')
      .map((l) => l.replace(/>/g, '').trim())
      .filter((l) => l && !/^SEARCHING/i.test(l));
    const cleanedHex = lines
      .map((l) => l.replace(/^[0-9A-Fa-f]:\s*/, '').replace(/[^0-9A-Fa-f]/g, ''))
      .filter((h) => h.length >= 4 && !(h.length === 3 && /^0[0-9A-Fa-f]{2}$/.test(h)))
      .join('');
    const bytes = extractHexBytes(cleanedHex);
    if (!bytes || bytes.length < 3) return null;

    let pos = -1;
    for (let i = 0; i < bytes.length - 2; i++) {
      if (bytes[i] === 0x41) {
        pos = i + 1;
        break;
      }
    }
    if (pos === -1) return null;

    const allowed = new Set(
      (Array.isArray(expectedPidCmds) ? expectedPidCmds : [])
        .map((c) => parseInt(String(c || '').slice(2, 4), 16))
        .filter((n) => Number.isFinite(n))
    );
    const out = {};
    let decodedCount = 0;
    while (pos < bytes.length) {
      const pidByte = bytes[pos];
      const len = PID_DATA_BYTES[pidByte];
      if (!len || (allowed.size && !allowed.has(pidByte))) break;
      if (pos + 1 + len > bytes.length) break;
      const A = bytes[pos + 1];
      const B = len >= 2 ? bytes[pos + 2] : 0;
      const dec = decodeSinglePidBytes(pidByte, A, B);
      if (dec) {
        out[dec.key] = dec.value;
        decodedCount += 1;
      }
      pos += 1 + len;
    }
    return decodedCount > 0 ? { data: out, count: decodedCount } : null;
  }

  function computeBoostPsi(mapKpa, baroKpa) {
    if (!Number.isFinite(Number(mapKpa))) return undefined;
    const baro = Number.isFinite(Number(baroKpa)) && Number(baroKpa) > 40 ? Number(baroKpa) : 101.3;
    return Math.round(((Number(mapKpa) - baro) * 0.145038) * 10) / 10;
  }

  /**
   * Calculate 4-stroke motorcycle injector duty cycle (%) from pulse width (ms) and RPM.
   * One injection event per 2 crank revolutions -> cycle time = 120,000 / rpm ms.
   */
  function computeInjectorDutyCycle(injectorMs, rpm) {
    if (injectorMs === null || injectorMs === undefined || injectorMs === '' ||
        rpm === null || rpm === undefined || rpm === '') {
      return null;
    }
    const ms = Number(injectorMs);
    const rev = Number(rpm);
    if (!Number.isFinite(ms) || !Number.isFinite(rev) || ms < 0 || rev < 0) return null;
    if (ms === 0 || rev === 0) return 0;
    const raw = (ms * rev) / 1200;
    return Math.min(100, Math.round(raw * 10) / 10);
  }

  /**
   * Classify narrowband motorcycle O2 voltage into Lean / Stoich / Rich mixture status.
   */
  function classifyO2Mixture(o2Voltage) {
    if (o2Voltage === null || o2Voltage === undefined || o2Voltage === '') return null;
    const v = Number(o2Voltage);
    if (!Number.isFinite(v) || v < 0 || v > 1.5) return null;
    if (v < 0.35) {
      return { state: 'lean', labelTh: 'บาง (Lean)', shortTh: 'บาง', cssClass: 'mix-lean', color: '#0284c7' };
    }
    if (v > 0.60) {
      return { state: 'rich', labelTh: 'หนา (Rich)', shortTh: 'หนา', cssClass: 'mix-rich', color: '#d97706' };
    }
    return { state: 'stoich', labelTh: 'พอดี (~14.7)', shortTh: 'พอดี', cssClass: 'mix-stoich', color: '#059669' };
  }

  function _toByteArray(rawResponse) {
    if (Array.isArray(rawResponse) || ArrayBuffer.isView(rawResponse)) {
      return Array.from(rawResponse, (b) => b & 0xFF);
    }
    return extractHexBytes(rawResponse);
  }

  function _bytesToHex(list) {
    return Array.from(list || [], (b) => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0')).join(' ');
  }

  /**
   * Extract & validate a Honda K-Line response frame (0x02 <len> <svc> <subId> ... <chk>).
   * Rejects negative responses (0x7F) and verifies additive Honda checksum when framed.
   */
  function extractHondaKlineFrame(rawResponse, expectedService, expectedSubIds, options = {}) {
    const bytes = _toByteArray(rawResponse);
    const subIdSet = new Set(Array.isArray(expectedSubIds) ? expectedSubIds : [expectedSubIds]);
    const requireChecksum = Boolean(options.requireChecksum);
    const rawHex = _bytesToHex(bytes);

    if (!bytes || bytes.length < 4) {
      return { valid: false, framed: false, checksumOk: false, noData: true, rawHex };
    }

    // Check framed responses [0x02, len, service, ...]
    for (let i = 0; i <= bytes.length - 5; i++) {
      if (bytes[i] !== 0x02) continue;
      const frameLen = bytes[i + 1];
      if (frameLen < 5 || i + frameLen > bytes.length) continue;

      const frame = bytes.slice(i, i + frameLen);
      if (frame[2] === 0x7F) {
        return {
          valid: false,
          framed: true,
          checksumOk: hondaChecksum(frame.slice(0, frameLen - 1)) === frame[frameLen - 1],
          negativeResponse: true,
          nrc: frame.length >= 5 ? frame[4] : null,
          rawHex: _bytesToHex(frame)
        };
      }

      if (frame[2] === expectedService && subIdSet.has(frame[3])) {
        const expectedChk = hondaChecksum(frame.slice(0, frameLen - 1));
        const checksumOk = expectedChk === frame[frameLen - 1];
        if (!checksumOk) {
          return {
            valid: false,
            framed: true,
            checksumOk: false,
            badChecksum: true,
            service: frame[2],
            subId: frame[3],
            rawHex: _bytesToHex(frame)
          };
        }
        const payload = frame.slice(4, frameLen - 1);
        return {
          valid: true,
          framed: true,
          checksumOk: true,
          service: frame[2],
          subId: frame[3],
          frameLen,
          payload,
          frame,
          rawHex: _bytesToHex(frame),
          payloadHex: _bytesToHex(payload)
        };
      }
    }

    // Headerless ELM327 ATH0 fallback when checksum requirement is disabled
    if (!requireChecksum) {
      for (let i = 0; i < bytes.length - 1; i++) {
        if (bytes[i] === 0x7F && bytes[i + 1] === expectedService) {
          return {
            valid: false,
            framed: false,
            checksumOk: null,
            negativeResponse: true,
            nrc: i + 2 < bytes.length ? bytes[i + 2] : null,
            rawHex
          };
        }
        if (bytes[i] === expectedService && subIdSet.has(bytes[i + 1])) {
          const isEcho = i >= 2 && bytes[i - 2] === 0x72 && bytes[i - 1] === 0x05;
          if (!isEcho) {
            const payload = bytes.slice(i + 2);
            return {
              valid: true,
              framed: false,
              checksumOk: null,
              service: bytes[i],
              subId: bytes[i + 1],
              frameLen: payload.length + 2,
              payload,
              frame: bytes.slice(i),
              rawHex,
              payloadHex: _bytesToHex(payload)
            };
          }
        }
      }
    }

    return { valid: false, framed: false, checksumOk: false, noData: true, rawHex };
  }

  function decodeHondaKlineTable11(rawResponse, options = {}) {
    const res = extractHondaKlineFrame(rawResponse, 0x71, [0x11, 0x17, 0x10, 0x13], options);
    if (!res.valid) return null;

    const d = res.payload;
    const tableId = res.subId;
    const isT17 = tableId === 0x17;
    if (d.length < (isT17 ? 15 : 16)) return null;

    const out = {};

    // RPM (2 bytes BE) - skip 0xFFFF sentinel & implausible values
    const rpm = (d[0] << 8) | d[1];
    if (rpm !== 0xFFFF && rpm <= 20000) {
      out.rpm = rpm;
    }

    // TP voltage & % (skip missing 0xFF pair)
    if (!(d[2] === 0xFF && d[3] === 0xFF)) {
      out.tpVolt = Math.round((d[2] * 5 / 256) * 1000) / 1000;
      if (d[3] <= 210) {
        out.throttle = Math.min(100, Math.round(d[3] * 0.5 * 10) / 10);
      }
    }

    // ECT voltage & temp (°C = byte - 40) - skip 0xFF absent sensor
    if (!(d[4] === 0xFF && d[5] === 0xFF) && d[5] !== 0xFF) {
      const ect = d[5] - 40;
      if (ect >= -35 && ect <= 185) {
        out.ectVolt = Math.round((d[4] * 5 / 256) * 1000) / 1000;
        out.coolant = ect;
      }
    }

    // IAT voltage & temp (°C = byte - 40) - skip 0xFF absent sensor
    if (!(d[6] === 0xFF && d[7] === 0xFF) && d[7] !== 0xFF) {
      const iat = d[7] - 40;
      if (iat >= -35 && iat <= 130) {
        out.iatVolt = Math.round((d[6] * 5 / 256) * 1000) / 1000;
        out.iat = iat;
      }
    }

    // MAP voltage & pressure (kPa) - skip 0xFF absent sensor
    if (!(d[8] === 0xFF && d[9] === 0xFF) && d[9] !== 0xFF && d[9] >= 5 && d[9] <= 250) {
      out.mapVolt = Math.round((d[8] * 5 / 256) * 1000) / 1000;
      out.map = d[9];
    }

    // Battery voltage (0.1 V)
    const vByte = isT17 ? d[11] : d[12];
    if (vByte !== 0xFF && vByte >= 50 && vByte <= 200) {
      out.voltage = Math.round(vByte * 0.1 * 100) / 100;
    }

    // Vehicle speed (km/h) - skip 0xFF absent VSS
    const sByte = isT17 ? d[12] : d[13];
    if (sByte !== 0xFF) {
      out.speed = sByte;
    }

    // Injector pulse width (0.004 ms/LSB) - skip 0xFFFF sentinel
    const injRaw = isT17 ? ((d[13] << 8) | d[14]) : ((d[14] << 8) | d[15]);
    if (injRaw !== 0xFFFF) {
      const ms = Math.round(injRaw * 0.004 * 100) / 100;
      if (ms <= 50) {
        out.injectorMs = ms;
      }
    }

    // Ignition advance (° BTDC = byte * 0.5 - 64)
    const tIdx = isT17 ? 15 : 16;
    if (d.length > tIdx && d[tIdx] !== 0xFF) {
      const deg = Math.round((d[tIdx] * 0.5 - 64) * 10) / 10;
      if (deg >= -30 && deg <= 80) {
        out.timing = deg;
      }
    }

    // Guard against corrupted frames: require at least 2 primary values & either rpm or voltage
    if (Object.keys(out).length < 2 || (out.rpm === undefined && out.voltage === undefined)) {
      return null;
    }

    return out;
  }

  /**
   * Decode Honda K-Line Table 0x20 / 0x21 (Narrowband O2 Voltage & Fuel Trim / STFT).
   */
  function decodeHondaKlineTable20(rawResponse, options = {}) {
    const res = extractHondaKlineFrame(rawResponse, 0x71, [0x20, 0x21], options);
    if (!res.valid || res.payload.length < 2) return null;

    const d = res.payload;
    const out = {};

    if (d[0] !== 0xFF) {
      const o2 = Math.round((d[0] * 5 / 256) * 1000) / 1000;
      if (o2 >= 0 && o2 <= 1.5) {
        out.o2Voltage = o2;
      }
    }

    // STFT multiplier (128 = 0% trim, valid window 0x40..0xC0 -> -50%..+50%)
    if (d[1] >= 0x40 && d[1] <= 0xC0 && d[1] !== 0xFF) {
      out.stft = Math.round(((d[1] / 128) - 1) * 1000) / 10;
    } else if (d.length >= 3 && d[2] >= 0x40 && d[2] <= 0xC0 && d[2] !== 0xFF) {
      out.stft = Math.round(((d[2] / 128) - 1) * 1000) / 10;
    }

    return Object.keys(out).length ? out : null;
  }

  /**
   * Decode Honda K-Line Table 0xD1 / 0xD0 (Real digital switches & output flags).
   */
  function decodeHondaKlineTableD1(rawResponse, options = {}) {
    const res = extractHondaKlineFrame(rawResponse, 0x71, [0xD1, 0xD0], options);
    if (!res.valid || res.payload.length < 1) return null;

    const d = res.payload;
    const switches = {
      neutral: (d[0] & 0x01) !== 0,
      sideStandDown: (d[0] & 0x02) !== 0
    };
    const outputs = {};
    if (d.length >= 5) {
      outputs.fuelPumpOn = (d[4] & 0x01) !== 0;
    }

    return {
      tableId: res.subId,
      switches,
      outputs,
      rawBytes: Array.from(d),
      rawHex: res.payloadHex
    };
  }

  function decodeHondaKlineBytes(bytes) {
    return decodeHondaKlineTable11(bytes);
  }

  /**
   * Decode Honda K-Line Table 0x00 (TX: 72 05 71 00 18) ECU_ID response frame and extract 5-byte ECM ID.
   *
   * Supported verified Honda PGM-FI K-Line response layouts:
   *   1) 15-byte frame (VERIFIED on real Honda PCX 160 K1ZP-T71 Shindengen):
   *        RX: 02 0F 71 00 [01 05 04 0D 01] EE 00 00 00 00 78
   *        Offset 0      : 0x02          — Header (ECU -> Tester)
   *        Offset 1      : 0x0F (15)     — Total frame length in bytes (header..checksum inclusive)
   *        Offset 2      : 0x71          — Service ID echo (0x7F = Negative Response)
   *        Offset 3      : 0x00          — Table ID echo (Table 0x00 = ECM ID)
   *        Offset 4..8   : B1 B2 B3 B4 B5 — 5-byte raw ECM ID (payload[0..4], starts with 0x01)
   *        Offset 9..13  : EE 00 00 00 00 — 5 trailing ECU metadata/padding bytes
   *        Offset 14     : 0x78          — 8-bit two's-complement checksum
   *   2) 12-byte padded frame (Keihin/older variants with 2 leading 0x00 pad bytes):
   *        RX: 02 0C 71 00 00 00 [01 XX XX XX XX] CHK
   *        Offset 4..5   : 0x00 0x00     — 2-byte leading padding
   *        Offset 6..10  : B1 B2 B3 B4 B5 — 5-byte raw ECM ID (payload[2..6], starts with 0x01)
   *   3) 11-byte padded frame (1 leading 0x00 pad byte):
   *        Offset 5..9   : B1 B2 B3 B4 B5 — 5-byte raw ECM ID (payload[1..5], starts with 0x01)
   *   4) 10-byte compact frame (exact 5-byte payload):
   *        Offset 4..8   : B1 B2 B3 B4 B5 — 5-byte raw ECM ID (payload[0..4])
   *
   * Strictly rejects empty responses, bad headers, truncated frames, negative responses (0x7F),
   * bad checksums, unrecognized payload layouts, and blank ECM IDs (all 0x00 or all 0xFF).
   */
  function decodeHondaKlineEcuId(bytes) {
    const arr = Array.isArray(bytes) || ArrayBuffer.isView(bytes)
      ? Array.from(bytes, (b) => b & 0xFF)
      : extractHexBytes(bytes);

    const toHex = (list) => list.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    const toCompact = (list) => list.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    const hexByte = (b) => (b === null || b === undefined ? null : (b & 0xFF).toString(16).toUpperCase().padStart(2, '0'));

    const makeFail = (errorCode, errorText, extra = {}) => Object.assign({
      valid: false,
      errorCode,
      errorText,
      checksumOk: false,
      expectedChecksum: null,
      actualChecksum: null,
      headerHex: '',
      frameLen: 0,
      receivedLen: arr ? arr.length : 0,
      frameOffsetStart: null,
      frameOffsetEnd: null,
      ecmidBytes: [],
      ecmidCompact: '',
      ecmidHex: '',
      payloadHex: '',
      rawHex: arr ? toHex(arr) : ''
    }, extra);

    if (!arr || arr.length === 0) {
      return makeFail('no_response', 'ECU ไม่ตอบ (ไม่มีข้อมูลตอบกลับ)');
    }

    // Locate response frame header [0x02, len, 0x71, 0x00, ...] (skipping TX echo [0x72, 0x05, 0x71, 0x00, 0x18])
    let start = -1;
    let foundHeaderOnly = false;
    for (let i = 0; i <= arr.length - 4; i++) {
      if (arr[i] === 0x02 && arr[i + 2] === 0x7F) {
        const nrc = (i + 4 < arr.length) ? arr[i + 4] : null;
        return makeFail(
          'negative_response',
          `ECU ปฏิเสธคำสั่ง (Negative Response 0x7F${nrc !== null ? ` NRC=0x${hexByte(nrc)}` : ''})`,
          { negativeResponse: true, nrc, headerHex: toHex(arr.slice(i, Math.min(arr.length, i + 4))) }
        );
      }
      if (arr[i] === 0x02 && arr[i + 2] === 0x71 && arr[i + 3] === 0x00) {
        if (arr[i + 1] >= 10) {
          start = i;
          break;
        }
        foundHeaderOnly = true;
      }
    }

    if (start === -1) {
      if (foundHeaderOnly || arr.length < 10) {
        return makeFail('incomplete_frame', `ความยาวเฟรมไม่ครบ (ได้รับ ${arr.length} ไบต์, ต้องการอย่างน้อย 10 ไบต์)`);
      }
      return makeFail('bad_header', 'Header เฟรมไม่ถูกต้อง (ไม่พบ 02 LL 71 00 จาก ECU)');
    }

    const frameLen = arr[start + 1];
    if (start + frameLen > arr.length) {
      return makeFail(
        'incomplete_frame',
        `ความยาวเฟรมไม่ครบ (Header ระบุ ${frameLen} ไบต์ แต่ได้รับ ${arr.length - start} ไบต์)`,
        { frameLen, receivedLen: arr.length - start, headerHex: toHex(arr.slice(start, start + 4)) }
      );
    }

    const frame = arr.slice(start, start + frameLen);
    const headerHex = toHex(frame.slice(0, 4));
    const expectedChk = hondaChecksum(frame.slice(0, frameLen - 1));
    const actualChk = frame[frameLen - 1];
    const checksumOk = expectedChk === actualChk;
    if (!checksumOk) {
      return makeFail(
        'bad_checksum',
        `Checksum ไม่ถูกต้อง (คาดหวัง 0x${hexByte(expectedChk)} แต่ได้ 0x${hexByte(actualChk)})`,
        {
          checksumOk: false,
          expectedChecksum: expectedChk,
          actualChecksum: actualChk,
          headerHex,
          frameLen,
          receivedLen: frame.length,
          rawHex: toHex(frame)
        }
      );
    }

    // Payload starts at frame offset 4 and ends before checksum byte (frameLen - 1)
    const payload = frame.slice(4, frameLen - 1);
    let ecmidBytes = [];
    let frameOffsetStart = null;
    let frameOffsetEnd = null;
    if (payload.length < 5) {
      return makeFail(
        'incomplete_frame',
        `Payload สั้นเกินไป (${payload.length} ไบต์, ต้องมี ECM ID อย่างน้อย 5 ไบต์)`,
        {
          checksumOk: true,
          expectedChecksum: expectedChk,
          actualChecksum: actualChk,
          headerHex,
          frameLen,
          receivedLen: frame.length,
          payloadHex: toHex(payload),
          rawHex: toHex(frame)
        }
      );
    }

    if (payload.length >= 7 && payload[0] === 0x00 && payload[1] === 0x00 && payload[2] !== 0x00) {
      // 12+ byte padded response with 2 leading 0x00 pad bytes: Frame Offset 6..10 (payload[2..6])
      ecmidBytes = payload.slice(2, 7);
      frameOffsetStart = 6;
      frameOffsetEnd = 10;
    } else if (payload.length >= 6 && payload[0] === 0x00 && payload[1] !== 0x00) {
      // 11+ byte padded response with 1 leading 0x00 pad byte: Frame Offset 5..9 (payload[1..5])
      ecmidBytes = payload.slice(1, 6);
      frameOffsetStart = 5;
      frameOffsetEnd = 9;
    } else if (payload[0] !== 0x00 || payload.length === 5) {
      // Verified on real Honda PCX 160 (02 0F 71 00 [01 05 04 0D 01] EE 00 00 00 00 78):
      // 5-byte ECM ID starts immediately at Frame Offset 4..8 (payload[0..4])
      ecmidBytes = payload.slice(0, 5);
      frameOffsetStart = 4;
      frameOffsetEnd = 8;
    } else {
      return makeFail(
        'unknown_ecmid_layout',
        `รูปแบบ Payload ของ ECM ID ไม่ตรงมาตรฐาน (Payload: ${toHex(payload)}) — กรุณาเปิดโหมด Debug เพื่อตรวจสอบ`,
        {
          checksumOk: true,
          expectedChecksum: expectedChk,
          actualChecksum: actualChk,
          headerHex,
          frameLen,
          receivedLen: frame.length,
          payloadHex: toHex(payload),
          rawHex: toHex(frame)
        }
      );
    }

    const allZero = ecmidBytes.length === 5 && ecmidBytes.every((b) => b === 0x00);
    const allFF = ecmidBytes.length === 5 && ecmidBytes.every((b) => b === 0xFF);
    if (ecmidBytes.length !== 5 || allZero || allFF) {
      return makeFail(
        'invalid_ecmid_bytes',
        `ข้อมูล ECM ID 5 ไบต์ไม่ถูกต้อง (${toHex(ecmidBytes)})`,
        {
          checksumOk: true,
          expectedChecksum: expectedChk,
          actualChecksum: actualChk,
          headerHex,
          frameLen,
          receivedLen: frame.length,
          frameOffsetStart,
          frameOffsetEnd,
          ecmidBytes,
          payloadHex: toHex(payload),
          rawHex: toHex(frame)
        }
      );
    }

    return {
      valid: true,
      errorCode: null,
      errorText: '',
      checksumOk: true,
      expectedChecksum: expectedChk,
      actualChecksum: actualChk,
      headerHex,
      frameLen,
      receivedLen: frame.length,
      frameOffsetStart,
      frameOffsetEnd,
      ecmidBytes,
      ecmidCompact: toCompact(ecmidBytes),
      ecmidHex: toHex(ecmidBytes),
      payloadHex: toHex(payload),
      rawHex: toHex(frame)
    };
  }

  function decodeHondaKlineDtcsDetailed(bytes, options = {}) {
    const res = extractHondaKlineFrame(bytes, 0x74, [0x01, 0x02], options);
    const type = res.subId === 0x02 ? 'stored' : 'active';
    if (!res.valid) {
      return {
        valid: false,
        type,
        codes: [],
        rawHex: res.rawHex || '',
        checksumOk: Boolean(res.checksumOk),
        badChecksum: Boolean(res.badChecksum)
      };
    }

    const d = res.payload;
    const codes = [];
    const seen = new Set();
    for (let j = 0; j + 1 < d.length; j += 2) {
      const b1 = d[j];
      const b2 = d[j + 1];
      if ((b1 === 0 && b2 === 0) || (b1 === 0xFF && b2 === 0xFF)) continue;
      if (b1 > 99 || b2 > 99) continue;
      const code = `${b1}-${b2}`;
      if (!seen.has(code)) {
        seen.add(code);
        codes.push(code);
      }
    }

    return {
      valid: true,
      type,
      codes,
      rawHex: res.rawHex,
      checksumOk: res.checksumOk
    };
  }

  function decodeHondaKlineDtcBytes(bytes, options = {}) {
    return decodeHondaKlineDtcsDetailed(bytes, options).codes;
  }

  function decodeDtcPair(b1, b2) {
    if (b1 === 0 && b2 === 0) return null;
    const prefixes = ['P', 'C', 'B', 'U'];
    const p = prefixes[(b1 >> 6) & 0x03];
    const d1 = (b1 >> 4) & 0x03;
    const d2 = b1 & 0x0f;
    const d3 = (b2 >> 4) & 0x0f;
    const d4 = b2 & 0x0f;
    return p + d1.toString(16).toUpperCase() + d2.toString(16).toUpperCase() + d3.toString(16).toUpperCase() + d4.toString(16).toUpperCase();
  }

  function decodeDtcResponse(rawResponse) {
    const lines = String(rawResponse || '').split(/\r?\n/);
    const codes = new Set();

    for (const line of lines) {
      const bytes = extractHexBytes(line);
      if (!bytes || bytes.length < 3) continue;
      // Find Mode 03 response header 0x43
      const idx = bytes.indexOf(0x43);
      if (idx === -1) continue;

      let start = idx + 1;
      // CAN ISO-TP responses often have a DTC count byte when total remaining bytes is odd
      if ((bytes.length - start) % 2 === 1) {
        start += 1;
      }
      for (let i = start; i + 1 < bytes.length; i += 2) {
        const dtc = decodeDtcPair(bytes[i], bytes[i + 1]);
        if (dtc) codes.add(dtc);
      }
    }

    return Array.from(codes);
  }

  function reassembleMode09Payload(pidByte, rawResponse) {
    const raw = String(rawResponse || '');
    if (!raw || /NO DATA|UNABLE TO CONNECT|ERROR|\?/i.test(raw)) {
      return null;
    }

    const rawLines = raw
      .replace(/\r/g, '\n')
      .replace(/>/g, '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/SEARCHING\.\.\./i.test(l));

    if (!rawLines.length) return null;

    // Check for ISO-TP frame index lines like "0: 49 02 01 ..." or standalone length lines like "014"
    const hasIsoTpFrames = rawLines.some((l) => /^[0-9A-Fa-f]{1,2}\s*:/.test(l));

    if (hasIsoTpFrames) {
      const stream = [];
      for (const line of rawLines) {
        if (/^[0-9A-Fa-f]{3}$/.test(line)) continue; // ISO-TP total byte count header e.g. "014"
        const stripped = line.replace(/^[0-9A-Fa-f]{1,2}\s*:\s*/, '');
        const b = extractHexBytes(stripped);
        if (b) stream.push(...b);
      }
      const hdrIdx = findMode09Header(stream, pidByte);
      if (hdrIdx === -1) return null;
      // Skip 0x49, pidByte, and NODI (item count byte)
      return stream.slice(hdrIdx + 3);
    }

    // Check for K-Line multi-line responses where multiple lines start with "49 <pid>"
    const parsedLines = rawLines.map((l) => extractHexBytes(l)).filter((b) => b && b.length >= 3);
    const klineMatches = parsedLines.filter((b) => b[0] === 0x49 && b[1] === pidByte);

    if (klineMatches.length > 1) {
      const payload = [];
      for (const lineBytes of klineMatches) {
        payload.push(...lineBytes.slice(3));
      }
      return payload;
    }

    // Single combined byte stream (e.g. from J2534 ISO15765 or single-line ELM)
    const allBytes = [];
    for (const lb of parsedLines) allBytes.push(...lb);
    // Check negative response 7F 09 xx
    for (let i = 0; i < allBytes.length - 1; i++) {
      if (allBytes[i] === 0x7f && allBytes[i + 1] === 0x09) return null;
    }
    const hdrIdx = findMode09Header(allBytes, pidByte);
    if (hdrIdx === -1) return null;
    return allBytes.slice(hdrIdx + 3);
  }

  function findMode09Header(bytes, pidByte) {
    for (let i = 0; i < bytes.length - 2; i++) {
      if (bytes[i] === 0x49 && bytes[i + 1] === pidByte) {
        return i;
      }
    }
    return -1;
  }

  function bytesToAsciiClean(bytes) {
    return bytes
      .filter((b) => b >= 0x20 && b <= 0x7e)
      .map((b) => String.fromCharCode(b))
      .join('')
      .trim();
  }

  function decodeVinResponse(rawResponse) {
    const payload = reassembleMode09Payload(0x02, rawResponse);
    if (!payload || !payload.length) return null;
    const ascii = payload
      .filter((b) => b !== 0x00)
      .map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ''))
      .join('')
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

    const strict = ascii.match(/[A-HJ-NPR-Z0-9]{17}/);
    if (strict) return strict[0];
    const loose = ascii.match(/[A-Z0-9]{17}/);
    return loose ? loose[0] : null;
  }

  function decodeCalIdResponse(rawResponse) {
    const payload = reassembleMode09Payload(0x04, rawResponse);
    if (!payload || !payload.length) return [];

    const results = [];
    if (payload.length >= 16 && payload.length % 16 === 0) {
      for (let i = 0; i < payload.length; i += 16) {
        const chunk = bytesToAsciiClean(payload.slice(i, i + 16));
        if (chunk) results.push(chunk);
      }
    } else {
      let cur = [];
      for (const b of payload) {
        if (b === 0x00) {
          if (cur.length) {
            const s = bytesToAsciiClean(cur);
            if (s) results.push(s);
            cur = [];
          }
        } else {
          cur.push(b);
        }
      }
      if (cur.length) {
        const s = bytesToAsciiClean(cur);
        if (s) results.push(s);
      }
    }
    return results;
  }

  function decodeCvnResponse(rawResponse) {
    const payload = reassembleMode09Payload(0x06, rawResponse);
    if (!payload || payload.length < 4) return [];
    const results = [];
    for (let i = 0; i + 3 < payload.length; i += 4) {
      const hex = payload.slice(i, i + 4)
        .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
        .join('');
      results.push(hex);
    }
    return results;
  }

  function decodeEcuNameResponse(rawResponse) {
    const payload = reassembleMode09Payload(0x0a, rawResponse);
    if (!payload || !payload.length) return null;
    const text = bytesToAsciiClean(payload);
    return text || null;
  }

  const WMI_MAKES = {
    JT: 'Toyota / Lexus', JTH: 'Lexus', JTD: 'Toyota', JTE: 'Toyota', JTM: 'Toyota', JTN: 'Toyota',
    MR0: 'Toyota', MHF: 'Toyota', PN1: 'Toyota', SB1: 'Toyota', NMT: 'Toyota', '4T1': 'Toyota', '5TD': 'Toyota', '5TF': 'Toyota', '2T1': 'Toyota',
    JHM: 'Honda', JHL: 'Honda', MRH: 'Honda', MHR: 'Honda', PMH: 'Honda', '1HG': 'Honda', '2HG': 'Honda', '5J6': 'Honda', SHH: 'Honda',
    MP1: 'Isuzu', JAA: 'Isuzu', JAL: 'Isuzu',
    MMB: 'Mitsubishi', MMT: 'Mitsubishi', JA3: 'Mitsubishi', JA4: 'Mitsubishi', JMB: 'Mitsubishi', JMY: 'Mitsubishi',
    MNT: 'Nissan', JN1: 'Nissan', JN6: 'Nissan', JN8: 'Nissan', '1N4': 'Nissan', '3N1': 'Nissan', '5N1': 'Nissan',
    MM6: 'Mazda', MM7: 'Mazda', MM8: 'Mazda', JM1: 'Mazda', JM3: 'Mazda', JM6: 'Mazda', JM7: 'Mazda',
    MN0: 'Ford', MNB: 'Ford', '1FA': 'Ford', '1FT': 'Ford', '1FM': 'Ford', '3FA': 'Ford', WF0: 'Ford',
    MMM: 'Chevrolet', '1G1': 'Chevrolet', '1GC': 'Chevrolet', KL1: 'Chevrolet',
    MMS: 'Suzuki', JS2: 'Suzuki', JS3: 'Suzuki', MHY: 'Suzuki',
    JF1: 'Subaru', JF2: 'Subaru', '4S3': 'Subaru', '4S4': 'Subaru',
    MML: 'MG', LSJ: 'MG', LC0: 'BYD', LGX: 'BYD',
    WBA: 'BMW', WBS: 'BMW', WBY: 'BMW', MMF: 'BMW', '4US': 'BMW', '5UX': 'BMW',
    WDB: 'Mercedes-Benz', WDD: 'Mercedes-Benz', W1K: 'Mercedes-Benz', W1N: 'Mercedes-Benz', '4JG': 'Mercedes-Benz',
    WAU: 'Audi', WVW: 'Volkswagen', WP0: 'Porsche', WP1: 'Porsche',
    KMH: 'Hyundai', KM8: 'Hyundai', KNA: 'Kia', KND: 'Kia',
    YV1: 'Volvo', YV4: 'Volvo',
    // Motorcycles
    MLH: 'Honda Motorcycle', MLC: 'Honda Motorcycle', JH2: 'Honda Motorcycle',
    MLE: 'Yamaha Motorcycle', JYA: 'Yamaha Motorcycle', MH3: 'Yamaha Motorcycle',
    ML5: 'Kawasaki Motorcycle', JKB: 'Kawasaki Motorcycle',
    JS1: 'Suzuki Motorcycle',
    WB1: 'BMW Motorrad', ZDM: 'Ducati'
  };

  const VIN_YEAR_CHARS = 'ABCDEFGHJKLMNPRSTVWXY123456789';

  function decodeVinInfo(vin) {
    const clean = String(vin || '').trim().toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(clean)) {
      return { valid: false, vin: clean || null, make: null, country: null, modelYear: null, wmi: null };
    }
    const wmi3 = clean.slice(0, 3);
    const wmi2 = clean.slice(0, 2);
    const make = WMI_MAKES[wmi3] || WMI_MAKES[wmi2] || null;

    let country = null;
    const c1 = clean[0];
    if (c1 === 'J') country = 'ญี่ปุ่น (Japan)';
    else if (wmi2 === 'MR' || wmi2 === 'MM' || wmi2 === 'MP' || wmi2 === 'MN' || wmi2 === 'ML') country = 'ไทย (Thailand)';
    else if (wmi2 === 'MH') country = 'อินโดนีเซีย (Indonesia)';
    else if (wmi2 === 'PM' || wmi2 === 'PN') country = 'มาเลเซีย (Malaysia)';
    else if (c1 === '1' || c1 === '4' || c1 === '5') country = 'สหรัฐอเมริกา (USA)';
    else if (c1 === '2') country = 'แคนาดา (Canada)';
    else if (c1 === '3') country = 'เม็กซิโก (Mexico)';
    else if (c1 === 'K') country = 'เกาหลีใต้ (South Korea)';
    else if (c1 === 'L') country = 'จีน (China)';
    else if (c1 === 'W') country = 'เยอรมนี (Germany)';
    else if (c1 === 'S') country = 'สหราชอาณาจักร (UK)';
    else if (c1 === 'Y') country = 'สวีเดน/ยุโรปเหนือ';
    else if (c1 === 'Z') country = 'อิตาลี (Italy)';

    const yrIdx = VIN_YEAR_CHARS.indexOf(clean[9]);
    let modelYear = null;
    if (yrIdx !== -1) {
      // Modern 30-year cycle: 2010..2039 vs 1980..2009
      const yModern = 2010 + yrIdx;
      const yPrev = 1980 + yrIdx;
      modelYear = yModern <= 2027 ? String(yModern) : `${yPrev} / ${yModern}`;
    }

    return {
      valid: true,
      vin: clean,
      wmi: wmi3,
      make,
      country,
      modelYear
    };
  }

  return {
    ELM_INIT_COMMANDS,
    ELM_TURBO_INIT_COMMANDS,
    ELM_TURBO_BOOST_COMMANDS,
    ELM_TURBO_BOOST_KLINE_COMMANDS,
    ELM_WIFI_DEFAULT_ENDPOINTS,
    ELM_PROTOCOL_HUNT_LIST,
    POLL_PIDS,
    MOTORCYCLE_POLL_PIDS,
    MOTO_FAST_PIDS,
    MOTO_RACE_PIDS,
    MOTO_SLOW_PIDS,
    HONDA_KLINE_INIT_COMMANDS,
    HONDA_KLINE_TURBO_INIT_COMMANDS,
    HONDA_KLINE_ELM_WAKEUP_COMMANDS,
    HONDA_KLINE_POLL_CMD,
    HONDA_KLINE_FRAMES,
    hondaChecksum,
    extractHexBytes,
    isElmAdapterError,
    formatFastElmCmd,
    buildMultiPidCmd,
    parseSupportedPidBitmap,
    decodePidResponse,
    decodeMultiPidResponse,
    computeBoostPsi,
    computeInjectorDutyCycle,
    classifyO2Mixture,
    decodeHondaKlineTable11,
    decodeHondaKlineTable20,
    decodeHondaKlineTableD1,
    decodeHondaKlineBytes,
    extractHondaKlineFrame,
    decodeHondaKlineEcuId,
    decodeHondaKlineDtcsDetailed,
    decodeHondaKlineDtcBytes,
    decodeDtcResponse,
    reassembleMode09Payload,
    decodeVinResponse,
    decodeCalIdResponse,
    decodeCvnResponse,
    decodeEcuNameResponse,
    decodeVinInfo
  };
}));
