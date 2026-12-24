'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const MathEng = require('../core/mathEngine');
const XdfEng = require('../core/xdfEngine');
const BinEng = require('../core/binEngine');

function run() {
  console.log('1. Testing custom math parser (precedence, functions, hex, zero eval/Function)...');
  {
    const mathSrc = fs.readFileSync(path.resolve(__dirname, '../core/mathEngine.js'), 'utf8')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/\beval\s*\(/.test(mathSrc), 'Must not use eval()');
    assert.ok(!/new\s+Function\s*\(/.test(mathSrc), 'Must not use new Function()');

    assert.strictEqual(MathEng.evaluate('X*0.1', 125).value, 12.5);
    assert.strictEqual(MathEng.evaluate('(X*0.5)-10', 40).value, 10);
    assert.strictEqual(MathEng.evaluate('2 + 3 * 4', 0).value, 14);
    assert.strictEqual(MathEng.evaluate('2 ^ 3 ^ 2', 0).value, 512);
    assert.strictEqual(MathEng.evaluate('X & 0x0F', 0xAB).value, 0x0B);
    assert.strictEqual(MathEng.evaluate('IF(X > 100, X * 2, X + 5)', 120).value, 240);
    assert.strictEqual(MathEng.evaluate('IF(X > 100, X * 2, X + 5)', 50).value, 55);
    assert.strictEqual(MathEng.evaluate('4096 / X', 0).ok, false);
    assert.strictEqual(MathEng.evaluate('X * K', 10, { K: 2.5 }).value, 25);
  }

  console.log('2. Testing 8/16/32-bit signed/unsigned & endianness (LSB vs MSB)...');
  {
    const buf = new Uint8Array(32);
    const dv = new DataView(buf.buffer);
    dv.setUint8(0, 250);
    dv.setInt8(1, -6);
    dv.setUint16(2, 0x1234, false); // MSB
    dv.setUint16(4, 0x1234, true);  // LSB
    dv.setInt16(6, -1200, false);   // MSB signed
    dv.setInt16(8, -1200, true);    // LSB signed
    dv.setUint32(12, 0x01020304, false);
    dv.setInt32(16, -50000, true);
    dv.setFloat32(20, 14.75, true);

    assert.strictEqual(BinEng.readRawScalar(buf, 0, { elementSizeBits: 8, signed: false }).raw, 250);
    assert.strictEqual(BinEng.readRawScalar(buf, 1, { elementSizeBits: 8, signed: true }).raw, -6);
    assert.strictEqual(BinEng.readRawScalar(buf, 2, { elementSizeBits: 16, signed: false, lsbFirst: false }).raw, 0x1234);
    assert.strictEqual(BinEng.readRawScalar(buf, 4, { elementSizeBits: 16, signed: false, lsbFirst: true }).raw, 0x1234);
    assert.strictEqual(BinEng.readRawScalar(buf, 6, { elementSizeBits: 16, signed: true, lsbFirst: false }).raw, -1200);
    assert.strictEqual(BinEng.readRawScalar(buf, 8, { elementSizeBits: 16, signed: true, lsbFirst: true }).raw, -1200);
    assert.strictEqual(BinEng.readRawScalar(buf, 12, { elementSizeBits: 32, signed: false, lsbFirst: false }).raw, 0x01020304);
    assert.strictEqual(BinEng.readRawScalar(buf, 16, { elementSizeBits: 32, signed: true, lsbFirst: true }).raw, -50000);
    assert.ok(Math.abs(BinEng.readRawScalar(buf, 20, { elementSizeBits: 32, isFloat: true, lsbFirst: true }).raw - 14.75) < 1e-5);
  }

  console.log('3. Testing major/minor stride (bits), row-major vs col-major, and BASEOFFSET...');
  {
    // BASEOFFSET add vs subtract
    assert.strictEqual(BinEng.resolveEffectiveAddress(0x1000, { offset: 0x0200, subtract: false }), 0x1200);
    assert.strictEqual(BinEng.resolveEffectiveAddress(0x1000, { offset: 0x0200, subtract: true }), 0x0E00);

    // Interleaved 16-bit table: majorStrideBits=32 (4 bytes per col), minorStrideBits=128 (16 bytes per row)
    const emb = { elementSizeBits: 16, majorStrideBits: 32, minorStrideBits: 128, majorOrder: 'row' };
    assert.strictEqual(BinEng.computeCellOffset(0x100, 0, 0, 2, 2, emb), 0x100);
    assert.strictEqual(BinEng.computeCellOffset(0x100, 0, 1, 2, 2, emb), 0x104);
    assert.strictEqual(BinEng.computeCellOffset(0x100, 1, 0, 2, 2, emb), 0x110);
    assert.strictEqual(BinEng.computeCellOffset(0x100, 1, 1, 2, 2, emb), 0x114);

    // Column-major tight packing (2 rows x 3 cols of 8-bit)
    const colEmb = { elementSizeBits: 8, majorStrideBits: 0, minorStrideBits: 0, majorOrder: 'col' };
    assert.strictEqual(BinEng.computeCellOffset(0x200, 0, 0, 2, 3, colEmb), 0x200);
    assert.strictEqual(BinEng.computeCellOffset(0x200, 1, 0, 2, 3, colEmb), 0x201);
    assert.strictEqual(BinEng.computeCellOffset(0x200, 0, 1, 2, 3, colEmb), 0x202);
    assert.strictEqual(BinEng.computeCellOffset(0x200, 1, 2, 2, 3, colEmb), 0x205);
  }

  console.log('4. Testing physical-to-raw inversion (linear, non-linear, out-of-range, non-invertible)...');
  {
    const lin = MathEng.invertToRaw('X*0.1 + 5', 17.5, { rawMin: 0, rawMax: 255 });
    assert.strictEqual(lin.ok, true);
    assert.strictEqual(lin.raw, 125);

    const oob = MathEng.invertToRaw('X*0.1', 50, { rawMin: 0, rawMax: 255 });
    assert.strictEqual(oob.ok, false);
    assert.strictEqual(oob.outOfRange, true);

    const recip = MathEng.invertToRaw('4096 / X', 16, { rawMin: 1, rawMax: 65535 });
    assert.strictEqual(recip.ok, true);
    assert.strictEqual(recip.raw, 256);

    const constEq = MathEng.invertToRaw('42', 10, { rawMin: 0, rawMax: 255 });
    assert.strictEqual(constEq.ok, false);
    assert.strictEqual(constEq.invertible, false);
  }

  console.log('5. Testing out-of-bounds read protection...');
  {
    const tiny = new Uint8Array(16);
    const r = BinEng.readRawScalar(tiny, 15, { elementSizeBits: 16, signed: false, lsbFirst: false });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.outOfBounds, true);
    assert.ok(r.error.includes('อ่านเกินขอบเขตไฟล์'));

    const neg = BinEng.readRawScalar(tiny, -2, { elementSizeBits: 8, signed: false });
    assert.strictEqual(neg.ok, false);
    assert.strictEqual(neg.outOfBounds, true);
  }

  console.log('6. Testing non-XML / encrypted XDF guard (including real 05 22 97 header)...');
  {
    const fakeEnc = new Uint8Array([0x05, 0x22, 0x97, 0x00, 0x00, 0x00, 0xAA, 0xBB]);
    const res1 = XdfEng.parseXdf(fakeEnc, 'locked.xdf');
    assert.strictEqual(res1.ok, false);
    assert.strictEqual(res1.error, 'ไฟล์ XDF นี้ไม่ใช่ XML ปกติ โปรแกรมเปิดไม่ได้');

    const badXml = '<XDFFORMAT><XDFTABLE><TITLE>broken</XDFFORMAT>';
    const res2 = XdfEng.parseXdf(badXml, 'corrupt.xdf');
    assert.strictEqual(res2.ok, false);
    assert.strictEqual(res2.error, 'ไฟล์ XDF นี้ไม่ใช่ XML ปกติ โปรแกรมเปิดไม่ได้');

    // Also check K3MH-T71-TH-01.xdf in data/ecm-library if present (handles both encrypted 05 22 97 and unencrypted XML)
    const realEncPath = path.resolve(__dirname, '../../data/ecm-library/0106A70D01_K3MH-T71_K3MH-T71-TH-01.xdf');
    if (fs.existsSync(realEncPath)) {
      const realBytes = fs.readFileSync(realEncPath);
      const isEncryptedBin = realBytes.length >= 3 && realBytes[0] === 0x05 && realBytes[1] === 0x22 && realBytes[2] === 0x97;
      const res3 = XdfEng.parseXdf(realBytes, 'K3MH-T71-TH-01.xdf');
      if (isEncryptedBin) {
        assert.strictEqual(res3.ok, false);
        assert.strictEqual(res3.error, 'ไฟล์ XDF นี้ไม่ใช่ XML ปกติ โปรแกรมเปิดไม่ได้');
      } else {
        assert.strictEqual(res3.ok, true);
      }
    }
  }

  console.log('7. Testing UTF-8 BOM Thai XDF XML, EMBEDDEDDATA/LABEL axes, Flags, Constants, ECM ID check, warnings & CSV...');
  {
    const xmlWithBom = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<XDFFORMAT version="1.70">
  <XDFHEADER>
    <DEFTITLE>Honda Test Thai XDF</DEFTITLE>
    <AUTHOR>Test</AUTHOR>
    <BASEOFFSET offset="0x0010" subtract="1" />
    <DEFAULTS datasizeinbits="16" sigdigits="3" outputtype="1" signed="0" lsbfirst="0" float="0" />
    <CATEGORY index="0x0" name="น้ำมันเชื้อเพลิง" />
    <CUSTOMHEADEREXT>ignored</CUSTOMHEADEREXT>
  </XDFHEADER>
  <XDFFLAG uniqueid="0x1">
    <TITLE>O2 SENSOR #1</TITLE>
    <EMBEDDEDDATA mmedaddress="0x0020" mmedelementsizebits="8" />
    <MASK>0x04</MASK>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x2">
    <TITLE>ID.0106A70D01</TITLE>
    <EMBEDDEDDATA mmedaddress="0x0021" mmedelementsizebits="8" />
    <MASK>0x01</MASK>
  </XDFFLAG>
  <XDFCONSTANT uniqueid="0x3">
    <TITLE>Limitter #1</TITLE>
    <UNITS>RPM</UNITS>
    <DECIMALPL>0</DECIMALPL>
    <EMBEDDEDDATA mmedaddress="0x0030" mmedelementsizebits="16" mmedtypeflags="0x00" />
    <MATH equation="X*1"><VAR id="X" /></MATH>
  </XDFCONSTANT>
  <XDFTABLE uniqueid="0x10">
    <TITLE>TPS vs RPM Load - หลัก</TITLE>
    <CATEGORYMEM index="0" category="1" />
    <XDFAXIS id="x">
      <indexcount>3</indexcount>
      <units>%</units>
      <decimalpl>1</decimalpl>
      <LABEL index="0" value="0.0" />
      <LABEL index="1" value="50.0" />
      <LABEL index="2" value="71.0" />
    </XDFAXIS>
    <XDFAXIS id="y">
      <indexcount>2</indexcount>
      <units>RPM</units>
      <decimalpl>0</decimalpl>
      <EMBEDDEDDATA mmedaddress="0x0040" mmedelementsizebits="16" mmedtypeflags="0x00" />
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <units>ms</units>
      <decimalpl>3</decimalpl>
      <EMBEDDEDDATA mmedaddress="0x0050" mmedelementsizebits="16" mmedrowcount="2" mmedcolcount="3" mmedtypeflags="0x00" />
      <MATH equation="X*0.001"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <XDFTABLE uniqueid="0x20">
    <TITLE>ECM ID</TITLE>
    <XDFAXIS id="x"><indexcount>5</indexcount></XDFAXIS>
    <XDFAXIS id="y"><indexcount>1</indexcount></XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedaddress="0x0070" mmedelementsizebits="8" mmedrowcount="1" mmedcolcount="5" mmedtypeflags="0x00" />
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <UNKNOWNFUTURETAG>skip safely</UNKNOWNFUTURETAG>
</XDFFORMAT>`;

    const xdf = XdfEng.parseXdf(Buffer.from(xmlWithBom, 'utf8'), 'thai_test.xdf');
    assert.strictEqual(xdf.ok, true);
    assert.strictEqual(xdf.report.counts.XDFFLAG, 2);
    assert.strictEqual(xdf.report.counts.XDFCONSTANT, 1);
    assert.strictEqual(xdf.report.counts.XDFTABLE, 2);
    assert.strictEqual(xdf.header.baseOffset.offset, 0x10);
    assert.strictEqual(xdf.header.baseOffset.subtract, true);
    assert.ok(xdf.warnings.some((w) => w.includes('UNKNOWNFUTURETAG')), 'Should warn on unknown tag');

    // Build matching .bin (remember BASEOFFSET subtract=0x10!)
    const bin = new Uint8Array(256);
    const dv = new DataView(bin.buffer);
    // Flag O2 @ 0x20 - 0x10 = 0x10 -> set bit 0x04
    bin[0x10] = 0x04;
    // Constant Limitter #1 @ 0x30 - 0x10 = 0x20 -> 10500 RPM
    dv.setUint16(0x20, 10500, false);
    // Y axis RPM @ 0x40 - 0x10 = 0x30 -> 1000, 9850
    dv.setUint16(0x30, 1000, false);
    dv.setUint16(0x32, 9850, false);
    // Z table 2x3 @ 0x50 - 0x10 = 0x40 -> 4709, 4904, 5113, ...
    [4709, 4904, 5113, 1038, 1500, 7484].forEach((v, i) => dv.setUint16(0x40 + i * 2, v, false));
    // ECM ID @ 0x70 - 0x10 = 0x60 -> 01 06 A7 0D 01 (matches flag ID.0106A70D01)
    [0x01, 0x06, 0xA7, 0x0D, 0x01].forEach((b, i) => { bin[0x60 + i] = b; });

    const flgRes = BinEng.readFlag(bin, xdf.flags[0], xdf);
    assert.strictEqual(flgRes.ok, true);
    assert.strictEqual(flgRes.isSet, true);

    const cstRes = BinEng.readConstant(bin, xdf.constants[0], xdf);
    assert.strictEqual(cstRes.ok, true);
    assert.strictEqual(cstRes.formatted, '10500');

    const tblRes = BinEng.readTable(bin, xdf.tables[0], xdf);
    assert.strictEqual(tblRes.ok, true);
    assert.deepStrictEqual(tblRes.xAxis.labels, ['0.0', '50.0', '71.0']);
    assert.deepStrictEqual(tblRes.yAxis.labels, ['1000', '9850']);
    assert.strictEqual(tblRes.formattedValues[0][0], '4.709');
    assert.strictEqual(tblRes.formattedValues[0][1], '4.904');
    assert.strictEqual(tblRes.formattedValues[1][2], '7.484');

    // CSV Export check
    const csv = BinEng.exportTableToCsv(tblRes);
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes('1000,4.709,4.904,5.113'));
    assert.ok(csv.includes('9850,1.038,1.500,7.484'));

    // ECM ID match check -> PASS
    const ecmOk = BinEng.checkEcmIdConsistency(bin, xdf);
    assert.strictEqual(ecmOk.checked, true);
    assert.strictEqual(ecmOk.matched, true);

    // Mutate ECM ID byte -> MUST warn!
    bin[0x62] = 0x99;
    const ecmBad = BinEng.checkEcmIdConsistency(bin, xdf);
    assert.strictEqual(ecmBad.checked, true);
    assert.strictEqual(ecmBad.matched, false);
    assert.ok(ecmBad.warning.includes('0106990D01'));
  }

  console.log('8. Testing Windows-874 (legacy Thai) XDF decoding fallback...');
  {
    // Encode Thai text "ตารางไฟ" in Windows-874 (TIS-620):
    // ต=0xB5, า=0xD2, ร=0xC3, า=0xD2, ง=0xA7, ไ=0xE4, ฟ=0xBF
    const prefix = Buffer.from('<XDFFORMAT version="1.70"><XDFHEADER><DEFTITLE>', 'ascii');
    const thaiWin874 = Buffer.from([0xB5, 0xD2, 0xC3, 0xD2, 0xA7, 0xE4, 0xBF]);
    const suffix = Buffer.from('</DEFTITLE></XDFHEADER><XDFCONSTANT uniqueid="0x1"><TITLE>RPM</TITLE><EMBEDDEDDATA mmedaddress="0x00" mmedelementsizebits="8"/></XDFCONSTANT></XDFFORMAT>', 'ascii');
    const win874Bytes = new Uint8Array(Buffer.concat([prefix, thaiWin874, suffix]));

    const parsed874 = XdfEng.parseXdf(win874Bytes, 'legacy_thai.xdf');
    assert.strictEqual(parsed874.ok, true);
    assert.strictEqual(parsed874.header.title, 'ตารางไฟ');
    assert.strictEqual(parsed874.constants.length, 1);
  }

  console.log('9. Testing Latin-1/Win-1252-misdecoded Windows-874 Thai mojibake repair...');
  {
    assert.strictEqual(XdfEng.repairThaiMojibake('ÅçÍ¤âËÁ´#1'), 'ล็อคโหมด#1');
    assert.strictEqual(XdfEng.repairThaiMojibake('Â¡àÅÔ¡¢ÒµÑé§'), 'ยกเลิกขาตั้ง');
    assert.strictEqual(XdfEng.repairThaiMojibake('»Å´ÁÑ´ÊµÒÃì· #1'), 'ปลดมัดสตาร์ท #1');
    assert.strictEqual(XdfEng.repairThaiMojibake('Ingnition :ä¿-ËÅÑ¡'), 'Ingnition :ไฟ-หลัก');
    assert.strictEqual(XdfEng.repairThaiMojibake('ÅçÍ¤âËÁ´ 80°C'), 'ล็อคโหมด 80°C');
    assert.strictEqual(XdfEng.repairThaiMojibake('35×29 ±5% (µs)'), '35×29 ±5% (µs)');
    assert.strictEqual(XdfEng.repairThaiMojibake('café'), 'café');

    const mojibakeXml = `<XDFFORMAT version="1.70"><XDFHEADER><DEFTITLE>µÒÃÒ§ä¿</DEFTITLE></XDFHEADER><XDFFLAG uniqueid="0x1"><TITLE>Â¡àÅÔ¡¢ÒµÑé§</TITLE><EMBEDDEDDATA mmedaddress="0x00" mmedelementsizebits="8"/><MASK>0x01</MASK></XDFFLAG></XDFFORMAT>`;
    const parsedM = XdfEng.parseXdf(Buffer.from(mojibakeXml, 'utf8'), 'mojibake.xdf');
    assert.strictEqual(parsedM.ok, true);
    assert.strictEqual(parsedM.header.title, 'ตารางไฟ');
    assert.strictEqual(parsedM.flags[0].title, 'ยกเลิกขาตั้ง');
  }

  console.log('ALL PHASE 1 TESTS PASSED!');
}

run();
