const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const Obd = require('../core/obdProtocol');
const HondaRom = require('../core/hondaRom');
const HondaEcuDb = require('../core/hondaEcuDb');

let koffi = null;
try {
  koffi = require('koffi');
} catch (_) {
  koffi = null;
}

let ftdiApi = null;
let ftdiLoadErr = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function bytesToHex(arr) {
  return Array.from(arr || [], (b) => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

function loadFtdiDll() {
  if (ftdiApi) return { ok: true, api: ftdiApi };
  if (!koffi) return { ok: false, error: 'ไม่พบไลบรารี koffi สำหรับเรียกไดรเวอร์ FTDI (ftd2xx.dll)' };
  if (process.platform !== 'win32') {
    return { ok: false, error: 'การเชื่อมต่อสาย FTDI D2XX โดยตรงรองรับบน Windows' };
  }

  try {
    const lib = koffi.load('ftd2xx.dll');
    ftdiApi = {
      FT_CreateDeviceInfoList: lib.func('uint32 __stdcall FT_CreateDeviceInfoList(_Out_ uint32 *lpdwNumDevs)'),
      FT_GetDeviceInfoDetail: lib.func(
        'uint32 __stdcall FT_GetDeviceInfoDetail(uint32 dwIndex, _Out_ uint32 *lpdwFlags, _Out_ uint32 *lpdwType, _Out_ uint32 *lpdwID, _Out_ uint32 *lpdwLocId, _Out_ uint8 *pcSerialNumber, _Out_ uint8 *pcDescription, _Out_ uintptr *ftHandle)'
      ),
      FT_Open: lib.func('uint32 __stdcall FT_Open(int deviceNumber, _Out_ uintptr *pHandle)'),
      FT_Close: lib.func('uint32 __stdcall FT_Close(uintptr ftHandle)'),
      FT_SetBaudRate: lib.func('uint32 __stdcall FT_SetBaudRate(uintptr ftHandle, uint32 BaudRate)'),
      FT_SetDataCharacteristics: lib.func('uint32 __stdcall FT_SetDataCharacteristics(uintptr ftHandle, uint8 WordLength, uint8 StopBits, uint8 Parity)'),
      FT_SetTimeouts: lib.func('uint32 __stdcall FT_SetTimeouts(uintptr ftHandle, uint32 ReadTimeout, uint32 WriteTimeout)'),
      FT_SetLatencyTimer: lib.func('uint32 __stdcall FT_SetLatencyTimer(uintptr ftHandle, uint8 ucLatency)'),
      FT_SetBreakOn: lib.func('uint32 __stdcall FT_SetBreakOn(uintptr ftHandle)'),
      FT_SetBreakOff: lib.func('uint32 __stdcall FT_SetBreakOff(uintptr ftHandle)'),
      FT_Purge: lib.func('uint32 __stdcall FT_Purge(uintptr ftHandle, uint32 Mask)'),
      FT_Write: lib.func('uint32 __stdcall FT_Write(uintptr ftHandle, const uint8 *lpBuffer, uint32 dwBytesToWrite, _Out_ uint32 *lpdwBytesWritten)'),
      FT_Read: lib.func('uint32 __stdcall FT_Read(uintptr ftHandle, _Out_ uint8 *lpBuffer, uint32 dwBytesToRead, _Out_ uint32 *lpdwBytesReturned)'),
      FT_GetQueueStatus: lib.func('uint32 __stdcall FT_GetQueueStatus(uintptr ftHandle, _Out_ uint32 *lpdwAmountInRxQueue)')
    };
    ftdiLoadErr = null;
    return { ok: true, api: ftdiApi };
  } catch (err) {
    ftdiLoadErr = err.message;
    return { ok: false, error: `ไม่สามารถโหลด ftd2xx.dll: ${err.message}` };
  }
}

function decodeCString(buf) {
  const arr = [];
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0) break;
    arr.push(buf[i]);
  }
  return Buffer.from(arr).toString('utf8').trim();
}

function discoverFtdiDevices() {
  const loaded = loadFtdiDll();
  if (!loaded.ok) {
    return { dllLoaded: false, error: loaded.error, devices: [] };
  }
  const f = loaded.api;
  try {
    const numOut = [0];
    const rc = f.FT_CreateDeviceInfoList(numOut);
    if (rc !== 0) {
      return { dllLoaded: true, error: `FT_CreateDeviceInfoList error code ${rc}`, devices: [] };
    }
    const count = numOut[0] || 0;
    const devices = [];
    for (let i = 0; i < count; i++) {
      const flags = [0];
      const type = [0];
      const id = [0];
      const locId = [0];
      const serial = new Uint8Array(32);
      const desc = new Uint8Array(64);
      const handle = [0n];
      const rcDet = f.FT_GetDeviceInfoDetail(i, flags, type, id, locId, serial, desc, handle);
      if (rcDet === 0) {
        const descStr = decodeCString(desc) || `FTDI Device #${i}`;
        const serStr = decodeCString(serial) || '-';
        devices.push({
          index: i,
          description: descStr,
          serialNumber: serStr,
          idHex: '0x' + (id[0] >>> 0).toString(16).toUpperCase().padStart(8, '0'),
          flags: flags[0],
          inUse: (flags[0] & 0x01) !== 0
        });
      }
    }
    return { dllLoaded: true, devices, error: count === 0 ? 'ไม่พบสาย FTDI USB เสียบอยู่' : null };
  } catch (err) {
    return { dllLoaded: true, error: err.message, devices: [] };
  }
}

function ftdiReadAvailable(f, handle, maxRead = 512) {
  const q = [0];
  if (f.FT_GetQueueStatus(handle, q) !== 0 || q[0] === 0) return [];
  const toRead = Math.min(maxRead, q[0]);
  const buf = new Uint8Array(toRead);
  const readOut = [0];
  if (f.FT_Read(handle, buf, toRead, readOut) !== 0) return [];
  return Array.from(buf.slice(0, readOut[0]));
}

async function ftdiWriteAndRead(f, handle, txBytes, waitMs = 220) {
  f.FT_Purge(handle, 3); // FT_PURGE_RX | FT_PURGE_TX
  const txArr = Uint8Array.from(txBytes);
  const written = [0];
  const rcWrite = f.FT_Write(handle, txArr, txArr.length, written);
  if (rcWrite !== 0) {
    throw new Error(`FT_Write failed (code ${rcWrite})`);
  }

  const deadline = Date.now() + waitMs;
  const collected = [];
  while (Date.now() < deadline) {
    const chunk = ftdiReadAvailable(f, handle, 256);
    if (chunk.length) {
      collected.push(...chunk);
      if (collected.length >= txArr.length + 5) {
        const afterEcho = collected.slice(txArr.length);
        if (afterEcho.length >= 2 && afterEcho[0] === 0x02 && afterEcho.length >= afterEcho[1]) {
          break;
        }
      }
    }
    await sleep(14);
  }

  // Strip half-duplex K-Line TX echo if present at start
  let stripped = collected;
  if (collected.length >= txArr.length) {
    let echoMatches = true;
    for (let i = 0; i < txArr.length; i++) {
      if (collected[i] !== txArr[i]) {
        echoMatches = false;
        break;
      }
    }
    if (echoMatches) {
      stripped = collected.slice(txArr.length);
    }
  }
  return { raw: collected, rx: stripped };
}

async function openAndInitHondaKline(f, deviceIndex, logFn) {
  const handleOut = [0n];
  const rcOpen = f.FT_Open(Number(deviceIndex) || 0, handleOut);
  if (rcOpen !== 0) {
    throw new Error(`เปิดสาย FTDI index ${deviceIndex} ไม่สำเร็จ (FT_Open code ${rcOpen} — ตรวจสอบว่าไม่ถูกโปรแกรมอื่นหรือพอร์ต COM เปิดค้างอยู่)`);
  }
  const handle = handleOut[0];

  try {
    // 10400 baud, 8 data bits, 1 stop bit (0), no parity (0), 2ms latency
    f.FT_SetBaudRate(handle, 10400);
    f.FT_SetDataCharacteristics(handle, 8, 0, 0);
    f.FT_SetTimeouts(handle, 300, 300);
    f.FT_SetLatencyTimer(handle, 2);
    f.FT_Purge(handle, 3);

    logFn(`ตั้งค่าสาย FTDI (Index ${deviceIndex}) เป็น 10400 baud 8N1 สำเร็จ`);

    // Honda 70ms Break LOW -> 120ms HIGH Fast-Init
    f.FT_SetBreakOn(handle);
    await sleep(70);
    f.FT_SetBreakOff(handle);
    await sleep(120);
    f.FT_Purge(handle, 3);
    logFn('ส่งสัญญาณ Fast-Init (Break LOW 70ms -> HIGH 120ms) แล้ว');

    const wake = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.WAKEUP, 160);
    logFn(`WAKEUP TX [${bytesToHex(Obd.HONDA_KLINE_FRAMES.WAKEUP)}] -> RX [${bytesToHex(wake.rx) || 'EMPTY'}]`);

    const init = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.INIT, 240);
    logFn(`INIT TX [${bytesToHex(Obd.HONDA_KLINE_FRAMES.INIT)}] -> RX [${bytesToHex(init.rx) || 'EMPTY'}]`);

    return handle;
  } catch (err) {
    try { f.FT_Close(handle); } catch (_) {}
    throw err;
  }
}

