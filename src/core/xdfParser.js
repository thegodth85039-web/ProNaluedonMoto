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

  function escapeXml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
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

  function parseAddressInt(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const s = String(val).trim();
    if (/^-?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    if (/^-?[0-9a-f]+$/i.test(s) && /[a-f]/i.test(s)) return parseInt(s, 16);
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : fallback;
  }

  function repairThaiMojibake(str) {
    if (!str || typeof str !== 'string') return str;
    // Skip strings that already contain proper Unicode Thai characters
    if (/[\u0E00-\u0E7F]/.test(str)) return str;
    // Repair contiguous runs of Latin-1 chars that represent Windows-874/TIS-620 Thai bytes
    // (0xA1..0xDA, 0xDF..0xFB) mis-decoded as ISO-8859-1/Win-1252 and re-saved as UTF-8.
    // Requiring length >= 2 and at least one Thai consonant (0xA1..0xCE) avoids altering
    // standalone symbols/units like °C, ±5%, µs, 35×29, café, naïve.
    return str.replace(/[\u00A1-\u00DA\u00DF-\u00FB]{2,}/g, (run) => {
      let hasConsonant = false;
      let out = '';
      for (let i = 0; i < run.length; i++) {
        const b = run.charCodeAt(i);
        if (b >= 0xA1 && b <= 0xCE) hasConsonant = true;
        out += String.fromCharCode(b + 0x0D60);
      }
      return hasConsonant ? out : run;
    });
  }

  function getTagText(block, tagName) {
    const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, 'i');
    const m = block.match(re);
    return m ? repairThaiMojibake(unescapeXml(m[1]).trim()) : '';
  }

  function getTagAttrs(block, tagName) {
    const re = new RegExp(`<${tagName}\\b([^>]*)/?>`, 'i');
    const m = block.match(re);
    return m ? parseAttrs(m[1]) : null;
  }

  // Safe recursive-descent arithmetic evaluator (supports +, -, *, /, ^, comparisons, IF(), min/max/abs, hex literals, and linked VARs)
  function evalMathEquation(equation, xVal, varValues = null, options = null) {
    const strict = Boolean(options && options.strict);
    const expr = String(equation || 'X').trim();
    if (!expr || expr.toUpperCase() === 'X') return Number(xVal);

    const varMap = new Map();
    if (varValues && typeof varValues === 'object') {
      if (varValues instanceof Map) {
        varValues.forEach((v, k) => varMap.set(String(k).toLowerCase(), Number(v)));
      } else {
        Object.keys(varValues).forEach((k) => varMap.set(String(k).toLowerCase(), Number(varValues[k])));
      }
    }

    let pos = 0;
    const len = expr.length;

    function skipWs() {
      while (pos < len && /\s/.test(expr[pos])) pos++;
    }

    function parseComparison() {
      let left = parseExpr();
      skipWs();
      const rest = expr.slice(pos);
      const cmp = rest.match(/^(==|!=|<=|>=|<|>)/);
      if (cmp) {
        pos += cmp[1].length;
        const right = parseExpr();
        switch (cmp[1]) {
          case '==': return left === right ? 1 : 0;
          case '!=': return left !== right ? 1 : 0;
          case '<=': return left <= right ? 1 : 0;
          case '>=': return left >= right ? 1 : 0;
          case '<': return left < right ? 1 : 0;
          case '>': return left > right ? 1 : 0;
        }
      }
      return left;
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
          else left = right === 0 ? (strict ? NaN : 0) : left / right;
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

    function parseArgList() {
      const args = [];
      skipWs();
      if (pos < len && expr[pos] === ')') {
        pos++;
        return args;
      }
      while (pos < len) {
        args.push(parseComparison());
        skipWs();
        if (pos < len && (expr[pos] === ',' || expr[pos] === ';')) {
          pos++;
          continue;
        }
        if (pos < len && expr[pos] === ')') {
          pos++;
          break;
        }
        break;
      }
      return args;
    }

    function parsePrimary() {
      skipWs();
      if (pos < len && expr[pos] === '(') {
        pos++;
        const val = parseComparison();
        skipWs();
        if (pos < len && expr[pos] === ')') pos++;
        return val;
      }
      // Hex literal (e.g. 0xFF)
      const hexMatch = expr.slice(pos).match(/^0x[0-9a-f]+/i);
      if (hexMatch) {
        pos += hexMatch[0].length;
        return parseInt(hexMatch[0], 16);
      }
      // Number literal
      const numMatch = expr.slice(pos).match(/^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/);
      if (numMatch) {
        pos += numMatch[0].length;
        return parseFloat(numMatch[0]);
      }
      // Variable or function call
      const idMatch = expr.slice(pos).match(/^[a-zA-Z_][a-zA-Z0-9_]*/);
      if (idMatch) {
        const name = idMatch[0];
        const lower = name.toLowerCase();
        pos += name.length;
        skipWs();
        if (pos < len && expr[pos] === '(') {
          pos++;
          const args = parseArgList();
          if (lower === 'if') {
            if (args.length >= 3) return args[0] ? args[1] : args[2];
            return args[0] || 0;
          }
          if (lower === 'min') return args.length ? Math.min(...args) : 0;
          if (lower === 'max') return args.length ? Math.max(...args) : 0;
          if (lower === 'abs') return args.length ? Math.abs(args[0]) : 0;
          return Number(xVal);
        }
        if (lower === 'x') return Number(xVal);
        if (lower === 'true') return 1;
        if (lower === 'false') return 0;
        if (varMap.has(lower)) {
          const v = varMap.get(lower);
          return Number.isFinite(v) ? v : (strict ? NaN : Number(xVal));
        }
        return strict ? NaN : Number(xVal);
      }
      return strict ? NaN : Number(xVal);
    }

    try {
      const result = parseComparison();
      skipWs();
      if (strict && pos < len) return NaN;
      return Number.isFinite(result) ? result : (strict ? NaN : Number(xVal));
    } catch (_) {
      return strict ? NaN : Number(xVal);
    }
  }

  function invertMathEquation(equation, targetPhys, varValues = null, rawBounds = null) {
    const expr = String(equation || 'X').trim();
    const target = Number(targetPhys);
    if (!Number.isFinite(target)) return 0;
    if (!expr || expr.toUpperCase() === 'X') return target;

    const loBound = (rawBounds && Number.isFinite(rawBounds[0])) ? rawBounds[0] : 0;
    const hiBound = (rawBounds && Number.isFinite(rawBounds[1])) ? rawBounds[1] : 65535;
    const lo = Math.min(loBound, hiBound);
    const hi = Math.max(loBound, hiBound);

    // Test strict linear affine relationship safely away from x=0 singularity
    const y0 = evalMathEquation(expr, 0, varValues);
    const y1 = evalMathEquation(expr, 1, varValues);
    const y51 = evalMathEquation(expr, 51, varValues);
    const y2 = evalMathEquation(expr, 2, varValues);
    const y100 = evalMathEquation(expr, 100, varValues);
    const midPred = (y2 + y100) / 2;
    const isLinear = Number.isFinite(y0) && Number.isFinite(y1) && Number.isFinite(y2) && Number.isFinite(y51) && Number.isFinite(y100)
      && Math.abs(y51 - midPred) < 1e-6
      && Math.abs((y2 - y1) - (y1 - y0)) < 1e-6;
    if (isLinear) {
      const slope = (y100 - y0) / 100;
      if (Number.isFinite(slope) && Math.abs(slope) >= 1e-12) {
        return (target - y0) / slope;
      }
      return target;
    }

    // Bounded non-linear solver (supports 4096/X, (1024/X)*Stoich, signed intervals, etc.)
    const solveSubRange = (a, b) => {
      let bestX = a;
      let bestErr = Infinity;
      const samples = 48;
      for (let i = 0; i <= samples; i++) {
        const x = a + ((b - a) * i) / samples;
        const val = evalMathEquation(expr, x, varValues);
        if (!Number.isFinite(val)) continue;
        const err = Math.abs(val - target);
        if (err < bestErr) {
          bestErr = err;
          bestX = x;
        }
      }
      // Refine around best bracket with local bisection/golden refinement
      const step = (b - a) / samples;
      let l = Math.max(a, bestX - step);
      let r = Math.min(b, bestX + step);
      for (let iter = 0; iter < 42; iter++) {
        const m1 = l + (r - l) / 3;
        const m2 = r - (r - l) / 3;
        const e1 = Math.abs(evalMathEquation(expr, m1, varValues) - target);
        const e2 = Math.abs(evalMathEquation(expr, m2, varValues) - target);
        if (e1 < bestErr) { bestErr = e1; bestX = m1; }
        if (e2 < bestErr) { bestErr = e2; bestX = m2; }
        if (e1 <= e2) r = m2;
        else l = m1;
      }
      return { x: bestX, err: bestErr };
    };

    if (lo < 0 && hi > 0) {
      const neg = solveSubRange(lo, -1e-4);
      const pos = solveSubRange(1e-4, hi);
      return neg.err < pos.err ? neg.x : pos.x;
    }
    const safeLo = (lo === 0 && hi >= 1 && !Number.isFinite(4096 / 0) && /\/\s*x\b/i.test(expr)) ? 1 : lo;
    return solveSubRange(safeLo, hi).x;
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

  function extractBaseMath(block) {
    const re = /<MATH\b([^>]*)>([\s\S]*?)<\/MATH>|<MATH\b([^>]*)\/>/gi;
    let m;
    let firstMath = null;
    while ((m = re.exec(block)) !== null) {
      const attrStr = m[1] !== undefined ? m[1] : (m[3] || '');
      const bodyStr = m[2] || '';
      const attrs = parseAttrs(attrStr);
      if (attrs.equation) {
        const vars = [];
        const vRe = /<VAR\b([^>]*)\/?>/gi;
        let vm;
        while ((vm = vRe.exec(bodyStr)) !== null) {
          const va = parseAttrs(vm[1]);
          if (va.id && va.id.toLowerCase() !== 'x') {
            vars.push({
              id: va.id,
              type: (va.type || '').toLowerCase(),
              linkid: va.linkid ? String(va.linkid).trim() : '',
              address: va.address !== undefined ? parseAddressInt(va.address, null) : null,
              sizeinbits: va.sizeinbits !== undefined ? parseIntAuto(va.sizeinbits, 8) : null
            });
          }
        }
        const entry = { equation: attrs.equation, vars };
        if (!firstMath) firstMath = entry;
        if (attrs.row === undefined && attrs.col === undefined) {
          return entry;
        }
      }
    }
    return firstMath || { equation: 'X', vars: [] };
  }

  function extractBaseEquation(block) {
    return extractBaseMath(block).equation;
  }

  function decodeXdfBytes(inputBytes) {
    const arr = inputBytes instanceof Uint8Array
      ? inputBytes
      : new Uint8Array(inputBytes || 0);
    if (!arr.length) return '';
    // Handle UTF-16 BOM / UTF-8 BOM from Windows tools
    if (arr.length >= 2 && arr[0] === 0xFF && arr[1] === 0xFE) {
      return new TextDecoder('utf-16le').decode(arr.slice(2));
    }
    if (arr.length >= 2 && arr[0] === 0xFE && arr[1] === 0xFF) {
      try {
        return new TextDecoder('utf-16be').decode(arr.slice(2));
      } catch (_) {}
    }
    const cleanArr = (arr.length >= 3 && arr[0] === 0xEF && arr[1] === 0xBB && arr[2] === 0xBF) ? arr.slice(3) : arr;
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(cleanArr);
    } catch (_) {
      try {
        return new TextDecoder('windows-874').decode(cleanArr);
      } catch (_w) {
        return new TextDecoder('latin1').decode(cleanArr);
      }
    }
  }

  function inferSmartCategory(title, unit = '', kind = 'table') {
    const s = `${title || ''} ${unit || ''}`.toLowerCase();
    if (kind === 'flag' || kind === 'patch' || /\b(flag|patch|o2|closed\s*loop|decel|sensor|feedback|backfire)\b/.test(s)) {
      return 'สวิตช์และฟังก์ชัน (Flags & Patches)';
    }
    if (/\b(fuel|inj|injector|afr|ve|lambda|enrich|trim)\b|น้ำมัน|ฉีด|เชื้อเพลิง/.test(s)) {
      return 'ตารางน้ำมัน (Fuel)';
    }
    if (/\b(ign|ignition|spark|timing|advance|btdc|dwell)\b|องศา|จุดระเบิด|\bไฟ/.test(s)) {
      return 'ตารางองศาไฟ (Ignition)';
    }
    if (/\b(axis|breakpoint|tps|tp|iap|map)\b|แกน|ลิ้นเร่ง|เปอร์เซ็นต์/.test(s) && kind === 'table') {
      return 'แกนรอบและคันเร่ง (RPM / TPS Axes)';
    }
    if (kind === 'constant' || /\b(rev|limit|limiter|idle|cut)\b|รอบตัด|ปลดรอบ|เดินเบา/.test(s)) {
      return 'รอบตัดและค่าเดี่ยว (Limiters & Constants)';
    }
    return 'ตารางอื่นๆ (Tables)';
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
      labels[idx] = rawVal !== '' && Number.isFinite(num) ? num : repairThaiMojibake(rawVal);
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

  function normalizeUid(val) {
    if (val === undefined || val === null) return '';
    const s = String(val).trim().toLowerCase();
    if (!s) return '';
    if (/^0x[0-9a-f]+$/i.test(s)) return `0x${parseInt(s, 16).toString(16)}`;
    if (/^[0-9a-f]+$/i.test(s)) return `0x${parseInt(s, 16).toString(16)}`;
    return s;
  }

  function parseXdf(xmlText) {
    const text = String(xmlText || '').replace(/\u0000+$/, '');
    const isBinaryOrEncrypted = text.includes('\u0000') || !/<XDFFORMAT|<XDFHEADER|<XDFTABLE|<XDFCONSTANT|<XDFFLAG/i.test(text);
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
        error: 'ไฟล์ .xdf นี้ถูกล็อก/เข้ารหัสจากผู้สร้างไฟล์ใน TunerPro จึงไม่สามารถอ่านตารางได้ — กรุณาใช้ไฟล์ .xdf ที่ไม่ได้ล็อกรหัส'
      };
    }

    const headerMatch = text.match(/<XDFHEADER\b[^>]*>([\s\S]*?)<\/XDFHEADER>/i);
    const headerXml = headerMatch ? headerMatch[1] : '';

    const baseAttrs = getTagAttrs(headerXml, 'BASEOFFSET') || {};
    const baseOffset = {
      offset: parseAddressInt(baseAttrs.offset, 0),
      subtract: parseIntAuto(baseAttrs.subtract, 0) === 1
    };

    const defAttrs = getTagAttrs(headerXml, 'DEFAULTS') || {};
    const defaults = {
      datasizeinbits: parseIntAuto(defAttrs.datasizeinbits, 8),
      sigdigits: parseIntAuto(defAttrs.sigdigits, 2),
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
        const catName = repairThaiMojibake(attrs.name);
        categoryMap[idx] = catName;
        if (!categories.includes(catName)) categories.push(catName);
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

      const zAddr = zEmb.mmedaddress !== undefined ? applyBaseOffset(parseAddressInt(zEmb.mmedaddress, null), baseOffset) : null;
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

      const xAddr = xEmb.mmedaddress !== undefined ? applyBaseOffset(parseAddressInt(xEmb.mmedaddress, null), baseOffset) : null;
      const yAddr = yEmb.mmedaddress !== undefined ? applyBaseOffset(parseAddressInt(yEmb.mmedaddress, null), baseOffset) : null;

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
      const xEmbedType = xEmbedInfo.type !== undefined ? parseIntAuto(xEmbedInfo.type, 0) : null;
      const yEmbedType = yEmbedInfo.type !== undefined ? parseIntAuto(yEmbedInfo.type, 0) : null;
      const xLinkObjId = xEmbedInfo.linkobjid ? String(xEmbedInfo.linkobjid).trim() : null;
      const yLinkObjId = yEmbedInfo.linkobjid ? String(yEmbedInfo.linkobjid).trim() : null;

      // Respect TunerPro <embedinfo type="3" linkobjid="..." /> even when a stale <EMBEDDEDDATA> exists on the axis,
      // and <embedinfo type="1"> (static LABEL axis).
      const xUseStatic = xEmbedType === 1 && xLabels.length > 0;
      const yUseStatic = yEmbedType === 1 && yLabels.length > 0;
      const xEffectiveLink = ((xEmbedType === 3 && xLinkObjId) || (xAddr === null && xLinkObjId && xEmbedType !== 1)) ? xLinkObjId : null;
      const yEffectiveLink = ((yEmbedType === 3 && yLinkObjId) || (yAddr === null && yLinkObjId && yEmbedType !== 1)) ? yLinkObjId : null;

      const majorBits = parseIntAuto(zEmb.mmedmajorstridebits, 0);
      const elemBytes = Math.max(1, Math.floor(zBits / 8));
      const rowStride = majorBits > 0 ? Math.floor(majorBits / 8) : cols * elemBytes;

      const decRaw = getTagText(zXml, 'decimalpl');
      const decimalpl = decRaw !== '' ? parseIntAuto(decRaw, defaults.sigdigits) : defaults.sigdigits;
      const xDecRaw = getTagText(xXml, 'decimalpl');
      const yDecRaw = getTagText(yXml, 'decimalpl');
      const zMath = extractBaseMath(zXml);
      const xMath = xXml ? extractBaseMath(xXml) : { equation: 'X', vars: [] };
      const yMath = yXml ? extractBaseMath(yXml) : { equation: 'X', vars: [] };

      tables.push({
        id: `tbl_${uniqueId}_${tables.length}`,
        uniqueId: String(uniqueId),
        kind: 'table',
        name: title,
        category: cats[0] || inferSmartCategory(title, getTagText(zXml, 'units') || '', 'table'),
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
        equation: zMath.equation,
        mathVars: zMath.vars,
        decimalpl,
        unit: getTagText(zXml, 'units') || '',
        row_stride: rowStride,
        x_address: xUseStatic ? null : xAddr,
        x_type: xDecoded.type,
        x_scale: 1,
        x_offset: 0,
        x_stride: xStride,
        x_equation: xMath.equation,
        x_mathVars: xMath.vars,
        x_decimalpl: xDecRaw !== '' ? parseIntAuto(xDecRaw, 0) : null,
        x_unit: getTagText(xXml, 'units') || '',
        x_embedType: xEmbedType,
        x_linkObjId: xUseStatic ? null : xEffectiveLink,
        staticXAxis: (xUseStatic || (xAddr === null && xLabels.length)) ? xLabels : null,
        y_address: yUseStatic ? null : yAddr,
        y_type: yDecoded.type,
        y_scale: 1,
        y_offset: 0,
        y_stride: yStride,
        y_equation: yMath.equation,
        y_mathVars: yMath.vars,
        y_decimalpl: yDecRaw !== '' ? parseIntAuto(yDecRaw, 0) : null,
        y_unit: getTagText(yXml, 'units') || '',
        y_embedType: yEmbedType,
        y_linkObjId: yUseStatic ? null : yEffectiveLink,
        staticYAxis: (yUseStatic || (yAddr === null && yLabels.length)) ? yLabels : null,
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

      const addr = emb.mmedaddress !== undefined ? applyBaseOffset(parseAddressInt(emb.mmedaddress, null), baseOffset) : null;
      if (addr === null) continue;

      const bits = parseIntAuto(emb.mmedelementsizebits, defaults.datasizeinbits);
      const flagsVal = emb.mmedtypeflags !== undefined ? parseIntAuto(emb.mmedtypeflags, 0) : null;
      const decoded = decodeType(bits, flagsVal, defaults);
      const decRaw = getTagText(block, 'decimalpl');
      const cMath = extractBaseMath(block);

      tables.push({
        id: `const_${uniqueId}_${tables.length}`,
        uniqueId: String(uniqueId),
        kind: 'constant',
        name: title,
        category: cats[0] || inferSmartCategory(title, getTagText(block, 'units') || '', 'constant'),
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
        equation: cMath.equation,
        mathVars: cMath.vars,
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
    // Strictly follows TunerPro spec: type="3" overrides any stale <EMBEDDEDDATA> on the axis,
    // and matches uniqueid/linkobjid by normalized hex value (so 0x001A matches 0x1a).
    const byUniqueId = new Map();
    tables.forEach((it) => {
      if (it.uniqueId) {
        const norm = normalizeUid(it.uniqueId);
        if (norm) byUniqueId.set(norm, it);
        byUniqueId.set(String(it.uniqueId).trim().toLowerCase(), it);
      }
    });
    const resolveLinkedStride = (linked) => {
      if (!linked) return null;
      if (linked.rows === 1 && linked.cols > 1) return null;
      if (linked.colMajor && linked.cols === 1) return null;
      return linked.row_stride || null;
    };
    tables.forEach((tbl) => {
      if (tbl.kind !== 'table') return;
      if (tbl.x_linkObjId && (tbl.x_embedType === 3 || tbl.x_address === null)) {
        const linked = byUniqueId.get(normalizeUid(tbl.x_linkObjId)) || byUniqueId.get(tbl.x_linkObjId.toLowerCase());
        if (linked && linked.address !== undefined && linked.address !== null) {
          tbl.x_address = linked.address;
          tbl.x_type = linked.type;
          tbl.x_equation = linked.equation || tbl.x_equation;
          tbl.x_mathVars = Array.isArray(linked.mathVars) && linked.mathVars.length ? linked.mathVars : tbl.x_mathVars;
          if (tbl.x_decimalpl === null || tbl.x_decimalpl === undefined || tbl.x_embedType === 3) {
            if (linked.decimalpl !== null && linked.decimalpl !== undefined) tbl.x_decimalpl = linked.decimalpl;
          }
          if (!tbl.x_unit && linked.unit) tbl.x_unit = linked.unit;
          tbl.x_stride = resolveLinkedStride(linked);
          tbl.staticXAxis = null;
        }
      }
      if (tbl.y_linkObjId && (tbl.y_embedType === 3 || tbl.y_address === null)) {
        const linked = byUniqueId.get(normalizeUid(tbl.y_linkObjId)) || byUniqueId.get(tbl.y_linkObjId.toLowerCase());
        if (linked && linked.address !== undefined && linked.address !== null) {
          tbl.y_address = linked.address;
          tbl.y_type = linked.type;
          tbl.y_equation = linked.equation || tbl.y_equation;
          tbl.y_mathVars = Array.isArray(linked.mathVars) && linked.mathVars.length ? linked.mathVars : tbl.y_mathVars;
          if (tbl.y_decimalpl === null || tbl.y_decimalpl === undefined || tbl.y_embedType === 3) {
            if (linked.decimalpl !== null && linked.decimalpl !== undefined) tbl.y_decimalpl = linked.decimalpl;
          }
          if (!tbl.y_unit && linked.unit) tbl.y_unit = linked.unit;
          tbl.y_stride = resolveLinkedStride(linked);
          tbl.staticYAxis = null;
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

      const addr = emb.mmedaddress !== undefined ? applyBaseOffset(parseAddressInt(emb.mmedaddress, null), baseOffset) : null;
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
        category: cats[0] || inferSmartCategory(title, '', 'flag'),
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
        const addr = eAttrs.address !== undefined ? applyBaseOffset(parseAddressInt(eAttrs.address, null), baseOffset) : null;
        if (addr === null) continue;
        const patchBytes = parseHexByteString(eAttrs.patchdata || '');
        const baseBytes = parseHexByteString(eAttrs.basedata || '');
        const datasize = parseIntAuto(eAttrs.datasize, patchBytes.length || 1);
        entries.push({
          name: repairThaiMojibake(eAttrs.name || `Entry ${entries.length + 1}`),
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
      const startAddress = reg.startaddress !== undefined ? parseAddressInt(reg.startaddress, null) : null;
      const endAddress = reg.endaddress !== undefined ? parseAddressInt(reg.endaddress, null) : null;
      const storeAddress = reg.storeaddress !== undefined
        ? parseAddressInt(reg.storeaddress, null)
        : (emb.mmedaddress !== undefined ? applyBaseOffset(parseAddressInt(emb.mmedaddress, null), baseOffset) : null);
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

  function encodeTypeMeta(typeStr, colMajor = false) {
    const t = String(typeStr || 'u8').toLowerCase();
    let bits = 8;
    if (t.includes('32')) bits = 32;
    else if (t.includes('16')) bits = 16;
    let flags = 0;
    if (t.startsWith('i')) flags |= 0x01;
    if (t.endsWith('le')) flags |= 0x02;
    if (colMajor) flags |= 0x04;
    if (t.startsWith('f')) flags |= 0x10000;
    return { bits, flagsHex: `0x${flags.toString(16).toUpperCase()}` };
  }

  function formatHexAddr(addr) {
    return `0x${Math.max(0, Number(addr) || 0).toString(16).toUpperCase()}`;
  }

  function buildXdfXml(meta = {}, items = []) {
    const list = Array.isArray(items) ? items : [];
    const deftitle = meta.deftitle || 'ProNaluedon Custom XDF';
    const desc = meta.description || 'Generated by ProNaluedon Moto (.bin/.xdf)';
    const author = meta.author || 'ProNaluedon Moto';
    const romSizeAttr = Number.isFinite(Number(meta.expectedRomSize)) && Number(meta.expectedRomSize) > 0
      ? ` size="${formatHexAddr(meta.expectedRomSize)}"`
      : '';

    const catNames = [];
    list.forEach((it) => {
      if (it && it.category && !catNames.includes(it.category)) catNames.push(it.category);
    });
    const catIdxByName = new Map();
    catNames.forEach((name, i) => catIdxByName.set(name, i + 1));

    const headerParts = [
      `  <XDFHEADER>`,
      `    <flags>0x1</flags>`,
      `    <deftitle>${escapeXml(deftitle)}</deftitle>`,
      `    <description>${escapeXml(desc)}</description>`,
      `    <author>${escapeXml(author)}</author>`,
      `    <BASEOFFSET offset="0" subtract="0" />`,
      `    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="1" float="0" />`,
      romSizeAttr ? `    <REGION type="0xFFFFFFFF" startaddress="0x0"${romSizeAttr} regionflags="0x0" name="Binary File" />` : '',
      ...catNames.map((name, idx) => `    <CATEGORY index="0x${idx.toString(16).toUpperCase()}" name="${escapeXml(name)}" />`),
      `  </XDFHEADER>`
    ].filter(Boolean);

    const bodyParts = [];
    list.forEach((it, idx) => {
      if (!it) return;
      const uid = it.uniqueId && /^0x[0-9a-f]+$/i.test(String(it.uniqueId))
        ? it.uniqueId
        : `0x${(0x1000 + idx).toString(16).toUpperCase()}`;
      const catId = it.category && catIdxByName.has(it.category) ? catIdxByName.get(it.category) : null;
      const catMem = catId ? `\n    <CATEGORYMEM index="0" category="${catId}" />` : '';
      const noteTag = it.note ? `\n    <description>${escapeXml(it.note)}</description>` : '';

      if (it.kind === 'constant') {
        const tm = encodeTypeMeta(it.type, false);
        bodyParts.push(
`  <XDFCONSTANT uniqueid="${escapeXml(uid)}">
    <title>${escapeXml(it.name || `Constant_${idx + 1}`)}</title>${noteTag}${catMem}
    <EMBEDDEDDATA mmedtypeflags="${tm.flagsHex}" mmedaddress="${formatHexAddr(it.address)}" mmedelementsizebits="${tm.bits}" />
    <units>${escapeXml(it.unit || '')}</units>
    <decimalpl>${Number.isInteger(it.decimalpl) ? it.decimalpl : 2}</decimalpl>
    <MATH equation="${escapeXml(it.equation || 'X')}"><VAR id="X" /></MATH>
  </XDFCONSTANT>`
        );
      } else if (it.kind === 'flag') {
        const tm = encodeTypeMeta(it.type || 'u8', false);
        bodyParts.push(
`  <XDFFLAG uniqueid="${escapeXml(uid)}">
    <title>${escapeXml(it.name || `Flag_${idx + 1}`)}</title>${noteTag}${catMem}
    <EMBEDDEDDATA mmedtypeflags="${tm.flagsHex}" mmedaddress="${formatHexAddr(it.address)}" mmedelementsizebits="${tm.bits}" />
    <mask>${formatHexAddr(it.mask || 1)}</mask>
  </XDFFLAG>`
        );
      } else if (it.kind === 'table') {
        const rows = Math.max(1, Number(it.rows) || 1);
        const cols = Math.max(1, Number(it.cols) || 1);
        const zm = encodeTypeMeta(it.type, Boolean(it.colMajor));
        const xm = encodeTypeMeta(it.x_type || 'u8', false);
        const ym = encodeTypeMeta(it.y_type || 'u8', false);
        const elemBytes = Math.max(1, Math.floor(zm.bits / 8));
        const rowStrideBits = (it.row_stride && it.row_stride > 0) ? it.row_stride * 8 : (cols * elemBytes * 8);

        let xAxisBody = `      <indexcount>${cols}</indexcount>\n      <units>${escapeXml(it.x_unit || '')}</units>`;
        if (it.x_address !== null && it.x_address !== undefined) {
          xAxisBody += `\n      <EMBEDDEDDATA mmedtypeflags="${xm.flagsHex}" mmedaddress="${formatHexAddr(it.x_address)}" mmedelementsizebits="${xm.bits}" mmedcolcount="${cols}" />`;
          xAxisBody += `\n      <MATH equation="${escapeXml(it.x_equation || 'X')}"><VAR id="X" /></MATH>`;
        } else {
          const xLabels = Array.isArray(it.staticXAxis) && it.staticXAxis.length
            ? it.staticXAxis
            : Array.from({ length: cols }, (_, c) => c + 1);
          for (let c = 0; c < cols; c++) {
            const lbl = xLabels[c] !== undefined ? xLabels[c] : (c + 1);
            xAxisBody += `\n      <LABEL index="${c}" value="${escapeXml(lbl)}" />`;
          }
        }

        let yAxisBody = `      <indexcount>${rows}</indexcount>\n      <units>${escapeXml(it.y_unit || '')}</units>`;
        if (it.y_address !== null && it.y_address !== undefined) {
          yAxisBody += `\n      <EMBEDDEDDATA mmedtypeflags="${ym.flagsHex}" mmedaddress="${formatHexAddr(it.y_address)}" mmedelementsizebits="${ym.bits}" mmedrowcount="${rows}" />`;
          yAxisBody += `\n      <MATH equation="${escapeXml(it.y_equation || 'X')}"><VAR id="X" /></MATH>`;
        } else {
          const yLabels = Array.isArray(it.staticYAxis) && it.staticYAxis.length
            ? it.staticYAxis
            : Array.from({ length: rows }, (_, r) => r + 1);
          for (let r = 0; r < rows; r++) {
            const lbl = yLabels[r] !== undefined ? yLabels[r] : (r + 1);
            yAxisBody += `\n      <LABEL index="${r}" value="${escapeXml(lbl)}" />`;
          }
        }

        bodyParts.push(
`  <XDFTABLE uniqueid="${escapeXml(uid)}">
    <title>${escapeXml(it.name || `Table_${idx + 1}`)}</title>${noteTag}${catMem}
    <XDFAXIS id="x" uniqueid="0x0">
${xAxisBody}
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
${yAxisBody}
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="${zm.flagsHex}" mmedaddress="${formatHexAddr(it.address)}" mmedelementsizebits="${zm.bits}" mmedrowcount="${rows}" mmedcolcount="${cols}" mmedmajorstridebits="${rowStrideBits}" mmedminorstridebits="0" />
      <decimalpl>${Number.isInteger(it.decimalpl) ? it.decimalpl : 2}</decimalpl>
      <units>${escapeXml(it.unit || '')}</units>
      <MATH equation="${escapeXml(it.equation || 'X')}"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>`
        );
      }
    });

    return `<!-- ProNaluedon Moto XDF XML -->\n<XDFFORMAT version="1.60">\n${headerParts.join('\n')}\n${bodyParts.join('\n')}\n</XDFFORMAT>\n`;
  }

  return {
    decodeXdfBytes,
    repairThaiMojibake,
    inferSmartCategory,
    evalMathEquation,
    invertMathEquation,
    decodeType,
    parseXdf,
    buildXdfXml
  };
}));
