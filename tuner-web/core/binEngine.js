(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./mathEngine'));
  } else {
    root.TunerBin = factory(root.TunerMath);
  }
}(typeof self !== 'undefined' ? self : this, function (TunerMath) {
  'use strict';

  function toHex(num, pad = 4) {
    const v = Number(num);
    if (!Number.isFinite(v)) return '0x0000';
    const sign = v < 0 ? '-' : '';
    return `${sign}0x${Math.abs(Math.trunc(v)).toString(16).toUpperCase().padStart(pad, '0')}`;
  }

  function resolveEffectiveAddress(rawAddr, baseOffset) {
    if (rawAddr === null || rawAddr === undefined || !Number.isFinite(Number(rawAddr))) {
      return null;
    }
    const base = (baseOffset && Number.isFinite(Number(baseOffset.offset))) ? Number(baseOffset.offset) : 0;
    const sub = Boolean(baseOffset && baseOffset.subtract);
    return sub ? (Number(rawAddr) - base) : (Number(rawAddr) + base);
  }

  function getDataTypeInfo(elementSizeBits, signed, isFloat) {
    const bits = Number(elementSizeBits) || 8;
    if (bits !== 8 && bits !== 16 && bits !== 32) {
      return { ok: false, error: `ไม่รองรับขนาดข้อมูล ${bits} บิต (รองรับ 8 / 16 / 32 บิต)` };
    }
    const byteSize = bits / 8;
    if (isFloat && bits === 32) {
      return { ok: true, bits, byteSize, signed: true, isFloat: true, rawMin: -3.4e38, rawMax: 3.4e38 };
    }
    if (signed) {
      const half = Math.pow(2, bits - 1);
      return { ok: true, bits, byteSize, signed: true, isFloat: false, rawMin: -half, rawMax: half - 1 };
    }
    return { ok: true, bits, byteSize, signed: false, isFloat: false, rawMin: 0, rawMax: Math.pow(2, bits) - 1 };
  }

  function readRawScalar(bytes, effectiveAddr, emb) {
    if (!bytes || !(bytes instanceof Uint8Array)) {
      return { ok: false, error: 'ยังไม่ได้เปิดไฟล์ .bin' };
    }
    if (effectiveAddr === null || !Number.isFinite(effectiveAddr)) {
      return { ok: false, error: 'พารามิเตอร์นี้ไม่ได้กำหนดตำแหน่ง address ใน XDF' };
    }
    const dt = getDataTypeInfo(emb.elementSizeBits, emb.signed, emb.isFloat);
    if (!dt.ok) return dt;

    if (effectiveAddr < 0 || effectiveAddr + dt.byteSize > bytes.length) {
      return {
        ok: false,
        outOfBounds: true,
        error: `อ่านเกินขอบเขตไฟล์ .bin: ตำแหน่ง ${toHex(effectiveAddr)} (ขนาด ${dt.byteSize} ไบต์) เกินขนาดไฟล์ ${toHex(bytes.length)} (${bytes.length.toLocaleString()} ไบต์)`
      };
    }

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const le = Boolean(emb.lsbFirst);
    let raw;
    if (dt.isFloat && dt.bits === 32) {
      raw = view.getFloat32(effectiveAddr, le);
    } else if (dt.bits === 8) {
      raw = dt.signed ? view.getInt8(effectiveAddr) : view.getUint8(effectiveAddr);
    } else if (dt.bits === 16) {
      raw = dt.signed ? view.getInt16(effectiveAddr, le) : view.getUint16(effectiveAddr, le);
    } else {
      raw = dt.signed ? view.getInt32(effectiveAddr, le) : view.getUint32(effectiveAddr, le);
    }
    return { ok: true, raw, byteSize: dt.byteSize, dataType: dt };
  }

  function computeCellOffset(effectiveBase, r, c, rows, cols, emb) {
    const elemBytes = (Number(emb.elementSizeBits) || 8) / 8;
    const majorBytes = (emb.majorStrideBits && emb.majorStrideBits !== 0) ? (emb.majorStrideBits / 8) : elemBytes;
    const isColMajor = emb.majorOrder === 'col';
    if (isColMajor) {
      const colStep = (emb.minorStrideBits && emb.minorStrideBits !== 0) ? (emb.minorStrideBits / 8) : (rows * majorBytes);
      return Math.round(effectiveBase + c * colStep + r * majorBytes);
    }
    const rowStep = (emb.minorStrideBits && emb.minorStrideBits !== 0) ? (emb.minorStrideBits / 8) : (cols * majorBytes);
    return Math.round(effectiveBase + r * rowStep + c * majorBytes);
  }

  function formatPhysical(val, decimalPl, outputType) {
    if (!Number.isFinite(val)) return 'ERR';
    if (outputType === 2) {
      return String(Math.round(val));
    }
    if (outputType === 3) {
      return `0x${Math.max(0, Math.round(val)).toString(16).toUpperCase()}`;
    }
    const dp = Math.max(0, Math.min(6, Number.isInteger(decimalPl) ? decimalPl : 2));
    return val.toFixed(dp);
  }

  function resolveExtraVars(bytes, mathObj, xdf, visitedIds) {
    const extra = {};
    if (!mathObj || !Array.isArray(mathObj.vars) || !mathObj.vars.length) return extra;
    const seen = visitedIds || new Set();
    const baseOffset = xdf && xdf.header ? xdf.header.baseOffset : { offset: 0, subtract: false };

    for (const v of mathObj.vars) {
      const vid = String(v.id || '').toUpperCase();
      if (!vid || vid === 'X' || vid === 'THIS') continue;

      if (v.linkId && xdf && xdf.byUniqueId && xdf.byUniqueId.has(v.linkId) && !seen.has(v.linkId)) {
        seen.add(v.linkId);
        const linked = xdf.byUniqueId.get(v.linkId);
        if (linked.kind === 'constant') {
          const r = readConstant(bytes, linked, xdf, seen);
          if (r.ok) extra[vid] = r.phys;
        } else if (linked.kind === 'table' && linked.zAxis && linked.zAxis.embedded) {
          const eff = resolveEffectiveAddress(linked.zAxis.embedded.address, baseOffset);
          const sc = readRawScalar(bytes, eff, linked.zAxis.embedded);
          if (sc.ok) {
            const ev = TunerMath.evaluate(linked.zAxis.math.equation, sc.raw);
            if (ev.ok) extra[vid] = ev.value;
          }
        }
      } else if (v.address !== null && v.address !== undefined) {
        const eff = resolveEffectiveAddress(v.address, baseOffset);
        const flags = Number(v.flags) || 0;
        const sc = readRawScalar(bytes, eff, {
          elementSizeBits: v.sizeInBits || (xdf && xdf.header && xdf.header.defaults.dataSizeInBits) || 8,
          signed: Boolean(flags & 0x01),
          lsbFirst: Boolean(flags & 0x02),
          isFloat: Boolean(flags & 0x10000)
        });
        if (sc.ok) extra[vid] = sc.raw;
      }
    }
    return extra;
  }

  function readAxis(bytes, axisDef, expectedCount, xdf) {
    const count = Math.max(1, Number(expectedCount) || (axisDef ? axisDef.indexCount : 1));
    const baseOffset = xdf && xdf.header ? xdf.header.baseOffset : { offset: 0, subtract: false };

    if (!axisDef) {
      return {
        source: 'index',
        units: '',
        labels: Array.from({ length: count }, (_, i) => String(i)),
        values: Array.from({ length: count }, (_, i) => i),
        error: null
      };
    }

    // 1) Linked external 1D table axis (embedinfo type=3)
    if (axisDef.embedInfo && axisDef.embedInfo.type === 3 && axisDef.embedInfo.linkObjId && xdf && xdf.byUniqueId) {
      let target = xdf.byUniqueId.get(axisDef.embedInfo.linkObjId);
      if (!target) {
        const want = String(axisDef.embedInfo.linkObjId).trim().toLowerCase();
        const wantHex = /^(0x)?[0-9a-f]+$/i.test(want) ? parseInt(want.replace(/^0x/, ''), 16) : NaN;
        for (const [k, v] of xdf.byUniqueId.entries()) {
          const ks = String(k).trim().toLowerCase();
          if (ks === want) { target = v; break; }
          if (!Number.isNaN(wantHex) && /^(0x)?[0-9a-f]+$/i.test(ks) && parseInt(ks.replace(/^0x/, ''), 16) === wantHex) {
            target = v;
            break;
          }
        }
      }
      if (target && target.kind === 'table' && target.zAxis && target.zAxis.embedded && target.zAxis.embedded.address !== null) {
        const eff = resolveEffectiveAddress(target.zAxis.embedded.address, baseOffset);
        const emb = target.zAxis.embedded;
        const vals = [];
        const labels = [];
        let err = null;
        for (let i = 0; i < count; i++) {
          const off = computeCellOffset(eff, 0, i, 1, count, emb);
          const sc = readRawScalar(bytes, off, emb);
          if (!sc.ok) {
            err = sc.error;
            break;
          }
          const ev = TunerMath.evaluate(target.zAxis.math.equation, sc.raw);
          const phys = ev.ok ? ev.value : sc.raw;
          vals.push(phys);
          labels.push(formatPhysical(phys, target.zAxis.decimalPl, target.zAxis.outputType));
        }
        if (!err && vals.length === count) {
          return { source: 'linked-bin', units: axisDef.units || target.zAxis.units || '', labels, values: vals, error: null };
        }
      }
    }

    // 2) Direct EMBEDDEDDATA axis read from .bin
    if (axisDef.embedded && axisDef.embedded.address !== null) {
      const eff = resolveEffectiveAddress(axisDef.embedded.address, baseOffset);
      const emb = axisDef.embedded;
      const vals = [];
      const labels = [];
      for (let i = 0; i < count; i++) {
        const off = computeCellOffset(eff, 0, i, 1, count, emb);
        const sc = readRawScalar(bytes, off, emb);
        if (!sc.ok) {
          return {
            source: 'bin-error',
            units: axisDef.units || '',
            labels: Array.from({ length: count }, (_, k) => String(k)),
            values: Array.from({ length: count }, (_, k) => k),
            error: `แกน ${axisDef.id.toUpperCase()}: ${sc.error}`
          };
        }
        const ev = TunerMath.evaluate(axisDef.math.equation, sc.raw);
        if (!ev.ok) {
          return {
            source: 'bin-error',
            units: axisDef.units || '',
            labels: Array.from({ length: count }, (_, k) => String(k)),
            values: Array.from({ length: count }, (_, k) => k),
            error: `แกน ${axisDef.id.toUpperCase()} สมการผิดพลาด: ${ev.error}`
          };
        }
        vals.push(ev.value);
        labels.push(formatPhysical(ev.value, axisDef.decimalPl, axisDef.outputType));
      }
      return { source: 'bin', units: axisDef.units || '', labels, values: vals, error: null };
    }

    // 3) Static <LABEL> definitions in XDF
    if (axisDef.labels && axisDef.labels.length) {
      const labels = [];
      const values = [];
      for (let i = 0; i < count; i++) {
        const txt = axisDef.labels[i] !== undefined ? String(axisDef.labels[i]) : String(i);
        labels.push(txt);
        const num = Number(txt);
        values.push(Number.isFinite(num) ? num : i);
      }
      return { source: 'label', units: axisDef.units || '', labels, values, error: null };
    }

    // 4) Fallback numeric index
    return {
      source: 'index',
      units: axisDef.units || '',
      labels: Array.from({ length: count }, (_, i) => String(i)),
      values: Array.from({ length: count }, (_, i) => i),
      error: null
    };
  }

  function readTable(bytes, tableDef, xdf) {
    if (!bytes || !(bytes instanceof Uint8Array)) {
      return { ok: false, error: 'ยังไม่ได้เปิดไฟล์ .bin' };
    }
    if (!tableDef || !tableDef.zAxis || !tableDef.zAxis.embedded) {
      return { ok: false, error: `พารามิเตอร์ "${tableDef ? tableDef.title : '-'}" ไม่มีนิยาม EMBEDDEDDATA ของแกน Z` };
    }

    const z = tableDef.zAxis;
    const emb = z.embedded;
    const baseOffset = xdf && xdf.header ? xdf.header.baseOffset : { offset: 0, subtract: false };
    const effBase = resolveEffectiveAddress(emb.address, baseOffset);
    if (effBase === null) {
      return { ok: false, error: `พารามิเตอร์ "${tableDef.title}" ไม่ได้กำหนด address ใน XDF` };
    }

    const dt = getDataTypeInfo(emb.elementSizeBits, emb.signed, emb.isFloat);
    if (!dt.ok) return { ok: false, error: `${tableDef.title}: ${dt.error}` };

    const rows = Math.max(1, tableDef.rows || emb.rowCount || 1);
    const cols = Math.max(1, tableDef.cols || emb.colCount || 1);
    const extraVars = resolveExtraVars(bytes, z.math, xdf);

    const rawValues = [];
    const physValues = [];
    const formattedValues = [];
    const offsets = [];
    let min = Infinity;
    let max = -Infinity;

    for (let r = 0; r < rows; r++) {
      const rRaw = [];
      const rPhys = [];
      const rFmt = [];
      const rOff = [];
      for (let c = 0; c < cols; c++) {
        const cellOff = computeCellOffset(effBase, r, c, rows, cols, emb);
        const sc = readRawScalar(bytes, cellOff, emb);
        if (!sc.ok) {
          return {
            ok: false,
            outOfBounds: Boolean(sc.outOfBounds),
            error: `ตาราง "${tableDef.title}" ช่อง [R${r + 1}, C${c + 1}]: ${sc.error}`
          };
        }
        let ev;
        try {
          ev = TunerMath.evaluate(z.math.equation, sc.raw, extraVars);
        } catch (err) {
          return { ok: false, error: `ตาราง "${tableDef.title}" สมการ "${z.math.equation}" ผิดพลาด: ${err.message}` };
        }
        if (!ev.ok) {
          return { ok: false, error: `ตาราง "${tableDef.title}" ช่อง [R${r + 1}, C${c + 1}]: ${ev.error}` };
        }
        rRaw.push(sc.raw);
        rPhys.push(ev.value);
        rFmt.push(formatPhysical(ev.value, z.decimalPl, z.outputType));
        rOff.push(cellOff);
        if (ev.value < min) min = ev.value;
        if (ev.value > max) max = ev.value;
      }
      rawValues.push(rRaw);
      physValues.push(rPhys);
      formattedValues.push(rFmt);
      offsets.push(rOff);
    }

    const xAxis = readAxis(bytes, tableDef.xAxis, cols, xdf);
    const yAxis = readAxis(bytes, tableDef.yAxis, rows, xdf);
    const axisWarnings = [xAxis.error, yAxis.error].filter(Boolean);

    return {
      ok: true,
      tableDef,
      rows,
      cols,
      isScalar: rows === 1 && cols === 1,
      effectiveBase: effBase,
      dataType: dt,
      units: z.units || '',
      decimalPl: z.decimalPl,
      outputType: z.outputType,
      equation: z.math.equation,
      xAxis,
      yAxis,
      axisWarnings,
      rawValues,
      physValues,
      formattedValues,
      offsets,
      min: Number.isFinite(min) ? min : 0,
      max: Number.isFinite(max) ? max : 0
    };
  }

  function readFlag(bytes, flagDef, xdf) {
    if (!bytes || !(bytes instanceof Uint8Array)) {
      return { ok: false, error: 'ยังไม่ได้เปิดไฟล์ .bin' };
    }
    if (!flagDef || !flagDef.embedded) {
      return { ok: false, error: `แฟลก "${flagDef ? flagDef.title : '-'}" ไม่มีนิยาม EMBEDDEDDATA` };
    }
    const baseOffset = xdf && xdf.header ? xdf.header.baseOffset : { offset: 0, subtract: false };
    const effAddr = resolveEffectiveAddress(flagDef.embedded.address, baseOffset);
    const sc = readRawScalar(bytes, effAddr, flagDef.embedded);
    if (!sc.ok) {
      return { ok: false, outOfBounds: Boolean(sc.outOfBounds), error: `แฟลก "${flagDef.title}": ${sc.error}` };
    }
    const mask = Number(flagDef.mask) >>> 0;
    const rawU = Number(sc.raw) >>> 0;
    const isSet = mask === 0 ? false : ((rawU & mask) === mask);
    return {
      ok: true,
      flagDef,
      effectiveAddr: effAddr,
      raw: sc.raw,
      rawHex: toHex(rawU, sc.byteSize * 2),
      mask,
      maskHex: toHex(mask, sc.byteSize * 2),
      isSet,
      byteSize: sc.byteSize
    };
  }

  function readConstant(bytes, constDef, xdf, visitedIds) {
    if (!bytes || !(bytes instanceof Uint8Array)) {
      return { ok: false, error: 'ยังไม่ได้เปิดไฟล์ .bin' };
    }
    if (!constDef || !constDef.embedded) {
      return { ok: false, error: `ค่าคงที่ "${constDef ? constDef.title : '-'}" ไม่มีนิยาม EMBEDDEDDATA` };
    }
    const baseOffset = xdf && xdf.header ? xdf.header.baseOffset : { offset: 0, subtract: false };
    const effAddr = resolveEffectiveAddress(constDef.embedded.address, baseOffset);
    const sc = readRawScalar(bytes, effAddr, constDef.embedded);
    if (!sc.ok) {
      return { ok: false, outOfBounds: Boolean(sc.outOfBounds), error: `ค่าคงที่ "${constDef.title}": ${sc.error}` };
    }
    const extraVars = resolveExtraVars(bytes, constDef.math, xdf, visitedIds);
    let ev;
    try {
      ev = TunerMath.evaluate(constDef.math.equation, sc.raw, extraVars);
    } catch (err) {
      return { ok: false, error: `ค่าคงที่ "${constDef.title}" สมการผิดพลาด: ${err.message}` };
    }
    if (!ev.ok) {
      return { ok: false, error: `ค่าคงที่ "${constDef.title}": ${ev.error}` };
    }
    return {
      ok: true,
      constDef,
      effectiveAddr: effAddr,
      raw: sc.raw,
      rawHex: toHex(sc.raw >>> 0, sc.byteSize * 2),
      phys: ev.value,
      formatted: formatPhysical(ev.value, constDef.decimalPl, constDef.outputType),
      units: constDef.units || '',
      decimalPl: constDef.decimalPl,
      equation: constDef.math.equation,
      byteSize: sc.byteSize,
      dataType: sc.dataType
    };
  }

  // Compare "ECM ID" table/constant read from .bin against flag title "ID.<HEX>" (e.g. ID.0106A70D01)
  function checkEcmIdConsistency(bytes, xdf) {
    if (!bytes || !xdf || !xdf.ok) {
      return { checked: false, matched: null, warning: null };
    }
    const idFlag = (xdf.flags || []).find((f) => /^ID\.[0-9A-Fa-f]{6,16}$/i.test(String(f.title || '').trim()));
    const idTable = (xdf.tables || []).find((t) => /^ECM\s*ID$/i.test(String(t.title || '').trim()));
    if (!idFlag || !idTable || !idTable.zAxis || !idTable.zAxis.embedded) {
      return { checked: false, matched: null, warning: null };
    }
    const expectedHex = String(idFlag.title).trim().replace(/^ID\./i, '').toUpperCase();
    const res = readTable(bytes, idTable, xdf);
    if (!res.ok) {
      return {
        checked: true,
        matched: false,
        expectedHex,
        actualHex: null,
        warning: `ไม่สามารถอ่านตาราง "ECM ID" จากไฟล์ .bin เพื่อเทียบกับแฟลก "${idFlag.title}": ${res.error}`
      };
    }

    // Collect raw bytes in cell order
    const hexParts = [];
    const byteWidth = res.dataType.byteSize * 2;
    for (let r = 0; r < res.rows; r++) {
      for (let c = 0; c < res.cols; c++) {
        hexParts.push((res.rawValues[r][c] >>> 0).toString(16).toUpperCase().padStart(byteWidth, '0'));
      }
    }
    const actualHex = hexParts.join('');
    const matched = actualHex === expectedHex;
    return {
      checked: true,
      matched,
      expectedHex,
      actualHex,
      flagTitle: idFlag.title,
      tableTitle: idTable.title,
      warning: matched
        ? null
        : `คำเตือน ECM ID ไม่ตรงกัน! ค่าที่อ่านจากไฟล์ .bin (${actualHex}) ไม่ตรงกับแฟลกใน XDF (${idFlag.title} = ${expectedHex}) — ไฟล์ .bin และ .xdf อาจเป็นคนละรุ่นกล่อง`
    };
  }

  function csvEscape(val) {
    const s = String(val == null ? '' : val);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  }

  function exportTableToCsv(tableView) {
    if (!tableView || !tableView.ok) return '';
    const corner = `${tableView.yAxis.units || 'Y'} \\ ${tableView.xAxis.units || 'X'}`;
    const lines = [];
    lines.push([corner, ...tableView.xAxis.labels].map(csvEscape).join(','));
    for (let r = 0; r < tableView.rows; r++) {
      const yLbl = tableView.yAxis.labels[r] !== undefined ? tableView.yAxis.labels[r] : String(r);
      lines.push([yLbl, ...tableView.formattedValues[r]].map(csvEscape).join(','));
    }
    return `\uFEFF${lines.join('\r\n')}\r\n`;
  }

  return {
    toHex,
    resolveEffectiveAddress,
    getDataTypeInfo,
    readRawScalar,
    computeCellOffset,
    formatPhysical,
    readAxis,
    readTable,
    readFlag,
    readConstant,
    checkEcmIdConsistency,
    exportTableToCsv
  };
}));