async function readLiveEcuSnapshot(f, handle, logFn = () => {}) {
  let pingOkCount = 0;
  const pingTotal = 3;
  let firstValidDecoded = null;
  let lastValidDecoded = null;
  let lastFailedDecoded = null;
  let lastRawHex = '';
  let ecmidConsistent = true;
  const txRxLog = [];
  const txHex = bytesToHex(Obd.HONDA_KLINE_FRAMES.ECU_ID);

  for (let attempt = 1; attempt <= pingTotal; attempt++) {
    const ts = new Date().toISOString();
    const res = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.ECU_ID, 250);
    const hex = bytesToHex(res.rx);
    if (hex) lastRawHex = hex;
    const decoded = HondaEcuDb.decodeHondaEcuIdFrame(res.rx);
    txRxLog.push({
      ts,
      attempt,
      cmd: 'ECU_ID',
      txHex,
      rxHex: hex || '',
      valid: Boolean(decoded.valid),
      checksumOk: Boolean(decoded.checksumOk),
      expectedChecksum: decoded.expectedChecksum ?? null,
      actualChecksum: decoded.actualChecksum ?? null,
      errorCode: decoded.errorCode || null,
      errorText: decoded.errorText || '',
      ecmidHex: decoded.ecmidHex || ''
    });
    logFn(
      `ECU_ID #${attempt}/${pingTotal} RX [${hex || 'EMPTY'}] -> ` +
      (decoded.valid ? `ECMID ${decoded.ecmidHex}` : (decoded.errorText || 'INVALID/EMPTY'))
    );
    if (decoded.valid) {
      pingOkCount += 1;
      if (!firstValidDecoded) {
        firstValidDecoded = decoded;
      } else if (firstValidDecoded.ecmidCompact !== decoded.ecmidCompact) {
        ecmidConsistent = false;
      }
      lastValidDecoded = decoded;
    } else {
      lastFailedDecoded = decoded;
    }
    if (attempt < pingTotal) {
      await sleep(55);
    }
  }

  let tableData = null;
  for (const tbl of ['TABLE_11', 'TABLE_17', 'TABLE_10']) {
    const res = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES[tbl], 280);
    logFn(`${tbl} TX [${bytesToHex(Obd.HONDA_KLINE_FRAMES[tbl])}] -> RX [${bytesToHex(res.rx) || 'EMPTY'}]`);
    const decoded = Obd.decodeHondaKlineTable11(res.rx);
    if (decoded) {
      tableData = decoded;
      tableData.tableName = tbl;
      logFn(`อ่านค่าสดจากตาราง ${tbl} สำเร็จ: แบต ${decoded.voltage}V, รอบ ${decoded.rpm} RPM`);
      break;
    }
  }

  let ecuIdDecoded;
  if (pingOkCount > 0 && !ecmidConsistent) {
    ecuIdDecoded = {
      valid: false,
      errorCode: 'inconsistent_ecmid',
      errorText: 'สัญญาณรบกวน: อ่าน ECM ID ซ้ำได้ค่าไม่ตรงกัน',
      checksumOk: false,
      expectedChecksum: null,
      actualChecksum: null,
      ecmidBytes: [],
      ecmidCompact: '',
      ecmidHex: '',
      payloadHex: '',
      rawHex: lastRawHex
    };
  } else if (firstValidDecoded && firstValidDecoded.valid) {
    ecuIdDecoded = firstValidDecoded;
  } else if (lastFailedDecoded) {
    ecuIdDecoded = lastFailedDecoded;
  } else {
    ecuIdDecoded = {
      valid: false,
      errorCode: 'no_response',
      errorText: 'ECU ไม่ตอบ',
      checksumOk: false,
      expectedChecksum: null,
      actualChecksum: null,
      ecmidBytes: [],
      ecmidCompact: '',
      ecmidHex: '',
      payloadHex: '',
      rawHex: lastRawHex
    };
  }

  return {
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
    debugTrace: {
      checkedAt: Date.now(),
      transport: 'FTDI D2XX K-Line (10400 baud)',
      attempts: pingTotal,
      pingOkCount,
      ecmidConsistent,
      lastRawHex,
      frameDecode: ecuIdDecoded,
      txRxLog
    }
  };
}

const liveSession = {
  active: false,
  stopping: false,
  deviceIndex: 0,
  deviceName: '',
  handle: null,
  f: null,
  emit: () => {},
  loopPromise: null,
  lockChain: Promise.resolve(),
  primaryTable: null,
  secondaryTables: [],
  supportedTables: [],
  supportedFields: new Set(),
  ecuIdDecoded: null,
  ecuLookup: null,
  customDb: {},
  rawTableSnapshots: {},
  latestSwitches: null,
  latestOutputs: null,
  lastSample: null,
  stats: {
    rxOkCount: 0,
    badChecksumCount: 0,
    timeoutCount: 0,
    hz: 0,
    startedAt: 0,
    lastFrameAt: 0
  }
};

function withLiveLock(fn) {
  const next = liveSession.lockChain.then(fn, fn);
  liveSession.lockChain = next.catch(() => {});
  return next;
}

function recordTableSnapshot(tableKey, frameBytes, resObj, note = '') {
  const snap = {
    table: tableKey,
    status: resObj.valid ? 'ok' : (resObj.badChecksum ? 'bad_checksum' : (resObj.negativeResponse ? 'nrc' : 'no_data')),
    checksumOk: Boolean(resObj.checksumOk),
    length: resObj.frameLen || (Array.isArray(frameBytes) ? frameBytes.length : 0),
    rawHex: resObj.rawHex || bytesToHex(frameBytes) || '',
    payloadHex: resObj.payloadHex || '',
    note,
    at: Date.now()
  };
  liveSession.rawTableSnapshots[tableKey] = snap;
  return snap;
}

async function probeSingleTable(f, handle, tableKey, frameBytes, decoderFn, waitMs = 240) {
  const tx = await ftdiWriteAndRead(f, handle, frameBytes, waitMs);
  const service = frameBytes[2];
  const subId = frameBytes[3];
  const frameRes = Obd.extractHondaKlineFrame(tx.rx, service, [subId], { requireChecksum: true });
  let decoded = null;
  if (frameRes.valid && typeof decoderFn === 'function') {
    decoded = decoderFn(tx.rx, { requireChecksum: true });
  }
  const snap = recordTableSnapshot(tableKey, tx.rx, frameRes, decoded ? 'decoded' : (frameRes.valid ? 'empty_decode' : ''));
  return { tableKey, frameRes, decoded, snap, rx: tx.rx };
}

async function readHondaDtcsOnHandle(f, handle) {
  const actTx = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.READ_DTC, 280);
  const actFrame = Obd.extractHondaKlineFrame(actTx.rx, 0x74, [0x01], { requireChecksum: true });
  const actDet = Obd.decodeHondaKlineDtcsDetailed(actTx.rx, { requireChecksum: true });
  recordTableSnapshot('READ_DTC', actTx.rx, actFrame, `Active: ${actDet.codes.length}`);

  const stoTx = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.READ_STORED_DTC, 280);
  const stoFrame = Obd.extractHondaKlineFrame(stoTx.rx, 0x74, [0x02], { requireChecksum: true });
  const stoDet = Obd.decodeHondaKlineDtcsDetailed(stoTx.rx, { requireChecksum: true });
  recordTableSnapshot('READ_STORED_DTC', stoTx.rx, stoFrame, `Stored: ${stoDet.codes.length}`);

  const combined = Array.from(new Set([...actDet.codes, ...stoDet.codes]));
  return {
    active: actDet.codes,
    stored: stoDet.codes,
    combined,
    activeHex: actDet.rawHex,
    storedHex: stoDet.rawHex
  };
}

async function scanCapabilitiesOnHandle(f, handle, customDb = {}) {
  const scanLog = [];
  liveSession.rawTableSnapshots = {};

  // 1. Read ECU_ID (up to 2 attempts)
  let ecuIdDecoded = { valid: false, checksumOk: false, ecmidBytes: [], ecmidCompact: '', ecmidHex: '', payloadHex: '', rawHex: '' };
  for (let i = 0; i < 2; i++) {
    const idTx = await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.ECU_ID, 250);
    const idFrame = Obd.extractHondaKlineFrame(idTx.rx, 0x71, [0x00], { requireChecksum: true });
    const decId = HondaEcuDb.decodeHondaEcuIdFrame(idTx.rx);
    recordTableSnapshot('ECU_ID', idTx.rx, idFrame, decId.valid ? `ECMID ${decId.ecmidHex}` : '');
    scanLog.push(`ECU_ID #${i + 1}: ${decId.valid ? decId.ecmidHex : (idFrame.badChecksum ? 'BAD CHECKSUM' : 'NO DATA')}`);
    if (decId.valid) {
      ecuIdDecoded = decId;
      break;
    }
    await sleep(35);
  }

  const ecuLookup = ecuIdDecoded.valid
    ? HondaEcuDb.lookupEcmid(ecuIdDecoded.ecmidCompact, customDb)
    : { known: false };

  // 2. Auto-probe primary sensor tables (TABLE_11 -> TABLE_17 -> TABLE_10 -> TABLE_13)
  let primaryTable = null;
  let initialSample = null;
  const supportedTables = [];
  if (ecuIdDecoded.valid) supportedTables.push('ECU_ID');

  for (const tbl of ['TABLE_11', 'TABLE_17', 'TABLE_10', 'TABLE_13']) {
    const res = await probeSingleTable(f, handle, tbl, Obd.HONDA_KLINE_FRAMES[tbl], Obd.decodeHondaKlineTable11, 250);
    scanLog.push(`${tbl}: ${res.snap.status}${res.decoded ? ` (RPM=${res.decoded.rpm ?? '-'}, V=${res.decoded.voltage ?? '-'})` : ''}`);
    if (res.frameRes.valid && res.decoded) {
      primaryTable = tbl;
      initialSample = Object.assign({ timestamp: Date.now(), table: tbl }, res.decoded);
      supportedTables.push(tbl);
      break;
    }
  }

  // 3. Probe O2 / Fuel Trim tables (TABLE_20 / TABLE_21)
  const secondaryTables = [];
  for (const tbl of ['TABLE_20', 'TABLE_21']) {
    const res = await probeSingleTable(f, handle, tbl, Obd.HONDA_KLINE_FRAMES[tbl], Obd.decodeHondaKlineTable20, 220);
    scanLog.push(`${tbl}: ${res.snap.status}`);
    if (res.frameRes.valid && res.decoded) {
      secondaryTables.push(tbl);
      supportedTables.push(tbl);
      if (initialSample) Object.assign(initialSample, res.decoded);
      break;
    }
  }

  // 4. Probe Digital Switch/Output tables (TABLE_D1 / TABLE_D0)
  let initialSwitches = null;
  let initialOutputs = null;
  for (const tbl of ['TABLE_D1', 'TABLE_D0']) {
    const res = await probeSingleTable(f, handle, tbl, Obd.HONDA_KLINE_FRAMES[tbl], Obd.decodeHondaKlineTableD1, 220);
    scanLog.push(`${tbl}: ${res.snap.status}`);
    if (res.frameRes.valid && res.decoded) {
      secondaryTables.push(tbl);
      supportedTables.push(tbl);
      initialSwitches = res.decoded.switches;
      initialOutputs = res.decoded.outputs;
      break;
    }
  }

  // Compute Injector Duty Cycle if both rpm & injectorMs exist
  if (initialSample && Number.isFinite(initialSample.rpm) && Number.isFinite(initialSample.injectorMs)) {
    const duty = Obd.computeInjectorDutyCycle(initialSample.injectorMs, initialSample.rpm);
    if (duty !== null) initialSample.injectorDuty = duty;
  }

  // 5. Read Active + Stored DTCs
  const dtcs = await readHondaDtcsOnHandle(f, handle);
  scanLog.push(`DTC: Active=${dtcs.active.length}, Stored=${dtcs.stored.length}`);

  return {
    ecuIdDecoded,
    ecuLookup,
    primaryTable,
    secondaryTables,
    supportedTables,
    initialSample,
    initialSwitches,
    initialOutputs,
    dtcs,
    rawTableSnapshots: Object.assign({}, liveSession.rawTableSnapshots),
    scanLog
  };
}

