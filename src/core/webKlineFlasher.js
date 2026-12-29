(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./obdProtocol'),
      require('./hondaRom'),
      require('./hondaEcuDb')
    );
  } else {
    root.WebKlineFlasher = factory(
      root.ObdProtocol,
      root.HondaRom,
      root.HondaEcuDb
    );
  }
}(typeof self !== 'undefined' ? self : this, function (ObdProtocol, HondaRom, HondaEcuDb) {
  'use strict';

  // ISO 9141-2 / Honda PGM-FI K-Line timing parameters (10400 baud, 8N1)
  const KLINE_TIMING = {
    BAUD_RATE: 10400,
    FAST_INIT_LOW_MS: 70,     // TiniL: 70ms Break LOW
    FAST_INIT_HIGH_MS: 120,   // Twup: 120ms HIGH before wakeup frame
    P1_INTER_BYTE_MAX_MS: 20, // Max inter-byte gap inside ECU response
    P2_RESP_TIMEOUT_MS: 250,  // Max wait for ECU response start
    P3_INTER_REQ_MS: 55,      // Min idle gap between tester requests
    P4_TX_BYTE_GAP_MS: 0,     // Tester inter-byte spacing (buffered UART)
    MAX_ECU_ID_RETRIES: 3
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function bytesToHex(arr) {
    return Array.from(arr || [], (b) => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0')).join(' ');
  }

  /**
   * Parse security unlock key from either Hex bytes ("48 65 6C..." or "0xAA 0xBB")
   * or ASCII passphrase (e.g. "HelloHowAreYou").
   */
  function parseSecurityKey(input) {
    const raw = String(input || '').trim();
    if (!raw) return new Uint8Array(0);

    // Explicit 0x hex or spaced hex bytes
    if (/^(?:0x)?[0-9a-fA-F]{2}(?:\s+(?:0x)?[0-9a-fA-F]{2})+$/.test(raw) || /^0x[0-9a-fA-F]+$/i.test(raw)) {
      const hexOnly = raw.replace(/0x/gi, '').replace(/\s+/g, '');
      if (hexOnly.length >= 2 && hexOnly.length % 2 === 0) {
        const out = new Uint8Array(hexOnly.length / 2);
        for (let i = 0; i < out.length; i++) {
          out[i] = parseInt(hexOnly.slice(i * 2, i * 2 + 2), 16);
        }
        return out;
      }
    }

    // ASCII text passphrase (standard for Keihin K-Line e.g. HelloHowAreYou)
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      out[i] = raw.charCodeAt(i) & 0xFF;
    }
    return out;
  }

  function buildCustomHondaFrame(headerByte, payload) {
    const body = [headerByte & 0xFF, (payload ? payload.length : 0) + 3, ...(payload || [])];
    body.push(HondaRom.checksum8bitHonda(body));
    return body;
  }

  function buildHondaFrame(payload) {
    return buildCustomHondaFrame(0x72, payload);
  }

  /**
   * Build authentic HondaECU Keihin 2-part Security Access frames (0x27 header).
   * Default passphrase "HelloHowAreYou" (14 ASCII bytes) splits into:
   *   Part 1 ("HelloHo"): 27 0B E0 48 65 6C 6C 6F 48 6F 43
   *   Part 2 ("wAreYou"): 27 0B E0 77 41 72 65 59 6F 75 22
   */
  function buildKeihinSecurityFrames(securityKey = 'HelloHowAreYou') {
    const keyBytes = Array.from(parseSecurityKey(securityKey));
    if (!keyBytes.length) return [];
    if (keyBytes.length > 7) {
      const p1 = keyBytes.slice(0, 7);
      const p2 = keyBytes.slice(7);
      return [
        { label: 'Security Part 1', frame: buildCustomHondaFrame(0x27, [0xE0, ...p1]) },
        { label: 'Security Part 2', frame: buildCustomHondaFrame(0x27, [0xE0, ...p2]) }
      ];
    }
    return [
      { label: 'Security Access', frame: buildCustomHondaFrame(0x27, [0xE0, ...keyBytes]) }
    ];
  }

  /**
   * Build Keihin K-Line memory block read frame.
   * Supports:
   *  - 'keihin_82': HondaECU 4-byte address read [0x82, 0x0A, 0x82, 0x00, a3, a2, a1, a0, len, chk]
   *  - 'keihin_72_23': KWP2000/Honda 3-byte address read [0x72, 0x08, 0x23, a2, a1, a0, len, chk]
   */
  function buildKeihinReadBlockFrame(mode, absAddr, reqLen) {
    const addr = absAddr >>> 0;
    const len = reqLen & 0xFF;
    if (mode === 'keihin_82') {
      return buildCustomHondaFrame(0x82, [
        0x82,
        0x00,
        (addr >>> 24) & 0xFF,
        (addr >>> 16) & 0xFF,
        (addr >>> 8) & 0xFF,
        addr & 0xFF,
        len
      ]);
    }
    return buildHondaFrame([
      0x23,
      (addr >>> 16) & 0xFF,
      (addr >>> 8) & 0xFF,
      addr & 0xFF,
      len
    ]);
  }

  /**
   * Strictly Read-Only K-Line diagnostic & capability probe list.
   * NEVER includes any write/erase/download/routine SIDs (0x2E, 0x31, 0x34, 0x36, 0x37, 0x3D).
   */
  function buildReadOnlyKlineScanProbes() {
    const sec27 = buildKeihinSecurityFrames('HelloHowAreYou');
    const probes = [
      // Group 1: ECU Identity & Standard Honda Tables
      { group: 'Identity', name: 'Honda ECU_ID (71 00)', frame: buildHondaFrame([0x71, 0x00]) },
      { group: 'Identity', name: 'Honda Table 0x01', frame: buildHondaFrame([0x71, 0x01]) },
      { group: 'Identity', name: 'Honda Table 0x10', frame: buildHondaFrame([0x71, 0x10]) },
      { group: 'Identity', name: 'Honda Table 0x11', frame: buildHondaFrame([0x71, 0x11]) },
      { group: 'Identity', name: 'Honda Table 0x13', frame: buildHondaFrame([0x71, 0x13]) },
      { group: 'Identity', name: 'Honda Table 0x17', frame: buildHondaFrame([0x71, 0x17]) },
      { group: 'Identity', name: 'Honda Table 0x20 (O2)', frame: buildHondaFrame([0x71, 0x20]) },
      { group: 'Identity', name: 'Honda Table 0x21', frame: buildHondaFrame([0x71, 0x21]) },
      { group: 'Identity', name: 'Honda Table 0xD0 (SW)', frame: buildHondaFrame([0x71, 0xD0]) },
      { group: 'Identity', name: 'Honda Table 0xD1 (IO)', frame: buildHondaFrame([0x71, 0xD1]) },
      { group: 'Identity', name: 'Read Active DTC (74 01)', frame: buildHondaFrame([0x74, 0x01]) },
      { group: 'Identity', name: 'Read Stored DTC (74 02)', frame: buildHondaFrame([0x74, 0x02]) },
      // Group 2: Diagnostic Session & ReadDataById (Read-Only)
      { group: 'Session', name: 'DiagSession Default (10 01)', frame: buildHondaFrame([0x10, 0x01]) },
      { group: 'Session', name: 'DiagSession Prog (10 02)', frame: buildHondaFrame([0x10, 0x02]) },
      { group: 'Session', name: 'DiagSession Ext (10 03)', frame: buildHondaFrame([0x10, 0x03]) },
      { group: 'Session', name: 'DiagSession KWP (10 85)', frame: buildHondaFrame([0x10, 0x85]) },
      { group: 'Session', name: 'ReadEcuId (1A 80)', frame: buildHondaFrame([0x1A, 0x80]) },
      { group: 'Session', name: 'ReadEcuId (1A 87)', frame: buildHondaFrame([0x1A, 0x87]) },
      { group: 'Session', name: 'ReadDID VIN (22 F1 90)', frame: buildHondaFrame([0x22, 0xF1, 0x90]) },
      { group: 'Session', name: 'ReadDID SW (22 F1 89)', frame: buildHondaFrame([0x22, 0xF1, 0x89]) },
      // Group 3: Security Access Seed Probes (Read-Only challenge requests)
      { group: 'Security', name: 'Security Seed L1 (72 -> 27 01)', frame: buildHondaFrame([0x27, 0x01]) },
      { group: 'Security', name: 'Security Seed L3 (72 -> 27 03)', frame: buildHondaFrame([0x27, 0x03]) },
      { group: 'Security', name: 'Security Seed L5 (72 -> 27 05)', frame: buildHondaFrame([0x27, 0x05]) },
      { group: 'Security', name: 'Security Seed 0xE0 (72 -> 27 E0)', frame: buildHondaFrame([0x27, 0xE0]) },
      { group: 'Security', name: 'Security Seed Hdr27 (27 -> 01)', frame: buildCustomHondaFrame(0x27, [0x01]) },
      { group: 'Security', name: 'Keihin Key P1 (27 E0 HelloHo)', frame: sec27[0].frame },
      { group: 'Security', name: 'Keihin Key P2 (27 E0 wAreYou)', frame: sec27[1].frame },
      // Group 4: Memory Read & Honda Extended Probes (16 bytes @ 0x00000000, Read-Only)
      { group: 'ReadMem', name: 'KWP ReadMem 24b (72 -> 23 000000 10)', frame: buildKeihinReadBlockFrame('keihin_72_23', 0x000000, 16) },
      { group: 'ReadMem', name: 'KWP ReadMem 32b (72 -> 23 00000000 10)', frame: buildHondaFrame([0x23, 0x00, 0x00, 0x00, 0x00, 0x10]) },
      { group: 'ReadMem', name: 'HondaECU Read 0x82 (82 82 00 00000000 10)', frame: buildKeihinReadBlockFrame('keihin_82', 0x00000000, 16) },
      { group: 'ReadMem', name: 'Honda Read 0x7B (72 -> 7B 00)', frame: buildHondaFrame([0x7B, 0x00]) },
      { group: 'ReadMem', name: 'Honda Read 0x7C (72 -> 7C 00)', frame: buildHondaFrame([0x7C, 0x00]) },
      { group: 'ReadMem', name: 'Honda Read 0x7D (72 -> 7D 00)', frame: buildHondaFrame([0x7D, 0x00]) },
      { group: 'ReadMem', name: 'Honda Read 0x7E (72 -> 7E 00)', frame: buildHondaFrame([0x7E, 0x00]) },
      { group: 'ReadMem', name: 'Honda Read 0x73 (72 -> 73 00)', frame: buildHondaFrame([0x73, 0x00]) }
    ];
    return probes;
  }

  function stripKlineEcho(txBytes, rxBytes) {
    const tx = Array.from(txBytes || []);
    const rx = Array.from(rxBytes || []);
    if (!tx.length || rx.length < tx.length) return rx;
    for (let i = 0; i < tx.length; i++) {
      if ((rx[i] & 0xFF) !== (tx[i] & 0xFF)) return rx;
    }
    return rx.slice(tx.length);
  }

  /**
   * Strict fail-safe validation for a K-Line read-memory response block.
   * Supports both HondaECU Keihin 0x82 replies and KWP2000 0x72/0x02 (0x63/0x23) replies.
   * Rejects short/truncated frames, 0x7F NRC, or checksum errors immediately — NEVER pads 0xFF.
   */
  function validateKlineReadBlock(rxBytes, reqLen) {
    const rx = Array.from(rxBytes || []);
    if (!Number.isInteger(reqLen) || reqLen <= 0) {
      return { ok: false, error: 'ความยาวบล็อกที่ร้องขอไม่ถูกต้อง' };
    }
    if (rx.includes(0x7F) && rx.length <= 10) {
      return { ok: false, nrc: true, error: 'กล่องปฏิเสธการอ่านข้อมูล (Negative Response 0x7F)' };
    }
    if (rx.length < reqLen + 4) {
      return {
        ok: false,
        error: `ข้อมูลที่ได้รับไม่ครบ (${rx.length} bytes, ต้องการอย่างน้อย ${reqLen + 4} bytes) — ยกเลิกทันทีเพื่อไม่ให้ได้ไฟล์มั่ว`
      };
    }

    const chkFn = ObdProtocol && typeof ObdProtocol.hondaChecksum === 'function'
      ? ObdProtocol.hondaChecksum
      : (HondaRom && typeof HondaRom.checksum8bitHonda === 'function' ? HondaRom.checksum8bitHonda : null);

    // Format 1: [hdr (0x02|0x72|0x82|0x01), reqLen+4, sid (0x63|0x23|0x82|0x00), ...data(reqLen), chk]
    const len4 = reqLen + 4;
    for (let i = 0; i <= rx.length - len4; i++) {
      const hdr = rx[i];
      const fLen = rx[i + 1];
      const sid = rx[i + 2];
      const validHdr = (hdr === 0x02 || hdr === 0x72 || hdr === 0x82 || hdr === 0x01);
      const validSid = (sid === 0x63 || sid === 0x23 || sid === 0x82 || sid === 0x00);
      if (validHdr && validSid && fLen === len4) {
        const frame = rx.slice(i, i + len4);
        const expectedChk = chkFn ? chkFn(frame.slice(0, -1)) : null;
        if (expectedChk !== null && frame[frame.length - 1] !== expectedChk) {
          return { ok: false, badChecksum: true, error: 'Checksum ของบล็อกข้อมูลผิดพลาด — ต้องอ่านซ้ำเพื่อกันไฟล์เสีย' };
        }
        return { ok: true, data: frame.slice(3, 3 + reqLen), frameFormat: 'hdr_sid_data' };
      }
    }

    // Format 2: HondaECU extended [0x02|0x82, reqLen+5, 0x82|0x63, 0x00, ...data(reqLen), chk]
    const len5 = reqLen + 5;
    if (rx.length >= len5) {
      for (let i = 0; i <= rx.length - len5; i++) {
        const hdr = rx[i];
        const fLen = rx[i + 1];
        const sid = rx[i + 2];
        const sub = rx[i + 3];
        if ((hdr === 0x02 || hdr === 0x82) && (sid === 0x82 || sid === 0x63) && sub === 0x00 && fLen === len5) {
          const frame = rx.slice(i, i + len5);
          const expectedChk = chkFn ? chkFn(frame.slice(0, -1)) : null;
          if (expectedChk !== null && frame[frame.length - 1] !== expectedChk) {
            return { ok: false, badChecksum: true, error: 'Checksum ของบล็อกข้อมูลผิดพลาด — ต้องอ่านซ้ำเพื่อกันไฟล์เสีย' };
          }
          return { ok: true, data: frame.slice(4, 4 + reqLen), frameFormat: 'hdr_sid_sub_data' };
        }
      }
    }

    return {
      ok: false,
      error: `รูปแบบเฟรมข้อมูลไม่ถูกต้องหรือไม่ครบ ${reqLen} bytes — ยกเลิกทันทีเพื่อไม่เติมค่ามั่ว`
    };
  }

  function validateSecurityAccessReply(rxBytes) {
    const rx = Array.from(rxBytes || []);
    if (!rx.length) {
      return { ok: false, error: 'ECU ไม่ตอบรับ (RX: EMPTY)' };
    }
    if (rx.includes(0x7F) && rx.length <= 10) {
      return { ok: false, nrc: true, error: `ECU ปฏิเสธ Security Key (Negative Response 0x7F • RX: ${bytesToHex(rx)})` };
    }
    const chkFn = ObdProtocol && typeof ObdProtocol.hondaChecksum === 'function'
      ? ObdProtocol.hondaChecksum
      : (HondaRom && typeof HondaRom.checksum8bitHonda === 'function' ? HondaRom.checksum8bitHonda : null);
    const hdr = rx[0];
    const fLen = rx[1];
    if (chkFn && (hdr === 0x02 || hdr === 0x07 || hdr === 0x27 || hdr === 0x72 || hdr === 0x01) && fLen >= 4 && rx.length >= fLen) {
      const frame = rx.slice(0, fLen);
      const expected = chkFn(frame.slice(0, -1));
      if (frame[frame.length - 1] !== expected) {
        return { ok: false, badChecksum: true, error: `Checksum คำตอบ Security Access ไม่ถูกต้อง (RX: ${bytesToHex(frame)})` };
      }
    }
    return { ok: true, rxHex: bytesToHex(rx) };
  }

  /**
   * Browser-compatible & Node-testable Honda K-Line Web Serial controller
   * supporting ECM ID, DTC read/clear/reset, Live Data, Read ROM, and Anti-Brick Flash.
   */
  function createWebKlineSession(options = {}) {
    const serialApi = options.serialApi || (typeof navigator !== 'undefined' ? navigator.serial : null);
    let customDb = options.customDb || {};
    const onLog = typeof options.onLog === 'function' ? options.onLog : () => {};
    const onTelemetry = typeof options.onTelemetry === 'function' ? options.onTelemetry : () => {};
    const onStatus = typeof options.onStatus === 'function' ? options.onStatus : () => {};

    let port = null;
    let connected = false;
    let reader = null;
    let rxQueue = [];
    let readLoopRunning = false;
    let livePolling = false;
    let pollTimer = null;
    let lockChain = Promise.resolve();
    let activeWakeLock = null;
    let unloadHandler = null;

    function log(msg, level = 'info') {
      try { onLog({ ts: Date.now(), msg, level }); } catch (_) {}
    }

    function setStatus(state, detail = '') {
      try { onStatus({ state, connected, livePolling, detail }); } catch (_) {}
    }

    function withLock(fn) {
      const next = lockChain.then(fn, fn);
      lockChain = next.catch(() => {});
      return next;
    }

    async function acquireGuards() {
      if (typeof navigator !== 'undefined' && navigator.wakeLock && navigator.wakeLock.request) {
        try {
          activeWakeLock = await navigator.wakeLock.request('screen');
        } catch (_) {}
      }
      if (typeof window !== 'undefined' && !unloadHandler) {
        unloadHandler = (e) => {
          e.preventDefault();
          e.returnValue = 'กำลังรับ/ส่งข้อมูลกับกล่อง ECU — ห้ามปิดหน้าเว็บ!';
          return e.returnValue;
        };
        window.addEventListener('beforeunload', unloadHandler);
      }
    }

    async function releaseGuards() {
      if (activeWakeLock) {
        try { await activeWakeLock.release(); } catch (_) {}
        activeWakeLock = null;
      }
      if (typeof window !== 'undefined' && unloadHandler) {
        window.removeEventListener('beforeunload', unloadHandler);
        unloadHandler = null;
      }
    }

    function startReaderPump() {
      if (!port || !port.readable || readLoopRunning) return;
      readLoopRunning = true;
      (async () => {
        try {
          reader = port.readable.getReader();
          while (readLoopRunning) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value && value.length) {
              for (let i = 0; i < value.length; i++) rxQueue.push(value[i]);
            }
          }
        } catch (_) {
          // Port closed or cancelled
        } finally {
          readLoopRunning = false;
          try { if (reader) reader.releaseLock(); } catch (_) {}
          reader = null;
        }
      })();
    }

    async function writeAndRead(txBytes, waitMs = 240) {
      if (!port || !port.writable || !connected) {
        throw new Error('ยังไม่ได้เชื่อมต่อสาย Web Serial');
      }
      rxQueue = [];
      const txArr = Uint8Array.from(txBytes);
      const writer = port.writable.getWriter();
      try {
        await writer.write(txArr);
      } finally {
        writer.releaseLock();
      }

      const deadline = Date.now() + waitMs;
      while (Date.now() < deadline) {
        if (rxQueue.length >= txArr.length + 4) {
          const stripped = stripKlineEcho(txArr, rxQueue);
          if (stripped.length >= 2) {
            const h = stripped[0];
            const declaredLen = stripped[1];
            const knownHdr = (h === 0x02 || h === 0x72 || h === 0x27 || h === 0x07 || h === 0x82 || h === 0x01 || h === 0x0E);
            if (knownHdr && declaredLen >= 4 && stripped.length >= declaredLen) {
              break;
            }
          }
        }
        await sleep(10);
      }

      const raw = rxQueue.slice();
      const rx = stripKlineEcho(txArr, raw);
      return { raw, rx };
    }

    async function selectPort() {
      if (!serialApi || typeof serialApi.requestPort !== 'function') {
        return {
          ok: false,
          error: 'เบราว์เซอร์นี้ไม่รองรับ Web Serial API (กรุณาเปิดด้วย Google Chrome หรือ Microsoft Edge บน Windows/Mac)'
        };
      }
      try {
        port = await serialApi.requestPort();
        const info = typeof port.getInfo === 'function' ? port.getInfo() : {};
        log(`เลือกพอร์ต Serial สำเร็จ${info.usbVendorId ? ` (VID: 0x${info.usbVendorId.toString(16).toUpperCase()})` : ''}`);
        setStatus('port-selected', 'เลือกสาย Serial แล้ว พร้อมกดเชื่อมต่อ ECU');
        return { ok: true, info };
      } catch (err) {
        return { ok: false, canceled: /NotFoundError|AbortError/i.test(String(err.name)), error: err.message };
      }
    }

    async function connect() {
      if (!port) {
        const sel = await selectPort();
        if (!sel.ok) return sel;
      }
      try {
        if (!port.readable) {
          await port.open({ baudRate: 10400, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
        }
        connected = true;
        startReaderPump();

        // Honda K-Line Fast-Init: 70ms Break LOW -> 120ms HIGH
        if (typeof port.setSignals === 'function') {
          try {
            await port.setSignals({ break: true });
            await sleep(70);
            await port.setSignals({ break: false });
            await sleep(120);
            log('ส่งสัญญาณ Fast-Init (Break LOW 70ms -> HIGH 120ms) สำเร็จ');
          } catch (_) {
            await sleep(120);
          }
        }

        const wake = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.WAKEUP, 180);
        log(`WAKEUP TX [${bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES.WAKEUP)}] -> RX [${bytesToHex(wake.rx) || 'EMPTY'}]`);

        const init = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.INIT, 240);
        log(`INIT TX [${bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES.INIT)}] -> RX [${bytesToHex(init.rx) || 'EMPTY'}]`);

        setStatus('connected', 'เชื่อมต่อสาย K-Line (10400 baud) สำเร็จ');
        return { ok: true, message: 'เชื่อมต่อ ECU ผ่าน Web Serial K-Line (10400 baud) สำเร็จ' };
      } catch (err) {
        connected = false;
        setStatus('error', err.message);
        return { ok: false, error: `เปิดพอร์ต Web Serial ไม่สำเร็จ: ${err.message}` };
      }
    }

    async function detachPortKeepOpen() {
      stopLivePolling();
      readLoopRunning = false;
      try {
        if (reader) await reader.cancel();
      } catch (_) {}
      try {
        if (reader) reader.releaseLock();
      } catch (_) {}
      reader = null;
      connected = false;
      port = null;
      await releaseGuards();
      return { ok: true };
    }

    async function attachPort(existingPort, { alreadyOpen = true } = {}) {
      if (!existingPort) return { ok: false, error: 'ไม่มีพอร์ต Serial ที่เปิดอยู่' };
      stopLivePolling();
      if (reader) {
        readLoopRunning = false;
        try { await reader.cancel(); } catch (_) {}
        try { reader.releaseLock(); } catch (_) {}
        reader = null;
      }
      port = existingPort;
      if (alreadyOpen && port.readable && port.writable) {
        connected = true;
        startReaderPump();
        setStatus('connected', 'ใช้สาย K-Line ที่เชื่อมต่อไว้แล้ว (10400 baud)');
        return { ok: true, reused: true };
      }
      return connect();
    }

    async function findRememberedPort(savedMeta = null) {
      if (!serialApi || typeof serialApi.getPorts !== 'function') return null;
      try {
        const ports = await serialApi.getPorts();
        if (!Array.isArray(ports) || !ports.length) return null;
        if (savedMeta && (savedMeta.usbVendorId || savedMeta.usbProductId)) {
          const exact = ports.find((p) => {
            const info = typeof p.getInfo === 'function' ? p.getInfo() : {};
            return Number(info.usbVendorId || 0) === Number(savedMeta.usbVendorId || 0)
              && Number(info.usbProductId || 0) === Number(savedMeta.usbProductId || 0);
          });
          if (exact) return exact;
        }
        return ports.length === 1 ? ports[0] : null;
      } catch (_) {
        return null;
      }
    }

    async function disconnect() {
      stopLivePolling();
      readLoopRunning = false;
      connected = false;
      try {
        if (reader) await reader.cancel();
      } catch (_) {}
      try {
        if (port && typeof port.close === 'function') await port.close();
      } catch (_) {}
      reader = null;
      await releaseGuards();
      setStatus('disconnected', 'ตัดการเชื่อมต่อสายแล้ว');
      return { ok: true };
    }

    async function probeInternal() {
      let pingOkCount = 0;
      const pingTotal = KLINE_TIMING.MAX_ECU_ID_RETRIES;
      let firstDecoded = null;
      let lastDecoded = null;
      let lastFailedDecode = null;
      let lastRawHex = '';
      let ecmidConsistent = true;
      const txRxLog = [];
      const txHex = bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES.ECU_ID);

      for (let i = 0; i < pingTotal; i++) {
        const ts = new Date().toISOString();
        const res = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.ECU_ID, KLINE_TIMING.P2_RESP_TIMEOUT_MS);
        const hex = bytesToHex(res.rx);
        const rawFullHex = bytesToHex(res.raw);
        if (hex) lastRawHex = hex;
        const dec = HondaEcuDb.decodeHondaEcuIdFrame(res.rx);
        txRxLog.push({
          ts,
          attempt: i + 1,
          cmd: 'ECU_ID',
          txHex,
          rxHex: hex || '',
          rawHexWithEcho: rawFullHex || '',
          valid: Boolean(dec.valid),
          checksumOk: Boolean(dec.checksumOk),
          expectedChecksum: dec.expectedChecksum ?? null,
          actualChecksum: dec.actualChecksum ?? null,
          errorCode: dec.errorCode || null,
          errorText: dec.errorText || '',
          ecmidHex: dec.ecmidHex || ''
        });
        log(`ECU_ID #${i + 1}/${pingTotal} TX [${txHex}] -> RX [${hex || 'EMPTY'}] -> ${dec.valid ? dec.ecmidHex : (dec.errorText || 'NO DATA')}`);
        if (dec.valid) {
          pingOkCount += 1;
          if (!firstDecoded) firstDecoded = dec;
          else if (firstDecoded.ecmidCompact !== dec.ecmidCompact) ecmidConsistent = false;
          lastDecoded = dec;
        } else {
          lastFailedDecode = dec;
        }
        if (i < pingTotal - 1) await sleep(KLINE_TIMING.P3_INTER_REQ_MS);
      }

      let tableData = null;
      for (const tbl of ['TABLE_11', 'TABLE_17', 'TABLE_10']) {
        const tblTxHex = bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES[tbl]);
        const res = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES[tbl], KLINE_TIMING.P2_RESP_TIMEOUT_MS);
        const dec = ObdProtocol.decodeHondaKlineTable11(res.rx);
        txRxLog.push({
          ts: new Date().toISOString(),
          cmd: tbl,
          txHex: tblTxHex,
          rxHex: bytesToHex(res.rx) || '',
          valid: Boolean(dec),
          errorCode: dec ? null : 'no_data'
        });
        if (dec) {
          tableData = dec;
          tableData.tableName = tbl;
          break;
        }
      }

      let ecuIdDecoded;
      if (pingOkCount > 0 && !ecmidConsistent) {
        ecuIdDecoded = {
          valid: false,
          errorCode: 'inconsistent_ecmid',
          errorText: 'สัญญาณรบกวน: อ่าน ECM ID ซ้ำได้ค่าไม่ตรงกัน (ปฏิเสธเพื่อป้องกันค่ามั่ว)',
          checksumOk: false,
          expectedChecksum: null,
          actualChecksum: null,
          headerHex: (lastDecoded && lastDecoded.headerHex) || '',
          frameLen: (lastDecoded && lastDecoded.frameLen) || 0,
          receivedLen: (lastDecoded && lastDecoded.receivedLen) || 0,
          frameOffsetStart: null,
          frameOffsetEnd: null,
          ecmidBytes: [],
          ecmidCompact: '',
          ecmidHex: '',
          payloadHex: '',
          rawHex: lastRawHex
        };
      } else if (firstDecoded && firstDecoded.valid) {
        ecuIdDecoded = firstDecoded;
      } else if (lastFailedDecode) {
        ecuIdDecoded = lastFailedDecode;
      } else {
        ecuIdDecoded = {
          valid: false,
          errorCode: 'no_response',
          errorText: 'ECU ไม่ตอบ (ตรวจสอบกุญแจ ON / สาย K-Line)',
          checksumOk: false,
          expectedChecksum: null,
          actualChecksum: null,
          headerHex: '',
          frameLen: 0,
          receivedLen: 0,
          frameOffsetStart: null,
          frameOffsetEnd: null,
          ecmidBytes: [],
          ecmidCompact: '',
          ecmidHex: '',
          payloadHex: '',
          rawHex: lastRawHex
        };
      }

      const ecuLookup = ecuIdDecoded.valid
        ? HondaEcuDb.lookupEcmid(ecuIdDecoded.ecmidCompact, customDb)
        : { known: false, matches: [] };
      const ecmDecoded = ecuIdDecoded.valid && typeof HondaEcuDb.decodeEcmId === 'function'
        ? HondaEcuDb.decodeEcmId(ecuIdDecoded.ecmidBytes, customDb)
        : null;

      const debugTrace = {
        checkedAt: Date.now(),
        transport: 'Web Serial K-Line (10400 baud)',
        timing: KLINE_TIMING,
        attempts: pingTotal,
        pingOkCount,
        ecmidConsistent,
        lastRawHex,
        frameDecode: ecuIdDecoded,
        ecmDecoded,
        ecuLookup,
        txRxLog
      };

      const liveProbe = {
        checkedAt: Date.now(),
        ecuResponded: Boolean(lastRawHex || pingOkCount > 0 || tableData),
        pingOkCount,
        pingTotal,
        ecmidConsistent,
        ecuIdDecoded,
        ecuIdHex: ecuIdDecoded.valid ? ecuIdDecoded.ecmidHex : null,
        voltage: tableData && Number.isFinite(tableData.voltage) ? tableData.voltage : null,
        rpm: tableData && Number.isFinite(tableData.rpm) ? tableData.rpm : null,
        speed: tableData && Number.isFinite(tableData.speed) ? tableData.speed : null,
        tableData,
        debugTrace
      };

      return {
        ok: Boolean(ecuIdDecoded.valid),
        ecuResponded: liveProbe.ecuResponded,
        errorCode: ecuIdDecoded.valid ? null : (ecuIdDecoded.errorCode || 'no_response'),
        errorText: ecuIdDecoded.valid ? '' : (ecuIdDecoded.errorText || 'ECU ไม่ตอบ'),
        liveProbe,
        ecuIdDecoded,
        ecmDecoded,
        ecuLookup,
        debugTrace,
        voltage: liveProbe.voltage,
        rpm: liveProbe.rpm,
        speed: liveProbe.speed,
        message: ecuIdDecoded.valid
          ? `อ่านกล่องสำเร็จ: ${ecuLookup.known ? `${ecuLookup.partNumber} (${ecuLookup.model})` : `ECMID ${ecuIdDecoded.ecmidHex} (ไม่พบในฐานข้อมูล)`}${liveProbe.voltage != null ? ` • แบต ${liveProbe.voltage}V` : ''}`
          : (ecuIdDecoded.errorText || 'ไม่ได้รับสัญญาณตอบกลับจากกล่อง ECU (ตรวจสอบกุญแจ ON / สาย K-Line)')
      };
    }

    async function readEcmId() {
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      return withLock(() => probeInternal());
    }

    async function readDtcs() {
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      return withLock(async () => {
        const curRes = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.READ_DTC, 260);
        const stoRes = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.READ_STORED_DTC, 260);
        const activeList = ObdProtocol.decodeHondaKlineDtcsDetailed
          ? ObdProtocol.decodeHondaKlineDtcsDetailed(curRes.rx)
          : [];
        const storedList = ObdProtocol.decodeHondaKlineDtcsDetailed
          ? ObdProtocol.decodeHondaKlineDtcsDetailed(stoRes.rx)
          : [];
        const activeCodes = activeList.map((d) => d.code || d);
        const storedCodes = storedList.map((d) => d.code || d);
        log(`อ่าน DTC ปัจจุบัน: [${activeCodes.join(', ') || 'ไม่มี'}] | DTC ค้าง: [${storedCodes.join(', ') || 'ไม่มี'}]`);
        return {
          ok: true,
          active: activeList,
          stored: storedList,
          codes: Array.from(new Set([...activeCodes, ...storedCodes]))
        };
      });
    }

    async function clearDtcs() {
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      return withLock(async () => {
        const res = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.CLEAR_DTC, 300);
        log(`ล้างโค้ด DTC TX [72 05 60 00 29] -> RX [${bytesToHex(res.rx) || 'EMPTY'}]`);
        return { ok: true, rxHex: bytesToHex(res.rx) };
      });
    }

    async function resetEcu() {
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      return withLock(async () => {
        const frame = buildHondaFrame([0x11, 0x01]);
        const res = await writeAndRead(frame, 300);
        log(`สั่งรีเซ็ต ECU TX [${bytesToHex(frame)}] -> RX [${bytesToHex(res.rx) || 'EMPTY'}]`);
        return { ok: true, rxHex: bytesToHex(res.rx) };
      });
    }

    function stopLivePolling() {
      livePolling = false;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      setStatus(connected ? 'connected' : 'disconnected', connected ? 'หยุดอ่านค่าสดชั่วคราว' : 'ตัดการเชื่อมต่อแล้ว');
    }

    async function startLivePolling(intervalMs = 150) {
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      if (livePolling) return { ok: true };
      livePolling = true;
      setStatus('live', 'กำลังอ่านค่าสด Honda K-Line...');
      let busy = false;
      pollTimer = setInterval(async () => {
        if (!livePolling || !connected || busy) return;
        busy = true;
        try {
          await withLock(async () => {
            for (const tbl of ['TABLE_11', 'TABLE_17', 'TABLE_10']) {
              const res = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES[tbl], 180);
              const dec = ObdProtocol.decodeHondaKlineTable11(res.rx);
              if (dec) {
                dec.tableName = tbl;
                dec.ts = Date.now();
                onTelemetry(dec);
                break;
              }
            }
          });
        } catch (err) {
          log(`Poll warn: ${err.message}`, 'warn');
        } finally {
          busy = false;
        }
      }, Math.max(80, Number(intervalMs) || 150));
      return { ok: true };
    }

    async function runPreFlightCheck(romBytes, romName, optionsArg = {}) {
      stopLivePolling();
      if (!connected) {
        const c = await connect();
        if (!c.ok) {
          const romAnalysis = romBytes && romBytes.length
            ? HondaEcuDb.identifyRomFile(romBytes, romName || 'rom.bin', '', optionsArg.checksumOffset)
            : null;
          const evaluation = HondaEcuDb.evaluatePreFlashSafety({
            liveProbe: null,
            romAnalysis,
            romBytes,
            customDb,
            options: optionsArg
          });
          return { ok: false, evaluation, error: c.error };
        }
      }

      return withLock(async () => {
        const probeRes = await probeInternal();
        const romAnalysis = romBytes && romBytes.length
          ? HondaEcuDb.identifyRomFile(romBytes, romName || 'rom.bin', '', optionsArg.checksumOffset)
          : null;
        const evaluation = HondaEcuDb.evaluatePreFlashSafety({
          liveProbe: probeRes.liveProbe,
          romAnalysis,
          romBytes,
          customDb,
          options: optionsArg
        });
        return {
          ok: evaluation.canFlash,
          evaluation,
          liveProbe: probeRes.liveProbe,
          error: evaluation.canFlash ? null : evaluation.blockingReasons.join(' | ')
        };
      });
    }

    async function readRom({
      romType = 'keihin',
      romSizeKb = 64,
      startOffset = '00000000',
      securityKey = 'HelloHowAreYou',
      chunkSize = 128,
      maxBlockRetries = 3,
      preferredReadMode = 'auto',
      allowShindengenReadProbe = false,
      allowEngineRunning = true,
      onProgress = () => {},
      signal = null
    } = {}) {
      stopLivePolling();
      const isShindengen = String(romType || '').toLowerCase() === 'shindengen';
      if (isShindengen && !allowShindengenReadProbe) {
        return {
          ok: false,
          blocked: true,
          vendorLocked: true,
          error: 'กล่อง Shindengen รุ่นนี้ไม่เปิดคำสั่งดูดผ่าน K-Line (รองรับเฉพาะโหลดไฟล์ Stock จากคลัง ECM Library, แก้ไฟล์ .bin/.xdf และดูค่าสด)'
        };
      }
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      return withLock(async () => {
        await acquireGuards();
        try {
          const totalBytes = Math.max(4096, Number(romSizeKb) * 1024);
          const baseOffset = parseInt(String(startOffset || '0').replace(/^0x/i, ''), 16) || 0;
          const retriesMax = Math.max(1, Math.min(6, Number(maxBlockRetries) || (allowEngineRunning ? 4 : 3)));
          const secFrames = buildKeihinSecurityFrames(securityKey);
          if (allowEngineRunning) {
            log('โหมดดูดไฟล์ .bin อย่างเดียว (อนุญาตดูดขณะเครื่องติด RPM > 0 ได้ — ไม่ต้องมี .xdf)');
          }

          // Step 0: Ensure K-Line diagnostic session is awake before Security Access (guards against 3-5s idle sleep)
          if (ObdProtocol && ObdProtocol.HONDA_KLINE_FRAMES && ObdProtocol.HONDA_KLINE_FRAMES.INIT) {
            const initPing = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.INIT, 200);
            log(`PRE_READ INIT TX [${bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES.INIT)}] -> RX [${bytesToHex(initPing.rx) || 'EMPTY'}]`);
            if (!initPing.rx || !initPing.rx.length) {
              if (port && typeof port.setSignals === 'function') {
                try {
                  await port.setSignals({ break: true });
                  await sleep(KLINE_TIMING.FAST_INIT_LOW_MS);
                  await port.setSignals({ break: false });
                  await sleep(KLINE_TIMING.FAST_INIT_HIGH_MS);
                  log('ปลุก K-Line ใหม่ (Fast-Init 70ms LOW / 120ms HIGH) ก่อนดูด ROM');
                } catch (_) {}
              }
              const w2 = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.WAKEUP, 180);
              log(`PRE_READ WAKEUP TX [${bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES.WAKEUP)}] -> RX [${bytesToHex(w2.rx) || 'EMPTY'}]`);
              const i2 = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.INIT, 220);
              log(`PRE_READ INIT#2 TX [${bytesToHex(ObdProtocol.HONDA_KLINE_FRAMES.INIT)}] -> RX [${bytesToHex(i2.rx) || 'EMPTY'}]`);
            }
            await sleep(KLINE_TIMING.P3_INTER_REQ_MS);
          }

          // Step 1: Security Access (Read-Only safe)
          if (isShindengen) {
            onProgress({ pct: 3, readBytes: 0, totalBytes, kbps: 0, etaSec: 0, message: 'กำลังส่งคำสั่งทดสอบปลดล็อกอ่าน (Read-Only Probe) ไปยังกล่อง Shindengen...' });
            const extSessFrame = buildHondaFrame([0x10, 0x03]);
            const extRes = await writeAndRead(extSessFrame, 280);
            log(`SHINDENGEN EXT_SESS TX [${bytesToHex(extSessFrame)}] -> RX [${bytesToHex(extRes.rx) || 'EMPTY'}]`);
            await sleep(45);

            const seedReqFrame = buildHondaFrame([0x27, 0x01]);
            const seedRes = await writeAndRead(seedReqFrame, 300);
            log(`SHINDENGEN SEED_REQ TX [${bytesToHex(seedReqFrame)}] -> RX [${bytesToHex(seedRes.rx) || 'EMPTY'}]`);
            await sleep(45);

            // Also test HondaECU 2-part 0x27 0xE0 handshake in case this ECU accepts it
            let keihinStyleOk = true;
            let lastSecRx = bytesToHex(seedRes.rx) || 'EMPTY';
            for (let sIdx = 0; sIdx < secFrames.length; sIdx++) {
              if (signal && signal.aborted) {
                return { ok: false, aborted: true, error: 'ยกเลิกการอ่าน ROM โดยผู้ใช้' };
              }
              const sf = secFrames[sIdx];
              const unlockRes = await writeAndRead(sf.frame, 320);
              log(`SHINDENGEN ${sf.label} TX [${bytesToHex(sf.frame)}] -> RX [${bytesToHex(unlockRes.rx) || 'EMPTY'}]`);
              const vSec = validateSecurityAccessReply(unlockRes.rx);
              if (!vSec.ok) {
                keihinStyleOk = false;
                lastSecRx = bytesToHex(unlockRes.rx) || 'EMPTY';
                break;
              }
              if (sIdx < secFrames.length - 1) await sleep(45);
            }

            if (!keihinStyleOk) {
              const seedHex = bytesToHex(seedRes.rx);
              return {
                ok: false,
                securityFailed: true,
                vendorLocked: true,
                seedRxHex: seedHex || '',
                error: seedHex && !seedRes.rx.includes(0x7F)
                  ? `กล่อง Shindengen ตอบ Seed [${seedHex}] แต่ต้องใช้รหัส Seed-Key เฉพาะรุ่น (ยังไม่รองรับการคำนวณ Key อัตโนมัติ) — แนะนำใช้ปุ่มโหลดไฟล์ Stock จากคลัง ECM Library แทน`
                  : `กล่อง Shindengen รุ่นนี้ล็อกการอ่านผ่าน K-Line (EXT_SESS/SEED/27E0 RX: ${lastSecRx}) — ไม่สามารถดูด ROM ผ่านสาย K-Line ทั่วไปได้ แนะนำโหลดไฟล์ Stock จากคลัง ECM Library แทน`
              };
            }
          } else {
            onProgress({ pct: 2, readBytes: 0, totalBytes, kbps: 0, etaSec: 0, message: `เริ่มปลดล็อก Security Access (โปรโตคอล HondaECU ${secFrames.length} ขั้นตอน)...` });
            for (let sIdx = 0; sIdx < secFrames.length; sIdx++) {
              if (signal && signal.aborted) {
                return { ok: false, aborted: true, error: 'ยกเลิกการอ่าน ROM โดยผู้ใช้' };
              }
              const sf = secFrames[sIdx];
              const unlockRes = await writeAndRead(sf.frame, 340);
              log(`${sf.label} TX [${bytesToHex(sf.frame)}] -> RX [${bytesToHex(unlockRes.rx) || 'EMPTY'}]`);
              const vSec = validateSecurityAccessReply(unlockRes.rx);
              if (!vSec.ok) {
                return {
                  ok: false,
                  securityFailed: true,
                  error: `ปลดล็อก ${sf.label} ไม่สำเร็จ: ${vSec.error}`
                };
              }
              if (sIdx < secFrames.length - 1) {
                await sleep(45);
              }
            }
          }
          await sleep(KLINE_TIMING.P3_INTER_REQ_MS);

          // Step 2: Block read loop with automatic read-mode detection on Block 0 + per-block retry (3x)
          const out = new Uint8Array(totalBytes);
          const startedAt = Date.now();
          let offset = 0;
          const step = Math.max(16, Math.min(240, Number(chunkSize) || 128));
          let activeReadMode = (preferredReadMode === 'keihin_82' || preferredReadMode === 'keihin_72_23')
            ? preferredReadMode
            : null;
          let totalRetriesUsed = 0;

          while (offset < totalBytes) {
            if (signal && signal.aborted) {
              return { ok: false, aborted: true, error: 'ยกเลิกการอ่าน ROM โดยผู้ใช้' };
            }
            const reqLen = Math.min(step, totalBytes - offset);
            const absAddr = baseOffset + offset;
            let blockResult = null;
            let lastErr = '';

            if (!activeReadMode) {
              // Auto-detect read command on Block 0: try HondaECU 0x82 first, then KWP2000 0x72/0x23
              const probeModes = ['keihin_82', 'keihin_72_23'];
              for (const candidateMode of probeModes) {
                for (let attempt = 1; attempt <= 2; attempt++) {
                  const frame = buildKeihinReadBlockFrame(candidateMode, absAddr, reqLen);
                  const res = await writeAndRead(frame, 320);
                  const blk = validateKlineReadBlock(res.rx, reqLen);
                  log(`READ_PROBE(${candidateMode} #${attempt}) @0x${absAddr.toString(16).toUpperCase()} TX [${bytesToHex(frame)}] -> RX [${bytesToHex(res.rx.slice(0, 16)) || 'EMPTY'}${res.rx.length > 16 ? ` ... (${res.rx.length}B)` : ''}]`);
                  if (blk.ok) {
                    activeReadMode = candidateMode;
                    blockResult = blk;
                    log(`ตรวจพบโปรโตคอลอ่านหน่วยความจำ Keihin: ${activeReadMode}`);
                    break;
                  }
                  lastErr = blk.error;
                  if (blk.nrc) break;
                  await sleep(45);
                }
                if (blockResult) break;
              }
            } else {
              for (let attempt = 1; attempt <= retriesMax; attempt++) {
                if (signal && signal.aborted) {
                  return { ok: false, aborted: true, error: 'ยกเลิกการอ่าน ROM โดยผู้ใช้' };
                }
                const frame = buildKeihinReadBlockFrame(activeReadMode, absAddr, reqLen);
                const res = await writeAndRead(frame, 300);
                const blk = validateKlineReadBlock(res.rx, reqLen);
                if (blk.ok) {
                  blockResult = blk;
                  break;
                }
                lastErr = blk.error;
                if (attempt < retriesMax) {
                  totalRetriesUsed += 1;
                  log(`Block @0x${absAddr.toString(16).toUpperCase()} อ่านพลาด (${blk.error}) — ลองอ่านซ้ำครั้งที่ ${attempt + 1}/${retriesMax}`, 'warn');
                  await sleep(45);
                }
              }
            }

            if (!blockResult || !blockResult.ok) {
              return {
                ok: false,
                error: `อ่านข้อมูลที่ 0x${absAddr.toString(16).toUpperCase()} ไม่สำเร็จหลังลองซ้ำ ${retriesMax} ครั้ง: ${lastErr}`
              };
            }

            for (let j = 0; j < reqLen; j++) {
              out[offset + j] = blockResult.data[j] & 0xFF;
            }

            offset += reqLen;
            const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
            const kbps = (offset / 1024) / elapsedSec;
            const etaSec = kbps > 0 ? Math.max(0, Math.round(((totalBytes - offset) / 1024) / kbps)) : 0;
            const pct = Math.min(100, Math.round((offset / totalBytes) * 10000) / 100);
            onProgress({
              pct,
              readBytes: offset,
              totalBytes,
              kbps: Math.round(kbps * 100) / 100,
              etaSec,
              retries: totalRetriesUsed,
              readMode: activeReadMode,
              message: `กำลังอ่าน ROM (${pct.toFixed(1)}%)${totalRetriesUsed > 0 ? ` • กู้บล็อกซ้ำ ${totalRetriesUsed} ครั้ง` : ''}`
            });
          }

          const allFF = out.every((b) => b === 0xFF);
          const all00 = out.every((b) => b === 0x00);
          if (allFF || all00) {
            return {
              ok: false,
              corrupt: true,
              error: 'ข้อมูลที่อ่านได้ว่างเปล่าทั้งหมด (0xFF/0x00) — ยกเลิกอัตโนมัติเพื่อไม่ให้ได้ไฟล์เสีย'
            };
          }

          if (out.length !== totalBytes) {
            return {
              ok: false,
              corrupt: true,
              error: `ขนาดข้อมูลไม่ครบ (${out.length}/${totalBytes} bytes) — ทิ้งไฟล์อัตโนมัติเพื่อความปลอดภัย`
            };
          }

          let romInfo = null;
          if (HondaRom && typeof HondaRom.inspectHondaRom === 'function') {
            romInfo = HondaRom.inspectHondaRom(out);
            if (romInfo && romInfo.isStandardSize && romInfo.checksumOffset !== null && !romInfo.checksumValid) {
              return {
                ok: false,
                corrupt: true,
                romInfo,
                error: `ค่า Checksum ของไฟล์ที่ดูดได้ไม่ถูกต้อง (sum8=0x${Number(romInfo.sum8 || 0).toString(16).toUpperCase().padStart(2, '0')}) — อาจมีสัญญาณรบกวนระหว่างดูด ระบบจึงทิ้งไฟล์อัตโนมัติ`
              };
            }
          }

          return {
            ok: true,
            bytes: out,
            sizeBytes: out.length,
            readMode: activeReadMode,
            retries: totalRetriesUsed,
            romInfo,
            fileName: `read_${romType}_${romSizeKb}kb.bin`
          };
        } finally {
          await releaseGuards();
        }
      });
    }

    async function flashRom({
      romBytes,
      romName = 'tuned.bin',
      romType = 'keihin',
      securityKey = 'HelloHowAreYou',
      dryRun = true,
      fixChecksum = false,
      hasTableErrors = false,
      checksumOffset,
      blockSize = 128,
      onProgress = () => {},
      signal = null
    } = {}) {
      stopLivePolling();
      const origArr = romBytes instanceof Uint8Array ? romBytes : Uint8Array.from(romBytes || []);
      if (!origArr.length) {
        return { ok: false, blocked: true, error: 'ไม่มีข้อมูลไฟล์ .bin สำหรับอัดลงกล่อง' };
      }

      const workRom = new Uint8Array(origArr);
      const romAnalysis = HondaEcuDb.identifyRomFile(workRom, romName, '', checksumOffset);
      if (romAnalysis.isCorruptOrBlank || !romAnalysis.inspect.isStandardSize) {
        const evalPre = HondaEcuDb.evaluatePreFlashSafety({
          liveProbe: null,
          romAnalysis,
          romBytes: workRom,
          customDb,
          options: { fixChecksum }
        });
        const reason = evalPre.blockingReasons[0] || 'ขนาดหรือความสมบูรณ์ไฟล์ .bin ไม่ผ่านเกณฑ์';
        return { ok: false, blocked: true, evaluation: evalPre, error: reason };
      }

      if (fixChecksum) {
        HondaRom.fixHondaChecksum(workRom, romAnalysis.inspect.checksumOffset);
      }

      if (!connected) {
        const c = await connect();
        if (!c.ok) return { ok: false, blocked: true, error: c.error };
      }

      return withLock(async () => {
        await acquireGuards();
        try {
          onProgress({ pct: 10, message: 'กำลังตรวจสอบ Pre-Flight Safety กับกล่องจริง...' });
          const probeRes = await probeInternal();
          const evaluation = HondaEcuDb.evaluatePreFlashSafety({
            liveProbe: probeRes.liveProbe,
            romAnalysis: HondaEcuDb.identifyRomFile(workRom, romName, '', checksumOffset),
            romBytes: workRom,
            customDb,
            options: { fixChecksum, enforceVendorSupport: !dryRun, hasTableErrors }
          });

          if (dryRun) {
            onProgress({
              pct: evaluation.canFlash ? 100 : 0,
              message: evaluation.canFlash ? 'Dry-Run ผ่านครบทุกด่าน พร้อมอัดจริง!' : `Dry-Run ไม่ผ่าน: ${evaluation.blockingReasons.join(' | ')}`
            });
            return {
              ok: evaluation.canFlash,
              dryRun: true,
              blocked: !evaluation.canFlash,
              evaluation,
              error: evaluation.canFlash ? null : evaluation.blockingReasons.join(' | ')
            };
          }

          // HARD ANTI-BRICK GATE
          if (!evaluation.canFlash) {
            const reason = `ห้ามอัดไฟล์เข้ากล่อง! ${evaluation.blockingReasons.join(' | ')}`;
            onProgress({ pct: 0, message: reason });
            return { ok: false, blocked: true, evaluation, error: reason };
          }

          const keyBytes = parseSecurityKey(securityKey);
          if (keyBytes.length < 2) {
            return { ok: false, evaluation, error: 'กรุณาระบุรหัส Security Key ก่อนแฟลชจริง' };
          }

          onProgress({ pct: 18, message: 'กำลังส่งคำสั่ง Security Unlock...' });
          const unlockRes = await writeAndRead(buildHondaFrame([0x27, romType === 'shindengen' ? 0x01 : 0xE0, ...keyBytes]), 320);
          if (!unlockRes.rx.length || unlockRes.rx.includes(0x7F)) {
            return { ok: false, evaluation, error: `กล่องปฏิเสธ Security Unlock (RX: ${bytesToHex(unlockRes.rx) || 'EMPTY'})` };
          }

          onProgress({ pct: 25, message: 'กำลังส่งคำสั่งลบ Flash เดิม (Erase)...' });
          const eraseRes = await writeAndRead(buildHondaFrame([0x31, 0x01, 0xFF]), 1200);
          if (!eraseRes.rx.length || eraseRes.rx.includes(0x7F)) {
            return { ok: false, evaluation, error: `ขั้นตอน Erase ไม่ได้รับ ACK (RX: ${bytesToHex(eraseRes.rx) || 'EMPTY'})` };
          }

          const step = Math.max(32, Math.min(240, Number(blockSize) || 128));
          const total = workRom.length;
          let seq = 1;
          for (let offset = 0; offset < total; offset += step) {
            if (signal && signal.aborted) {
              return { ok: false, aborted: true, error: 'ยกเลิกการแฟลชระหว่างเขียนบล็อก' };
            }
            const chunk = workRom.slice(offset, Math.min(total, offset + step));
            const wrRes = await writeAndRead(buildHondaFrame([0x36, seq & 0xFF, ...chunk]), 240);
            if (!wrRes.rx.length || wrRes.rx.includes(0x7F)) {
              return { ok: false, evaluation, error: `เขียนบล็อก #${seq} ล้มเหลว (RX: ${bytesToHex(wrRes.rx) || 'EMPTY'})` };
            }
            seq += 1;
            const pct = Math.min(96, 25 + Math.round((offset / total) * 71));
            onProgress({ pct, message: `กำลังเขียน ROM (${pct}%)` });
          }

          onProgress({ pct: 96, message: 'กำลังปิดเซสชัน Transfer Exit...' });
          await writeAndRead(buildHondaFrame([0x37]), 350);
          onProgress({ pct: 98, message: 'กำลังอ่าน ECM ID ซ้ำเพื่อยืนยันว่ากล่องตื่นปกติ...' });
          await sleep(500);
          const postProbe = await probeInternal();
          const expectedHex = evaluation.liveSummary ? evaluation.liveSummary.ecmidHex : '';
          const postHex = postProbe.ecuIdDecoded && postProbe.ecuIdDecoded.valid ? postProbe.ecuIdDecoded.ecmidHex : '';
          const wakeMatched = Boolean(postHex && (!expectedHex || postHex === expectedHex));
          const postFlashVerify = {
            ok: wakeMatched,
            ecmidHex: postHex || '-',
            expectedEcmidHex: expectedHex || '-',
            matched: wakeMatched,
            message: wakeMatched
              ? `ยืนยันกล่องตื่นปกติ! อ่าน ECM ID ซ้ำตรงกัน (${postHex})`
              : 'อัดไฟล์ครบแล้ว แต่ยังไม่อ่าน ECM ID ซ้ำได้ — กรุณาปิดแล้วเปิดสวิตช์กุญแจใหม่และตรวจกล่องอีกครั้ง'
          };
          onProgress({ pct: 100, message: postFlashVerify.message });
          return { ok: true, blocked: false, evaluation, postFlashVerify, message: postFlashVerify.message };
        } finally {
          await releaseGuards();
        }
      });
    }

    async function scanKlineServices({ onProgress = () => {}, signal = null } = {}) {
      stopLivePolling();
      if (!connected) {
        const c = await connect();
        if (!c.ok) return c;
      }
      return withLock(async () => {
        const probes = buildReadOnlyKlineScanProbes();
        const results = [];
        let ackCount = 0;
        let nrcCount = 0;
        let emptyCount = 0;
        let ecmidHex = '';

        // Ensure ECU diagnostic session is awake before scanning
        if (ObdProtocol && ObdProtocol.HONDA_KLINE_FRAMES && ObdProtocol.HONDA_KLINE_FRAMES.INIT) {
          const ping = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.INIT, 200);
          if (!ping.rx || !ping.rx.length) {
            if (port && typeof port.setSignals === 'function') {
              try {
                await port.setSignals({ break: true });
                await sleep(KLINE_TIMING.FAST_INIT_LOW_MS);
                await port.setSignals({ break: false });
                await sleep(KLINE_TIMING.FAST_INIT_HIGH_MS);
              } catch (_) {}
            }
            await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.WAKEUP, 180);
            await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.INIT, 220);
          }
          await sleep(KLINE_TIMING.P3_INTER_REQ_MS);
        }

        for (let i = 0; i < probes.length; i++) {
          if (signal && signal.aborted) {
            return {
              ok: false,
              aborted: true,
              ecmidHex,
              totalProbes: probes.length,
              scanned: results.length,
              ackCount,
              nrcCount,
              emptyCount,
              results,
              error: 'หยุดการสแกนโดยผู้ใช้'
            };
          }
          const p = probes[i];
          const txHex = bytesToHex(p.frame);
          const res = await writeAndRead(p.frame, 230);
          const rx = Array.isArray(res.rx) ? res.rx : [];
          const rxHex = bytesToHex(rx);

          let status = 'EMPTY';
          let note = 'ไม่ตอบกลับ';
          if (rx.length > 0) {
            if (rx.includes(0x7F) && rx.length <= 10) {
              status = 'NRC_7F';
              nrcCount += 1;
              note = `ECU ปฏิเสธ (Negative Response 0x7F)`;
            } else {
              status = 'ACK';
              ackCount += 1;
              note = `ตอบกลับ ${rx.length} bytes`;
              if (p.name.includes('ECU_ID') && HondaEcuDb && typeof HondaEcuDb.decodeHondaEcuIdFrame === 'function') {
                const dec = HondaEcuDb.decodeHondaEcuIdFrame(rx);
                if (dec && dec.valid) {
                  ecmidHex = dec.ecmidHex;
                  note = `ECM ID: ${dec.ecmidHex}`;
                }
              }
            }
          } else {
            emptyCount += 1;
          }

          const row = {
            index: i + 1,
            group: p.group,
            name: p.name,
            txHex,
            rxHex: rxHex || 'EMPTY',
            rxLen: rx.length,
            status,
            note
          };
          results.push(row);
          log(`SCAN [${i + 1}/${probes.length}] ${p.name} TX:[${txHex}] -> RX:[${row.rxHex}] (${status})`);
          onProgress({
            current: i + 1,
            total: probes.length,
            pct: Math.round(((i + 1) / probes.length) * 100),
            row,
            ackCount,
            nrcCount,
            emptyCount
          });
          await sleep(45);
        }

        const headerLines = [
          `=== ProNaluedon Read-Only K-Line Service Scan ===`,
          `Time    : ${new Date().toLocaleString('th-TH', { hour12: false })}`,
          `ECM ID  : ${ecmidHex || 'ไม่ทราบ'}`,
          `Summary : ${results.length} คำสั่ง | ตอบกลับ (ACK): ${ackCount} | ปฏิเสธ (7F): ${nrcCount} | ไม่ตอบ (EMPTY): ${emptyCount}`,
          `------------------------------------------------`
        ];
        const bodyLines = results.map((r) => (
          `[${r.status.padEnd(6)}] [${r.group.padEnd(8)}] ${r.name}\n` +
          `   TX: ${r.txHex}\n` +
          `   RX: ${r.rxHex}${r.note && r.status !== 'EMPTY' ? `  (${r.note})` : ''}`
        ));
        const reportText = [...headerLines, ...bodyLines].join('\n');

        return {
          ok: true,
          ecmidHex,
          totalProbes: probes.length,
          scanned: results.length,
          ackCount,
          nrcCount,
          emptyCount,
          results,
          reportText
        };
      });
    }

    return {
      isSupported: () => Boolean(serialApi && typeof serialApi.requestPort === 'function'),
      isConnected: () => connected,
      isLivePolling: () => livePolling,
      getPort: () => port,
      setCustomDb: (db) => { customDb = db || {}; },
      selectPort,
      findRememberedPort,
      attachPort,
      detachPortKeepOpen,
      connect,
      disconnect,
      readEcmId,
      readDtcs,
      clearDtcs,
      resetEcu,
      startLivePolling,
      stopLivePolling,
      runPreFlightCheck,
      scanKlineServices,
      readRom,
      flashRom
    };
  }

  return {
    KLINE_TIMING,
    parseSecurityKey,
    buildCustomHondaFrame,
    buildHondaFrame,
    buildKeihinSecurityFrames,
    buildKeihinReadBlockFrame,
    buildReadOnlyKlineScanProbes,
    stripKlineEcho,
    validateSecurityAccessReply,
    validateKlineReadBlock,
    createWebKlineSession
  };
}));
