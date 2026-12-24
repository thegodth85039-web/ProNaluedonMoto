(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BinMapScanner = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function readVal(u8, offset, type) {
    if (offset < 0 || offset >= u8.length) return 0;
    if (type === 'u8') return u8[offset];
    if (offset + 1 >= u8.length) return 0;
    if (type === 'u16be') return (u8[offset] << 8) | u8[offset + 1];
    if (type === 'u16le') return u8[offset] | (u8[offset + 1] << 8);
    return u8[offset];
  }

  function elemSizeOf(type) {
    return (type === 'u16be' || type === 'u16le') ? 2 : 1;
  }

  function toHexAddr(off) {
    return `0x${Math.max(0, Number(off) || 0).toString(16).toUpperCase().padStart(4, '0')}`;
  }

  function countNonTrivial(u8) {
    let count = 0;
    let firstOff = -1;
    for (let i = 0; i < u8.length; i++) {
      const b = u8[i];
      if (b !== 0x00 && b !== 0xff) {
        count += 1;
        if (firstOff < 0) firstOff = i;
      }
    }
    return {
      count,
      pct: u8.length ? (count / u8.length) * 100 : 0,
      firstOff
    };
  }

  // Extract contiguous runs of non-(0x00/0xFF) data (bridging tiny 1-2 byte zero gaps)
  function findActiveRuns(u8, maxBridgeGap = 2) {
    const rawRuns = [];
    let inRun = false;
    let start = 0;
    for (let i = 0; i <= u8.length; i++) {
      const active = i < u8.length && u8[i] !== 0x00 && u8[i] !== 0xff;
      if (active && !inRun) {
        inRun = true;
        start = i;
      } else if (!active && inRun) {
        inRun = false;
        rawRuns.push({ start, end: i });
      }
    }
    if (!rawRuns.length) return [];

    // Merge runs separated by small gaps (e.g., valid 0x00 byte inside a table)
    const merged = [Object.assign({}, rawRuns[0])];
    for (let i = 1; i < rawRuns.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = rawRuns[i];
      if (cur.start - prev.end <= maxBridgeGap) {
        prev.end = cur.end;
      } else {
        merged.push(Object.assign({}, cur));
      }
    }
    // Align 16-bit start/end if a leading/trailing 0x00 byte makes it an exact even-length block
    return merged.map((r) => {
      let s = r.start;
      let e = r.end;
      if ((s & 1) === 1 && s > 0 && u8[s - 1] === 0x00) s -= 1;
      if (((e - s) & 1) === 1 && e < u8.length && u8[e] === 0x00) e += 1;
      return { start: s, end: e, len: e - s };
    });
  }

  // Evaluate 2D matrix smoothness & periodicity for (offset, rows, cols, type)
  function evaluate2DBlock(u8, offset, rows, cols, type) {
    const eSize = elemSizeOf(type);
    const total = rows * cols;
    const byteLen = total * eSize;
    if (offset < 0 || offset + byteLen > u8.length) return null;

    let min = Infinity;
    let max = -Infinity;
    const vals = new Float64Array(total);
    const uniq = new Set();
    let printableAscii = 0;
    let zeroOrMax = 0;
    const capVal = eSize === 2 ? 0xffff : 0xff;

    for (let i = 0; i < total; i++) {
      const v = readVal(u8, offset + i * eSize, type);
      vals[i] = v;
      if (v < min) min = v;
      if (v > max) max = v;
      uniq.add(v);
      if (v === 0 || v === capVal) zeroOrMax += 1;
      if (eSize === 1 && ((v >= 0x20 && v <= 0x7e) || v === 0x0a || v === 0x0d)) printableAscii += 1;
    }

    const range = max - min;
    if (range <= 0) return null;
    if (uniq.size < Math.max(4, Math.floor(total * 0.12))) return null;
    if (zeroOrMax / total > 0.65) return null;

    let sumRowDiff = 0;
    let cntRowDiff = 0;
    let sumColDiff = 0;
    let cntColDiff = 0;
    let sumWrapDiff = 0;
    let cntWrapDiff = 0;
    let rowMonoAgree = 0;
    let rowMonoTotal = 0;
    let colMonoAgree = 0;
    let colMonoTotal = 0;

    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      let inc = 0;
      let dec = 0;
      for (let c = 0; c < cols - 1; c++) {
        const d = vals[base + c + 1] - vals[base + c];
        sumRowDiff += Math.abs(d);
        cntRowDiff += 1;
        if (d > 0) inc += 1;
        else if (d < 0) dec += 1;
      }
      if (inc + dec > 0) {
        rowMonoAgree += Math.max(inc, dec) / (inc + dec);
        rowMonoTotal += 1;
      }
      if (r < rows - 1) {
        // Jump from end of row r to start of row r+1 (should be LARGER than adjacent col diff when cols is true stride)
        sumWrapDiff += Math.abs(vals[(r + 1) * cols] - vals[base + cols - 1]);
        cntWrapDiff += 1;
      }
    }

    for (let c = 0; c < cols; c++) {
      let inc = 0;
      let dec = 0;
      for (let r = 0; r < rows - 1; r++) {
        const d = vals[(r + 1) * cols + c] - vals[r * cols + c];
        sumColDiff += Math.abs(d);
        cntColDiff += 1;
        if (d > 0) inc += 1;
        else if (d < 0) dec += 1;
      }
      if (inc + dec > 0) {
        colMonoAgree += Math.max(inc, dec) / (inc + dec);
        colMonoTotal += 1;
      }
    }

    const avgRowDiff = cntRowDiff ? sumRowDiff / cntRowDiff : range;
    const avgColDiff = cntColDiff ? sumColDiff / cntColDiff : range;
    const avgWrapDiff = cntWrapDiff ? sumWrapDiff / cntWrapDiff : 0;

    // Normalized smoothness: lower is smoother (perfect smooth surface is ~0.02..0.12)
    const normRow = avgRowDiff / range;
    const normCol = avgColDiff / range;
    const normSmooth = (normRow + normCol) * 0.5;
    const monoScore = ((rowMonoTotal ? rowMonoAgree / rowMonoTotal : 0) + (colMonoTotal ? colMonoAgree / colMonoTotal : 0)) * 0.5;

    // Stride sanity: if col diff is much smoother than random, wrapDiff >= avgRowDiff usually holds on true 2D maps
    const wrapRatio = avgRowDiff > 0 ? avgWrapDiff / avgRowDiff : 1;
    const asciiPenalty = (eSize === 1 && printableAscii / total > 0.85 && monoScore < 0.78) ? 0.35 : 0;

    // Higher score = better 2D ECU map candidate
    const smoothnessTerm = Math.max(0, 1 - normSmooth * 4.5);
    const wrapBonus = Math.min(0.25, Math.max(0, (wrapRatio - 1.1) * 0.08));
    const u16Bonus = eSize === 2 ? 0.06 : 0;
    const score = smoothnessTerm * 0.55 + monoScore * 0.35 + wrapBonus + u16Bonus - asciiPenalty;

    return {
      offset,
      rows,
      cols,
      type,
      eSize,
      byteLen,
      min,
      max,
      range,
      normRow,
      normCol,
      normSmooth,
      monoScore,
      wrapRatio,
      score
    };
  }

  // Check if a 1D block is a clean strictly-ascending axis (e.g. RPM or TPS breakpoints)
  function evaluate1DAxis(u8, offset, count, type) {
    const eSize = elemSizeOf(type);
    const byteLen = count * eSize;
    if (offset < 0 || offset + byteLen > u8.length || count < 6) return null;
    const vals = [];
    for (let i = 0; i < count; i++) {
      vals.push(readVal(u8, offset + i * eSize, type));
    }
    let asc = 0;
    let eq = 0;
    let minStep = Infinity;
    let maxStep = 0;
    for (let i = 1; i < vals.length; i++) {
      const d = vals[i] - vals[i - 1];
      if (d > 0) {
        asc += 1;
        if (d < minStep) minStep = d;
        if (d > maxStep) maxStep = d;
      } else if (d === 0) {
        eq += 1;
      } else {
        return null; // Not monotonic ascending
      }
    }
    if (asc < count - 1) return null;
    if (eq > 0) return null;
    const span = vals[vals.length - 1] - vals[0];
    if (span <= 0) return null;
    // Reject wild exponential jumps (like random pointers)
    if (minStep > 0 && maxStep / minStep > 16) return null;

    // Classify RPM-like vs TPS-like vs Generic Axis
    let axisHint = 'แกนตาราง';
    if (eSize === 2 && vals[0] >= 400 && vals[0] <= 2500 && vals[vals.length - 1] >= 5000 && vals[vals.length - 1] <= 18000) {
      axisHint = 'แกนรอบเครื่อง (RPM)';
    } else if (vals[0] <= 50 && vals[vals.length - 1] >= 80 && vals[vals.length - 1] <= 1200) {
      axisHint = 'แกนคันเร่ง/โหลด (TPS/Load)';
    }
    return {
      offset,
      count,
      type,
      byteLen,
      vals,
      axisHint,
      score: 0.7 + Math.min(0.25, count / 100) + (axisHint !== 'แกนตาราง' ? 0.15 : 0)
    };
  }

  function bestFactorizationForRun(u8, start, len) {
    const candidates = [];
    for (const type of ['u16be', 'u16le', 'u8']) {
      const eSize = elemSizeOf(type);
      if (len % eSize !== 0) continue;
      const total = len / eSize;
      if (total < 16 || total > 1024) continue;

      // Test all clean factorizations (rows, cols) >= 4
      for (let rows = 4; rows <= Math.min(32, total); rows++) {
        if (total % rows !== 0) continue;
        const cols = total / rows;
        if (cols < 4 || cols > 32) continue;
        const ev = evaluate2DBlock(u8, start, rows, cols, type);
        if (!ev) continue;
        // Slight preference for typical motorcycle shapes (rows around 8..25, cols around 8..21)
        const aspect = Math.max(rows, cols) / Math.min(rows, cols);
        const shapeBonus = aspect <= 2.2 ? 0.05 : -0.04;
        candidates.push(Object.assign({}, ev, { totalScore: ev.score + shapeBonus }));
      }
    }
    candidates.sort((a, b) => b.totalScore - a.totalScore);
    return candidates[0] || null;
  }

  function makeNumericLabels(n, prefix) {
    return Array.from({ length: n }, (_, i) => (prefix ? `${prefix}${i + 1}` : String(i + 1)));
  }

  function buildTableItem(idx, ev, axisX, axisY) {
    const addrHex = toHexAddr(ev.offset);
    const id = `autoscan_tbl_${idx}_${ev.offset.toString(16)}`;
    const xLabels = axisX && axisX.count === ev.cols
      ? axisX.vals.map((v) => String(v))
      : makeNumericLabels(ev.cols, 'C');
    const yLabels = axisY && axisY.count === ev.rows
      ? axisY.vals.map((v) => String(v))
      : makeNumericLabels(ev.rows, 'R');

    const confText = ev.score >= 0.72 ? 'ความเชื่อมั่นสูง' : 'ความเชื่อมั่นปานกลาง';
    return {
      id,
      uniqueId: id,
      kind: 'table',
      name: `ตาราง #${idx} [${ev.rows}×${ev.cols} • ${ev.type}] @ ${addrHex}`,
      description: `สแกนอัตโนมัติจากไบต์จริงในไฟล์ .bin (${confText} • ช่วงค่าดิบ ${ev.min}–${ev.max}) — กรุณาตรวจสอบตำแหน่ง/สูตรก่อนอัดลงกล่องจริง`,
      category: 'ตาราง 2D/3D (สแกนจาก .bin)',
      address: ev.offset,
      rows: ev.rows,
      cols: ev.cols,
      type: ev.type,
      scale: 1,
      offset: 0,
      equation: 'X',
      decimalpl: 0,
      unit: 'raw',
      majorOrder: 'row',
      xAxisName: axisX && axisX.count === ev.cols ? axisX.axisHint : 'Col (Index)',
      yAxisName: axisY && axisY.count === ev.rows ? axisY.axisHint : 'Row (Index)',
      xLabels,
      yLabels,
      autoScanned: true,
      scanConfidence: ev.score >= 0.72 ? 'high' : 'medium',
      scanScore: Number(ev.score.toFixed(3))
    };
  }

  function buildAxisItem(idx, ax) {
    const addrHex = toHexAddr(ax.offset);
    const id = `autoscan_axis_${idx}_${ax.offset.toString(16)}`;
    return {
      id,
      uniqueId: id,
      kind: 'table',
      name: `${ax.axisHint} #${idx} [1×${ax.count} • ${ax.type}] @ ${addrHex}`,
      description: `แกนค่าเรียงลำดับจากไบต์จริงใน .bin (${ax.vals[0]} → ${ax.vals[ax.vals.length - 1]})`,
      category: 'แกนรอบ/คันเร่ง (สแกนจาก .bin)',
      address: ax.offset,
      rows: 1,
      cols: ax.count,
      type: ax.type,
      scale: 1,
      offset: 0,
      equation: 'X',
      decimalpl: 0,
      unit: ax.axisHint.includes('RPM') ? 'RPM' : 'raw',
      majorOrder: 'row',
      xAxisName: 'จุดแกน',
      yAxisName: 'ค่า',
      xLabels: makeNumericLabels(ax.count, ''),
      yLabels: ['ค่า'],
      autoScanned: true,
      scanConfidence: 'medium'
    };
  }

  function buildConstantItem(idx, offset, type, rawVal) {
    const addrHex = toHexAddr(offset);
    const id = `autoscan_const_${idx}_${offset.toString(16)}`;
    return {
      id,
      uniqueId: id,
      kind: 'constant',
      name: `ค่าเดี่ยว #${idx} [${type}] @ ${addrHex}`,
      description: `สแกนพบค่าเดี่ยวจากไบต์จริงใน .bin (ค่าเดิม ${rawVal}) — ตรวจสอบความหมายก่อนอัดลงกล่อง`,
      category: 'ค่าเดี่ยว / ลิมิตเตอร์ (สแกนจาก .bin)',
      address: offset,
      rows: 1,
      cols: 1,
      type,
      scale: 1,
      offset: 0,
      equation: 'X',
      decimalpl: 0,
      unit: 'raw',
      autoScanned: true,
      scanConfidence: 'medium'
    };
  }

  function rangesOverlap(aStart, aLen, bStart, bLen) {
    return aStart < (bStart + bLen) && bStart < (aStart + aLen);
  }

  function scanDenseRom(u8, maxTables = 12) {
    const len = u8.length;
    const foundAxes = [];

    // 1) Scan for clean monotonic axes (u16be / u16le, lengths 25, 21, 16, 12, 10, 8)
    const axisSizes = [25, 21, 16, 12, 10, 8];
    for (let off = 0; off < len - 16; off += 2) {
      if (foundAxes.length >= 24) break;
      const b0 = u8[off];
      const b1 = u8[off + 1];
      if ((b0 === 0xff && b1 === 0xff)) continue;
      for (const type of ['u16be', 'u16le']) {
        let matched = null;
        for (const sz of axisSizes) {
          const ev = evaluate1DAxis(u8, off, sz, type);
          if (ev && ev.axisHint !== 'แกนตาราง') {
            matched = ev;
            break;
          }
        }
        if (matched) {
          if (!foundAxes.some((a) => rangesOverlap(a.offset, a.byteLen, matched.offset, matched.byteLen))) {
            foundAxes.push(matched);
            off += matched.byteLen - 2;
            break;
          }
        }
      }
    }
    foundAxes.sort((a, b) => b.score - a.score);
    const topAxes = foundAxes.slice(0, 6);

    // 2) Scan for smooth 2D calibration tables across common Honda/Motorcycle/Automotive dimensions
    const shapes = [
      { rows: 25, cols: 21 },
      { rows: 21, cols: 16 },
      { rows: 16, cols: 16 },
      { rows: 16, cols: 12 },
      { rows: 12, cols: 10 },
      { rows: 10, cols: 8 },
      { rows: 8, cols: 8 }
    ];

    const step = len > 262144 ? 64 : (len > 98304 ? 32 : 16);
    const rawHits = [];

    for (const type of ['u16be', 'u16le', 'u8']) {
      const eSize = elemSizeOf(type);
      for (const sh of shapes) {
        const byteLen = sh.rows * sh.cols * eSize;
        if (byteLen > len) continue;
        for (let off = 0; off <= len - byteLen; off += step) {
          // Ensure alignment for 16-bit types
          if (eSize === 2 && (off & 1)) off += 1;
          if (off + byteLen > len) break;

          // Ultra-fast O(1) pre-filter on first row before full evaluation
          const p0 = u8[off];
          const pMid = u8[off + (byteLen >> 1)];
          const pEnd = u8[off + byteLen - 1];
          if ((p0 === 0xff && pMid === 0xff && pEnd === 0xff) || (p0 === 0x00 && pMid === 0x00 && pEnd === 0x00)) {
            continue;
          }
          // Check first row smoothness quickly (reject random/code blocks immediately)
          let r0Min = Infinity;
          let r0Max = -Infinity;
          let r0DiffSum = 0;
          let prevV = readVal(u8, off, type);
          r0Min = prevV;
          r0Max = prevV;
          for (let c = 1; c < sh.cols; c++) {
            const v = readVal(u8, off + c * eSize, type);
            if (v < r0Min) r0Min = v;
            if (v > r0Max) r0Max = v;
            r0DiffSum += Math.abs(v - prevV);
            prevV = v;
          }
          const r0Range = r0Max - r0Min;
          if (r0Range > 0 && (r0DiffSum / (sh.cols - 1)) / r0Range > 0.38) {
            continue;
          }

          const ev = evaluate2DBlock(u8, off, sh.rows, sh.cols, type);
          if (ev && ev.normSmooth <= 0.145 && ev.monoScore >= 0.56 && ev.score >= 0.62) {
            rawHits.push(ev);
            let jump = Math.max(step, Math.floor(byteLen * 0.5));
            if (eSize === 2 && (jump & 1)) jump += 1;
            off += jump - step;
          }
        }
      }
    }

    // Prefer larger, smoother, higher-confidence non-overlapping 2D maps
    rawHits.sort((a, b) => {
      const wa = a.score + Math.min(0.18, (a.rows * a.cols) / 2500);
      const wb = b.score + Math.min(0.18, (b.rows * b.cols) / 2500);
      return wb - wa;
    });

    const chosenTables = [];
    for (const h of rawHits) {
      if (chosenTables.length >= maxTables) break;
      if (chosenTables.some((t) => rangesOverlap(t.offset, t.byteLen, h.offset, h.byteLen))) continue;
      if (topAxes.some((ax) => rangesOverlap(ax.offset, ax.byteLen, h.offset, h.byteLen))) continue;
      chosenTables.push(h);
    }

    chosenTables.sort((a, b) => a.offset - b.offset);
    return { tables: chosenTables, axes: topAxes };
  }

  function scanBinForTables(bytesInput, options = {}) {
    const t0 = Date.now();
    const u8 = bytesInput instanceof Uint8Array ? bytesInput : new Uint8Array(bytesInput || []);
    const fileName = String(options.fileName || 'factory.bin');
    const maxTables = Number(options.maxTables) || 12;

    if (!u8.length) {
      return {
        title: `สแกนอัตโนมัติ — ${fileName}`,
        isAutoScanned: true,
        categories: [],
        tables: [],
        constants: [],
        flags: [],
        patches: [],
        scanStats: { totalBytes: 0, nonTrivialCount: 0, nonTrivialPct: 0, tableCount: 0, constantCount: 0, axisCount: 0, mode: 'empty', elapsedMs: 0 }
      };
    }

    const stats = countNonTrivial(u8);
    const tables = [];
    const constants = [];
    const axes = [];
    let mode = 'dense';

    if (stats.count === 0) {
      // File is 100% 0x00/0xFF — still expose a 16x16 inspectable slice at 0x0000 with honest warning
      mode = 'blank';
    } else if (stats.pct < 18) {
      // Sparse or structured partial ROM (e.g. calibration blocks surrounded by 0xFF)
      mode = 'sparse';
      const runs = findActiveRuns(u8, 2);
      let tblIdx = 0;
      let constIdx = 0;
      let axIdx = 0;

      for (const r of runs) {
        if (r.len === 2 && constIdx < 16) {
          const vBe = readVal(u8, r.start, 'u16be');
          constIdx += 1;
          constants.push(buildConstantItem(constIdx, r.start, 'u16be', vBe));
          continue;
        }
        if (r.len === 1 && constIdx < 16) {
          constIdx += 1;
          constants.push(buildConstantItem(constIdx, r.start, 'u8', u8[r.start]));
          continue;
        }
        if (r.len >= 12 && r.len <= 64) {
          const axBe = (r.len % 2 === 0) ? evaluate1DAxis(u8, r.start, r.len / 2, 'u16be') : null;
          const axLe = (r.len % 2 === 0) ? evaluate1DAxis(u8, r.start, r.len / 2, 'u16le') : null;
          const bestAx = (axBe && (!axLe || axBe.score >= axLe.score)) ? axBe : axLe;
          if (bestAx && axIdx < 8) {
            axIdx += 1;
            axes.push(buildAxisItem(axIdx, bestAx));
            continue;
          }
        }
        if (r.len >= 16 && tblIdx < maxTables) {
          const best = bestFactorizationForRun(u8, r.start, r.len);
          if (best) {
            tblIdx += 1;
            tables.push(buildTableItem(tblIdx, best, null, null));
            continue;
          }
        }
        // Fallback for irregular active block: slice cleanly as 8-col or 16-col table at exact offset
        if (r.len >= 16 && tblIdx < maxTables) {
          const useU16 = (r.len % 2 === 0 && r.len >= 32);
          const type = useU16 ? 'u16be' : 'u8';
          const eSize = elemSizeOf(type);
          const elems = Math.min(256, Math.floor(r.len / eSize));
          const cols = elems >= 16 ? (elems % 10 === 0 ? 10 : (elems % 16 === 0 ? 16 : 8)) : 4;
          const rows = Math.max(2, Math.floor(elems / cols));
          const ev = {
            offset: r.start,
            rows,
            cols,
            type,
            min: 0,
            max: useU16 ? 65535 : 255,
            score: 0.55
          };
          tblIdx += 1;
          tables.push(buildTableItem(tblIdx, ev, null, null));
        }
      }
    } else {
      // Dense full factory ROM (48KB / 64KB / 96KB / 128KB / 256KB / 384KB / 512KB)
      mode = 'dense';
      const denseRes = scanDenseRom(u8, maxTables);
      const rpmAxis = denseRes.axes.find((a) => a.axisHint.includes('RPM')) || null;
      const tpsAxis = denseRes.axes.find((a) => a.axisHint.includes('TPS')) || null;

      denseRes.tables.forEach((ev, i) => {
        const axY = (rpmAxis && rpmAxis.count === ev.rows) ? rpmAxis : null;
        const axX = (tpsAxis && tpsAxis.count === ev.cols) ? tpsAxis : null;
        tables.push(buildTableItem(i + 1, ev, axX, axY));
      });
      denseRes.axes.forEach((ax, i) => {
        axes.push(buildAxisItem(i + 1, ax));
      });
    }

    // Guarantee at least 1 real-byte 2D table view if file has non-trivial bytes
    if (!tables.length && !axes.length && stats.firstOff >= 0) {
      const alignedOff = stats.firstOff & ~1;
      const avail = Math.min(512, u8.length - alignedOff);
      const useU16 = avail >= 128;
      const type = useU16 ? 'u16be' : 'u8';
      const cols = 16;
      const rows = Math.max(4, Math.min(16, Math.floor(avail / (cols * elemSizeOf(type)))));
      let min = Infinity;
      let max = -Infinity;
      for (let i = 0; i < rows * cols; i++) {
        const v = readVal(u8, alignedOff + i * elemSizeOf(type), type);
        if (v < min) min = v;
        if (v > max) max = v;
      }
      tables.push(buildTableItem(1, {
        offset: alignedOff,
        rows,
        cols,
        type,
        min: Number.isFinite(min) ? min : 0,
        max: Number.isFinite(max) ? max : 0,
        score: 0.5
      }, null, null));
    }

    // Match XdfParser.parseXdf() convention: tables array holds both kind:'table' and kind:'constant' items
    const allTables = [...tables, ...axes, ...constants];
    const categories = [
      { index: 0, name: 'ตาราง 2D/3D (สแกนจาก .bin)' },
      { index: 1, name: 'แกนรอบ/คันเร่ง (สแกนจาก .bin)' },
      { index: 2, name: 'ค่าเดี่ยว / ลิมิตเตอร์ (สแกนจาก .bin)' }
    ];

    return {
      title: `สแกนตารางอัตโนมัติ — ${fileName}`,
      isAutoScanned: true,
      categories,
      tables: allTables,
      constants,
      flags: [],
      patches: [],
      scanStats: {
        totalBytes: u8.length,
        nonTrivialCount: stats.count,
        nonTrivialPct: Number(stats.pct.toFixed(2)),
        firstDataOffset: stats.firstOff,
        tableCount: tables.length,
        axisCount: axes.length,
        constantCount: constants.length,
        mode,
        elapsedMs: Date.now() - t0
      }
    };
  }

  return {
    scanBinForTables,
    evaluate2DBlock,
    evaluate1DAxis,
    findActiveRuns
  };
}));