function accumulateSupportedFields(sample) {
  if (!sample || typeof sample !== 'object') return;
  for (const [k, v] of Object.entries(sample)) {
    if (k === 'timestamp' || k === 'table') continue;
    if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
      liveSession.supportedFields.add(k);
    }
  }
}

async function runLivePollLoop() {
  let tickNum = 0;
  let consecutiveFailures = 0;
  let hzWindowStart = Date.now();
  let hzWindowFrames = 0;

  while (liveSession.active && !liveSession.stopping) {
    tickNum += 1;
    let hadOkThisTick = false;

    try {
      await withLiveLock(async () => {
        if (!liveSession.active || liveSession.stopping || !liveSession.handle || !liveSession.f) return;
        const { f, handle, primaryTable, secondaryTables } = liveSession;
        if (!primaryTable) return;

        const merged = Object.assign({ timestamp: Date.now(), table: primaryTable }, liveSession.lastSample || {});
        const pRes = await probeSingleTable(f, handle, primaryTable, Obd.HONDA_KLINE_FRAMES[primaryTable], Obd.decodeHondaKlineTable11, 180);

        if (pRes.frameRes.valid && pRes.decoded) {
          Object.assign(merged, pRes.decoded);
          merged.timestamp = Date.now();
          hadOkThisTick = true;
          consecutiveFailures = 0;
          liveSession.stats.rxOkCount += 1;
          liveSession.stats.lastFrameAt = Date.now();
          hzWindowFrames += 1;
        } else if (pRes.frameRes.badChecksum) {
          liveSession.stats.badChecksumCount += 1;
          consecutiveFailures += 1;
        } else {
          liveSession.stats.timeoutCount += 1;
          consecutiveFailures += 1;
        }

        // Poll O2 / D1 secondary tables every 2nd tick
        if (hadOkThisTick && (tickNum % 2 === 0) && secondaryTables.length) {
          for (const secTbl of secondaryTables) {
            if (!liveSession.active || liveSession.stopping) break;
            const isO2 = secTbl === 'TABLE_20' || secTbl === 'TABLE_21';
            const dec = isO2 ? Obd.decodeHondaKlineTable20 : Obd.decodeHondaKlineTableD1;
            const sRes = await probeSingleTable(f, handle, secTbl, Obd.HONDA_KLINE_FRAMES[secTbl], dec, 170);
            if (sRes.frameRes.valid && sRes.decoded) {
              if (isO2) {
                Object.assign(merged, sRes.decoded);
              } else {
                liveSession.latestSwitches = sRes.decoded.switches;
                liveSession.latestOutputs = sRes.decoded.outputs;
              }
            } else if (sRes.frameRes.badChecksum) {
              liveSession.stats.badChecksumCount += 1;
            }
          }
        }

        if (hadOkThisTick) {
          if (Number.isFinite(merged.rpm) && Number.isFinite(merged.injectorMs)) {
            const duty = Obd.computeInjectorDutyCycle(merged.injectorMs, merged.rpm);
            if (duty !== null) merged.injectorDuty = duty;
          }
          liveSession.lastSample = merged;
          accumulateSupportedFields(merged);

          const now = Date.now();
          if (now - hzWindowStart >= 1000) {
            liveSession.stats.hz = Math.round((hzWindowFrames / ((now - hzWindowStart) / 1000)) * 10) / 10;
            hzWindowStart = now;
            hzWindowFrames = 0;
          }

          liveSession.emit({
            type: 'telemetry',
            sample: merged,
            switches: liveSession.latestSwitches,
            outputs: liveSession.latestOutputs,
            supportedFields: Array.from(liveSession.supportedFields),
            supportedTables: liveSession.supportedTables.slice(),
            rawTableSnapshots: Object.assign({}, liveSession.rawTableSnapshots),
            stats: Object.assign({}, liveSession.stats)
          });
        }

        // Recover session automatically if ECU temporarily slept (e.g. key cycled)
        if (consecutiveFailures >= 8) {
          consecutiveFailures = 0;
          liveSession.emit({ type: 'status', status: 'reconnecting', message: 'ขาดการตอบกลับจาก ECU กำลังปลุก K-Line ใหม่...' });
          try {
            f.FT_SetBreakOn(handle);
            await sleep(70);
            f.FT_SetBreakOff(handle);
            await sleep(120);
            f.FT_Purge(handle, 3);
            await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.WAKEUP, 160);
            await ftdiWriteAndRead(f, handle, Obd.HONDA_KLINE_FRAMES.INIT, 220);
          } catch (_) {}
        }
      });
    } catch (err) {
      liveSession.emit({ type: 'status', status: 'error', message: err.message });
    }

    await sleep(65);
  }
}

async function stopFtdiLiveSession(reason = 'user') {
  if (!liveSession.active && liveSession.handle === null) {
    return { ok: true, wasActive: false };
  }
  liveSession.stopping = true;
  if (liveSession.loopPromise) {
    await Promise.race([liveSession.loopPromise, sleep(1200)]);
  }
  await withLiveLock(async () => {
    if (liveSession.handle !== null && liveSession.f) {
      try { liveSession.f.FT_Close(liveSession.handle); } catch (_) {}
    }
    liveSession.active = false;
    liveSession.stopping = false;
    liveSession.handle = null;
    liveSession.loopPromise = null;
    liveSession.primaryTable = null;
    liveSession.secondaryTables = [];
    liveSession.supportedTables = [];
    liveSession.supportedFields = new Set();
    liveSession.latestSwitches = null;
    liveSession.latestOutputs = null;
    liveSession.lastSample = null;
  });
  try {
    liveSession.emit({ type: 'stopped', reason });
  } catch (_) {}
  return { ok: true, wasActive: true, reason };
}

async function startFtdiLiveSession({ deviceIndex = 0, customDb = {} } = {}, emitEvent = () => {}) {
  await stopFtdiLiveSession('restarting');

  const loaded = loadFtdiDll();
  if (!loaded.ok) {
    return { ok: false, error: loaded.error };
  }
  const f = loaded.api;
  const disc = discoverFtdiDevices();
  const devObj = (disc.devices || []).find((d) => d.index === Number(deviceIndex)) || (disc.devices || [])[0];
  const deviceName = devObj ? `${devObj.description} (${devObj.serialNumber})` : `FTDI #${deviceIndex}`;

  const scanMessages = [];
  let handle = null;
  try {
    handle = await openAndInitHondaKline(f, deviceIndex, (m) => scanMessages.push(m));
    const cap = await scanCapabilitiesOnHandle(f, handle, customDb);

    if (!cap.ecuIdDecoded.valid && !cap.primaryTable) {
      try { f.FT_Close(handle); } catch (_) {}
      return {
        ok: false,
        error: 'เปิดสาย FTDI สำเร็จ แต่กล่อง ECU ยังไม่ตอบกลับ (ตรวจสอบกุญแจ ON / สาย K-Line / ไฟเลี้ยง 12V)',
        rawTableSnapshots: cap.rawTableSnapshots,
        scanLog: [...scanMessages, ...cap.scanLog]
      };
    }

    liveSession.active = true;
    liveSession.stopping = false;
    liveSession.deviceIndex = Number(deviceIndex) || 0;
    liveSession.deviceName = deviceName;
    liveSession.handle = handle;
    liveSession.f = f;
    liveSession.emit = emitEvent;
    liveSession.customDb = customDb || {};
    liveSession.primaryTable = cap.primaryTable;
    liveSession.secondaryTables = cap.secondaryTables;
    liveSession.supportedTables = cap.supportedTables;
    liveSession.ecuIdDecoded = cap.ecuIdDecoded;
    liveSession.ecuLookup = cap.ecuLookup;
    liveSession.latestSwitches = cap.initialSwitches;
    liveSession.latestOutputs = cap.initialOutputs;
    liveSession.lastSample = cap.initialSample;
    liveSession.supportedFields = new Set();
    accumulateSupportedFields(cap.initialSample);
    liveSession.stats = {
      rxOkCount: cap.initialSample ? 1 : 0,
      badChecksumCount: 0,
      timeoutCount: 0,
      hz: 0,
      startedAt: Date.now(),
      lastFrameAt: cap.initialSample ? Date.now() : 0
    };

    liveSession.loopPromise = runLivePollLoop();

    return {
      ok: true,
      deviceIndex: liveSession.deviceIndex,
      deviceName,
      ecuIdDecoded: cap.ecuIdDecoded,
      ecuLookup: cap.ecuLookup,
      primaryTable: cap.primaryTable,
      secondaryTables: cap.secondaryTables,
      supportedTables: cap.supportedTables,
      supportedFields: Array.from(liveSession.supportedFields),
      initialSample: cap.initialSample,
      switches: cap.initialSwitches,
      outputs: cap.initialOutputs,
      dtcs: cap.dtcs,
      rawTableSnapshots: cap.rawTableSnapshots,
      scanLog: [...scanMessages, ...cap.scanLog]
    };
  } catch (err) {
    if (handle !== null) {
      try { f.FT_Close(handle); } catch (_) {}
    }
    return { ok: false, error: err.message, scanLog: scanMessages };
  }
}

