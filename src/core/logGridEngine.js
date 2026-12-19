(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.LogGridEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_RPM_AXIS = [
    1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500,
    5000, 5500, 6000, 7000, 8000, 9000, 10000, 11000
  ];

  const DEFAULT_TPS_AXIS = [
    0, 3, 6, 10, 15, 20, 30, 40, 55, 70, 85, 100
  ];

  function sanitizeAxis(arr, fallback) {
    if (!Array.isArray(arr) || arr.length < 2) return fallback.slice();
    const nums = arr.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    if (nums.length < 2) return fallback.slice();
    return nums;
  }

  function nearestAxisIndex(axis, value) {
    const v = Number(value);
    if (!Array.isArray(axis) || !axis.length || !Number.isFinite(v)) return -1;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < axis.length; i++) {
      const d = Math.abs(Number(axis[i]) - v);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  /**
   * Derive AFR from sample:
   *  - Direct wideband `sample.afr` (8.0–22.0) -> mode 'wideband'
   *  - Narrowband Honda O2 voltage (0.01–1.25V) -> approximate indicative AFR + mode 'narrowband'
   */
  function extractFuelFeedback(sample) {
    if (!sample || typeof sample !== 'object') return { afr: null, o2: null, source: 'none' };
    const rawAfr = Number(sample.afr);
    const rawO2 = Number(sample.o2Voltage);
    const hasO2 = Number.isFinite(rawO2) && rawO2 >= 0 && rawO2 <= 1.5;

    if (Number.isFinite(rawAfr) && rawAfr >= 8.0 && rawAfr <= 22.0) {
      return { afr: rawAfr, o2: hasO2 ? rawO2 : null, source: 'wideband' };
    }
    if (hasO2) {
      // Narrowband O2 indicative mapping: 0.10V -> ~16.0 (Lean), 0.45V -> ~14.7 (Stoich), 0.85V -> ~12.6 (Rich)
      const clampedO2 = Math.max(0.05, Math.min(0.95, rawO2));
      const approxAfr = Math.round((16.5 - (clampedO2 * 4.5)) * 100) / 100;
      return { afr: approxAfr, o2: rawO2, source: 'narrowband' };
    }
    return { afr: null, o2: null, source: 'none' };
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function createLogGridSession(options = {}) {
    const rpmAxis = sanitizeAxis(options.rpmAxis, DEFAULT_RPM_AXIS);
    const tpsAxis = sanitizeAxis(options.tpsAxis, DEFAULT_TPS_AXIS);
    let targetAfr = Number.isFinite(Number(options.targetAfr))
      ? clamp(Number(options.targetAfr), 10.5, 16.5)
      : 13.2;
    const minSamples = Math.max(1, Number(options.minSamples) || 3);
    const maxStepPct = Math.max(1, Math.min(10, Number(options.maxStepPct) || 5));
    const sourceLabel = String(options.sourceLabel || `มาตรฐานมอเตอร์ไซค์ (${rpmAxis.length}×${tpsAxis.length})`);
    const linkedTableId = options.linkedTableId || null;

    const cells = Object.create(null);
    let totalSamples = 0;
    let lastPos = null;
    let hasWideband = false;
    let hasNarrowband = false;

    function cellKey(r, c) {
      return `${r},${c}`;
    }

    function getOrCreateCell(r, c) {
      const k = cellKey(r, c);
      if (!cells[k]) {
        cells[k] = {
          row: r,
          col: c,
          hits: 0,
          afrSum: 0,
          afrCount: 0,
          minAfr: Infinity,
          maxAfr: -Infinity,
          o2Sum: 0,
          o2Count: 0,
          injSum: 0,
          injCount: 0,
          dutySum: 0,
          dutyCount: 0,
          ignSum: 0,
          ignCount: 0,
          ectSum: 0,
          ectCount: 0,
          lastTs: 0
        };
      }
      return cells[k];
    }

    function recordSample(sample) {
      if (!sample || typeof sample !== 'object') return { recorded: false };
      const rpm = Number(sample.rpm);
      const tps = Number(sample.throttle !== undefined ? sample.throttle : sample.tps);
      if (!Number.isFinite(rpm) || rpm < 200 || !Number.isFinite(tps) || tps < 0 || tps > 105) {
        return { recorded: false };
      }

      const row = nearestAxisIndex(rpmAxis, rpm);
      const col = nearestAxisIndex(tpsAxis, tps);
      if (row < 0 || col < 0) return { recorded: false };

      const cell = getOrCreateCell(row, col);
      cell.hits += 1;
      cell.lastTs = Number(sample.timestamp) || Date.now();

      const fb = extractFuelFeedback(sample);
      if (fb.source === 'wideband') hasWideband = true;
      if (fb.source === 'narrowband') hasNarrowband = true;
      if (Number.isFinite(fb.afr)) {
        cell.afrSum += fb.afr;
        cell.afrCount += 1;
        if (fb.afr < cell.minAfr) cell.minAfr = fb.afr;
        if (fb.afr > cell.maxAfr) cell.maxAfr = fb.afr;
      }
      if (Number.isFinite(fb.o2)) {
        cell.o2Sum += fb.o2;
        cell.o2Count += 1;
      }

      const inj = Number(sample.injectorMs);
      if (Number.isFinite(inj) && inj >= 0 && inj < 100) {
        cell.injSum += inj;
        cell.injCount += 1;
      }
      const duty = Number(sample.injectorDuty);
      if (Number.isFinite(duty) && duty >= 0 && duty <= 120) {
        cell.dutySum += duty;
        cell.dutyCount += 1;
      }
      const ign = Number(sample.timing);
      if (Number.isFinite(ign) && ign >= -20 && ign <= 70) {
        cell.ignSum += ign;
        cell.ignCount += 1;
      }
      const ect = Number(sample.coolant);
      if (Number.isFinite(ect) && ect >= -20 && ect <= 180) {
        cell.ectSum += ect;
        cell.ectCount += 1;
      }

      totalSamples += 1;
      lastPos = { row, col, rpm, tps, ts: cell.lastTs };
      return { recorded: true, row, col, hits: cell.hits };
    }

    function getCellSummary(r, c) {
      const cell = cells[cellKey(r, c)];
      if (!cell || !cell.hits) {
        return {
          row: r,
          col: c,
          rpm: rpmAxis[r],
          tps: tpsAxis[c],
          hits: 0,
          avgAfr: null,
          avgO2: null,
          avgInj: null,
          avgDuty: null,
          avgIgn: null,
          avgEct: null,
          suggestPct: null,
          rawPct: null,
          status: 'empty',
          verdictTh: 'ยังไม่วิ่งผ่านจุดนี้'
        };
      }

      const avgAfr = cell.afrCount ? (cell.afrSum / cell.afrCount) : null;
      const avgO2 = cell.o2Count ? (cell.o2Sum / cell.o2Count) : null;
      const avgInj = cell.injCount ? (cell.injSum / cell.injCount) : null;
      const avgDuty = cell.dutyCount ? (cell.dutySum / cell.dutyCount) : null;
      const avgIgn = cell.ignCount ? (cell.ignSum / cell.ignCount) : null;
      const avgEct = cell.ectCount ? (cell.ectSum / cell.ectCount) : null;

      let rawPct = null;
      let suggestPct = null;
      let status = 'ok';
      let verdictTh = 'ส่วนผสมพอดีเป้า';

      if (avgAfr !== null) {
        rawPct = ((avgAfr - targetAfr) / targetAfr) * 100;
        suggestPct = Math.round(clamp(rawPct, -maxStepPct, maxStepPct) * 10) / 10;
        if (cell.hits < minSamples) {
          status = 'low_hits';
          verdictTh = `ตัวอย่างยังน้อย (${cell.hits}/${minSamples} ครั้ง)`;
        } else if (rawPct >= 2.2) {
          status = 'lean';
          verdictTh = `บาง (AFR ${avgAfr.toFixed(2)}) → แนะนำเพิ่มน้ำมัน +${Math.abs(suggestPct).toFixed(1)}%`;
        } else if (rawPct <= -2.2) {
          status = 'rich';
          verdictTh = `หนา (AFR ${avgAfr.toFixed(2)}) → แนะนำลดน้ำมัน -${Math.abs(suggestPct).toFixed(1)}%`;
        } else {
          status = 'ok';
          verdictTh = `พอดีเป้า (AFR ${avgAfr.toFixed(2)} ≈ ${targetAfr.toFixed(1)})`;
        }
      } else if (avgIgn !== null && avgIgn >= 42) {
        status = 'ign_warn';
        verdictTh = `องศาไฟสูง (${avgIgn.toFixed(1)}°) — ตรวจสอบเสียงเขก`;
      } else if (cell.hits < minSamples) {
        status = 'low_hits';
        verdictTh = `เก็บได้ ${cell.hits} ครั้ง (ไม่มีค่า O2/AFR)`;
      } else {
        status = 'no_afr';
        verdictTh = `เก็บค่าได้ ${cell.hits} ครั้ง (กล่องไม่ส่ง O2/AFR)`;
      }

      return {
        row: r,
        col: c,
        rpm: rpmAxis[r],
        tps: tpsAxis[c],
        hits: cell.hits,
        avgAfr,
        avgO2,
        avgInj,
        avgDuty,
        avgIgn,
        avgEct,
        rawPct,
        suggestPct,
        status,
        verdictTh
      };
    }

    function getStats() {
      const totalCells = rpmAxis.length * tpsAxis.length;
      let coveredCells = 0;
      let leanCells = 0;
      let richCells = 0;
      let okCells = 0;
      let maxHits = 0;

      for (let r = 0; r < rpmAxis.length; r++) {
        for (let c = 0; c < tpsAxis.length; c++) {
          const s = getCellSummary(r, c);
          if (s.hits > 0) {
            coveredCells += 1;
            if (s.hits > maxHits) maxHits = s.hits;
            if (s.status === 'lean') leanCells += 1;
            else if (s.status === 'rich') richCells += 1;
            else if (s.status === 'ok') okCells += 1;
          }
        }
      }
      return {
        rows: rpmAxis.length,
        cols: tpsAxis.length,
        totalCells,
        coveredCells,
        coveragePct: totalCells ? Math.round((coveredCells / totalCells) * 1000) / 10 : 0,
        totalSamples,
        leanCells,
        richCells,
        okCells,
        maxHits,
        targetAfr,
        sourceLabel,
        linkedTableId,
        sensorNote: hasWideband
          ? 'Wideband AFR จริง'
          : (hasNarrowband ? 'คำนวณแนวโน้มจาก O2 โรงงาน (Narrowband)' : 'ยังไม่มีข้อมูล O2/AFR')
      };
    }

    function getTopTuningIssues(limit = 10) {
      const issues = [];
      for (let r = 0; r < rpmAxis.length; r++) {
        for (let c = 0; c < tpsAxis.length; c++) {
          const s = getCellSummary(r, c);
          if (s.hits < minSamples) continue;
          if (s.status === 'lean' || s.status === 'rich') {
            issues.push({
              row: r,
              col: c,
              rpm: s.rpm,
              tps: s.tps,
              hits: s.hits,
              kind: s.status,
              severity: Math.abs(s.rawPct || 0),
              suggestPct: s.suggestPct,
              avgAfr: s.avgAfr,
              avgO2: s.avgO2,
              avgInj: s.avgInj,
              avgIgn: s.avgIgn,
              title: `${Math.round(s.rpm).toLocaleString()} RPM × ${Number(s.tps).toFixed(0)}% TPS`,
              actionTh: s.status === 'lean'
                ? `เพิ่มน้ำมัน +${Math.abs(s.suggestPct).toFixed(1)}%`
                : `ลดน้ำมัน -${Math.abs(s.suggestPct).toFixed(1)}%`,
              detailTh: s.verdictTh
            });
          } else if (s.avgIgn !== null && s.avgIgn >= 42) {
            issues.push({
              row: r,
              col: c,
              rpm: s.rpm,
              tps: s.tps,
              hits: s.hits,
              kind: 'ign_warn',
              severity: s.avgIgn - 35,
              suggestPct: 0,
              avgAfr: s.avgAfr,
              avgO2: s.avgO2,
              avgInj: s.avgInj,
              avgIgn: s.avgIgn,
              title: `${Math.round(s.rpm).toLocaleString()} RPM × ${Number(s.tps).toFixed(0)}% TPS`,
              actionTh: `ตรวจไฟแก่ (${s.avgIgn.toFixed(1)}°)`,
              detailTh: `องศาจุดระเบิดเฉลี่ย ${s.avgIgn.toFixed(1)}° BTDC (${s.hits} ครั้ง)`
            });
          }
        }
      }
      issues.sort((a, b) => b.severity - a.severity || b.hits - a.hits);
      return issues.slice(0, Math.max(1, Number(limit) || 10));
    }

    function buildTuningSuggestions() {
      const out = [];
      for (let r = 0; r < rpmAxis.length; r++) {
        for (let c = 0; c < tpsAxis.length; c++) {
          const s = getCellSummary(r, c);
          if (s.hits < minSamples) continue;
          if ((s.status === 'lean' || s.status === 'rich') && Number.isFinite(s.suggestPct) && Math.abs(s.suggestPct) >= 0.5) {
            out.push({
              row: r,
              col: c,
              rpm: s.rpm,
              tps: s.tps,
              pctDelta: clamp(s.suggestPct, -maxStepPct, maxStepPct),
              hits: s.hits,
              avgAfr: s.avgAfr,
              avgO2: s.avgO2,
              reason: s.verdictTh
            });
          }
        }
      }
      return out;
    }

    function exportGridCsv(mode = 'suggest') {
      const header = ['RPM \\ TPS (%)', ...tpsAxis.map((t) => `${Number(t).toFixed(1)}%`)];
      const lines = [header.join(',')];
      for (let r = 0; r < rpmAxis.length; r++) {
        const cols = [String(Math.round(rpmAxis[r]))];
        for (let c = 0; c < tpsAxis.length; c++) {
          const s = getCellSummary(r, c);
          if (!s.hits) {
            cols.push('');
            continue;
          }
          if (mode === 'suggest') {
            cols.push(s.suggestPct !== null ? `${s.suggestPct >= 0 ? '+' : ''}${s.suggestPct.toFixed(1)}%` : '');
          } else if (mode === 'afr') {
            cols.push(s.avgAfr !== null ? s.avgAfr.toFixed(2) : '');
          } else if (mode === 'inj') {
            cols.push(s.avgInj !== null ? s.avgInj.toFixed(2) : '');
          } else if (mode === 'ign') {
            cols.push(s.avgIgn !== null ? s.avgIgn.toFixed(1) : '');
          } else {
            cols.push(String(s.hits));
          }
        }
        lines.push(cols.join(','));
      }
      return '\uFEFF' + lines.join('\r\n');
    }

    function clear() {
      for (const k of Object.keys(cells)) delete cells[k];
      totalSamples = 0;
      lastPos = null;
      hasWideband = false;
      hasNarrowband = false;
    }

    function setTargetAfr(val) {
      const n = Number(val);
      if (Number.isFinite(n)) targetAfr = clamp(n, 10.5, 16.5);
      return targetAfr;
    }

    return {
      rpmAxis,
      tpsAxis,
      sourceLabel,
      linkedTableId,
      getTargetAfr: () => targetAfr,
      setTargetAfr,
      getLastPos: () => lastPos,
      recordSample,
      getCellSummary,
      getStats,
      getTopTuningIssues,
      buildTuningSuggestions,
      exportGridCsv,
      clear
    };
  }

  return {
    DEFAULT_RPM_AXIS,
    DEFAULT_TPS_AXIS,
    nearestAxisIndex,
    extractFuelFeedback,
    createLogGridSession
  };
}));
