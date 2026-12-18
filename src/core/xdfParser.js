(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.XdfParser = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function unescapeXml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function parseAttrs(attrStr) {
    const attrs = {};
    if (!attrStr) return attrs;
    const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m;
    while ((m = re.exec(attrStr)) !== null) {
      attrs[m[1].toLowerCase()] = unescapeXml(m[2] !== undefined ? m[2] : m[3]);
    }
    return attrs;
  }

  function parseIntAuto(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const s = String(val).trim();
    if (/^-?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : fallback;
  }

  function getTagText(block, tagName) {
    const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
    const m = block.match(re);
    return m ? unescapeXml(m[1]).trim() : '';
  }

  function getTagAttrs(block, tagName) {
    const re = new RegExp(`<${tagName}\\b([^>]*)/?>`, 'i');
    const m = block.match(re);
    return m ? parseAttrs(m[1]) : null;
  }

  // Safe recursive-descent arithmetic evaluator (supports +, -, *, /, ^, parentheses, X/x)
  function evalMathEquation(equation, xVal) {
    const expr = String(equation || 'X').trim();
    if (!expr || expr.toUpperCase() === 'X') return Number(xVal);

    let pos = 0;
    const len = expr.length;

    function skipWs() {
      while (pos < len && /\s/.test(expr[pos])) pos++;
    }

    function parseExpr() {
      let left = parseTerm();
      while (true) {
        skipWs();
        if (pos < len && (expr[pos] === '+' || expr[pos] === '-')) {
          const op = expr[pos++];
          const right = parseTerm();
          left = op === '+' ? left + right : left - right;
        } else {
          break;
        }
      }
      return left;
    }

    function parseTerm() {
      let left = parsePower();
      while (true) {
        skipWs();
        if (pos < len && (expr[pos] === '*' || expr[pos] === '/')) {
          const op = expr[pos++];
          const right = parsePower();
          if (op === '*') left = left * right;
          else left = right === 0 ? 0 : left / right;
        } else {
          break;
        }
      }
      return left;
    }

    function parsePower() {
      let base = parseUnary();
      skipWs();
      if (pos < len && expr[pos] === '^') {
        pos++;
        const exp = parsePower();
        base = Math.pow(base, exp);
      }
      return base;
    }

    function parseUnary() {
      skipWs();
      if (pos < len && (expr[pos] === '+' || expr[pos] === '-')) {
        const op = expr[pos++];
        const val = parseUnary();
        return op === '-' ? -val : val;
      }
      return parsePrimary();
    }

    function parsePrimary() {
      skipWs();
      if (pos < len && expr[pos] === '(') {
        pos++;
        const val = parseExpr();
        skipWs();
        if (pos < len && expr[pos] === ')') pos++;
        return val;
      }
      // Number literal
      const numMatch = expr.slice(pos).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        pos += numMatch[0].length;
        return parseFloat(numMatch[0]);
      }
      // Variable (X or other single identifier defaults to xVal)
      const idMatch = expr.slice(pos).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
      if (idMatch) {
        pos += idMatch[0].length;
        // Skip optional function call parens if present (e.g. THIS())
        skipWs();
        if (pos < len && expr[pos] === '(') {
          pos++;
          if (pos < len && expr[pos] === ')') pos++;
        }
        return Number(xVal);
      }
      // Unexpected character fallback
      return Number(xVal);
    }

    try {
      const result = parseExpr();
      return Number.isFinite(result) ? result : Number(xVal);
    } catch (_) {
      return Number(xVal);
    }
  }

  function invertMathEquation(equation, targetPhys) {
    const expr = String(equation || 'X').trim();
    if (!expr || expr.toUpperCase() === 'X') return Number(targetPhys);
    const y0 = evalMathEquation(expr, 0);
    const y100 = evalMathEquation(expr, 100);
    const slope = (y100 - y0) / 100;
    if (!Number.isFinite(slope) || Math.abs(slope) < 1e-12) {
      return Number(targetPhys);
    }
    return (Number(targetPhys) - y0) / slope;
  }

  function decodeType(bits, typeFlags, defaults) {
    const sizeBits = bits || defaults.datasizeinbits || 8;
    const flags = typeFlags !== null && typeFlags !== undefined ? typeFlags : null;

    // TunerPro mmedtypeflags:
    // 0x01 = signed, 0x02 = LSB first (little-endian), 0x04 = column-major, 0x10000 = float
    const signed = flags !== null ? (flags & 0x01) !== 0 : defaults.signed;
    const lsbFirst = flags !== null ? (flags & 0x02) !== 0 : defaults.lsbfirst;
    const colMajor = flags !== null ? (flags & 0x04) !== 0 : false;
    const isFloat = flags !== null ? (flags & 0x10000) !== 0 : defaults.float;

    let type = 'u8';
    if (isFloat && sizeBits === 32) {
      type = lsbFirst ? 'f32le' : 'f32be';
    } else if (sizeBits === 32) {
      if (signed) type = lsbFirst ? 'i32le' : 'i32be';
      else type = lsbFirst ? 'u32le' : 'u32be';
    } else if (sizeBits === 16) {
      if (signed) type = lsbFirst ? 'i16le' : 'i16be';
      else type = lsbFirst ? 'u16le' : 'u16be';
    } else {
      type = signed ? 'i8' : 'u8';
    }

    return { type, colMajor };
  }

  function extractBaseEquation(block) {
    const re = /<MATH\b([^>]*)>/gi;
    let m;
    let firstEq = null;
    while ((m = re.exec(block)) !== null) {
      const attrs = parseAttrs(m[1]);
      if (attrs.equation) {
        if (!firstEq) firstEq = attrs.equation;
        if (attrs.row === undefined && attrs.col === undefined) {
          return attrs.equation;
        }
      }
    }
    return firstEq || 'X';
  }

  function decodeXdfBytes(inputBytes) {
    const arr = inputBytes instanceof Uint8Array
      ? inputBytes
      : new Uint8Array(inputBytes || 0);
    if (!arr.length) return '';
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(arr);
    } catch (_) {
      try {
        return new TextDecoder('windows-874').decode(arr);
      } catch (_w) {
        return new TextDecoder('latin1').decode(arr);
      }
    }
  }

  function extractCategories(block, categoryMap) {
    const entries = [];
    const re = /<CATEGORYMEM\b([^>]*)/gi;
    let m;
    while ((m = re.exec(block)) !== null) {
      const attrs = parseAttrs(m[1]);
      if (attrs.category !== undefined) {
        const level = parseIntAuto(attrs.index, entries.length);
        const rawCat = parseIntAuto(attrs.category, 0);
        // TunerPro CATEGORYMEM category is typically 1-based while CATEGORY index is 0-based
        const name = categoryMap[rawCat - 1] !== undefined
          ? categoryMap[rawCat - 1]
          : categoryMap[rawCat];
        if (name) {
          entries.push({ level, name });
        }
      }
    }
    entries.sort((a, b) => a.level - b.level);
    const out = [];
    for (const e of entries) {
      if (!out.includes(e.name)) out.push(e.name);
    }
    return out;
  }

  function applyBaseOffset(rawAddr, baseOffset) {
    if (rawAddr === null || rawAddr === undefined || !Number.isFinite(rawAddr)) return null;
    if (!baseOffset || !baseOffset.offset) return rawAddr;
    return baseOffset.subtract ? rawAddr - baseOffset.offset : rawAddr + baseOffset.offset;
  }

  function parseAxisLabels(axisBlock) {
    const labels = [];
    const re = /<LABEL\b([^>]*)/gi;
    let m;
    while ((m = re.exec(axisBlock)) !== null) {
      const attrs = parseAttrs(m[1]);
      const idx = parseIntAuto(attrs.index, labels.length);
      const rawVal = attrs.value !== undefined ? attrs.value : '';
      const num = Number(rawVal);
      labels[idx] = rawVal !== '' && Number.isFinite(num) ? num : rawVal;
    }
    return labels;
  }

  function parseHexByteString(str) {
    const clean = String(str || '').replace(/[^0-9a-f]/gi, '');
    const out = [];
    for (let i = 0; i + 1 < clean.length; i += 2) {
      out.push(parseInt(clean.slice(i, i + 2), 16));
    }
    return out;
  }

  function parseXdf(xmlText) {
    const text = String(xmlText || '');
    const isBinaryOrEncrypted = text.includes('\u0000') || !/<XDFFORMAT|<XDFTABLE|<XDFHEADER/i.test(text);
    if (isBinaryOrEncrypted) {
      return {
        meta: {
          deftitle: 'Encrypted / Binary XDF',
          description: '',
          author: '',
          fileversion: '',
          expectedRomSize: null
        },
        categories: [],
        tables: [],
        flags: [],
        patches: [],
        checksums: [],
        encrypted: true,
        error: 'ไฟล์ .xdf นี้ถูกเข้ารหัส (Encrypted TunerPro XDF) ไม่ใช่ไฟล์ XML มาตรฐาน — กรุณาใช้ไฟล์ .xdf แบบ XML ปกติที่เปิดอ่านด้วย Notepad ได้'
      };
    }

    const headerMatch = text.match(/<XDFHEADER>([\s\S]*?)<\/XDFHEADER>/i);
    const headerXml = headerMatch ? headerMatch[1] : '';

    const baseAttrs = getTagAttrs(headerXml, 'BASEOFFSET') || {};
    const baseOffset = {
      offset: parseIntAuto(baseAttrs.offset, 0),
      subtract: parseIntAuto(baseAttrs.subtract, 0) === 1
    };

    const defAttrs = getTagAttrs(headerXml, 'DEFAULTS') || {};
    const defaults = {
      datasizeinbits: parseIntAuto(defAttrs.datasizeinbits, 8),
      signed: parseIntAuto(defAttrs.signed, 0) === 1,
      lsbfirst: parseIntAuto(defAttrs.lsbfirst, 1) === 1,
      float: parseIntAuto(defAttrs.float, 0) === 1
    };

    const regionAttrs = getTagAttrs(headerXml, 'REGION') || {};
    const expectedRomSize = regionAttrs.size !== undefined ? parseIntAuto(regionAttrs.size, null) : null;

    const categoryMap = {};
    const categories = [];
    const catRe = /<CATEGORY\b([^>]*)/gi;
    let cm;
    while ((cm = catRe.exec(headerXml)) !== null) {
      const attrs = parseAttrs(cm[1]);
      if (attrs.index !== undefined && attrs.name) {
        const idx = parseIntAuto(attrs.index, 0);
        categoryMap[idx] = attrs.name;
        if (!categories.includes(attrs.name)) categories.push(attrs.name);
      }
    }

    const meta = {
      deftitle: getTagText(headerXml, 'deftitle') || 'XDF Definition',
      description: getTagText(headerXml, 'description'),
      author: getTagText(headerXml, 'author'),
      fileversion: getTagText(headerXml, 'fileversion'),
      expectedRomSize
    };

    const tables = [];
    const flags = [];
    const patches = [];
    const checksums = [];
    let uidCounter = 1;

    // Parse XDFTABLE
    const tableRe = /<XDFTABLE\b([^>]*)>([\s\S]*?)<\/XDFTABLE>/gi;
    let tm;
    while ((tm = tableRe.exec(text)) !== null) {
      const tAttrs = parseAttrs(tm[1]);
      const block = tm[2];
      const title = getTagText(block, 'title') || `Table_${uidCounter}`;
      const description = getTagText(block, 'description');
      const cats = extractCategories(block, categoryMap);
      const uniqueId = tAttrs.uniqueid || `xdf_t_${uidCounter++}`;

      const axes = {};
      const axisRe = /<XDFAXIS\b([^>]*)>([\s\S]*?)<\/XDFAXIS>/gi;
      let am;
      while ((am = axisRe.exec(block)) !== null) {
        const aAttrs = parseAttrs(am[1]);
        const axisId = (aAttrs.id || '').toLowerCase();
        if (axisId) axes[axisId] = am[2];
      }

      const zXml = axes.z || '';
      const xXml = axes.x || '';
      const yXml = axes.y || '';

      const zEmb = getTagAttrs(zXml, 'EMBEDDEDDATA') || {};
      const xEmb = getTagAttrs(xXml, 'EMBEDDEDDATA') || {};
      const yEmb = getTagAttrs(yXml, 'EMBEDDEDDATA') || {};

      const zAddr = zEmb.mmedaddress !== undefined ? applyBaseOffset(parseIntAuto(zEmb.mmedaddress, null), baseOffset) : null;
      if (zAddr === null) continue;

      const xLabels = parseAxisLabels(xXml);
      const yLabels = parseAxisLabels(yXml);

      const xCount = parseIntAuto(getTagText(xXml, 'indexcount'), xLabels.length || 1);
      const yCount = parseIntAuto(getTagText(yXml, 'indexcount'), yLabels.length || 1);

      const rows = Math.max(1, parseIntAuto(zEmb.mmedrowcount, yCount));
      const cols = Math.max(1, parseIntAuto(zEmb.mmedcolcount, xCount));

      const zBits = parseIntAuto(zEmb.mmedelementsizebits, defaults.datasizeinbits);
      const zFlags = zEmb.mmedtypeflags !== undefined ? parseIntAuto(zEmb.mmedtypeflags, 0) : null;
      const decodedZ = decodeType(zBits, zFlags, defaults);

      const xAddr = xEmb.mmedaddress !== undefined ? applyBaseOffset(parseIntAuto(xEmb.mmedaddress, null), baseOffset) : null;
      const yAddr = yEmb.mmedaddress !== undefined ? applyBaseOffset(parseIntAuto(yEmb.mmedaddress, null), baseOffset) : null;

      const xBits = parseIntAuto(xEmb.mmedelementsizebits, defaults.datasizeinbits);
      const yBits = parseIntAuto(yEmb.mmedelementsizebits, defaults.datasizeinbits);
      const xDecoded = decodeType(
        xBits,
        xEmb.mmedtypeflags !== undefined ? parseIntAuto(xEmb.mmedtypeflags, 0) : null,
        defaults
      );
      const yDecoded = decodeType(
        yBits,
        yEmb.mmedtypeflags !== undefined ? parseIntAuto(yEmb.mmedtypeflags, 0) : null,
        defaults
      );

      const xMajorBits = parseIntAuto(xEmb.mmedmajorstridebits, 0);
      const xMinorBits = parseIntAuto(xEmb.mmedminorstridebits, 0);
      const xStrideBits = xMajorBits > 0 ? xMajorBits : (xMinorBits > 0 ? xMinorBits : 0);
      const xStride = xStrideBits > 0 ? Math.floor(xStrideBits / 8) : null;

      const yMajorBits = parseIntAuto(yEmb.mmedmajorstridebits, 0);
      const yMinorBits = parseIntAuto(yEmb.mmedminorstridebits, 0);
      const yStrideBits = yMajorBits > 0 ? yMajorBits : (yMinorBits > 0 ? yMinorBits : 0);
      const yStride = yStrideBits > 0 ? Math.floor(yStrideBits / 8) : null;

      const xEmbedInfo = getTagAttrs(xXml, 'embedinfo') || {};
      const yEmbedInfo = getTagAttrs(yXml, 'embedinfo') || {};
      const xLinkObjId = xEmbedInfo.linkobjid ? String(xEmbedInfo.linkobjid).trim() : null;
      const yLinkObjId = yEmbedInfo.linkobjid ? String(yEmbedInfo.linkobjid).trim() : null;

      const majorBits = parseIntAuto(zEmb.mmedmajorstridebits, 0);
      const elemBytes = Math.max(1, Math.floor(zBits / 8));
      const rowStride = majorBits > 0 ? Math.floor(majorBits / 8) : cols * elemBytes;

      const decRaw = getTagText(zXml, 'decimalpl');
      const decimalpl = decRaw !== '' ? parseIntAuto(decRaw, 2) : 2;
      const xDecRaw = getTagText(xXml, 'decimalpl');
      const yDecRaw = getTagText(yXml, 'decimalpl');

      tables.push({
        id: `tbl_${uniqueId}_${tables.length}`,
        uniqueId: String(uniqueId),
        kind: 'table',
        name: title,
        category: cats[0] || '',
        categories: cats,
        cpu: 'XDF',
        cal: meta.deftitle,
        address: zAddr,
        rows,
        cols,
        type: decodedZ.type,
        colMajor: decodedZ.colMajor,
        scale: 1,
        offset: 0,
        equation: extractBaseEquation(zXml),
        decimalpl,
        unit: getTagText(zXml, 'units') || '',
        row_stride: rowStride,
        x_address: xAddr,
        x_type: xDecoded.type,
        x_scale: 1,
        x_offset: 0,
        x_stride: xStride,
        x_equation: xXml ? extractBaseEquation(xXml) : 'X',
        x_decimalpl: xDecRaw !== '' ? parseIntAuto(xDecRaw, 0) : null,
        x_unit: getTagText(xXml, 'units') || '',
        x_linkObjId: xAddr === null ? xLinkObjId : null,
        staticXAxis: xAddr === null && xLabels.length ? xLabels : null,
        y_address: yAddr,
        y_type: yDecoded.type,
        y_scale: 1,
        y_offset: 0,
        y_stride: yStride,
        y_equation: yXml ? extractBaseEquation(yXml) : 'X',
        y_decimalpl: yDecRaw !== '' ? parseIntAuto(yDecRaw, 0) : null,
        y_unit: getTagText(yXml, 'units') || '',
        y_linkObjId: yAddr === null ? yLinkObjId : null,
        staticYAxis: yAddr === null && yLabels.length ? yLabels : null,
        note: description
      });
    }

    // Parse XDFCONSTANT
    const constRe = /<XDFCONSTANT\b([^>]*)>([\s\S]*?)<\/XDFCONSTANT>/gi;
    let km;
    while ((km = constRe.exec(text)) !== null) {
      const cAttrs = parseAttrs(km[1]);
      const block = km[2];
      const title = getTagText(block, 'title') || `Constant_${uidCounter}`;
      const description = getTagText(block, 'description');
      const cats = extractCategories(block, categoryMap);
      const uniqueId = cAttrs.uniqueid || `xdf_c_${uidCounter++}`;
      const emb = getTagAttrs(block, 'EMBEDDEDDATA') || {};

      const addr = emb.mmedaddress !== undefined ? applyBaseOffset(parseIntAuto(emb.mmedaddress, null), baseOffset) : null;
      if (addr === null) continue;

      const bits = parseIntAuto(emb.mmedelementsizebits, defaults.datasizeinbits);
      const flagsVal = emb.mmedtypeflags !== undefined ? parseIntAuto(emb.mmedtypeflags, 0) : null;
      const decoded = decodeType(bits, flagsVal, defaults);
      const decRaw = getTagText(block, 'decimalpl');

      tables.push({
        id: `const_${uniqueId}_${tables.length}`,
        uniqueId: String(uniqueId),
        kind: 'constant',
        name: title,
        category: cats[0] || '',
        categories: cats,
        cpu: 'XDF',
        cal: meta.deftitle,
        address: addr,
        rows: 1,
        cols: 1,
        type: decoded.type,
        colMajor: false,
        scale: 1,
        offset: 0,
        equation: extractBaseEquation(block),
        decimalpl: decRaw !== '' ? parseIntAuto(decRaw, 2) : 2,
        unit: getTagText(block, 'units') || '',
        row_stride: Math.max(1, Math.floor(bits / 8)),
        x_address: null,
        x_type: 'u8',
        x_scale: 1,
        x_offset: 0,
        x_unit: '',
        staticXAxis: ['ค่า'],
        y_address: null,
        y_type: 'u8',
        y_scale: 1,
        y_offset: 0,
        y_unit: '',
        staticYAxis: ['Scalar'],
        note: description
      });
    }

    // Resolve linked axes (<embedinfo type="3" linkobjid="0x..." />)
    const byUniqueId = new Map();
    tables.forEach((it) => {
      if (it.uniqueId) byUniqueId.set(String(it.uniqueId).trim().toLowerCase(), it);
    });
    tables.forEach((tbl) => {
      if (tbl.kind !== 'table') return;
      if (tbl.x_linkObjId && tbl.x_address === null) {
        const linked = byUniqueId.get(tbl.x_linkObjId.toLowerCase());
        if (linked && linked.address !== undefined) {
          tbl.x_address = linked.address;
          tbl.x_type = linked.type;
          tbl.x_equation = linked.equation || tbl.x_equation;
          if (!tbl.x_unit && linked.unit) tbl.x_unit = linked.unit;
          tbl.x_stride = linked.rows === 1 && linked.cols > 1 ? null : (linked.row_stride || null);
        }
      }
      if (tbl.y_linkObjId && tbl.y_address === null) {
        const linked = byUniqueId.get(tbl.y_linkObjId.toLowerCase());
        if (linked && linked.address !== undefined) {
          tbl.y_address = linked.address;
          tbl.y_type = linked.type;
          tbl.y_equation = linked.equation || tbl.y_equation;
          if (!tbl.y_unit && linked.unit) tbl.y_unit = linked.unit;
          tbl.y_stride = linked.rows === 1 && linked.cols > 1 ? null : (linked.row_stride || null);
        }
      }
    });

    // Parse XDFFLAG
    const flagRe = /<XDFFLAG\b([^>]*)>([\s\S]*?)<\/XDFFLAG>/gi;
    let fm;
    while ((fm = flagRe.exec(text)) !== null) {
      const fAttrs = parseAttrs(fm[1]);
      const block = fm[2];
      const title = getTagText(block, 'title') || `Flag_${uidCounter}`;
      const description = getTagText(block, 'description');
      const cats = extractCategories(block, categoryMap);
      const uniqueId = fAttrs.uniqueid || `xdf_f_${uidCounter++}`;
      const emb = getTagAttrs(block, 'EMBEDDEDDATA') || {};

      const addr = emb.mmedaddress !== undefined ? applyBaseOffset(parseIntAuto(emb.mmedaddress, null), baseOffset) : null;
      if (addr === null) continue;

      const bits = parseIntAuto(emb.mmedelementsizebits, 8);
      const flagsVal = emb.mmedtypeflags !== undefined ? parseIntAuto(emb.mmedtypeflags, 0) : null;
      const decoded = decodeType(bits, flagsVal, defaults);
      const mask = parseIntAuto(getTagText(block, 'mask'), 0x01);

      flags.push({
        id: `flag_${uniqueId}_${flags.length}`,
        uniqueId: String(uniqueId),
        kind: 'flag',
        name: title,
        category: cats[0] || '',
        categories: cats,
        address: addr,
        type: decoded.type,
        mask,
        note: description
      });
    }

    // Parse XDFPATCH
    const patchRe = /<XDFPATCH\b([^>]*)>([\s\S]*?)<\/XDFPATCH>/gi;
    let pm;
    while ((pm = patchRe.exec(text)) !== null) {
      const pAttrs = parseAttrs(pm[1]);
      const block = pm[2];
      const title = getTagText(block, 'title') || `Patch_${uidCounter}`;
      const description = getTagText(block, 'description');
      const cats = extractCategories(block, categoryMap);
      const uniqueId = pAttrs.uniqueid || `xdf_p_${uidCounter++}`;

      const entries = [];
      const entryRe = /<XDFPATCHENTRY\b([^>]*)\/?>/gi;
      let em;
      while ((em = entryRe.exec(block)) !== null) {
        const eAttrs = parseAttrs(em[1]);
        const addr = eAttrs.address !== undefined ? applyBaseOffset(parseIntAuto(eAttrs.address, null), baseOffset) : null;
        if (addr === null) continue;
        const patchBytes = parseHexByteString(eAttrs.patchdata || '');
        const baseBytes = parseHexByteString(eAttrs.basedata || '');
        const datasize = parseIntAuto(eAttrs.datasize, patchBytes.length || 1);
        entries.push({
          name: eAttrs.name || `Entry ${entries.length + 1}`,
          address: addr,
          datasize,
          patchBytes,
          baseBytes
        });
      }

      if (entries.length) {
        patches.push({
          id: `patch_${uniqueId}_${patches.length}`,
          uniqueId: String(uniqueId),
          kind: 'patch',
          name: title,
          category: cats[0] || 'Patches',
          categories: cats,
          address: entries[0].address,
          entries,
          note: description
        });
      }
    }

    // Parse XDFCHECKSUM
    const chkRe = /<XDFCHECKSUM\b([^>]*)>([\s\S]*?)<\/XDFCHECKSUM>/gi;
    let chkm;
    while ((chkm = chkRe.exec(text)) !== null) {
      const cAttrs = parseAttrs(chkm[1]);
      const block = chkm[2];
      const title = getTagText(block, 'title') || `Checksum_${uidCounter++}`;
      const reg = getTagAttrs(block, 'REGION') || {};
      const emb = getTagAttrs(block, 'EMBEDDEDDATA') || {};
      const startAddress = reg.startaddress !== undefined ? parseIntAuto(reg.startaddress, null) : null;
      const endAddress = reg.endaddress !== undefined ? parseIntAuto(reg.endaddress, null) : null;
      const storeAddress = reg.storeaddress !== undefined
        ? parseIntAuto(reg.storeaddress, null)
        : (emb.mmedaddress !== undefined ? applyBaseOffset(parseIntAuto(emb.mmedaddress, null), baseOffset) : null);
      const sizeBits = parseIntAuto(reg.datasizebits || emb.mmedelementsizebits, 8);
      checksums.push({
        id: `chk_${cAttrs.uniqueid || checksums.length}`,
        name: title,
        startAddress,
        endAddress,
        storeAddress,
        sizeBits
      });
    }

    return {
      meta,
      categories,
      tables,
      flags,
      patches,
      checksums
    };
  }

  return {
    decodeXdfBytes,
    evalMathEquation,
    invertMathEquation,
    decodeType,
    parseXdf
  };
}));