async function ftdiLiveReadDtcs() {
  if (!liveSession.active || !liveSession.handle || !liveSession.f) {
    return { ok: false, error: 'ยังไม่ได้เชื่อมต่อ FTDI D2XX แบบดูค่าสด' };
  }
  return withLiveLock(async () => {
    const dtcs = await readHondaDtcsOnHandle(liveSession.f, liveSession.handle);
    return {
      ok: true,
      dtcs,
      rawTableSnapshots: Object.assign({}, liveSession.rawTableSnapshots)
    };
  });
}

async function ftdiLiveClearDtcs() {
  if (!liveSession.active || !liveSession.handle || !liveSession.f) {
    return { ok: false, error: 'ยังไม่ได้เชื่อมต่อ FTDI D2XX แบบดูค่าสด' };
  }
  return withLiveLock(async () => {
    const clrTx = await ftdiWriteAndRead(liveSession.f, liveSession.handle, Obd.HONDA_KLINE_FRAMES.CLEAR_DTC, 350);
    const clrFrame = Obd.extractHondaKlineFrame(clrTx.rx, 0x60, [0x00], { requireChecksum: false });
    recordTableSnapshot('CLEAR_DTC', clrTx.rx, clrFrame, 'Clear DTC sent');
    await sleep(120);
    const dtcs = await readHondaDtcsOnHandle(liveSession.f, liveSession.handle);
    return {
      ok: true,
      dtcs,
      rawHex: bytesToHex(clrTx.rx),
      rawTableSnapshots: Object.assign({}, liveSession.rawTableSnapshots)
    };
  });
}

async function ftdiLiveRescan(customDb) {
  if (!liveSession.active || !liveSession.handle || !liveSession.f) {
    return { ok: false, error: 'ยังไม่ได้เชื่อมต่อ FTDI D2XX แบบดูค่าสด' };
  }
  if (customDb && typeof customDb === 'object') {
    liveSession.customDb = customDb;
  }
  return withLiveLock(async () => {
    const cap = await scanCapabilitiesOnHandle(liveSession.f, liveSession.handle, liveSession.customDb);
    liveSession.primaryTable = cap.primaryTable;
    liveSession.secondaryTables = cap.secondaryTables;
    liveSession.supportedTables = cap.supportedTables;
    liveSession.ecuIdDecoded = cap.ecuIdDecoded;
    liveSession.ecuLookup = cap.ecuLookup;
    liveSession.latestSwitches = cap.initialSwitches;
    liveSession.latestOutputs = cap.initialOutputs;
    if (cap.initialSample) {
      liveSession.lastSample = cap.initialSample;
      accumulateSupportedFields(cap.initialSample);
    }
    return {
      ok: true,
      ecuIdDecoded: cap.ecuIdDecoded,
      ecuLookup: cap.ecuLookup,
      primaryTable: cap.primaryTable,
      supportedTables: cap.supportedTables,
      supportedFields: Array.from(liveSession.supportedFields),
      initialSample: cap.initialSample,
      switches: cap.initialSwitches,
      outputs: cap.initialOutputs,
      dtcs: cap.dtcs,
      rawTableSnapshots: cap.rawTableSnapshots,
      scanLog: cap.scanLog
    };
  });
}

function updateFtdiLiveCustomDb(customDb = {}) {
  liveSession.customDb = customDb || {};
  if (!liveSession.active || !liveSession.ecuIdDecoded || !liveSession.ecuIdDecoded.valid) return null;
  liveSession.ecuLookup = HondaEcuDb.lookupEcmid(liveSession.ecuIdDecoded.ecmidCompact, liveSession.customDb);
  try {
    liveSession.emit({
      type: 'identity',
      ecuIdDecoded: liveSession.ecuIdDecoded,
      ecuLookup: liveSession.ecuLookup,
      supportedTables: liveSession.supportedTables.slice()
    });
  } catch (_) {}
  return liveSession.ecuLookup;
}

function getFtdiLiveStatus() {
  return {
    active: Boolean(liveSession.active),
    deviceIndex: liveSession.deviceIndex,
    deviceName: liveSession.deviceName,
    primaryTable: liveSession.primaryTable,
    supportedTables: liveSession.supportedTables.slice(),
    supportedFields: Array.from(liveSession.supportedFields),
    ecuIdDecoded: liveSession.ecuIdDecoded,
    ecuLookup: liveSession.ecuLookup,
    stats: Object.assign({}, liveSession.stats)
  };
}

async function ftdiProbeEcu({ deviceIndex = 0, customDb = {} } = {}, emitLog = () => {}) {
  const loaded = loadFtdiDll();
  if (!loaded.ok) return { ok: false, error: loaded.error, log: [] };
  const f = loaded.api;
  const logs = [];
  const pushLog = (msg) => {
    const line = `[${new Date().toLocaleTimeString('th-TH', { hour12: false })}] ${msg}`;
    logs.push(line);
    emitLog({ stage: 'probe', message: line });
  };

  if (liveSession.active) {
    pushLog('กำลังพักการเชื่อมต่อดูค่าสด FTDI ชั่วคราวเพื่อเปิดสายให้หน้าอัดไฟล์...');
    await stopFtdiLiveSession('released_for_flasher');
    await sleep(160);
  }

  let handle = null;
  try {
    handle = await openAndInitHondaKline(f, deviceIndex, pushLog);
    const snapshot = await readLiveEcuSnapshot(f, handle, pushLog);
    const ecuLookup = snapshot.ecuIdDecoded.valid
      ? HondaEcuDb.lookupEcmid(snapshot.ecuIdDecoded.ecmidCompact, customDb)
      : { known: false };

    const modelSummary = ecuLookup.known
      ? `${ecuLookup.partNumber || ecuLookup.ecuCode}${ecuLookup.model ? ` (${ecuLookup.model})` : ''}`
      : (snapshot.ecuIdDecoded.valid ? `ECMID ${snapshot.ecuIdDecoded.ecmidHex} (ยังไม่ลงทะเบียน)` : '');

    return {
      ok: Boolean(snapshot.ecuIdDecoded.valid),
      errorCode: snapshot.ecuIdDecoded.valid ? null : (snapshot.ecuIdDecoded.errorCode || 'no_response'),
      errorText: snapshot.ecuIdDecoded.valid ? '' : (snapshot.ecuIdDecoded.errorText || 'ECU ไม่ตอบ'),
      ecuIdHex: snapshot.ecuIdHex,
      ecmidHex: snapshot.ecuIdDecoded.ecmidHex || null,
      ecmidCompact: snapshot.ecuIdDecoded.ecmidCompact || null,
      ecuLookup,
      voltage: snapshot.voltage,
      rpm: snapshot.rpm,
      speed: snapshot.speed,
      pingOkCount: snapshot.pingOkCount,
      pingTotal: snapshot.pingTotal,
      ecmidConsistent: snapshot.ecmidConsistent,
      ecuIdDecoded: snapshot.ecuIdDecoded,
      ecuResponded: snapshot.ecuResponded,
      tableData: snapshot.tableData,
      liveProbe: snapshot,
      debugTrace: Object.assign({}, snapshot.debugTrace || {}, { ecuLookup }),
      log: logs,
      message: snapshot.ecuIdDecoded.valid
        ? `สื่อสารกับกล่อง ECU สำเร็จ${modelSummary ? ` • ${modelSummary}` : ''}${snapshot.voltage != null ? ` • แบต ${snapshot.voltage}V` : ''}`
        : (snapshot.ecuIdDecoded.errorText || 'เปิดสาย FTDI สำเร็จ แต่กล่อง ECU ยังไม่ตอบกลับ (ตรวจสอบกุญแจ ON / สาย K-Line / ไฟเลี้ยง 12V)')
    };
  } catch (err) {
    pushLog(`ERR: ${err.message}`);
    return { ok: false, error: err.message, log: logs };
  } finally {
    if (handle !== null) {
      try { f.FT_Close(handle); } catch (_) {}
    }
  }
}

