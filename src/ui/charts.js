(function (root) {
  'use strict';

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function hexToRgba(hex, alpha) {
    const clean = String(hex || '').replace('#', '');
    if (clean.length === 3) {
      const r = parseInt(clean[0] + clean[0], 16);
      const g = parseInt(clean[1] + clean[1], 16);
      const b = parseInt(clean[2] + clean[2], 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    if (clean.length === 6) {
      const r = parseInt(clean.slice(0, 2), 16);
      const g = parseInt(clean.slice(2, 4), 16);
      const b = parseInt(clean.slice(4, 6), 16);
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return `rgba(59, 130, 246, ${alpha})`;
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = ((angleDeg - 90) * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function describeArc(cx, cy, r, startAngle, endAngle) {
    const start = polarToCartesian(cx, cy, r, endAngle);
    const end = polarToCartesian(cx, cy, r, startAngle);
    const largeArcFlag = endAngle - startAngle <= 180 ? '0' : '1';
    return ['M', start.x, start.y, 'A', r, r, 0, largeArcFlag, 0, end.x, end.y].join(' ');
  }

  function drawRadialGauge(svgEl, value, min, max, redline, unit) {
    if (!svgEl) return;
    const id = svgEl.id || 'g';
    const cx = 100;
    const cy = 92;
    const radius = 68;
    const startAng = -125;
    const endAng = 125;
    const span = endAng - startAng;
    const norm = clamp((Number(value) - min) / Math.max(1e-6, max - min), 0, 1);
    const valAng = startAng + norm * span;
    const isAlert = typeof redline === 'number' && value >= redline;
    const activeColor = isAlert ? '#ef4444' : norm > 0.78 ? '#f59e0b' : '#22d3ee';
    const bgArc = describeArc(cx, cy, radius, startAng, endAng);
    const valArc = norm > 0.004 ? describeArc(cx, cy, radius, startAng, valAng) : '';
    const displayVal = Number.isFinite(Number(value))
      ? (Math.abs(value) >= 100 || Number.isInteger(value) ? Math.round(value) : Number(value).toFixed(1))
      : '-';

    svgEl.innerHTML = `
      <defs>
        <linearGradient id="grad-${id}" x1="0%" y1="100%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#22d3ee" />
          <stop offset="100%" stop-color="${activeColor}" />
        </linearGradient>
      </defs>
      <path d="${bgArc}" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="9" stroke-linecap="round" />
      ${valArc ? `<path d="${valArc}" fill="none" stroke="url(#grad-${id})" stroke-width="9" stroke-linecap="round" />` : ''}
      <text x="${cx}" y="${cy + 14}" text-anchor="middle" fill="currentColor" font-size="22" font-weight="700">${displayVal}</text>
      <text x="${cx}" y="${cy + 32}" text-anchor="middle" fill="#64748b" font-size="11" font-weight="600">${unit || ''}</text>
    `;
  }

  function buildSmoothSvgPath(pts) {
    if (!pts || !pts.length) return { line: '', area: '' };
    if (pts.length === 1) {
      const p = pts[0];
      const line = `M ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
      return { line, area: `${line} L ${p.x.toFixed(1)} 33 L ${p.x.toFixed(1)} 33 Z` };
    }
    let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const mx = ((p0.x + p1.x) / 2).toFixed(1);
      const my = ((p0.y + p1.y) / 2).toFixed(1);
      if (i === 0) {
        line += ` Q ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} ${mx} ${my}`;
      } else {
        line += ` T ${mx} ${my}`;
      }
    }
    const last = pts[pts.length - 1];
    line += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
    const area = `${line} L ${last.x.toFixed(1)} 33 L ${pts[0].x.toFixed(1)} 33 Z`;
    return { line, area };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.lineTo(x + w - rr, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
    ctx.lineTo(x + w, y + h - rr);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
    ctx.lineTo(x + rr, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
    ctx.lineTo(x, y + rr);
    ctx.quadraticCurveTo(x, y, x + rr, y);
    ctx.closePath();
  }

  function traceSmoothPath(ctx, pts) {
    if (!pts.length) return;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    if (pts.length === 1) return;
    if (pts.length === 2) {
      ctx.lineTo(pts[1].x, pts[1].y);
      return;
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i];
      const p1 = pts[i + 1];
      const mx = (p0.x + p1.x) / 2;
      const my = (p0.y + p1.y) / 2;
      ctx.quadraticCurveTo(p0.x, p0.y, mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  function formatChartVal(v, info) {
    if (!Number.isFinite(v)) return '-';
    if (info && (info.unit === 'V' || info.unit === 'ms' || info.unit === 'g/s')) {
      return Math.abs(v) < 10 && info.id === 'o2Voltage' ? v.toFixed(2) : v.toFixed(2);
    }
    if (Math.abs(v) < 20 && !Number.isInteger(v)) return v.toFixed(1);
    return String(Math.round(v));
  }

  function getThemePalette() {
    const cs = typeof document !== 'undefined' && document.documentElement
      ? getComputedStyle(document.documentElement)
      : null;
    const isDark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
    return {
      isDark,
      panel: (cs && cs.getPropertyValue('--panel').trim()) || (isDark ? '#13161F' : '#FFFFFF'),
      panel2: (cs && cs.getPropertyValue('--panel2').trim()) || (isDark ? '#1A1E2A' : '#F1F3F6'),
      ink: (cs && cs.getPropertyValue('--ink').trim()) || (isDark ? '#F1F5F9' : '#0F172A'),
      mute: (cs && cs.getPropertyValue('--mute').trim()) || (isDark ? '#94A3B8' : '#64748B'),
      line: (cs && cs.getPropertyValue('--line').trim()) || (isDark ? '#232838' : '#E5E9F0'),
      acc: (cs && cs.getPropertyValue('--acc').trim()) || '#DC2626'
    };
  }

  function prepCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(320, Math.floor(rect.width || canvas.clientWidth || 720));
    const h = Math.max(240, Math.floor(rect.height || canvas.clientHeight || 380));
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function drawValuePill(ctx, text, color, x, y, palette) {
    ctx.font = '600 11px "Prompt", Consolas, sans-serif';
    const tw = ctx.measureText(text).width;
    const pw = tw + 14;
    const ph = 20;
    const px = x;
    const py = y - ph / 2;
    ctx.save();
    roundRectPath(ctx, px, py, pw, ph, 10);
    ctx.fillStyle = hexToRgba(color, palette.isDark ? 0.22 : 0.12);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = hexToRgba(color, 0.55);
    ctx.stroke();
    ctx.fillStyle = palette.isDark ? color : palette.ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + 7, y + 0.5);
    ctx.restore();
  }

  function drawHoverOverlay(ctx, slice, activeArr, pidColors, pidInfoMap, hoverIdx, xAtIdx, yByPid, plotBox, palette) {
    if (hoverIdx < 0 || hoverIdx >= slice.length) return;
    const sample = slice[hoverIdx];
    const hx = xAtIdx(hoverIdx);

    // Vertical guide line
    ctx.save();
    ctx.strokeStyle = hexToRgba(palette.ink, 0.35);
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(hx, plotBox.top);
    ctx.lineTo(hx, plotBox.bottom);
    ctx.stroke();
    ctx.restore();

    // Highlighted points
    activeArr.forEach((pid) => {
      const py = yByPid[pid];
      if (!Number.isFinite(py)) return;
      const color = pidColors[pid] || palette.acc;
      ctx.save();
      ctx.fillStyle = palette.panel;
      ctx.beginPath();
      ctx.arc(hx, py, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = color;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(hx, py, 2.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    });

    // Floating Glass Tooltip
    const rows = activeArr
      .map((pid) => {
        const info = pidInfoMap[pid];
        if (!info || sample[pid] === undefined) return null;
        return {
          pid,
          color: pidColors[pid] || palette.acc,
          name: info.nameTh,
          val: `${formatChartVal(Number(sample[pid]), info)} ${info.unit}`
        };
      })
      .filter(Boolean);

    if (!rows.length) return;

    const timeLabel = sample.timestamp
      ? new Date(sample.timestamp).toLocaleTimeString('th-TH', { hour12: false })
      : `#${hoverIdx + 1}`;

    ctx.save();
    ctx.font = '500 12px "Noto Sans Thai", sans-serif';
    let maxRowW = 140;
    rows.forEach((r) => {
      const w = ctx.measureText(r.name).width + ctx.measureText(r.val).width + 38;
      if (w > maxRowW) maxRowW = w;
    });
    const cardW = Math.min(275, maxRowW + 16);
    const cardH = 30 + rows.length * 20;
    const placeLeft = hx + cardW + 22 > plotBox.right;
    const tx = placeLeft ? Math.max(plotBox.left, hx - cardW - 14) : Math.min(plotBox.right - cardW, hx + 14);
    const ty = clamp(plotBox.top + 8, plotBox.top, Math.max(plotBox.top, plotBox.bottom - cardH - 6));

    // Shadow & glass backdrop
    ctx.shadowColor = palette.isDark ? 'rgba(0,0,0,0.55)' : 'rgba(15,23,42,0.12)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    roundRectPath(ctx, tx, ty, cardW, cardH, 12);
    ctx.fillStyle = palette.isDark ? 'rgba(19, 22, 31, 0.94)' : 'rgba(255, 255, 255, 0.95)';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = 1;
    ctx.strokeStyle = palette.line;
    ctx.stroke();

    // Header time
    ctx.fillStyle = palette.mute;
    ctx.font = '600 11px "Prompt", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(`เวลา ${timeLabel}`, tx + 12, ty + 14);

    // Rows
    rows.forEach((r, idx) => {
      const ry = ty + 32 + idx * 20;
      ctx.fillStyle = r.color;
      ctx.beginPath();
      ctx.arc(tx + 16, ry, 4, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = palette.mute;
      ctx.font = '400 11.5px "Noto Sans Thai", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(r.name, tx + 26, ry);

      ctx.fillStyle = palette.ink;
      ctx.font = '600 12px "Prompt", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(r.val, tx + cardW - 12, ry);
    });
    ctx.restore();
  }

  function drawTimeAxis(ctx, slice, padLeft, cw, yAxis, palette) {
    if (slice.length < 2) return;
    const tEnd = slice[slice.length - 1].timestamp || Date.now();
    const tickFractions = [0, 0.33, 0.66, 1];
    ctx.save();
    ctx.fillStyle = palette.mute;
    ctx.font = '11px "Prompt", monospace';
    ctx.textBaseline = 'top';
    tickFractions.forEach((frac, i) => {
      const idx = Math.min(slice.length - 1, Math.round(frac * (slice.length - 1)));
      const x = padLeft + frac * cw;
      const t = slice[idx].timestamp || tEnd;
      const diffSec = Math.max(0, Math.round((tEnd - t) / 1000));
      const label = i === tickFractions.length - 1 ? 'ตอนนี้' : `-${diffSec}s`;
      ctx.textAlign = i === 0 ? 'left' : (i === tickFractions.length - 1 ? 'right' : 'center');
      ctx.fillText(label, x, yAxis);
    });
    ctx.restore();
  }

  function drawLiveLineChart(canvas, history, activePids, pidColors, pidInfoMap, opts = {}) {
    if (!canvas) return;
    const { ctx, w, h } = prepCanvas(canvas);
    ctx.clearRect(0, 0, w, h);

    const palette = getThemePalette();
    const mode = opts.mode === 'split' ? 'split' : 'overlay';
    const windowSize = Number(opts.windowSize) || 120;
    const activeArr = Array.from(activePids || []);

    if (!activeArr.length) {
      ctx.fillStyle = palette.mute;
      ctx.font = '13.5px "Noto Sans Thai", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('กรุณาติ๊กเลือกเซนเซอร์ด้านบนอย่างน้อย 1 ตัวเพื่อแสดงกราฟ', w / 2, h / 2);
      return;
    }

    if (!history || history.length < 2) {
      ctx.fillStyle = palette.mute;
      ctx.font = '13.5px "Noto Sans Thai", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('กำลังรอข้อมูลค่าสด (ต่อสายจูน หรือเปิด "ทดลอง" ด้านบนเพื่อดูกราฟทันที)', w / 2, h / 2);
      return;
    }

    const slice = history.slice(-windowSize);
    const pad = { top: 20, right: 98, bottom: 32, left: 54 };
    const cw = Math.max(120, w - pad.left - pad.right);
    const boundsMap = opts.boundsMap || {};
    const getRange = (pid, info) => {
      const custom = boundsMap[pid];
      return custom && Number.isFinite(custom.max) ? custom : info;
    };
    const xAtIdx = (idx) => pad.left + (idx / Math.max(1, slice.length - 1)) * cw;

    const hoverIdx = (typeof opts.hoverX === 'number' && opts.hoverX >= pad.left - 8 && opts.hoverX <= pad.left + cw + 8)
      ? clamp(Math.round(((opts.hoverX - pad.left) / cw) * (slice.length - 1)), 0, slice.length - 1)
      : -1;

    if (mode === 'split') {
      const chTotal = Math.max(120, h - pad.top - pad.bottom);
      const gap = 10;
      const laneH = (chTotal - gap * Math.max(0, activeArr.length - 1)) / activeArr.length;
      const yByPid = {};

      activeArr.forEach((pid, laneIdx) => {
        const info = pidInfoMap[pid];
        if (!info) return;
        const color = pidColors[pid] || palette.acc;
        const laneTop = pad.top + laneIdx * (laneH + gap);
        const innerTop = laneTop + 20;
        const innerBottom = laneTop + laneH - 8;
        const innerH = Math.max(20, innerBottom - innerTop);

        // Lane subtle card container
        ctx.save();
        roundRectPath(ctx, pad.left, laneTop, cw, laneH, 10);
        ctx.fillStyle = hexToRgba(color, palette.isDark ? 0.05 : 0.035);
        ctx.fill();
        ctx.strokeStyle = palette.line;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Midline
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(pad.left + 8, innerTop + innerH / 2);
        ctx.lineTo(pad.left + cw - 8, innerTop + innerH / 2);
        ctx.stroke();
        ctx.restore();

        // Title & Min/Max Y labels
        ctx.save();
        ctx.fillStyle = color;
        ctx.font = '600 11.5px "Noto Sans Thai", sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(info.nameTh, pad.left + 10, laneTop + 11);

        ctx.fillStyle = palette.mute;
        ctx.font = '11px Consolas, ui-monospace, monospace';
        ctx.textAlign = 'right';
        const rng = getRange(pid, info);
        ctx.fillText(String(rng.max), pad.left - 8, innerTop + 5);
        ctx.fillText(String(rng.min), pad.left - 8, innerBottom - 2);
        ctx.restore();

        const pts = slice.map((pt, idx) => {
          const val = Number(pt[pid] ?? 0);
          const norm = clamp((val - rng.min) / Math.max(1e-6, rng.max - rng.min), 0, 1);
          return { x: xAtIdx(idx), y: innerBottom - norm * innerH, val };
        });

        // Soft vertical gradient area fill
        if (pts.length > 1) {
          const grad = ctx.createLinearGradient(0, innerTop, 0, innerBottom);
          grad.addColorStop(0, hexToRgba(color, palette.isDark ? 0.32 : 0.24));
          grad.addColorStop(1, hexToRgba(color, 0.01));
          ctx.save();
          traceSmoothPath(ctx, pts);
          ctx.lineTo(pts[pts.length - 1].x, innerBottom);
          ctx.lineTo(pts[0].x, innerBottom);
          ctx.closePath();
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.restore();
        }

        // Smooth stroke
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        traceSmoothPath(ctx, pts);
        ctx.stroke();
        ctx.restore();

        const last = pts[pts.length - 1];
        ctx.save();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(last.x, last.y, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        drawValuePill(ctx, `${formatChartVal(last.val, info)} ${info.unit}`, color, pad.left + cw + 8, laneTop + laneH / 2, palette);
        if (hoverIdx >= 0 && pts[hoverIdx]) {
          yByPid[pid] = pts[hoverIdx].y;
        }
      });

      drawTimeAxis(ctx, slice, pad.left, cw, pad.top + chTotal + 10, palette);
      if (hoverIdx >= 0) {
        drawHoverOverlay(ctx, slice, activeArr, pidColors, pidInfoMap, hoverIdx, xAtIdx, yByPid, {
          left: pad.left,
          right: pad.left + cw,
          top: pad.top,
          bottom: pad.top + chTotal
        }, palette);
      }
      return;
    }

    // OVERLAY MODE
    const ch = Math.max(140, h - pad.top - pad.bottom);

    ctx.save();
    ctx.strokeStyle = palette.line;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    for (let i = 0; i <= 4; i++) {
      const y = pad.top + (ch * i) / 4;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + cw, y);
      ctx.stroke();

      ctx.fillStyle = palette.mute;
      ctx.font = '11px "Prompt", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${100 - i * 25}%`, pad.left - 8, y);
    }
    ctx.restore();

    const pills = [];
    const yByPid = {};

    activeArr.forEach((pid, pidIdx) => {
      const info = pidInfoMap[pid];
      if (!info) return;
      const color = pidColors[pid] || palette.acc;
      const rng = getRange(pid, info);
      const pts = slice.map((pt, idx) => {
        const val = Number(pt[pid] ?? 0);
        const norm = clamp((val - rng.min) / Math.max(1e-6, rng.max - rng.min), 0, 1);
        return { x: xAtIdx(idx), y: pad.top + ch - norm * ch, val };
      });

      // Soft gradient area fill (stronger for top 3 channels, subtle for others)
      if (pts.length > 1) {
        const topAlpha = pidIdx < 2 ? (palette.isDark ? 0.25 : 0.18) : (palette.isDark ? 0.10 : 0.07);
        const areaGrad = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch);
        areaGrad.addColorStop(0, hexToRgba(color, topAlpha));
        areaGrad.addColorStop(1, hexToRgba(color, 0.0));
        ctx.save();
        traceSmoothPath(ctx, pts);
        ctx.lineTo(pts[pts.length - 1].x, pad.top + ch);
        ctx.lineTo(pts[0].x, pad.top + ch);
        ctx.closePath();
        ctx.fillStyle = areaGrad;
        ctx.fill();
        ctx.restore();
      }

      // Smooth stroke
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      traceSmoothPath(ctx, pts);
      ctx.stroke();
      ctx.restore();

      // End halo dot
      const last = pts[pts.length - 1];
      ctx.save();
      ctx.fillStyle = hexToRgba(color, 0.28);
      ctx.beginPath();
      ctx.arc(last.x, last.y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(last.x, last.y, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      pills.push({
        y: last.y,
        color,
        text: `${formatChartVal(last.val, info)} ${info.unit}`
      });

      if (hoverIdx >= 0 && pts[hoverIdx]) {
        yByPid[pid] = pts[hoverIdx].y;
      }
    });

    // Collision-free vertical pill spacing on right gutter
    pills.sort((a, b) => a.y - b.y);
    const minGap = 23;
    for (let i = 0; i < pills.length; i++) {
      pills[i].y = clamp(pills[i].y, pad.top + 10, pad.top + ch - 10);
      if (i > 0 && pills[i].y - pills[i - 1].y < minGap) {
        pills[i].y = pills[i - 1].y + minGap;
      }
    }
    for (let i = pills.length - 1; i >= 0; i--) {
      if (i === pills.length - 1) {
        pills[i].y = Math.min(pills[i].y, pad.top + ch - 8);
      } else if (pills[i + 1].y - pills[i].y < minGap) {
        pills[i].y = Math.max(pad.top + 8, pills[i + 1].y - minGap);
      }
    }
    pills.forEach((p) => {
      drawValuePill(ctx, p.text, p.color, pad.left + cw + 8, p.y, palette);
    });

    drawTimeAxis(ctx, slice, pad.left, cw, pad.top + ch + 10, palette);

    if (hoverIdx >= 0) {
      drawHoverOverlay(ctx, slice, activeArr, pidColors, pidInfoMap, hoverIdx, xAtIdx, yByPid, {
        left: pad.left,
        right: pad.left + cw,
        top: pad.top,
        bottom: pad.top + ch
      }, palette);
    }
  }

  function attachChartInteraction(canvas, onHoverChange) {
    if (!canvas || canvas._chartBound) return;
    canvas._chartBound = true;

    const handleMove = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      onHoverChange(clientX - rect.left);
    };

    canvas.addEventListener('mousemove', (e) => handleMove(e.clientX));
    canvas.addEventListener('mouseleave', () => onHoverChange(null));
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches[0]) handleMove(e.touches[0].clientX);
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches[0]) handleMove(e.touches[0].clientX);
    }, { passive: true });
    canvas.addEventListener('touchend', () => onHoverChange(null));
  }

  function drawHudWaveform(canvas, history, options = {}) {
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, Math.round(rect.width || canvas.clientWidth || 640));
    const h = Math.max(96, Math.round(rect.height || canvas.clientHeight || 130));
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const isDay = Boolean(options.isDayTheme);
    const gridCol = isDay ? 'rgba(15, 23, 42, 0.09)' : 'rgba(148, 163, 184, 0.14)';
    const textCol = isDay ? '#64748B' : '#94A3B8';
    const rpmColor = options.rpmColor || '#ef4444';
    const pad = { left: 8, right: 8, top: 8, bottom: 10 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    // Horizontal 25% / 50% / 75% grid lines
    ctx.lineWidth = 1;
    ctx.strokeStyle = gridCol;
    [0.25, 0.5, 0.75].forEach((f) => {
      const y = pad.top + ch * f;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + cw, y);
      ctx.stroke();
    });

    const rows = Array.isArray(history) ? history.slice(-80) : [];
    if (rows.length < 2) {
      ctx.fillStyle = textCol;
      ctx.font = '500 12px "Noto Sans Thai", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('รอข้อมูลค่าสดสำหรับกราฟ...', w / 2, h / 2 + 4);
      return;
    }

    const maxRpm = Math.max(4000, Number(options.maxRpm) || 11500);
    const seriesList = [
      { key: 'o2Voltage', min: 0, max: 1.0, color: '#22d3ee', width: 1.8, fill: false },
      { key: 'throttle', min: 0, max: 100, color: '#eab308', width: 2.0, fill: false },
      { key: 'rpm', min: 0, max: maxRpm, color: rpmColor, width: 2.6, fill: true }
    ];

    const stepX = cw / Math.max(1, rows.length - 1);

    seriesList.forEach((s) => {
      const pts = [];
      for (let i = 0; i < rows.length; i++) {
        const raw = Number(rows[i][s.key]);
        if (!Number.isFinite(raw)) continue;
        const norm = clamp((raw - s.min) / (s.max - s.min), 0, 1);
        pts.push({
          x: pad.left + i * stepX,
          y: pad.top + ch - norm * ch
        });
      }
      if (pts.length < 2) return;

      if (s.fill) {
        const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch);
        grad.addColorStop(0, hexToRgba(s.color, isDay ? 0.24 : 0.30));
        grad.addColorStop(1, hexToRgba(s.color, 0.0));
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[pts.length - 1].x, pad.top + ch);
        ctx.lineTo(pts[0].x, pad.top + ch);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();

      const last = pts[pts.length - 1];
      ctx.beginPath();
      ctx.arc(last.x, last.y, 3.4, 0, Math.PI * 2);
      ctx.fillStyle = s.color;
      ctx.fill();
    });
  }

  root.ChartsUI = {
    drawRadialGauge,
    drawLiveLineChart,
    drawHudWaveform,
    attachChartInteraction,
    buildSmoothSvgPath
  };
}(typeof self !== 'undefined' ? self : this));
