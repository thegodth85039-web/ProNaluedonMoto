(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./xdfParser'));
  } else {
    root.CuwParser = factory(root.XdfParser);
  }
}(typeof self !== 'undefined' ? self : this, function (XdfParser) {
  'use strict';

  const DEMO_CWDEF_TEXT = `# ProNaluedon ECU Studio - Demo Definitions (IS300 / 2JZ-GE Gen 1 Denso Style)
# อ้างอิงโครงสร้างไฟล์ .cwdef จาก CUWEditor สำหรับโหมดสาธิตและการทดสอบ

[table example_enrichment_map]
name = ตารางชดเชยน้ำมัน (Fuel Enrichment Map)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x4000
rows = 7
cols = 8
type = u8
scale = 0.01
offset = 1
unit = x
row_stride = 8
x_address = 0x4100
x_type = u8
x_scale = 1.0
x_unit = % Load
y_address = 0x4200
y_type = u8
y_scale = 100
y_unit = rpm
note = ตารางตัวคูณการฉีดน้ำมันเชื้อเพลิงตามรอบเครื่องและโหลด

[table example_ignition_map]
name = ตารางองศาไฟจุดระเบิดหลัก (Main Ignition Timing)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x4500
rows = 7
cols = 8
type = i8
scale = 0.5
offset = 0
unit = deg BTDC
row_stride = 8
x_address = 0x4100
x_type = u8
x_scale = 1.0
x_unit = % Load
y_address = 0x4200
y_type = u8
y_scale = 100
y_unit = rpm
note = องศาไฟจุดระเบิดก่อนศูนย์ตายบน (BTDC)

[table example_vvt_position]
name = ตารางแปรผันวาล์ว VVT-i (Intake Camshaft Position)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x6000
rows = 10
cols = 8
type = u8
scale = 0.5
offset = 0
unit = deg CA
row_stride = 8
x_address = 0x6100
x_type = u8
x_scale = 1.0
x_unit = % Load
y_address = 0x6200
y_type = u8
y_scale = 100
y_unit = rpm
note = องศาการเดินหน้าของเพลาลูกเบี้ยวไอดี VVT-i

[table example_rev_limit]
name = ขีดจำกัดรอบเครื่องยนต์สูงสุด (Rev Limit)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x5000
rows = 1
cols = 1
type = u8
scale = 100
offset = 0
unit = rpm
note = รอบตัดสูงสุดของเครื่องยนต์ (2JZ-GE เดิม ~6,800 RPM)

[table example_spark_correction]
name = ชดเชยไฟจุดระเบิดตามอุณหภูมิน้ำ (Spark Correction vs ECT)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x7000
rows = 6
cols = 5
type = i8
scale = 0.5
offset = 0
unit = deg
row_stride = 5
x_address = 0x7100
x_type = u8
x_scale = 1.0
x_offset = -40
x_unit = deg C
y_address = 0x7200
y_type = u8
y_scale = 100
y_unit = rpm
note = ปรับลด/เพิ่มองศาไฟเมื่อน้ำหล่อเย็นเย็นหรือร้อนจัด

[table example_sensor_curve]
name = เส้นโค้งแปลงค่าเซนเซอร์อุณหภูมิน้ำ (ECT Sensor Curve)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x8000
rows = 1
cols = 12
type = i16le
scale = 0.1
offset = 0
unit = deg C
x_address = 0x8100
x_type = u16le
x_scale = 1
x_unit = ADC
note = แปลงค่า ADC จากเซนเซอร์อุณหภูมิเป็นองศาเซลเซียส

[table example_torque_request]
name = ตารางคันเร่งไฟฟ้า / คำขอแรงบิด (Requested Torque ETCS-i)
cpu = CPU01
cal = 89663-53082-DEMO
address = 0x9000
rows = 8
cols = 8
type = u8
scale = 0.5
offset = 0
unit = % Torque
row_stride = 8
x_address = 0x9100
x_type = u8
x_scale = 1.0
x_unit = % Pedal
y_address = 0x9200
y_type = u8
y_scale = 100
y_unit = rpm
note = ความสัมพันธ์ระหว่างองศาคันเร่ง รอบเครื่อง และแรงบิดที่สั่งเปิดลิ้นไฟฟ้า
`;

  const DEMO_DTC_SLOTS = [
    { code: 'P0135', address: 0x9800, label: 'O2 Heater Bank 1 Sensor 1' },
    { code: 'P0141', address: 0x9801, label: 'O2 Heater Bank 1 Sensor 2' },
    { code: 'P0420', address: 0x9802, label: 'Catalyst System Efficiency B1' },
    { code: 'P0430', address: 0x9803, label: 'Catalyst System Efficiency B2' },
    { code: 'P0440', address: 0x9804, label: 'EVAP Emission Control System' },
    { code: 'P0446', address: 0x9805, label: 'EVAP Vent Control Circuit' },
    { code: 'P1349', address: 0x9806, label: 'VVT-i System Malfunction' },
    { code: 'P0500', address: 0x9807, label: 'Vehicle Speed Sensor' }
  ];

  function typeSize(type) {
    switch (String(type || 'u8').toLowerCase()) {
      case 'u16le':
      case 'u16be':
      case 'i16le':
      case 'i16be':
        return 2;
      case 'u32le':
      case 'u32be':
      case 'i32le':
      case 'i32be':
      case 'f32le':
      case 'f32be':
        return 4;
      default:
        return 1;
    }
  }

  function readTypedValue(bytes, offset, type) {
    if (!bytes || offset < 0 || offset + typeSize(type) > bytes.length) return 0;
    const t = String(type || 'u8').toLowerCase();
    const b0 = bytes[offset];
    if (t === 'u8') return b0;
    if (t === 'i8') return b0 > 127 ? b0 - 256 : b0;
    const b1 = bytes[offset + 1];
    if (t === 'u16le') return b0 | (b1 << 8);
    if (t === 'u16be') return (b0 << 8) | b1;
    if (t === 'i16le') {
      const v = b0 | (b1 << 8);
      return v > 32767 ? v - 65536 : v;
    }
    if (t === 'i16be') {
      const v = (b0 << 8) | b1;
      return v > 32767 ? v - 65536 : v;
    }
    if (t === 'u32le') {
      return (b0 | (b1 << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
    }
    if (t === 'u32be') {
      return ((b0 << 24) | (b1 << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
    }
    if (t === 'i32le') {
      return (b0 | (b1 << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) | 0;
    }
    if (t === 'i32be') {
      return ((b0 << 24) | (b1 << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) | 0;
    }
    if (t === 'f32le' || t === 'f32be') {
      const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
      const val = dv.getFloat32(0, t === 'f32le');
      return Number.isFinite(val) ? val : 0;
    }
    return b0;
  }

  function writeTypedValue(bytes, offset, type, rawVal) {
    const size = typeSize(type);
    if (!bytes || offset < 0 || offset + size > bytes.length) return false;
    const t = String(type || 'u8').toLowerCase();
    if (t === 'f32le' || t === 'f32be') {
      const dv = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
      dv.setFloat32(0, Number(rawVal) || 0, t === 'f32le');
      return true;
    }
    let v = Math.round(Number(rawVal) || 0);
    if (t === 'u8') {
      bytes[offset] = Math.max(0, Math.min(255, v));
    } else if (t === 'i8') {
      v = Math.max(-128, Math.min(127, v));
      bytes[offset] = v < 0 ? 256 + v : v;
    } else if (t === 'u16le') {
      v = Math.max(0, Math.min(65535, v));
      bytes[offset] = v & 0xff;
      bytes[offset + 1] = (v >> 8) & 0xff;
    } else if (t === 'u16be') {
      v = Math.max(0, Math.min(65535, v));
      bytes[offset] = (v >> 8) & 0xff;
      bytes[offset + 1] = v & 0xff;
    } else if (t === 'i16le') {
      v = Math.max(-32768, Math.min(32767, v));
      const u = v < 0 ? 65536 + v : v;
      bytes[offset] = u & 0xff;
      bytes[offset + 1] = (u >> 8) & 0xff;
    } else if (t === 'i16be') {
      v = Math.max(-32768, Math.min(32767, v));
      const u = v < 0 ? 65536 + v : v;
      bytes[offset] = (u >> 8) & 0xff;
      bytes[offset + 1] = u & 0xff;
    } else if (t === 'u32le' || t === 'i32le') {
      v = t === 'i32le' ? (Math.max(-2147483648, Math.min(2147483647, v)) | 0) : (v >>> 0);
      bytes[offset] = v & 0xff;
      bytes[offset + 1] = (v >> 8) & 0xff;
      bytes[offset + 2] = (v >> 16) & 0xff;
      bytes[offset + 3] = (v >> 24) & 0xff;
    } else if (t === 'u32be' || t === 'i32be') {
      v = t === 'i32be' ? (Math.max(-2147483648, Math.min(2147483647, v)) | 0) : (v >>> 0);
      bytes[offset] = (v >> 24) & 0xff;
      bytes[offset + 1] = (v >> 16) & 0xff;
      bytes[offset + 2] = (v >> 8) & 0xff;
      bytes[offset + 3] = v & 0xff;
    }
    return true;
  }

  function parseNumber(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const s = String(val).trim();
    if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    const n = Number(s);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseCwdef(text) {
    const lines = String(text || '').split(/\r?\n/);
    const tables = [];
    let current = null;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith(';')) continue;

      const secMatch = line.match(/^\[table\s+([^\]]+)\]$/i);
      if (secMatch) {
        if (current) tables.push(finalizeTableDef(current));
        current = { id: secMatch[1].trim() };
        continue;
      }

      if (!current) continue;
      const eqIdx = line.indexOf('=');
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim().toLowerCase();
      const val = line.slice(eqIdx + 1).trim();
      current[key] = val;
    }
    if (current) tables.push(finalizeTableDef(current));
    return tables;
  }

  function finalizeTableDef(raw) {
    const type = (raw.type || 'u8').toLowerCase();
    const elemBytes = typeSize(type);
    const cols = Math.max(1, parseNumber(raw.cols, 1));
    const rows = Math.max(1, parseNumber(raw.rows, 1));
    return {
      id: raw.id,
      name: raw.name || raw.id,
      cpu: raw.cpu || 'CPU01',
      cal: raw.cal || 'UNKNOWN',
      address: parseNumber(raw.address, 0),
      rows,
      cols,
      type,
      scale: parseNumber(raw.scale, 1),
      offset: parseNumber(raw.offset, 0),
      unit: raw.unit || '',
      row_stride: parseNumber(raw.row_stride, cols * elemBytes),
      x_address: raw.x_address !== undefined ? parseNumber(raw.x_address, null) : null,
      x_type: (raw.x_type || 'u8').toLowerCase(),
      x_scale: parseNumber(raw.x_scale, 1),
      x_offset: parseNumber(raw.x_offset, 0),
      x_unit: raw.x_unit || '',
      x_stride: raw.x_stride !== undefined ? parseNumber(raw.x_stride, null) : null,
      y_address: raw.y_address !== undefined ? parseNumber(raw.y_address, null) : null,
      y_type: (raw.y_type || 'u8').toLowerCase(),
      y_scale: parseNumber(raw.y_scale, 1),
      y_offset: parseNumber(raw.y_offset, 0),
      y_unit: raw.y_unit || '',
      y_stride: raw.y_stride !== undefined ? parseNumber(raw.y_stride, null) : null,
      note: raw.note || ''
    };
  }

  function computeChecksum32(bytes, excludeRange) {
    let sum = 0;
    const startEx = excludeRange ? excludeRange[0] : -1;
    const endEx = excludeRange ? excludeRange[1] : -1;
    for (let i = 0; i < bytes.length; i++) {
      if (i >= startEx && i < endEx) continue;
      sum = (sum + bytes[i]) >>> 0;
    }
    return sum >>> 0;
  }

  function parseCuwBuffer(inputBuffer, fileName) {
    const bytes = inputBuffer instanceof Uint8Array ? new Uint8Array(inputBuffer) : new Uint8Array(inputBuffer || 0);
    const meta = {
      fileName: fileName || 'untitled.cuw',
      format: 'BIN',
      calibrationId: 'UNKNOWN',
      model: 'Toyota / Lexus Denso ECU',
      partNumber: '-',
      target: 'Gen 1 Denso',
      headerSize: 0,
      hasChecksumField: false,
      checksumAddress: null,
      storedChecksum: null,
      calculatedChecksum: 0,
      checksumValid: true
    };

    // Check for our structured header or real Toyota CUW ASCII metadata header
    const probeLen = Math.min(bytes.length, 512);
    let asciiText = '';
    for (let i = 0; i < probeLen; i++) {
      const c = bytes[i];
      asciiText += (c === 10 || c === 13 || (c >= 32 && c <= 126)) ? String.fromCharCode(c) : '\x00';
    }

    const binMarker = '---BIN_START---\n';
    const markerIdx = asciiText.indexOf(binMarker);
    if (markerIdx !== -1) {
      meta.format = 'CUW (Structured)';
      meta.headerSize = markerIdx + binMarker.length;
      const headerStr = asciiText.slice(0, markerIdx);
      for (const line of headerStr.split(/\r?\n/)) {
        const idx = line.indexOf('=');
        if (idx === -1) continue;
        const k = line.slice(0, idx).trim().toUpperCase();
        const v = line.slice(idx + 1).trim();
        if (k === 'CALIBRATION' || k === 'CAL_ID') meta.calibrationId = v;
        if (k === 'MODEL') meta.model = v;
        if (k === 'PART_NUMBER') meta.partNumber = v;
        if (k === 'TARGET') meta.target = v;
        if (k === 'CHECKSUM_OFFSET') meta.checksumAddress = parseNumber(v, null);
      }
    } else {
      // Heuristic scan for real .cuw ASCII key/value metadata at start of file
      const calMatch = asciiText.match(/(?:Calibration|CAL\s*ID|8966[0-9A-Z-]{3,12})/i);
      if (calMatch) {
        meta.calibrationId = calMatch[0].replace(/^Calibration[:=\s]*/i, '').trim();
      }
      if (String(fileName || '').toLowerCase().endsWith('.cuw')) {
        meta.format = 'CUW';
      }
      // Also look for Toyota part number anywhere in first 2KB
      if (meta.calibrationId === 'UNKNOWN') {
        const limit = Math.min(bytes.length, 4096);
        let fullProbe = '';
        for (let i = 0; i < limit; i++) {
          const c = bytes[i];
          fullProbe += (c >= 32 && c <= 126) ? String.fromCharCode(c) : ' ';
        }
        const m = fullProbe.match(/8966[0-9A-Z]-[0-9A-Z]{4,6}/i);
        if (m) meta.calibrationId = m[0];
      }
    }

    const headerBytes = bytes.slice(0, meta.headerSize);
    const romBytes = bytes.slice(meta.headerSize);

    if (meta.checksumAddress !== null && meta.checksumAddress + 4 <= romBytes.length) {
      meta.hasChecksumField = true;
      meta.storedChecksum = readTypedValue(romBytes, meta.checksumAddress, 'u32le');
      meta.calculatedChecksum = computeChecksum32(romBytes, [meta.checksumAddress, meta.checksumAddress + 4]);
      meta.checksumValid = meta.storedChecksum === meta.calculatedChecksum;
    } else {
      meta.calculatedChecksum = computeChecksum32(romBytes);
      meta.storedChecksum = meta.calculatedChecksum;
      meta.checksumValid = true;
    }

    return {
      meta,
      headerBytes,
      romBytes
    };
  }

  function exportCuwBuffer(parsedCuw) {
    const rom = new Uint8Array(parsedCuw.romBytes);
    const hdr = parsedCuw.headerBytes || new Uint8Array(0);

    if (parsedCuw.meta && parsedCuw.meta.hasChecksumField && parsedCuw.meta.checksumAddress !== null) {
      const addr = parsedCuw.meta.checksumAddress;
      const newSum = computeChecksum32(rom, [addr, addr + 4]);
      writeTypedValue(rom, addr, 'u32le', newSum);
      parsedCuw.meta.storedChecksum = newSum;
      parsedCuw.meta.calculatedChecksum = newSum;
      parsedCuw.meta.checksumValid = true;
    } else if (parsedCuw.meta) {
      const newSum = computeChecksum32(rom);
      parsedCuw.meta.calculatedChecksum = newSum;
      parsedCuw.meta.storedChecksum = newSum;
    }

    const out = new Uint8Array(hdr.length + rom.length);
    out.set(hdr, 0);
    out.set(rom, hdr.length);
    return out;
  }

  function roundVal(val, scale, explicitDecimals) {
    const dec = explicitDecimals !== undefined && explicitDecimals !== null
      ? Math.max(0, Math.min(6, explicitDecimals))
      : (Math.abs(scale) < 0.05 ? 3 : Math.abs(scale) < 0.5 ? 2 : 1);
    const factor = Math.pow(10, dec);
    return Math.round(val * factor) / factor;
  }

  function readAxis(romBytes, address, count, type, scale, offset, explicitStride, staticAxis, equation, explicitDecimals, mathVars, contextMap) {
    if (Array.isArray(staticAxis) && staticAxis.length > 0) {
      return Array.from({ length: count }, (_, i) => (
        staticAxis[i] !== undefined ? staticAxis[i] : i + 1
      ));
    }
    if (address === null || address === undefined) {
      return Array.from({ length: count }, (_, i) => i + 1);
    }
    const romLen = romBytes ? romBytes.length : 0;
    const elemSize = typeSize(type);
    const stride = explicitStride !== null && explicitStride !== undefined ? explicitStride : elemSize;
    const varValues = (Array.isArray(mathVars) && mathVars.length)
      ? resolveTableMathVars(romBytes, { mathVars }, contextMap, null)
      : null;
    const values = [];
    for (let i = 0; i < count; i++) {
      const addr = address + i * stride;
      if (!Number.isInteger(addr) || addr < 0 || addr + elemSize > romLen) {
        values.push('ERR');
        continue;
      }
      const raw = readTypedValue(romBytes, addr, type);
      const phys = (equation && XdfParser)
        ? XdfParser.evalMathEquation(equation, raw, varValues, { strict: true })
        : (raw * scale + offset);
      if (!Number.isFinite(phys)) {
        values.push('ERR');
        continue;
      }
      values.push(roundVal(phys, scale, explicitDecimals));
    }
    return values;
  }

  function cellOffset(tableDef, row, col) {
    const elemSize = typeSize(tableDef.type);
    if (tableDef.colMajor) {
      return tableDef.address + (col * tableDef.rows + row) * elemSize;
    }
    const stride = tableDef.row_stride || tableDef.cols * elemSize;
    return tableDef.address + row * stride + col * elemSize;
  }

  function getRawBoundsForType(typeStr) {
    switch (String(typeStr || 'u8').toLowerCase()) {
      case 'i8': return [-128, 127];
      case 'u16le':
      case 'u16be': return [0, 65535];
      case 'i16le':
      case 'i16be': return [-32768, 32767];
      case 'u32le':
      case 'u32be': return [0, 4294967295];
      case 'i32le':
      case 'i32be': return [-2147483648, 2147483647];
      case 'f32le':
      case 'f32be': return [-1e6, 1e6];
      default: return [0, 255];
    }
  }

  function resolveTableMathVars(romBytes, tableDef, contextMap, visited) {
    const vars = tableDef && Array.isArray(tableDef.mathVars) ? tableDef.mathVars : [];
    if (!vars.length || !romBytes) return null;
    const seen = visited || new Set();
    if (tableDef.uniqueId) seen.add(String(tableDef.uniqueId).trim().toLowerCase());
    const out = {};
    for (const v of vars) {
      if (!v || !v.id) continue;
      const key = String(v.id).toLowerCase();
      if (v.type === 'link' && v.linkid && contextMap instanceof Map) {
        const refId = String(v.linkid).trim().toLowerCase();
        if (seen.has(refId)) continue;
        const targetItem = contextMap.get(refId);
        if (targetItem && (targetItem.kind === 'constant' || targetItem.kind === 'table')) {
          const nextSeen = new Set(seen);
          nextSeen.add(refId);
          const refTbl = readTable(romBytes, targetItem, contextMap, nextSeen);
          if (refTbl && refTbl.values && refTbl.values[0] && refTbl.values[0][0] !== undefined) {
            out[key] = Number(refTbl.values[0][0]);
          }
        }
      } else if (v.type === 'address' && Number.isInteger(v.address) && v.address >= 0 && v.address < romBytes.length) {
        const bits = Number(v.sizeinbits) || 8;
        const t = bits === 32 ? 'u32le' : (bits === 16 ? 'u16le' : 'u8');
        out[key] = readTypedValue(romBytes, v.address, t);
      }
    }
    return Object.keys(out).length ? out : null;
  }

  function readTable(romBytes, tableDef, contextMap = null, visited = null) {
    const grid = [];
    const rawGrid = [];
    const errGrid = [];
    const axisErrors = [];
    let errorCount = 0;
    let min = Infinity;
    let max = -Infinity;
    const romLen = romBytes ? romBytes.length : 0;
    const elemSize = typeSize(tableDef.type);
    const rows = Number.isInteger(tableDef.rows) && tableDef.rows > 0 ? tableDef.rows : 0;
    const cols = Number.isInteger(tableDef.cols) && tableDef.cols > 0 ? tableDef.cols : 0;

    if (rows <= 0 || cols <= 0) {
      axisErrors.push('ขนาดตารางไม่ถูกต้อง (rows/cols <= 0)');
    }

    const mathVarValues = resolveTableMathVars(romBytes, tableDef, contextMap, visited);

    for (let r = 0; r < rows; r++) {
      const rowVals = [];
      const rowRaw = [];
      const rowErrs = [];
      for (let c = 0; c < cols; c++) {
        const addr = cellOffset(tableDef, r, c);
        if (!Number.isInteger(addr) || addr < 0 || addr + elemSize > romLen) {
          rowRaw.push(NaN);
          rowVals.push(NaN);
          rowErrs.push(`ที่อยู่ 0x${Math.max(0, Number(addr) || 0).toString(16).toUpperCase()} เกินขนาดไฟล์ (${romLen} bytes)`);
          errorCount += 1;
          continue;
        }
        const raw = readTypedValue(romBytes, addr, tableDef.type);
        let rawPhys;
        try {
          rawPhys = (tableDef.equation && XdfParser)
            ? XdfParser.evalMathEquation(tableDef.equation, raw, mathVarValues, { strict: true })
            : (raw * tableDef.scale + tableDef.offset);
        } catch (_) {
          rawPhys = NaN;
        }
        if (!Number.isFinite(rawPhys)) {
          rowRaw.push(raw);
          rowVals.push(NaN);
          rowErrs.push(`สูตรคำนวณ "${tableDef.equation || 'scale/offset'}" ให้ค่าไม่ถูกต้อง (NaN/Infinity)`);
          errorCount += 1;
          continue;
        }
        const phys = roundVal(rawPhys, tableDef.scale, tableDef.decimalpl);
        rowRaw.push(raw);
        rowVals.push(phys);
        rowErrs.push(null);
        if (phys < min) min = phys;
        if (phys > max) max = phys;
      }
      grid.push(rowVals);
      rawGrid.push(rowRaw);
      errGrid.push(rowErrs);
    }

    if (tableDef.x_address !== null && tableDef.x_address !== undefined && (!Array.isArray(tableDef.staticXAxis) || !tableDef.staticXAxis.length)) {
      const xStride = tableDef.x_stride !== null && tableDef.x_stride !== undefined ? tableDef.x_stride : typeSize(tableDef.x_type);
      const xEnd = tableDef.x_address + Math.max(0, cols - 1) * xStride + typeSize(tableDef.x_type);
      if (tableDef.x_address < 0 || xEnd > romLen) {
        axisErrors.push(`แกน X (0x${Math.max(0, tableDef.x_address).toString(16).toUpperCase()}) เกินขนาดไฟล์ .bin`);
      }
    }
    if (tableDef.y_address !== null && tableDef.y_address !== undefined && (!Array.isArray(tableDef.staticYAxis) || !tableDef.staticYAxis.length)) {
      const yStride = tableDef.y_stride !== null && tableDef.y_stride !== undefined ? tableDef.y_stride : typeSize(tableDef.y_type);
      const yEnd = tableDef.y_address + Math.max(0, rows - 1) * yStride + typeSize(tableDef.y_type);
      if (tableDef.y_address < 0 || yEnd > romLen) {
        axisErrors.push(`แกน Y (0x${Math.max(0, tableDef.y_address).toString(16).toUpperCase()}) เกินขนาดไฟล์ .bin`);
      }
    }

    const xAxis = readAxis(
      romBytes,
      tableDef.x_address,
      cols,
      tableDef.x_type,
      tableDef.x_scale,
      tableDef.x_offset,
      tableDef.x_stride,
      tableDef.staticXAxis,
      tableDef.x_equation,
      tableDef.x_decimalpl,
      tableDef.x_mathVars,
      contextMap
    );
    const yAxis = readAxis(
      romBytes,
      tableDef.y_address,
      rows,
      tableDef.y_type,
      tableDef.y_scale,
      tableDef.y_offset,
      tableDef.y_stride,
      tableDef.staticYAxis,
      tableDef.y_equation,
      tableDef.y_decimalpl,
      tableDef.y_mathVars,
      contextMap
    );

    return {
      def: tableDef,
      values: grid,
      rawValues: rawGrid,
      errors: errGrid,
      errorCount,
      axisErrors,
      hasErrors: errorCount > 0 || axisErrors.length > 0,
      xAxis,
      yAxis,
      min: Number.isFinite(min) ? min : 0,
      max: Number.isFinite(max) ? max : 0
    };
  }

  function writeTableCell(romBytes, tableDef, row, col, physicalValue, contextMap = null) {
    if (!romBytes || !tableDef) return false;
    if (row < 0 || row >= tableDef.rows || col < 0 || col >= tableDef.cols) return false;
    if (!Number.isFinite(Number(physicalValue))) return false;
    const elemSize = typeSize(tableDef.type);
    const addr = cellOffset(tableDef, row, col);
    if (!Number.isInteger(addr) || addr < 0 || addr + elemSize > romBytes.length) return false;
    const mathVarValues = resolveTableMathVars(romBytes, tableDef, contextMap, null);
    let raw;
    if (tableDef.equation && XdfParser) {
      raw = XdfParser.invertMathEquation(
        tableDef.equation,
        Number(physicalValue),
        mathVarValues,
        getRawBoundsForType(tableDef.type)
      );
    } else {
      const scale = tableDef.scale || 1;
      raw = (Number(physicalValue) - (tableDef.offset || 0)) / scale;
    }
    if (!Number.isFinite(raw)) return false;
    if (!String(tableDef.type || '').startsWith('f32')) {
      raw = Math.round(raw);
    }
    return writeTypedValue(romBytes, addr, tableDef.type, raw);
  }

  function compareCuw(baseCuw, modCuw, tableDefs) {
    const baseRom = baseCuw.romBytes;
    const modRom = modCuw.romBytes;
    const minLen = Math.min(baseRom.length, modRom.length);
    let rawDiffBytes = Math.abs(baseRom.length - modRom.length);
    for (let i = 0; i < minLen; i++) {
      if (baseRom[i] !== modRom[i]) rawDiffBytes++;
    }

    const tableDiffs = [];
    for (const def of tableDefs || []) {
      const tA = readTable(baseRom, def);
      const tB = readTable(modRom, def);
      const cells = [];
      for (let r = 0; r < def.rows; r++) {
        for (let c = 0; c < def.cols; c++) {
          const vA = tA.values[r][c];
          const vB = tB.values[r][c];
          if (vA !== vB) {
            cells.push({
              row: r,
              col: c,
              yLabel: tA.yAxis[r],
              xLabel: tA.xAxis[c],
              oldVal: vA,
              newVal: vB,
              delta: roundVal(vB - vA, def.scale)
            });
          }
        }
      }
      if (cells.length > 0) {
        tableDiffs.push({
          tableId: def.id,
          tableName: def.name,
          unit: def.unit,
          changedCount: cells.length,
          cells
        });
      }
    }

    return {
      rawDiffBytes,
      totalTablesChanged: tableDiffs.length,
      tableDiffs
    };
  }

  function encodeAscii(str) {
    const arr = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      arr[i] = str.charCodeAt(i) & 0xff;
    }
    return arr;
  }

  function createDemoCuw(variant) {
    const isStage1 = variant === 'stage1';
    const calId = isStage1 ? '89663-53082-STG1' : '89663-53082-DEMO';
    const headerStr = [
      'CUW_DEMO_CONTAINER=1',
      `CALIBRATION=${calId}`,
      'MODEL=Lexus IS300 / Toyota Altezza Gita (JCE10)',
      'PART_NUMBER=89661-53170',
      'TARGET=2JZ-GE VVT-i (Gen 1 Denso ECU)',
      'CHECKSUM_OFFSET=0xFFFC',
      '---BIN_START---\n'
    ].join('\n');

    const headerBytes = encodeAscii(headerStr);
    const romSize = 65536;
    const rom = new Uint8Array(romSize);
    rom.fill(0xff);

    // Put readable strings in ROM area for Hex Viewer discovery
    const banner = encodeAscii(`TOYOTA DENSO GEN1 ${calId} 2JZ-GE VVTI `);
    rom.set(banner, 0x0100);

    const defs = parseCwdef(DEMO_CWDEF_TEXT);
    const loadAxis = [15, 25, 35, 50, 65, 80, 90, 100];
    const rpmAxis7 = [8, 12, 20, 30, 42, 56, 68]; // x100 = 800..6800 RPM
    const rpmAxis10 = [8, 12, 18, 24, 30, 38, 46, 54, 62, 68];
    const rpmAxis8 = [8, 14, 22, 30, 40, 50, 60, 68];

    // Write shared X/Y axes for enrichment & ignition
    loadAxis.forEach((v, i) => writeTypedValue(rom, 0x4100 + i, 'u8', v));
    rpmAxis7.forEach((v, i) => writeTypedValue(rom, 0x4200 + i, 'u8', v));

    // Fuel Enrichment (7x8), scale=0.01, offset=1 => physical = 1 + raw*0.01
    const fuelDef = defs.find(d => d.id === 'example_enrichment_map');
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 8; c++) {
        let val = 1.0;
        if (c >= 4) val += (c - 3) * 0.035 + r * 0.015;
        if (isStage1 && c >= 5 && r >= 3) val -= 0.02; // slightly leaner Stage 1 WOT
        writeTableCell(rom, fuelDef, r, c, val);
      }
    }

    // Ignition Timing (7x8), i8 scale=0.5 => deg BTDC
    const ignDef = defs.find(d => d.id === 'example_ignition_map');
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 8; c++) {
        let deg = 12 + r * 3.5 - c * 1.8;
        if (r === 0 && c <= 1) deg = 11.5; // idle
        if (isStage1 && r >= 2 && c >= 3) deg += 2.0; // +2 deg Stage 1 timing
        writeTableCell(rom, ignDef, r, c, Math.max(4, Math.min(42, deg)));
      }
    }

    // VVT-i Intake Camshaft (10x8)
    loadAxis.forEach((v, i) => writeTypedValue(rom, 0x6100 + i, 'u8', v));
    rpmAxis10.forEach((v, i) => writeTypedValue(rom, 0x6200 + i, 'u8', v));
    const vvtDef = defs.find(d => d.id === 'example_vvt_position');
    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 8; c++) {
        let cam = 0;
        if (r >= 1 && r <= 7) {
          cam = Math.sin(((r - 0.5) / 7) * Math.PI) * (18 + c * 1.5);
        } else if (r >= 8) {
          cam = 10 + c * 0.5;
        }
        if (isStage1 && r >= 2 && r <= 6 && c >= 3) cam += 3.0;
        writeTableCell(rom, vvtDef, r, c, Math.max(0, Math.min(35, cam)));
      }
    }

    // Rev Limit (1x1), scale=100
    const revDef = defs.find(d => d.id === 'example_rev_limit');
    writeTableCell(rom, revDef, 0, 0, isStage1 ? 7200 : 6800);

    // Spark Correction vs Coolant (6x5)
    const ectAxis = [20, 60, 100, 130, 145]; // -40 offset => -20, 20, 60, 90, 105 deg C
    const rpmAxis6 = [8, 16, 26, 38, 52, 65];
    ectAxis.forEach((v, i) => writeTypedValue(rom, 0x7100 + i, 'u8', v));
    rpmAxis6.forEach((v, i) => writeTypedValue(rom, 0x7200 + i, 'u8', v));
    const sparkCorrDef = defs.find(d => d.id === 'example_spark_correction');
    const corrCols = [2.5, 1.0, 0.0, -0.5, -3.5];
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 5; c++) {
        writeTableCell(rom, sparkCorrDef, r, c, corrCols[c] - (c === 4 ? r * 0.5 : 0));
      }
    }

    // Coolant Sensor Curve (1x12)
    const sensorDef = defs.find(d => d.id === 'example_sensor_curve');
    for (let c = 0; c < 12; c++) {
      const adc = 200 + c * 320;
      const tempC = 115 - c * 12;
      writeTypedValue(rom, 0x8100 + c * 2, 'u16le', adc);
      writeTableCell(rom, sensorDef, 0, c, tempC);
    }

    // Torque Request (8x8)
    const pedalAxis = [0, 10, 20, 35, 50, 70, 85, 100];
    pedalAxis.forEach((v, i) => writeTypedValue(rom, 0x9100 + i, 'u8', v));
    rpmAxis8.forEach((v, i) => writeTypedValue(rom, 0x9200 + i, 'u8', v));
    const torqueDef = defs.find(d => d.id === 'example_torque_request');
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        let trq = pedalAxis[c] * (0.95 - r * 0.02);
        if (isStage1 && c >= 2 && c <= 6) trq = Math.min(100, trq * 1.08);
        writeTableCell(rom, torqueDef, r, c, trq);
      }
    }

    // DTC Enable/Disable switches (1 = Enabled, 0 = Suppressed)
    DEMO_DTC_SLOTS.forEach((slot) => {
      const enabled = (isStage1 && (slot.code === 'P0420' || slot.code === 'P0430')) ? 0 : 1;
      rom[slot.address] = enabled;
    });

    // Write valid checksum at 0xFFFC
    const sum = computeChecksum32(rom, [0xfffc, 0x10000]);
    writeTypedValue(rom, 0xfffc, 'u32le', sum);

    const full = new Uint8Array(headerBytes.length + rom.length);
    full.set(headerBytes, 0);
    full.set(rom, headerBytes.length);

    const fileName = isStage1 ? 'IS300_2JZGE_Stage1_Demo.cuw' : 'IS300_2JZGE_Stock_Demo.cuw';
    const parsed = parseCuwBuffer(full, fileName);
    return {
      parsed,
      cwdefText: DEMO_CWDEF_TEXT,
      tables: defs
    };
  }

  function readDemoDtcSwitches(romBytes) {
    return DEMO_DTC_SLOTS.map(slot => ({
      code: slot.code,
      address: slot.address,
      label: slot.label,
      enabled: romBytes && slot.address < romBytes.length ? romBytes[slot.address] !== 0 : true
    }));
  }

  function toggleDemoDtcSwitch(romBytes, address, enabled) {
    if (!romBytes || address < 0 || address >= romBytes.length) return false;
    romBytes[address] = enabled ? 1 : 0;
    return true;
  }

  function readFlag(romBytes, flagDef) {
    if (!romBytes || !flagDef || flagDef.address < 0) return false;
    const val = readTypedValue(romBytes, flagDef.address, flagDef.type || 'u8');
    const mask = flagDef.mask !== undefined ? flagDef.mask : 0x01;
    return (val & mask) !== 0;
  }

  function writeFlag(romBytes, flagDef, enabled) {
    if (!romBytes || !flagDef || flagDef.address < 0) return false;
    const type = flagDef.type || 'u8';
    const cur = readTypedValue(romBytes, flagDef.address, type);
    const mask = flagDef.mask !== undefined ? flagDef.mask : 0x01;
    const next = enabled ? (cur | mask) : (cur & ~mask);
    return writeTypedValue(romBytes, flagDef.address, type, next);
  }

  /**
   * Check whether a TunerPro XDFPATCH is currently 'applied', 'stock', 'partial', or 'unknown'.
   */
  function readPatchStatus(romBytes, patchDef) {
    if (!romBytes || !patchDef || !Array.isArray(patchDef.entries) || !patchDef.entries.length) {
      return 'unknown';
    }
    let allPatch = true;
    let allBase = true;
    let hasBase = false;
    let anyPatch = false;

    for (const entry of patchDef.entries) {
      const pBytes = entry.patchBytes || [];
      const bBytes = entry.baseBytes || [];
      if (bBytes.length > 0) hasBase = true;

      for (let i = 0; i < pBytes.length; i++) {
        const addr = entry.address + i;
        if (addr < 0 || addr >= romBytes.length || romBytes[addr] !== pBytes[i]) {
          allPatch = false;
        } else {
          anyPatch = true;
        }
      }

      if (bBytes.length > 0) {
        for (let i = 0; i < bBytes.length; i++) {
          const addr = entry.address + i;
          if (addr < 0 || addr >= romBytes.length || romBytes[addr] !== bBytes[i]) {
            allBase = false;
          }
        }
      } else {
        allBase = false;
      }
    }

    if (allPatch) return 'applied';
    if (hasBase && allBase) return 'stock';
    if (anyPatch) return 'partial';
    return 'unknown';
  }

  /**
   * Apply or revert a TunerPro XDFPATCH inside romBytes.
   */
  function applyPatch(romBytes, patchDef, mode = 'apply') {
    if (!romBytes || !patchDef || !Array.isArray(patchDef.entries)) {
      return { ok: false, bytesWritten: 0 };
    }
    let bytesWritten = 0;
    for (const entry of patchDef.entries) {
      const src = mode === 'revert' ? (entry.baseBytes || []) : (entry.patchBytes || []);
      for (let i = 0; i < src.length; i++) {
        const addr = entry.address + i;
        if (addr >= 0 && addr < romBytes.length) {
          romBytes[addr] = src[i] & 0xff;
          bytesWritten++;
        }
      }
    }
    return { ok: bytesWritten > 0, bytesWritten };
  }

  /**
   * Linearly (1D row/col) or bilinearly (2D box) interpolate selected table cells.
   */
  function interpolateTableSelection(romBytes, tableDef, selectedKeys, axisMode = 'auto') {
    if (!romBytes || !tableDef || !selectedKeys) return { ok: false, count: 0 };
    const coords = [];
    selectedKeys.forEach((key) => {
      const [r, c] = String(key).split(',').map(Number);
      if (Number.isInteger(r) && Number.isInteger(c) && r >= 0 && r < tableDef.rows && c >= 0 && c < tableDef.cols) {
        coords.push([r, c]);
      }
    });
    if (coords.length < 2) return { ok: false, count: 0 };

    let rMin = Infinity;
    let rMax = -Infinity;
    let cMin = Infinity;
    let cMax = -Infinity;
    for (const [r, c] of coords) {
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (c < cMin) cMin = c;
      if (c > cMax) cMax = c;
    }

    const tbl = readTable(romBytes, tableDef);
    const vals = tbl.values;
    let mode = axisMode;
    if (mode === 'auto') {
      if (rMin === rMax && cMax > cMin) mode = 'row';
      else if (cMin === cMax && rMax > rMin) mode = 'col';
      else if (rMax > rMin && cMax > cMin) mode = '2d';
      else return { ok: false, count: 0 };
    }

    let count = 0;
    if (mode === 'row' && cMax > cMin) {
      for (let r = rMin; r <= rMax; r++) {
        const v0 = vals[r][cMin];
        const v1 = vals[r][cMax];
        for (let c = cMin; c <= cMax; c++) {
          const t = (c - cMin) / (cMax - cMin);
          writeTableCell(romBytes, tableDef, r, c, v0 + t * (v1 - v0));
          count++;
        }
      }
    } else if (mode === 'col' && rMax > rMin) {
      for (let c = cMin; c <= cMax; c++) {
        const v0 = vals[rMin][c];
        const v1 = vals[rMax][c];
        for (let r = rMin; r <= rMax; r++) {
          const t = (r - rMin) / (rMax - rMin);
          writeTableCell(romBytes, tableDef, r, c, v0 + t * (v1 - v0));
          count++;
        }
      }
    } else if (rMax > rMin && cMax > cMin) {
      const q00 = vals[rMin][cMin];
      const q01 = vals[rMin][cMax];
      const q10 = vals[rMax][cMin];
      const q11 = vals[rMax][cMax];
      for (let r = rMin; r <= rMax; r++) {
        const ty = (r - rMin) / (rMax - rMin);
        for (let c = cMin; c <= cMax; c++) {
          const tx = (c - cMin) / (cMax - cMin);
          const top = q00 + tx * (q01 - q00);
          const bot = q10 + tx * (q11 - q10);
          writeTableCell(romBytes, tableDef, r, c, top + ty * (bot - top));
          count++;
        }
      }
    }

    return { ok: count > 0, count };
  }

  /**
   * Weighted 3x3 neighbor smoothing across selected table cells (LibreTune-style).
   */
  function smoothTableSelection(romBytes, tableDef, selectedKeys, strength = 0.5) {
    if (!romBytes || !tableDef || !selectedKeys) return { ok: false, count: 0 };
    const tbl = readTable(romBytes, tableDef);
    const vals = tbl.values;
    const rows = tableDef.rows;
    const cols = tableDef.cols;
    const alpha = Math.max(0.05, Math.min(1, Number(strength) || 0.5));
    const updates = [];

    selectedKeys.forEach((key) => {
      const [r, c] = String(key).split(',').map(Number);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) return;
      let weightedSum = 0;
      let totalWeight = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || rr >= rows || cc < 0 || cc >= cols) continue;
          const w = (dr === 0 && dc === 0) ? 4 : ((dr === 0 || dc === 0) ? 2 : 1);
          weightedSum += vals[rr][cc] * w;
          totalWeight += w;
        }
      }
      if (totalWeight > 0) {
        const avg = weightedSum / totalWeight;
        const blended = vals[r][c] * (1 - alpha) + avg * alpha;
        updates.push({ r, c, val: blended });
      }
    });

    for (const u of updates) {
      writeTableCell(romBytes, tableDef, u.r, u.c, u.val);
    }
    return { ok: updates.length > 0, count: updates.length };
  }

  return {
    DEMO_CWDEF_TEXT,
    DEMO_DTC_SLOTS,
    typeSize,
    readTypedValue,
    writeTypedValue,
    parseCwdef,
    parseCuwBuffer,
    exportCuwBuffer,
    readTable,
    writeTableCell,
    readFlag,
    writeFlag,
    readPatchStatus,
    applyPatch,
    interpolateTableSelection,
    smoothTableSelection,
    compareCuw,
    computeChecksum32,
    createDemoCuw,
    readDemoDtcSwitches,
    toggleDemoDtcSwitch
  };
}));