async function ftdiPreFlightCheck(options = {}, emitLog = () => {}) {
  const {
    deviceIndex = 0,
    romPath = '',
    romName = '',
    checksumOffset,
    fixChecksum = false,
    hasTableErrors = false,
    enforceVendorSupport = false,
    requireChecksum = false,
    customDb = {}
  } = options;

  const logs = [];
  const pushLog = (msg, level = 'info') => {
    const line = `[${new Date().toLocaleTimeString('th-TH', { hour12: false })}] ${msg}`;
    logs.push(line);
    emitLog({ stage: 'preflight', message: line, level });
  };

  if (!romPath || !fs.existsSync(romPath)) {
    const msg = 'ไม่พบไฟล์ .bin บนดิสก์ กรุณาเลือกไฟล์ที่จะอัดเข้ากล่องก่อน';
    pushLog(msg, 'err');
    const evaluation = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: null,
      romAnalysis: null,
      customDb,
      options: { fixChecksum }
    });
    return { ok: false, evaluation, log: logs, error: msg };
  }

  let rom;
  let effectiveName = romName || path.basename(romPath);
  try {
    const stat = fs.statSync(romPath);
    if (!stat.isFile()) {
      const msg = 'เส้นทางที่เลือกไม่ใช่ไฟล์ .bin ที่ถูกต้อง';
      pushLog(msg, 'err');
      return { ok: false, evaluation: null, log: logs, error: msg };
    }
    rom = new Uint8Array(fs.readFileSync(romPath));
  } catch (readErr) {
    const msg = `อ่านไฟล์ .bin จากดิสก์ไม่สำเร็จ: ${readErr.message}`;
    pushLog(msg, 'err');
    return { ok: false, evaluation: null, log: logs, error: msg };
  }

  const parsedCustomOffset = typeof checksumOffset === 'string' && /^0x/i.test(checksumOffset.trim())
    ? parseInt(checksumOffset.trim(), 16)
    : (Number.isInteger(Number(checksumOffset)) ? Number(checksumOffset) : undefined);

  const romAnalysis = HondaEcuDb.identifyRomFile(rom, effectiveName, romPath, parsedCustomOffset);
  pushLog(`ตรวจสอบไฟล์ ${effectiveName} (${romAnalysis.sizeKb} KB • CRC32: ${romAnalysis.crc32Hex}) • รหัสจากไฟล์: ${romAnalysis.partNumber || 'ไม่ระบุ'}`);

  if (romAnalysis.isCorruptOrBlank || !romAnalysis.inspect.isStandardSize) {
    const evaluation = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: null,
      romAnalysis,
      romBytes: rom,
      customDb,
      options: { fixChecksum }
    });
    const reason = evaluation.blockingReasons[0] || 'ไฟล์ .bin ไม่สมบูรณ์';
    pushLog(`บล็อกล่วงหน้า: ${reason}`, 'err');
    return { ok: false, evaluation, log: logs, error: reason };
  }

  const loaded = loadFtdiDll();
  if (!loaded.ok) {
    pushLog(loaded.error, 'err');
    return { ok: false, evaluation: null, log: logs, error: loaded.error };
  }
  const f = loaded.api;

  if (liveSession.active) {
    pushLog('กำลังพักการเชื่อมต่อดูค่าสด FTDI ชั่วคราวเพื่อรัน Pre-Flight Check...');
    await stopFtdiLiveSession('released_for_flasher');
    await sleep(160);
  }

  let handle = null;
  try {
    handle = await openAndInitHondaKline(f, deviceIndex, (m) => pushLog(m));
    const snapshot = await readLiveEcuSnapshot(f, handle, (m) => pushLog(m));
    const evaluation = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: snapshot,
      romAnalysis,
      romBytes: rom,
      customDb,
      options: { fixChecksum, hasTableErrors, enforceVendorSupport, requireChecksum }
    });

    if (evaluation.canFlash) {
      pushLog(`Pre-Flight PASS 100%: ${evaluation.liveSummary.model} (${evaluation.liveSummary.partNumber}) • แบต ${snapshot.voltage}V • ${snapshot.rpm} RPM`);
    } else {
      pushLog(`Pre-Flight BLOCKED: ${evaluation.blockingReasons.join(' | ')}`, 'err');
    }

    return {
      ok: evaluation.canFlash,
      evaluation,
      liveProbe: snapshot,
      log: logs,
      error: evaluation.canFlash ? null : evaluation.blockingReasons.join(' | ')
    };
  } catch (err) {
    pushLog(`ERR: ${err.message}`, 'err');
    const evaluation = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: { ecuResponded: false, pingOkCount: 0, pingTotal: 3, ecuIdDecoded: { valid: false } },
      romAnalysis,
      romBytes: rom,
      customDb,
      options: { fixChecksum }
    });
    return { ok: false, evaluation, log: logs, error: err.message };
  } finally {
    if (handle !== null) {
      try { f.FT_Close(handle); } catch (_) {}
    }
  }
}

function parseHexKey(str) {
  const clean = String(str || '').replace(/[^0-9A-Fa-f]/g, '');
  if (!clean || clean.length % 2 !== 0) return null;
  const out = [];
  for (let i = 0; i < clean.length; i += 2) {
    out.push(parseInt(clean.slice(i, i + 2), 16));
  }
  return out;
}

let readRomCancelFlag = false;

function cancelFtdiReadRom() {
  readRomCancelFlag = true;
  return { ok: true };
}

