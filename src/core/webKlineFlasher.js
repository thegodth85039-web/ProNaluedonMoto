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

  function buildHondaFrame(payload) {
    const body = [0x72, (payload ? payload.length : 0) + 3, ...(payload || [])];
    body.push(HondaRom.checksum8bitHonda(body));
    return body;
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
   * Rejects short/truncated frames or checksum errors immediately — NEVER pads 0xFF.
   */
  function validateKlineReadBlock(rxBytes, reqLen) {
    const rx = Array.from(rxBytes || []);
    if (!Number.isInteger(reqLen) || reqLen <= 0) {
      return { ok: false, error: 'ความยาวบล็อกที่ร้องขอไม่ถูกต้อง' };
    }
    if (rx.length < reqLen + 4) {
      return {
        ok: false,
        error: `ข้อมูลที่ได้รับไม่ครบ (${rx.length} bytes, ต้องการอย่างน้อย ${reqLen + 4} bytes) — ยกเลิกทันทีเพื่อไม่ให้ได้ไฟล์มั่ว`
      };
    }
    if (rx.includes(0x7F) && rx.length <= 8) {
      return { ok: false, error: 'กล่องปฏิเสธการอ่านข้อมูล (Negative Response 0x7F)' };
    }
    const frameLenExpected = reqLen + 4;
    for (let i = 0; i <= rx.length - frameLenExpected; i++) {
      const hdr = rx[i];
      const fLen = rx[i + 1];
      const sid = rx[i + 2];
      if ((hdr === 0x02 || hdr === 0x72) && (sid === 0x63 || sid === 0x23) && fLen === frameLenExpected) {
        const frame = rx.slice(i, i + frameLenExpected);
        const expectedChk = ObdProtocol && typeof ObdProtocol.hondaChecksum === 'function'
          ? ObdProtocol.hondaChecksum(frame.slice(0, -1))
          : null;
        if (expectedChk !== null && frame[frame.length - 1] !== expectedChk) {
          return { ok: false, error: 'Checksum ของบล็อกข้อมูลผิดพลาด — ยกเลิกการดูดเพื่อกันไฟล์เสีย' };
        }
        return { ok: true, data: frame.slice(3, 3 + reqLen) };
      }
    }
    return {
      ok: false,
      error: `รูปแบบเฟรมข้อมูลไม่ถูกต้องหรือไม่ครบ ${reqLen} bytes — ยกเลิกทันทีเพื่อไม่เติมค่ามั่ว`
    };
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
          if (stripped.length >= 2 && stripped[0] === 0x02 && stripped.length >= stripped[1]) {
            break;
          }
          // Generic K-Line response starting with 0x72 header
          if (stripped.length >= 3 && stripped[0] === 0x72 && stripped.length >= stripped[1]) {
            break;
          }
        }
        await sleep(12);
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
      const pingTotal = 3;
      let firstDecoded = null;
      let lastDecoded = null;
      let lastRawHex = '';
      let ecmidConsistent = true;

      for (let i = 0; i < pingTotal; i++) {
        const res = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES.ECU_ID, 240);
        const hex = bytesToHex(res.rx);
        if (hex) lastRawHex = hex;
        const dec = HondaEcuDb.decodeHondaEcuIdFrame(res.rx);
        log(`ECU_ID #${i + 1}/${pingTotal} RX [${hex || 'EMPTY'}] -> ${dec.valid ? dec.ecmidHex : 'NO DATA'}`);
        if (dec.valid) {
          pingOkCount += 1;
          if (!firstDecoded) firstDecoded = dec;
          else if (firstDecoded.ecmidCompact !== dec.ecmidCompact) ecmidConsistent = false;
          lastDecoded = dec;
        }
        if (i < pingTotal - 1) await sleep(40);
      }

      let tableData = null;
      for (const tbl of ['TABLE_11', 'TABLE_17', 'TABLE_10']) {
        const res = await writeAndRead(ObdProtocol.HONDA_KLINE_FRAMES[tbl], 260);
        const dec = ObdProtocol.decodeHondaKlineTable11(res.rx);
        if (dec) {
          tableData = dec;
          tableData.tableName = tbl;
          break;
        }
      }

      const ecuIdDecoded = firstDecoded || lastDecoded || {
        valid: false,
        checksumOk: false,
        ecmidBytes: [],
        ecmidCompact: '',
        ecmidHex: '',
        rawHex: lastRawHex
      };
      const ecuLookup = ecuIdDecoded.valid
        ? HondaEcuDb.lookupEcmid(ecuIdDecoded.ecmidCompact, customDb)
        : { known: false };

      const liveProbe = {
        checkedAt: Date.now(),
        ecuResponded: Boolean(lastRawHex || pingOkCount > 0 || tableData),
        pingOkCount,
        pingTotal,
        ecmidConsistent,
        ecuIdDecoded,
        ecuIdHex: ecuIdDecoded.valid ? ecuIdDecoded.ecmidHex : (lastRawHex || null),
        voltage: tableData && Number.isFinite(tableData.voltage) ? tableData.voltage : null,
        rpm: tableData && Number.isFinite(tableData.rpm) ? tableData.rpm : null,
        speed: tableData && Number.isFinite(tableData.speed) ? tableData.speed : null,
        tableData
      };

      return {
        ok: liveProbe.ecuResponded,
        liveProbe,
        ecuIdDecoded,
        ecuLookup,
        voltage: liveProbe.voltage,
        rpm: liveProbe.rpm,
        speed: liveProbe.speed,
        message: liveProbe.ecuResponded
          ? `อ่านกล่องสำเร็จ: ${ecuLookup.known ? `${ecuLookup.partNumber} (${ecuLookup.model})` : `ECMID ${ecuIdDecoded.ecmidHex || '-'}`}${liveProbe.voltage != null ? ` • แบต ${liveProbe.voltage}V` : ''}`
          : 'ไม่ได้รับสัญญาณตอบกลับจากกล่อง ECU (ตรวจสอบกุญแจ ON / สาย K-Line)'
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
      onProgress = () => {},
      signal = null
    } = {}) {
      stopLivePolling();
      if (String(romType || '').toLowerCase() === 'shindengen') {
        return {
          ok: false,
          blocked: true,
          vendorLocked: true,
          error: 'กล่อง Shindengen รุ่นนี้ยังไม่รองรับการดูด/อัด (รองรับเฉพาะแก้ไฟล์ .bin/.xdf และดูค่าสด)'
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
          const keyBytes = parseSecurityKey(securityKey);

          onProgress({ pct: 2, readBytes: 0, totalBytes, kbps: 0, etaSec: 0, message: `เริ่ม Security Access (${romType})...` });
          if (keyBytes.length >= 2) {
            const unlockFrame = buildHondaFrame([0x27, 0xE0, ...keyBytes]);
            const unlockRes = await writeAndRead(unlockFrame, 320);
            log(`Security Access RX [${bytesToHex(unlockRes.rx) || 'EMPTY'}]`);
            if (!unlockRes.rx || !unlockRes.rx.length || unlockRes.rx.includes(0x7F)) {
              return { ok: false, error: `กล่อง ECU ปฏิเสธหรือไม่ตอบรับ Security Access (RX: ${bytesToHex(unlockRes.rx) || 'EMPTY'})` };
            }
          }

          const out = new Uint8Array(totalBytes);
          const startedAt = Date.now();
          let offset = 0;
          const step = Math.max(16, Math.min(240, Number(chunkSize) || 128));

          while (offset < totalBytes) {
            if (signal && signal.aborted) {
              return { ok: false, aborted: true, error: 'ยกเลิกการอ่าน ROM โดยผู้ใช้' };
            }
            const reqLen = Math.min(step, totalBytes - offset);
            const absAddr = baseOffset + offset;
            const frame = buildHondaFrame([
              0x23,
              (absAddr >> 16) & 0xFF,
              (absAddr >> 8) & 0xFF,
              absAddr & 0xFF,
              reqLen & 0xFF
            ]);
            const res = await writeAndRead(frame, 260);
            const blk = validateKlineReadBlock(res.rx, reqLen);
            if (!blk.ok) {
              return {
                ok: false,
                error: `อ่านข้อมูลที่ 0x${absAddr.toString(16).toUpperCase()} ไม่สำเร็จ: ${blk.error}`
              };
            }
            for (let j = 0; j < reqLen; j++) {
              out[offset + j] = blk.data[j] & 0xFF;
            }

            offset += reqLen;
            const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
            const kbps = (offset / 1024) / elapsedSec;
            const etaSec = kbps > 0 ? Math.max(0, Math.round(((totalBytes - offset) / 1024) / kbps)) : 0;
            const pct = Math.min(100, Math.round((offset / totalBytes) * 10000) / 100);
            onProgress({ pct, readBytes: offset, totalBytes, kbps: Math.round(kbps * 100) / 100, etaSec, message: `กำลังอ่าน ROM (${pct.toFixed(1)}%)` });
          }

          const allFF = out.every((b) => b === 0xFF);
          const all00 = out.every((b) => b === 0x00);
          if (allFF || all00) {
            return {
              ok: false,
              error: 'ข้อมูลที่อ่านได้ว่างเปล่าทั้งหมด (0xFF/0x00) — ยกเลิกอัตโนมัติเพื่อไม่ให้ได้ไฟล์เสีย'
            };
          }

          return {
            ok: true,
            bytes: out,
            sizeBytes: out.length,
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

    return {
      isSupported: () => Boolean(serialApi && typeof serialApi.requestPort === 'function'),
      isConnected: () => connected,
      isLivePolling: () => livePolling,
      setCustomDb: (db) => { customDb = db || {}; },
      selectPort,
      connect,
      disconnect,
      readEcmId,
      readDtcs,
      clearDtcs,
      resetEcu,
      startLivePolling,
      stopLivePolling,
      runPreFlightCheck,
      readRom,
      flashRom
    };
  }

  return {
    parseSecurityKey,
    buildHondaFrame,
    stripKlineEcho,
    validateKlineReadBlock,
    createWebKlineSession
  };
}));
