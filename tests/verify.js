const assert = require('assert');
const Cuw = require('../src/core/cuwParser');
const Xdf = require('../src/core/xdfParser');
const Obd = require('../src/core/obdProtocol');
const os = require('os');
const path = require('path');
const fs = require('fs');
const HondaRom = require('../src/core/hondaRom');
const HondaEcuDb = require('../src/core/hondaEcuDb');
const ReleaseConfig = require('../src/core/releaseConfig');
const FtdiFlasher = require('../src/main/ftdiFlasher');
const AppUpdater = require('../src/main/autoUpdater');
const LicenseCrypto = require('../src/core/licenseCrypto');
const { PUBLIC_KEY_PEM } = require('../src/core/licensePublicKey');
const LicenseManager = require('../src/main/licenseManager');
const Diag = require('../src/core/diagnosticsEngine');
const WebAuth = require('../src/server/webAuth');
const ElmBle = require('../src/core/elmBleTransport');
const TuneEngine = require('../src/core/tuneEditorEngine');
const EcmLibrary = require('../src/server/ecmLibrary');
const WebKline = require('../src/core/webKlineFlasher');
const { CarSimulator, SCENARIO_PROFILES } = require('../src/core/simulator');
const Thai = require('../src/core/thaiDictionary');

async function runTests() {
  console.log('1. Testing Demo .cuw generation & .cwdef parsing...');
  const stock = Cuw.createDemoCuw('stock');
  const stage1 = Cuw.createDemoCuw('stage1');

  assert.strictEqual(stock.tables.length, 7, 'Expected 7 tables in DEMO_CWDEF_TEXT');
  assert.strictEqual(stock.parsed.meta.calibrationId, '89663-53082-DEMO');
  assert.strictEqual(stock.parsed.meta.checksumValid, true, 'Demo checksum must be valid');

  console.log('2. Testing table reads, cell editing, checksum & export round-trip...');
  const revDef = stock.tables.find((t) => t.id === 'example_rev_limit');
  assert.ok(revDef, 'Rev limit table should exist');
  const revBefore = Cuw.readTable(stock.parsed.romBytes, revDef);
  assert.strictEqual(revBefore.values[0][0], 6800, 'Stock rev limit should be 6800 RPM');

  const stage1Rev = Cuw.readTable(stage1.parsed.romBytes, revDef);
  assert.strictEqual(stage1Rev.values[0][0], 7200, 'Stage 1 rev limit should be 7200 RPM');

  // Edit rev limit and verify export round-trip
  Cuw.writeTableCell(stock.parsed.romBytes, revDef, 0, 0, 7000);
  const exportedBytes = Cuw.exportCuwBuffer(stock.parsed);
  const reparsed = Cuw.parseCuwBuffer(exportedBytes, 'roundtrip.cuw');
  assert.strictEqual(reparsed.meta.checksumValid, true, 'Exported checksum must validate');
  const revAfter = Cuw.readTable(reparsed.romBytes, revDef);
  assert.strictEqual(revAfter.values[0][0], 7000, 'Round-trip rev limit should persist at 7000');

  // Restore original stock for compare test
  const freshStock = Cuw.createDemoCuw('stock');

  console.log('3. Testing compareCuw between stock and stage1...');
  const diff = Cuw.compareCuw(freshStock.parsed, stage1.parsed, freshStock.tables);
  assert.ok(diff.rawDiffBytes > 0, 'Stock and Stage 1 should differ in raw bytes');
  assert.ok(diff.totalTablesChanged >= 4, 'Expected at least 4 changed tables between stock and stage1');

  console.log('4. Testing OBD-II PID and DTC decoding...');
  const rpmRes = Obd.decodePidResponse('010C', '41 0C 1A F8');
  assert.deepStrictEqual(rpmRes, { key: 'rpm', value: 1726 });

  const coolantRes = Obd.decodePidResponse('0105', '41 05 7B');
  assert.deepStrictEqual(coolantRes, { key: 'coolant', value: 83 });

  const speedRes = Obd.decodePidResponse('010D', '41 0D 50');
  assert.deepStrictEqual(speedRes, { key: 'speed', value: 80 });

  const timingRes = Obd.decodePidResponse('010E', '41 0E A0');
  assert.deepStrictEqual(timingRes, { key: 'timing', value: 16 });

  const stftRes = Obd.decodePidResponse('0106', '41 06 80');
  assert.deepStrictEqual(stftRes, { key: 'stft', value: 0 });

  const voltRes = Obd.decodePidResponse('ATRV', '14.2V\r\n>');
  assert.deepStrictEqual(voltRes, { key: 'voltage', value: 14.2 });

  const dtcs = Obd.decodeDtcResponse('43 01 33 13 49');
  assert.deepStrictEqual(dtcs, ['P0133', 'P1349']);

  console.log('5. Testing CarSimulator scenarios...');
  const sim = new CarSimulator();
  for (const scenario of Object.keys(SCENARIO_PROFILES)) {
    sim.setScenario(scenario);
    const s = sim.step();
    assert.ok(s.rpm >= 600 && s.rpm <= 8000, `Invalid RPM in ${scenario}: ${s.rpm}`);
    assert.ok(s.coolant >= -20 && s.coolant <= 140, `Invalid coolant in ${scenario}`);
    assert.ok(s.voltage > 10 && s.voltage < 16, `Invalid voltage in ${scenario}`);
  }
  assert.ok(sim.getDtcs().includes('P1349'), 'Simulator should start with P1349');
  sim.clearDtcs();
  assert.strictEqual(sim.getDtcs().length, 0, 'Simulator DTCs should clear');

  console.log('6. Testing Thai Dictionary lookups...');
  const p1349 = Thai.lookupDtc('p1349');
  assert.strictEqual(p1349.known, true);
  assert.ok(p1349.title.includes('VVT-i'));
  const unknown = Thai.lookupDtc('U0100');
  assert.strictEqual(unknown.known, false);
  assert.ok(unknown.title.includes('U0100'));

  console.log('7. Testing TunerPro XDF XML parser, math equations, constants & flags...');
  assert.ok(Math.abs(Xdf.evalMathEquation('X*0.004128', 1000) - 4.128) < 1e-6);
  assert.ok(Math.abs(Xdf.evalMathEquation('(X*0.5)-40', 200) - 60) < 1e-6);
  assert.ok(Math.abs(Xdf.evalMathEquation('X/256', 512) - 2) < 1e-6);
  assert.ok(Math.abs(Xdf.invertMathEquation('(X*0.5)-40', 60) - 200) < 1e-6);

  const sampleXdf = `
    <XDFFORMAT version="1.60">
      <XDFHEADER>
        <deftitle>GM LS Sample XDF</deftitle>
        <BASEOFFSET offset="0x10" subtract="0" />
        <DEFAULTS datasizeinbits="16" signed="0" lsbfirst="0" float="0" />
        <CATEGORY index="0x0" name="Spark" />
        <CATEGORY index="0x1" name="Rev Limiter" />
        <CATEGORY index="0x2" name="System" />
      </XDFHEADER>
      <XDFTABLE uniqueid="0x100">
        <title>High Octane Spark</title>
        <description>Main spark table&#013;&#010;Line 2</description>
        <CATEGORYMEM index="0" category="1" />
        <XDFAXIS id="x">
          <indexcount>2</indexcount>
          <units>g/cyl</units>
          <LABEL index="0" value="0.20" />
          <LABEL index="1" value="0.40" />
        </XDFAXIS>
        <XDFAXIS id="y">
          <indexcount>2</indexcount>
          <units>RPM</units>
          <LABEL index="0" value="1000" />
          <LABEL index="1" value="2000" />
        </XDFAXIS>
        <XDFAXIS id="z">
          <EMBEDDEDDATA mmedaddress="0x100" mmedelementsizebits="16" mmedrowcount="2" mmedcolcount="2" />
          <units>deg</units>
          <decimalpl>1</decimalpl>
          <MATH equation="X*0.5-64"><VAR id="X" /></MATH>
        </XDFAXIS>
      </XDFTABLE>
      <XDFCONSTANT uniqueid="0x200">
        <title>Fuel Cutoff RPM</title>
        <CATEGORYMEM index="0" category="2" />
        <EMBEDDEDDATA mmedaddress="0x200" mmedelementsizebits="16" />
        <units>RPM</units>
        <decimalpl>0</decimalpl>
        <MATH equation="X*1"><VAR id="X" /></MATH>
      </XDFCONSTANT>
      <XDFFLAG uniqueid="0x300">
        <title>Cat Overtemp Enable</title>
        <CATEGORYMEM index="0" category="3" />
        <EMBEDDEDDATA mmedaddress="0x300" mmedelementsizebits="8" />
        <mask>0x04</mask>
      </XDFFLAG>
    </XDFFORMAT>
  `;

  const parsedXdf = Xdf.parseXdf(sampleXdf);
  assert.strictEqual(parsedXdf.meta.deftitle, 'GM LS Sample XDF');
  assert.strictEqual(parsedXdf.tables.length, 2, 'Expected 1 XDFTABLE + 1 XDFCONSTANT');
  assert.strictEqual(parsedXdf.flags.length, 1, 'Expected 1 XDFFLAG');

  const sparkTbl = parsedXdf.tables[0];
  assert.strictEqual(sparkTbl.category, 'Spark');
  assert.strictEqual(sparkTbl.address, 0x110, 'BASEOFFSET 0x10 should apply');
  assert.strictEqual(sparkTbl.type, 'u16be', 'lsbfirst=0 default should yield u16be');
  assert.deepStrictEqual(sparkTbl.staticXAxis, [0.2, 0.4]);
  assert.deepStrictEqual(sparkTbl.staticYAxis, [1000, 2000]);

  const binRom = new Uint8Array(1024);
  Cuw.writeTableCell(binRom, sparkTbl, 1, 1, 22.5);
  const readBackTbl = Cuw.readTable(binRom, sparkTbl);
  assert.strictEqual(readBackTbl.values[1][1], 22.5);

  const revConst = parsedXdf.tables[1];
  assert.strictEqual(revConst.kind, 'constant');
  assert.strictEqual(revConst.category, 'Rev Limiter');
  Cuw.writeTableCell(binRom, revConst, 0, 0, 6500);
  assert.strictEqual(Cuw.readTable(binRom, revConst).values[0][0], 6500);

  const catFlag = parsedXdf.flags[0];
  assert.strictEqual(catFlag.address, 0x310);
  assert.strictEqual(Cuw.readFlag(binRom, catFlag), false);
  Cuw.writeFlag(binRom, catFlag, true);
  assert.strictEqual(Cuw.readFlag(binRom, catFlag), true);
  assert.strictEqual(binRom[0x310], 0x04);
  Cuw.writeFlag(binRom, catFlag, false);
  assert.strictEqual(Cuw.readFlag(binRom, catFlag), false);

  console.log('8. Testing OBD-II Mode 09 (VIN, CAL ID, CVN, ECU Name) & ISO 3779 VIN decoding...');
  // CAN ISO-TP multi-frame VIN: "JTHBD192010012345"
  const canVinResp = [
    '014',
    '0: 49 02 01 4A 54 48',
    '1: 42 44 31 39 32 30 31',
    '2: 30 30 31 32 33 34 35'
  ].join('\r\n');
  assert.strictEqual(Obd.decodeVinResponse(canVinResp), 'JTHBD192010012345');

  // K-Line multi-line VIN: "MRHGM6640GP123456"
  const klineVinResp = [
    '49 02 01 00 00 00 4D',
    '49 02 02 52 48 47 4D',
    '49 02 03 36 36 34 30',
    '49 02 04 47 50 31 32',
    '49 02 05 33 34 35 36'
  ].join('\n');
  assert.strictEqual(Obd.decodeVinResponse(klineVinResp), 'MRHGM6640GP123456');
  assert.strictEqual(Obd.decodeVinResponse('NO DATA'), null);

  // ISO 3779 VIN Info lookup
  const lexusInfo = Obd.decodeVinInfo('JTHBD192010012345');
  assert.strictEqual(lexusInfo.valid, true);
  assert.strictEqual(lexusInfo.make, 'Lexus');
  assert.ok(lexusInfo.country.includes('ญี่ปุ่น'));

  const hondaThInfo = Obd.decodeVinInfo('MRHGM6640GP123456');
  assert.strictEqual(hondaThInfo.valid, true);
  assert.strictEqual(hondaThInfo.make, 'Honda');
  assert.strictEqual(hondaThInfo.modelYear, '2016');
  assert.ok(hondaThInfo.country.includes('ไทย'));

  const isuzuThInfo = Obd.decodeVinInfo('MP1TFR86JMT000001');
  assert.strictEqual(isuzuThInfo.valid, true);
  assert.strictEqual(isuzuThInfo.make, 'Isuzu');
  assert.strictEqual(isuzuThInfo.modelYear, '2021');

  assert.strictEqual(Obd.decodeVinInfo('BAD').valid, false);

  // Mode 09 04 CAL ID: "89663-53082" (16-byte null-padded)
  const calBytes = Array.from('89663-53082').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0'));
  while (calBytes.length < 16) calBytes.push('00');
  const rawCalResp = '49 04 01 ' + calBytes.join(' ');
  assert.deepStrictEqual(Obd.decodeCalIdResponse(rawCalResp), ['89663-53082']);

  // Mode 09 06 CVN: 0xA1B2C3D4
  assert.deepStrictEqual(Obd.decodeCvnResponse('49 06 01 A1 B2 C3 D4'), ['A1B2C3D4']);

  // Mode 09 0A ECU Name: "ECM-EngineControl"
  const nameHex = Array.from('ECM-EngineControl').map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join(' ');
  assert.strictEqual(Obd.decodeEcuNameResponse('49 0A 01 ' + nameHex + ' 00 00 00'), 'ECM-EngineControl');

  console.log('9. Testing DiagnosticsEngine (Health Check, HTML Report, PerformanceTracker)...');
  const emptyHealth = Diag.evaluateHealthReport({}, []);
  assert.strictEqual(emptyHealth.ready, false);

  const healthy = Diag.evaluateHealthReport(
    { rpm: 780, speed: 0, coolant: 89, voltage: 14.1, stft: 1.5, ltft: 2.0, iat: 35 },
    []
  );
  assert.strictEqual(healthy.ready, true);
  assert.strictEqual(healthy.score, 100);
  assert.strictEqual(healthy.overallLevel, 'ok');

  const faulty = Diag.evaluateHealthReport(
    { rpm: 1500, speed: 30, coolant: 110, voltage: 11.8, stft: 18, ltft: 16, iat: 58 },
    ['P1349', 'P0171', 'P0420']
  );
  assert.strictEqual(faulty.ready, true);
  assert.ok(faulty.score < 50, 'Faulty car should score below 50');
  assert.strictEqual(faulty.overallLevel, 'fail');

  const reportHtml = Diag.generateHealthReportHtml(healthy, { vin: 'JTHBD192010012345', calId: '89663-53082' }, ['P1349'], Thai.lookupDtc);
  assert.ok(reportHtml.includes('JTHBD192010012345') && reportHtml.includes('P1349'));

  const tracker = new Diag.PerformanceTracker();
  tracker.update({ timestamp: 1000, rpm: 800, speed: 0, coolant: 85, load: 20, maf: 3.1, voltage: 14.1 });
  assert.strictEqual(tracker.getState().timer.status, 'armed');
  tracker.update({ timestamp: 1200, rpm: 3200, speed: 12, coolant: 86, load: 80, maf: 45, voltage: 13.9 });
  assert.strictEqual(tracker.getState().timer.status, 'running');
  tracker.update({ timestamp: 4700, rpm: 5500, speed: 62, coolant: 88, load: 92, maf: 95, voltage: 13.8 });
  assert.strictEqual(tracker.getState().timer.time0_60, 3.5);
  tracker.update({ timestamp: 8900, rpm: 6400, speed: 102, coolant: 90, load: 95, maf: 130, voltage: 13.7 });
  const perfEnd = tracker.getState();
  assert.strictEqual(perfEnd.timer.status, 'done');
  assert.strictEqual(perfEnd.timer.time0_100, 7.7);
  assert.strictEqual(perfEnd.peaks.maxRpm, 6400);
  assert.strictEqual(perfEnd.peaks.maxSpeed, 102);
  assert.strictEqual(perfEnd.peaks.minVoltage, 13.7);
  tracker.resetPeaks();
  assert.strictEqual(tracker.getState().peaks.maxRpm, null);

  console.log('10. Testing Motorcycle OBD-II, Honda K-Line Table 11, Moto VIN & Simulator...');
  const o2Res = Obd.decodePidResponse('0114', '41 14 7D FF');
  assert.deepStrictEqual(o2Res, { key: 'o2Voltage', value: 0.625 });

  // Honda K-Line Table 11 sample (23-byte framed packet with real Honda Checksum):
  // Header: 02 17 71 11
  // RPM = 0x11 0x94 (4500), TPSV = 0x40 (1.250V), TPS% = 0x3C (30.0%), ECTV = 0x50 (1.563V), ECT = 0x84 (92C),
  // IATV = 0x60 (1.875V), IAT = 0x4D (37C), MAPV = 0x50 (1.563V), MAP = 0x37 (55 kPa), pad 00 00,
  // Batt = 0x8E (14.2V), Speed = 0x3E (62 km/h), Inj = 0x02 0xEE (3.00ms), Ign = 0xAA (21.0 deg)
  const t11Body = [0x02, 0x17, 0x71, 0x11, 0x11, 0x94, 0x40, 0x3C, 0x50, 0x84, 0x60, 0x4D, 0x50, 0x37, 0x00, 0x00, 0x8E, 0x3E, 0x02, 0xEE, 0xAA, 0x00];
  t11Body.push(Obd.hondaChecksum(t11Body));
  const klineHex = t11Body.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  const klineParsed = Obd.decodeHondaKlineTable11(klineHex, { requireChecksum: true });
  assert.ok(klineParsed, 'Honda K-Line frame should decode');
  assert.strictEqual(klineParsed.rpm, 4500);
  assert.strictEqual(klineParsed.throttle, 30);
  assert.strictEqual(klineParsed.coolant, 92);
  assert.strictEqual(klineParsed.iat, 37);
  assert.strictEqual(klineParsed.map, 55);
  assert.strictEqual(klineParsed.voltage, 14.2);
  assert.strictEqual(klineParsed.speed, 62);
  assert.strictEqual(klineParsed.injectorMs, 3);
  assert.strictEqual(klineParsed.timing, 21);
  assert.strictEqual(klineParsed.tpVolt, 1.25);
  assert.strictEqual(klineParsed.o2Voltage, undefined, 'Table 11 must NOT read trailing byte/checksum as O2');

  assert.strictEqual(Obd.HONDA_KLINE_POLL_CMD, '72 05 71 11 07');
  assert.strictEqual(Obd.hondaChecksum([0x72, 0x05, 0x71, 0x11]), 0x07);
  assert.strictEqual(Obd.hondaChecksum([0xFE, 0x04, 0x72]), 0x8C);
  assert.strictEqual(Obd.HONDA_KLINE_FRAMES.TABLE_11[4], 0x07);

  // Raw Uint8Array with echoed TX [72 05 71 17 01] followed by ECU Table 0x17 response + real checksum
  const t17Resp = [0x02, 0x15, 0x71, 0x17, 0x07, 0xD0, 0x40, 0x20, 0x50, 0x7D, 0x60, 0x4B, 0x50, 0x22, 0x00, 0x8C, 0x00, 0x02, 0x00, 0x80];
  t17Resp.push(Obd.hondaChecksum(t17Resp));
  const rawEchoAndT17 = new Uint8Array([0x72, 0x05, 0x71, 0x17, 0x01, ...t17Resp]);
  const t17Decoded = Obd.decodeHondaKlineTable11(rawEchoAndT17, { requireChecksum: true });
  assert.ok(t17Decoded, 'Raw K-Line Uint8Array with echo prefix + Table 17 should decode');
  assert.strictEqual(t17Decoded.rpm, 2000);
  assert.strictEqual(t17Decoded.throttle, 16);
  assert.strictEqual(t17Decoded.coolant, 85);
  assert.strictEqual(t17Decoded.voltage, 14);
  assert.strictEqual(t17Decoded.tpVolt, 1.25);

  const motoVin = Obd.decodeVinInfo('MLHJC7520K5000001');
  assert.strictEqual(motoVin.valid, true);
  assert.strictEqual(motoVin.make, 'Honda Motorcycle');
  assert.strictEqual(motoVin.modelYear, '2019');
  assert.ok(motoVin.country.includes('ไทย'));

  sim.setVehicleType('motorcycle');
  sim.setScenario('wot');
  const motoSample = sim.step();
  assert.ok(motoSample.rpm >= 8000 && motoSample.rpm <= 12000, `Expected high moto WOT RPM, got ${motoSample.rpm}`);
  assert.ok(motoSample.o2Voltage > 0 && motoSample.o2Voltage < 1.2);
  assert.ok(motoSample.injectorMs > 1 && motoSample.injectorMs < 20);
  assert.ok(Thai.lookupDtc('P1600').title.includes('Bank Angle'));

  // Rail Pressure 0123: ((0x0D * 256 + 0xA2) * 0.01) = 34.9 MPa
  assert.deepStrictEqual(Obd.decodePidResponse('0123', '41 23 0D A2'), { key: 'railPressure', value: 34.9 });
  // Commanded EGR 012C: 0x80 * 100 / 255 = 50.2%
  assert.deepStrictEqual(Obd.decodePidResponse('012C', '41 2C 80'), { key: 'egr', value: 50.2 });
  // Barometric Pressure 0133: 0x65 = 101 kPa
  assert.deepStrictEqual(Obd.decodePidResponse('0133', '41 33 65'), { key: 'baro', value: 101 });
  // Boost PSI from MAP & Baro
  assert.strictEqual(Obd.computeBoostPsi(100.6, 101.3), -0.1);

  console.log('11. Testing Encrypted XDF guard, HondaRom checksum & Demo .bin+.xdf edit round-trip...');
  const encRes = Xdf.parseXdf('\u0005\u0022\u0097\u0000encrypted binary xdf');
  assert.strictEqual(encRes.encrypted, true);
  assert.strictEqual(encRes.tables.length, 0);

  const demoRom = HondaRom.buildDemoHondaRomAndXdf();
  assert.strictEqual(demoRom.romBytes.length, 262144);
  const romInfo = HondaRom.inspectHondaRom(demoRom.romBytes);
  assert.strictEqual(romInfo.isStandardSize, true);
  assert.strictEqual(romInfo.has5A5ATail, true);
  assert.strictEqual(romInfo.checksumOffset, 0x3FFF8);
  assert.strictEqual(romInfo.checksumValid, true);

  const demoDef = Xdf.parseXdf(demoRom.xdfXml);
  assert.strictEqual(demoDef.tables.length, 6); // 2 maps + 2 axis tables + 2 constants
  assert.strictEqual(demoDef.flags.length, 2);

  const fuelMap = demoDef.tables.find((t) => t.name.includes('Main Fuel'));
  const origBytes = demoRom.romBytes.slice();
  const fuelReadBefore = Cuw.readTable(demoRom.romBytes, fuelMap);
  const targetVal = Math.round((fuelReadBefore.values[0][0] + 1.2) * 100) / 100;
  Cuw.writeTableCell(demoRom.romBytes, fuelMap, 0, 0, targetVal);
  const fuelReadAfter = Cuw.readTable(demoRom.romBytes, fuelMap);
  assert.ok(Math.abs(fuelReadAfter.values[0][0] - targetVal) <= 0.01);

  const beforeFix = HondaRom.inspectHondaRom(demoRom.romBytes);
  assert.strictEqual(beforeFix.checksumValid, false);
  const fixRes = HondaRom.fixHondaChecksum(demoRom.romBytes, 0x3FFF8);
  assert.strictEqual(fixRes.ok, true);
  assert.strictEqual(fixRes.sumAfter, 0);
  assert.strictEqual(HondaRom.validateHondaChecksum(demoRom.romBytes).valid, true);

  const rawDiff = HondaRom.compareRawBins(origBytes, demoRom.romBytes);
  assert.ok(rawDiff.totalChanged >= 2);

  assert.strictEqual(
    HondaRom.suggestNextTunedFileName('30400-K3MH-T71-TH-01.bin', []),
    '30400-K3MH-T71-TH-01_tuned_01.bin'
  );
  assert.strictEqual(
    HondaRom.suggestNextTunedFileName('30400-K3MH-T71-TH-01.bin', ['30400-k3mh-t71-th-01_tuned_01.BIN']),
    '30400-K3MH-T71-TH-01_tuned_02.bin'
  );
  assert.strictEqual(
    HondaRom.suggestNextTunedFileName('30400-K3MH-T71-TH-01_tuned_01.bin', [
      '30400-K3MH-T71-TH-01_tuned_01.bin',
      '30400-K3MH-T71-TH-01_tuned_02.bin'
    ]),
    '30400-K3MH-T71-TH-01_tuned_03.bin'
  );

  assert.strictEqual(typeof FtdiFlasher.discoverFtdiDevices, 'function');
  assert.strictEqual(typeof FtdiFlasher.ftdiProbeEcu, 'function');
  assert.strictEqual(typeof FtdiFlasher.ftdiFlashRom, 'function');
  assert.strictEqual(typeof FtdiFlasher.detectHondaEcuTool, 'function');
  assert.strictEqual(typeof FtdiFlasher.runHondaEcuCli, 'function');

  const missingFlash = await FtdiFlasher.ftdiFlashRom({ romPath: 'C:/nonexistent/does_not_exist_12345.bin' });
  assert.strictEqual(missingFlash.ok, false);
  assert.ok(typeof missingFlash.error === 'string' && missingFlash.error.length > 0);

  // LS-style Repo Architecture helpers
  const codeFromFile = HondaRom.extractEcuCode('30400-K3MH-T71-TH-01.bin', 'BINs/30400-K3MH-T71/Stock/30400-K3MH-T71-TH-01.bin');
  assert.strictEqual(codeFromFile.ecuCode, 'K3MH-T71');
  assert.strictEqual(codeFromFile.ecuGroup, 'K3MH-T71');

  const codeFromFolder = HondaRom.extractEcuCode('orig.bin', 'BINs/30400-K56-N01/Stock/orig.bin');
  assert.strictEqual(codeFromFolder.ecuCode, 'K56-N01');

  assert.strictEqual(HondaRom.classifyRomVariant('orig.bin', 'BINs/30400-K3MH-T71/Stock/orig.bin'), 'stock');
  assert.strictEqual(HondaRom.classifyRomVariant('30400-K3MH-T71_tuned_01.bin', 'BINs/30400-K3MH-T71/Modified/30400-K3MH-T71_tuned_01.bin'), 'modified');

  const xdfMatches = HondaRom.findMatchingXdfs(
    { fileName: '30400-K3MH-T71-TH-01.bin', relativePath: 'BINs/30400-K3MH-T71/Stock/30400-K3MH-T71-TH-01.bin', ecuCode: 'K3MH-T71', relativeDir: 'BINs/30400-K3MH-T71/Stock' },
    [
      { fileName: 'K56-N01.xdf', relativePath: 'XDFs/K56-N01.xdf', ecuCode: 'K56-N01', relativeDir: 'XDFs' },
      { fileName: 'K3MH-T71-TH-01.xdf', relativePath: 'XDFs/K3MH-T71-TH-01.xdf', ecuCode: 'K3MH-T71', relativeDir: 'XDFs' }
    ]
  );
  assert.strictEqual(xdfMatches.length, 1);
  assert.strictEqual(xdfMatches[0].fileName, 'K3MH-T71-TH-01.xdf');

  const foundStock = HondaRom.findMatchingStockBin(
    { filePath: 'C:/Repo/BINs/30400-K3MH-T71/Modified/stage1.bin', fileName: 'stage1.bin', ecuCode: 'K3MH-T71', ecuGroup: 'K3MH-T71', variant: 'modified', sizeBytes: 262144 },
    [
      { filePath: 'C:/Repo/BINs/30400-K3MH-T71/Stock/orig.bin', fileName: 'orig.bin', ecuCode: 'K3MH-T71', ecuGroup: 'K3MH-T71', variant: 'stock', sizeBytes: 262144 },
      { filePath: 'C:/Repo/BINs/30400-K3MH-T71/Modified/stage1.bin', fileName: 'stage1.bin', ecuCode: 'K3MH-T71', ecuGroup: 'K3MH-T71', variant: 'modified', sizeBytes: 262144 }
    ]
  );
  assert.ok(foundStock && foundStock.fileName === 'orig.bin');

  assert.strictEqual(
    HondaRom.resolveModifiedSaveDir('C:\\Repo\\BINs\\30400-K3MH-T71\\Stock\\orig.bin'),
    'C:\\Repo\\BINs\\30400-K3MH-T71\\Modified'
  );
  assert.strictEqual(
    HondaRom.resolveModifiedSaveDir('C:\\Repo\\CustomFolder\\orig.bin'),
    'C:\\Repo\\CustomFolder'
  );

  // Extended TunerPro XDF features: <REGION>, linked axes, <XDFPATCH>, <XDFCHECKSUM>, i32le, Interpolate & ASCII scan
  const extXdfXml = `<?xml version="1.0" encoding="utf-8"?>
  <XDFFORMAT version="1.60">
    <XDFHEADER>
      <deftitle>Extended TunerPro Test</deftitle>
      <REGION type="0xFFFFFFFF" startaddress="0x0" size="0x40000" />
    </XDFHEADER>
    <XDFTABLE uniqueid="0x501">
      <title>Shared RPM Axis</title>
      <XDFAXIS id="x"><indexcount>1</indexcount></XDFAXIS>
      <XDFAXIS id="y"><indexcount>4</indexcount></XDFAXIS>
      <XDFAXIS id="z">
        <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x100" mmedelementsizebits="16" mmedrowcount="4" mmedcolcount="1" />
        <units>RPM</units>
        <MATH equation="X"><VAR id="X" /></MATH>
      </XDFAXIS>
    </XDFTABLE>
    <XDFTABLE uniqueid="0x502">
      <title>Linked Fuel Strip</title>
      <XDFAXIS id="x"><indexcount>3</indexcount><LABEL index="0" value="0" /><LABEL index="1" value="50" /><LABEL index="2" value="100" /></XDFAXIS>
      <XDFAXIS id="y">
        <embedinfo type="3" linkobjid="0x501" />
        <indexcount>4</indexcount>
      </XDFAXIS>
      <XDFAXIS id="z">
        <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x200" mmedelementsizebits="8" mmedrowcount="4" mmedcolcount="3" />
        <decimalpl>1</decimalpl>
        <MATH equation="X"><VAR id="X" /></MATH>
      </XDFAXIS>
    </XDFTABLE>
    <XDFCONSTANT uniqueid="0x503">
      <title>Signed 32-bit Scalar</title>
      <EMBEDDEDDATA mmedtypeflags="0x03" mmedaddress="0x300" mmedelementsizebits="32" />
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFCONSTANT>
    <XDFPATCH uniqueid="0x601">
      <title>Disable Speed Cut Patch</title>
      <XDFPATCHENTRY name="Byte 1" address="0x400" datasize="2" patchdata="9090" basedata="1234" />
    </XDFPATCH>
    <XDFCHECKSUM uniqueid="0x701">
      <title>Main Checksum</title>
      <REGION startaddress="0x0" endaddress="0x3FFFF" storeaddress="0x3FFF8" datasizebits="8" />
    </XDFCHECKSUM>
  </XDFFORMAT>`;

  const extDef = Xdf.parseXdf(extXdfXml);
  assert.strictEqual(extDef.meta.expectedRomSize, 0x40000);
  assert.strictEqual(extDef.patches.length, 1);
  assert.strictEqual(extDef.checksums.length, 1);
  const linkedTbl = extDef.tables.find((t) => t.uniqueId === '0x502');
  assert.ok(linkedTbl && linkedTbl.y_address === 0x100 && linkedTbl.y_unit === 'RPM', 'Linked Y axis should resolve address & unit');
  const i32Const = extDef.tables.find((t) => t.uniqueId === '0x503');
  assert.strictEqual(i32Const.type, 'i32le');

  const testBuf = new Uint8Array(2048);
  Cuw.writeTypedValue(testBuf, 0x300, 'i32le', -420);
  assert.strictEqual(Cuw.readTypedValue(testBuf, 0x300, 'i32le'), -420);

  testBuf[0x400] = 0x12;
  testBuf[0x401] = 0x34;
  assert.strictEqual(Cuw.readPatchStatus(testBuf, extDef.patches[0]), 'stock');
  assert.strictEqual(Cuw.applyPatch(testBuf, extDef.patches[0], 'apply').ok, true);
  assert.strictEqual(Cuw.readPatchStatus(testBuf, extDef.patches[0]), 'applied');
  assert.strictEqual(Cuw.applyPatch(testBuf, extDef.patches[0], 'revert').ok, true);
  assert.strictEqual(Cuw.readPatchStatus(testBuf, extDef.patches[0]), 'stock');

  Cuw.writeTableCell(testBuf, linkedTbl, 0, 0, 10);
  Cuw.writeTableCell(testBuf, linkedTbl, 0, 1, 99);
  Cuw.writeTableCell(testBuf, linkedTbl, 0, 2, 30);
  const interpRes = Cuw.interpolateTableSelection(testBuf, linkedTbl, new Set(['0,0', '0,1', '0,2']), 'row');
  assert.strictEqual(interpRes.ok, true);
  assert.strictEqual(Cuw.readTable(testBuf, linkedTbl).values[0][1], 20);

  const marker = '30400-K3MH-T71-TH-01';
  for (let i = 0; i < marker.length; i++) testBuf[0x150 + i] = marker.charCodeAt(i);
  const asciiHits = HondaRom.scanRomAsciiStrings(testBuf);
  assert.ok(asciiHits.some((h) => h.text.includes(marker) && h.offset === 0x150));

  // Thai Windows-874 decode + UTF-8 preserve + nested <CATEGORYMEM> + Smooth
  const win874Thai = Uint8Array.from([0xE4, 0xBF, 0xE0, 0xA1, 0xD5, 0xC2, 0xC3, 0xEC, 0x31, 0x2D, 0x34]); // "ไฟเกียร์1-4"
  assert.strictEqual(Xdf.decodeXdfBytes(win874Thai), 'ไฟเกียร์1-4');
  assert.strictEqual(Xdf.decodeXdfBytes(Buffer.from('ตั้งรอบตัด', 'utf-8')), 'ตั้งรอบตัด');

  const nestedCatXdf = `<?xml version="1.0" encoding="utf-8"?>
  <XDFFORMAT version="1.60">
    <XDFHEADER>
      <deftitle>Nested Cat Test</deftitle>
      <CATEGORY index="0" name="Fuel" />
      <CATEGORY index="1" name="TPS" />
    </XDFHEADER>
    <XDFTABLE uniqueid="0x801">
      <title>น้ำมันเกียร์1-4</title>
      <CATEGORYMEM index="1" category="2" />
      <CATEGORYMEM index="0" category="1" />
      <XDFAXIS id="x"><indexcount>3</indexcount></XDFAXIS>
      <XDFAXIS id="y"><indexcount>3</indexcount></XDFAXIS>
      <XDFAXIS id="z">
        <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x500" mmedelementsizebits="8" mmedrowcount="3" mmedcolcount="3" />
        <decimalpl>0</decimalpl>
        <MATH equation="X"><VAR id="X" /></MATH>
      </XDFAXIS>
    </XDFTABLE>
    <XDFFLAG uniqueid="0x802">
      <title>Root Flag</title>
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x520" mmedelementsizebits="8" />
      <mask>0x01</mask>
    </XDFFLAG>
  </XDFFORMAT>`;
  const nestedDef = Xdf.parseXdf(nestedCatXdf);
  assert.deepStrictEqual(nestedDef.tables[0].categories, ['Fuel', 'TPS']);
  assert.deepStrictEqual(nestedDef.flags[0].categories, []);

  // Smooth a spiky center cell inside a 3x3 block
  const smoothTbl = nestedDef.tables[0];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      Cuw.writeTableCell(testBuf, smoothTbl, r, c, (r === 1 && c === 1) ? 100 : 10);
    }
  }
  const smoothRes = Cuw.smoothTableSelection(testBuf, smoothTbl, new Set(['1,1']), 0.5);
  assert.strictEqual(smoothRes.ok, true);
  const smoothedVal = Cuw.readTable(testBuf, smoothTbl).values[1][1];
  assert.ok(smoothedVal < 100 && smoothedVal > 10, `Expected center cell to smooth toward neighbors, got ${smoothedVal}`);

  console.log('12. Testing Honda ECU Pre-Flight Safety Gate & Anti-Brick Matching...');
  const k58Info = HondaRom.extractEcuCode('38770-K58-T81-TH-01.bin');
  assert.strictEqual(k58Info.partPrefix, '38770');
  assert.strictEqual(k58Info.vendor, 'Keihin');
  assert.strictEqual(k58Info.ecuCode, 'K58-T81');
  assert.strictEqual(k58Info.fullPartNumber, '38770-K58-T81');

  const k3mInfo = HondaRom.extractEcuCode('30400-K3MH-T71-TH-01.bin');
  assert.strictEqual(k3mInfo.partPrefix, '30400');
  assert.strictEqual(k3mInfo.vendor, 'Shindengen');
  assert.strictEqual(k3mInfo.ecuCode, 'K3MH-T71');
  assert.strictEqual(HondaEcuDb.resolveModelFromCode('30400-K3MH-T71').model, 'Honda Giorno+ 125');
  assert.strictEqual(HondaEcuDb.resolveModelFromCode('38770-K58-T81').model, 'Honda Wave 110i');
  assert.strictEqual(HondaEcuDb.resolveModelFromCode('38770-K56-N01').model, 'Honda Sonic 150R / Winner 150 / GTR 150');

  // File sanity: blank all-0xFF, blank all-0x00, truncated 16-byte ROMs
  const allFF = new Uint8Array(262144).fill(0xFF);
  assert.strictEqual(HondaRom.inspectHondaRom(allFF).isCorruptOrBlank, true);
  const allZero = new Uint8Array(65536);
  assert.strictEqual(HondaRom.inspectHondaRom(allZero).isCorruptOrBlank, true);
  const trunc16 = new Uint8Array(16).fill(0xE0);
  assert.strictEqual(HondaRom.inspectHondaRom(trunc16).isCorruptOrBlank, true);

  // K-Line Table 0x00 15-byte ECU_ID frame decoding (verified real Honda layout: Offset 4..8 = 5-byte ECM ID)
  const buildEcuIdFrame = (ecmid5) => {
    const body = [0x02, 0x0F, 0x71, 0x00, ...ecmid5, 0xEE, 0x00, 0x00, 0x00, 0x00];
    body.push(Obd.hondaChecksum(body));
    return body;
  };
  const validK58Frame = buildEcuIdFrame([0x01, 0x02, 0xB9, 0x0D, 0x01]);
  const decodedK58 = Obd.decodeHondaKlineEcuId(validK58Frame);
  assert.strictEqual(decodedK58.valid, true);
  assert.strictEqual(decodedK58.checksumOk, true);
  assert.strictEqual(decodedK58.ecmidCompact, '0102B90D01');

  const badChkFrame = validK58Frame.slice();
  badChkFrame[badChkFrame.length - 1] ^= 0xFF;
  assert.strictEqual(Obd.decodeHondaKlineEcuId(badChkFrame).valid, false);
  assert.strictEqual(Obd.decodeHondaKlineEcuId([0x02, 0x05, 0x7F, 0x71, 0x10]).valid, false);
  assert.strictEqual(Obd.decodeHondaKlineEcuId(buildEcuIdFrame([0xFF, 0xFF, 0xFF, 0xFF, 0xFF])).valid, false);

  // Realistic 256 KB Shindengen K3MH-T71 ROM (non-zero 8-bit sum, > 1% non-trivial bytes)
  const k3mRomBytes = new Uint8Array(262144).fill(0xFF);
  k3mRomBytes[0] = 0xE0;
  k3mRomBytes[1] = 0x02;
  for (let i = 0x100; i < 0x5000; i++) k3mRomBytes[i] = (i * 13 + 7) & 0xFF;
  const k3mAnalysis = HondaEcuDb.identifyRomFile(k3mRomBytes, '30400-K3MH-T71-TH-01.bin');
  assert.strictEqual(k3mAnalysis.isCorruptOrBlank, false);
  assert.strictEqual(k3mAnalysis.partNumber, '30400-K3MH-T71');

  const k58RomBytes = new Uint8Array(65536).fill(0xFF);
  k58RomBytes[0] = 0xE0;
  k58RomBytes[1] = 0x02;
  for (let i = 0x100; i < 0x2000; i++) k58RomBytes[i] = (i * 7 + 3) & 0xFF;
  const k58Analysis = HondaEcuDb.identifyRomFile(k58RomBytes, '38770-K58-T81-mod.bin');

  // Case A: MISMATCHED ECU (Wave 125i K58-T81 connected, Giorno 125 K3MH-T71 file selected) -> HARD BLOCK
  const mismatchEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.6, rpm: 0, speed: 0 },
    romAnalysis: k3mAnalysis,
    romBytes: k3mRomBytes
  });
  assert.strictEqual(mismatchEval.verdict, 'BLOCKED');
  assert.strictEqual(mismatchEval.canFlash, false);
  assert.strictEqual(mismatchEval.matchStatus, 'MISMATCH');

  // Case B: Unknown 5-byte ECMID -> HARD BLOCK + needsRegistration: true
  const unknownEcmidDecoded = HondaEcuDb.decodeHondaEcuIdFrame(buildEcuIdFrame([0x09, 0x3A, 0x71, 0x02, 0x19]));
  assert.strictEqual(unknownEcmidDecoded.valid, true);
  const unknownEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: unknownEcmidDecoded, voltage: 12.7, rpm: 0, speed: 0 },
    romAnalysis: k3mAnalysis,
    romBytes: k3mRomBytes
  });
  assert.strictEqual(unknownEval.verdict, 'BLOCKED');
  assert.strictEqual(unknownEval.canFlash, false);
  assert.strictEqual(unknownEval.matchStatus, 'UNKNOWN_ECU');
  assert.strictEqual(unknownEval.needsRegistration, true);

  // Case C: Bind unknown ECMID in customDb for 30400-K3MH-T71 (256 KB) -> READY even with Shindengen non-zero 8-bit sum!
  const customDb = {
    '093A710219': {
      ecmidCompact: '093A710219',
      ecmidHex: '09 3A 71 02 19',
      partNumber: '30400-K3MH-T71',
      ecuCode: 'K3MH-T71',
      partPrefix: '30400',
      vendor: 'Shindengen',
      model: 'Honda Giorno 125',
      expectedRomKb: 256
    }
  };
  const readyEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: unknownEcmidDecoded, voltage: 12.7, rpm: 0, speed: 0 },
    romAnalysis: k3mAnalysis,
    romBytes: k3mRomBytes,
    customDb
  });
  assert.strictEqual(readyEval.verdict, 'READY');
  assert.strictEqual(readyEval.canFlash, true);
  assert.strictEqual(readyEval.matchStatus, 'MATCHED');
  const chkItem = readyEval.checks.find((c) => c.id === 'checksum_status');
  assert.ok(chkItem && chkItem.status === 'warn' && chkItem.blocking === false);

  // Case D: Wrong ROM size (64 KB file on ECU expecting 256 KB) -> BLOCKED
  const badSizeK3m = HondaEcuDb.identifyRomFile(k58RomBytes, '30400-K3MH-T71-wrongsize.bin');
  const wrongSizeEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: unknownEcmidDecoded, voltage: 12.7, rpm: 0, speed: 0 },
    romAnalysis: badSizeK3m,
    romBytes: k58RomBytes,
    customDb
  });
  assert.strictEqual(wrongSizeEval.verdict, 'BLOCKED');
  assert.strictEqual(wrongSizeEval.canFlash, false);

  // Case E: Engine running (rpm: 1500), Low battery (11.9V), Unreadable battery (null), Unstable Ping (1/3) -> ALL BLOCKED
  const rpmEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.8, rpm: 1500, speed: 0 },
    romAnalysis: k58Analysis,
    romBytes: k58RomBytes
  });
  assert.strictEqual(rpmEval.canFlash, false);

  const lowVoltEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 11.9, rpm: 0, speed: 0 },
    romAnalysis: k58Analysis,
    romBytes: k58RomBytes
  });
  assert.strictEqual(lowVoltEval.canFlash, false);

  const nullVoltEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: null, rpm: 0, speed: 0 },
    romAnalysis: k58Analysis,
    romBytes: k58RomBytes
  });
  assert.strictEqual(nullVoltEval.canFlash, false);

  const unstablePingEval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 1, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.6, rpm: 0, speed: 0 },
    romAnalysis: k58Analysis,
    romBytes: k58RomBytes
  });
  assert.strictEqual(unstablePingEval.canFlash, false);

  // Binary 5-byte ECMID search verification
  k58RomBytes.set([0x01, 0x02, 0xB9, 0x0D, 0x01], 0x2500);
  assert.strictEqual(HondaRom.findBytesInRom(k58RomBytes, [0x01, 0x02, 0xB9, 0x0D, 0x01]).offsetHex, '0x02500');

  // Verify Full 111-Entry Honda Thailand K-Line Catalog & 104 Unique ECMIDs
  assert.strictEqual(HondaEcuDb.HONDA_ECU_CATALOG.length, 111);
  assert.strictEqual(Object.keys(HondaEcuDb.BUILTIN_ECMID_DB).length, 104);

  const lkpGiorno = HondaEcuDb.lookupEcmid('0106A70D01');
  assert.strictEqual(lkpGiorno.known, true);
  assert.strictEqual(lkpGiorno.partNumber, '30400-K3MH-T71');
  assert.strictEqual(lkpGiorno.model, 'Honda Giorno+ 125');
  assert.strictEqual(lkpGiorno.vendor, 'SHINDENGEN');
  assert.strictEqual(lkpGiorno.expectedRomKb, 256);
  assert.strictEqual(lkpGiorno.years, '2026+');

  const lkpAdv160 = HondaEcuDb.lookupEcmid('01048E0D01');
  assert.strictEqual(lkpAdv160.partNumber, '30400-K0WM-TA1');
  assert.strictEqual(lkpAdv160.model, 'Honda ADV 160');
  assert.strictEqual(lkpAdv160.expectedRomKb, 384);

  const lkpPcx160 = HondaEcuDb.lookupEcmid('0105B40D02');
  assert.strictEqual(lkpPcx160.partNumber, '30400-K1ZT-TF2');
  assert.strictEqual(lkpPcx160.model, 'Honda PCX 160');
  assert.strictEqual(lkpPcx160.expectedRomKb, 384);

  const lkpWave125New = HondaEcuDb.lookupEcmid('0106280D01');
  assert.strictEqual(lkpWave125New.partNumber, '38770-K3F-T61');
  assert.strictEqual(lkpWave125New.model, 'Honda Wave 125i');
  assert.strictEqual(lkpWave125New.expectedRomKb, 96);

  // Shared-ECMID matching: 0102B90D01 supports BOTH K58-TC0 and K58-T81 (64 KB), while blocking K2J-T01
  const k58Tc0Analysis = HondaEcuDb.identifyRomFile(k58RomBytes, '38770-K58-TC0-std.bin');
  const k2jAnalysis = HondaEcuDb.identifyRomFile(k58RomBytes, '38770-K2J-T01-std.bin');
  const sharedMatchT81 = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.7, rpm: 0, speed: 0 },
    romAnalysis: k58Analysis,
    romBytes: k58RomBytes
  });
  const sharedMatchTc0 = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.7, rpm: 0, speed: 0 },
    romAnalysis: k58Tc0Analysis,
    romBytes: k58RomBytes
  });
  const blockedK2j = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.7, rpm: 0, speed: 0 },
    romAnalysis: k2jAnalysis,
    romBytes: k58RomBytes
  });
  assert.strictEqual(sharedMatchT81.canFlash, true);
  assert.strictEqual(sharedMatchTc0.canFlash, true);
  assert.strictEqual(blockedK2j.canFlash, false);
  assert.strictEqual(blockedK2j.matchStatus, 'MISMATCH');

  // Verify 48 KB (49152), 96 KB (98304), 384 KB (393216) ROM sizes pass inspection & Pre-Flight
  const mkStdRom = (sizeBytes) => {
    const b = new Uint8Array(sizeBytes).fill(0xFF);
    b[0] = 0xE0;
    b[1] = 0x02;
    for (let i = 0x100; i < 0x2000; i++) b[i] = (i * 11 + 5) & 0xFF;
    return b;
  };
  const rom48 = mkStdRom(49152);
  const rom96 = mkStdRom(98304);
  const rom384 = mkStdRom(393216);
  assert.strictEqual(HondaRom.inspectHondaRom(rom48).isStandardSize, true);
  assert.strictEqual(HondaRom.inspectHondaRom(rom96).isStandardSize, true);
  assert.strictEqual(HondaRom.inspectHondaRom(rom384).isStandardSize, true);
  const adv160Decoded = HondaEcuDb.decodeHondaEcuIdFrame(buildEcuIdFrame([0x01, 0x04, 0x8E, 0x0D, 0x01]));
  const adv160Eval = HondaEcuDb.evaluatePreFlashSafety({
    liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: adv160Decoded, voltage: 12.8, rpm: 0, speed: 0 },
    romAnalysis: HondaEcuDb.identifyRomFile(rom384, '30400-K0WM-TA1-orig.bin'),
    romBytes: rom384
  });
  assert.strictEqual(adv160Eval.verdict, 'READY');
  assert.strictEqual(adv160Eval.canFlash, true);

  // Backend hard gates: reject truncated 16-byte ROM in ftdiFlashRom & HondaECU write without spawning
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnd-safety-'));
  const tmpTruncBin = path.join(tmpDir, '30400-K3MH-T71-broken.bin');
  const tmpFakeTool = path.join(tmpDir, 'dummy_hondaecu.exe');
  fs.writeFileSync(tmpTruncBin, Buffer.from(trunc16));
  fs.writeFileSync(tmpFakeTool, 'MZ');
  try {
    const blockedFlashRes = await FtdiFlasher.ftdiFlashRom({ romPath: tmpTruncBin, dryRun: false });
    assert.strictEqual(blockedFlashRes.ok, false);
    assert.strictEqual(blockedFlashRes.blocked, true);

    const blockedCliRes = await FtdiFlasher.runHondaEcuCli({
      toolPath: tmpFakeTool,
      action: 'write',
      romPath: tmpTruncBin
    });
    assert.strictEqual(blockedCliRes.ok, false);
    assert.strictEqual(blockedCliRes.blocked, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('13. Testing ReleaseConfig & In-App Auto-Updater dev-mode safety...');
  assert.strictEqual(ReleaseConfig.APP_VERSION, '1.7.0');
  assert.strictEqual(ReleaseConfig.getExpectedInstallerName('1.7.0'), 'ProNaluedon-Moto-Setup-1.7.0.exe');
  assert.strictEqual(ReleaseConfig.isGithubConfigured('YOUR_GITHUB_USERNAME', 'ProNaluedon-Moto'), false);
  assert.strictEqual(ReleaseConfig.isGithubConfigured('somchai', 'ProNaluedon-Moto'), true);
  assert.strictEqual(
    ReleaseConfig.getGithubReleasesPageUrl('somchai', 'ProNaluedon-Moto'),
    'https://github.com/somchai/ProNaluedon-Moto/releases'
  );
  assert.ok(Array.isArray(ReleaseConfig.CHANGELOGS) && ReleaseConfig.CHANGELOGS.length >= 5);

  const mockDevState = AppUpdater.initAutoUpdater({ isPackaged: false, getVersion: () => '1.7.0' }, () => null);
  assert.ok(AppUpdater.formatUpdaterError(new Error('Cannot find latest.yml in the latest release artifacts: HttpError: 404')).includes('latest.yml'));
  assert.ok(!AppUpdater.formatUpdaterError(new Error('Cannot find latest.yml in the latest release artifacts: HttpError: 404 Headers: { "server": "github" }')).includes('Headers:'));
  assert.strictEqual(mockDevState.phase, 'dev');
  assert.strictEqual(mockDevState.isPackaged, false);
  const devCheckRes = await AppUpdater.checkForUpdates();
  assert.strictEqual(devCheckRes.ok, false);
  assert.strictEqual(devCheckRes.state.phase, 'dev');

  console.log('14. Testing Derived Motorcycle Telemetry (Injector Duty %, O2 Mix & Moto Dictionary)...');
  assert.strictEqual(Obd.computeInjectorDutyCycle(6.0, 10000), 50);
  assert.strictEqual(Obd.computeInjectorDutyCycle(10.0, 10000), 83.3);
  assert.strictEqual(Obd.computeInjectorDutyCycle(2.0, 0), 0);
  assert.strictEqual(Obd.computeInjectorDutyCycle(null, 5000), null);

  assert.strictEqual(Obd.classifyO2Mixture(0.15).state, 'lean');
  assert.strictEqual(Obd.classifyO2Mixture(0.45).state, 'stoich');
  assert.strictEqual(Obd.classifyO2Mixture(0.78).state, 'rich');
  assert.strictEqual(Obd.classifyO2Mixture(-1), null);

  assert.ok(Thai.PID_INFO.injectorDuty && Thai.PID_INFO.injectorDuty.unit === '%');
  assert.strictEqual(Thai.PID_INFO.injectorDuty.redline, 80);
  assert.ok(!Thai.PID_INFO.rpm.normalRange.includes('650 - 850'));
  assert.ok(!Thai.PID_INFO.rpm.beginnerTip.includes('เปิดแอร์'));

  console.log('15. Testing Strict K-Line Checksums, 0xFF Sentinel Filtering, Table 0x20/0xD1, Honda DTCs & FTDI Live API...');
  const mkHondaFrame = (svc, sub, payload) => {
    const body = [0x02, payload.length + 5, svc, sub, ...payload];
    body.push(Obd.hondaChecksum(body));
    return body;
  };

  // Bad checksum must be rejected strictly
  const badChkT11 = t11Body.slice();
  badChkT11[badChkT11.length - 1] ^= 0x55;
  assert.strictEqual(Obd.decodeHondaKlineTable11(badChkT11, { requireChecksum: true }), null);

  // Negative response 0x7F must be rejected
  assert.strictEqual(Obd.decodeHondaKlineTable11(mkHondaFrame(0x7F, 0x71, [0x10]), { requireChecksum: true }), null);

  // Absent-sensor 0xFF sentinels must NOT produce fake 215C / 255 kPa / 255 km/h
  const sentinelT11 = mkHondaFrame(0x71, 0x11, [
    0x05, 0x78, // RPM 1400
    0x1A, 0x02, // TP V + 1%
    0xFF, 0xFF, // No ECT sensor
    0xFF, 0xFF, // No IAT sensor
    0xFF, 0xFF, // No MAP sensor
    0x00, 0x00,
    0x8C,       // Batt 14.0V
    0xFF,       // No VSS
    0x02, 0x20, // Inj 2.18ms
    0x94        // Ign 10.0 deg
  ]);
  const sentinelParsed = Obd.decodeHondaKlineTable11(sentinelT11, { requireChecksum: true });
  assert.ok(sentinelParsed);
  assert.strictEqual(sentinelParsed.rpm, 1400);
  assert.strictEqual(sentinelParsed.voltage, 14);
  assert.strictEqual(sentinelParsed.coolant, undefined);
  assert.strictEqual(sentinelParsed.iat, undefined);
  assert.strictEqual(sentinelParsed.map, undefined);
  assert.strictEqual(sentinelParsed.speed, undefined);
  assert.strictEqual(sentinelParsed.ectVolt, undefined);
  assert.strictEqual(sentinelParsed.iatVolt, undefined);

  // Table 0x20 O2 + STFT decoding & bad checksum rejection
  const t20Frame = mkHondaFrame(0x71, 0x20, [0x18, 0x86, 0x00, 0x00]); // O2 ~0.469V, STFT (134/128 - 1)*100 = +4.7%
  const t20Parsed = Obd.decodeHondaKlineTable20(t20Frame, { requireChecksum: true });
  assert.ok(t20Parsed);
  assert.ok(t20Parsed.o2Voltage > 0.45 && t20Parsed.o2Voltage < 0.48);
  assert.strictEqual(t20Parsed.stft, 4.7);
  const badT20 = t20Frame.slice();
  badT20[badT20.length - 1] ^= 0xFF;
  assert.strictEqual(Obd.decodeHondaKlineTable20(badT20, { requireChecksum: true }), null);

  // Table 0xD1 Digital Switches & Outputs
  const d1Frame = mkHondaFrame(0x71, 0xD1, [0x03, 0x00, 0x00, 0x00, 0x01]);
  const d1Parsed = Obd.decodeHondaKlineTableD1(d1Frame, { requireChecksum: true });
  assert.ok(d1Parsed && d1Parsed.switches.neutral === true && d1Parsed.switches.sideStandDown === true);
  assert.strictEqual(d1Parsed.outputs.fuelPumpOn, true);
  const d1Clear = Obd.decodeHondaKlineTableD1(mkHondaFrame(0x71, 0xD1, [0x00, 0x00, 0x00, 0x00, 0x00]), { requireChecksum: true });
  assert.ok(d1Clear && d1Clear.switches.neutral === false && d1Clear.switches.sideStandDown === false && d1Clear.outputs.fuelPumpOn === false);

  // Active (0x74 0x01) + Stored (0x74 0x02) Honda DTC frames + checksum check + Thai lookup
  const actDtcFrame = mkHondaFrame(0x74, 0x01, [7, 1, 0, 0, 12, 1, 0xFF, 0xFF]);
  const stoDtcFrame = mkHondaFrame(0x74, 0x02, [8, 2, 54, 1, 8, 2]);
  const actRes = Obd.decodeHondaKlineDtcsDetailed(actDtcFrame, { requireChecksum: true });
  const stoRes = Obd.decodeHondaKlineDtcsDetailed(stoDtcFrame, { requireChecksum: true });
  assert.strictEqual(actRes.valid, true);
  assert.strictEqual(actRes.type, 'active');
  assert.deepStrictEqual(actRes.codes, ['7-1', '12-1']);
  assert.strictEqual(stoRes.type, 'stored');
  assert.deepStrictEqual(stoRes.codes, ['8-2', '54-1']);
  const badDtc = actDtcFrame.slice();
  badDtc[badDtc.length - 1] ^= 0x0F;
  assert.strictEqual(Obd.decodeHondaKlineDtcBytes(badDtc, { requireChecksum: true }).length, 0);

  assert.ok(Thai.lookupDtc('7-1').title.includes('ECT/EOT'));
  assert.ok(Thai.lookupDtc('12-1').title.includes('หัวฉีด'));
  assert.ok(Thai.lookupDtc('54-1').title.includes('Bank Angle'));
  assert.strictEqual(Thai.PID_INFO.tpVolt.unit, 'V');
  assert.strictEqual(Thai.PID_INFO.ectVolt.unit, 'V');
  assert.strictEqual(Thai.PID_INFO.iatVolt.unit, 'V');
  assert.strictEqual(Thai.PID_INFO.mapVolt.unit, 'V');

  // Request frame checksum sanity checks
  assert.strictEqual(Obd.hondaChecksum(Obd.HONDA_KLINE_FRAMES.TABLE_20.slice(0, 4)), Obd.HONDA_KLINE_FRAMES.TABLE_20[4]);
  assert.strictEqual(Obd.hondaChecksum(Obd.HONDA_KLINE_FRAMES.TABLE_D1.slice(0, 4)), Obd.HONDA_KLINE_FRAMES.TABLE_D1[4]);
  assert.strictEqual(Obd.hondaChecksum(Obd.HONDA_KLINE_FRAMES.READ_STORED_DTC.slice(0, 4)), Obd.HONDA_KLINE_FRAMES.READ_STORED_DTC[4]);

  // Verify FTDI live-session exports
  assert.strictEqual(typeof FtdiFlasher.startFtdiLiveSession, 'function');
  assert.strictEqual(typeof FtdiFlasher.stopFtdiLiveSession, 'function');
  assert.strictEqual(typeof FtdiFlasher.getFtdiLiveStatus, 'function');
  assert.strictEqual(typeof FtdiFlasher.ftdiLiveReadDtcs, 'function');
  assert.strictEqual(typeof FtdiFlasher.ftdiLiveClearDtcs, 'function');
  assert.strictEqual(typeof FtdiFlasher.ftdiLiveRescan, 'function');
  assert.strictEqual(typeof FtdiFlasher.updateFtdiLiveCustomDb, 'function');

  console.log('16. Testing Ed25519 HWID License Signing, Monthly/Lifetime Expiry, Anti-Tamper & Packaging Isolation...');
  const privKeyPath = path.resolve(__dirname, '../private-keys/license-private.pem');
  assert.ok(fs.existsSync(privKeyPath), 'private-keys/license-private.pem should exist on owner machine');
  const privPem = fs.readFileSync(privKeyPath, 'utf8');

  const testHwid = LicenseManager.getMachineHwid().hwid;
  assert.ok(/^PND-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/.test(testHwid), `Invalid HWID format: ${testHwid}`);

  const baseNow = Date.UTC(2026, 0, 15, 10, 0, 0);
  // 1-month & 6-month & Lifetime keys
  const key1m = LicenseCrypto.signLicensePayload({ hwid: testHwid, customer: 'ร้านทดสอบ 1', plan: 'months', months: 1, issuedAt: baseNow }, privPem);
  const ver1m = LicenseCrypto.verifyLicenseKey(key1m.key, testHwid, { publicKeyPem: PUBLIC_KEY_PEM, nowMs: baseNow + 5 * 86400000 });
  assert.strictEqual(ver1m.valid, true);
  assert.strictEqual(ver1m.isLifetime, false);
  assert.strictEqual(ver1m.payload.months, 1);

  // Expiring soon when <= 7 days remaining
  const verSoon = LicenseCrypto.verifyLicenseKey(key1m.key, testHwid, { publicKeyPem: PUBLIC_KEY_PEM, nowMs: key1m.payload.exp - 3 * 86400000 });
  assert.strictEqual(verSoon.valid, true);
  assert.strictEqual(verSoon.expiringSoon, true);
  assert.strictEqual(verSoon.daysRemaining, 3);

  // Expired after expiry
  const verExp = LicenseCrypto.verifyLicenseKey(key1m.key, testHwid, { publicKeyPem: PUBLIC_KEY_PEM, nowMs: key1m.payload.exp + 1000 });
  assert.strictEqual(verExp.valid, false);
  assert.strictEqual(verExp.reasonCode, 'expired');

  // Lifetime key stays valid 20 years in the future
  const keyLife = LicenseCrypto.signLicensePayload({ hwid: testHwid, customer: 'ร้านถาวร', plan: 'lifetime', issuedAt: baseNow }, privPem);
  const verLife = LicenseCrypto.verifyLicenseKey(keyLife.key, testHwid, { publicKeyPem: PUBLIC_KEY_PEM, nowMs: baseNow + 20 * 365 * 86400000 });
  assert.strictEqual(verLife.valid, true);
  assert.strictEqual(verLife.isLifetime, true);

  // Tampered payload rejected
  const tamperedParts = keyLife.key.split('.');
  const fakePayload = Buffer.from(JSON.stringify(Object.assign({}, keyLife.payload, { cust: 'Hacker' })), 'utf8').toString('base64url');
  const tamperedKey = `${tamperedParts[0]}.${fakePayload}.${tamperedParts[2]}`;
  assert.strictEqual(LicenseCrypto.verifyLicenseKey(tamperedKey, testHwid, { publicKeyPem: PUBLIC_KEY_PEM }).reasonCode, 'invalid_signature');

  // Wrong HWID rejected
  assert.strictEqual(
    LicenseCrypto.verifyLicenseKey(keyLife.key, 'PND-AAAA-BBBB-CCCC-DDDD', { publicKeyPem: PUBLIC_KEY_PEM }).reasonCode,
    'hwid_mismatch'
  );

  // Clock rollback rejected
  assert.strictEqual(
    LicenseCrypto.verifyLicenseKey(key1m.key, testHwid, { publicKeyPem: PUBLIC_KEY_PEM, nowMs: baseNow + 10000, maxSeenTimeMs: baseNow + 10 * 86400000 }).reasonCode,
    'clock_tampered'
  );

  // HWID v2 (PND2) reset checks: legacy PND1 keys MUST be rejected with legacy_key_revoked
  assert.strictEqual(LicenseCrypto.HWID_VERSION, 2);
  assert.strictEqual(LicenseCrypto.KEY_PREFIX, 'PND2');
  assert.ok(keyLife.key.startsWith('PND2.'), 'Newly signed keys must use PND2 prefix');
  const legacyRes = LicenseCrypto.verifyLicenseKey('PND1.eyJ2IjoxfQ.dGVzdA', testHwid, { publicKeyPem: PUBLIC_KEY_PEM });
  assert.strictEqual(legacyRes.valid, false);
  assert.strictEqual(legacyRes.reasonCode, 'legacy_key_revoked');

  // Verify Download .exe tab is strictly web-only (hidden in Desktop app)
  const indexHtmlSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
  assert.ok(/class="nv web-only"\s+data-tab="download"/.test(indexHtmlSrc), 'Download .exe nav button must have web-only class');
  assert.ok(/class="tab-pane web-only"\s+id="tab-download"/.test(indexHtmlSrc), 'Download .exe tab pane must have web-only class');

  // Semver comparison checks
  assert.strictEqual(AppUpdater.compareSemver('1.2.1', '1.2.0'), 1);
  assert.strictEqual(AppUpdater.compareSemver('1.2.0', '1.2.0'), 0);
  assert.strictEqual(AppUpdater.compareSemver('1.1.0', '1.2.0'), -1);

  // Verify customer build config does NOT package private keys or admin keygen tools
  const pkgJson = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));
  const buildFiles = (pkgJson.build && pkgJson.build.files) || [];
  assert.ok(!buildFiles.some((p) => /private-keys|tools/i.test(p)), 'Customer build.files must never include private-keys or tools');

  console.log('17. Testing FTDI 0-5V Sensor Diagnostics, Live Engine State & TPS Sweep Glitch Detector...');
  const emptyState = Diag.evaluateEngineOperatingState({});
  assert.strictEqual(emptyState.engineMode.level, 'mute');
  assert.strictEqual(emptyState.chargingState.level, 'mute');
  assert.strictEqual(emptyState.o2State.level, 'mute');
  assert.strictEqual(emptyState.thermalState.level, 'mute');

  const offState = Diag.evaluateEngineOperatingState({ rpm: 0, voltage: 12.6, o2Voltage: 0.48, coolant: 42 });
  assert.strictEqual(offState.engineMode.level, 'info');
  assert.strictEqual(offState.chargingState.level, 'ok');
  assert.strictEqual(offState.o2State.level, 'ok');
  assert.strictEqual(offState.thermalState.level, 'info');

  const idleState = Diag.evaluateEngineOperatingState({ rpm: 1450, throttle: 0, voltage: 14.1, o2Voltage: 0.18, coolant: 84 });
  assert.strictEqual(idleState.engineMode.level, 'ok');
  assert.strictEqual(idleState.chargingState.level, 'ok');
  assert.strictEqual(idleState.o2State.level, 'warn');
  assert.strictEqual(idleState.thermalState.level, 'ok');

  const decelState = Diag.evaluateEngineOperatingState({ rpm: 5400, throttle: 0.5, injectorMs: 0, voltage: 15.3, coolant: 115 });
  assert.ok(decelState.engineMode.label.includes('Decel Cut'));
  assert.strictEqual(decelState.chargingState.level, 'bad');
  assert.strictEqual(decelState.thermalState.level, 'bad');

  const wotState = Diag.evaluateEngineOperatingState({ rpm: 8900, throttle: 96, injectorMs: 7.4, voltage: 12.7 });
  assert.strictEqual(wotState.engineMode.level, 'warn');
  assert.strictEqual(wotState.chargingState.level, 'warn');

  const voltsMix = Diag.evaluateSensorVoltages({
    tpVolt: 0.52,
    throttle: 0,
    ectVolt: 0.05, // Short to ground
    iatVolt: 4.95, // Open / 5V float
    mapVolt: 3.10,
    o2Voltage: 0.45,
    voltage: 12.1 // Low battery
  });
  assert.strictEqual(voltsMix.length, 6);
  assert.strictEqual(voltsMix.find((r) => r.key === 'tpVolt').level, 'ok');
  assert.strictEqual(voltsMix.find((r) => r.key === 'ectVolt').level, 'bad');
  assert.strictEqual(voltsMix.find((r) => r.key === 'iatVolt').level, 'bad');
  assert.strictEqual(voltsMix.find((r) => r.key === 'mapVolt').level, 'ok');
  assert.strictEqual(voltsMix.find((r) => r.key === 'o2Voltage').level, 'ok');
  assert.strictEqual(voltsMix.find((r) => r.key === 'voltage').level, 'warn');

  const missingVolts = Diag.evaluateSensorVoltages({});
  assert.ok(missingVolts.every((r) => r.level === 'mute' && r.value === null));

  // Smooth TPS Sweep 0 -> 100% passes with 'ok'
  const smoothSweep = Diag.createTpsSweepSession();
  smoothSweep.active = true;
  let lastSum = null;
  for (let pct = 0; pct <= 100; pct += 5) {
    lastSum = Diag.recordTpsSweepPoint(smoothSweep, {
      throttle: pct,
      tpVolt: 0.50 + (pct / 100) * 4.00
    });
  }
  assert.strictEqual(lastSum.coveragePct, 100);
  assert.strictEqual(lastSum.glitchCount, 0);
  assert.strictEqual(lastSum.verdictLevel, 'ok');

  // Glitched TPS Sweep (sudden voltage drop) flagged as 'bad'
  const glitchSweep = Diag.createTpsSweepSession();
  glitchSweep.active = true;
  Diag.recordTpsSweepPoint(glitchSweep, { throttle: 10, tpVolt: 1.0 });
  Diag.recordTpsSweepPoint(glitchSweep, { throttle: 30, tpVolt: 2.1 });
  const glitchSum = Diag.recordTpsSweepPoint(glitchSweep, { throttle: 45, tpVolt: 0.8 });
  assert.ok(glitchSum.glitchCount >= 1);
  assert.strictEqual(glitchSum.verdictLevel, 'bad');

  console.log('18. Testing Server Web Auth (Scrypt, Expiry, Device Cap Eviction, Kick & Rate Limit)...');
  const authTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnd-webauth-'));
  try {
    const auth = WebAuth.createWebAuth({ dataDir: authTmpDir });
    const initCreds = auth.getInitialAdminCredentials();
    assert.ok(initCreds && initCreds.username === 'admin' && initCreds.password);

    const t0 = Date.UTC(2026, 5, 1, 12, 0, 0);
    const badAdmin = auth.authenticate('admin', 'wrong-pass', { ip: '1.2.3.4', nowMs: t0 });
    assert.strictEqual(badAdmin.ok, false);
    assert.strictEqual(badAdmin.status, 401);

    const okAdmin = auth.authenticate('admin', initCreds.password, { ip: '1.2.3.4', nowMs: t0 });
    assert.strictEqual(okAdmin.ok, true);
    assert.strictEqual(okAdmin.user.role, 'admin');
    assert.strictEqual(okAdmin.user.isLifetime, true);
    assert.strictEqual(auth.validateToken(okAdmin.token, { nowMs: t0 + 1000 }).valid, true);

    // Create 1-month member capped at 1 device
    const memRes = auth.createUser({
      username: 'shop_ek',
      password: 'ek-pass-123',
      displayName: 'ช่างเอก',
      plan: 'months',
      months: 1,
      maxDevices: 1,
      nowMs: t0
    });
    assert.strictEqual(memRes.ok, true);
    const memId = memRes.user.id;

    // Device 1 logs in -> valid; Device 2 logs in -> Device 1 immediately evicted
    const dev1 = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.1', nowMs: t0 + 1000 });
    assert.strictEqual(dev1.ok, true);
    assert.strictEqual(auth.validateToken(dev1.token, { nowMs: t0 + 1500 }).valid, true);

    const dev2 = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.2', nowMs: t0 + 2000 });
    assert.strictEqual(dev2.ok, true);
    assert.strictEqual(dev2.kickedCount, 1);
    assert.strictEqual(auth.validateToken(dev1.token, { nowMs: t0 + 2500 }).valid, false);
    assert.strictEqual(auth.validateToken(dev2.token, { nowMs: t0 + 2500 }).valid, true);

    // Raise maxDevices -> 2: login A, B valid; login C evicts A while B & C stay valid
    const updCap = auth.updateUser({ id: memId, maxDevices: 2, nowMs: t0 + 3000 });
    assert.strictEqual(updCap.ok, true);
    const devA = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.3', nowMs: t0 + 3100 });
    // Now dev2 (from earlier) + devA = 2 active; next login devB evicts dev2
    const devB = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.4', nowMs: t0 + 3200 });
    assert.strictEqual(auth.validateToken(dev2.token, { nowMs: t0 + 3250 }).valid, false);
    assert.strictEqual(auth.validateToken(devA.token, { nowMs: t0 + 3250 }).valid, true);
    assert.strictEqual(auth.validateToken(devB.token, { nowMs: t0 + 3250 }).valid, true);
    const devC = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.5', nowMs: t0 + 3300 });
    assert.strictEqual(auth.validateToken(devA.token, { nowMs: t0 + 3350 }).valid, false);
    assert.strictEqual(auth.validateToken(devB.token, { nowMs: t0 + 3350 }).valid, true);
    assert.strictEqual(auth.validateToken(devC.token, { nowMs: t0 + 3350 }).valid, true);

    // Expiry check after 1 month passes
    const expTime = memRes.user.expiresAt + 5000;
    assert.strictEqual(auth.validateToken(devC.token, { nowMs: expTime }).reason, 'expired');

    // Disable & kick immediately invalidate active sessions (even on lifetime user)
    auth.updateUser({ id: memId, plan: 'lifetime', nowMs: t0 + 4000 });
    const devLife = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.6', nowMs: t0 + 4100 });
    assert.strictEqual(auth.validateToken(devLife.token, { nowMs: t0 + 4200 }).valid, true);
    auth.kickUserSessions(memId);
    assert.strictEqual(auth.validateToken(devLife.token, { nowMs: t0 + 4300 }).valid, false);

    const devDis = auth.authenticate('shop_ek', 'ek-pass-123', { ip: '10.0.0.7', nowMs: t0 + 4400 });
    assert.strictEqual(auth.validateToken(devDis.token, { nowMs: t0 + 4500 }).valid, true);
    auth.updateUser({ id: memId, enabled: false, nowMs: t0 + 4600 });
    assert.strictEqual(auth.validateToken(devDis.token, { nowMs: t0 + 4700 }).valid, false);

    // Per-IP Rate Limit: 10 failed logins -> 11th returns status 429
    for (let i = 0; i < 10; i++) {
      const r = auth.authenticate('shop_ek', 'bad', { ip: '9.9.9.9', nowMs: t0 + 5000 + i });
      assert.strictEqual(r.status, 401);
    }
    const rlBlocked = auth.authenticate('admin', initCreds.password, { ip: '9.9.9.9', nowMs: t0 + 5500 });
    assert.strictEqual(rlBlocked.ok, false);
    assert.strictEqual(rlBlocked.status, 429);
  } finally {
    fs.rmSync(authTmpDir, { recursive: true, force: true });
  }

  console.log('19. Testing Universal ELM327 BLE Transport, Characteristic Profiles & iOS Capacitor Project...');
  // Profile matching: Vgate FFF0, HM-10 FFE0, Carista 18F0, Nordic UART, Generic UART
  const selVgate = ElmBle.selectElmBleCharacteristics([{
    uuid: 'fff0',
    characteristics: [
      { uuid: 'fff1', properties: { notify: true } },
      { uuid: 'fff2', properties: { write: true } }
    ]
  }]);
  assert.strictEqual(selVgate.serviceUuid, '0000fff0-0000-1000-8000-00805f9b34fb');
  assert.strictEqual(selVgate.notifyUuid, '0000fff1-0000-1000-8000-00805f9b34fb');
  assert.strictEqual(selVgate.writeUuid, '0000fff2-0000-1000-8000-00805f9b34fb');

  const selHm10 = ElmBle.selectElmBleCharacteristics([{
    uuid: '0000ffe0-0000-1000-8000-00805f9b34fb',
    characteristics: [{ uuid: 'ffe1', properties: { writeWithoutResponse: true, notify: true } }]
  }]);
  assert.strictEqual(selHm10.writeUuid, '0000ffe1-0000-1000-8000-00805f9b34fb');
  assert.strictEqual(selHm10.writeWithoutResponse, true);

  const selCarista = ElmBle.selectElmBleCharacteristics([{
    uuid: '18f0',
    characteristics: [
      { uuid: '2af0', properties: { notify: true } },
      { uuid: '2af1', properties: { write: true } }
    ]
  }]);
  assert.strictEqual(selCarista.notifyUuid, '00002af0-0000-1000-8000-00805f9b34fb');
  assert.strictEqual(selCarista.writeUuid, '00002af1-0000-1000-8000-00805f9b34fb');

  const selNordic = ElmBle.selectElmBleCharacteristics([{
    uuid: '6e400001-b5a3-f393-e0a9-e50e24dcca9e',
    characteristics: [
      { uuid: '6e400002-b5a3-f393-e0a9-e50e24dcca9e', properties: { write: true } },
      { uuid: '6e400003-b5a3-f393-e0a9-e50e24dcca9e', properties: { notify: true } }
    ]
  }]);
  assert.strictEqual(selNordic.writeUuid, '6e400002-b5a3-f393-e0a9-e50e24dcca9e');
  assert.strictEqual(selNordic.notifyUuid, '6e400003-b5a3-f393-e0a9-e50e24dcca9e');

  const selGeneric = ElmBle.selectElmBleCharacteristics([{
    uuid: '12345678-0000-1000-8000-00805f9b34fb',
    characteristics: [
      { uuid: '12345679-0000-1000-8000-00805f9b34fb', properties: { write: true } },
      { uuid: '1234567a-0000-1000-8000-00805f9b34fb', properties: { indicate: true } }
    ]
  }]);
  assert.strictEqual(selGeneric.profileName, 'Generic BLE UART');

  // Mock Native Capacitor BluetoothLe end-to-end test (scan -> connect -> chunked write -> split RX -> disconnect)
  const listeners = new Map();
  const writtenChunks = [];
  let disconnectedCalled = false;
  let stoppedNotifCalled = false;
  const mockBlePlugin = {
    async initialize() {},
    async addListener(ev, cb) {
      listeners.set(ev, cb);
      return { remove: async () => listeners.delete(ev) };
    },
    async requestLEScan() {
      const scanCb = listeners.get('onScanResult');
      if (scanCb) {
        scanCb({ device: { deviceId: 'DEV-OTHER', name: 'Smart TV' }, localName: 'Smart TV', rssi: -45 });
        scanCb({ device: { deviceId: 'DEV-OBD', name: 'Vgate iCar Pro BLE' }, localName: 'Vgate iCar Pro BLE', rssi: -62 });
      }
    },
    async stopLEScan() {},
    async connect() {},
    async discoverServices() {},
    async getServices() {
      return {
        services: [{
          uuid: '0000fff0-0000-1000-8000-00805f9b34fb',
          characteristics: [
            { uuid: '0000fff1-0000-1000-8000-00805f9b34fb', properties: { notify: true } },
            { uuid: '0000fff2-0000-1000-8000-00805f9b34fb', properties: { write: true } }
          ]
        }]
      };
    },
    async startNotifications() {},
    async write({ deviceId, service, value }) {
      writtenChunks.push(value);
      const key = `notification|${deviceId}|${service}|0000fff1-0000-1000-8000-00805f9b34fb`;
      const ncb = listeners.get(key);
      if (ncb && value === ElmBle.bytesToBleHex(Buffer.from('010C\r', 'ascii'))) {
        // Deliver split packets in hex
        const hex1 = ElmBle.bytesToBleHex(Buffer.from('41 0C ', 'ascii'));
        const hex2 = ElmBle.bytesToBleHex(Buffer.from('1A F8\r>', 'ascii'));
        setTimeout(() => ncb({ value: hex1 }), 10);
        setTimeout(() => ncb({ value: hex2 }), 25);
      }
    },
    async stopNotifications() { stoppedNotifCalled = true; },
    async disconnect() { disconnectedCalled = true; }
  };

  const transport = new ElmBle.ElmBleTransport({ getNativePlugin: () => mockBlePlugin });
  assert.strictEqual(transport.getBackendType(), 'capacitor');
  const scanned = await transport.scan(1250);
  assert.strictEqual(scanned[0].deviceId, 'DEV-OBD');
  const connRes = await transport.connect({ deviceId: 'DEV-OBD', name: 'Vgate iCar Pro BLE' });
  assert.strictEqual(connRes.ok, true);
  assert.strictEqual(connRes.mode, 'capacitor');

  // Test long command (>20B) chunking + split RX reassembly
  const longCmdRes = await transport.sendCommand('1234567890123456789012345', 320);
  assert.ok(writtenChunks.length >= 2 && writtenChunks.every((h) => h.length <= 40));
  const obdResp = await transport.sendCommand('010C', 800);
  assert.ok(obdResp.includes('41 0C 1A F8'));
  const rpmParsed = Obd.decodePidResponse('010C', obdResp);
  assert.ok(rpmParsed && rpmParsed.key === 'rpm' && rpmParsed.value === 1726);
  await transport.disconnect();
  assert.strictEqual(stoppedNotifCalled, true);
  assert.strictEqual(disconnectedCalled, true);

  // Mock Web Bluetooth transport (including Bluefy iOS legacy writeValue fallback & getPrimaryServices fallback)
  let webNotifCb = null;
  let webDiscCalled = false;
  const webBleTransport = new ElmBle.ElmBleTransport({
    getNativePlugin: () => null,
    getWebBluetooth: () => ({
      async requestDevice() {
        return {
          id: 'WEB-BLE-1',
          name: 'Viecar BLE 4.0',
          addEventListener() {},
          gatt: {
            connected: true,
            async connect() { return this; },
            disconnect() { webDiscCalled = true; this.connected = false; },
            async getPrimaryService() { throw new Error('Not directly cached'); },
            async getPrimaryServices() {
              return [{
                uuid: '0000ffe0-0000-1000-8000-00805f9b34fb',
                async getCharacteristics() {
                  return [{
                    uuid: '0000ffe1-0000-1000-8000-00805f9b34fb',
                    properties: { write: true, notify: true },
                    async startNotifications() {},
                    async stopNotifications() {},
                    addEventListener(ev, fn) { if (ev === 'characteristicvaluechanged') webNotifCb = fn; },
                    removeEventListener(ev, fn) { if (ev === 'characteristicvaluechanged' && webNotifCb === fn) webNotifCb = null; },
                    // Expose ONLY legacy writeValue() (Bluefy compatibility)
                    async writeValue(u8) {
                      const txStr = Buffer.from(u8).toString('ascii');
                      if (txStr.startsWith('010C') && webNotifCb) {
                        const rxBytes = Buffer.from('41 0C 0F A0\r>', 'ascii'); // 1000 RPM
                        const dv = new DataView(rxBytes.buffer, rxBytes.byteOffset, rxBytes.byteLength);
                        setTimeout(() => webNotifCb && webNotifCb({ target: { value: dv } }), 12);
                      }
                    }
                  }];
                }
              }];
            }
          }
        };
      }
    })
  });
  assert.strictEqual(webBleTransport.getBackendType(), 'web-bluetooth');
  const webConn = await webBleTransport.connect();
  assert.strictEqual(webConn.ok, true);
  assert.strictEqual(webConn.mode, 'web-bluetooth');
  const webResp = await webBleTransport.sendCommand('010C', 600);
  const webRpm = Obd.decodePidResponse('010C', webResp);
  assert.ok(webRpm && webRpm.key === 'rpm' && webRpm.value === 1000);
  await webBleTransport.disconnect();
  assert.strictEqual(webDiscCalled, true);
  assert.strictEqual(webNotifCb, null);

  // Verify Capacitor iOS project & GitHub Actions workflow artifacts
  const capCfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../capacitor.config.json'), 'utf8'));
  assert.strictEqual(capCfg.appId, 'com.pronaluedon.moto');
  assert.strictEqual(capCfg.webDir, 'dist-web');
  const plistTxt = fs.readFileSync(path.resolve(__dirname, '../ios/App/App/Info.plist'), 'utf8');
  assert.ok(plistTxt.includes('NSBluetoothAlwaysUsageDescription'));
  assert.ok(plistTxt.includes('NSBluetoothPeripheralUsageDescription'));
  const wfTxt = fs.readFileSync(path.resolve(__dirname, '../.github/workflows/build-ios-ipa.yml'), 'utf8');
  assert.ok(wfTxt.includes('ProNaluedon-Moto-iOS-Unsigned.ipa'));

  console.log('20. Testing TuneEditorEngine (Smart Checksum, Batch Edit, Undo/Redo, Diff, Live Trace, CSV/TSV)...');
  const demoPack = HondaRom.buildDemoHondaRomAndXdf();
  const demoXdf = Xdf.parseXdf(demoPack.xdfXml);
  assert.ok(demoXdf.tables.length >= 2);
  const fuelTbl = demoXdf.tables.find((t) => /Fuel/i.test(t.name)) || demoXdf.tables[0];

  const stockRom = new Uint8Array(demoPack.romBytes);
  const workRom = new Uint8Array(stockRom);

  // History Stack & Batch Edit (pct, add, set + clamping)
  const hist = TuneEngine.createHistoryStack(20);
  const sel = new Set(['0,0', '0,1', '1,0', '1,1']);
  const beforePct = new Uint8Array(workRom);
  const pctRes = TuneEngine.applyBatchEdit(workRom, fuelTbl, sel, 'pct', 10);
  assert.strictEqual(pctRes.ok, true);
  assert.strictEqual(pctRes.count, 4);
  assert.strictEqual(hist.record(beforePct, workRom, 'Fuel +10%'), true);
  assert.strictEqual(hist.canUndo(), true);

  // Diff vs stock
  const diff1 = TuneEngine.computeTableDiff(stockRom, workRom, fuelTbl);
  assert.strictEqual(diff1.changedCount, 4);
  assert.ok(diff1.deltaValues[0][0] > 0);

  // Clamping detection on u8 saturation
  const beforeClamp = new Uint8Array(workRom);
  const clampRes = TuneEngine.applyBatchEdit(workRom, fuelTbl, new Set(['0,0']), 'set', 99999);
  assert.strictEqual(clampRes.ok, true);
  assert.ok(clampRes.clampedCount >= 1);
  assert.strictEqual(hist.record(beforeClamp, workRom, 'Clamp test'), true);

  // Undo twice restores exact stockRom bytes; Redo brings back change
  assert.strictEqual(hist.undo(workRom).ok, true);
  assert.strictEqual(hist.undo(workRom).ok, true);
  assert.strictEqual(Buffer.compare(Buffer.from(workRom), Buffer.from(stockRom)), 0);
  assert.strictEqual(hist.canRedo(), true);
  assert.strictEqual(hist.redo(workRom).ok, true);
  assert.ok(TuneEngine.computeTableDiff(stockRom, workRom, fuelTbl).changedCount > 0);

  // Smart Checksum: Honda 8-bit auto-fix on valid stock ROM
  const chkEvalHonda = TuneEngine.evaluateSmartChecksum(stockRom, workRom, demoXdf);
  assert.strictEqual(chkEvalHonda.mode, 'honda-8bit');
  assert.strictEqual(chkEvalHonda.willAutoFix, true);
  const chkApplyHonda = TuneEngine.applySmartChecksum(stockRom, workRom, demoXdf);
  assert.strictEqual(chkApplyHonda.applied, true);
  assert.strictEqual(HondaRom.inspectHondaRom(chkApplyHonda.bytes).checksumValid, true);

  // Smart Checksum: Non-8-bit (Shindengen-style) safely skips unless forceFix: true
  const nonStdOrig = new Uint8Array(stockRom);
  nonStdOrig[0x10] = (nonStdOrig[0x10] + 0x17) & 0xff; // deliberately non-zero sum8
  const nonStdEdit = new Uint8Array(nonStdOrig);
  nonStdEdit[fuelTbl.address] = (nonStdEdit[fuelTbl.address] + 2) & 0xff;
  const skipEval = TuneEngine.evaluateSmartChecksum(nonStdOrig, nonStdEdit, demoXdf);
  assert.strictEqual(skipEval.mode, 'skip-nonstandard');
  assert.strictEqual(skipEval.willAutoFix, false);
  const skipApply = TuneEngine.applySmartChecksum(nonStdOrig, nonStdEdit, demoXdf);
  assert.strictEqual(skipApply.applied, false);
  const forceApply = TuneEngine.applySmartChecksum(nonStdOrig, nonStdEdit, demoXdf, { forceFix: true });
  assert.strictEqual(forceApply.applied, true);
  assert.strictEqual(HondaRom.inspectHondaRom(forceApply.bytes).checksumValid, true);

  // Smart Checksum: XDF <XDFCHECKSUM> storeAddress support
  const xdfWithStore = {
    checksums: [{ sizeBits: 8, storeAddress: HondaRom.defaultChecksumOffsetForSize(stockRom.length) }]
  };
  const xdfStoreEval = TuneEngine.evaluateSmartChecksum(stockRom, workRom, xdfWithStore);
  assert.strictEqual(xdfStoreEval.mode, 'xdf-store');
  assert.strictEqual(xdfStoreEval.willAutoFix, true);

  // Live Trace cell lookup
  const fuelRead = Cuw.readTable(workRom, fuelTbl);
  const tracePos = TuneEngine.locateLiveTraceCell(fuelTbl, fuelRead, { rpm: 4000, throttle: 50 });
  assert.strictEqual(tracePos.matched, true);
  assert.ok(tracePos.row >= 0 && tracePos.row < fuelTbl.rows);
  assert.ok(tracePos.col >= 0 && tracePos.col < fuelTbl.cols);

  // CSV & TSV round-trip
  const csvOut = TuneEngine.exportTableToCsv(fuelTbl, fuelRead);
  assert.ok(csvOut.startsWith('\uFEFF'));
  assert.ok(csvOut.split('\r\n').length >= fuelTbl.rows + 1);
  const tsvStr = TuneEngine.formatSelectionTsv(fuelRead, new Set(['0,0', '0,1']), 2);
  assert.ok(tsvStr.includes('\t'));
  const pasteRes = TuneEngine.pasteTsvIntoTable(workRom, fuelTbl, 2, 0, tsvStr);
  assert.strictEqual(pasteRes.ok, true);
  assert.strictEqual(pasteRes.count, 2);

  console.log('21. Testing Shared ECM Library (111 Models), WebKlineFlasher & AFR Autotune...');
  const libTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnd-ecmlib-'));
  try {
    const lib = EcmLibrary.createEcmLibrary({ libraryDir: libTmpDir });
    const cat0 = lib.listCatalog();
    assert.strictEqual(cat0.ok, true);
    assert.strictEqual(cat0.totalModels, 111);
    assert.strictEqual(cat0.readyCount, 0);

    // Upload .bin and Thai .xdf to Giorno+ K3MH-T71 (0106A70D01)
    const upBin = lib.uploadLibraryFile({
      ecmidCompact: '0106A70D01',
      partCode: 'K3MH-T71',
      kind: 'bin',
      fileName: 'K3MH_stock.bin',
      bytes: demoPack.romBytes
    });
    assert.strictEqual(upBin.ok, true);
    assert.strictEqual(upBin.entry.hasBin, true);

    const upXdf = lib.uploadLibraryFile({
      ecmidCompact: '0106A70D01',
      partCode: 'K3MH-T71',
      kind: 'xdf',
      fileName: 'K3MH_def.xdf',
      base64Data: Buffer.from(demoPack.xdfXml, 'utf8').toString('base64')
    });
    assert.strictEqual(upXdf.ok, true);
    assert.strictEqual(upXdf.entry.hasXdf, true);

    const cat1 = lib.listCatalog();
    assert.strictEqual(cat1.readyCount, 1);

    const rdBin = lib.readLibraryFile(upBin.fileName, { asText: false });
    assert.strictEqual(rdBin.ok, true);
    assert.strictEqual(rdBin.bytes.length, demoPack.romBytes.length);

    const rdXdf = lib.readLibraryFile(upXdf.fileName, { asText: true });
    assert.strictEqual(rdXdf.ok, true);
    assert.ok(rdXdf.text.includes('XDFFORMAT'));

    // Strict .bin / .xdf only enforcement
    assert.strictEqual(
      lib.uploadLibraryFile({
        ecmidCompact: '0106A70D01',
        partCode: 'K3MH-T71',
        kind: 'bin',
        fileName: 'bad.rom',
        bytes: demoPack.romBytes
      }).ok,
      false
    );
    assert.strictEqual(
      lib.uploadLibraryFile({
        ecmidCompact: '0106A70D01',
        partCode: 'K3MH-T71',
        kind: 'xdf',
        fileName: 'bad.xml',
        base64Data: Buffer.from(demoPack.xdfXml, 'utf8').toString('base64')
      }).ok,
      false
    );
    assert.strictEqual(lib.readLibraryFile('test.rom').ok, false);
    assert.strictEqual(lib.readLibraryFile('test.xml').ok, false);

    // Path traversal rejection
    const trav = lib.readLibraryFile('../secret.bin');
    assert.strictEqual(trav.ok, false);

    // Delete cleanup
    const delRes = lib.deleteLibraryFile({ ecmidCompact: '0106A70D01', partCode: 'K3MH-T71', kind: 'both' });
    assert.strictEqual(delRes.ok, true);
    assert.strictEqual(lib.listCatalog().readyCount, 0);
  } finally {
    fs.rmSync(libTmpDir, { recursive: true, force: true });
  }

  // Test WebKlineFlasher Security Key parsing & Mock Web Serial session
  const asciiKey = WebKline.parseSecurityKey('HelloHowAreYou');
  assert.strictEqual(asciiKey.length, 14);
  assert.strictEqual(asciiKey[0], 0x48);
  const hexKey = WebKline.parseSecurityKey('AA BB CC');
  assert.deepStrictEqual(Array.from(hexKey), [0xAA, 0xBB, 0xCC]);

  // Build valid Honda K-Line frames for mock port responses (2 prefix bytes + 5 ECMID bytes)
  const ecmidBody = [0x02, 0x0C, 0x71, 0x00, 0x00, 0x00, 0x01, 0x06, 0xA7, 0x0D, 0x01];
  ecmidBody.push(Obd.hondaChecksum(ecmidBody));
  const tbl11Body = new Array(20).fill(0x10);
  tbl11Body[0] = 0x02; tbl11Body[1] = 21; tbl11Body[2] = 0x71; tbl11Body[3] = 0x11;
  tbl11Body[4] = 0x00; tbl11Body[5] = 0x00; // RPM = 0 (safe engine off)
  tbl11Body[16] = 128; // Voltage = 12.8V
  tbl11Body[17] = 0;   // Speed = 0
  tbl11Body.push(Obd.hondaChecksum(tbl11Body));

  let mockRxChunks = [];
  let mockBreakHistory = [];
  let mockCancelled = false;
  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
    setSignals: async (sig) => { mockBreakHistory.push(Boolean(sig && sig.break)); },
    open: async (cfg) => { assert.strictEqual(cfg.baudRate, 10400); mockCancelled = false; },
    close: async () => { mockCancelled = true; },
    readable: {
      getReader: () => ({
        read: async () => {
          while (!mockRxChunks.length && !mockCancelled) {
            await new Promise((r) => setTimeout(r, 8));
          }
          if (mockCancelled) return { value: undefined, done: true };
          return { value: mockRxChunks.shift(), done: false };
        },
        cancel: async () => { mockCancelled = true; },
        releaseLock: () => {}
      })
    },
    writable: {
      getWriter: () => ({
        write: async (tx) => {
          const arr = Array.from(tx);
          // Echo + Response
          if (arr[0] === 0x72 && arr[2] === 0x71 && arr[3] === 0x00) {
            mockRxChunks.push(Uint8Array.from([...arr, ...ecmidBody]));
          } else if (arr[0] === 0x72 && arr[2] === 0x71 && arr[3] === 0x11) {
            mockRxChunks.push(Uint8Array.from([...arr, ...tbl11Body]));
          } else if (arr[0] === 0x72 && arr[2] === 0x23) {
            const reqLen = arr[6];
            const block = new Array(reqLen).fill(0x5A);
            const hdr = [0x02, reqLen + 4, 0x63, ...block];
            hdr.push(Obd.hondaChecksum(hdr));
            mockRxChunks.push(Uint8Array.from([...arr, ...hdr]));
          } else {
            mockRxChunks.push(Uint8Array.from([...arr, 0x02, 0x04, 0x00, 0xFA]));
          }
        },
        releaseLock: () => {}
      })
    }
  };

  const mockKline = WebKline.createWebKlineSession({
    serialApi: { requestPort: async () => mockPort }
  });
  assert.strictEqual(mockKline.isSupported(), true);
  assert.strictEqual((await mockKline.selectPort()).ok, true);
  assert.strictEqual((await mockKline.connect()).ok, true);
  assert.deepStrictEqual(mockBreakHistory, [true, false]);

  const idProbe = await mockKline.readEcmId();
  assert.strictEqual(idProbe.ok, true);
  assert.strictEqual(idProbe.ecuIdDecoded.ecmidCompact, '0106A70D01');
  assert.strictEqual(idProbe.voltage, 12.8);

  // Read ROM (4 KB small test read via mock port)
  const dumpRes = await mockKline.readRom({ romType: 'keihin', romSizeKb: 4, chunkSize: 128 });
  assert.strictEqual(dumpRes.ok, true);
  assert.strictEqual(dumpRes.bytes.length, 4096);
  assert.strictEqual(dumpRes.bytes[0], 0x5A);

  // Build realistic non-blank 256 KB ROM for flashRom safety gate checks
  const realisticRom = new Uint8Array(stockRom);
  for (let i = 0x20000; i < 0x22000; i++) realisticRom[i] = (i * 7 + 3) & 0xFE;
  HondaRom.fixHondaChecksum(realisticRom, HondaRom.defaultChecksumOffsetForSize(realisticRom.length));

  // Flash ROM Anti-Brick Gate: mismatched code MUST be blocked on dryRun=false
  const mismatchFlash = await mockKline.flashRom({
    romBytes: realisticRom,
    romName: '38770-KWW-642_wrong_ecu.bin',
    dryRun: false
  });
  assert.strictEqual(mismatchFlash.ok, false);
  assert.strictEqual(mismatchFlash.blocked, true);

  // Flash ROM Dry-Run PASSES when filename matches connected Giorno+ K3MH-T71 (256 KB)
  const matchDryFlash = await mockKline.flashRom({
    romBytes: realisticRom,
    romName: '30400-K3MH-T71-TH-01.bin',
    dryRun: true
  });
  assert.strictEqual(matchDryFlash.ok, true);
  assert.strictEqual(matchDryFlash.blocked, false);
  await mockKline.disconnect();

  // AFR Target Autotune test
  const autoSess = TuneEngine.createAutotuneSession(fuelTbl, 13.2, 0.30);
  const autoRom = new Uint8Array(stockRom);
  const beforeAuto = Cuw.readTable(autoRom, fuelTbl).values[tracePos.row][tracePos.col];
  for (let k = 0; k < 3; k++) {
    TuneEngine.recordAutotuneSample(autoSess, tracePos, { rpm: 4500, throttle: 50, coolant: 85, afr: 14.5 });
  }
  const autoRes = TuneEngine.applyAutotuneSuggestions(autoRom, fuelTbl, autoSess, 3);
  assert.strictEqual(autoRes.ok, true);
  assert.ok(autoRes.updatedCells >= 1);
  const afterAuto = Cuw.readTable(autoRom, fuelTbl).values[tracePos.row][tracePos.col];
  assert.ok(afterAuto >= beforeAuto);

  // Extended XdfParser checks: <XDFHEADER flags="0x1">, UTF-16LE BOM, smart auto-categorization, Encrypted 0x052297
  const hdrAttrXml = `<?xml version="1.0" encoding="utf-8"?>
  <XDFFORMAT version="1.60">
    <XDFHEADER flags="0x1">
      <deftitle>Header Flags Test</deftitle>
      <CATEGORY index="0" name="Honda Fuel" />
    </XDFHEADER>
    <XDFTABLE uniqueid="0x901">
      <title>Ignition Timing 1-4</title>
      <XDFAXIS id="x"><indexcount>2</indexcount></XDFAXIS>
      <XDFAXIS id="y"><indexcount>2</indexcount></XDFAXIS>
      <XDFAXIS id="z">
        <EMBEDDEDDATA mmedaddress="0x100" mmedelementsizebits="8" mmedrowcount="2" mmedcolcount="2" />
        <units>deg BTDC</units>
        <MATH equation="X*0.5"><VAR id="X" /></MATH>
      </XDFAXIS>
    </XDFTABLE>
  </XDFFORMAT>`;
  const parsedHdrAttr = Xdf.parseXdf(hdrAttrXml);
  assert.deepStrictEqual(parsedHdrAttr.categories, ['Honda Fuel']);
  assert.strictEqual(parsedHdrAttr.tables[0].category, 'ตารางองศาไฟ (Ignition)');

  const utf16LeHeader = Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from('<XDFFORMAT><XDFTABLE uniqueid="1"><title>Main Fuel</title><XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x10" mmedrowcount="1" mmedcolcount="1"/></XDFAXIS></XDFTABLE></XDFFORMAT>', 'utf16le')]);
  const utf16Decoded = Xdf.decodeXdfBytes(utf16LeHeader);
  assert.strictEqual(Xdf.parseXdf(utf16Decoded).tables.length, 1);

  // Suite 22: Bare hex mmedaddress, trailing NUL trimming, encrypted detection & buildXdfXml round-trip
  console.log('22. Testing XdfParser bare hex addresses, NUL trim & buildXdfXml round-trip...');
  const bareHexXml = `<XDFFORMAT><XDFTABLE uniqueid="0x11"><title>Fuel Custom</title><XDFAXIS id="x"><indexcount>2</indexcount></XDFAXIS><XDFAXIS id="y"><indexcount>2</indexcount></XDFAXIS><XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="3CFD2" mmedelementsizebits="16" mmedtypeflags="0x02" mmedrowcount="2" mmedcolcount="2" /><MATH equation="X*0.1"><VAR id="X" /></MATH></XDFAXIS></XDFTABLE></XDFFORMAT>\u0000\u0000`;
  const parsedBare = Xdf.parseXdf(bareHexXml);
  assert.strictEqual(parsedBare.encrypted, undefined);
  assert.strictEqual(parsedBare.tables.length, 1);
  assert.strictEqual(parsedBare.tables[0].address, 0x3CFD2);
  assert.strictEqual(parsedBare.tables[0].type, 'u16le');

  const encBuf = Buffer.from('05229700000000000000000000000000', 'hex');
  const encParsed = Xdf.parseXdf(Xdf.decodeXdfBytes(encBuf));
  assert.strictEqual(encParsed.encrypted, true);
  assert.strictEqual(encParsed.tables.length, 0);

  const builtXml = Xdf.buildXdfXml(
    { deftitle: 'Custom Giorno Test', expectedRomSize: 49152 },
    parsedBare.tables
  );
  const reParsed = Xdf.parseXdf(builtXml);
  assert.strictEqual(reParsed.tables.length, 1);
  assert.strictEqual(reParsed.tables[0].name, 'Fuel Custom');
  assert.strictEqual(reParsed.tables[0].address, 0x3CFD2);
  assert.strictEqual(reParsed.tables[0].rows, 2);
  assert.strictEqual(reParsed.tables[0].cols, 2);
  assert.strictEqual(reParsed.tables[0].type, 'u16le');
  assert.strictEqual(reParsed.meta.expectedRomSize, 49152);

  // Suite 23: Linked <VAR>, IF(...) & non-linear 4096/X inversion + Factory Quick Helpers & Change Summary
  console.log('23. Testing Linked <VAR>, IF(...), non-linear 4096/X inversion & Factory Change Summary...');
  {
    const linkedXml = `<?xml version="1.0" encoding="utf-8"?>
  <XDFFORMAT version="1.60">
    <XDFCONSTANT uniqueid="0x2D29">
      <title>Stoich AFR</title>
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10" mmedelementsizebits="16" />
      <decimalpl>2</decimalpl>
      <MATH equation="4096/X"><VAR id="X" /></MATH>
    </XDFCONSTANT>
    <XDFTABLE uniqueid="0x2D30">
      <title>Fuel Linked AFR</title>
      <XDFAXIS id="x"><indexcount>1</indexcount></XDFAXIS>
      <XDFAXIS id="y"><indexcount>1</indexcount></XDFAXIS>
      <XDFAXIS id="z">
        <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x20" mmedelementsizebits="16" mmedrowcount="1" mmedcolcount="1" />
        <decimalpl>2</decimalpl>
        <MATH equation="(1024/X) * Stoich">
          <VAR id="X" />
          <VAR id="Stoich" type="link" linkid="0x2D29" />
        </MATH>
      </XDFAXIS>
    </XDFTABLE>
  </XDFFORMAT>`;
    const s23LinkedParsed = Xdf.parseXdf(linkedXml);
    const s23CtxMap = new Map(s23LinkedParsed.tables.map((t) => [String(t.uniqueId).toLowerCase(), t]));
    const s23LinkRom = new Uint8Array(64);
    const s23StoichConst = s23LinkedParsed.tables.find((t) => t.uniqueId === '0x2D29');
    const s23LinkedTbl = s23LinkedParsed.tables.find((t) => t.uniqueId === '0x2D30');
    assert.strictEqual(Cuw.writeTableCell(s23LinkRom, s23StoichConst, 0, 0, 14.68, s23CtxMap), true);
    const s23StoichRead = Cuw.readTable(s23LinkRom, s23StoichConst, s23CtxMap);
    assert.ok(Math.abs(s23StoichRead.values[0][0] - 14.68) < 0.05, `Expected ~14.68, got ${s23StoichRead.values[0][0]}`);
    assert.strictEqual(Cuw.writeTableCell(s23LinkRom, s23LinkedTbl, 0, 0, 12.8, s23CtxMap), true);
    const s23LinkedRead = Cuw.readTable(s23LinkRom, s23LinkedTbl, s23CtxMap);
    assert.ok(Math.abs(s23LinkedRead.values[0][0] - 12.8) < 0.08, `Expected ~12.8, got ${s23LinkedRead.values[0][0]}`);

    assert.strictEqual(Xdf.evalMathEquation('IF(X==0xFF; 0; X*0.5)', 0xFF), 0);
    assert.strictEqual(Xdf.evalMathEquation('IF(X==0xFF; 0; X*0.5)', 20), 10);

    const expDemo = HondaRom.buildDemoHondaRomAndXdf();
    const expXdf = Xdf.parseXdf(expDemo.xdfXml);
    assert.strictEqual(expXdf.patches.length, 1);
    assert.strictEqual(expXdf.tables[0].categories.length, 2);
    const expAll = [...expXdf.tables, ...expXdf.flags, ...expXdf.patches];
    const buckets = TuneEngine.categorizeFactoryQuickItems(expAll);
    assert.ok(buckets.limiters.length >= 2);
    assert.ok(buckets.fuelMaps.length >= 1);
    assert.ok(buckets.ignMaps.length >= 1);
    assert.ok(buckets.switches.length >= 3);

    const expOrig = new Uint8Array(expDemo.romBytes);
    const expEdit = new Uint8Array(expDemo.romBytes);
    const s23RevConst = buckets.limiters.find((t) => /Rev Limiter/i.test(t.name));
    const backfirePatch = expXdf.patches[0];
    Cuw.writeTableCell(expEdit, s23RevConst, 0, 0, 11800);
    Cuw.applyPatch(expEdit, backfirePatch, 'apply');
    const chgSummary = TuneEngine.buildFactoryChangeSummary(expOrig, expEdit, expAll);
    assert.strictEqual(chgSummary.totalChangedItems, 2);
    assert.ok(chgSummary.items.some((x) => /Rev Limiter/i.test(x.name) && x.afterText.includes('11800')));
    assert.ok(chgSummary.items.some((x) => /Backfire/i.test(x.name) && x.afterText === 'applied'));
  }

  // Suite 24: Thai 25x21 Moto Demo ROM + TunerPro Heatmap Palette & 3D Surface Colors
  console.log('24. Testing Thai 25x21 Moto Demo ROM, TunerPro Palette & 3D Surface CSS...');
  {
    const thDemo = HondaRom.buildThaiMotoDemoRomAndXdf();
    assert.strictEqual(thDemo.romBytes.length, 262144);
    const thInfo = HondaRom.inspectHondaRom(thDemo.romBytes);
    assert.strictEqual(thInfo.checksumValid, true);

    const thXdf = Xdf.parseXdf(thDemo.xdfXml);
    assert.ok(thXdf.tables.length >= 10); // 6 tables + 4 constants
    assert.ok(thXdf.flags.length >= 8);
    assert.strictEqual(thXdf.patches.length, 1);

    const mainFuel = thXdf.tables.find((t) => t.name.includes('TPS vs RPM Load'));
    const mainIgn = thXdf.tables.find((t) => t.name.includes('Ignition :ไฟ-หลัก'));
    assert.ok(mainFuel && mainFuel.rows === 25 && mainFuel.cols === 21);
    assert.ok(mainIgn && mainIgn.rows === 25 && mainIgn.cols === 21);

    const readFuel = Cuw.readTable(thDemo.romBytes, mainFuel);
    assert.strictEqual(readFuel.values.length, 25);
    assert.strictEqual(readFuel.values[0].length, 21);
    assert.ok(readFuel.min > 0.5 && readFuel.max < 15);
    assert.ok(thXdf.flags.some((f) => f.name.includes('ยกเลิกขาตั้ง')));
    assert.ok(thXdf.flags.some((f) => f.name.includes('O2 SENSOR #1')));

    const tpLow = TuneEngine.valueToHeatmapCss(1, 1, 10, false, 'tunerpro');
    const tpMid = TuneEngine.valueToHeatmapCss(5.5, 1, 10, false, 'tunerpro');
    const tpHigh = TuneEngine.valueToHeatmapCss(10, 1, 10, false, 'tunerpro');
    assert.ok(tpLow.bg.startsWith('rgb(') && tpMid.bg.startsWith('rgb(') && tpHigh.bg.startsWith('rgb('));
    assert.notStrictEqual(tpLow.bg, tpHigh.bg);
    const s3d = TuneEngine.valueTo3dSurfaceCss(5.5, 1, 10);
    assert.ok(s3d.startsWith('hsl('));
  }

  // Suite 25: Fail-Safe ROM Read, Shindengen Lock, ERR Table Guard, Live Trace Axis Override & Offline AI Assistant
  console.log('25. Testing Fail-Safe ROM Read, Shindengen Lock, ERR Cells, Live Trace Axis & AI Tuning Assistant...');
  {
    // 25a. Strict K-Line read block validator: reject truncated & bad checksum (never pad 0xFF)
    const validData = [0x11, 0x22, 0x33, 0x44];
    const goodFrame = [0x02, 8, 0x63, ...validData];
    goodFrame.push(Obd.hondaChecksum(goodFrame));
    const okBlk = FtdiFlasher.validateKlineReadBlock(goodFrame, 4);
    assert.strictEqual(okBlk.ok, true);
    assert.deepStrictEqual(okBlk.data, validData);
    assert.strictEqual(WebKline.validateKlineReadBlock(goodFrame, 4).ok, true);

    const shortBlk = FtdiFlasher.validateKlineReadBlock(goodFrame.slice(0, 5), 4);
    assert.strictEqual(shortBlk.ok, false);
    const badChkFrame = goodFrame.slice();
    badChkFrame[badChkFrame.length - 1] ^= 0xFF;
    assert.strictEqual(FtdiFlasher.validateKlineReadBlock(badChkFrame, 4).ok, false);
    assert.strictEqual(WebKline.validateKlineReadBlock(badChkFrame, 4).ok, false);

    // 25b. Shindengen Lock on readRom & Pre-Flight enforceVendorSupport
    const shindReadFtdi = await FtdiFlasher.ftdiReadRom({ romType: 'shindengen', romSizeKb: 256 });
    assert.strictEqual(shindReadFtdi.ok, false);
    assert.strictEqual(shindReadFtdi.vendorLocked, true);

    const shindWebSess = WebKline.createWebKlineSession({ serialApi: null });
    const shindReadWeb = await shindWebSess.readRom({ romType: 'shindengen', romSizeKb: 256 });
    assert.strictEqual(shindReadWeb.ok, false);
    assert.strictEqual(shindReadWeb.vendorLocked, true);

    const giornoFrame = [0x02, 0x0C, 0x71, 0x00, 0x00, 0x00, 0x01, 0x06, 0xA7, 0x0D, 0x01];
    giornoFrame.push(Obd.hondaChecksum(giornoFrame));
    const giornoDecoded = HondaEcuDb.decodeHondaEcuIdFrame(giornoFrame);
    const giornoRom = new Uint8Array(262144);
    for (let i = 0x100; i < 0x3000; i++) giornoRom[i] = (i * 5 + 1) & 0xFF;
    const giornoEvalLocked = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: giornoDecoded, voltage: 12.6, rpm: 0, speed: 0 },
      romAnalysis: HondaEcuDb.identifyRomFile(giornoRom, '30400-K3MH-T71-TH-01.bin'),
      romBytes: giornoRom,
      options: { enforceVendorSupport: true }
    });
    assert.strictEqual(giornoEvalLocked.canFlash, false);
    assert.strictEqual(giornoEvalLocked.vendorSupport.isShindengen, true);
    assert.strictEqual(giornoEvalLocked.vendorSupport.writeSupported, false);

    // 25c. ERR Cell detection (out-of-bounds & invalid equation) + Flash blocking
    const tinyRom = new Uint8Array(64);
    const badAddrTbl = {
      id: 'oob',
      kind: 'table',
      name: 'Out of Bounds Table',
      address: 60,
      rows: 3,
      cols: 3,
      type: 'u16le',
      scale: 1,
      offset: 0
    };
    const oobRead = Cuw.readTable(tinyRom, badAddrTbl);
    assert.strictEqual(oobRead.hasErrors, true);
    assert.ok(oobRead.errorCount >= 7);
    assert.strictEqual(Number.isNaN(oobRead.values[2][2]), true);
    assert.strictEqual(Cuw.writeTableCell(tinyRom, badAddrTbl, 2, 2, 10), false);

    const divZeroTbl = {
      id: 'div0',
      kind: 'table',
      name: 'Bad Formula Table',
      address: 0,
      rows: 1,
      cols: 1,
      type: 'u8',
      scale: 1,
      offset: 0,
      equation: '100/X'
    };
    const divRead = Cuw.readTable(tinyRom, divZeroTbl);
    assert.strictEqual(divRead.hasErrors, true);
    assert.strictEqual(divRead.errorCount, 1);

    const errAudit = TuneEngine.auditAllTablesForErrors(tinyRom, [badAddrTbl, divZeroTbl]);
    assert.strictEqual(errAudit.hasErrors, true);
    assert.strictEqual(errAudit.errorItems.length, 2);

    const errFlashBlock = HondaEcuDb.evaluatePreFlashSafety({
      liveProbe: { ecuResponded: true, pingOkCount: 3, pingTotal: 3, ecmidConsistent: true, ecuIdDecoded: decodedK58, voltage: 12.7, rpm: 0, speed: 0 },
      romAnalysis: k58Analysis,
      romBytes: k58RomBytes,
      options: { hasTableErrors: true }
    });
    assert.strictEqual(errFlashBlock.canFlash, false);

    // 25d. Live Trace axis override (TPS vs MAP)
    const mapTblDef = {
      id: 'map_fuel',
      kind: 'table',
      name: 'IAP/RPM Fuel',
      rows: 3,
      cols: 3,
      x_unit: '',
      y_unit: 'RPM'
    };
    const mapTblData = {
      xAxis: [20, 60, 100],
      yAxis: [2000, 5000, 8000],
      values: [[1, 2, 3], [2, 3, 4], [3, 4, 5]]
    };
    const posMap = TuneEngine.locateLiveTraceCell(mapTblDef, mapTblData, { rpm: 5000, throttle: 20, map: 98 }, { loadAxisOverride: 'map' });
    const posTps = TuneEngine.locateLiveTraceCell(mapTblDef, mapTblData, { rpm: 5000, throttle: 20, map: 98 }, { loadAxisOverride: 'tps' });
    assert.strictEqual(posMap.col, 2); // MAP=98 -> col 2 (100)
    assert.strictEqual(posTps.col, 0); // TPS=20 -> col 0 (20)

    // 25e. Offline AI Beginner Tuning Assistant: Ignition danger, Rev danger, Spike warning, +/-5% clamped AFR suggestion
    const dangerIgnDef = { id: 'ign_t', kind: 'table', name: 'Ignition :ไฟ-หลัก', rows: 3, cols: 3, decimalpl: 1 };
    const dangerIgnData = {
      values: [
        [15, 16, 17],
        [18, 46, 20], // 46 deg BTDC -> danger + neighbor jump spike!
        [19, 21, 22]
      ],
      errors: [[null, null, null], [null, null, null], [null, null, null]],
      min: 15,
      max: 46
    };
    const aiIgn = TuneEngine.analyzeTableForBeginner(dangerIgnDef, dangerIgnData);
    assert.strictEqual(aiIgn.role, 'ignition');
    assert.ok(aiIgn.dangerCount >= 1);
    assert.strictEqual(aiIgn.cellMarks['1,1'].level, 'danger');

    const aiRevDef = { id: 'rev_t', kind: 'constant', name: 'Limitter #1', rows: 1, cols: 1, decimalpl: 0 };
    const aiRev = TuneEngine.analyzeTableForBeginner(aiRevDef, { values: [[13500]], errors: [[null]], min: 13500, max: 13500 });
    assert.strictEqual(aiRev.role, 'rev_limit');
    assert.ok(aiRev.dangerCount >= 1);

    // Fuel suggestion strictly clamped to +/-5% even with huge AFR deviation (e.g. AFR 18.0 vs Target 13.0)
    const aiFuelRom = new Uint8Array(stockRom);
    const aiFuelTblData = Cuw.readTable(aiFuelRom, fuelTbl);
    const aiSess = TuneEngine.createAutotuneSession(fuelTbl, 13.0, 0.50);
    for (let s = 0; s < 4; s++) {
      TuneEngine.recordAutotuneSample(aiSess, { matched: true, row: 1, col: 1 }, { rpm: 4000, throttle: 40, coolant: 85, afr: 18.0 });
    }
    const aiFuelRes = TuneEngine.analyzeTableForBeginner(fuelTbl, aiFuelTblData, { autotuneSession: aiSess, maxPctStep: 5, minSamples: 3 });
    assert.strictEqual(aiFuelRes.suggestions.length, 1);
    assert.ok(Math.abs(aiFuelRes.suggestions[0].pctDelta) <= 5.0, 'AI fuel suggestion MUST be strictly clamped within +/-5%');
    const beforeAiVal = aiFuelTblData.values[1][1];
    const applyAi = TuneEngine.applyAiFuelSuggestions(aiFuelRom, fuelTbl, aiFuelRes.suggestions, null, 5);
    assert.strictEqual(applyAi.ok, true);
    const afterAiVal = Cuw.readTable(aiFuelRom, fuelTbl).values[1][1];
    assert.ok(afterAiVal > beforeAiVal && afterAiVal <= beforeAiVal * 1.055);

    // 25f. AI Symptom Presets (low_bog, exhaust_filter) on 25x21 Thai Fuel Map
    const thDemo2 = HondaRom.buildThaiMotoDemoRomAndXdf();
    const thXdf2 = Xdf.parseXdf(thDemo2.xdfXml);
    const thFuel2 = thXdf2.tables.find((t) => t.name.includes('TPS vs RPM Load'));
    const thFuelWork = new Uint8Array(thDemo2.romBytes);
    const thFuelRead = Cuw.readTable(thFuelWork, thFuel2);
    assert.strictEqual(TuneEngine.AI_SYMPTOM_PRESETS.length, 6);
    const symLow = TuneEngine.buildAiSymptomRecommendation(thFuel2, thFuelRead, 'low_bog');
    assert.strictEqual(symLow.ok, true);
    assert.ok(symLow.cellCount >= 10);
    assert.strictEqual(symLow.suggestions[0].pctDelta, 3.0);
    const sampleCell = symLow.suggestions[0];
    const symApply = TuneEngine.applyAiSymptomSuggestions(thFuelWork, thFuel2, symLow.suggestions);
    assert.strictEqual(symApply.ok, true);
    assert.strictEqual(symApply.updatedCells, symLow.cellCount);
    const afterSym = Cuw.readTable(thFuelWork, thFuel2).values[sampleCell.row][sampleCell.col];
    assert.ok(afterSym > sampleCell.currentVal && afterSym <= sampleCell.currentVal * 1.05);
  }

  // Suite 26: Admin HWID Key Generator (Ed25519) & Broadcast Announcements Targeting
  console.log('26. Testing Admin HWID Keygen (Ed25519) & Broadcast Announcements...');
  {
    const os = require('os');
    const fs = require('fs');
    const path = require('path');
    const AdminExtras = require('../src/server/adminExtras');
    const LicenseCrypto = require('../src/core/licenseCrypto');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnd-admin-extras-'));
    try {
      const kp = LicenseCrypto.generateKeyPairPem();
      const privFile = path.join(tmpDir, 'license-private.pem');
      fs.writeFileSync(privFile, kp.privateKeyPem, 'utf8');

      const extras = AdminExtras.createAdminExtras({
        privateKeyPath: privFile,
        keysHistoryPath: path.join(tmpDir, 'hwid-keys.json'),
        announcementsPath: path.join(tmpDir, 'announcements.json')
      });

      assert.strictEqual(extras.isPrivateKeyReady(), true);

      // Monthly HWID key
      const mRes = extras.generateHwidKey({
        hwid: 'PND-9729-4012-341D-CEB0',
        customer: 'ช่างเอก บางใหญ่',
        plan: 'months',
        months: 3,
        note: 'โอนแล้ว',
        createdBy: 'admin'
      });
      assert.strictEqual(mRes.ok, true);
      assert.strictEqual(mRes.record.isLifetime, false);
      assert.strictEqual(mRes.record.months, 3);
      const mVerify = LicenseCrypto.verifyLicenseKey(mRes.record.key, 'PND-9729-4012-341D-CEB0', {
        publicKeyPem: kp.publicKeyPem
      });
      assert.strictEqual(mVerify.valid, true);
      assert.strictEqual(mVerify.isLifetime, false);

      // Wrong HWID must fail verification
      const wrongVerify = LicenseCrypto.verifyLicenseKey(mRes.record.key, 'PND-1111-2222-3333-4444', {
        publicKeyPem: kp.publicKeyPem
      });
      assert.strictEqual(wrongVerify.valid, false);

      // Lifetime HWID key
      const lRes = extras.generateHwidKey({
        hwid: 'pnd-aaaa-bbbb-cccc-dddd',
        customer: 'ร้านทดสอบ',
        plan: 'lifetime',
        createdBy: 'admin'
      });
      assert.strictEqual(lRes.ok, true);
      assert.strictEqual(lRes.record.isLifetime, true);
      const lVerify = LicenseCrypto.verifyLicenseKey(lRes.record.key, 'PND-AAAA-BBBB-CCCC-DDDD', {
        publicKeyPem: kp.publicKeyPem
      });
      assert.strictEqual(lVerify.valid, true);
      assert.strictEqual(lVerify.isLifetime, true);

      assert.strictEqual(extras.listHwidKeys().keys.length, 2);
      assert.strictEqual(extras.deleteHwidKey(lRes.record.id).ok, true);
      assert.strictEqual(extras.listHwidKeys().keys.length, 1);

      // Announcements targeting: all, web, desktop, user, hwid
      const aAll = extras.createAnnouncement({ title: 'อัปเดตใหม่', message: 'v1.3.1 ออกแล้ว', level: 'info', targetType: 'all', expiresHours: 24 });
      const aDesk = extras.createAnnouncement({ title: 'เฉพาะ Desktop', message: 'รีสตาร์ทแอป', level: 'urgent', targetType: 'desktop', linkUrl: 'https://example.com/dl' });
      const aWeb = extras.createAnnouncement({ title: 'เฉพาะ Web', message: 'รีเฟรชหน้า', level: 'important', targetType: 'web' });
      const aUser = extras.createAnnouncement({ title: 'ถึง shop_ek', message: 'ใกล้หมดอายุ', level: 'important', targetType: 'user', targetValue: 'shop_ek' });
      const aHwid = extras.createAnnouncement({ title: 'ถึงเครื่องเฉพาะ', message: 'คีย์ต่ออายุพร้อมแล้ว', level: 'urgent', targetType: 'hwid', targetValue: 'PND-9729-4012-341D-CEB0' });
      assert.ok(aAll.ok && aDesk.ok && aWeb.ok && aUser.ok && aHwid.ok);

      const deskMatch = extras.getActiveAnnouncementsForClient({ platform: 'desktop', hwid: 'PND-9729-4012-341D-CEB0' });
      assert.strictEqual(deskMatch.announcements.length, 3); // all + desktop + hwid

      const deskOther = extras.getActiveAnnouncementsForClient({ platform: 'desktop', hwid: 'PND-0000-0000-0000-0000' });
      assert.strictEqual(deskOther.announcements.length, 2); // all + desktop

      const webUserMatch = extras.getActiveAnnouncementsForClient({ platform: 'web', username: 'shop_ek' });
      assert.strictEqual(webUserMatch.announcements.length, 3); // all + web + user

      // Toggle off & delete
      assert.strictEqual(extras.toggleAnnouncement(aDesk.announcement.id, false).ok, true);
      const deskAfterOff = extras.getActiveAnnouncementsForClient({ platform: 'desktop', hwid: 'PND-0000-0000-0000-0000' });
      assert.strictEqual(deskAfterOff.announcements.length, 1);
      assert.strictEqual(extras.deleteAnnouncement(aAll.announcement.id).ok, true);
      assert.strictEqual(extras.listAnnouncements().announcements.length, 4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  // Suite 27: Unified Single-Cable Hub (attachPort/detachPortKeepOpen/findRememberedPort), Strict Web Keihin Read & Stock Comparison
  console.log('27. Testing Unified Serial Port Sharing, Strict Web ROM Checksum & Stock vs Tuned Compare...');
  {
    // 27a. Stock vs Tuned comparison
    const demo27 = HondaRom.buildDemoHondaRomAndXdf();
    const xdf27 = Xdf.parseXdf(demo27.xdfXml);
    const items27 = [...xdf27.tables, ...xdf27.flags, ...xdf27.patches];
    const stock27 = new Uint8Array(demo27.romBytes);

    const noStockCmp = TuneEngine.compareReadRomAgainstStock(stock27, null, items27);
    assert.strictEqual(noStockCmp.verdict, 'no_stock');

    const sizeMisCmp = TuneEngine.compareReadRomAgainstStock(stock27, new Uint8Array(1024), items27);
    assert.strictEqual(sizeMisCmp.verdict, 'size_mismatch');

    const exactCmp = TuneEngine.compareReadRomAgainstStock(stock27, new Uint8Array(stock27), items27);
    assert.strictEqual(exactCmp.verdict, 'stock');
    assert.strictEqual(exactCmp.isStockIdentical, true);
    assert.strictEqual(exactCmp.diffBytesCount, 0);

    const tuned27 = new Uint8Array(stock27);
    const revItem27 = items27.find((t) => /Rev Limiter/i.test(t.name));
    assert.ok(revItem27);
    Cuw.writeTableCell(tuned27, revItem27, 0, 0, 11700);
    const tunedCmp = TuneEngine.compareReadRomAgainstStock(tuned27, stock27, items27);
    assert.strictEqual(tunedCmp.verdict, 'tuned');
    assert.strictEqual(tunedCmp.isStockIdentical, false);
    assert.ok(tunedCmp.diffBytesCount > 0);
    assert.ok(tunedCmp.changedItems.some((it) => /Rev Limiter/i.test(it.name)));

    // 27b. WebKlineFlasher attachPort + detachPortKeepOpen (must NOT close port) + findRememberedPort
    let portCloseCalled = false;
    let readerCancelled = false;
    const mockOpenPort = {
      getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
      readable: {
        getReader: () => ({
          read: () => new Promise((resolve) => setTimeout(() => resolve({ value: undefined, done: true }), 40)),
          cancel: async () => { readerCancelled = true; },
          releaseLock: () => {}
        })
      },
      writable: {
        getWriter: () => ({
          write: async () => {},
          releaseLock: () => {}
        })
      },
      close: async () => { portCloseCalled = true; }
    };
    const mockSerialApi = {
      requestPort: async () => mockOpenPort,
      getPorts: async () => [mockOpenPort]
    };
    const wk27 = WebKline.createWebKlineSession({ serialApi: mockSerialApi });
    const found27 = await wk27.findRememberedPort({ usbVendorId: 0x0403, usbProductId: 0x6001 });
    assert.strictEqual(found27, mockOpenPort);

    const att27 = await wk27.attachPort(mockOpenPort, { alreadyOpen: true });
    assert.strictEqual(att27.ok, true);
    assert.strictEqual(att27.reused, true);
    assert.strictEqual(wk27.isConnected(), true);
    await wk27.detachPortKeepOpen();
    assert.strictEqual(readerCancelled, true);
    assert.strictEqual(portCloseCalled, false, 'detachPortKeepOpen must NEVER close the shared SerialPort');
    assert.strictEqual(wk27.isConnected(), false);

    // 27c. UI elements present for Topbar status/Hz, Web Beta badge & Stock compare card
    const html27 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html27.includes('id="connStatusPill"'));
    assert.ok(html27.includes('id="connRateBadge"'));
    assert.ok(html27.includes('id="wizWebBetaBadge"'));
    assert.ok(html27.includes('id="wizStockCompareCard"'));
  }

  // Suite 28: Strict Honda K-Line ECM ID Protocol, ecm_database.json Audit, Pure decodeEcmId & Exact matchModel
  console.log('28. Testing ecm_database.json (111 models), Pure decodeEcmId, Exact matchModel & Multi-Candidate Picker...');
  {
    const Fixtures = require('./fixtures/ecm_id_fixtures');

    // 28a-0. VERIFIED REAL HARDWARE CAPTURE: Honda PCX 160 K1ZP-T71 (15-byte response, Offset 4..8!)
    {
      const cap = Fixtures.REAL_PCX160_K1ZP_T71_CAPTURE;
      const decReal = Obd.decodeHondaKlineEcuId(cap.txWithRxEcho);
      assert.strictEqual(decReal.valid, true);
      assert.strictEqual(decReal.checksumOk, true);
      assert.strictEqual(decReal.expectedChecksum, cap.expectedChecksum);
      assert.strictEqual(decReal.actualChecksum, cap.expectedChecksum);
      assert.strictEqual(decReal.frameOffsetStart, cap.expectedOffsetStart);
      assert.strictEqual(decReal.frameOffsetEnd, cap.expectedOffsetEnd);
      assert.strictEqual(decReal.ecmidHex, cap.expectedHex);
      assert.strictEqual(decReal.ecmidCompact, cap.expectedCompact);

      const pureReal = HondaEcuDb.decodeEcmId(decReal.ecmidBytes);
      assert.strictEqual(pureReal.valid, true);
      assert.strictEqual(pureReal.partCode, cap.expectedPartCode);
      assert.strictEqual(pureReal.boxCode, cap.expectedManufacturer);
      assert.strictEqual(pureReal.matched, true);
      assert.strictEqual(pureReal.candidates.length, 1);

      const matchReal = HondaEcuDb.matchModel(decReal.ecmidBytes);
      assert.strictEqual(matchReal.matched, true);
      assert.strictEqual(matchReal.displayModel, cap.expectedModel);
      assert.strictEqual(matchReal.displayPartCode, cap.expectedPartCode);
      assert.strictEqual(matchReal.displayVendor, cap.expectedManufacturer);
      assert.strictEqual(matchReal.expectedRomKb, cap.expectedRomKb);
    }

    // 28a. All 3 required single-match vectors (Giorno+ K3MH-T71, Giorno+ K3MF-T01, PCX 160 K1ZT-TC2)
    for (const tc of Fixtures.VALID_SINGLE_CASES) {
      const rxWithEcho = Fixtures.buildValidKlineEcuIdFrame(tc.bytes5, { includeTxEcho: true });
      const decFrame = Obd.decodeHondaKlineEcuId(rxWithEcho);
      assert.strictEqual(decFrame.valid, true, `Frame decode failed for ${tc.name}`);
      assert.strictEqual(decFrame.checksumOk, true);
      assert.strictEqual(decFrame.frameOffsetStart, 6);
      assert.strictEqual(decFrame.frameOffsetEnd, 10);
      assert.strictEqual(decFrame.ecmidHex, tc.expectedHex);

      const pure = HondaEcuDb.decodeEcmId(decFrame.ecmidBytes);
      assert.strictEqual(pure.valid, true);
      assert.strictEqual(pure.hex, tc.expectedHex);
      assert.strictEqual(pure.partCode, tc.expectedPartCode);
      assert.strictEqual(pure.boxCode, tc.expectedManufacturer);
      assert.strictEqual(pure.matched, true);
      assert.strictEqual(pure.ambiguous, false);
      assert.strictEqual(pure.candidates.length, 1);

      const m = HondaEcuDb.matchModel(tc.ecm_id);
      assert.strictEqual(m.matched, true);
      assert.strictEqual(m.candidates.length, 1);
      assert.strictEqual(m.displayModel, tc.expectedModel);
      assert.strictEqual(m.displayPartCode, tc.expectedPartCode);
      assert.strictEqual(m.displayVendor, tc.expectedManufacturer);
    }

    // 28b. Required multi-candidate shared ECM ID vectors (0102B90D01 same-model & 0101880D01 cross-model)
    for (const sc of Fixtures.SHARED_MULTI_CASES) {
      const rxFrame = Fixtures.buildValidKlineEcuIdFrame(sc.bytes5, { includeTxEcho: true });
      const decFrame = Obd.decodeHondaKlineEcuId(rxFrame);
      assert.strictEqual(decFrame.valid, true);
      assert.strictEqual(decFrame.ecmidHex, sc.expectedHex);

      const m = HondaEcuDb.matchModel(sc.ecm_id);
      assert.strictEqual(m.matched, true);
      assert.strictEqual(m.ambiguous, true);
      assert.strictEqual(m.candidates.length, sc.expectedCount, `${sc.name}: must return all ${sc.expectedCount} candidates`);
      const gotParts = m.candidates.map((c) => c.part_code);
      for (const p of sc.expectedPartCodes) {
        assert.ok(gotParts.includes(p), `Missing expected candidate part_code ${p} for ${sc.ecm_id}`);
      }
      const gotModels = m.candidates.map((c) => c.model);
      for (const mdl of sc.expectedModels) {
        assert.ok(gotModels.includes(mdl), `Missing expected candidate model ${mdl} for ${sc.ecm_id}`);
      }
    }

    // 28c. K58-888 (WAVE 110i 2019-2020) is NOT in DB -> MUST return "ไม่พบในฐานข้อมูล", NEVER guess K58-TC2!
    const k58888Short = HondaEcuDb.matchModel(Fixtures.NOT_IN_DB_CASES.missingPartCode);
    assert.strictEqual(k58888Short.matched, false);
    assert.strictEqual(k58888Short.candidates.length, 0);
    assert.strictEqual(k58888Short.displayModel, 'ไม่พบในฐานข้อมูล');
    assert.strictEqual(k58888Short.displayPartCode, '—');

    const k58888Full = HondaEcuDb.matchModel(Fixtures.NOT_IN_DB_CASES.missingFullPartCode);
    assert.strictEqual(k58888Full.matched, false);
    assert.strictEqual(k58888Full.displayModel, 'ไม่พบในฐานข้อมูล');

    // Unknown valid 5-byte ECM ID -> keep raw 5-byte hex, display "ไม่พบในฐานข้อมูล"
    const pureUnknown = HondaEcuDb.decodeEcmId(Fixtures.NOT_IN_DB_CASES.unknownEcmBytes5);
    assert.strictEqual(pureUnknown.valid, true);
    assert.strictEqual(pureUnknown.hex, Fixtures.NOT_IN_DB_CASES.unknownEcmHex);
    assert.strictEqual(pureUnknown.matched, false);
    assert.strictEqual(pureUnknown.partCode, null);
    assert.strictEqual(pureUnknown.boxCode, null);
    assert.strictEqual(HondaEcuDb.matchModel(Fixtures.NOT_IN_DB_CASES.unknownEcmBytes5).displayModel, 'ไม่พบในฐานข้อมูล');

    // 28d. Protocol error cases: bad checksum, truncated length, empty/no response, negative response 0x7F
    const decBadChk = Obd.decodeHondaKlineEcuId(Fixtures.ERROR_FRAMES.badChecksum);
    assert.strictEqual(decBadChk.valid, false);
    assert.strictEqual(decBadChk.checksumOk, false);
    assert.strictEqual(decBadChk.errorCode, 'bad_checksum');
    assert.notStrictEqual(decBadChk.expectedChecksum, decBadChk.actualChecksum);

    const decTrunc = Obd.decodeHondaKlineEcuId(Fixtures.ERROR_FRAMES.truncated);
    assert.strictEqual(decTrunc.valid, false);
    assert.strictEqual(decTrunc.errorCode, 'incomplete_frame');

    const decEmpty = Obd.decodeHondaKlineEcuId(Fixtures.ERROR_FRAMES.empty);
    assert.strictEqual(decEmpty.valid, false);
    assert.strictEqual(decEmpty.errorCode, 'no_response');

    const decNeg = Obd.decodeHondaKlineEcuId(Fixtures.ERROR_FRAMES.negativeResponse);
    assert.strictEqual(decNeg.valid, false);
    assert.strictEqual(decNeg.errorCode, 'negative_response');

    // Blank all-00 / all-FF / wrong byte length rejected
    assert.strictEqual(HondaEcuDb.decodeEcmId([0, 0, 0, 0, 0]).valid, false);
    assert.strictEqual(HondaEcuDb.decodeEcmId([0xFF, 0xFF, 0xFF, 0xFF, 0xFF]).valid, false);
    assert.strictEqual(HondaEcuDb.decodeEcmId([0x01, 0x02, 0x03, 0x04]).valid, false);

    // 28e. ecm_database.json load audit: 111 rows, all ecm_id 10 hex starting with "01", 7 shared ecm_ids
    const audit = HondaEcuDb.CATALOG_INTEGRITY_REPORT;
    assert.strictEqual(audit.ok, true, `Catalog errors: ${audit.errors.join('; ')}`);
    assert.strictEqual(audit.totalRows, 111);
    assert.strictEqual(audit.uniquePartCodes, 111);
    assert.strictEqual(audit.sharedEcmids.length, 7);

    // Validator MUST flag an anomaly if an ecm_id does not start with "01"
    const badAudit = HondaEcuDb.validateCatalogIntegrity({
      count: 1,
      ecus: [{ model: 'Test', part_code: 'K99-T01', ecm_id: '0201020304', ecm_bytes: '02 01 02 03 04', manufacturer: 'KEIHIN', rom_kb: 64, years: '2025' }]
    });
    assert.strictEqual(badAudit.ok, false);
    assert.ok(badAudit.errors.some((e) => e.includes('starting with 01')));

    // 28f. UI status badges, multi-candidate picker & collapsible Debug panel elements exist
    const html28 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html28.includes('id="rrModelStatusBadge"'));
    assert.ok(html28.includes('id="rrEcmidStatusBadge"'));
    assert.ok(html28.includes('id="wizCandidatePickerBox"'));
    assert.ok(html28.includes('ECM ID นี้ใช้ร่วมกันหลายรุ่น ต้องยืนยันจากรหัสบนกล่อง'));
    assert.ok(html28.includes('id="wizEcmDebugToggleBtn"'));
    assert.ok(html28.includes('id="wizEcmDebugPanel"'));
  }

  // Suite 29: Authentic HondaECU Keihin 2-Part Security Access, Auto-Retry Block Read, Corrupt Checksum Rejection & Shindengen Stock UI
  console.log('29. Testing HondaECU 2-Part 0x27 Security Handshake, Auto-Retry ROM Read & Local Bridge / Shindengen Stock UI...');
  {
    // 29a. Exact HondaECU 2-part Security Access frames ("HelloHo" + "wAreYou")
    const secFrames = WebKline.buildKeihinSecurityFrames('HelloHowAreYou');
    assert.strictEqual(secFrames.length, 2);
    assert.deepStrictEqual(
      secFrames[0].frame,
      [0x27, 0x0B, 0xE0, 0x48, 0x65, 0x6C, 0x6C, 0x6F, 0x48, 0x6F, 0x43],
      'Part 1 ("HelloHo") must match authentic HondaECU 0x27 frame'
    );
    assert.deepStrictEqual(
      secFrames[1].frame,
      [0x27, 0x0B, 0xE0, 0x77, 0x41, 0x72, 0x65, 0x59, 0x6F, 0x75, 0x22],
      'Part 2 ("wAreYou") must match authentic HondaECU 0x27 frame'
    );
    for (const sf of secFrames) {
      const expectedChk = Obd.hondaChecksum(sf.frame.slice(0, -1));
      assert.strictEqual(sf.frame[sf.frame.length - 1], expectedChk);
    }

    // 29b. Read block frame builders (keihin_82 & keihin_72_23)
    const f82 = WebKline.buildKeihinReadBlockFrame('keihin_82', 0x00001200, 128);
    assert.strictEqual(f82[0], 0x82);
    assert.strictEqual(f82[1], 10);
    assert.strictEqual(f82[2], 0x82);
    assert.strictEqual(f82[3], 0x00);
    assert.strictEqual(f82[f82.length - 1], Obd.hondaChecksum(f82.slice(0, -1)));

    const f72 = WebKline.buildKeihinReadBlockFrame('keihin_72_23', 0x001200, 128);
    assert.strictEqual(f72[0], 0x72);
    assert.strictEqual(f72[1], 8);
    assert.strictEqual(f72[2], 0x23);
    assert.strictEqual(f72[f72.length - 1], Obd.hondaChecksum(f72.slice(0, -1)));

    // 29c. End-to-end mock Web Serial readRom() with 2-part 0x27 handshake + Keihin 0x82 reply + injected checksum glitch recovery!
    const mockRom48k = new Uint8Array(48 * 1024);
    for (let i = 0; i < mockRom48k.length; i++) {
      mockRom48k[i] = ((i * 37) + 19) & 0xFF;
    }
    HondaRom.fixHondaChecksum(mockRom48k);
    assert.strictEqual(HondaRom.inspectHondaRom(mockRom48k).checksumValid, true);

    function createMockKeihinPort(romData, { injectBadChecksumOnceAt = -1 } = {}) {
      let pendingChunks = [];
      let waiter = null;
      let closed = false;
      let glitchInjected = false;
      const seenTx = [];

      function pushRx(bytes) {
        const u8 = Uint8Array.from(bytes);
        if (waiter) {
          const resolve = waiter;
          waiter = null;
          resolve({ value: u8, done: false });
        } else {
          pendingChunks.push(u8);
        }
      }

      return {
        seenTx,
        getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
        setSignals: async () => {},
        open: async () => {},
        close: async () => { closed = true; },
        readable: {
          getReader: () => ({
            read: () => {
              if (pendingChunks.length) {
                return Promise.resolve({ value: pendingChunks.shift(), done: false });
              }
              if (closed) return Promise.resolve({ value: undefined, done: true });
              return new Promise((resolve) => { waiter = resolve; });
            },
            cancel: async () => {
              closed = true;
              if (waiter) {
                const r = waiter;
                waiter = null;
                r({ value: undefined, done: true });
              }
            },
            releaseLock: () => {}
          })
        },
        writable: {
          getWriter: () => ({
            write: async (txArr) => {
              const tx = Array.from(txArr);
              seenTx.push(tx);
              // Echo TX first (half-duplex K-Line)
              let reply = [];
              if (tx[0] === 0x72 && tx[2] === 0x00 && tx[3] === 0xF0) {
                // Positive ACK for Honda K-Line INIT
                reply = [0x02, 0x04, 0x00, 0xFA];
              } else if (tx[0] === 0x27 && tx[2] === 0xE0) {
                // Positive ACK for 2-part Security Access
                const body = [0x02, 0x05, 0x27, 0x01];
                body.push(Obd.hondaChecksum(body));
                reply = body;
              } else if (tx[0] === 0x82 && tx[2] === 0x82 && tx[3] === 0x00) {
                const addr = ((tx[4] << 24) | (tx[5] << 16) | (tx[6] << 8) | tx[7]) >>> 0;
                const reqLen = tx[8];
                const slice = Array.from(romData.slice(addr, addr + reqLen));
                const body = [0x02, reqLen + 5, 0x82, 0x00, ...slice];
                let chk = Obd.hondaChecksum(body);
                if (addr === injectBadChecksumOnceAt && !glitchInjected) {
                  glitchInjected = true;
                  chk ^= 0xFF; // Corrupt checksum once to test auto-retry recovery!
                }
                body.push(chk);
                reply = body;
              }
              pushRx([...tx, ...reply]);
            },
            releaseLock: () => {}
          })
        }
      };
    }

    const mockPortOk = createMockKeihinPort(mockRom48k, { injectBadChecksumOnceAt: 240 });
    const sess29 = WebKline.createWebKlineSession({
      serialApi: { requestPort: async () => mockPortOk, getPorts: async () => [mockPortOk] }
    });
    await sess29.attachPort(mockPortOk, { alreadyOpen: true });
    const dumpRes = await sess29.readRom({
      romType: 'keihin',
      romSizeKb: 48,
      chunkSize: 240,
      maxBlockRetries: 3
    });
    await sess29.detachPortKeepOpen();

    assert.strictEqual(dumpRes.ok, true, `Expected mock Keihin readRom to succeed: ${dumpRes.error || ''}`);
    assert.strictEqual(dumpRes.readMode, 'keihin_82');
    assert.strictEqual(dumpRes.retries, 1, 'Must have recovered from injected checksum glitch in exactly 1 retry');
    assert.strictEqual(dumpRes.sizeBytes, mockRom48k.length);
    assert.deepStrictEqual(Array.from(dumpRes.bytes), Array.from(mockRom48k), 'Dumped ROM must match source byte-for-byte');
    // Verify K-Line INIT wake check + 2-part Security Access frames were sent in exact order
    assert.deepStrictEqual(mockPortOk.seenTx[0], Obd.HONDA_KLINE_FRAMES.INIT);
    assert.deepStrictEqual(mockPortOk.seenTx[1], secFrames[0].frame);
    assert.deepStrictEqual(mockPortOk.seenTx[2], secFrames[1].frame);

    // 29d. Corrupt final ROM checksum MUST be rejected (never return corrupt file)
    const badRom48k = new Uint8Array(mockRom48k);
    badRom48k[100] ^= 0x55; // Breaks Honda 8-bit ROM checksum
    assert.strictEqual(HondaRom.inspectHondaRom(badRom48k).checksumValid, false);
    const mockPortBad = createMockKeihinPort(badRom48k);
    const sessBad = WebKline.createWebKlineSession({
      serialApi: { requestPort: async () => mockPortBad, getPorts: async () => [mockPortBad] }
    });
    await sessBad.attachPort(mockPortBad, { alreadyOpen: true });
    const badRes = await sessBad.readRom({ romType: 'keihin', romSizeKb: 48, chunkSize: 240 });
    await sessBad.detachPortKeepOpen();
    assert.strictEqual(badRes.ok, false);
    assert.strictEqual(badRes.corrupt, true);

    // 29e. UI & Server Bridge wiring present
    const html29 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html29.includes('id="rrWebReadEngineSelect"'));
    assert.ok(html29.includes('id="rrWebBridgeRefreshBtn"'));
    assert.ok(html29.includes('id="wizShindengenLoadStockBtn"'));
    assert.ok(html29.includes('id="wizReadShindengenLoadBtn"'));
    assert.ok(html29.includes('id="rrAutoUploadLibChk"'));
    assert.ok(html29.includes('id="rrUploadLibBtn"'));
    const srv29 = fs.readFileSync(path.resolve(__dirname, '../server.js'), 'utf8');
    assert.ok(srv29.includes('/api/ecu/hondaecu/status'));
    assert.ok(srv29.includes('/api/ecu/hondaecu/read'));
  }

  // Suite 30: Shindengen Pro Virtual Read (VR) & Strict Model Size Enforcement in ECM Library (PCX 160 K1ZP-T71 384 KB)
  console.log('30. Testing Shindengen Virtual Read (VR) Inline Upload, Strict 384KB Size Guard & UI...');
  {
    const vrTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnd-vr-lib-'));
    try {
      const vrLib = EcmLibrary.createEcmLibrary({ libraryDir: vrTmpDir });

      // 30a. Wrong file size (64 KB instead of 384 KB for PCX 160 K1ZP-T71) MUST be rejected when enforceExpectedSize=true
      const wrongSizeBuf = new Uint8Array(64 * 1024);
      for (let i = 0; i < wrongSizeBuf.length; i++) wrongSizeBuf[i] = (i * 11 + 3) & 0xFF;
      const rejWrong = vrLib.uploadLibraryFile({
        ecmidCompact: '0105040D01',
        partCode: 'K1ZP-T71',
        kind: 'bin',
        fileName: 'wrong_64kb.bin',
        bytes: Array.from(wrongSizeBuf),
        enforceExpectedSize: true
      });
      assert.strictEqual(rejWrong.ok, false);
      assert.strictEqual(rejWrong.sizeMismatch, true);
      assert.strictEqual(rejWrong.expectedBytes, 384 * 1024);

      // 30b. Blank all-0xFF 384 KB file MUST be rejected
      const blank384 = new Uint8Array(384 * 1024);
      blank384.fill(0xFF);
      const rejBlank = vrLib.uploadLibraryFile({
        ecmidCompact: '0105040D01',
        partCode: 'K1ZP-T71',
        kind: 'bin',
        fileName: 'blank_384kb.bin',
        bytes: Array.from(blank384),
        enforceExpectedSize: true
      });
      assert.strictEqual(rejBlank.ok, false);

      // 30c. Valid 384 KB Stock .bin for PCX 160 K1ZP-T71 (0105040D01) succeeds & becomes immediately readable via Virtual Read!
      const validPcx384 = new Uint8Array(384 * 1024);
      for (let i = 0; i < validPcx384.length; i++) validPcx384[i] = ((i * 29) + 7) & 0xFF;
      const okUp = vrLib.uploadLibraryFile({
        ecmidCompact: '0105040D01',
        partCode: 'K1ZP-T71',
        kind: 'bin',
        fileName: '30400-K1ZP-T71-TH-01.bin',
        bytes: Array.from(validPcx384),
        enforceExpectedSize: true
      });
      assert.strictEqual(okUp.ok, true);
      assert.strictEqual(okUp.entry.partCode, 'K1ZP-T71');
      assert.strictEqual(okUp.entry.hasBin, true);
      assert.strictEqual(okUp.entry.sizeKb, 384);

      const vrRead = vrLib.readLibraryFile(okUp.entry.binFile, { asText: false });
      assert.strictEqual(vrRead.ok, true);
      assert.strictEqual(vrRead.sizeBytes, 384 * 1024);
      assert.strictEqual(vrRead.bytes[0], validPcx384[0]);
      assert.strictEqual(vrRead.bytes[384 * 1024 - 1], validPcx384[384 * 1024 - 1]);
    } finally {
      fs.rmSync(vrTmpDir, { recursive: true, force: true });
    }

    // 30d. Virtual Read inline stock registration UI elements exist
    const html30 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html30.includes('id="wizVrMissingCard"'));
    assert.ok(html30.includes('id="wizVrBinInput"'));
    assert.ok(html30.includes('id="wizVrXdfInput"'));
    assert.ok(html30.includes('id="wizVrSizeCheckLine"'));
    assert.ok(html30.includes('id="wizVrSubmitBtn"'));
  }

  // Suite 31: Strictly Read-Only K-Line Service Scanner Safety & Classification
  console.log('31. Testing Read-Only K-Line Service Scanner (Zero Write/Erase SIDs + ACK/NRC/EMPTY)...');
  {
    const probes = WebKline.buildReadOnlyKlineScanProbes();
    assert.ok(Array.isArray(probes) && probes.length >= 30, 'Expected >= 30 read-only K-Line probes');

    // SAFETY INVARIANT: ZERO destructive/write/erase/flash SIDs allowed anywhere in scanner!
    const FORBIDDEN_WRITE_SIDS = new Set([0x2E, 0x31, 0x34, 0x36, 0x37, 0x3D, 0x60]);
    for (const p of probes) {
      assert.ok(Array.isArray(p.frame) && p.frame.length >= 4, `Malformed probe ${p.name}`);
      const sid = p.frame[2];
      assert.strictEqual(FORBIDDEN_WRITE_SIDS.has(sid), false, `FORBIDDEN write/erase SID 0x${sid.toString(16)} found in ${p.name}`);
      const expChk = Obd.hondaChecksum(p.frame.slice(0, -1));
      assert.strictEqual(p.frame[p.frame.length - 1], expChk, `Invalid Honda checksum on probe ${p.name}`);
    }

    // Mock PCX 160 K1ZP-T71 responses: ACK on 71 00 (real capture) & 71 11, NRC 7F on 10 03, EMPTY on everything else
    let pending31 = [];
    let waiter31 = null;
    let closed31 = false;
    function push31(bytes) {
      const u8 = Uint8Array.from(bytes);
      if (waiter31) {
        const r = waiter31;
        waiter31 = null;
        r({ value: u8, done: false });
      } else {
        pending31.push(u8);
      }
    }
    const mockScanPort = {
      getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
      setSignals: async () => {},
      open: async () => {},
      close: async () => { closed31 = true; },
      readable: {
        getReader: () => ({
          read: () => {
            if (pending31.length) return Promise.resolve({ value: pending31.shift(), done: false });
            if (closed31) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve) => { waiter31 = resolve; });
          },
          cancel: async () => {
            closed31 = true;
            if (waiter31) {
              const r = waiter31;
              waiter31 = null;
              r({ value: undefined, done: true });
            }
          },
          releaseLock: () => {}
        })
      },
      writable: {
        getWriter: () => ({
          write: async (txArr) => {
            const tx = Array.from(txArr);
            let reply = [];
            if (tx[0] === 0x72 && tx[2] === 0x00 && tx[3] === 0xF0) {
              reply = [0x02, 0x04, 0x00, 0xFA];
            } else if (tx[0] === 0x72 && tx[2] === 0x71 && tx[3] === 0x00) {
              reply = [0x02, 0x0F, 0x71, 0x00, 0x01, 0x05, 0x04, 0x0D, 0x01, 0xEE, 0x00, 0x00, 0x00, 0x00, 0x78];
            } else if (tx[0] === 0x72 && tx[2] === 0x71 && tx[3] === 0x11) {
              reply = [0x02, 0x19, 0x71, 0x11, 0x00, 0x00, 0x1A, 0x00, 0x22, 0x80, 0x7A, 0x4C, 0x91, 0x63, 0xFF, 0xFF, 0x81, 0x00, 0x00, 0x00, 0x58, 0x52, 0x27, 0x6D, 0x30];
            } else if (tx[0] === 0x72 && tx[2] === 0x10 && tx[3] === 0x03) {
              const nrc = [0x02, 0x06, 0x7F, 0x10, 0x11];
              nrc.push(Obd.hondaChecksum(nrc));
              reply = nrc;
            }
            push31([...tx, ...reply]);
          },
          releaseLock: () => {}
        })
      }
    };

    const sess31 = WebKline.createWebKlineSession({
      serialApi: { requestPort: async () => mockScanPort, getPorts: async () => [mockScanPort] }
    });
    await sess31.attachPort(mockScanPort, { alreadyOpen: true });
    const scanRes = await sess31.scanKlineServices();
    await sess31.detachPortKeepOpen();

    assert.strictEqual(scanRes.ok, true);
    assert.strictEqual(scanRes.ecmidHex, '01 05 04 0D 01');
    assert.strictEqual(scanRes.ackCount, 2);
    assert.strictEqual(scanRes.nrcCount, 1);
    assert.strictEqual(scanRes.emptyCount, probes.length - 3);
    assert.ok(scanRes.reportText.includes('01 05 04 0D 01'));
    assert.ok(scanRes.reportText.includes('NRC_7F'));

    const html31 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html31.includes('id="wizKlineScanBtn"'));
    assert.ok(html31.includes('id="wizKlineScanPanel"'));
    assert.ok(html31.includes('id="wizKlineScanCopyBtn"'));
    assert.ok(html31.includes('id="wizReadKlineScanBtn"'));
    assert.ok(html31.includes('id="rrMethodDirectBtn"'));
    assert.ok(html31.includes('id="rrMethodVrBtn"'));
  }

  // Suite 32: Admin-Only Simulated Read & Admin-Only Simulated Live Telemetry Isolation
  console.log('32. Testing Admin-Only Simulated Read & Simulated Live Telemetry Isolation...');
  {
    const css32 = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    assert.ok(css32.includes('.admin-only') && css32.includes('body.is-admin .admin-only'));

    const html32 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html32.includes('class="btn sm admin-only admin-sim-btn" id="topbarAdminSimLiveBtn"'));
    assert.ok(html32.includes('class="btn admin-only admin-sim-btn" id="useDemoModeBtn"'));
    assert.ok(html32.includes('class="btn sm admin-only admin-sim-btn" id="meAdminSimLiveBtn"'));
    assert.ok(html32.includes('class="seg-btn admin-only" id="rrMethodSimBtn"'));
    assert.ok(html32.includes('id="rrSimModelSelect"'));

    const app32 = fs.readFileSync(path.resolve(__dirname, '../src/ui/app.js'), 'utf8');
    assert.ok(app32.includes("document.body.classList.toggle('is-admin', isAdmin)"));
    assert.ok(app32.includes('if (!window.__PND_IS_ADMIN__)'));

    const me32 = fs.readFileSync(path.resolve(__dirname, '../src/ui/mapEditor.js'), 'utf8');
    assert.ok(me32.includes('async function runAdminSimulatedRead()'));
    assert.ok(me32.includes('window.__PND_IS_ADMIN__'));
  }

  // Suite 33: Pro 2D Log Heatmap Engine (RPM x TPS), Top Issues Ranking, +/-5% Safe Clamping & CSV Export
  console.log('33. Testing LogGridEngine 2D Heatmap (RPM x TPS), Top Issues, Clamping & CSV Export...');
  {
    const LogGrid = require('../src/core/logGridEngine');
    const sess = LogGrid.createLogGridSession({ targetAfr: 13.2, minSamples: 3, maxStepPct: 5 });

    // Invalid / engine-off samples must be ignored cleanly
    assert.strictEqual(sess.recordSample({ rpm: 0, throttle: 0 }).recorded, false);
    assert.strictEqual(sess.recordSample({ rpm: NaN, throttle: 20 }).recorded, false);

    // Record 4 Lean samples at 4000 RPM x 40% TPS (AFR 15.2 -> must clamp to +5.0% max!)
    for (let i = 0; i < 4; i++) {
      const r = sess.recordSample({ rpm: 4020, throttle: 39.5, afr: 15.2, injectorMs: 4.5, timing: 24, coolant: 86 });
      assert.strictEqual(r.recorded, true);
    }
    // Record 4 Rich samples at 7000 RPM x 85% TPS (AFR 11.8 -> negative suggestion clamped within -5%)
    for (let i = 0; i < 4; i++) {
      sess.recordSample({ rpm: 7050, throttle: 84, afr: 11.8, injectorMs: 8.2, timing: 32, coolant: 90 });
    }
    // Record 4 Stoich/Target samples at 2000 RPM x 10% TPS (AFR 13.2 -> status 'ok')
    for (let i = 0; i < 4; i++) {
      sess.recordSample({ rpm: 2010, throttle: 10, afr: 13.2, injectorMs: 2.4, timing: 16, coolant: 84 });
    }
    // Record 4 Narrowband O2 samples at 5000 RPM x 30% TPS (0.15V = Lean)
    for (let i = 0; i < 4; i++) {
      sess.recordSample({ rpm: 5000, throttle: 30, o2Voltage: 0.15, injectorMs: 5.1, timing: 28 });
    }

    const stats = sess.getStats();
    assert.strictEqual(stats.totalSamples, 16);
    assert.strictEqual(stats.coveredCells, 4);
    assert.strictEqual(stats.leanCells, 2);
    assert.strictEqual(stats.richCells, 1);
    assert.strictEqual(stats.okCells, 1);

    const issues = sess.getTopTuningIssues(10);
    assert.strictEqual(issues.length, 3);
    assert.strictEqual(issues[0].kind, 'lean');
    assert.ok(issues[0].suggestPct > 0 && issues[0].suggestPct <= 5.0, 'Lean suggestion clamped within +5%');

    const sugs = sess.buildTuningSuggestions();
    assert.strictEqual(sugs.length, 3);
    for (const s of sugs) {
      assert.ok(Math.abs(s.pctDelta) <= 5.0, 'All tuning suggestions MUST be clamped within +/-5%');
    }

    const csv = sess.exportGridCsv('suggest');
    assert.ok(csv.startsWith('\uFEFFRPM \\ TPS (%)'));
    assert.ok(csv.includes('+5.0%'));

    // UI elements present in Graph Log tab
    const html33 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html33.includes('id="logGridCard"'));
    assert.ok(html33.includes('id="logGridTableWrap"'));
    assert.ok(html33.includes('id="logGridIssuesList"'));
    assert.ok(html33.includes('id="logGridSendTuneBtn"'));
    assert.ok(html33.includes('id="logGridSyncXdfBtn"'));
    assert.ok(html33.includes('id="logGridTargetAfr"'));
  }

  // Suite 34: Live Presence Tracker (Web + Desktop .exe HWID Enrichment, Online/Idle/Prune & Admin UI)
  console.log('34. Testing PresenceTracker (Web + Desktop HWID Online/Idle/Prune, Kick & Admin UI)...');
  {
    const Presence = require('../src/server/presenceTracker');
    const pt = Presence.createPresenceTracker({ onlineMs: 35000, idleMs: 95000 });
    const t0 = 1700000000000;

    // Web user heartbeat with connected PCX 160 ECU
    const hbWeb = pt.heartbeat({
      platform: 'web',
      userId: 'usr_101',
      sessionKey: 'tok_aaa',
      username: 'shop_ek',
      displayName: 'ช่างเอก บางใหญ่',
      role: 'member',
      activeTab: 'tune',
      ecuStatus: 'connected',
      ecuModel: 'Honda PCX 160',
      ecuPartCode: 'K1ZP-T71',
      ip: '192.168.1.50',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0'
    }, { nowMs: t0 });
    assert.strictEqual(hbWeb.ok, true);

    // Desktop .exe heartbeat matched against HWID key customer record
    const hbDesk = pt.heartbeat({
      platform: 'desktop',
      hwid: 'PND-8DAA-0CC5-6879-8732',
      appVersion: '1.4.0',
      activeTab: 'logger',
      ecuStatus: 'idle',
      ip: '127.0.0.1'
    }, { nowMs: t0 });
    assert.strictEqual(hbDesk.ok, true);

    // Invalid Desktop HWID rejected
    assert.strictEqual(pt.heartbeat({ platform: 'desktop', hwid: 'BAD-HWID' }, { nowMs: t0 }).ok, false);

    const snapOnline = pt.listOnline({
      nowMs: t0 + 5000,
      hwidKeys: [{ hwid: 'PND-8DAA-0CC5-6879-8732', customer: 'เจ้าของร้าน ProNaluedon', isLifetime: true }]
    });
    assert.strictEqual(snapOnline.totalCount, 2);
    assert.strictEqual(snapOnline.onlineCount, 2);
    assert.strictEqual(snapOnline.webCount, 1);
    assert.strictEqual(snapOnline.desktopCount, 1);
    assert.strictEqual(snapOnline.ecuConnectedCount, 1);
    assert.strictEqual(snapOnline.byUserId['usr_101'].presenceState, 'online');
    assert.strictEqual(snapOnline.byUserId['usr_101'].ecuPartCode, 'K1ZP-T71');
    const deskRec = snapOnline.clients.find((c) => c.platform === 'desktop');
    assert.strictEqual(deskRec.displayName, 'เจ้าของร้าน ProNaluedon');
    assert.strictEqual(deskRec.planLabel, '★ ถาวร');

    // After 50s -> transitions to 'idle'; after 110s -> pruned automatically
    const snapIdle = pt.listOnline({ nowMs: t0 + 50000 });
    assert.strictEqual(snapIdle.onlineCount, 0);
    assert.strictEqual(snapIdle.idleCount, 2);
    assert.strictEqual(snapIdle.byUserId['usr_101'].presenceState, 'idle');

    // Kick removes user immediately
    assert.strictEqual(pt.removeByUserId('usr_101'), 1);
    assert.strictEqual(pt.listOnline({ nowMs: t0 + 50000 }).totalCount, 1);
    assert.strictEqual(pt.listOnline({ nowMs: t0 + 110000 }).totalCount, 0);

    // Admin UI & server endpoints exist
    const adminHtml34 = fs.readFileSync(path.resolve(__dirname, '../src/ui/admin.html'), 'utf8');
    assert.ok(adminHtml34.includes('id="liveOnlineCard"'));
    assert.ok(adminHtml34.includes('id="liveOnlineGrid"'));
    assert.ok(adminHtml34.includes('/api/admin/presence'));
    const srv34 = fs.readFileSync(path.resolve(__dirname, '../server.js'), 'utf8');
    assert.ok(srv34.includes('/api/presence/heartbeat'));
    assert.ok(srv34.includes('/api/admin/presence'));
  }

  console.log('35. Testing Factory BIN Auto-Map Scanner (2D/3D Real Bytes, XDF Round-Trip & Flash Lock)...');
  {
    const BinMapScanner = require('../src/core/binMapScanner');

    // 35a) Sparse 48KB Honda-style ROM (exact layout: 8x10 u16be @ 0x4200, 8x10 u8 @ 0x4400, u16be const @ 0x5100)
    const sparse = new Uint8Array(49152).fill(0xff);
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 10; c++) {
        const v16 = 2200 + r * 150 + c * 80;
        const off16 = 0x4200 + (r * 10 + c) * 2;
        sparse[off16] = (v16 >> 8) & 0xff;
        sparse[off16 + 1] = v16 & 0xff;
        sparse[0x4400 + r * 10 + c] = 40 - r * 2 + c * 3;
      }
    }
    sparse[0x5100] = (42000 >> 8) & 0xff;
    sparse[0x5101] = 42000 & 0xff;

    const scan1 = BinMapScanner.scanBinForTables(sparse, { fileName: 'K3MH-T71.bin' });
    assert.strictEqual(scan1.isAutoScanned, true);
    assert.strictEqual(scan1.scanStats.mode, 'sparse');
    assert.strictEqual(scan1.scanStats.tableCount, 2);
    assert.strictEqual(scan1.scanStats.constantCount, 1);

    const tbl1 = scan1.tables.find((t) => t.address === 0x4200);
    const tbl2 = scan1.tables.find((t) => t.address === 0x4400);
    const cst1 = scan1.constants.find((c) => c.address === 0x5100);
    assert.ok(tbl1 && tbl1.rows === 8 && tbl1.cols === 10 && tbl1.type === 'u16be');
    assert.ok(tbl2 && tbl2.rows === 8 && tbl2.cols === 10 && tbl2.type === 'u8');
    assert.ok(cst1 && cst1.type === 'u16be');

    // Verify exact real bytes read via Cuw (zero fabricated values)
    const read1 = Cuw.readTable(sparse, tbl1);
    assert.strictEqual(read1.values[0][0], 2200);
    assert.strictEqual(read1.values[7][9], 2200 + 7 * 150 + 9 * 80);
    const readCst = Cuw.readTable(sparse, cst1);
    assert.strictEqual(readCst.values[0][0], 42000);

    // Verify XDF XML round-trip export works cleanly (parseXdf stores both table & constant in .tables)
    const exportedXml = Xdf.buildXdfXml({ title: scan1.title }, scan1.tables);
    const reparsed = Xdf.parseXdf(exportedXml);
    assert.strictEqual(Boolean(reparsed.encrypted), false);
    assert.strictEqual(reparsed.tables.length, 3);
    assert.strictEqual(reparsed.tables.filter((t) => t.kind === 'table').length, 2);
    assert.strictEqual(reparsed.tables.filter((t) => t.kind === 'constant').length, 1);

    // 35b) 256KB Honda Moto ROM detection
    const demo256 = HondaRom.buildThaiMotoDemoRomAndXdf();
    const scan2 = BinMapScanner.scanBinForTables(demo256.romBytes, { fileName: 'Honda256K.bin' });
    assert.ok(scan2.tables.some((t) => t.address === 0x10100 && t.rows === 25 && t.cols === 21));
    assert.ok(scan2.tables.some((t) => t.address === 0x10000 && t.cols === 25));

    // 35c) Blank all-0xFF ROM produces zero fabricated tables
    const blankRom = new Uint8Array(4096).fill(0xff);
    const scanBlank = BinMapScanner.scanBinForTables(blankRom, { fileName: 'blank.bin' });
    assert.strictEqual(scanBlank.scanStats.mode, 'blank');
    assert.strictEqual(scanBlank.tables.length, 0);
    assert.strictEqual(scanBlank.constants.length, 0);

    // 35d) Pure TunerPro BIN/XDF Close Controls & Dedicated Full-Page ECU Read/Flash Tab check
    const idx35 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    const me35 = fs.readFileSync(path.resolve(__dirname, '../src/ui/mapEditor.js'), 'utf8');
    const bw35 = fs.readFileSync(path.resolve(__dirname, '../scripts/build-web.js'), 'utf8');
    assert.ok(idx35.includes('data-tab="ecui"'));
    assert.ok(idx35.includes('id="tab-ecui"'));
    assert.ok(idx35.includes('id="ecuiSubTabReadBtn"'));
    assert.ok(idx35.includes('id="ecuiSubTabWriteBtn"'));
    assert.ok(!idx35.includes('id="ecuiSubTabLibBtn"'));
    assert.ok(idx35.includes('id="meOpenLibDrawerBtn"'));
    assert.ok(idx35.includes('id="tuneEcmLibDrawer"'));
    assert.ok(idx35.includes('id="meCloseBinBtn"'));
    assert.ok(idx35.includes('id="meCloseXdfBtn"'));
    assert.ok(idx35.includes('id="meCloseAllBtn"'));
    assert.ok(!idx35.includes('id="meLoadDemoBtn"'));
    assert.ok(me35.includes('function closeBinFile('));
    assert.ok(me35.includes('function closeXdfFile()'));
    assert.ok(me35.includes('function closeAllFiles('));
    assert.ok(bw35.includes('binMapScanner.js'));
  }

  // Suite 36: Thai Windows-874 Mojibake Auto-Repair + Inline Flag Toggle Switches
  console.log('36. Testing Thai Mojibake Auto-Repair & Inline Sidebar Flag Switches...');
  {
    const samples = [
      ['ÅçÍ¤âËÁ´#1', 'ล็อคโหมด#1'],
      ['Â¡àÅÔ¡¢ÒµÑé§', 'ยกเลิกขาตั้ง'],
      ['»Å´ÁÑ´ÊµÒÃì· #1', 'ปลดมัดสตาร์ท #1'],
      ['»Å´ÁÑ´ÊµÒÃì· #2', 'ปลดมัดสตาร์ท #2'],
      ['¤ØÁAf', 'คุมAf'],
      ['¤ØÁAF', 'คุมAF'],
      ['Ingnition :ä¿-ËÅÑ¡', 'Ingnition :ไฟ-หลัก'],
      ['Idle Control ÃÍºµÑ´', 'Idle Control รอบตัด'],
      ['ÅçÍ¤âËÁ´ãÊè0·Ø¡ªèÍ§', 'ล็อคโหมดใส่0ทุกช่อง'],
      ['Timing Low ª´àªÂ', 'Timing Low ชดเชย'],
      ['ÅçÍ¤âËÁ´ 80°C', 'ล็อคโหมด 80°C'],
      ['»ÃÑºµÑé§¤èÒ ±5% (µs)', 'ปรับตั้งค่า ±5% (µs)']
    ];
    for (const [bad, expected] of samples) {
      assert.strictEqual(Xdf.repairThaiMojibake(bad), expected, `Failed to repair ${bad}`);
    }
    // Safety: must NOT corrupt valid ASCII, units, European diacritics, or already-valid UTF-8 Thai
    const unchanged = [
      'EVAP purge control',
      'O2 SENSOR #1',
      'TPS vs RPM Load',
      '35×29',
      '°C / °F',
      '±5%',
      'µs',
      'café',
      'naïve',
      'résumé',
      'ล็อคโหมด#1'
    ];
    for (const s of unchanged) {
      assert.strictEqual(Xdf.repairThaiMojibake(s), s, `Must not alter ${s}`);
    }

    // End-to-end XDF XML parse + export UTF-8 cleanliness
    const mojibakeXml = `
      <XDFFORMAT version="1.60">
        <XDFHEADER>
          <DEFTITLE>µÒÃÒ§ä¿</DEFTITLE>
          <CATEGORY index="0x0" name="¹éÓÁÑ¹àª×éÍà¾ÅÔ§" />
        </XDFHEADER>
        <XDFFLAG uniqueid="0x1">
          <TITLE>Â¡àÅÔ¡¢ÒµÑé§</TITLE>
          <CATEGORYMEM index="0" category="1" />
          <EMBEDDEDDATA mmedaddress="0x10" mmedelementsizebits="8" />
          <MASK>0x01</MASK>
        </XDFFLAG>
        <XDFTABLE uniqueid="0x2">
          <TITLE>Ingnition :ä¿-ËÅÑ¡</TITLE>
          <XDFAXIS id="x"><indexcount>1</indexcount><LABEL index="0" value="ËÅÑ¡" /></XDFAXIS>
          <XDFAXIS id="y"><indexcount>1</indexcount></XDFAXIS>
          <XDFAXIS id="z"><EMBEDDEDDATA mmedaddress="0x20" mmedelementsizebits="8" mmedrowcount="1" mmedcolcount="1" /></XDFAXIS>
        </XDFTABLE>
      </XDFFORMAT>
    `;
    const p36 = Xdf.parseXdf(mojibakeXml);
    assert.strictEqual(p36.meta.deftitle, 'ตารางไฟ');
    assert.strictEqual(p36.categories[0], 'น้ำมันเชื้อเพลิง');
    assert.strictEqual(p36.flags[0].name, 'ยกเลิกขาตั้ง');
    assert.strictEqual(p36.tables[0].name, 'Ingnition :ไฟ-หลัก');
    assert.strictEqual(p36.tables[0].staticXAxis[0], 'หลัก');
    const outXml = Xdf.buildXdfXml(p36.meta, p36.tables.concat(p36.flags));
    assert.ok(outXml.includes('ยกเลิกขาตั้ง'));
    assert.ok(outXml.includes('Ingnition :ไฟ-หลัก'));

    // Inline sidebar Flag toggle switch wiring check
    const me36 = fs.readFileSync(path.resolve(__dirname, '../src/ui/mapEditor.js'), 'utf8');
    const css36 = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    assert.ok(me36.includes('data-me-flag-toggle='));
    assert.ok(me36.includes('role="switch"'));
    assert.ok(me36.includes('showToastMsg('));
    assert.ok(!me36.includes('setStatus('));
    assert.ok(css36.includes('.me-flag-sw.is-on'));
    assert.ok(css36.includes('.me-flag-sw-track'));
  }

  // Suite 37: Strict XDF Axis Fidelity (embedinfo type="3" overrides stale 8-bit EMBEDDEDDATA, hex UID match, decimalpl, OOB ERR)
  console.log('37. Testing Strict XDF Axis Fidelity (Linked u16le RPM axis vs stale u8, decimalpl & OOB ERR)...');
  {
    const xdf37 = `<?xml version="1.0" encoding="utf-8"?>
    <XDFFORMAT version="1.60">
      <XDFHEADER>
        <deftitle>Strict Honda XDF Test</deftitle>
        <DEFAULTS datasizeinbits="8" sigdigits="2" lsbfirst="1" signed="0" float="0" />
      </XDFHEADER>
      <XDFTABLE uniqueid="0x1a">
        <title>RPM</title>
        <XDFAXIS id="x"><indexcount>1</indexcount></XDFAXIS>
        <XDFAXIS id="y"><indexcount>12</indexcount></XDFAXIS>
        <XDFAXIS id="z">
          <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x100" mmedelementsizebits="16" mmedrowcount="12" mmedcolcount="1" />
          <decimalpl>0</decimalpl>
          <units>RPM</units>
          <MATH equation="X"><VAR id="X" /></MATH>
        </XDFAXIS>
      </XDFTABLE>
      <XDFTABLE uniqueid="0x2b">
        <title>Fuel Main</title>
        <XDFAXIS id="x">
          <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x140" mmedelementsizebits="16" />
          <indexcount>3</indexcount>
          <decimalpl>3</decimalpl>
          <units>%</units>
          <MATH equation="X*0.001"><VAR id="X" /></MATH>
        </XDFAXIS>
        <XDFAXIS id="y">
          <EMBEDDEDDATA mmedaddress="0x100" mmedelementsizebits="8" />
          <embedinfo type="3" linkobjid="0x001A" />
          <indexcount>12</indexcount>
        </XDFAXIS>
        <XDFAXIS id="z">
          <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x200" mmedelementsizebits="8" mmedrowcount="12" mmedcolcount="3" />
          <decimalpl>2</decimalpl>
          <MATH equation="X"><VAR id="X" /></MATH>
        </XDFAXIS>
      </XDFTABLE>
      <XDFTABLE uniqueid="0x3c">
        <title>OOB Axis Test</title>
        <XDFAXIS id="x"><indexcount>1</indexcount></XDFAXIS>
        <XDFAXIS id="y">
          <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x3FE" mmedelementsizebits="16" />
          <indexcount>3</indexcount>
        </XDFAXIS>
        <XDFAXIS id="z">
          <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x300" mmedelementsizebits="8" mmedrowcount="3" mmedcolcount="1" />
        </XDFAXIS>
      </XDFTABLE>
    </XDFFORMAT>`;

    const def37 = Xdf.parseXdf(xdf37);
    const fuel37 = def37.tables.find((t) => t.name === 'Fuel Main');
    assert.strictEqual(fuel37.y_type, 'u16le', 'embedinfo type=3 must override stale 8-bit EMBEDDEDDATA');
    assert.strictEqual(fuel37.y_stride, 2, 'Linked 12x1 u16le RPM table stride must be 2 bytes');
    assert.strictEqual(fuel37.y_unit, 'RPM');
    assert.strictEqual(fuel37.y_decimalpl, 0);

    // Exact 24 bytes from user's screenshot (E8 03 FF 04 17 06 ... EA 0F)
    const bin37 = new Uint8Array(0x400);
    const rpmBytes = [0xE8, 0x03, 0xFF, 0x04, 0x17, 0x06, 0x2E, 0x07, 0x46, 0x08, 0x5D, 0x09, 0x74, 0x0A, 0x8C, 0x0B, 0xA3, 0x0C, 0xBB, 0x0D, 0xD2, 0x0E, 0xEA, 0x0F];
    rpmBytes.forEach((b, i) => { bin37[0x100 + i] = b; });
    // Decimal X axis: 4709, 4904, 5113 * 0.001 = 4.709, 4.904, 5.113
    Cuw.writeTypedValue(bin37, 0x140, 'u16le', 4709);
    Cuw.writeTypedValue(bin37, 0x142, 'u16le', 4904);
    Cuw.writeTypedValue(bin37, 0x144, 'u16le', 5113);

    const read37 = Cuw.readTable(bin37, fuel37);
    assert.deepStrictEqual(read37.yAxis, [1000, 1279, 1559, 1838, 2118, 2397, 2676, 2956, 3235, 3515, 3794, 4074]);
    assert.deepStrictEqual(read37.xAxis, [4.709, 4.904, 5.113]);

    // Out-of-bounds axis element must report ERR instead of fake 0
    const oob37 = def37.tables.find((t) => t.name === 'OOB Axis Test');
    const readOob = Cuw.readTable(bin37, oob37);
    assert.strictEqual(readOob.yAxis[1], 'ERR');
    assert.strictEqual(readOob.yAxis[2], 'ERR');
    assert.ok(readOob.axisErrors.length > 0);
  }

  // Suite 38: High-Hz ELM327 Wi-Fi Turbo Engine (TCP_NODELAY, Event-Driven RX, Supported PID Bitmap, CAN Multi-PID & Fast-1)
  console.log('38. Testing High-Hz ELM327 Wi-Fi Turbo Engine (PID Bitmap, CAN Multi-PID, Fast-1 & TCP_NODELAY)...');
  {
    assert.ok(Array.isArray(Obd.ELM_TURBO_INIT_COMMANDS) && Obd.ELM_TURBO_INIT_COMMANDS.includes('ATAT2'));
    assert.ok(Obd.ELM_TURBO_INIT_COMMANDS.includes('ATST10'));
    assert.strictEqual(Obd.formatFastElmCmd('010C', true), '010C1');
    assert.strictEqual(Obd.formatFastElmCmd('ATRV', true), 'ATRV');
    assert.strictEqual(Obd.formatFastElmCmd('010C', false), '010C');
    assert.strictEqual(Obd.buildMultiPidCmd(['010C', '0111', '010E', '0114'], true), '010C110E141');

    // Supported PID bitmap (0100 -> 41 00 BE 1F A8 13 -> includes 010C, 010D, 0105, 0111, 010E, 010B, 010F, 0120)
    const sup = Obd.parseSupportedPidBitmap('41 00 BE 1F A8 13\r>', 0x00);
    assert.ok(sup instanceof Set);
    assert.strictEqual(sup.has('010C'), true);
    assert.strictEqual(sup.has('010D'), true);
    assert.strictEqual(sup.has('0105'), true);
    assert.strictEqual(sup.has('0111'), true);
    assert.strictEqual(sup.has('0120'), true);
    assert.strictEqual(sup.has('0102'), false);
    assert.strictEqual(Obd.parseSupportedPidBitmap('NO DATA\r>', 0x00), null);

    // CAN Multi-PID response decoding: RPM=1000 (0F A0), TPS=50.2% (80), Timing=16.0 deg (A0), O2=0.600V (78 FF)
    const multi = Obd.decodeMultiPidResponse('00A\r0: 41 0C 0F A0 11 80\r1: 0E A0 14 78 FF\r>', ['010C', '0111', '010E', '0114']);
    assert.ok(multi && multi.count === 4);
    assert.strictEqual(multi.data.rpm, 1000);
    assert.strictEqual(multi.data.throttle, 50.2);
    assert.strictEqual(multi.data.timing, 16);
    assert.strictEqual(multi.data.o2Voltage, 0.6);

    assert.strictEqual(Obd.isElmAdapterError('NO DATA\r>'), true);
    assert.strictEqual(Obd.isElmAdapterError('UNABLE TO CONNECT\r>'), true);
    assert.strictEqual(Obd.isElmAdapterError('41 0C 0F A0\r>'), false);

    // Verify main.js TCP_NODELAY + event-driven resolver (no 25ms setInterval polling) & UI speed selector
    const mainSrc38 = fs.readFileSync(path.resolve(__dirname, '../main.js'), 'utf8');
    const html38 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(mainSrc38.includes('socket.setNoDelay(true)'));
    assert.ok(mainSrc38.includes('settleWifiPending'));
    assert.ok(html38.includes('id="elmSpeedModeSelect"'));
    assert.ok(html38.includes('id="elmWifiDiagNote"'));
    assert.ok(html38.includes('id="wifiDiagLog"'));
    assert.ok(Array.isArray(Obd.ELM_PROTOCOL_HUNT_LIST) && Obd.ELM_PROTOCOL_HUNT_LIST.some((x) => x.cmd === 'ATSP6') && Obd.ELM_PROTOCOL_HUNT_LIST.some((x) => x.cmd === 'ATSP7'));
    assert.ok(Array.isArray(Obd.ELM_TURBO_BOOST_COMMANDS) && Obd.ELM_TURBO_BOOST_COMMANDS.includes('ATST10'));

    // Verify iOS Native Swift Wi-Fi plugin + BLE transport zero-poll optimizations
    const iosSwift38 = fs.readFileSync(path.resolve(__dirname, '../ios/App/App/ElmWifiPlugin.swift'), 'utf8');
    const bleSrc38 = fs.readFileSync(path.resolve(__dirname, '../src/core/elmBleTransport.js'), 'utf8');
    assert.ok(iosSwift38.includes('tcpOptions.noDelay = true'));
    assert.ok(iosSwift38.includes('call.getInt("timeoutMs")'));
    assert.ok(bleSrc38.includes('this._rxWaiter'));

    // Verify 2-Column Pro Flash Cockpit UI elements
    assert.ok(html38.includes('id="fwStageTracker"'));
    assert.ok(html38.includes('id="fwDropZone"'));
    assert.ok(html38.includes('id="fwTrafficPill"'));
    assert.ok(html38.includes('id="fwActionDock"'));
    assert.ok(html38.includes('id="fwFastFlashModeBtn"'));
    assert.ok(html38.includes('id="fwRecoveryBanner"'));
    assert.ok(html38.includes('id="fwRecoveryFlashBtn"'));
    assert.ok(html38.includes('id="rrBinOnlyChk"'));
    assert.ok(html38.includes('id="rrAllowRunningEngineChk"'));

    // Verify strict model-match guard in ftdiFlasher recover mode too
    const ftdiSrc38 = fs.readFileSync(path.resolve(__dirname, '../src/main/ftdiFlasher.js'), 'utf8');
    assert.ok(ftdiSrc38.includes('expectedEcmid'));
    assert.ok(ftdiSrc38.includes('ห้ามอัดข้ามรุ่นเด็ดขาด!'));

    // Verify 2D Table Crosshair, Axis-Click Select, Zoom & Live Hover Pill
    assert.ok(html38.includes('id="meHoverCellPill"'));
    assert.ok(html38.includes('id="meZoomOutBtn"'));
    assert.ok(html38.includes('id="meZoomInBtn"'));
    assert.ok(html38.includes('id="meZoomFitBtn"'));
    assert.ok(html38.includes('id="meAfrCollectBar"'));
    assert.ok(html38.includes('id="meAfrRecBtn"'));
    assert.ok(html38.includes('id="meAfrExportCsvBtn"'));
    assert.ok(html38.includes('data-me-disp="afr"'));
    assert.ok(html38.includes('data-me-disp="hits"'));
  }

  // Suite 39: Wideband AFR USB/Serial Protocol Parser (AEM / Innovate MTS Binary / Spartan / E0-E85 Stoich)
  console.log('39. Testing Wideband AFR USB/Serial (AEM, Innovate MTS Binary, Spartan, E0-E85 & UI)...');
  {
    const Wb = require('../src/core/widebandAfr');

    // 39a. AEM ASCII AFR (gasoline 14.7) & E20/E85 Lambda scaling
    const aem1 = Wb.parseAsciiLine('13.25\r\n', { protocol: 'aem', fuelType: 'gasoline' });
    assert.strictEqual(aem1.valid, true);
    assert.strictEqual(aem1.status, 'ready');
    assert.strictEqual(aem1.afr, 13.25);
    assert.ok(Math.abs(aem1.lambda - 0.901) < 0.005);

    const aemE85 = Wb.parseAsciiLine('14.70', { protocol: 'aem', fuelType: 'e85' });
    assert.strictEqual(aemE85.valid, true);
    assert.strictEqual(aemE85.lambda, 1);
    assert.strictEqual(aemE85.afr, 9.8);

    // AEM Lambda direct output auto-detect
    const aemLam = Wb.parseAsciiLine('0.880', { protocol: 'aem', fuelType: 'e20' });
    assert.strictEqual(aemLam.valid, true);
    assert.strictEqual(aemLam.lambda, 0.88);
    assert.strictEqual(aemLam.afr, 12.14);

    // 39b. Spartan 2/3 ASCII formats
    const sp1 = Wb.parseAsciiLine('0:a:12.85', { protocol: 'spartan', fuelType: 'gasoline' });
    assert.strictEqual(sp1.valid, true);
    assert.strictEqual(sp1.afr, 12.85);
    const sp2 = Wb.parseAsciiLine('0:l:0.900', { protocol: 'spartan', fuelType: 'gasoline' });
    assert.strictEqual(sp2.valid, true);
    assert.strictEqual(sp2.afr, 13.23);

    // 39c. Corrupt / out-of-range / warmup / error MUST NEVER fabricate ready AFR
    assert.strictEqual(Wb.parseAsciiLine('GARBAGE_NOISE', { protocol: 'aem' }), null);
    assert.strictEqual(Wb.parseAsciiLine('99.9', { protocol: 'aem' }), null);
    const wbWarm = Wb.parseAsciiLine('WARMUP 45%', { protocol: 'aem' });
    assert.strictEqual(wbWarm.valid, false);
    assert.strictEqual(wbWarm.status, 'warmup');
    assert.strictEqual(wbWarm.afr, null);
    const wbErr = Wb.parseAsciiLine('ERR 08', { protocol: 'spartan' });
    assert.strictEqual(wbErr.valid, false);
    assert.strictEqual(wbErr.status, 'error');
    assert.strictEqual(wbErr.afr, null);

    // 39d. Innovate Motorsports MTS ISP2 Binary packets (LC-1 / LC-2 / MTX-L)
    // Helper to encode a 6-byte MTS packet (2-byte header + 4-byte LC-2 channel word)
    function makeInnovatePkt(statusFunc, afMult, raw13) {
      const b0 = 0xB2; // sync + length hi = 0
      const b1 = 0x82; // sync + 2 payload words (4 bytes)
      const p0 = 0x42 | ((statusFunc & 0x07) << 2) | ((afMult >> 7) & 0x01);
      const p1 = afMult & 0x7F;
      const p2 = (raw13 >> 7) & 0x3F;
      const p3 = raw13 & 0x7F;
      return new Uint8Array([b0, b1, p0, p1, p2, p3]);
    }

    // Normal lambda: raw13 = 400 -> Lambda = (400+500)/1000 = 0.900 -> Gasoline AFR = 13.23
    const mtsNorm = Wb.parseInnovateMtsPacket(makeInnovatePkt(0, 147, 400), { fuelType: 'gasoline' });
    assert.strictEqual(mtsNorm.valid, true);
    assert.strictEqual(mtsNorm.status, 'ready');
    assert.strictEqual(mtsNorm.lambda, 0.9);
    assert.strictEqual(mtsNorm.afr, 13.23);

    // Innovate Warmup (statusFunc = 4, raw13 = 650 -> 65%)
    const mtsWarm = Wb.parseInnovateMtsPacket(makeInnovatePkt(4, 147, 650), { fuelType: 'gasoline' });
    assert.strictEqual(mtsWarm.valid, false);
    assert.strictEqual(mtsWarm.status, 'warmup');
    assert.strictEqual(mtsWarm.heatPct, 65);
    assert.strictEqual(mtsWarm.afr, null);

    // Innovate Error (statusFunc = 6, raw13 = 8 -> Error E8)
    const mtsErr = Wb.parseInnovateMtsPacket(makeInnovatePkt(6, 147, 8), { fuelType: 'gasoline' });
    assert.strictEqual(mtsErr.valid, false);
    assert.strictEqual(mtsErr.status, 'error');
    assert.strictEqual(mtsErr.errorCode, 8);
    assert.strictEqual(mtsErr.afr, null);

    // 39e. Stateful chunked streaming across split USB boundaries (Innovate Binary + AEM ASCII)
    const binParser = Wb.createStreamParser('innovate', { fuelType: 'gasoline' });
    const fullPkt = makeInnovatePkt(0, 147, 500); // Lambda = 1.000 -> AFR 14.70
    const split1 = new Uint8Array([0x00, 0x11, fullPkt[0], fullPkt[1], fullPkt[2]]);
    const split2 = new Uint8Array([fullPkt[3], fullPkt[4], fullPkt[5]]);
    assert.strictEqual(binParser.feed(split1).length, 0);
    const binRes = binParser.feed(split2);
    assert.strictEqual(binRes.length, 1);
    assert.strictEqual(binRes[0].valid, true);
    assert.strictEqual(binRes[0].afr, 14.7);

    const ascParser = Wb.createStreamParser('aem', { fuelType: 'gasoline' });
    const asc1 = ascParser.feed(Buffer.from('13.', 'ascii'));
    assert.strictEqual(asc1.length, 0);
    const asc2 = ascParser.feed(Buffer.from('15\r\n13.40\r\n', 'ascii'));
    assert.strictEqual(asc2.length, 2);
    assert.strictEqual(asc2[0].afr, 13.15);
    assert.strictEqual(asc2[1].afr, 13.4);

    // 39f. UI & Dictionary wiring verification
    const html39 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html39.includes('id="widebandCard"'));
    assert.ok(html39.includes('id="wbProtocolSelect"'));
    assert.ok(html39.includes('id="wbFuelSelect"'));
    assert.ok(html39.includes('id="connectWidebandBtn"'));
    assert.ok(html39.includes('id="meWbQuickConnectBtn"'));
    assert.ok(html39.includes('id="meWbLivePill"'));
    assert.ok(html39.includes('../core/widebandAfr.js'));
    const Dict39 = require('../src/core/thaiDictionary');
    assert.ok(Dict39.PID_INFO.afr && Dict39.PID_INFO.afr.id === 'afr');

    // 39g. Pro Motorsport Studio UI, zero user-visible AI/robot wording, and 3-phase Flash Safety Guide + Confirm Modal
    assert.ok(html39.includes('data-theme="dark"'));
    assert.ok(!html39.includes('🤖'), 'Must not contain robot emoji anywhere in index.html');
    assert.ok(!html39.includes('AI ช่วยจูน'), 'Must not contain "AI ช่วยจูน" in index.html');
    assert.ok(!html39.includes('ยืนยันปรับตาม AI'), 'Must not contain "ยืนยันปรับตาม AI" in index.html');
    assert.ok(html39.includes('🛠️ เครื่องมือช่างจูน'));
    assert.ok(html39.includes('id="fwLiveGuideBox"'));
    assert.ok(html39.includes('id="fwConfirmModal"'));
    assert.ok(html39.includes('id="fwConfirmGoBtn"'));
  }

  // Suite 40: 5-Zone Tuning Table Classifier, Custom Cutoffs, Boundary Smoothing & UI
  console.log('40. Testing 5-Zone Tuning Table (Idle/Decel/Low/Mid/Top WOT, Edge Smooth & UI)...');
  {
    const TuneEngine40 = require('../src/core/tuneEditorEngine');
    const mockTblDef = {
      id: 'fuel_main_test',
      name: 'TPS vs RPM Load - หลัก',
      kind: 'table',
      rows: 6,
      cols: 5,
      address: 0,
      type: 'u8',
      scale: 1,
      offset: 0,
      equation: 'X',
      x_unit: '%',
      y_unit: 'RPM'
    };
    const mockTblData = {
      yAxis: [1200, 2000, 3500, 5500, 7500, 9500],
      xAxis: [0, 5, 25, 60, 100],
      values: Array.from({ length: 6 }, () => [100, 100, 100, 100, 100])
    };

    const zm = TuneEngine40.computeTableZones(mockTblDef, mockTblData);
    assert.strictEqual(zm.hasRpm, true);
    assert.strictEqual(zm.hasLoad, true);
    assert.strictEqual(zm.cellZones['0,0'], 'idle');   // 1200 RPM, 0% TPS -> Idle
    assert.strictEqual(zm.cellZones['4,0'], 'decel');  // 7500 RPM, 0% TPS -> Decel
    assert.strictEqual(zm.cellZones['2,2'], 'low');    // 3500 RPM, 25% TPS -> Low
    assert.strictEqual(zm.cellZones['3,3'], 'mid');    // 5500 RPM, 60% TPS -> Mid
    assert.strictEqual(zm.cellZones['5,4'], 'top');    // 9500 RPM, 100% TPS -> Top WOT

    // Custom RPM cutoffs override
    const zmCustom = TuneEngine40.computeTableZones(mockTblDef, mockTblData, {
      idleMax: 1500,
      lowMax: 6000,
      midMax: 8000
    });
    assert.strictEqual(zmCustom.cellZones['3,3'], 'low'); // 5500 RPM now falls under lowMax=6000!
    assert.strictEqual(zmCustom.cellZones['5,4'], 'top');

    // Boundary smoothing blends ONLY seam cells cleanly without distorting far interior
    const rom40 = new Uint8Array(6 * 5);
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 5; c++) {
        rom40[r * 5 + c] = r >= 4 ? 140 : 100; // Sharp step between row 3 (100) and row 4 (140)
      }
    }
    const topSet = new Set();
    for (let r = 4; r < 6; r++) for (let c = 0; c < 5; c++) topSet.add(`${r},${c}`);
    const smRes = TuneEngine40.smoothZoneBoundary(rom40, mockTblDef, topSet);
    assert.strictEqual(smRes.ok, true);
    assert.strictEqual(smRes.count, 10); // Row 3 (5 outer seam) + Row 4 (5 inner boundary)
    assert.ok(rom40[3 * 5 + 2] > 100 && rom40[3 * 5 + 2] < 140, 'Outer seam should blend upward');
    assert.ok(rom40[4 * 5 + 2] > 100 && rom40[4 * 5 + 2] < 140, 'Inner boundary should blend downward');
    assert.strictEqual(rom40[0 * 5 + 2], 100, 'Far interior must remain untouched');
    assert.strictEqual(rom40[5 * 5 + 2], 140, 'Far top interior must remain untouched');

    // UI elements present
    const html40 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html40.includes('id="meZoneBar"'));
    assert.ok(html40.includes('data-zone-id="low"'));
    assert.ok(html40.includes('data-zone-id="top"'));
    assert.ok(html40.includes('id="meZoneSmoothEdgeBtn"'));
    assert.ok(html40.includes('id="meZoneOverlayChk"'));
    assert.ok(html40.includes('id="meZoneConfigBtn"'));
  }

  // Suite 41: iOS Wi-Fi Turbo Pro Engine v1.7.0 (Wi-Fi Pin, Native Batch, Auto-Scan, Fast-1 Self-Test & Auto-Reconnect)
  console.log('41. Testing iOS Wi-Fi Turbo Pro Engine v1.7.0 (Swift Pin/Batch/AutoScan, ATS & App Wiring)...');
  {
    const swift41 = fs.readFileSync(path.resolve(__dirname, '../ios/App/App/ElmWifiPlugin.swift'), 'utf8');
    assert.ok(swift41.includes('params.requiredInterfaceType = .wifi'), 'Must pin NWParameters to .wifi');
    assert.ok(swift41.includes('params.prohibitedInterfaceTypes = [.cellular]'), 'Must prohibit cellular fallback');
    assert.ok(swift41.includes('func commandBatch('), 'Must expose native Swift commandBatch');
    assert.ok(swift41.includes('func autoScan('), 'Must expose native Swift autoScan');
    assert.ok(swift41.includes('isIdleTimerDisabled'), 'Must keep iPhone screen awake while connected');
    assert.ok(swift41.includes('wifiDisconnected'), 'Must emit wifiDisconnected event for auto-reconnect');

    const bridge41 = fs.readFileSync(path.resolve(__dirname, '../src/ui/webBridge.js'), 'utf8');
    assert.ok(bridge41.includes('elmWifiCommandBatch'));
    assert.ok(bridge41.includes('elmWifiAutoScan'));
    assert.ok(bridge41.includes('onElmWifiDisconnected'));

    const app41 = fs.readFileSync(path.resolve(__dirname, '../src/ui/app.js'), 'utf8');
    assert.ok(app41.includes('scheduleWifiAutoReconnect'));
    assert.ok(app41.includes('state.elmFast1Ok'));
    assert.ok(app41.includes('FAST-1 TEST'));

    const html41 = fs.readFileSync(path.resolve(__dirname, '../src/ui/index.html'), 'utf8');
    assert.ok(html41.includes('id="autoScanWifiBtn"'));
    assert.ok(html41.includes('id="elmWifiRttBadge"'));
    assert.ok(Array.isArray(Obd.ELM_TURBO_BOOST_KLINE_COMMANDS) && Obd.ELM_TURBO_BOOST_KLINE_COMMANDS.includes('ATST19'));
    assert.ok(Array.isArray(Obd.ELM_WIFI_DEFAULT_ENDPOINTS) && Obd.ELM_WIFI_DEFAULT_ENDPOINTS.length >= 4);

    const prep41 = fs.readFileSync(path.resolve(__dirname, '../scripts/prepare-ios.js'), 'utf8');
    assert.ok(prep41.includes('NSAllowsLocalNetworking'));
  }

  console.log('ALL TESTS PASSED!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