function parseAsciiOrHexKey(str) {
  const raw = String(str || '').trim();
  if (!raw) return null;
  if (/^(?:0x)?[0-9a-fA-F]{2}(?:\s+(?:0x)?[0-9a-fA-F]{2})+$/.test(raw) || /^0x[0-9a-fA-F]+$/i.test(raw)) {
    return parseHexKey(raw);
  }
  const out = [];
  for (let i = 0; i < raw.length; i++) out.push(raw.charCodeAt(i) & 0xff);
  return out.length ? out : null;
}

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
      const expectedChk = Obd.hondaChecksum(frame.slice(0, -1));
      if (frame[frame.length - 1] !== expectedChk) {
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

async function ftdiReadRom(options = {}, emitProgress = () => {}) {
  const {
    deviceIndex = 0,
    romType = 'keihin',
    romSizeKb = 64,
    startOffset = '00000000',
    securityKey = 'HelloHowAreYou',
    chunkSize = 128,
    customDb = {}
  } = options;

  if (String(romType || '').toLowerCase() === 'shindengen') {
    return {
      ok: false,
      blocked: true,
      vendorLocked: true,
      error: 'กล่อง Shindengen รุ่นนี้ยังไม่รองรับการดูด/อัด (รองรับเฉพาะแก้ไฟล์ .bin/.xdf และดูค่าสด)'
    };
  }

  const loaded = loadFtdiDll();
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const f = loaded.api;
  readRomCancelFlag = false;

  const emit = (pct, extra = {}) => emitProgress(Object.assign({ pct }, extra));

  if (liveSession.active) {
    emit(2, { message: 'กำลังพักสาย FTDI Live ชั่วคราวเพื่อดูดไฟล์ ROM...' });
    await stopFtdiLiveSession('released_for_flasher');
    await sleep(160);
  }

  let handle = null;
  try {
    const totalBytes = Math.max(4096, Number(romSizeKb) * 1024);
    const baseOffset = parseInt(String(startOffset || '0').replace(/^0x/i, ''), 16) || 0;
    const keyBytes = parseAsciiOrHexKey(securityKey);

    emit(4, { message: `เปิดสาย FTDI Index ${deviceIndex} และปลุกกล่อง K-Line...` });
    handle = await openAndInitHondaKline(f, deviceIndex, (m) => emit(6, { message: m }));

    const liveSnap = await readLiveEcuSnapshot(f, handle, (m) => emit(7, { message: m }));
    const liveLookup = liveSnap.ecuIdDecoded && liveSnap.ecuIdDecoded.valid
      ? HondaEcuDb.lookupEcmid(liveSnap.ecuIdDecoded.ecmidCompact, customDb)
      : { known: false };
    if (liveLookup.known && String(liveLookup.vendor || '').toLowerCase() === 'shindengen') {
      return {
        ok: false,
        blocked: true,
        vendorLocked: true,
        ecuLookup: liveLookup,
        ecmidHex: liveSnap.ecuIdDecoded.ecmidHex,
        error: `กล่อง ${liveLookup.partNumber || ''} (${liveLookup.model || 'Shindengen'}) เป็นกล่อง Shindengen ซึ่งยังไม่รองรับการดูด/อัด`
      };
    }

    if (keyBytes && keyBytes.length >= 2) {
      const unlockCmd = buildHondaFrame([0x27, 0xE0, ...keyBytes]);
      const unlockRes = await ftdiWriteAndRead(f, handle, unlockCmd, 320);
      emit(8, { message: `Security Access RX: [${bytesToHex(unlockRes.rx) || 'EMPTY'}]` });
      if (!unlockRes.rx || !unlockRes.rx.length || unlockRes.rx.includes(0x7F)) {
        return { ok: false, error: `กล่อง ECU ปฏิเสธหรือไม่ตอบรับ Security Access (RX: ${bytesToHex(unlockRes.rx) || 'EMPTY'})` };
      }
    }

    const out = new Uint8Array(totalBytes);
    const startedAt = Date.now();
    const step = Math.max(16, Math.min(240, Number(chunkSize) || 128));
    let offset = 0;

    while (offset < totalBytes) {
      if (readRomCancelFlag) {
        return { ok: false, aborted: true, error: 'ยกเลิกการดูดไฟล์จากกล่องแล้ว' };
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
      const res = await ftdiWriteAndRead(f, handle, frame, 260);
      const blk = validateKlineReadBlock(res.rx, reqLen);
      if (!blk.ok) {
        return {
          ok: false,
          error: `อ่านข้อมูลที่ตำแหน่ง 0x${absAddr.toString(16).toUpperCase()} ไม่สำเร็จ: ${blk.error}`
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
      emit(pct, {
        readBytes: offset,
        totalBytes,
        kbps: Math.round(kbps * 100) / 100,
        etaSec,
        message: `กำลังดูดไฟล์ ROM (${pct.toFixed(1)}%)`
      });
    }

    const inspectOut = HondaRom.inspectHondaRom(out);
    if (inspectOut.isCorruptOrBlank) {
      return {
        ok: false,
        error: 'ข้อมูลที่ดูดมาว่างเปล่าทั้งหมด (0xFF/0x00) — ยกเลิกอัตโนมัติเพื่อไม่ให้ได้ไฟล์เสีย'
      };
    }

    return {
      ok: true,
      bytes: Array.from(out),
      sizeBytes: out.length,
      ecmidCompact: liveSnap.ecuIdDecoded && liveSnap.ecuIdDecoded.valid ? liveSnap.ecuIdDecoded.ecmidCompact : '',
      ecmidHex: liveSnap.ecuIdDecoded && liveSnap.ecuIdDecoded.valid ? liveSnap.ecuIdDecoded.ecmidHex : '',
      ecuLookup: liveLookup,
      fileName: liveLookup.known && liveLookup.partNumber
        ? `${liveLookup.partNumber}_stock.bin`
        : `read_${romType}_${romSizeKb}kb.bin`
    };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    if (handle !== null) {
      try { f.FT_Close(handle); } catch (_) {}
    }
  }
}

function buildHondaFrame(payload) {
  // Format: [0x72, totalLen, ...payload, chk]
  const totalLen = payload.length + 3;
  const body = [0x72, totalLen, ...payload];
  body.push(HondaRom.checksum8bitHonda(body));
  return body;
}

async function ftdiFlashRom(options = {}, emitProgress = () => {}) {
  const {
    deviceIndex = 0,
    romPath = '',
    romBytes = [],
    romName = '',
    securityKeyHex = '',
    blockSize = 128,
    dryRun = true,
    checksumOffset,
    fixChecksum = false,
    hasTableErrors = false,
    backupDir,
    customDb = {}
  } = options;

  let rom;
  let effectiveName = romName || 'rom.bin';
  if (romPath) {
    if (!fs.existsSync(romPath)) {
      return { ok: false, blocked: true, error: 'ไม่พบไฟล์ .bin บนดิสก์ กรุณาเลือกไฟล์ใหม่' };
    }
    try {
      const stat = fs.statSync(romPath);
      if (!stat.isFile()) {
        return { ok: false, blocked: true, error: 'เส้นทางที่เลือกไม่ใช่ไฟล์ .bin ที่ถูกต้อง' };
      }
      rom = new Uint8Array(fs.readFileSync(romPath));
      if (!romName) effectiveName = path.basename(romPath);
    } catch (readErr) {
      return { ok: false, blocked: true, error: `อ่านไฟล์ .bin จากดิสก์ไม่สำเร็จ: ${readErr.message}` };
    }
  } else {
    rom = Uint8Array.from(romBytes || []);
  }
  if (!rom.length) return { ok: false, blocked: true, error: 'ไม่มีข้อมูลไฟล์ .bin สำหรับอัดเข้ากล่อง' };

  const emit = (pct, message, level = 'info') => {
    emitProgress({ pct, message, level });
  };

  emit(5, `กำลังตรวจสอบไฟล์ ${effectiveName} (${rom.length.toLocaleString()} bytes)...`);
  const romAnalysis = HondaEcuDb.identifyRomFile(rom, effectiveName, romPath, checksumOffset);
  const infoBefore = romAnalysis.inspect;
  if (romAnalysis.isCorruptOrBlank || !infoBefore.isStandardSize) {
    const fileEval = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: null,
      romAnalysis,
      romBytes: rom,
      customDb,
      options: { fixChecksum }
    });
    const reason = fileEval.blockingReasons[0] || `ขนาดไฟล์ ${(rom.length / 1024).toFixed(1)} KB ไม่ตรงขนาดมาตรฐาน Honda Keihin`;
    emit(0, `บล็อกไฟล์อันตราย: ${reason}`, 'err');
    return {
      ok: false,
      blocked: true,
      evaluation: fileEval,
      error: `ไฟล์ .bin ไม่สมบูรณ์หรือขนาดไม่ตรงมาตรฐาน Honda — ยกเลิกอัตโนมัติเพื่อป้องกันกล่องดับ! (${reason})`
    };
  }

  const loaded = loadFtdiDll();
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const f = loaded.api;

  if (liveSession.active) {
    emit(10, 'กำลังพักการเชื่อมต่อดูค่าสด FTDI ชั่วคราวเพื่อส่งมอบสายให้ขั้นตอนอัดไฟล์...');
    await stopFtdiLiveSession('released_for_flasher');
    await sleep(160);
  }

  if (fixChecksum) {
    const fixed = HondaRom.fixHondaChecksum(rom, infoBefore.checksumOffset);
    emit(12, `ปรับ Checksum ในหน่วยความจำก่อนส่งที่ ${fixed.offsetHex}: 0x${fixed.oldByte.toString(16).toUpperCase().padStart(2, '0')} -> 0x${fixed.newByte.toString(16).toUpperCase().padStart(2, '0')} (Sum=0x00)`);
  } else if (!infoBefore.checksumValid) {
    emit(12, `หมายเหตุ: ผลรวม 8-bit ที่ ${infoBefore.checksumOffsetHex} = 0x${infoBefore.sum8.toString(16).toUpperCase().padStart(2, '0')} — แจ้งเตือนเท่านั้น (ส่งตรงตามไฟล์ 100%)`, 'warn');
  } else {
    emit(12, `Checksum ที่ ${infoBefore.checksumOffsetHex} ถูกต้อง (0x00) — ส่งตรงตามไฟล์ 100%`);
  }

  // Always save pre-flash backup copy locally
  let backupPath = null;
  if (backupDir) {
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      const safeName = path.basename(effectiveName, path.extname(effectiveName)).replace(/[^a-zA-Z0-9_-]/g, '_');
      backupPath = path.join(backupDir, `${safeName}_backup_${Date.now()}.bin`);
      fs.writeFileSync(backupPath, Buffer.from(rom));
      emit(16, `สำรองไฟล์ก่อนอัดไว้ที่: ${backupPath}`);
    } catch (bkErr) {
      emit(16, `หมายเหตุ: สำรองไฟล์อัตโนมัติไม่สำเร็จ (${bkErr.message})`, 'warn');
    }
  }

  let handle = null;
  try {
    emit(22, `กำลังเปิดสาย FTDI (Index ${deviceIndex}) และปลุกกล่อง K-Line...`);
    handle = await openAndInitHondaKline(f, deviceIndex, (m) => emit(25, m));

    const snapshot = await readLiveEcuSnapshot(f, handle, (m) => emit(32, m));
    const evaluation = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: snapshot,
      romAnalysis,
      romBytes: rom,
      customDb,
      options: { fixChecksum, enforceVendorSupport: !dryRun, hasTableErrors, requireChecksum: !dryRun }
    });

    if (evaluation.liveSummary) {
      emit(
        38,
        `กล่องที่ต่ออยู่: ${evaluation.liveSummary.model} | พาร์ท ${evaluation.liveSummary.partNumber} | ECMID ${evaluation.liveSummary.ecmidHex} | แบต ${snapshot.voltage != null ? `${snapshot.voltage}V` : '-'} | ${snapshot.rpm != null ? `${snapshot.rpm} RPM` : '-'}`
      );
    }

    if (dryRun) {
      emit(
        evaluation.canFlash ? 100 : 0,
        evaluation.canFlash
          ? 'Dry-Run เสร็จสมบูรณ์! ผ่านเกณฑ์ความปลอดภัยครบทุกข้อ (ยังไม่ได้ลบหรือเขียนลงกล่องจริง)'
          : `Dry-Run พบข้อห้าม: ${evaluation.blockingReasons.join(' | ')}`,
        evaluation.canFlash ? 'info' : 'warn'
      );
      return {
        ok: evaluation.canFlash,
        dryRun: true,
        blocked: !evaluation.canFlash,
        backupPath,
        evaluation,
        ecuIdHex: snapshot.ecuIdHex,
        voltage: snapshot.voltage,
        message: evaluation.canFlash
          ? 'Dry-Run ผ่านเกณฑ์ความปลอดภัยครบทุกข้อ (พร้อมอัดจริง — ยังไม่ได้เขียนลงกล่อง)'
          : `Dry-Run พบข้อห้าม: ${evaluation.blockingReasons.join(' | ')}`,
        error: evaluation.canFlash ? null : `Dry-Run พบข้อห้าม: ${evaluation.blockingReasons.join(' | ')}`
      };
    }

    // HARD ANTI-BRICK GATE: Must pass all blocking Pre-Flight checks before Unlock / Erase / Write
    if (!evaluation.canFlash) {
      const blockMsg = `ห้ามอัดไฟล์เข้ากล่อง! ${evaluation.blockingReasons.join(' | ')}`;
      emit(0, blockMsg, 'err');
      return {
        ok: false,
        blocked: true,
        backupPath,
        evaluation,
        error: blockMsg
      };
    }

    const keyBytes = parseHexKey(securityKeyHex);
    if (!keyBytes || keyBytes.length < 2) {
      return {
        ok: false,
        backupPath,
        evaluation,
        error: 'การเขียน Flash จริงผ่าน FTDI D2XX ต้องระบุ Seed/Key Unlock (Hex) ของกล่องรุ่นนี้ หรือสลับไปใช้เครื่องมือ "HondaECU CLI" ที่รองรับกล่องรุ่นนี้โดยตรง'
      };
    }

    emit(42, `กำลังส่งคำสั่ง Security Unlock (Key ${keyBytes.length} bytes)...`);
    const unlockFrame = buildHondaFrame([0x27, 0xE0, ...keyBytes]);
    const unlockRes = await ftdiWriteAndRead(f, handle, unlockFrame, 350);
    emit(46, `Security Unlock RX: [${bytesToHex(unlockRes.rx) || 'EMPTY'}]`);

    if (!unlockRes.rx.length || unlockRes.rx.includes(0x7F)) {
      return {
        ok: false,
        backupPath,
        error: `กล่อง ECU ปฏิเสธหรือไม่ตอบรับ Security Unlock (RX: ${bytesToHex(unlockRes.rx) || 'EMPTY'}) — ยกเลิกก่อนขั้นตอนลบ Flash เพื่อความปลอดภัย 100%`
      };
    }

    emit(50, 'กำลังส่งคำสั่งเตรียมลบ Flash (Erase)...');
    const eraseFrame = buildHondaFrame([0x31, 0x01, 0xFF]);
    const eraseRes = await ftdiWriteAndRead(f, handle, eraseFrame, 1200);
    emit(55, `Erase RX: [${bytesToHex(eraseRes.rx) || 'EMPTY'}]`);
    if (!eraseRes.rx.length || eraseRes.rx.includes(0x7F)) {
      return {
        ok: false,
        backupPath,
        error: `ขั้นตอน Erase ไม่ได้รับ ACK ที่ถูกต้อง (RX: ${bytesToHex(eraseRes.rx) || 'EMPTY'})`
      };
    }

    const chunkLen = Math.max(32, Math.min(256, Number(blockSize) || 128));
    const totalBlocks = Math.ceil(rom.length / chunkLen);
    for (let blk = 0; blk < totalBlocks; blk++) {
      const start = blk * chunkLen;
      const slice = Array.from(rom.slice(start, start + chunkLen));
      const seq = (blk + 1) & 0xFF;
      const writeFrame = buildHondaFrame([0x36, seq, ...slice]);
      const wrRes = await ftdiWriteAndRead(f, handle, writeFrame, 280);
      if (!wrRes.rx.length || wrRes.rx.includes(0x7F)) {
        return {
          ok: false,
          backupPath,
          error: `เขียน Block ${blk + 1}/${totalBlocks} ไม่สำเร็จ (RX: ${bytesToHex(wrRes.rx) || 'EMPTY'})`
        };
      }
      if (blk % 16 === 0 || blk === totalBlocks - 1) {
        const pct = Math.min(98, 55 + Math.round(((blk + 1) / totalBlocks) * 43));
        emit(pct, `กำลังเขียนข้อมูล ${blk + 1}/${totalBlocks} blocks (${pct}%)...`);
      }
    }

    emit(98, 'เขียนข้อมูลครบ 100% — กำลังอ่าน ECM ID ซ้ำเพื่อยืนยันว่ากล่องตื่นปกติ...');
    await sleep(600);
    let postSnap = null;
    try {
      postSnap = await readLiveEcuSnapshot(f, handle, (m) => emit(99, m));
    } catch (_) {}
    const expectedHex = evaluation.liveSummary ? evaluation.liveSummary.ecmidHex : '';
    const postHex = postSnap && postSnap.ecuIdDecoded && postSnap.ecuIdDecoded.valid ? postSnap.ecuIdDecoded.ecmidHex : '';
    const wakeMatched = Boolean(postHex && (!expectedHex || postHex === expectedHex));
    const postFlashVerify = {
      ok: wakeMatched,
      ecmidHex: postHex || '-',
      expectedEcmidHex: expectedHex || '-',
      matched: wakeMatched,
      message: wakeMatched
        ? `ยืนยันกล่องตื่นปกติ! อ่าน ECM ID ซ้ำตรงกัน (${postHex})`
        : 'เขียนไฟล์ครบแล้ว แต่ยังไม่อ่าน ECM ID ซ้ำได้ — กรุณาปิดกุญแจ OFF รอ 5 วินาทีแล้วเปิด ON เพื่อตรวจสอบอีกครั้ง'
    };
    emit(100, postFlashVerify.message);
    return {
      ok: true,
      dryRun: false,
      backupPath,
      postFlashVerify,
      message: postFlashVerify.message
    };
  } catch (err) {
    emit(0, `ข้อผิดพลาด: ${err.message}`, 'err');
    return { ok: false, backupPath, error: err.message };
  } finally {
    if (handle !== null) {
      try { f.FT_Close(handle); } catch (_) {}
    }
  }
}

