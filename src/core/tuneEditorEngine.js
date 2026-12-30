(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./xdfParser'),
      require('./cuwParser'),
      require('./hondaRom')
    );
  } else {
    root.TuneEditorEngine = factory(
      root.XdfParser,
      root.CuwParser,
      root.HondaRom
    );
  }
}(typeof self !== 'undefined' ? self : this, function (XdfParser, CuwParser, HondaRom) {
  'use strict';

  function toU8(input) {
    if (input instanceof Uint8Array) return input;
    if (Array.isArray(input) || ArrayBuffer.isView(input)) return new Uint8Array(input);
    return new Uint8Array(0);
  }

  function formatHexOffset(offset) {
    const n = Number(offset);
    if (!Number.isFinite(n) || n < 0) return '0x0';
    return '0x' + Math.floor(n).toString(16).toUpperCase().padStart(4, '0');
  }

  /**
   * Evaluate which Smart Checksum strategy applies to this ROM + XDF pair.
   * - If original XDF defines an 8-bit checksum storeAddress whose original sum8 === 0 -> 'xdf-store'
   * - Else if original ROM passes Honda 8-bit checksum (sum8 === 0) -> 'honda-8bit'
   * - Else -> 'skip-nonstandard' (e.g. Shindengen or custom checksum) unless options.forceFix === true
   */
  function evaluateSmartChecksum(originalBytes, editedBytes, xdfDef, options = {}) {
    const orig = toU8(originalBytes);
    const edit = toU8(editedBytes);
    const len = edit.length || orig.length;
    const customOffset = Number.isInteger(options.customChecksumOffset) && options.customChecksumOffset >= 0 && options.customChecksumOffset < len
      ? options.customChecksumOffset
      : undefined;

    if (!orig.length && !edit.length) {
      return {
        mode: 'none',
        supported: false,
        willAutoFix: false,
        offset: -1,
        offsetHex: '-',
        origValid: false,
        editValid: false,
        message: 'ยังไม่มีข้อมูลไฟล์ .bin'
      };
    }

    const inspectOrig = HondaRom.inspectHondaRom(orig.length ? orig : edit, customOffset);
    const inspectEdit = HondaRom.inspectHondaRom(edit.length ? edit : orig, customOffset);

    // Check XDF <XDFCHECKSUM> first
    const xdfChecksums = xdfDef && Array.isArray(xdfDef.checksums) ? xdfDef.checksums : [];
    for (const chk of xdfChecksums) {
      if (!chk) continue;
      const bits = Number(chk.sizeBits) || 8;
      const storeAddr = Number(chk.storeAddress);
      if (bits === 8 && Number.isInteger(storeAddr) && storeAddr >= 0 && storeAddr < len) {
        // Verify if the original ROM's full 8-bit sum is 0 or fits standard Honda sum8
        if (orig.length === len) {
          const origCheck = HondaRom.inspectHondaRom(orig, storeAddr);
          if (origCheck.checksumValid) {
            const editCheck = HondaRom.inspectHondaRom(edit, storeAddr);
            const willAutoFix = !options.disableFix;
            return {
              mode: 'xdf-store',
              supported: true,
              willAutoFix,
              offset: storeAddr,
              offsetHex: formatHexOffset(storeAddr),
              origValid: true,
              editValid: editCheck.checksumValid,
              expectedByte: editCheck.expectedByte,
              currentByte: editCheck.currentByte,
              message: willAutoFix
                ? `Smart Checksum: XDF ระบุจุด 8-bit (${formatHexOffset(storeAddr)}) ตรงตามต้นฉบับ — จะแก้ไขอัตโนมัติตอนบันทึก`
                : `ปิดการแก้ Checksum ชั่วคราว (XDF 8-bit @ ${formatHexOffset(storeAddr)})`
            };
          }
        }
      }
    }

    // Standard Honda 8-bit checksum check
    if (inspectOrig.checksumValid) {
      const targetOffset = inspectEdit.checksumOffset;
      const willAutoFix = !options.disableFix;
      return {
        mode: 'honda-8bit',
        supported: true,
        willAutoFix,
        offset: targetOffset,
        offsetHex: formatHexOffset(targetOffset),
        origValid: true,
        editValid: inspectEdit.checksumValid,
        expectedByte: inspectEdit.expectedByte,
        currentByte: inspectEdit.currentByte,
        message: willAutoFix
          ? `Smart Checksum: ต้นฉบับเป็น Honda 8-bit (${formatHexOffset(targetOffset)}) — จะแก้ไขอัตโนมัติตอนบันทึก`
          : `ปิดการแก้ Checksum ชั่วคราว (Honda 8-bit @ ${formatHexOffset(targetOffset)})`
      };
    }

    // Non-standard (e.g. Shindengen or stock file whose 8-bit sum != 0)
    const targetOffset = inspectEdit.checksumOffset;
    if (options.forceFix === true && !options.disableFix) {
      return {
        mode: 'forced-honda-8bit',
        supported: false,
        willAutoFix: true,
        offset: targetOffset,
        offsetHex: formatHexOffset(targetOffset),
        origValid: false,
        editValid: inspectEdit.checksumValid,
        expectedByte: inspectEdit.expectedByte,
        currentByte: inspectEdit.currentByte,
        message: `บังคับแก้ Honda 8-bit Checksum ที่ ${formatHexOffset(targetOffset)} ตามคำสั่งผู้ใช้`
      };
    }

    return {
      mode: 'skip-nonstandard',
      supported: false,
      willAutoFix: false,
      offset: targetOffset,
      offsetHex: formatHexOffset(targetOffset),
      origValid: false,
      editValid: inspectEdit.checksumValid,
      expectedByte: inspectEdit.expectedByte,
      currentByte: inspectEdit.currentByte,
      message: 'ไฟล์ต้นฉบับไม่ได้ใช้ Honda 8-bit Checksum (เช่น กล่อง Shindengen) — ระบบจะไม่แก้ไบต์ Checksum มั่ว เพื่อป้องกันไฟล์เพี้ยน'
    };
  }

  /**
   * Apply Smart Checksum to a cloned Uint8Array without mutating caller's buffer.
   */
  function applySmartChecksum(originalBytes, editedBytes, xdfDef, options = {}) {
    const out = new Uint8Array(toU8(editedBytes));
    const evalRes = evaluateSmartChecksum(originalBytes, out, xdfDef, options);
    if (!out.length) {
      return { bytes: out, applied: false, eval: evalRes, mode: evalRes.mode, message: evalRes.message };
    }
    if (!evalRes.willAutoFix || evalRes.offset < 0 || evalRes.offset >= out.length) {
      return {
        bytes: out,
        applied: false,
        eval: evalRes,
        mode: evalRes.mode,
        offset: evalRes.offset,
        offsetHex: evalRes.offsetHex,
        message: evalRes.message
      };
    }

    const fixRes = HondaRom.fixHondaChecksum(out, evalRes.offset);
    return {
      bytes: out,
      applied: Boolean(fixRes && fixRes.ok),
      eval: evalRes,
      mode: evalRes.mode,
      offset: fixRes.offset,
      offsetHex: formatHexOffset(fixRes.offset),
      oldByte: fixRes.oldByte,
      newByte: fixRes.newByte,
      sumAfter: fixRes.sumAfter,
      message: fixRes.ok
        ? `แก้ Checksum อัตโนมัติที่ ${formatHexOffset(fixRes.offset)} (0x${fixRes.oldByte.toString(16).toUpperCase().padStart(2, '0')} -> 0x${fixRes.newByte.toString(16).toUpperCase().padStart(2, '0')})`
        : evalRes.message
    };
  }

  /**
   * Compact byte-diff Undo / Redo history stack for ROM editing.
   */
  function createHistoryStack(maxSteps = 100) {
    const limit = Math.max(5, Number(maxSteps) || 100);
    let entries = [];
    let cursor = -1; // index of currently applied entry

    function computePatch(beforeBytes, afterBytes) {
      const a = toU8(beforeBytes);
      const b = toU8(afterBytes);
      const len = Math.min(a.length, b.length);
      const diffs = [];
      for (let i = 0; i < len; i++) {
        if (a[i] !== b[i]) {
          diffs.push({ idx: i, prev: a[i], next: b[i] });
        }
      }
      return diffs;
    }

    return {
      record(beforeBytes, afterBytes, label = 'แก้ไข') {
        const diffs = computePatch(beforeBytes, afterBytes);
        if (!diffs.length) return false;
        if (cursor < entries.length - 1) {
          entries = entries.slice(0, cursor + 1);
        }
        entries.push({ label: String(label || 'แก้ไข'), diffs });
        if (entries.length > limit) {
          entries.shift();
        }
        cursor = entries.length - 1;
        return true;
      },
      canUndo() {
        return cursor >= 0;
      },
      canRedo() {
        return cursor < entries.length - 1;
      },
      peekUndoLabel() {
        return cursor >= 0 ? entries[cursor].label : '';
      },
      peekRedoLabel() {
        return cursor < entries.length - 1 ? entries[cursor + 1].label : '';
      },
      undo(romBytes) {
        if (cursor < 0 || !romBytes) return { ok: false };
        const entry = entries[cursor];
        for (let i = entry.diffs.length - 1; i >= 0; i--) {
          const d = entry.diffs[i];
          if (d.idx < romBytes.length) romBytes[d.idx] = d.prev;
        }
        cursor -= 1;
        return { ok: true, label: entry.label, changedBytes: entry.diffs.length };
      },
      redo(romBytes) {
        if (cursor >= entries.length - 1 || !romBytes) return { ok: false };
        const entry = entries[cursor + 1];
        for (let i = 0; i < entry.diffs.length; i++) {
          const d = entry.diffs[i];
          if (d.idx < romBytes.length) romBytes[d.idx] = d.next;
        }
        cursor += 1;
        return { ok: true, label: entry.label, changedBytes: entry.diffs.length };
      },
      clear() {
        entries = [];
        cursor = -1;
      },
      size() {
        return entries.length;
      },
      cursorIndex() {
        return cursor;
      }
    };
  }

  /**
   * Apply batch adjustment ('set', 'add', 'sub', 'mul', 'pct') to selected "r,c" keys.
   */
  function applyBatchEdit(romBytes, tableDef, selectedKeys, mode, amount, contextMap = null) {
    if (!romBytes || !tableDef || !selectedKeys) {
      return { ok: false, count: 0, clampedCount: 0, minVal: null, maxVal: null };
    }
    const valNum = Number(amount);
    if (!Number.isFinite(valNum)) {
      return { ok: false, count: 0, clampedCount: 0, error: 'กรุณาระบุตัวเลขที่ถูกต้อง' };
    }
    const tbl = CuwParser.readTable(romBytes, tableDef, contextMap);
    let count = 0;
    let clampedCount = 0;
    let minVal = Infinity;
    let maxVal = -Infinity;

    selectedKeys.forEach((key) => {
      const [r, c] = String(key).split(',').map(Number);
      if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= tableDef.rows || c < 0 || c >= tableDef.cols) return;
      const cur = Number(tbl.values[r][c]);
      let next = cur;
      if (mode === 'set') next = valNum;
      else if (mode === 'add') next = cur + valNum;
      else if (mode === 'sub') next = cur - valNum;
      else if (mode === 'mul') next = cur * valNum;
      else if (mode === 'pct') next = cur * (1 + valNum / 100);
      else return;

      if (!Number.isFinite(next)) return;
      CuwParser.writeTableCell(romBytes, tableDef, r, c, next, contextMap);
      const reread = CuwParser.readTable(romBytes, tableDef, contextMap);
      const actual = Number(reread.values[r][c]);
      const decTol = Math.max(0.5, Math.abs(next) * 0.03);
      // Detect byte saturation when requested value is way beyond raw range (e.g. > 255 on u8)
      if ((next > actual && Math.abs(next - actual) > decTol) || (next < actual && Math.abs(next - actual) > decTol)) {
        // Double check if adjacent step in same direction also clips
        const raw = reread.rawValues[r][c];
        const t = String(tableDef.type || 'u8').toLowerCase();
        const atUpperBound = (t === 'u8' && raw === 255 && next > actual)
          || (t === 'i8' && raw === 127 && next > actual)
          || ((t === 'u16le' || t === 'u16be') && raw === 65535 && next > actual)
          || ((t === 'i16le' || t === 'i16be') && raw === 32767 && next > actual);
        const atLowerBound = (t === 'u8' && raw === 0 && next < actual)
          || (t === 'i8' && raw === -128 && next < actual)
          || ((t === 'u16le' || t === 'u16be') && raw === 0 && next < actual)
          || ((t === 'i16le' || t === 'i16be') && raw === -32768 && next < actual);
        if (atUpperBound || atLowerBound) clampedCount += 1;
      }
      if (actual < minVal) minVal = actual;
      if (actual > maxVal) maxVal = actual;
      count += 1;
    });

    return {
      ok: count > 0,
      count,
      clampedCount,
      minVal: Number.isFinite(minVal) ? minVal : null,
      maxVal: Number.isFinite(maxVal) ? maxVal : null
    };
  }

  /**
   * Compute full cell-by-cell diff between baseline/stock ROM and modified ROM.
   */
  function computeTableDiff(baseBytes, modBytes, tableDef, contextMap = null) {
    const modTbl = CuwParser.readTable(modBytes, tableDef, contextMap);
    const hasBase = Boolean(baseBytes && baseBytes.length >= Math.min(modBytes ? modBytes.length : 0, tableDef.address + 1));
    const baseTbl = hasBase ? CuwParser.readTable(baseBytes, tableDef, contextMap) : modTbl;

    const rows = tableDef.rows;
    const cols = tableDef.cols;
    const deltaValues = [];
    const pctValues = [];
    const changedCells = new Set();
    let maxAbsDelta = 0;

    for (let r = 0; r < rows; r++) {
      const dRow = [];
      const pRow = [];
      for (let c = 0; c < cols; c++) {
        const b = Number(baseTbl.values[r][c]);
        const m = Number(modTbl.values[r][c]);
        const d = Math.round((m - b) * 1000000) / 1000000;
        const pct = Math.abs(b) > 1e-9 ? Math.round(((m - b) / Math.abs(b)) * 10000) / 100 : (Math.abs(d) > 1e-9 ? 100 : 0);
        dRow.push(d);
        pRow.push(pct);
        if (hasBase && (modTbl.rawValues[r][c] !== baseTbl.rawValues[r][c] || Math.abs(d) > 1e-9)) {
          changedCells.add(`${r},${c}`);
          if (Math.abs(d) > maxAbsDelta) maxAbsDelta = Math.abs(d);
        }
      }
      deltaValues.push(dRow);
      pctValues.push(pRow);
    }

    return {
      rows,
      cols,
      hasBase,
      xAxis: modTbl.xAxis,
      yAxis: modTbl.yAxis,
      baseValues: baseTbl.values,
      modValues: modTbl.values,
      deltaValues,
      pctValues,
      changedCells,
      changedCount: changedCells.size,
      maxAbsDelta
    };
  }

  function inferAxisMetric(unitStr, nameHint = '') {
    const s = `${unitStr || ''} ${nameHint || ''}`.toLowerCase();
    if (/rpm|รอบ|rev/.test(s)) return 'rpm';
    if (/tp|tps|throttle|ลิ้นเร่ง|คันเร่ง/.test(s)) return 'throttle';
    if (/map|manifold|ท่อไอดี|vacuum|boost/.test(s)) return 'map';
    if (/ect|coolant|water|น้ำหล่อเย็น|น้ำมันเครื่อง|eot/.test(s)) return 'coolant';
    if (/iat|intake|อากาศไอดี/.test(s)) return 'iat';
    if (/load|ภาระ/.test(s)) return 'load';
    if (/km\/h|speed|ความเร็ว|mph/.test(s)) return 'speed';
    if (/volt|batt|แบต/.test(s)) return 'voltage';
    if (/%/.test(s)) return 'throttle';
    if (/kpa/.test(s)) return 'map';
    return null;
  }

  function findNearestAxisPos(axisArr, targetVal) {
    if (!Array.isArray(axisArr) || !axisArr.length || !Number.isFinite(Number(targetVal))) {
      return { index: 0, frac: 0 };
    }
    const nums = axisArr.map((v) => Number(v));
    if (nums.some((n) => !Number.isFinite(n))) {
      return { index: 0, frac: 0 };
    }
    const t = Number(targetVal);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < nums.length; i++) {
      const d = Math.abs(nums[i] - t);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    // Also compute normalized 0..N-1 position for sub-cell interpolation if monotonic
    let frac = bestIdx;
    if (nums.length > 1) {
      const asc = nums[nums.length - 1] >= nums[0];
      for (let i = 0; i < nums.length - 1; i++) {
        const a = nums[i];
        const b = nums[i + 1];
        if ((asc && t >= a && t <= b) || (!asc && t <= a && t >= b)) {
          const span = b - a;
          frac = Math.abs(span) > 1e-9 ? i + (t - a) / span : i;
          break;
        }
      }
      if (asc && t <= nums[0]) frac = 0;
      else if (asc && t >= nums[nums.length - 1]) frac = nums.length - 1;
      else if (!asc && t >= nums[0]) frac = 0;
      else if (!asc && t <= nums[nums.length - 1]) frac = nums.length - 1;
    }
    return { index: bestIdx, frac };
  }

  /**
   * Map live motorcycle telemetry sample onto the closest cell (row, col) of a table.
   * Supports optional loadAxisOverride: 'auto' | 'tps' | 'map'.
   */
  function locateLiveTraceCell(tableDef, tableData, telemetrySample, options = {}) {
    if (!tableDef || !tableData || !telemetrySample) {
      return { matched: false, row: -1, col: -1 };
    }
    const loadOverride = String((options && options.loadAxisOverride) || 'auto').toLowerCase();
    let xMetric = inferAxisMetric(tableDef.x_unit, tableDef.x_name || '');
    let yMetric = inferAxisMetric(tableDef.y_unit, tableDef.y_name || '');

    // Auto-infer from table title if axis units/names are blank (e.g. Thai XDF "TPS vs RPM Load - หลัก" / "IAP/RPM")
    if (!xMetric || !yMetric) {
      const titleLow = String(tableDef.name || '').toLowerCase();
      const xFirst = Number(tableData.xAxis && tableData.xAxis[0]);
      const xLast = Number(tableData.xAxis && tableData.xAxis[tableData.xAxis.length - 1]);
      const yLast = Number(tableData.yAxis && tableData.yAxis[tableData.yAxis.length - 1]);
      if (!yMetric && Number.isFinite(yLast) && yLast >= 1800) {
        yMetric = 'rpm';
      } else if (!xMetric && Number.isFinite(xLast) && xLast >= 1800) {
        xMetric = 'rpm';
      }
      if (!xMetric && yMetric === 'rpm' && tableDef.cols > 1) {
        if (/iap|map|แรงดันอากาศ/.test(titleLow)) xMetric = 'map';
        else if (/tps|tp|คันเร่ง|load/.test(titleLow) || (Number.isFinite(xLast) && xLast <= 105 && xFirst >= 0)) xMetric = 'throttle';
      }
      if (!yMetric && xMetric === 'rpm' && tableDef.rows > 1) {
        if (/iap|map|แรงดันอากาศ/.test(titleLow)) yMetric = 'map';
        else if (/tps|tp|คันเร่ง|load/.test(titleLow)) yMetric = 'throttle';
      }
    }

    // Explicit user override for load axis (TPS vs MAP)
    if (loadOverride === 'tps' || loadOverride === 'map') {
      const loadKey = loadOverride === 'map' ? 'map' : 'throttle';
      if (yMetric === 'rpm' || xMetric !== 'rpm') xMetric = loadKey;
      else yMetric = loadKey;
    }

    const xVal = xMetric ? telemetrySample[xMetric] : undefined;
    const yVal = yMetric ? telemetrySample[yMetric] : undefined;
    if (!Number.isFinite(Number(xVal)) && !Number.isFinite(Number(yVal))) {
      return { matched: false, row: -1, col: -1, xMetric, yMetric };
    }

    const colPos = Number.isFinite(Number(xVal)) ? findNearestAxisPos(tableData.xAxis, xVal) : { index: 0, frac: 0 };
    const rowPos = Number.isFinite(Number(yVal)) ? findNearestAxisPos(tableData.yAxis, yVal) : { index: 0, frac: 0 };

    return {
      matched: true,
      row: rowPos.index,
      col: colPos.index,
      rowFrac: rowPos.frac,
      colFrac: colPos.frac,
      xMetric,
      yMetric,
      xVal: Number.isFinite(Number(xVal)) ? Number(xVal) : null,
      yVal: Number.isFinite(Number(yVal)) ? Number(yVal) : null
    };
  }

  function formatSelectionTsv(tableData, selectedKeys, decimals = 2) {
    if (!tableData || !selectedKeys || !selectedKeys.size) return '';
    const coords = [];
    selectedKeys.forEach((k) => {
      const [r, c] = String(k).split(',').map(Number);
      if (Number.isInteger(r) && Number.isInteger(c)) coords.push([r, c]);
    });
    if (!coords.length) return '';
    let rMin = Infinity; let rMax = -Infinity; let cMin = Infinity; let cMax = -Infinity;
    for (const [r, c] of coords) {
      if (r < rMin) rMin = r;
      if (r > rMax) rMax = r;
      if (c < cMin) cMin = c;
      if (c > cMax) cMax = c;
    }
    const dec = Number.isInteger(decimals) ? Math.max(0, Math.min(6, decimals)) : 2;
    const lines = [];
    for (let r = rMin; r <= rMax; r++) {
      const rowStrs = [];
      for (let c = cMin; c <= cMax; c++) {
        const v = tableData.values[r] && tableData.values[r][c] !== undefined ? Number(tableData.values[r][c]) : 0;
        rowStrs.push(Number.isFinite(v) ? v.toFixed(dec) : '0');
      }
      lines.push(rowStrs.join('\t'));
    }
    return lines.join('\n');
  }

  function pasteTsvIntoTable(romBytes, tableDef, startRow, startCol, tsvText) {
    if (!romBytes || !tableDef || !tsvText) return { ok: false, count: 0 };
    const rowsText = String(tsvText).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter((l) => l.length > 0);
    if (!rowsText.length) return { ok: false, count: 0 };
    let count = 0;
    const touchedKeys = [];
    for (let dr = 0; dr < rowsText.length; dr++) {
      const r = startRow + dr;
      if (r < 0 || r >= tableDef.rows) continue;
      const cells = rowsText[dr].split(/\t|,/);
      for (let dc = 0; dc < cells.length; dc++) {
        const c = startCol + dc;
        if (c < 0 || c >= tableDef.cols) continue;
        const val = Number(String(cells[dc]).trim());
        if (!Number.isFinite(val)) continue;
        CuwParser.writeTableCell(romBytes, tableDef, r, c, val);
        touchedKeys.push(`${r},${c}`);
        count += 1;
      }
    }
    return { ok: count > 0, count, touchedKeys };
  }

  function csvEscape(cell) {
    const s = String(cell === undefined || cell === null ? '' : cell);
    if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /**
   * Export table (or diff values) to UTF-8 BOM CSV for Excel.
   */
  function exportTableToCsv(tableDef, tableData, options = {}) {
    if (!tableDef || !tableData) return '';
    const dec = Number.isInteger(tableDef.decimalpl) ? tableDef.decimalpl : 2;
    const useDiff = options.displayMode === 'delta' && Array.isArray(options.deltaValues);
    const grid = useDiff ? options.deltaValues : tableData.values;
    const unitTag = tableDef.unit ? ` (${tableDef.unit})` : '';
    const corner = `${tableDef.y_unit || 'Y'} \\ ${tableDef.x_unit || 'X'}${unitTag}`;
    const lines = [];
    lines.push([corner, ...(tableData.xAxis || []).map((x) => x)].map(csvEscape).join(','));
    for (let r = 0; r < tableDef.rows; r++) {
      const yLbl = tableData.yAxis && tableData.yAxis[r] !== undefined ? tableData.yAxis[r] : r + 1;
      const rowCells = [yLbl];
      for (let c = 0; c < tableDef.cols; c++) {
        const v = grid[r] && grid[r][c] !== undefined ? Number(grid[r][c]) : 0;
        rowCells.push(Number.isFinite(v) ? v.toFixed(dec) : '');
      }
      lines.push(rowCells.map(csvEscape).join(','));
    }
    return '\uFEFF' + lines.join('\r\n');
  }

  /**
   * Smooth heatmap color ramp (blue -> cyan -> green -> amber -> red) with high-contrast text color.
   */
  function lerpRgb(c1, c2, f) {
    const r = Math.round(c1[0] + (c2[0] - c1[0]) * f);
    const g = Math.round(c1[1] + (c2[1] - c1[1]) * f);
    const b = Math.round(c1[2] + (c2[2] - c1[2]) * f);
    return `rgb(${r}, ${g}, ${b})`;
  }

  function valueToHeatmapCss(val, min, max, isDark = false, palette = 'thermal') {
    const v = Number(val);
    const lo = Number(min);
    const hi = Number(max);
    let t = 0.5;
    if (Number.isFinite(v) && Number.isFinite(lo) && Number.isFinite(hi) && Math.abs(hi - lo) > 1e-9) {
      t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    }
    if (palette === 'tunerpro') {
      // Classic TunerPro Cool Cyan-Blue -> Neutral Light -> Warm Salmon-Red
      let bg;
      if (isDark) {
        const cLow = [14, 74, 104];
        const cMid = [30, 41, 59];
        const cHigh = [153, 36, 42];
        bg = t <= 0.5 ? lerpRgb(cLow, cMid, t * 2) : lerpRgb(cMid, cHigh, (t - 0.5) * 2);
      } else {
        const cLow = [132, 210, 228];
        const cMid = [241, 245, 248];
        const cHigh = [224, 104, 104];
        bg = t <= 0.5 ? lerpRgb(cLow, cMid, t * 2) : lerpRgb(cMid, cHigh, (t - 0.5) * 2);
      }
      return {
        bg,
        fg: isDark ? '#F8FAFC' : '#0F172A',
        t
      };
    }
    // Thermal palette: Hue 212 (cool blue) -> 130 (emerald) -> 42 (amber) -> 6 (racing red)
    const hue = Math.round(212 - t * 206);
    const sat = isDark ? 72 : 84;
    const lit = isDark ? (30 + Math.sin(t * Math.PI) * 10) : (88 - Math.abs(t - 0.5) * 20);
    return {
      bg: `hsl(${hue}, ${sat}%, ${Math.round(lit)}%)`,
      fg: isDark ? '#F8FAFC' : '#0F172A',
      t
    };
  }

  function valueTo3dSurfaceCss(val, min, max) {
    const v = Number(val);
    const lo = Number(min);
    const hi = Number(max);
    let t = 0.5;
    if (Number.isFinite(v) && Number.isFinite(lo) && Number.isFinite(hi) && Math.abs(hi - lo) > 1e-9) {
      t = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    }
    // Blue (215) -> Cyan (175) -> Emerald (140) -> Yellow-Green (70) matching classic 3D surface mesh
    const hue = Math.round(215 - t * 145);
    return `hsl(${hue}, 86%, 48%)`;
  }

  /**
   * Create an AFR Target Autotune session for a selected Fuel table.
   * Collects per-cell AFR / narrowband O2 samples and computes bounded +/-15% correction.
   */
  function createAutotuneSession(tableDef, targetAfr = 13.2, gain = 0.30) {
    return {
      active: true,
      tableId: tableDef ? tableDef.id : '',
      rows: tableDef ? tableDef.rows : 0,
      cols: tableDef ? tableDef.cols : 0,
      targetAfr: Number(targetAfr) > 8 && Number(targetAfr) < 22 ? Number(targetAfr) : 13.2,
      gain: Math.max(0.05, Math.min(1.0, Number(gain) || 0.30)),
      cells: {}, // "r,c" -> { hits, sumAfr, avgAfr, sumCorrPct, suggestedPct }
      totalSamples: 0
    };
  }

  function deriveSampleAfr(sample) {
    if (!sample || typeof sample !== 'object') return null;
    if (Number.isFinite(Number(sample.afr)) && Number(sample.afr) >= 8 && Number(sample.afr) <= 22) {
      return Number(sample.afr);
    }
    if (Number.isFinite(Number(sample.o2Voltage))) {
      // Narrowband 0-1V approximation around 14.7 stoich (0.1V ~16.5 lean, 0.45V ~14.7, 0.85V ~12.8 rich)
      const v = Math.max(0.02, Math.min(0.98, Number(sample.o2Voltage)));
      return 16.9 - v * 4.8;
    }
    return null;
  }

  function recordAutotuneSample(session, tracePos, sample) {
    if (!session || !session.active || !tracePos || !tracePos.matched) {
      return { recorded: false, cellCount: session ? Object.keys(session.cells).length : 0 };
    }
    if (!sample || Number(sample.rpm) < 800) {
      return { recorded: false, reason: 'low_rpm', cellCount: Object.keys(session.cells).length };
    }
    if (sample.coolant !== undefined && sample.coolant !== null && Number(sample.coolant) < 55) {
      return { recorded: false, reason: 'cold_engine', cellCount: Object.keys(session.cells).length };
    }
    const afr = deriveSampleAfr(sample);
    if (!Number.isFinite(afr)) {
      return { recorded: false, reason: 'no_afr', cellCount: Object.keys(session.cells).length };
    }

    const r = tracePos.row;
    const c = tracePos.col;
    if (r < 0 || c < 0 || r >= session.rows || c >= session.cols) {
      return { recorded: false, cellCount: Object.keys(session.cells).length };
    }

    const key = `${r},${c}`;
    if (!session.cells[key]) {
      session.cells[key] = { r, c, hits: 0, sumAfr: 0, avgAfr: afr, rawPct: 0, suggestedPct: 0 };
    }
    const cell = session.cells[key];
    cell.hits += 1;
    cell.sumAfr += afr;
    cell.avgAfr = cell.sumAfr / cell.hits;
    // If measured AFR > target (lean), positive fuel needed; if AFR < target (rich), negative fuel needed
    const rawRatioPct = ((cell.avgAfr - session.targetAfr) / session.targetAfr) * 100;
    const weighted = Math.max(-15, Math.min(15, rawRatioPct * session.gain));
    cell.rawPct = Math.round(rawRatioPct * 100) / 100;
    cell.suggestedPct = Math.round(weighted * 100) / 100;
    session.totalSamples += 1;

    return {
      recorded: true,
      key,
      hits: cell.hits,
      suggestedPct: cell.suggestedPct,
      cellCount: Object.keys(session.cells).length
    };
  }

  function applyAutotuneSuggestions(romBytes, tableDef, session, minHits = 3, contextMap = null) {
    if (!romBytes || !tableDef || !session || !session.cells) {
      return { ok: false, updatedCells: 0, avgCorrectionPct: 0 };
    }
    const threshold = Math.max(1, Number(minHits) || 3);
    const tbl = CuwParser.readTable(romBytes, tableDef, contextMap);
    let updatedCells = 0;
    let sumAbsPct = 0;

    Object.values(session.cells).forEach((cell) => {
      if (!cell || cell.hits < threshold) return;
      if (cell.r < 0 || cell.r >= tableDef.rows || cell.c < 0 || cell.c >= tableDef.cols) return;
      const cur = Number(tbl.values[cell.r][cell.c]);
      const next = cur * (1 + cell.suggestedPct / 100);
      if (Number.isFinite(next)) {
        CuwParser.writeTableCell(romBytes, tableDef, cell.r, cell.c, next, contextMap);
        updatedCells += 1;
        sumAbsPct += Math.abs(cell.suggestedPct);
      }
    });

    return {
      ok: updatedCells > 0,
      updatedCells,
      avgCorrectionPct: updatedCells > 0 ? Math.round((sumAbsPct / updatedCells) * 100) / 100 : 0
    };
  }

  function buildFactoryChangeSummary(originalBytes, editedBytes, allItems = [], contextMap = null) {
    const orig = toU8(originalBytes);
    const edit = toU8(editedBytes);
    const len = Math.min(orig.length, edit.length);
    let totalChangedBytes = Math.abs(edit.length - orig.length);
    for (let i = 0; i < len; i++) {
      if (orig[i] !== edit[i]) totalChangedBytes += 1;
    }

    const changedItems = [];
    if (!orig.length || !edit.length) {
      return { totalChangedItems: 0, totalChangedBytes, items: [] };
    }

    for (const item of allItems || []) {
      if (!item) continue;
      if (item.kind === 'constant') {
        const bTbl = CuwParser.readTable(orig, item, contextMap);
        const eTbl = CuwParser.readTable(edit, item, contextMap);
        const bVal = Number(bTbl.values[0][0]);
        const eVal = Number(eTbl.values[0][0]);
        if (bTbl.rawValues[0][0] !== eTbl.rawValues[0][0] || Math.abs(eVal - bVal) > 1e-6) {
          const dec = Number.isInteger(item.decimalpl) ? item.decimalpl : 2;
          const unitStr = item.unit ? ` ${item.unit}` : '';
          const beforeText = `${bVal.toFixed(dec)}${unitStr}`;
          const afterText = `${eVal.toFixed(dec)}${unitStr}`;
          changedItems.push({
            id: item.id,
            name: item.name,
            kind: item.kind,
            category: item.category || '',
            beforeText,
            afterText,
            changedCells: 1,
            summaryText: `${beforeText} → ${afterText}`
          });
        }
      } else if (item.kind === 'table') {
        const diff = computeTableDiff(orig, edit, item, contextMap);
        if (diff.changedCount > 0) {
          let sumPct = 0;
          let sumDelta = 0;
          diff.changedCells.forEach((key) => {
            const [r, c] = key.split(',').map(Number);
            sumDelta += Number(diff.deltaValues[r][c]) || 0;
            sumPct += Number(diff.pctValues[r][c]) || 0;
          });
          const avgDelta = sumDelta / diff.changedCount;
          const avgPct = sumPct / diff.changedCount;
          const dec = Number.isInteger(item.decimalpl) ? item.decimalpl : 2;
          const beforeText = `แก้ ${diff.changedCount}/${item.rows * item.cols} ช่อง`;
          const afterText = `เฉลี่ย ${avgDelta >= 0 ? '+' : ''}${avgDelta.toFixed(dec)} (${avgPct >= 0 ? '+' : ''}${avgPct.toFixed(1)}%)`;
          changedItems.push({
            id: item.id,
            name: item.name,
            kind: item.kind,
            category: item.category || '',
            beforeText,
            afterText,
            changedCells: diff.changedCount,
            summaryText: `${beforeText} • ${afterText}`
          });
        }
      } else if (item.kind === 'flag') {
        const bOn = CuwParser.readFlag(orig, item);
        const eOn = CuwParser.readFlag(edit, item);
        if (bOn !== eOn) {
          const beforeText = bOn ? 'ON' : 'OFF';
          const afterText = eOn ? 'ON' : 'OFF';
          changedItems.push({
            id: item.id,
            name: item.name,
            kind: item.kind,
            category: item.category || '',
            beforeText,
            afterText,
            changedCells: 1,
            summaryText: `${beforeText} → ${afterText}`
          });
        }
      } else if (item.kind === 'patch') {
        const bSt = CuwParser.readPatchStatus(orig, item);
        const eSt = CuwParser.readPatchStatus(edit, item);
        if (bSt !== eSt) {
          changedItems.push({
            id: item.id,
            name: item.name,
            kind: item.kind,
            category: item.category || '',
            beforeText: bSt,
            afterText: eSt,
            changedCells: (item.entries || []).length,
            summaryText: `${bSt} → ${eSt}`
          });
        }
      }
    }

    return {
      totalChangedItems: changedItems.length,
      totalChangedBytes,
      items: changedItems
    };
  }

  function categorizeFactoryQuickItems(allItems = []) {
    const limiters = [];
    const fuelMaps = [];
    const ignMaps = [];
    const switches = [];

    for (const item of allItems || []) {
      if (!item) continue;
      const hay = `${item.name || ''} ${item.category || ''} ${item.unit || ''} ${item.note || ''}`.toLowerCase();
      if (item.kind === 'flag' || item.kind === 'patch') {
        switches.push(item);
      } else if (item.kind === 'constant') {
        if (/\b(rev|limit|limiter|idle|cut|speed|rpm)\b|รอบตัด|ปลดรอบ|เดินเบา|ความเร็ว/.test(hay)) {
          limiters.push(item);
        }
      } else if (item.kind === 'table' && item.rows > 1 && item.cols > 1) {
        if (/\b(fuel|inj|injector|ve|afr|lambda|enrich|น้ำมัน|ฉีด|เชื้อเพลิง)\b|น้ำมัน|ฉีด/.test(hay)) {
          fuelMaps.push(item);
        } else if (/\b(ign|ignition|spark|timing|advance|btdc|dwell)\b|องศา|จุดระเบิด|\bไฟ/.test(hay)) {
          ignMaps.push(item);
        }
      }
    }

    return { limiters, fuelMaps, ignMaps, switches };
  }

  /**
   * Audit every table/constant in an XDF against loaded ROM bytes to detect out-of-bounds or invalid-formula ERR cells.
   */
  function auditAllTablesForErrors(romBytes, allItems = [], contextMap = null) {
    const errorItems = [];
    let totalErrorCells = 0;
    if (!romBytes || !romBytes.length || !Array.isArray(allItems)) {
      return { hasErrors: false, totalErrorCells: 0, errorItems: [] };
    }
    for (const item of allItems) {
      if (!item || (item.kind !== 'table' && item.kind !== 'constant')) continue;
      const td = CuwParser.readTable(romBytes, item, contextMap);
      if (td && td.hasErrors) {
        totalErrorCells += td.errorCount || 0;
        errorItems.push({
          id: item.id,
          name: item.name,
          errorCount: td.errorCount || 0,
          axisErrors: td.axisErrors || []
        });
      }
    }
    return {
      hasErrors: errorItems.length > 0,
      totalErrorCells,
      errorItems
    };
  }

  function classifyTableRole(tableDef) {
    if (!tableDef) return 'other';
    if (tableDef.kind === 'flag') return 'flag';
    if (tableDef.kind === 'patch') return 'patch';
    const hay = `${tableDef.name || ''} ${tableDef.category || ''} ${tableDef.unit || ''} ${tableDef.note || ''}`.toLowerCase();
    if (/\b(limit|limiter|limitter|rev\s*cut|rpm\s*limit)\b|รอบตัด|ปลดรอบ/.test(hay)) return 'rev_limit';
    if (/\b(idle)\b|เดินเบา/.test(hay) && !/fuel|น้ำมัน|ign|ไฟ/.test(hay)) return 'idle';
    if (/\b(ign|ingnition|ignition|spark|timing|advance|btdc|dwell)\b|องศาไฟ|ไฟ-หลัก|ไฟ-เดินเบา|ชดเชยไฟ|คุมไฟ/.test(hay)) return 'ignition';
    if (/\b(afr|lambda)\b|คุมaf/.test(hay)) return 'afr_target';
    if (/\b(fuel|inj|injector|ve|load|enrich)\b|น้ำมัน|หัวฉีด|tps vs rpm/.test(hay)) return 'fuel';
    if (/^(tps|rpm|map|iap)(\s*axis)?$|แกน/.test(hay.trim())) return 'axis';
    if (/\b(temp|ect|iat)\b|อุณหภูมิ/.test(hay)) return 'temp';
    if (/\b(torque)\b/.test(hay)) return 'torque';
    return 'other';
  }

  /**
   * Offline, deterministic, rule-based AI Tuning Assistant for beginners.
   * Explains the table in Thai, detects dangerous values / cell jumps, and prepares +/-5% fuel suggestions from real AFR/O2 samples.
   * NEVER auto-modifies ROM bytes without explicit confirmation.
   */
  function analyzeTableForBeginner(tableDef, tableData, options = {}) {
    const role = classifyTableRole(tableDef);
    const maxPctStep = Math.max(1, Math.min(5, Number(options.maxPctStep) || 5));
    const minSamples = Math.max(1, Number(options.minSamples) || 3);
    const autotuneSession = options.autotuneSession || null;

    const explanations = {
      fuel: {
        title: 'ตารางจ่ายน้ำมันเชื้อเพลิง (Fuel Map)',
        summary: 'ควบคุมปริมาณการฉีดน้ำมันตามรอบเครื่อง (RPM) และตำแหน่งคันเร่ง/โหลด (TPS/MAP) — เพิ่มค่า = น้ำมันหนาขึ้น (AFR ต่ำลง), ลดค่า = น้ำมันบางลง (AFR สูงขึ้น)',
        beginnerTip: 'มือใหม่ควรปรับทีละไม่เกิน ±3% ถึง ±5% เฉพาะช่วงรอบที่จำเป็น และควรวัดด้วยเซนเซอร์ O2 แบบ Wideband (เช่น LC-1) เพราะ O2 เดิมติดรถเป็น Narrowband บอกได้แค่บาง/หนาคร่าวๆ'
      },
      ignition: {
        title: 'ตารางองศาจุดระเบิด (Ignition Timing)',
        summary: 'ควบคุมองศาไฟจุดระเบิดก่อนศูนย์ตายบน (° BTDC) — เพิ่มค่า = ไฟแก่ขึ้น (แรงบิดดีขึ้นแต่ร้อนและเสี่ยงเขก), ลดค่า = ไฟอ่อนลง (ปลอดภัยขึ้น)',
        beginnerTip: 'อันตรายสูงสำหรับมือใหม่! ควรปรับทีละ 0.5°–1.0° เท่านั้น ห้ามตั้งไฟแก่เกิน 38°–42° และต้องฟังเสียงเขก/ดูอุณหภูมิเครื่องยนต์เสมอ'
      },
      rev_limit: {
        title: 'ค่ารอบตัดเครื่องยนต์ (Rev Limiter)',
        summary: 'กำหนดรอบสูงสุดที่กล่อง ECU จะตัดน้ำมัน/ไฟเพื่อป้องกันเครื่องยนต์เสียหาย',
        beginnerTip: 'เครื่องเดิมสแตนดาร์ดไม่ควรตั้งรอบตัดเกิน 10,500–11,000 RPM เพราะเสี่ยงวาล์วลอยและก้านสูบขาด (ควรปรับเพิ่มทีละ 300–500 RPM เท่านั้น)'
      },
      idle: {
        title: 'รอบเดินเบา (Idle Control)',
        summary: 'กำหนดรอบเครื่องยนต์เป้าหมายขณะปิดคันเร่ง (เดินเบา) เพื่อให้เครื่องนิ่งไม่ดับ',
        beginnerTip: 'รถหัวฉีดฮอนด้าทั่วไปเดินเบาปกติอยู่ที่ประมาณ 1,400–1,700 RPM ไม่ควรตั้งต่ำเกิน 1,200 RPM (เสี่ยงเครื่องดับ) หรือสูงเกิน 2,200 RPM'
      },
      afr_target: {
        title: 'ตารางคุมส่วนผสมอากาศ-น้ำมัน (Target AFR)',
        summary: 'กำหนดเป้าหมายส่วนผสมน้ำมันที่กล่องพยายามชดเชยเมื่อเปิดโหมด Closed-Loop O2',
        beginnerTip: 'ช่วงเดินเบา/ขี่ประหยัดนิยม 13.8–14.7 AFR ส่วนช่วงเปิดคันเร่งเต็มนิยม 12.5–13.2 AFR'
      },
      axis: {
        title: 'ตารางแกนอ้างอิง (Axis Breakpoints)',
        summary: 'กำหนดค่าหัวแถว/หัวคอลัมน์ (เช่น รอบเครื่อง RPM หรือองศา TPS) ที่ตารางหลักใช้อ้างอิง',
        beginnerTip: 'มือใหม่ไม่ควรแก้ไขแกนอ้างอิงโดยไม่จำเป็น เพราะจะกระทบการอ่านค่าของตารางน้ำมันและไฟทั้งหมดพร้อมกัน'
      },
      flag: {
        title: 'สวิตช์เปิด-ปิดระบบ (ECU Flag)',
        summary: 'ใช้เปิดหรือปิดการทำงานของเซนเซอร์/ฟังก์ชันในกล่อง เช่น O2 Sensor, ขาตั้งข้าง, โค้ด DTC',
        beginnerTip: 'ตรวจสอบให้แน่ใจว่าปิดเฉพาะระบบที่ถอดออกจริงเท่านั้น ห้ามปิดเซนเซอร์หลักอย่าง ECT/TP โดยไม่จำเป็น'
      },
      patch: {
        title: 'แพตช์โค้ดกล่อง (ECU Patch)',
        summary: 'ชุดคำสั่งแก้ไขพฤติกรรมกล่องแบบสำเร็จรูป (เช่น ปรับจังหวะถอนคันเร่ง)',
        beginnerTip: 'สามารถกด Apply เพื่อเปิด หรือ Revert เพื่อคืนค่าเดิมโรงงานได้ตลอดเวลา'
      },
      temp: {
        title: 'ตารางชดเชยตามอุณหภูมิ (Temperature Compensation)',
        summary: 'ชดเชยน้ำมัน/ไฟเมื่อเครื่องเย็นหรือเครื่องร้อนจัด เพื่อช่วยสตาร์ทติดง่ายและกันเครื่องฮีท',
        beginnerTip: 'ควรเก็บค่าชดเชยตอนเครื่องร้อนไว้เพื่อป้องกันลูกสูบติด'
      },
      torque: {
        title: 'ตารางจำกัดแรงบิด (Torque Management)',
        summary: 'ควบคุมการจำกัดแรงบิดของกล่องตามคันเร่งและรอบเครื่อง',
        beginnerTip: 'ปรับอย่างระมัดระวังและตรวจสอบคู่กับตารางน้ำมันหลักเสมอ'
      },
      other: {
        title: `พารามิเตอร์: ${(tableDef && tableDef.name) || 'ตารางจูน'}`,
        summary: 'ตารางหรือค่าคงที่ภายในไฟล์ .bin ตามนิยามจากไฟล์ .xdf',
        beginnerTip: 'ควรปรับทีละน้อย (±3%–5%) และเทียบกับค่าเดิมโรงงานก่อนบันทึกเสมอ'
      }
    };

    const explanation = explanations[role] || explanations.other;
    const warnings = [];
    const cellMarks = {}; // key "r,c" -> { level: 'danger'|'warn'|'suggest', reason, suggestedVal?, pctDelta? }
    const suggestions = [];

    if (!tableDef || !tableData || !Array.isArray(tableData.values)) {
      return { role, explanation, warnings, cellMarks, suggestions, dangerCount: 0, warnCount: 0, suggestionCount: 0 };
    }

    const rows = tableData.values.length;
    const cols = rows > 0 && Array.isArray(tableData.values[0]) ? tableData.values[0].length : 0;
    const span = Math.abs((tableData.max || 0) - (tableData.min || 0));
    const dec = Number.isInteger(tableDef.decimalpl) ? tableDef.decimalpl : 2;

    const markCell = (r, c, level, reason, extra = {}) => {
      const k = `${r},${c}`;
      const rank = { suggest: 1, warn: 2, danger: 3 };
      if (!cellMarks[k] || rank[level] >= rank[cellMarks[k].level]) {
        cellMarks[k] = Object.assign({ level, reason, row: r, col: c }, extra);
      }
    };

    let errCells = 0;
    let highIgnDanger = 0;
    let highIgnWarn = 0;
    let revDanger = 0;
    let revWarn = 0;
    let spikeCount = 0;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cellErr = tableData.errors && tableData.errors[r] && tableData.errors[r][c];
        const v = Number(tableData.values[r][c]);
        if (cellErr || !Number.isFinite(v)) {
          errCells += 1;
          markCell(r, c, 'danger', cellErr || 'ค่าอ่านไม่ได้ (ERR)');
          continue;
        }

        if (role === 'ignition') {
          if (v > 42) {
            highIgnDanger += 1;
            markCell(r, c, 'danger', `องศาไฟ ${v.toFixed(1)}° แก่เกิน 42° BTDC — เสี่ยงเครื่องเขก/ลูกทะลุ`);
          } else if (v > 36) {
            highIgnWarn += 1;
            markCell(r, c, 'warn', `องศาไฟ ${v.toFixed(1)}° ค่อนข้างแก่ (> 36° BTDC) — ควรเช็กเสียงเขก`);
          } else if (v < -10) {
            highIgnWarn += 1;
            markCell(r, c, 'warn', `องศาไฟติดลบมาก (${v.toFixed(1)}°) — เสี่ยงท่อแดง/ความร้อนสะสม`);
          }
        } else if (role === 'rev_limit') {
          if (v > 12500) {
            revDanger += 1;
            markCell(r, c, 'danger', `รอบตัด ${Math.round(v)} RPM สูงอันตราย (> 12,500 RPM) — เสี่ยงวาล์วลอย/ก้านขาด`);
          } else if (v > 11000) {
            revWarn += 1;
            markCell(r, c, 'warn', `รอบตัด ${Math.round(v)} RPM สูงกว่าเกณฑ์เครื่องเดิม (> 11,000 RPM)`);
          }
        }

        // Neighbor Jump / Spike detection on 2D maps
        if (rows >= 3 && cols >= 3 && r > 0 && r < rows - 1 && c > 0 && c < cols - 1) {
          const nbs = [
            Number(tableData.values[r - 1][c]),
            Number(tableData.values[r + 1][c]),
            Number(tableData.values[r][c - 1]),
            Number(tableData.values[r][c + 1])
          ].filter((x) => Number.isFinite(x));
          if (nbs.length === 4) {
            const avg = (nbs[0] + nbs[1] + nbs[2] + nbs[3]) / 4;
            const diff = Math.abs(v - avg);
            const relDiff = Math.abs(avg) > 1e-6 ? diff / Math.abs(avg) : 0;
            const isIgnJump = role === 'ignition' && diff >= 6;
            const isGenJump = span > 1e-6 && relDiff > 0.28 && diff > span * 0.16;
            if (isIgnJump || isGenJump) {
              spikeCount += 1;
              markCell(
                r,
                c,
                'warn',
                `ค่าช่องนี้ (${v.toFixed(dec)}) กระโดดจากค่าเฉลี่ยรอบข้าง (${avg.toFixed(dec)}) — ควรใช้ปุ่ม Smooth เกลี่ยให้เนียน`
              );
            }
          }
        }
      }
    }

    if (errCells > 0) {
      warnings.push({
        level: 'danger',
        title: `พบช่อง ERR ${errCells} ช่อง (ห้ามอัดลงกล่อง)`,
        detail: 'ตำแหน่งที่อยู่เกินขนาดไฟล์ .bin หรือสูตรแปลงค่าใน .xdf ผิดพลาด ระบบจะล็อกการอัดจนกว่าจะแก้ไข'
      });
    }
    if (highIgnDanger > 0) {
      warnings.push({
        level: 'danger',
        title: `องศาไฟแก่เกินอันตราย (${highIgnDanger} ช่อง > 42° BTDC)`,
        detail: 'เสี่ยงเครื่องเขก ความร้อนสูง และลูกสูบเสียหาย ควรลดองศาไฟลงก่อนทดลองขับ'
      });
    } else if (highIgnWarn > 0) {
      warnings.push({
        level: 'warn',
        title: `พบองศาไฟค่อนข้างสูง/ต่ำผิดปกติ (${highIgnWarn} ช่อง)`,
        detail: 'แนะนำให้ตรวจสอบองศาไฟในช่วงรอบสูงและโหลดเต็มเพื่อป้องกันอาการเขก'
      });
    }
    if (revDanger > 0) {
      warnings.push({
        level: 'danger',
        title: `รอบตัดสูงเกินอันตราย (${revDanger} ช่อง > 12,500 RPM)`,
        detail: 'เครื่องเดิมอาจเกิดวาล์วลอยหรือก้านขาดได้ ควรลดลงมาอยู่ในช่วงปลอดภัย'
      });
    } else if (revWarn > 0) {
      warnings.push({
        level: 'warn',
        title: `รอบตัดเกิน 11,000 RPM (${revWarn} ช่อง)`,
        detail: 'เหมาะกับเครื่องที่ทำสปริงวาล์ว/แคมแล้วเท่านั้น หากเครื่องเดิมควรตั้งไม่เกิน 10,500–11,000 RPM'
      });
    }
    if (spikeCount > 0) {
      warnings.push({
        level: 'warn',
        title: `พบจุดที่ค่ากระโดดจากช่องข้างเคียง (${spikeCount} ช่อง)`,
        detail: 'ค่ากระโดดอาจทำให้รถสะดุด/วอดในรอบนั้นๆ ลองลากคลุมบริเวณสีเหลืองแล้วกด "Smooth" เพื่อให้กราฟลื่นขึ้น'
      });
    }

    // Build bounded +/-5% Fuel Suggestions from real AFR/O2 samples
    if (autotuneSession && autotuneSession.cells && autotuneSession.tableId === tableDef.id) {
      const targetAfr = Number(autotuneSession.targetAfr) || 13.2;
      const gain = Math.max(0.05, Math.min(0.6, Number(autotuneSession.gain) || 0.30));
      for (const [k, cell] of Object.entries(autotuneSession.cells)) {
        const hitCount = cell ? (Number(cell.hits) || Number(cell.samples) || 0) : 0;
        if (!cell || hitCount < minSamples) continue;
        const parts = String(k).split(',').map(Number);
        const r = Number.isInteger(cell.row) ? cell.row : parts[0];
        const c = Number.isInteger(cell.col) ? cell.col : parts[1];
        if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= rows || c < 0 || c >= cols) continue;
        const curVal = Number(tableData.values[r] && tableData.values[r][c]);
        if (!Number.isFinite(curVal) || Math.abs(curVal) < 1e-6) continue;
        const avgAfr = Number.isFinite(Number(cell.avgAfr)) ? Number(cell.avgAfr) : (Number(cell.sumAfr) / hitCount);
        if (!Number.isFinite(avgAfr)) continue;
        const rawPct = ((avgAfr / targetAfr) - 1) * gain * 100;
        const boundedPct = Math.max(-maxPctStep, Math.min(maxPctStep, rawPct));
        if (Math.abs(boundedPct) < 0.3) continue;
        const suggestedVal = Number((curVal * (1 + boundedPct / 100)).toFixed(dec));
        const reason = `AFR จริงเฉลี่ย ${avgAfr.toFixed(2)} vs เป้า ${targetAfr.toFixed(1)} (${hitCount} ตัวอย่าง) → เสนอปรับ ${boundedPct >= 0 ? '+' : ''}${boundedPct.toFixed(1)}% (จำกัดไม่เกิน ±${maxPctStep}%)`;
        suggestions.push({
          key: k,
          row: r,
          col: c,
          currentVal: curVal,
          suggestedVal,
          pctDelta: Math.round(boundedPct * 10) / 10,
          avgAfr: Math.round(avgAfr * 100) / 100,
          samples: hitCount,
          reason
        });
        markCell(r, c, 'suggest', reason, { suggestedVal, pctDelta: Math.round(boundedPct * 10) / 10 });
      }
    }

    const dangerCount = warnings.filter((w) => w.level === 'danger').length;
    const warnCount = warnings.filter((w) => w.level === 'warn').length;

    return {
      role,
      explanation,
      warnings,
      cellMarks,
      suggestions,
      dangerCount,
      warnCount,
      suggestionCount: suggestions.length,
      maxPctStep
    };
  }

  /**
   * Apply user-confirmed AI fuel suggestions, strictly clamping every single change within +/-5%.
   */
  function applyAiFuelSuggestions(romBytes, tableDef, suggestions = [], contextMap = null, maxPctStep = 5) {
    if (!romBytes || !tableDef || !Array.isArray(suggestions) || !suggestions.length) {
      return { ok: false, updatedCells: 0 };
    }
    const clampPct = Math.max(1, Math.min(5, Number(maxPctStep) || 5));
    const tbl = CuwParser.readTable(romBytes, tableDef, contextMap);
    let updatedCells = 0;
    for (const s of suggestions) {
      if (!s || !Number.isInteger(s.row) || !Number.isInteger(s.col)) continue;
      if (tbl.errors && tbl.errors[s.row] && tbl.errors[s.row][s.col]) continue;
      const cur = Number(tbl.values[s.row] && tbl.values[s.row][s.col]);
      if (!Number.isFinite(cur)) continue;
      const boundedPct = Math.max(-clampPct, Math.min(clampPct, Number(s.pctDelta) || 0));
      const nextVal = cur * (1 + boundedPct / 100);
      if (CuwParser.writeTableCell(romBytes, tableDef, s.row, s.col, nextVal, contextMap)) {
        updatedCells += 1;
      }
    }
    return { ok: updatedCells > 0, updatedCells };
  }

  const AI_SYMPTOM_PRESETS = [
    {
      id: 'low_bog',
      label: 'รถวอด / สะดุดช่วงต้น',
      shortHint: 'เติมน้ำมัน +3% ช่วงต้น (TPS 2–25%, 1500–4500 RPM)',
      tpsRange: [2, 25],
      rpmRange: [1500, 4500],
      fuelPct: 3.0,
      ignDeg: 0.5,
      summary: 'เพิ่มน้ำมันช่วงออกตัวและเปิดคันเร่งน้อย (+3.0%) เพื่อแก้รถวอด/สะดุดช่วงต้น หรือเสริมไฟ +0.5° ในตารางไฟ'
    },
    {
      id: 'top_flat',
      label: 'รอบปลายตื้อ / ไม่เดิน',
      shortHint: 'เติมน้ำมัน +3.5% ช่วงปลาย (TPS 45–100%, 6500–10500 RPM)',
      tpsRange: [45, 100],
      rpmRange: [6500, 10500],
      fuelPct: 3.5,
      ignDeg: 1.0,
      summary: 'เติมน้ำมันช่วงคันเร่งเปิดเยอะและรอบสูง (+3.5%) เพื่อลดอาการบาง/ตื้อช่วงปลาย และช่วยลดความร้อนห้องเผาไหม้'
    },
    {
      id: 'exhaust_filter',
      label: 'ใส่ท่อแต่ง / กรองเปลือย',
      shortHint: 'ชดเชยน้ำมัน +4% กลาง-ปลาย (TPS 15–100%, 3000–10500 RPM)',
      tpsRange: [15, 100],
      rpmRange: [3000, 10500],
      fuelPct: 4.0,
      ignDeg: 0.5,
      summary: 'ท่อแต่งและกรองเปลือยทำให้อากาศเข้าเยอะขึ้น (ส่วนผสมบาง) แนะนำเติมน้ำมันชดเชย +4.0% ช่วงกลางถึงปลาย'
    },
    {
      id: 'rough_idle',
      label: 'เดินเบาไม่นิ่ง / วูบดับ',
      shortHint: 'ปรับช่วงเดินเบา +2.5% (TPS 0–4%, 1000–2200 RPM)',
      tpsRange: [0, 4],
      rpmRange: [1000, 2200],
      fuelPct: 2.5,
      ignDeg: 0.5,
      summary: 'เพิ่มน้ำมันช่วงปิดคันเร่ง/เดินเบา (+2.5%) ช่วยให้รอบเดินเบานิ่งขึ้นและลดอาการวูบดับตอนถอนคันเร่ง'
    },
    {
      id: 'decel_pop',
      label: 'ท่อตด / ป๊อปตอนถอนคันเร่ง',
      shortHint: 'ลดท่อตด: เติมน้ำมัน +4.5% ตอนปิดคันเร่งรอบกลาง-สูง',
      tpsRange: [0, 2.5],
      rpmRange: [3500, 9500],
      fuelPct: 4.5,
      ignDeg: 0,
      summary: 'อาการท่อตดเกิดจากส่วนผสมบางจัดตอนปิดคันเร่งในรอบสูง เติมน้ำมัน +4.5% แถว TPS 0–2% ช่วยให้เสียงเงียบและนุ่มขึ้น'
    },
    {
      id: 'rich_smoke',
      label: 'น้ำมันหนา / กินน้ำมัน',
      shortHint: 'ลดน้ำมัน -3% ช่วงขี่ใช้งาน (TPS 10–80%, 2500–8500 RPM)',
      tpsRange: [10, 80],
      rpmRange: [2500, 8500],
      fuelPct: -3.0,
      ignDeg: 0,
      summary: 'ลดน้ำมันช่วงขี่ใช้งานทั่วไป (-3.0%) เพื่อลดอาการหนาอืด/ควันดำ และช่วยประหยัดน้ำมัน (ควรเช็กสีหัวเทียนหรือ Wideband ควบคู่)'
    }
  ];

  /**
   * Build a safe, bounded (+/-5% fuel or +/-1 deg ignition) preview recommendation for a symptom preset.
   * Highlights exact RPM x TPS cells on the active table; NEVER mutates ROM bytes automatically.
   */
  function buildAiSymptomRecommendation(tableDef, tableData, symptomId) {
    const preset = AI_SYMPTOM_PRESETS.find((p) => p.id === symptomId);
    if (!preset || !tableDef || !tableData || !Array.isArray(tableData.values)) {
      return { ok: false, error: 'กรุณาเปิดตารางจูน (น้ำมันหรือองศาไฟ) ก่อนเลือกอาการรถ' };
    }
    const role = classifyTableRole(tableDef);
    const isFuel = role === 'fuel';
    const isIgn = role === 'ignition';
    if (!isFuel && !isIgn) {
      return {
        ok: false,
        role,
        preset,
        error: `อาการ "${preset.label}" ใช้กับตารางน้ำมัน (Fuel) หรือตารางองศาไฟ (Ignition) — กรุณาคลิกเลือกตารางน้ำมันหลักก่อนครับ`
      };
    }
    if (isIgn && !preset.ignDeg) {
      return {
        ok: false,
        role,
        preset,
        error: `อาการ "${preset.label}" แนะนำให้แก้ที่ตารางน้ำมันหลัก (Fuel) แทนตารางองศาไฟครับ`
      };
    }

    const rows = tableData.values.length;
    const cols = rows > 0 && Array.isArray(tableData.values[0]) ? tableData.values[0].length : 0;
    const dec = Number.isInteger(tableDef.decimalpl) ? tableDef.decimalpl : 2;
    const xAxis = Array.isArray(tableData.xAxis) ? tableData.xAxis.map(Number) : [];
    const yAxis = Array.isArray(tableData.yAxis) ? tableData.yAxis.map(Number) : [];

    // Determine which axis is RPM vs TPS
    const yIsRpm = yAxis.some((v) => Number.isFinite(v) && v >= 1500);
    const xIsRpm = !yIsRpm && xAxis.some((v) => Number.isFinite(v) && v >= 1500);

    const suggestions = [];
    const cellMarks = {};
    const cellKeys = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (tableData.errors && tableData.errors[r] && tableData.errors[r][c]) continue;
        const curVal = Number(tableData.values[r][c]);
        if (!Number.isFinite(curVal)) continue;

        const rpmVal = yIsRpm ? yAxis[r] : (xIsRpm ? xAxis[c] : NaN);
        const tpsVal = yIsRpm ? xAxis[c] : (xIsRpm ? yAxis[r] : NaN);

        let rpmOk = false;
        let tpsOk = false;
        if (Number.isFinite(rpmVal)) {
          rpmOk = rpmVal >= preset.rpmRange[0] && rpmVal <= preset.rpmRange[1];
        } else {
          // Fallback proportional index if axis is unlabeled
          const rn = rows > 1 ? r / (rows - 1) : 0.5;
          rpmOk = rn >= (preset.rpmRange[0] / 10500) && rn <= (preset.rpmRange[1] / 10500);
        }
        if (Number.isFinite(tpsVal)) {
          tpsOk = tpsVal >= preset.tpsRange[0] && tpsVal <= preset.tpsRange[1];
        } else {
          const cn = cols > 1 ? c / (cols - 1) : 0.5;
          tpsOk = cn >= (preset.tpsRange[0] / 100) && cn <= (preset.tpsRange[1] / 100);
        }
        if (!rpmOk || !tpsOk) continue;

        let nextVal;
        let mode;
        let deltaLabel;
        if (isFuel) {
          const pct = Math.max(-5, Math.min(5, preset.fuelPct));
          nextVal = Number((curVal * (1 + pct / 100)).toFixed(dec));
          mode = 'pct';
          deltaLabel = `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
        } else {
          const deg = Math.max(-1.0, Math.min(1.0, preset.ignDeg));
          if (curVal + deg > 38) continue; // Safety ceiling: never suggest advancing ignition past 38 deg BTDC
          nextVal = Number((curVal + deg).toFixed(dec));
          mode = 'add';
          deltaLabel = `${deg >= 0 ? '+' : ''}${deg.toFixed(1)}°`;
        }

        const key = `${r},${c}`;
        cellKeys.push(key);
        const reason = `สูตรช่าง (${preset.label}): ${curVal.toFixed(dec)} → ${nextVal.toFixed(dec)} (${deltaLabel})`;
        suggestions.push({
          key,
          row: r,
          col: c,
          mode,
          currentVal: curVal,
          suggestedVal: nextVal,
          pctDelta: isFuel ? Math.max(-5, Math.min(5, preset.fuelPct)) : 0,
          addDelta: isIgn ? Math.max(-1.0, Math.min(1.0, preset.ignDeg)) : 0,
          deltaLabel,
          reason
        });
        cellMarks[key] = { level: 'suggest', reason, row: r, col: c, suggestedVal: nextVal };
      }
    }

    if (!suggestions.length) {
      return {
        ok: false,
        role,
        preset,
        error: `ไม่พบช่องที่ตรงกับช่วงรอบ ${preset.rpmRange[0]}–${preset.rpmRange[1]} RPM / TPS ${preset.tpsRange[0]}–${preset.tpsRange[1]}% ในตารางนี้`
      };
    }

    return {
      ok: true,
      symptomId: preset.id,
      role,
      preset,
      title: preset.label,
      summary: preset.summary,
      deltaSummary: isFuel
        ? `${preset.fuelPct >= 0 ? '+' : ''}${preset.fuelPct.toFixed(1)}% (น้ำมัน)`
        : `${preset.ignDeg >= 0 ? '+' : ''}${preset.ignDeg.toFixed(1)}° (องศาไฟ, ไม่เกิน 38°)`,
      cellCount: suggestions.length,
      cellKeys,
      suggestions,
      cellMarks
    };
  }

  /**
   * Apply user-confirmed AI symptom recommendations with strict safety bounds (+/-5% fuel or +/-1 deg ignition).
   */
  function applyAiSymptomSuggestions(romBytes, tableDef, suggestions = [], contextMap = null) {
    if (!romBytes || !tableDef || !Array.isArray(suggestions) || !suggestions.length) {
      return { ok: false, updatedCells: 0 };
    }
    const tbl = CuwParser.readTable(romBytes, tableDef, contextMap);
    let updatedCells = 0;
    for (const s of suggestions) {
      if (!s || !Number.isInteger(s.row) || !Number.isInteger(s.col)) continue;
      if (tbl.errors && tbl.errors[s.row] && tbl.errors[s.row][s.col]) continue;
      const cur = Number(tbl.values[s.row] && tbl.values[s.row][s.col]);
      if (!Number.isFinite(cur)) continue;
      let nextVal = cur;
      if (s.mode === 'add') {
        const boundedDeg = Math.max(-1.0, Math.min(1.0, Number(s.addDelta) || 0));
        nextVal = Math.min(38, cur + boundedDeg);
      } else {
        const boundedPct = Math.max(-5, Math.min(5, Number(s.pctDelta) || 0));
        nextVal = cur * (1 + boundedPct / 100);
      }
      if (CuwParser.writeTableCell(romBytes, tableDef, s.row, s.col, nextVal, contextMap)) {
        updatedCells += 1;
      }
    }
    return { ok: updatedCells > 0, updatedCells };
  }

  /**
   * Compare a ROM dumped from an ECU against a Stock reference ROM from the ECM Library.
   * Tells immediately whether the ECU is 100% factory stock or has been remapped/tuned,
   * and (when XDF definitions are provided) lists every table/constant/flag/patch that differs.
   */
  function compareReadRomAgainstStock(readBytes, stockBytes, xdfItems = [], contextMap = null) {
    if (!readBytes || !readBytes.length) {
      return {
        verdict: 'invalid',
        isStockIdentical: false,
        diffBytesCount: 0,
        diffPct: 0,
        changedItems: [],
        summaryText: 'ไม่มีข้อมูลไฟล์ ROM สำหรับเปรียบเทียบ'
      };
    }
    if (!stockBytes || !stockBytes.length) {
      return {
        verdict: 'no_stock',
        isStockIdentical: false,
        diffBytesCount: 0,
        diffPct: 0,
        changedItems: [],
        summaryText: 'ยังไม่มีไฟล์ Stock ต้นฉบับของรหัสนี้ในคลัง ECM Library สำหรับเปรียบเทียบ'
      };
    }
    if (readBytes.length !== stockBytes.length) {
      return {
        verdict: 'size_mismatch',
        isStockIdentical: false,
        diffBytesCount: Math.abs(readBytes.length - stockBytes.length),
        diffPct: 100,
        changedItems: [],
        summaryText: `ขนาดไฟล์ไม่ตรงกับไฟล์ Stock ในคลัง (ดูดได้ ${(readBytes.length / 1024).toFixed(0)} KB vs Stock ${(stockBytes.length / 1024).toFixed(0)} KB)`
      };
    }

    let diffBytesCount = 0;
    for (let i = 0; i < readBytes.length; i++) {
      if ((readBytes[i] & 0xFF) !== (stockBytes[i] & 0xFF)) diffBytesCount += 1;
    }
    const diffPct = Math.round((diffBytesCount / readBytes.length) * 10000) / 100;

    if (diffBytesCount === 0) {
      return {
        verdict: 'stock',
        isStockIdentical: true,
        diffBytesCount: 0,
        diffPct: 0,
        changedItems: [],
        summaryText: 'กล่องเดิมโรงงาน (Stock 100%) — ข้อมูลตรงกับไฟล์ต้นฉบับในคลังทุกไบต์'
      };
    }

    const summary = (Array.isArray(xdfItems) && xdfItems.length)
      ? buildFactoryChangeSummary(stockBytes, readBytes, xdfItems, contextMap)
      : { totalChangedItems: 0, items: [] };

    const itemList = summary.items || [];
    const summaryText = itemList.length > 0
      ? `กล่องนี้เคยถูกจูนมาแล้ว! ต่างจากไฟล์เดิม ${diffBytesCount.toLocaleString()} ไบต์ (${diffPct}%) — พบการปรับแก้ ${itemList.length} รายการ`
      : `กล่องนี้เคยถูกจูน/ดัดแปลงมาแล้ว! ต่างจากไฟล์เดิมโรงงาน ${diffBytesCount.toLocaleString()} ไบต์ (${diffPct}%)`;

    return {
      verdict: 'tuned',
      isStockIdentical: false,
      diffBytesCount,
      diffPct,
      changedItems: itemList,
      summaryText
    };
  }

  /**
   * 5 Standard Thai Motorcycle Tuning Zones:
   *  - idle  : เดินเบา (Low RPM + closed/light throttle)
   *  - decel : ถอนคันเร่ง / แก้ท่อตด (Mid/High RPM + closed throttle)
   *  - low   : โซนต้น (Low-RPM launch & pickup)
   *  - mid   : โซนกลาง (Mid-RPM cruising & roll-on)
   *  - top   : โซนปลาย / WOT (High-RPM top-end power)
   */
  const ZONE_DEFS = Object.freeze([
    { id: 'idle', name: 'เดินเบา', shortName: 'เดินเบา', color: '#94a3b8', dot: '⚪', desc: 'รอบเดินเบาและคันเร่งปิด/แตะเบา' },
    { id: 'decel', name: 'ถอนคันเร่ง (แก้ท่อตด)', shortName: 'ถอนคันเร่ง', color: '#a855f7', dot: '🟣', desc: 'ยกคันเร่งที่รอบกลาง–สูง ลดอาการท่อตด/ยิงป๊อป' },
    { id: 'low', name: 'โซนต้น', shortName: 'โซนต้น', color: '#10b981', dot: '🟢', desc: 'รอบต้นออกตัวและเปิดคันเร่งช่วงแรก' },
    { id: 'mid', name: 'โซนกลาง', shortName: 'โซนกลาง', color: '#f59e0b', dot: '🟡', desc: 'รอบกลางเร่งแซงและใช้งานทั่วไป' },
    { id: 'top', name: 'โซนปลาย (WOT)', shortName: 'โซนปลาย', color: '#ef4444', dot: '🔴', desc: 'รอบสูงและเปิดคันเร่งเต็มกำลังปลาย' }
  ]);

  function toNumericAxis(axisArr, count) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const raw = axisArr && axisArr[i] !== undefined ? Number(axisArr[i]) : (i + 1);
      out.push(Number.isFinite(raw) ? raw : (i + 1));
    }
    return out;
  }

  function computeTableZones(tableDef, tableData, customCutoffs = {}) {
    const rows = Math.max(1, (tableDef && tableDef.rows) || 1);
    const cols = Math.max(1, (tableDef && tableDef.cols) || 1);
    const cellZones = Object.create(null);
    const zoneCells = { idle: [], decel: [], low: [], mid: [], top: [] };

    const xNums = toNumericAxis(tableData && tableData.xAxis, cols);
    const yNums = toNumericAxis(tableData && tableData.yAxis, rows);
    const xMin = Math.min(...xNums);
    const xMax = Math.max(...xNums);
    const yMin = Math.min(...yNums);
    const yMax = Math.max(...yNums);

    let xMetric = inferAxisMetric(tableDef && tableDef.x_unit, (tableDef && tableDef.x_name) || '');
    let yMetric = inferAxisMetric(tableDef && tableDef.y_unit, (tableDef && tableDef.y_name) || '');

    if (!yMetric && rows > 1 && yMax >= 1800) yMetric = 'rpm';
    if (!xMetric && cols > 1 && xMax >= 1800 && yMetric !== 'rpm') xMetric = 'rpm';
    if (!xMetric && yMetric === 'rpm' && cols > 1) xMetric = 'throttle';
    if (!yMetric && xMetric === 'rpm' && rows > 1) yMetric = 'throttle';

    const rpmOnY = yMetric === 'rpm' && rows > 1;
    const rpmOnX = !rpmOnY && xMetric === 'rpm' && cols > 1;
    const hasRpm = rpmOnY || rpmOnX;
    const hasLoad = (rpmOnY && cols > 1) || (rpmOnX && rows > 1);

    const rpmVals = rpmOnY ? yNums : (rpmOnX ? xNums : (rows >= cols ? yNums : xNums));
    const loadVals = rpmOnY ? xNums : (rpmOnX ? yNums : (rows >= cols ? xNums : yNums));

    const rpmMin = Math.min(...rpmVals);
    const rpmMax = Math.max(...rpmVals);
    const rpmSpan = Math.max(1, rpmMax - rpmMin);
    const loadMin = Math.min(...loadVals);
    const loadMax = Math.max(...loadVals);
    const loadSpan = Math.max(1, loadMax - loadMin);

    // Smart defaults from real table RPM range (e.g., 1000..9850 -> idle<=2100, low<=4500, mid<=7500)
    const defIdleMax = hasRpm
      ? Math.round((rpmMin + Math.min(1200, rpmSpan * 0.14)) / 50) * 50
      : rpmMin + rpmSpan * 0.15;
    const defLowMax = hasRpm
      ? Math.round((rpmMin + rpmSpan * 0.40) / 100) * 100
      : rpmMin + rpmSpan * 0.42;
    const defMidMax = hasRpm
      ? Math.round((rpmMin + rpmSpan * 0.72) / 100) * 100
      : rpmMin + rpmSpan * 0.74;

    const cIdle = Number(customCutoffs && customCutoffs.idleMax);
    const cLow = Number(customCutoffs && customCutoffs.lowMax);
    const cMid = Number(customCutoffs && customCutoffs.midMax);

    const idleMax = Number.isFinite(cIdle) && cIdle > 0 ? cIdle : defIdleMax;
    const lowMax = Number.isFinite(cLow) && cLow > idleMax ? cLow : Math.max(idleMax + (hasRpm ? 400 : 0.1), defLowMax);
    const midMax = Number.isFinite(cMid) && cMid > lowMax ? cMid : Math.max(lowMax + (hasRpm ? 500 : 0.1), defMidMax);

    // Closed-throttle / light-load thresholds from actual Load axis
    const decelLoadMax = loadMin + loadSpan * 0.06;
    const idleLoadMax = loadMin + loadSpan * 0.16;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const key = `${r},${c}`;
        const rpmVal = rpmOnY ? yNums[r] : (rpmOnX ? xNums[c] : (rows >= cols ? yNums[r] : xNums[c]));
        const loadVal = rpmOnY ? xNums[c] : (rpmOnX ? yNums[r] : (rows >= cols ? xNums[c] : yNums[r]));

        let zid = 'mid';
        if (hasLoad && rpmVal <= idleMax && loadVal <= idleLoadMax) {
          zid = 'idle';
        } else if (hasLoad && rpmVal > idleMax && loadVal <= decelLoadMax) {
          zid = 'decel';
        } else if (!hasLoad && rpmVal <= idleMax) {
          zid = 'idle';
        } else if (rpmVal <= lowMax) {
          zid = 'low';
        } else if (rpmVal <= midMax) {
          zid = 'mid';
        } else {
          zid = 'top';
        }

        cellZones[key] = zid;
        zoneCells[zid].push(key);
      }
    }

    return {
      rows,
      cols,
      hasRpm,
      hasLoad,
      rpmAxis: rpmOnY ? 'y' : (rpmOnX ? 'x' : (rows >= cols ? 'y' : 'x')),
      cellZones,
      zoneCells,
      cutoffs: {
        idleMax,
        lowMax,
        midMax,
        defIdleMax,
        defLowMax,
        defMidMax,
        rpmMin,
        rpmMax,
        loadMin,
        loadMax
      }
    };
  }

  /**
   * Smooth only the transition border cells of a zone/selection (plus 1-cell outer seam)
   * using a gentle 3x3 weighted Gaussian blend so Low->Mid->Top transitions never stumble.
   */
  function smoothZoneBoundary(romBytes, tableDef, zoneKeys, contextMap = null) {
    if (!romBytes || !tableDef || !zoneKeys) return { ok: false, count: 0 };
    const selSet = zoneKeys instanceof Set ? zoneKeys : new Set(zoneKeys);
    if (!selSet.size) return { ok: false, count: 0 };

    const tbl = CuwParser.readTable(romBytes, tableDef, contextMap);
    const rows = tableDef.rows || 1;
    const cols = tableDef.cols || 1;
    const seamKeys = new Set();

    // Find inner boundary cells (inside zone with at least 1 neighbor outside) + 1-cell outer seam
    const dirs4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    selSet.forEach((k) => {
      const [r, c] = String(k).split(',').map(Number);
      if (!Number.isInteger(r) || !Number.isInteger(c)) return;
      for (const [dr, dc] of dirs4) {
        const nr = r + dr;
        const nc = c + dc;
        if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
        const nk = `${nr},${nc}`;
        if (!selSet.has(nk)) {
          seamKeys.add(k);
          seamKeys.add(nk);
        }
      }
    });

    if (!seamKeys.size) return { ok: false, count: 0 };

    // Snapshot original values before writing so smoothing is symmetric
    const snap = tbl.values.map((row) => row.slice());
    let updated = 0;

    seamKeys.forEach((k) => {
      const [r, c] = k.split(',').map(Number);
      const center = Number(snap[r][c]);
      if (!Number.isFinite(center)) return;
      let sumN = 0;
      let cntN = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nr = r + dr;
          const nc = c + dc;
          if (nr < 0 || nr >= rows || nc < 0 || nc >= cols) continue;
          const nv = Number(snap[nr][nc]);
          if (Number.isFinite(nv)) {
            const weight = (dr === 0 || dc === 0) ? 2 : 1;
            sumN += nv * weight;
            cntN += weight;
          }
        }
      }
      if (!cntN) return;
      const blended = center * 0.5 + (sumN / cntN) * 0.5;
      CuwParser.writeTableCell(romBytes, tableDef, r, c, blended, contextMap);
      updated += 1;
    });

    return { ok: updated > 0, count: updated };
  }

  return {
    evaluateSmartChecksum,
    applySmartChecksum,
    createHistoryStack,
    applyBatchEdit,
    computeTableDiff,
    locateLiveTraceCell,
    formatSelectionTsv,
    pasteTsvIntoTable,
    exportTableToCsv,
    valueToHeatmapCss,
    valueTo3dSurfaceCss,
    createAutotuneSession,
    deriveSampleAfr,
    recordAutotuneSample,
    applyAutotuneSuggestions,
    buildFactoryChangeSummary,
    compareReadRomAgainstStock,
    categorizeFactoryQuickItems,
    auditAllTablesForErrors,
    classifyTableRole,
    analyzeTableForBeginner,
    applyAiFuelSuggestions,
    AI_SYMPTOM_PRESETS,
    buildAiSymptomRecommendation,
    applyAiSymptomSuggestions,
    ZONE_DEFS,
    computeTableZones,
    smoothZoneBoundary
  };
}));
