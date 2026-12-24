(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TunerMath = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Pure recursive-descent arithmetic parser & evaluator.
  // Security guarantee: NEVER uses eval() or new Function().
  function tokenize(expr) {
    const tokens = [];
    const s = String(expr || '').trim();
    let i = 0;
    const n = s.length;

    while (i < n) {
      const ch = s[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }

      // Hex literal 0x...
      if (ch === '0' && i + 1 < n && (s[i + 1] === 'x' || s[i + 1] === 'X')) {
        let j = i + 2;
        while (j < n && /[0-9a-fA-F]/.test(s[j])) j += 1;
        if (j === i + 2) throw new Error(`รูปแบบเลขฐาน 16 ไม่ถูกต้องที่ตำแหน่ง ${i}`);
        tokens.push({ type: 'num', value: parseInt(s.slice(i, j), 16) });
        i = j;
        continue;
      }

      // Decimal / scientific number
      if (/[0-9]/.test(ch) || (ch === '.' && i + 1 < n && /[0-9]/.test(s[i + 1]))) {
        let j = i;
        while (j < n && /[0-9.]/.test(s[j])) j += 1;
        if (j < n && (s[j] === 'e' || s[j] === 'E')) {
          j += 1;
          if (j < n && (s[j] === '+' || s[j] === '-')) j += 1;
          while (j < n && /[0-9]/.test(s[j])) j += 1;
        }
        const num = Number(s.slice(i, j));
        if (!Number.isFinite(num)) throw new Error(`ตัวเลขไม่ถูกต้อง: "${s.slice(i, j)}"`);
        tokens.push({ type: 'num', value: num });
        i = j;
        continue;
      }

      // Identifier (X, THIS, linked VAR name, function name)
      if (/[a-zA-Z_]/.test(ch)) {
        let j = i;
        while (j < n && /[a-zA-Z0-9_]/.test(s[j])) j += 1;
        tokens.push({ type: 'ident', value: s.slice(i, j) });
        i = j;
        continue;
      }

      // Two-char operators
      const two = s.slice(i, i + 2);
      if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||' || two === '<<' || two === '>>') {
        tokens.push({ type: 'op', value: two });
        i += 2;
        continue;
      }

      // Single-char operators & punctuation
      if ('+-*/%^<>(),&|~'.includes(ch)) {
        const type = (ch === '(' || ch === ')' || ch === ',') ? ch : 'op';
        tokens.push({ type, value: ch });
        i += 1;
        continue;
      }

      throw new Error(`พบอักขระที่ไม่รองรับในสมการ: "${ch}"`);
    }

    tokens.push({ type: 'eof', value: '' });
    return tokens;
  }

  function compileEquation(equation) {
    const rawExpr = String(equation == null || equation === '' ? 'X' : equation).trim();
    const tokens = tokenize(rawExpr);
    let pos = 0;

    function peek() { return tokens[pos]; }
    function consume() { return tokens[pos++]; }

    function parseOr() {
      let left = parseAnd();
      while (peek().type === 'op' && peek().value === '||') {
        consume();
        const right = parseAnd();
        left = { type: 'bin', op: '||', left, right };
      }
      return left;
    }

    function parseAnd() {
      let left = parseBitOr();
      while (peek().type === 'op' && peek().value === '&&') {
        consume();
        const right = parseBitOr();
        left = { type: 'bin', op: '&&', left, right };
      }
      return left;
    }

    function parseBitOr() {
      let left = parseBitAnd();
      while (peek().type === 'op' && peek().value === '|') {
        consume();
        const right = parseBitAnd();
        left = { type: 'bin', op: '|', left, right };
      }
      return left;
    }

    function parseBitAnd() {
      let left = parseComparison();
      while (peek().type === 'op' && peek().value === '&') {
        consume();
        const right = parseComparison();
        left = { type: 'bin', op: '&', left, right };
      }
      return left;
    }

    function parseComparison() {
      let left = parseShift();
      while (peek().type === 'op' && ['==', '!=', '<=', '>=', '<', '>'].includes(peek().value)) {
        const op = consume().value;
        const right = parseShift();
        left = { type: 'bin', op, left, right };
      }
      return left;
    }

    function parseShift() {
      let left = parseAddSub();
      while (peek().type === 'op' && (peek().value === '<<' || peek().value === '>>')) {
        const op = consume().value;
        const right = parseAddSub();
        left = { type: 'bin', op, left, right };
      }
      return left;
    }

    function parseAddSub() {
      let left = parseMulDiv();
      while (peek().type === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = consume().value;
        const right = parseMulDiv();
        left = { type: 'bin', op, left, right };
      }
      return left;
    }

    function parseMulDiv() {
      let left = parsePower();
      while (peek().type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
        const op = consume().value;
        const right = parsePower();
        left = { type: 'bin', op, left, right };
      }
      return left;
    }

    function parsePower() {
      let left = parseUnary();
      if (peek().type === 'op' && peek().value === '^') {
        consume();
        const right = parsePower(); // right-associative
        return { type: 'bin', op: '^', left, right };
      }
      return left;
    }

    function parseUnary() {
      if (peek().type === 'op' && (peek().value === '+' || peek().value === '-' || peek().value === '~')) {
        const op = consume().value;
        return { type: 'unary', op, arg: parseUnary() };
      }
      return parsePrimary();
    }

    function parsePrimary() {
      const tok = peek();
      if (tok.type === 'num') {
        consume();
        return { type: 'num', value: tok.value };
      }
      if (tok.type === 'ident') {
        consume();
        if (peek().type === '(') {
          consume(); // '('
          const args = [];
          if (peek().type !== ')') {
            args.push(parseOr());
            while (peek().type === ',') {
              consume();
              args.push(parseOr());
            }
          }
          if (peek().type !== ')') throw new Error(`วงเล็บปิด ")" หายไปหลังฟังก์ชัน ${tok.value}`);
          consume();
          return { type: 'call', name: tok.value.toUpperCase(), args };
        }
        return { type: 'var', name: tok.value.toUpperCase() };
      }
      if (tok.type === '(') {
        consume();
        const node = parseOr();
        if (peek().type !== ')') throw new Error('วงเล็บปิด ")" ไม่ครบในสมการ');
        consume();
        return node;
      }
      throw new Error(`รูปแบบสมการไม่ถูกต้องใกล้ "${tok.value || 'ท้ายสมการ'}"`);
    }

    const ast = parseOr();
    if (peek().type !== 'eof') {
      throw new Error(`พบโทเค็นเกินในสมการ: "${peek().value}"`);
    }
    return { equation: rawExpr, ast };
  }

  function evalAst(node, env) {
    if (!node) return NaN;
    switch (node.type) {
      case 'num':
        return node.value;
      case 'var': {
        const key = node.name;
        if (key === 'X' || key === 'THIS' || key === 'CELL') return env.X;
        if (key === 'PI') return Math.PI;
        if (env.vars && Object.prototype.hasOwnProperty.call(env.vars, key)) {
          return Number(env.vars[key]);
        }
        throw new Error(`ไม่พบตัวแปร "${key}" ในสมการ`);
      }
      case 'unary': {
        const v = evalAst(node.arg, env);
        if (node.op === '+') return +v;
        if (node.op === '-') return -v;
        if (node.op === '~') return ~(v | 0);
        return NaN;
      }
      case 'bin': {
        const a = evalAst(node.left, env);
        const b = evalAst(node.right, env);
        switch (node.op) {
          case '+': return a + b;
          case '-': return a - b;
          case '*': return a * b;
          case '/':
            if (b === 0) return NaN;
            return a / b;
          case '%':
            if (b === 0) return NaN;
            return a % b;
          case '^': return Math.pow(a, b);
          case '==': return a === b ? 1 : 0;
          case '!=': return a !== b ? 1 : 0;
          case '<': return a < b ? 1 : 0;
          case '<=': return a <= b ? 1 : 0;
          case '>': return a > b ? 1 : 0;
          case '>=': return a >= b ? 1 : 0;
          case '&&': return (a && b) ? 1 : 0;
          case '||': return (a || b) ? 1 : 0;
          case '&': return (a | 0) & (b | 0);
          case '|': return (a | 0) | (b | 0);
          case '<<': return (a | 0) << (b | 0);
          case '>>': return (a | 0) >> (b | 0);
          default: return NaN;
        }
      }
      case 'call': {
        const fn = node.name;
        if (fn === 'IF') {
          if (node.args.length < 3) throw new Error('ฟังก์ชัน IF ต้องมี 3 อาร์กิวเมนต์: IF(เงื่อนไข, จริง, เท็จ)');
          const cond = evalAst(node.args[0], env);
          return cond ? evalAst(node.args[1], env) : evalAst(node.args[2], env);
        }
        const vals = node.args.map((a) => evalAst(a, env));
        switch (fn) {
          case 'ABS': return Math.abs(vals[0]);
          case 'MIN': return Math.min(...vals);
          case 'MAX': return Math.max(...vals);
          case 'ROUND': return Math.round(vals[0]);
          case 'FLOOR': return Math.floor(vals[0]);
          case 'CEIL': return Math.ceil(vals[0]);
          case 'SQRT': return Math.sqrt(vals[0]);
          case 'POW': return Math.pow(vals[0], vals[1]);
          case 'LOG': return Math.log(vals[0]);
          case 'LOG10': return Math.log10 ? Math.log10(vals[0]) : Math.log(vals[0]) / Math.LN10;
          default:
            throw new Error(`ไม่รองรับฟังก์ชัน "${fn}" ในสมการ`);
        }
      }
      default:
        return NaN;
    }
  }

  const compileCache = new Map();

  function getCompiled(equation) {
    const key = String(equation == null || equation === '' ? 'X' : equation).trim();
    if (!compileCache.has(key)) {
      if (compileCache.size > 400) compileCache.clear();
      compileCache.set(key, compileEquation(key));
    }
    return compileCache.get(key);
  }

  function evaluate(equation, xVal, extraVars = null) {
    const compiled = getCompiled(equation);
    const vars = {};
    if (extraVars && typeof extraVars === 'object') {
      Object.keys(extraVars).forEach((k) => {
        vars[String(k).toUpperCase()] = Number(extraVars[k]);
      });
    }
    const res = evalAst(compiled.ast, { X: Number(xVal), vars });
    if (!Number.isFinite(res)) {
      return { ok: false, value: NaN, error: 'ผลลัพธ์สมการไม่เป็นจำนวนจริง (เช่น หารด้วยศูนย์)' };
    }
    return { ok: true, value: res };
  }

  // Invert physical value back to raw integer/float within [rawMin, rawMax].
  // Supports exact linear inversion, reciprocal/monotonic binary search, and flags non-invertible equations clearly.
  function invertToRaw(equation, targetPhys, { rawMin = 0, rawMax = 255, isFloat = false, extraVars = null } = {}) {
    const target = Number(targetPhys);
    if (!Number.isFinite(target)) {
      return { ok: false, invertible: false, error: 'ค่าเป้าหมายไม่ใช่ตัวเลข' };
    }
    const evalAt = (x) => evaluate(equation, x, extraVars);

    // 1) Fast exact linear test: f(x) = a*x + b checked at 3 sample points
    const p0 = evalAt(0);
    const p1 = evalAt(1);
    const p2 = evalAt(10);
    if (p0.ok && p1.ok && p2.ok) {
      const slope = p1.value - p0.value;
      const expectedP2 = p0.value + slope * 10;
      if (Math.abs(slope) > 1e-12 && Math.abs(p2.value - expectedP2) <= 1e-7 * Math.max(1, Math.abs(expectedP2))) {
        // Confirm at midpoint of domain too (guards against piecewise IF)
        const mid = (rawMin + rawMax) * 0.5;
        const pMid = evalAt(mid);
        const expectedMid = p0.value + slope * mid;
        if (pMid.ok && Math.abs(pMid.value - expectedMid) <= 1e-6 * Math.max(1, Math.abs(expectedMid))) {
          const exactRaw = (target - p0.value) / slope;
          const outOfRange = exactRaw < rawMin || exactRaw > rawMax;
          const finalRaw = isFloat ? exactRaw : Math.round(exactRaw);
          return {
            ok: !outOfRange,
            invertible: true,
            raw: finalRaw,
            exactRaw,
            outOfRange,
            error: outOfRange ? `ค่าที่คำนวณได้ (${exactRaw.toFixed(2)}) เกินขอบเขตของชนิดข้อมูล [${rawMin}..${rawMax}]` : null
          };
        }
      }
    }

    // 2) General monotonic search across [rawMin, rawMax] (handles 4096/X, X^2, shifted curves, etc.)
    const samples = 64;
    const pts = [];
    for (let i = 0; i <= samples; i++) {
      const rx = rawMin + ((rawMax - rawMin) * i) / samples;
      const r = evalAt(rx);
      if (r.ok) pts.push({ x: rx, y: r.value });
    }
    if (pts.length < 4) {
      return { ok: false, invertible: false, error: 'สมการไม่สามารถคำนวณผกผันกลับเป็นค่า raw ได้ กรุณาแก้ที่ค่า raw โดยตรง' };
    }

    // Find bracket containing target
    let bracket = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const y1 = pts[i].y;
      const y2 = pts[i + 1].y;
      if ((y1 <= target && target <= y2) || (y2 <= target && target <= y1)) {
        bracket = [pts[i], pts[i + 1]];
        break;
      }
    }

    if (!bracket) {
      // Check if constant equation (not dependent on X)
      const allSame = pts.every((p) => Math.abs(p.y - pts[0].y) < 1e-12);
      if (allSame) {
        return { ok: false, invertible: false, error: 'สมการนี้ไม่ขึ้นกับตัวแปร X จึงแปลงกลับเป็นค่า raw ไม่ได้ กรุณาแก้ที่ค่า raw โดยตรง' };
      }
      return {
        ok: false,
        invertible: true,
        outOfRange: true,
        error: `ค่า ${target} อยู่นอกช่วงที่เป็นไปได้ของสมการในช่วง raw [${rawMin}..${rawMax}]`
      };
    }

    // Bisection inside bracket
    let lo = bracket[0].x;
    let hi = bracket[1].x;
    let yLo = bracket[0].y;
    for (let iter = 0; iter < 52; iter++) {
      const mid = (lo + hi) * 0.5;
      const rMid = evalAt(mid);
      if (!rMid.ok) break;
      if (Math.abs(rMid.value - target) < 1e-10) {
        lo = hi = mid;
        break;
      }
      if ((yLo <= target && rMid.value <= target) || (yLo >= target && rMid.value >= target)) {
        lo = mid;
        yLo = rMid.value;
      } else {
        hi = mid;
      }
    }
    const exactRaw = (lo + hi) * 0.5;
    const cand = isFloat ? exactRaw : Math.round(exactRaw);
    const outOfRange = cand < rawMin || cand > rawMax;
    const verify = evalAt(cand);
    if (!verify.ok) {
      return { ok: false, invertible: false, error: 'ไม่สามารถแปลงค่ากลับเป็น raw ได้อย่างแม่นยำ กรุณาแก้ที่ค่า raw โดยตรง' };
    }
    return {
      ok: !outOfRange,
      invertible: true,
      raw: cand,
      exactRaw,
      outOfRange,
      error: outOfRange ? `ค่า raw (${cand}) เกินขอบเขต [${rawMin}..${rawMax}]` : null
    };
  }

  return {
    tokenize,
    compileEquation,
    evaluate,
    invertToRaw
  };
}));