function whereFirst(cmd) {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve(null);
    execFile('where.exe', [cmd], { timeout: 3000 }, (err, stdout) => {
      if (err || !stdout || !stdout.trim()) return resolve(null);
      resolve(stdout.trim().split(/\r?\n/)[0].trim());
    });
  });
}

async function detectHondaEcuTool() {
  const candidates = [];
  const exeOnPath = await whereFirst('HondaECU.exe');
  if (exeOnPath) candidates.push({ kind: 'exe', path: exeOnPath });

  const localDirs = [
    process.cwd(),
    path.join(process.env.USERPROFILE || '', 'Downloads'),
    path.join(process.env.USERPROFILE || '', 'Desktop'),
    'C:\\HondaECU'
  ].filter(Boolean);

  for (const d of localDirs) {
    for (const fname of ['HondaECU.exe', 'HondaECU.py', path.join('HondaECU', 'HondaECU.py')]) {
      const full = path.join(d, fname);
      if (fs.existsSync(full) && !candidates.some((c) => c.path === full)) {
        candidates.push({ kind: fname.endsWith('.exe') ? 'exe' : 'py', path: full });
      }
    }
  }

  const pyPath = (await whereFirst('python')) || (await whereFirst('py'));
  return {
    found: candidates.length > 0,
    recommendedPath: candidates[0] ? candidates[0].path : '',
    candidates,
    pythonPath: pyPath
  };
}

function runHondaEcuCli(options = {}, emitProgress = () => {}) {
  const {
    toolPath = '',
    action = 'validate_checksum', // 'validate_checksum' | 'read' | 'write' | 'recover'
    romPath = '',
    outputPath = '',
    checksumHex = '0x3fff8',
    romSizeKb = 256,
    fixChecksum = false,
    hasTableErrors = false,
    backupDir = '',
    deviceIndex = 0,
    fastMode = false,
    allowEngineRunning = true,
    expectedEcmid = '',
    customDb = {}
  } = options;

  return new Promise(async (resolve) => {
    const cleanTool = String(toolPath || '').trim();
    if (!cleanTool || !fs.existsSync(cleanTool)) {
      return resolve({ ok: false, error: 'กรุณาเลือกไฟล์โปรแกรม HondaECU.exe หรือ HondaECU.py ในเครื่องก่อน' });
    }

    const args = [];
    let preFlightExpectedHex = '';
    let readProbeMeta = null;
    let autoBackupPath = null;

    if (action === 'write' || action === 'recover') {
      if (!romPath || !fs.existsSync(romPath)) {
        return resolve({ ok: false, blocked: true, error: 'ไม่พบไฟล์ .bin ต้นทางสำหรับส่งให้ HondaECU' });
      }

      if (action === 'write') {
        emitProgress({ pct: 4, message: 'กำลังรัน Pre-Flight Check ตรวจรหัสกล่องจริง + ค่ายกล่อง + แบต + รอบเครื่อง ก่อนเรียก HondaECU write...' });
        const preFlight = await ftdiPreFlightCheck(
          {
            deviceIndex,
            romPath,
            checksumOffset: checksumHex,
            fixChecksum,
            hasTableErrors,
            enforceVendorSupport: true,
            requireChecksum: true,
            customDb
          },
          (p) => {
            if (p && p.message) emitProgress({ pct: 6, message: p.message, level: p.level || 'info' });
          }
        );
        // Allow FTDI D2XX kernel handle to settle before spawning external HondaECU CLI
        await sleep(fastMode ? 80 : 250);

        if (!preFlight.ok || !preFlight.evaluation || !preFlight.evaluation.canFlash) {
          const reasons = (preFlight.evaluation && preFlight.evaluation.blockingReasons && preFlight.evaluation.blockingReasons.length)
            ? preFlight.evaluation.blockingReasons.join(' | ')
            : (preFlight.error || 'ไม่ผ่านเกณฑ์ความปลอดภัย Pre-Flight Check');
          const msg = `บล็อกการสั่ง HondaECU write เพื่อป้องกันกล่องดับ: ${reasons}`;
          emitProgress({ pct: 0, message: msg, level: 'err' });
          return resolve({
            ok: false,
            blocked: true,
            vendorLocked: Boolean(preFlight.evaluation && preFlight.evaluation.vendorSupport && preFlight.evaluation.vendorSupport.isShindengen),
            evaluation: preFlight.evaluation || null,
            error: msg
          });
        }
        preFlightExpectedHex = (preFlight.evaluation.liveSummary && preFlight.evaluation.liveSummary.ecmidHex) || '';
        if (backupDir) {
          try {
            fs.mkdirSync(backupDir, { recursive: true });
            const base = path.basename(romPath, path.extname(romPath)).replace(/[^a-zA-Z0-9_-]/g, '_');
            autoBackupPath = path.join(backupDir, `${base}_preflash_${Date.now()}.bin`);
            fs.copyFileSync(romPath, autoBackupPath);
            emitProgress({ pct: 8, message: `สำรองไฟล์ที่จะอัดไว้ที่: ${autoBackupPath}` });
          } catch (_) {}
        }
        emitProgress({ pct: 10, message: 'Pre-Flight Check ผ่านครบ 100% — ปิดพอร์ต FTDI และส่งไม้ต่อให้ HondaECU...' });
      } else {
        // 'recover' mode: ECU may be asleep in bootloader, so verify .bin matches expectedEcmid (saved from live ECU before unplug)
        try {
          const buf = new Uint8Array(fs.readFileSync(romPath));
          const romAnalysis = HondaEcuDb.identifyRomFile(buf, path.basename(romPath), romPath);
          if (romAnalysis.isCorruptOrBlank || !romAnalysis.inspect.isStandardSize) {
            return resolve({
              ok: false,
              blocked: true,
              error: `บล็อกโหมด recover: ไฟล์ "${path.basename(romPath)}" ไม่สมบูรณ์หรือขนาดไม่ตรงมาตรฐาน Honda (${romAnalysis.sizeKb} KB)`
            });
          }
          const cleanExp = String(expectedEcmid || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
          if (cleanExp.length === 10) {
            const expLookup = HondaEcuDb.lookupEcmid(cleanExp, customDb);
            if (expLookup && expLookup.known) {
              if (expLookup.expectedRomKb && romAnalysis.sizeKb !== expLookup.expectedRomKb) {
                return resolve({
                  ok: false,
                  blocked: true,
                  error: `บล็อกโหมด recover: ขนาดไฟล์ไม่ตรงรุ่นกล่อง (${romAnalysis.sizeKb} KB ≠ ${expLookup.expectedRomKb} KB ของ ${expLookup.partNumber || expLookup.model}) ห้ามอัดข้ามรุ่นเด็ดขาด!`
                });
              }
              const expCode = String(expLookup.ecuCode || '').toUpperCase();
              const fileCode = String(romAnalysis.ecuCode || '').toUpperCase();
              if (expCode && fileCode && expCode !== fileCode) {
                return resolve({
                  ok: false,
                  blocked: true,
                  error: `บล็อกโหมด recover: รหัสไฟล์ไม่ตรงรุ่นกล่อง (ไฟล์คือ ${fileCode} แต่กล่องเดิมคือ ${expCode} • ${expLookup.model}) ห้ามอัดข้ามรุ่นเด็ดขาด!`
                });
              }
            }
          }
          emitProgress({
            pct: 8,
            message: `โหมด recover: ตรวจไฟล์ .bin ตรงรุ่นกล่อง${cleanExp ? ` (ECMID ${cleanExp})` : ''} ผ่านแล้ว — เริ่มปลุกและเขียนจาก Bootloader...`,
            level: 'warn'
          });
        } catch (err) {
          return resolve({ ok: false, blocked: true, error: `อ่านไฟล์สำหรับ recover ไม่สำเร็จ: ${err.message}` });
        }
      }

      if (fixChecksum) args.push('--fix-checksum');
      if (checksumHex) args.push('--checksum', String(checksumHex));
      args.push(action, romPath);
    } else if (action === 'read') {
      if (!outputPath) {
        return resolve({ ok: false, error: 'กรุณาระบุตำแหน่งบันทึกไฟล์ Backup (.bin)' });
      }
      emitProgress({ pct: 4, message: 'กำลังอ่าน ECM ID จริงจากกล่องก่อนดูด ROM ผ่าน HondaECU...' });
      readProbeMeta = await ftdiProbeEcu({ deviceIndex, customDb }, (p) => {
        if (p && p.message) emitProgress({ pct: 6, message: p.message, level: 'info' });
      });
      await sleep(fastMode ? 80 : 250);
      if (readProbeMeta && Number.isFinite(Number(readProbeMeta.rpm)) && Number(readProbeMeta.rpm) > 0 && allowEngineRunning) {
        emitProgress({
          pct: 8,
          message: `ตรวจพบเครื่องยนต์กำลังติดอยู่ (${Math.round(readProbeMeta.rpm)} RPM) — อนุญาตดูดไฟล์ .bin ต่อแบบ Read-Only (แนะนำเดินเบานิ่งๆ ไม่เร่งเครื่อง)`,
          level: 'warn'
        });
      }
      if (readProbeMeta && readProbeMeta.ecuLookup && String(readProbeMeta.ecuLookup.vendor || '').toLowerCase() === 'shindengen') {
        const msg = `กล่อง ${readProbeMeta.ecuLookup.partNumber || ''} (${readProbeMeta.ecuLookup.model || 'Shindengen'}) เป็นกล่อง Shindengen ซึ่งยังไม่รองรับการดูด/อัดผ่าน HondaECU`;
        emitProgress({ pct: 0, message: msg, level: 'err' });
        return resolve({
          ok: false,
          blocked: true,
          vendorLocked: true,
          ecuLookup: readProbeMeta.ecuLookup,
          ecmidHex: readProbeMeta.ecmidHex || '',
          error: msg
        });
      }
      const effSizeKb = (readProbeMeta && readProbeMeta.ecuLookup && readProbeMeta.ecuLookup.expectedRomKb) || romSizeKb;
      if (effSizeKb) args.push('--rom-size', String(effSizeKb));
      args.push('read', outputPath);
    } else {
      // validate_checksum
      if (!romPath || !fs.existsSync(romPath)) {
        return resolve({ ok: false, error: 'ไม่พบไฟล์ .bin สำหรับตรวจสอบ' });
      }
      if (checksumHex) args.push('--checksum', String(checksumHex));
      args.push('validate_checksum', romPath);
    }

    if (action === 'write' || action === 'read' || action === 'recover') {
      if (liveSession.active) {
        emitProgress({ pct: 3, message: 'กำลังปิดการเชื่อมต่อดูค่าสด FTDI เพื่อเปิดสายให้ HondaECU...' });
        await stopFtdiLiveSession('released_for_flasher');
        await sleep(fastMode ? 60 : 160);
      }
    }

    let bin = cleanTool;
    let spawnArgs = args;
    if (cleanTool.toLowerCase().endsWith('.py')) {
      bin = (await whereFirst('python')) || (await whereFirst('py')) || 'python';
      spawnArgs = [cleanTool, ...args];
    }

    emitProgress({ pct: 10, message: `รันคำสั่ง: ${path.basename(bin)} ${spawnArgs.join(' ')}` });

    try {
      const child = spawn(bin, spawnArgs, { windowsHide: true });
      const outLines = [];

      const onData = (chunk, level) => {
        const text = chunk.toString('utf8');
        text.split(/\r?\n/).filter(Boolean).forEach((line) => {
          outLines.push(line);
          const pctMatch = line.match(/(\d{1,3})\s*%/);
          const pct = pctMatch ? Math.min(99, parseInt(pctMatch[1], 10)) : undefined;
          emitProgress({ pct, message: line, level });
        });
      };

      child.stdout.on('data', (c) => onData(c, 'info'));
      child.stderr.on('data', (c) => onData(c, 'warn'));

      child.on('error', (err) => {
        resolve({ ok: false, error: `ไม่สามารถเปิด HondaECU: ${err.message}`, output: outLines.join('\n') });
      });

      child.on('close', async (code) => {
        if (code !== 0) {
          emitProgress({ pct: 0, message: `HondaECU จบการทำงานผิดพลาด (Exit code ${code})`, level: 'err' });
          return resolve({
            ok: false,
            exitCode: code,
            outputPath,
            backupPath: autoBackupPath,
            output: outLines.join('\n'),
            error: `HondaECU จบการทำงานด้วยรหัสผิดพลาด (${code})`
          });
        }

        if (action === 'read') {
          try {
            if (!outputPath || !fs.existsSync(outputPath)) {
              return resolve({ ok: false, exitCode: code, error: 'HondaECU ทำงานจบแต่ไม่พบไฟล์ .bin ที่ดูดออกมา' });
            }
            const buf = new Uint8Array(fs.readFileSync(outputPath));
            const insp = HondaRom.inspectHondaRom(buf);
            if (!buf.length || insp.isCorruptOrBlank) {
              return resolve({ ok: false, exitCode: code, error: 'ไฟล์ที่ดูดออกมาว่างเปล่าหรือไม่สมบูรณ์ (0xFF/0x00) — ยกเลิกอัตโนมัติ' });
            }
            emitProgress({ pct: 100, message: `ดูดไฟล์ .bin สำเร็จ (${(buf.length / 1024).toFixed(0)} KB)!` });
            return resolve({
              ok: true,
              exitCode: 0,
              outputPath,
              fileName: path.basename(outputPath),
              sizeBytes: buf.length,
              bytes: Array.from(buf),
              ecmidCompact: (readProbeMeta && readProbeMeta.ecmidCompact) || '',
              ecmidHex: (readProbeMeta && readProbeMeta.ecmidHex) || '',
              ecuLookup: (readProbeMeta && readProbeMeta.ecuLookup) || { known: false },
              output: outLines.join('\n')
            });
          } catch (rdErr) {
            return resolve({ ok: false, exitCode: code, error: `อ่านไฟล์ที่ดูดมาไม่สำเร็จ: ${rdErr.message}` });
          }
        }

        if (action === 'write') {
          emitProgress({ pct: 95, message: 'HondaECU เขียนครบแล้ว — กำลังอ่าน ECM ID ซ้ำเพื่อยืนยันว่ากล่องตื่นปกติ...' });
          await sleep(700);
          const wakeProbe = await ftdiProbeEcu({ deviceIndex, customDb }).catch(() => null);
          const postHex = wakeProbe && wakeProbe.ecmidHex ? wakeProbe.ecmidHex : '';
          const wakeMatched = Boolean(postHex && (!preFlightExpectedHex || postHex === preFlightExpectedHex));
          const postFlashVerify = {
            ok: wakeMatched,
            ecmidHex: postHex || '-',
            expectedEcmidHex: preFlightExpectedHex || '-',
            matched: wakeMatched,
            message: wakeMatched
              ? `ยืนยันกล่องตื่นปกติ! อ่าน ECM ID ซ้ำตรงกัน (${postHex})`
              : 'อัดไฟล์ผ่าน HondaECU สำเร็จ แต่ยังไม่อ่าน ECM ID ซ้ำได้ — กรุณาปิดกุญแจ OFF 5 วินาทีแล้วเปิด ON เพื่อตรวจสอบ'
          };
          emitProgress({ pct: 100, message: postFlashVerify.message, level: wakeMatched ? 'info' : 'warn' });
          return resolve({
            ok: true,
            exitCode: 0,
            backupPath: autoBackupPath,
            postFlashVerify,
            output: outLines.join('\n'),
            error: null
          });
        }

        emitProgress({ pct: 100, message: 'HondaECU จบการทำงานสำเร็จ (Exit code 0)', level: 'info' });
        resolve({
          ok: true,
          exitCode: 0,
          outputPath,
          backupPath: autoBackupPath,
          output: outLines.join('\n'),
          error: null
        });
      });
    } catch (err) {
      resolve({ ok: false, error: err.message });
    }
  });
}

module.exports = {
  discoverFtdiDevices,
  validateKlineReadBlock,
  ftdiProbeEcu,
  ftdiPreFlightCheck,
  ftdiFlashRom,
  ftdiReadRom,
  cancelFtdiReadRom,
  detectHondaEcuTool,
  runHondaEcuCli,
  startFtdiLiveSession,
  stopFtdiLiveSession,
  getFtdiLiveStatus,
  ftdiLiveReadDtcs,
  ftdiLiveClearDtcs,
  ftdiLiveRescan,
  updateFtdiLiveCustomDb
};
