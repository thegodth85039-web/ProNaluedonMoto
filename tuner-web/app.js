(function () {
  'use strict';

  const Xdf = window.TunerXdf;
  const Bin = window.TunerBin;

  const RECENT_XDF_KEY = 'tuner_web_recent_xdf_v1';
  const THEME_KEY = 'tuner_web_theme_v1';

  const state = {
    binName: '',
    origBinBytes: null,
    editBinBytes: null,

    xdfName: '',
    xdfDef: null,

    treeMode: 'type', // 'type' | 'category'
    filterText: '',
    selectedNodeId: null,
    collapsedGroups: new Set(),
    showRawInCells: false,

    windows: [], // { winId, itemId, item, el, z, minimized, maximized, selectedCells: Set('r,c'), anchor: [r,c], tableView }
    activeWinId: null,
    nextZ: 20,
    cascadeIdx: 0,
    draggingWin: null,
    selectingCells: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toastEl');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function showAlert(msg, { isWarn = false, onDetails = null } = {}) {
    const strip = $('globalAlertStrip');
    const txt = $('globalAlertText');
    const detBtn = $('alertDetailsBtn');
    if (!strip || !txt) return;
    strip.classList.remove('hidden');
    strip.classList.toggle('is-warn', Boolean(isWarn));
    txt.textContent = msg;
    if (detBtn) {
      detBtn.classList.toggle('hidden', !onDetails);
      detBtn.onclick = onDetails || null;
    }
  }

  function hideAlert() {
    if ($('globalAlertStrip')) $('globalAlertStrip').classList.add('hidden');
  }

  function openInfoModal(title, htmlContent) {
    if ($('infoModalTitle')) $('infoModalTitle').textContent = title;
    if ($('infoModalBody')) $('infoModalBody').innerHTML = htmlContent;
    if ($('infoModalBackdrop')) $('infoModalBackdrop').classList.remove('hidden');
  }

  function closeInfoModal() {
    if ($('infoModalBackdrop')) $('infoModalBackdrop').classList.add('hidden');
  }

  function recordRecentXdf(name, report) {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_XDF_KEY) || '[]');
      const filtered = list.filter((it) => it && it.name !== name);
      filtered.unshift({
        name,
        tables: report && report.counts ? report.counts.XDFTABLE : 0,
        flags: report && report.counts ? report.counts.XDFFLAG : 0,
        openedAt: new Date().toLocaleString('th-TH')
      });
      localStorage.setItem(RECENT_XDF_KEY, JSON.stringify(filtered.slice(0, 10)));
    } catch (_) {}
  }

  function getRecentXdfs() {
    try {
      const list = JSON.parse(localStorage.getItem(RECENT_XDF_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  // TunerPro heatmap palette: Low = cyan/teal (#7de2ec) -> Mid = white (#ffffff) -> High = pink/red (#e77482)
  function valueToHeatmapCss(val, min, max) {
    const span = max - min;
    const t = span > 1e-12 ? Math.max(0, Math.min(1, (val - min) / span)) : 0.5;
    let r;
    let g;
    let b;
    if (t <= 0.5) {
      const u = t * 2;
      r = Math.round(125 + (255 - 125) * u);
      g = Math.round(226 + (255 - 226) * u);
      b = Math.round(236 + (255 - 236) * u);
    } else {
      const u = (t - 0.5) * 2;
      r = Math.round(255 + (232 - 255) * u);
      g = Math.round(255 + (112 - 255) * u);
      b = Math.round(255 + (126 - 255) * u);
    }
    return `rgb(${r}, ${g}, ${b})`;
  }

  function updateTitleAndWelcome() {
    const binLabel = state.binName || 'ยังไม่ได้เปิดไฟล์ .bin';
    const xdfLabel = state.xdfName || 'ยังไม่ได้เปิดไฟล์ .xdf';
    const titleStr = `${binLabel} | XDF File - ${xdfLabel}`;
    if ($('appWindowTitle')) $('appWindowTitle').textContent = titleStr;
    document.title = titleStr;

    const hasBin = Boolean(state.editBinBytes && state.editBinBytes.length);
    const hasXdf = Boolean(state.xdfDef && state.xdfDef.ok);

    if ($('slotBin')) $('slotBin').classList.toggle('loaded', hasBin);
    if ($('slotBinBadge')) $('slotBinBadge').textContent = hasBin ? 'เปิดแล้ว' : 'ยังไม่เปิด';
    if ($('slotBinMeta')) {
      $('slotBinMeta').textContent = hasBin
        ? `${state.binName} (${(state.editBinBytes.length / 1024).toFixed(1)} KB • ${state.editBinBytes.length.toLocaleString()} ไบต์)`
        : 'เลือกไฟล์ .bin หรือลากมาวางบนหน้านี้';
    }

    if ($('slotXdf')) $('slotXdf').classList.toggle('loaded', hasXdf);
    if ($('slotXdfBadge')) $('slotXdfBadge').textContent = hasXdf ? 'เปิดแล้ว' : 'ยังไม่เปิด';
    if ($('slotXdfMeta')) {
      $('slotXdfMeta').textContent = hasXdf
        ? `${state.xdfName} (Tables: ${state.xdfDef.tables.length}, Flags: ${state.xdfDef.flags.length}, Constants: ${state.xdfDef.constants.length})`
        : 'รองรับเฉพาะไฟล์ .xdf XML ปกติ (ไม่เข้ารหัส)';
    }

    if ($('mdiWelcome')) {
      $('mdiWelcome').classList.toggle('hidden', state.windows.length > 0);
    }

    if ($('globalStatusText')) {
      const parts = ['ออฟไลน์ 100%'];
      if (hasBin) parts.push(`BIN: ${(state.editBinBytes.length / 1024).toFixed(1)} KB`);
      if (hasXdf) {
        const bo = state.xdfDef.header.baseOffset;
        parts.push(`BASEOFFSET: ${bo.subtract ? '-' : '+'}${Bin.toHex(bo.offset)}`);
      }
      parts.push(`หน้าต่างที่เปิด: ${state.windows.length}`);
      $('globalStatusText').textContent = parts.join(' • ');
    }
  }

  function getAllItems() {
    if (!state.xdfDef || !state.xdfDef.ok) return [];
    return [
      ...state.xdfDef.flags,
      ...state.xdfDef.tables,
      ...state.xdfDef.constants,
      ...state.xdfDef.functions,
      ...state.xdfDef.patches
    ];
  }

  function getItemById(id) {
    return getAllItems().find((it) => it.id === id) || null;
  }

  function renderParamTree() {
    const container = $('paramTreeContainer');
    const badge = $('paramTotalBadge');
    const catOpt = $('catModeOption');
    if (!container) return;

    if (!state.xdfDef || !state.xdfDef.ok) {
      if (badge) badge.textContent = '0';
      if (catOpt) {
        catOpt.disabled = true;
        catOpt.textContent = 'Category (ไม่มีใน XDF)';
      }
      container.innerHTML = '<div class="tree-empty">เปิดไฟล์ <b>.xdf</b> (XML ปกติ) เพื่อแสดงโครงสร้างพารามิเตอร์</div>';
      return;
    }

    const cats = state.xdfDef.header.categories || [];
    if (catOpt) {
      catOpt.disabled = cats.length === 0;
      catOpt.textContent = cats.length > 0 ? `Category (${cats.length} หมวด)` : 'Category (ไม่มีใน XDF)';
      if (cats.length === 0 && state.treeMode === 'category') {
        state.treeMode = 'type';
        if ($('treeViewModeSelect')) $('treeViewModeSelect').value = 'type';
      }
    }

    const q = state.filterText.trim().toLowerCase();
    const matchFilter = (it) => {
      if (!q) return true;
      return `${it.title || ''} ${it.description || ''}`.toLowerCase().includes(q);
    };

    const groups = [];
    if (state.treeMode === 'category' && cats.length > 0) {
      const byCat = new Map();
      cats.forEach((c) => byCat.set(c.name, []));
      byCat.set('ไม่มีหมวดหมู่', []);
      getAllItems().filter(matchFilter).forEach((it) => {
        if (it.categories && it.categories.length) {
          it.categories.forEach((cn) => {
            if (!byCat.has(cn)) byCat.set(cn, []);
            byCat.get(cn).push(it);
          });
        } else {
          byCat.get('ไม่มีหมวดหมู่').push(it);
        }
      });
      byCat.forEach((items, name) => {
        if (items.length) groups.push({ key: `cat:${name}`, label: name, icon: '📁', items });
      });
    } else {
      const addTypeGroup = (key, label, icon, arr) => {
        const filtered = arr.filter(matchFilter);
        if (arr.length > 0 || !q) {
          if (filtered.length > 0) groups.push({ key, label, icon, items: filtered });
        }
      };
      addTypeGroup('type:flags', 'Flags', '⚑', state.xdfDef.flags);
      addTypeGroup('type:tables', 'Tables', '▦', state.xdfDef.tables);
      addTypeGroup('type:constants', 'Constants', '◆', state.xdfDef.constants);
      addTypeGroup('type:functions', 'Functions', 'ƒ', state.xdfDef.functions);
      addTypeGroup('type:patches', 'Patches', '🩹', state.xdfDef.patches);
    }

    const totalShown = groups.reduce((acc, g) => acc + g.items.length, 0);
    if (badge) badge.textContent = String(totalShown);

    if (!groups.length) {
      container.innerHTML = '<div class="tree-empty">ไม่พบพารามิเตอร์ที่ตรงกับคำค้นหา</div>';
      return;
    }

    const iconForKind = (kind) => {
      if (kind === 'flag') return '<span class="ico-flag">⚑</span>';
      if (kind === 'table') return '<span class="ico-table">▦</span>';
      if (kind === 'constant') return '<span class="ico-const">◆</span>';
      if (kind === 'function') return '<span class="ico-fn">ƒ</span>';
      return '<span class="ico-patch">🩹</span>';
    };

    container.innerHTML = groups.map((g) => {
      const isCol = !q && state.collapsedGroups.has(g.key);
      const nodesHtml = g.items.map((it) => {
        const dim = it.kind === 'table' ? `${it.rows}×${it.cols}` : (it.kind === 'flag' ? 'BIT' : '1×1');
        const selCls = state.selectedNodeId === it.id ? ' selected' : '';
        return `
          <div class="tree-node${selCls}" data-item-id="${esc(it.id)}" role="treeitem" tabindex="0" title="${esc(it.title)}">
            ${iconForKind(it.kind)}
            <span class="tree-node-title">${esc(it.title)}</span>
            <span class="tree-node-dim mono">${esc(dim)}</span>
          </div>
        `;
      }).join('');
      return `
        <div class="tree-group${isCol ? ' collapsed' : ''}" data-group-key="${esc(g.key)}">
          <button type="button" class="tree-group-head" data-toggle-group="${esc(g.key)}">
            <span class="tree-caret">${isCol ? '▸' : '▾'}</span>
            <span>${esc(g.icon)} ${esc(g.label)}</span>
            <span class="tree-group-count">(${g.items.length})</span>
          </button>
          <div class="tree-group-list">${nodesHtml}</div>
        </div>
      `;
    }).join('');
  }

  // ---------- MDI Window Management ----------
  function focusWindow(winId) {
    state.activeWinId = winId;
    state.windows.forEach((w) => {
      const isAct = w.winId === winId;
      if (isAct) {
        w.minimized = false;
        w.z = ++state.nextZ;
        w.el.style.zIndex = String(w.z);
        w.el.classList.remove('minimized');
      }
      w.el.classList.toggle('active', isAct);
    });
    renderTaskbar();
  }

  function closeWindow(winId) {
    const idx = state.windows.findIndex((w) => w.winId === winId);
    if (idx < 0) return;
    const [removed] = state.windows.splice(idx, 1);
    if (removed && removed.el && removed.el.parentNode) {
      removed.el.parentNode.removeChild(removed.el);
    }
    if (state.activeWinId === winId) {
      const top = state.windows.slice().sort((a, b) => b.z - a.z)[0];
      state.activeWinId = top ? top.winId : null;
      if (top) top.el.classList.add('active');
    }
    renderTaskbar();
    updateTitleAndWelcome();
  }

  function closeAllWindows() {
    state.windows.forEach((w) => {
      if (w.el && w.el.parentNode) w.el.parentNode.removeChild(w.el);
    });
    state.windows = [];
    state.activeWinId = null;
    renderTaskbar();
    updateTitleAndWelcome();
  }

  function renderTaskbar() {
    const wrap = $('mdiTaskbarTabs');
    if (!wrap) return;
    wrap.innerHTML = state.windows.map((w) => {
      const act = w.winId === state.activeWinId && !w.minimized ? ' active' : '';
      return `<button type="button" class="taskbar-tab${act}" data-tb-win="${esc(w.winId)}" title="${esc(w.item.title)}">${w.minimized ? '[_] ' : ''}${esc(w.item.title)}</button>`;
    }).join('');
    updateTitleAndWelcome();
  }

  function updateWinFooter(winObj) {
    const foot = winObj.el.querySelector('.mdi-win-foot');
    if (!foot || !winObj.tableView || !winObj.tableView.ok) return;
    const tv = winObj.tableView;
    const selList = Array.from(winObj.selectedCells);
    let cellDetail = `สมการ: ${tv.equation} • ช่วงค่า: ${tv.min.toFixed(tv.decimalPl)} .. ${tv.max.toFixed(tv.decimalPl)} ${tv.units}`;
    if (selList.length > 0) {
      const [r, c] = selList[selList.length - 1].split(',').map(Number);
      const off = tv.offsets[r][c];
      const raw = tv.rawValues[r][c];
      const fmt = tv.formattedValues[r][c];
      cellDetail = `[R${r + 1}, C${c + 1}] Offset ${Bin.toHex(off)} • Raw: ${raw} (${Bin.toHex(raw >>> 0, tv.dataType.byteSize * 2)}) • ค่าจริง: ${fmt} ${tv.units}`;
    }
    foot.innerHTML = `<span class="mono">${esc(cellDetail)}</span><span class="mono">เลือก ${selList.length} ช่อง</span>`;
  }

  function renderWindowContent(winObj) {
    const body = winObj.el.querySelector('.mdi-win-body');
    const foot = winObj.el.querySelector('.mdi-win-foot');
    const toolbar = winObj.el.querySelector('.mdi-win-toolbar');
    const item = winObj.item;

    if (!state.editBinBytes || !state.editBinBytes.length) {
      if (toolbar) toolbar.classList.add('hidden');
      body.innerHTML = '<div class="err-box">ยังไม่ได้เปิดไฟล์ .bin — กรุณากด "📂 เปิด .bin" ด้านบนเพื่ออ่านค่าจากไฟล์จริง</div>';
      if (foot) foot.textContent = 'รอไฟล์ .bin';
      return;
    }

    if (item.kind === 'flag') {
      if (toolbar) toolbar.classList.add('hidden');
      const res = Bin.readFlag(state.editBinBytes, item, state.xdfDef);
      if (!res.ok) {
        body.innerHTML = `<div class="err-box">❌ ${esc(res.error)}</div>`;
        if (foot) foot.textContent = 'เกิดข้อผิดพลาดในการอ่านแฟลก';
        return;
      }
      body.innerHTML = `
        <div class="scalar-panel">
          <div class="scalar-big-card">
            <div>
              <div style="font-size:12px; color:var(--muted);">สถานะแฟลก (XDFFLAG)</div>
              <strong style="font-size:15px;">${esc(item.title)}</strong>
            </div>
            <span class="flag-pill ${res.isSet ? 'on' : 'off'}">${res.isSet ? 'เปิด (ON / SET)' : 'ปิด (OFF / CLEAR)'}</span>
          </div>
          <div class="meta-grid">
            <div class="meta-cell"><span>ตำแหน่ง Address จริง</span><strong class="mono">${esc(Bin.toHex(res.effectiveAddr))}</strong></div>
            <div class="meta-cell"><span>Bit Mask</span><strong class="mono">${esc(res.maskHex)}</strong></div>
            <div class="meta-cell"><span>ค่า Raw ในไฟล์ .bin</span><strong class="mono">${esc(res.rawHex)} (${res.raw})</strong></div>
            <div class="meta-cell"><span>ขนาดข้อมูล</span><strong class="mono">${res.byteSize * 8} บิต</strong></div>
          </div>
          ${item.description ? `<div class="meta-cell"><span>คำอธิบาย</span><div>${esc(item.description)}</div></div>` : ''}
        </div>
      `;
      if (foot) foot.innerHTML = `<span class="mono">Address ${esc(Bin.toHex(res.effectiveAddr))} • Mask ${esc(res.maskHex)}</span><span>เฟส 1: อ่านอย่างเดียว</span>`;
      return;
    }

    if (item.kind === 'constant') {
      if (toolbar) toolbar.classList.add('hidden');
      const res = Bin.readConstant(state.editBinBytes, item, state.xdfDef);
      if (!res.ok) {
        body.innerHTML = `<div class="err-box">❌ ${esc(res.error)}</div>`;
        if (foot) foot.textContent = 'เกิดข้อผิดพลาดในการอ่านค่าคงที่';
        return;
      }
      body.innerHTML = `
        <div class="scalar-panel">
          <div class="scalar-big-card">
            <div>
              <div style="font-size:12px; color:var(--muted);">ค่าเดี่ยว (XDFCONSTANT)</div>
              <strong style="font-size:15px;">${esc(item.title)}</strong>
            </div>
            <div class="scalar-big-val mono">${esc(res.formatted)} <span style="font-size:14px; font-weight:600; color:var(--muted);">${esc(res.units)}</span></div>
          </div>
          <div class="meta-grid">
            <div class="meta-cell"><span>ตำแหน่ง Address จริง</span><strong class="mono">${esc(Bin.toHex(res.effectiveAddr))}</strong></div>
            <div class="meta-cell"><span>ค่าดิบ (Raw)</span><strong class="mono">${res.raw} (${esc(res.rawHex)})</strong></div>
            <div class="meta-cell"><span>ชนิดข้อมูล</span><strong class="mono">${res.dataType.bits}-bit ${res.dataType.signed ? 'Signed' : 'Unsigned'} ${item.embedded.lsbFirst ? 'LSB' : 'MSB'}</strong></div>
            <div class="meta-cell"><span>สมการแปลงค่า</span><strong class="mono">${esc(res.equation)}</strong></div>
          </div>
          ${item.description ? `<div class="meta-cell"><span>คำอธิบาย</span><div>${esc(item.description)}</div></div>` : ''}
        </div>
      `;
      if (foot) foot.innerHTML = `<span class="mono">Address ${esc(Bin.toHex(res.effectiveAddr))} • Raw ${res.raw}</span><span>เฟส 1: อ่านอย่างเดียว</span>`;
      return;
    }

    if (item.kind === 'table') {
      const tv = Bin.readTable(state.editBinBytes, item, state.xdfDef);
      winObj.tableView = tv;
      if (!tv.ok) {
        if (toolbar) toolbar.classList.add('hidden');
        body.innerHTML = `<div class="err-box">❌ ${esc(tv.error)}</div>`;
        if (foot) foot.textContent = 'อ่านตารางไม่สำเร็จ';
        return;
      }

      // Single-value 1x1 table -> render clean scalar panel (do not force into a grid)
      if (tv.isScalar) {
        if (toolbar) toolbar.classList.add('hidden');
        const raw = tv.rawValues[0][0];
        const rawHex = Bin.toHex(raw >>> 0, tv.dataType.byteSize * 2);
        body.innerHTML = `
          <div class="scalar-panel">
            <div class="scalar-big-card">
              <div>
                <div style="font-size:12px; color:var(--muted);">พารามิเตอร์ค่าเดี่ยว (1×1)</div>
                <strong style="font-size:15px;">${esc(item.title)}</strong>
              </div>
              <div class="scalar-big-val mono">${esc(tv.formattedValues[0][0])} <span style="font-size:14px; font-weight:600; color:var(--muted);">${esc(tv.units)}</span></div>
            </div>
            <div class="meta-grid">
              <div class="meta-cell"><span>ตำแหน่ง Address จริง</span><strong class="mono">${esc(Bin.toHex(tv.effectiveBase))}</strong></div>
              <div class="meta-cell"><span>ค่าดิบ (Raw)</span><strong class="mono">${raw} (${esc(rawHex)})</strong></div>
              <div class="meta-cell"><span>ชนิดข้อมูล</span><strong class="mono">${tv.dataType.bits}-bit ${tv.dataType.signed ? 'Signed' : 'Unsigned'} ${item.zAxis.embedded.lsbFirst ? 'LSB' : 'MSB'}</strong></div>
              <div class="meta-cell"><span>สมการ</span><strong class="mono">${esc(tv.equation)}</strong></div>
            </div>
            ${item.description ? `<div class="meta-cell"><span>คำอธิบาย</span><div>${esc(item.description)}</div></div>` : ''}
          </div>
        `;
        if (foot) foot.innerHTML = `<span class="mono">Address ${esc(Bin.toHex(tv.effectiveBase))} • Raw ${raw} (${esc(rawHex)})</span><span>1×1 Scalar</span>`;
        return;
      }

      if (toolbar) toolbar.classList.remove('hidden');
      const warnHtml = tv.axisWarnings.length
        ? `<div class="err-box" style="margin:6px 8px; padding:6px 10px; font-size:11.5px;">⚠️ ${esc(tv.axisWarnings.join(' | '))}</div>`
        : '';

      const cornerLbl = `${tv.yAxis.units || 'Y'} \\ ${tv.xAxis.units || 'X'}`;
      let html = `${warnHtml}<table class="tp-table"><thead><tr><th class="tp-corner" data-sel-all="1" title="คลิกเพื่อเลือกทั้งตาราง">${esc(cornerLbl)}</th>`;
      for (let c = 0; c < tv.cols; c++) {
        html += `<th data-sel-col="${c}" title="คลิกเพื่อเลือกทั้งคอลัมน์">${esc(tv.xAxis.labels[c])}</th>`;
      }
      html += '</tr></thead><tbody>';
      for (let r = 0; r < tv.rows; r++) {
        html += `<tr><th data-sel-row="${r}" title="คลิกเพื่อเลือกทั้งแถว">${esc(tv.yAxis.labels[r])}</th>`;
        for (let c = 0; c < tv.cols; c++) {
          const val = tv.physValues[r][c];
          const bg = valueToHeatmapCss(val, tv.min, tv.max);
          const key = `${r},${c}`;
          const sel = winObj.selectedCells.has(key) ? ' selected' : '';
          const rawSub = state.showRawInCells ? `<span class="tp-raw-sub">raw:${tv.rawValues[r][c]}</span>` : '';
          html += `<td class="${sel}" style="background:${bg};" data-r="${r}" data-c="${c}">${esc(tv.formattedValues[r][c])}${rawSub}</td>`;
        }
        html += '</tr>';
      }
      html += '</tbody></table>';
      body.innerHTML = html;
      updateWinFooter(winObj);
      return;
    }

    // Function / Patch summary view
    if (toolbar) toolbar.classList.add('hidden');
    body.innerHTML = `
      <div class="scalar-panel">
        <div class="meta-cell">
          <span>ประเภทพารามิเตอร์</span>
          <strong>${esc(item.kind.toUpperCase())} — ${esc(item.title)}</strong>
        </div>
        ${item.description ? `<div class="meta-cell"><span>คำอธิบาย</span><div>${esc(item.description)}</div></div>` : ''}
        ${item.entries ? `<pre class="modal-pre mono">${esc(JSON.stringify(item.entries, null, 2))}</pre>` : ''}
      </div>
    `;
    if (foot) foot.textContent = `${item.kind.toUpperCase()} (โหมดอ่านข้อมูล)`;
  }

  function applySelectionVisuals(winObj) {
    winObj.el.querySelectorAll('td[data-r][data-c]').forEach((td) => {
      const k = `${td.dataset.r},${td.dataset.c}`;
      td.classList.toggle('selected', winObj.selectedCells.has(k));
    });
    updateWinFooter(winObj);
  }

  function selectRange(winObj, r1, c1, r2, c2, additive) {
    if (!additive) winObj.selectedCells.clear();
    const rMin = Math.min(r1, r2);
    const rMax = Math.max(r1, r2);
    const cMin = Math.min(c1, c2);
    const cMax = Math.max(c1, c2);
    for (let r = rMin; r <= rMax; r++) {
      for (let c = cMin; c <= cMax; c++) {
        winObj.selectedCells.add(`${r},${c}`);
      }
    }
    applySelectionVisuals(winObj);
  }

  function downloadCsvForWindow(winObj) {
    if (!winObj || !winObj.tableView || !winObj.tableView.ok) {
      showToast('หน้าต่างนี้ไม่ใช่ตารางที่ส่งออก CSV ได้');
      return;
    }
    const csv = Bin.exportTableToCsv(winObj.tableView);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = String(winObj.item.title || 'table').replace(/[\\/:*?"<>|]/g, '_');
    a.href = url;
    a.download = `${safeName}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`ส่งออก CSV สำเร็จ: ${safeName}.csv`);
  }

  function openParameterWindow(itemId) {
    const item = getItemById(itemId);
    if (!item) return;

    const existing = state.windows.find((w) => w.itemId === itemId);
    if (existing) {
      focusWindow(existing.winId);
      return;
    }

    const winId = `win_${Date.now()}_${Math.random().toString(16).slice(2, 6)}`;
    const el = document.createElement('section');
    el.className = 'mdi-win';
    el.dataset.winId = winId;

    const canvas = $('mdiCanvas');
    const cw = canvas ? canvas.clientWidth : 900;
    const ch = canvas ? canvas.clientHeight : 600;
    const isBigTable = item.kind === 'table' && !item.isScalarLike;
    const w = isBigTable ? Math.min(820, Math.max(460, cw - 60)) : 460;
    const h = isBigTable ? Math.min(520, Math.max(320, ch - 60)) : 310;
    const offsetStep = (state.cascadeIdx++ % 8) * 26;
    el.style.left = `${14 + offsetStep}px`;
    el.style.top = `${14 + offsetStep}px`;
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;

    el.innerHTML = `
      <div class="mdi-win-head">
        <span class="mdi-win-title">${esc(item.title)}</span>
        <div class="mdi-win-btns">
          <button type="button" class="mdi-win-btn" data-wact="min" title="ย่อหน้าต่าง">_</button>
          <button type="button" class="mdi-win-btn" data-wact="max" title="ขยายเต็มพื้นที่">□</button>
          <button type="button" class="mdi-win-btn close" data-wact="close" title="ปิดหน้าต่าง">✕</button>
        </div>
      </div>
      <div class="mdi-win-toolbar">
        <button type="button" class="tb-btn sm" disabled title="พร้อมใช้งานในเฟส 2">💾 บันทึก</button>
        <button type="button" class="tb-btn sm" disabled title="พร้อมใช้งานในเฟส 2">↩ Undo</button>
        <button type="button" class="tb-btn sm" disabled title="พร้อมใช้งานในเฟส 2">↪ Redo</button>
        <span style="color:var(--border);">|</span>
        <span style="font-size:11.5px; color:var(--muted);">ฟังก์ชัน:</span>
        <select disabled title="พร้อมใช้งานในเฟส 2">
          <option>ชดเชย (+/-)</option>
          <option>คูณ (%)</option>
          <option>ตั้งค่า (=)</option>
        </select>
        <input type="text" value="0" style="width:52px;" disabled title="พร้อมใช้งานในเฟส 2" />
        <button type="button" class="tb-btn sm" disabled title="พร้อมใช้งานในเฟส 2">ทำงาน (เฟส 2)</button>
        <span style="margin-left:auto;"></span>
        <button type="button" class="tb-btn sm" data-wact="csv" title="ส่งออกค่าตารางเป็นไฟล์ CSV เพื่อเทียบกับ TunerPro">📄 ส่งออก CSV</button>
        <button type="button" class="tb-btn sm" data-wact="f2" title="ดูข้อมูล XDF ของพารามิเตอร์ (F2)">F2</button>
      </div>
      <div class="mdi-win-body"></div>
      <div class="mdi-win-foot"></div>
    `;

    const winObj = {
      winId,
      itemId,
      item,
      el,
      z: ++state.nextZ,
      minimized: false,
      maximized: false,
      selectedCells: new Set(),
      anchor: null,
      tableView: null
    };

    el.addEventListener('mousedown', () => focusWindow(winId));

    const head = el.querySelector('.mdi-win-head');
    head.addEventListener('mousedown', (e) => {
      if (e.target.closest('button') || winObj.maximized) return;
      state.draggingWin = {
        winObj,
        startX: e.clientX,
        startY: e.clientY,
        origLeft: parseFloat(el.style.left) || 0,
        origTop: parseFloat(el.style.top) || 0
      };
    });
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      winObj.maximized = !winObj.maximized;
      el.classList.toggle('maximized', winObj.maximized);
    });

    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-wact]');
      if (!btn) return;
      const act = btn.dataset.wact;
      if (act === 'close') closeWindow(winId);
      else if (act === 'min') {
        winObj.minimized = true;
        el.classList.add('minimized');
        renderTaskbar();
      } else if (act === 'max') {
        winObj.maximized = !winObj.maximized;
        el.classList.toggle('maximized', winObj.maximized);
      } else if (act === 'csv') {
        downloadCsvForWindow(winObj);
      } else if (act === 'f2') {
        showParameterInspectorModal(item);
      }
    });

    // Cell / Row / Col selection inside table body
    const body = el.querySelector('.mdi-win-body');
    body.addEventListener('mousedown', (e) => {
      if (!winObj.tableView || !winObj.tableView.ok) return;
      const tv = winObj.tableView;
      const allTh = e.target.closest('th[data-sel-all]');
      if (allTh) {
        selectRange(winObj, 0, 0, tv.rows - 1, tv.cols - 1, false);
        return;
      }
      const colTh = e.target.closest('th[data-sel-col]');
      if (colTh) {
        const c = Number(colTh.dataset.selCol);
        selectRange(winObj, 0, c, tv.rows - 1, c, e.ctrlKey || e.metaKey);
        return;
      }
      const rowTh = e.target.closest('th[data-sel-row]');
      if (rowTh) {
        const r = Number(rowTh.dataset.selRow);
        selectRange(winObj, r, 0, r, tv.cols - 1, e.ctrlKey || e.metaKey);
        return;
      }
      const td = e.target.closest('td[data-r][data-c]');
      if (!td) return;
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      if (e.shiftKey && winObj.anchor) {
        selectRange(winObj, winObj.anchor[0], winObj.anchor[1], r, c, e.ctrlKey || e.metaKey);
      } else if (e.ctrlKey || e.metaKey) {
        const k = `${r},${c}`;
        if (winObj.selectedCells.has(k)) winObj.selectedCells.delete(k);
        else winObj.selectedCells.add(k);
        winObj.anchor = [r, c];
        applySelectionVisuals(winObj);
      } else {
        winObj.anchor = [r, c];
        selectRange(winObj, r, c, r, c, false);
        state.selectingCells = { winObj, startR: r, startC: c };
      }
    });

    body.addEventListener('mouseover', (e) => {
      if (!state.selectingCells || state.selectingCells.winObj !== winObj) return;
      const td = e.target.closest('td[data-r][data-c]');
      if (!td) return;
      selectRange(winObj, state.selectingCells.startR, state.selectingCells.startC, Number(td.dataset.r), Number(td.dataset.c), false);
    });

    state.windows.push(winObj);
    canvas.appendChild(el);
    renderWindowContent(winObj);
    focusWindow(winId);
    updateTitleAndWelcome();
  }

  function refreshAllOpenWindows() {
    state.windows.forEach((w) => renderWindowContent(w));
  }

  function runPostLoadChecks() {
    hideAlert();
    if (!state.xdfDef || !state.xdfDef.ok) return;

    const warnings = [...(state.xdfDef.warnings || [])];
    if (state.editBinBytes && state.editBinBytes.length) {
      const ecmCheck = Bin.checkEcmIdConsistency(state.editBinBytes, state.xdfDef);
      if (ecmCheck.checked && !ecmCheck.matched && ecmCheck.warning) {
        showAlert(ecmCheck.warning, { isWarn: false, onDetails: () => showXdfHeaderModal() });
        return;
      }
    }
    if (warnings.length > 0) {
      showAlert(`พบคำเตือนจากการอ่านไฟล์ XDF (${warnings.length} รายการ): ${warnings[0]}`, {
        isWarn: true,
        onDetails: () => showXdfHeaderModal()
      });
    }
  }

  async function handleBinFile(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    if (!u8.length) {
      showToast('ไฟล์ .bin ว่างเปล่า');
      return;
    }
    state.binName = file.name;
    state.origBinBytes = new Uint8Array(u8);
    state.editBinBytes = new Uint8Array(u8);
    updateTitleAndWelcome();
    refreshAllOpenWindows();
    runPostLoadChecks();
    showToast(`เปิดไฟล์ .bin สำเร็จ: ${file.name} (${(u8.length / 1024).toFixed(1)} KB)`);
  }

  async function handleXdfFile(file) {
    if (!file) return;
    const buf = await file.arrayBuffer();
    const u8 = new Uint8Array(buf);
    const parsed = Xdf.parseXdf(u8, file.name);
    if (!parsed.ok) {
      state.xdfName = file.name;
      state.xdfDef = null;
      closeAllWindows();
      renderParamTree();
      updateTitleAndWelcome();
      showAlert(`${parsed.error} (${file.name})`, { isWarn: false });
      showToast(parsed.error);
      return;
    }
    state.xdfName = file.name;
    state.xdfDef = parsed;
    state.selectedNodeId = null;
    closeAllWindows();
    recordRecentXdf(file.name, parsed.report);
    renderParamTree();
    updateTitleAndWelcome();
    runPostLoadChecks();
    showToast(`โหลด XDF สำเร็จ: Tables ${parsed.tables.length}, Flags ${parsed.flags.length}, Constants ${parsed.constants.length}`);
  }

  function showXdfHeaderModal() {
    if (!state.xdfDef || !state.xdfDef.ok) {
      openInfoModal('ข้อมูลส่วนหัว XDF', '<p>ยังไม่ได้เปิดไฟล์ .xdf ที่ถูกต้อง</p>');
      return;
    }
    const r = state.xdfDef.report;
    const h = state.xdfDef.header;
    const ecmCheck = state.editBinBytes ? Bin.checkEcmIdConsistency(state.editBinBytes, state.xdfDef) : null;
    openInfoModal(`ข้อมูลส่วนหัวและรายงานโครงสร้าง XDF — ${state.xdfName}`, `
      <div class="meta-grid" style="margin-bottom:12px;">
        <div class="meta-cell"><span>ชื่อนิยาม (DEFTITLE)</span><strong>${esc(h.title)}</strong></div>
        <div class="meta-cell"><span>ผู้จัดทำ / เวอร์ชัน</span><strong>${esc(h.author || '-')} / ${esc(h.version || '-')}</strong></div>
        <div class="meta-cell"><span>BASEOFFSET</span><strong class="mono">${h.baseOffset.subtract ? '-' : '+'}${esc(Bin.toHex(h.baseOffset.offset))} (subtract=${h.baseOffset.subtract ? '1' : '0'})</strong></div>
        <div class="meta-cell"><span>DEFAULTS</span><strong class="mono">${h.defaults.dataSizeInBits}-bit • sig=${h.defaults.sigDigits} • ${h.defaults.signed ? 'signed' : 'unsigned'} • ${h.defaults.lsbFirst ? 'LSB' : 'MSB'}</strong></div>
      </div>
      <div class="meta-cell" style="margin-bottom:10px;">
        <span>จำนวนพารามิเตอร์ที่พบจริงในไฟล์</span>
        <div class="mono" style="margin-top:4px;">XDFTABLE: ${r.counts.XDFTABLE} | XDFFLAG: ${r.counts.XDFFLAG} | XDFCONSTANT: ${r.counts.XDFCONSTANT} | XDFFUNCTION: ${r.counts.XDFFUNCTION} | XDFPATCH: ${r.counts.XDFPATCH} | CATEGORY: ${r.categoryCount}</div>
      </div>
      ${ecmCheck && ecmCheck.checked ? `<div class="meta-cell" style="margin-bottom:10px;"><span>ผลตรวจเทียบ ECM ID</span><div>${ecmCheck.matched ? `✅ ตรงกัน (${esc(ecmCheck.actualHex)})` : `⚠️ ${esc(ecmCheck.warning)}`}</div></div>` : ''}
      ${state.xdfDef.checksumHints.length ? `<div class="meta-cell" style="margin-bottom:10px;"><span>ข้อมูลเกี่ยวกับ Checksum ที่พบใน XDF</span><pre class="modal-pre mono">${esc(JSON.stringify(state.xdfDef.checksumHints, null, 2))}</pre></div>` : '<div class="meta-cell" style="margin-bottom:10px;"><span>Checksum</span><div>ไม่พบข้อมูล Checksum ในไฟล์ XDF (โปรแกรมจะไม่เดาหรือแก้ Checksum อัตโนมัติ)</div></div>'}
      <div class="meta-cell" style="margin-bottom:10px;">
        <span>แท็ก XML ทั้งหมดที่พบ (${r.tagsFound.length})</span>
        <div class="mono" style="font-size:11px; margin-top:4px;">${esc(r.tagsFound.join(', '))}</div>
      </div>
      ${state.xdfDef.warnings.length ? `<div class="err-box" style="margin:0;">⚠️ คำเตือนแท็ก/โครงสร้าง:<br/>${state.xdfDef.warnings.map(esc).join('<br/>')}</div>` : ''}
    `);
  }

  function showParameterInspectorModal(item) {
    if (!item) {
      showToast('กรุณาเลือกพารามิเตอร์ในแผงซ้ายหรือเปิดหน้าต่างตารางก่อนกด F2');
      return;
    }
    openInfoModal(`ข้อมูล XDF ของพารามิเตอร์ (F2) — ${item.title}`, `
      <pre class="modal-pre mono">${esc(JSON.stringify(item, null, 2))}</pre>
    `);
  }

  function showRecentXdfModal() {
    const list = getRecentXdfs();
    if (!list.length) {
      openInfoModal('XDF ที่เปิดล่าสุด', '<p>ยังไม่มีประวัติการเปิดไฟล์ XDF</p>');
      return;
    }
    openInfoModal('XDF ที่เปิดล่าสุด (บันทึกเฉพาะชื่อไฟล์ในเบราว์เซอร์)', `
      <p style="font-size:12px; color:var(--muted); margin-top:0;">เนื่องจากความปลอดภัยของเบราว์เซอร์ กรุณาเลือกไฟล์เดิมอีกครั้งผ่านเมนู XDF → เลือก XDF…</p>
      <div style="display:flex; flex-direction:column; gap:6px;">
        ${list.map((it) => `<div class="meta-cell"><strong>${esc(it.name)}</strong><span>Tables: ${it.tables} • Flags: ${it.flags} • เปิดเมื่อ: ${esc(it.openedAt)}</span></div>`).join('')}
      </div>
    `);
  }

  function showHelpModal() {
    openInfoModal('คู่มือ & ข้อจำกัดความปลอดภัย (เฟส 1)', `
      <ul style="margin:0; padding-left:18px; display:flex; flex-direction:column; gap:8px;">
        <li><b>ทำงานออฟไลน์ 100%:</b> ไฟล์ .bin และ .xdf ถูกอ่านในหน่วยความจำของเบราว์เซอร์เท่านั้น ไม่มีการส่งออกไปเซิร์ฟเวอร์ใดๆ และไม่มีฟังก์ชันเขียนลง ECU</li>
        <li><b>รองรับเฉพาะ XDF XML ปกติ:</b> หากไฟล์ .xdf ถูกเข้ารหัส/ป้องกัน โปรแกรมจะแจ้งเตือนและไม่พยายามถอดรหัส</li>
        <li><b>การเทียบค่ากับ TunerPro:</b> ใช้ปุ่ม <code>📄 ส่งออก CSV</code> บนหน้าต่างตาราง หรือเลือกเซลล์แล้วกด <code>Ctrl+C</code> ไปวางใน Excel เพื่อเทียบค่ากับ TunerPro</li>
        <li><b>คำเตือนเรื่อง Checksum:</b> โปรแกรมไม่ได้คำนวณ Checksum ใหม่ในเฟสใดๆ โดยไม่ทราบอัลกอริทึมที่ยืนยันแล้ว</li>
        <li><b>คีย์ลัด:</b> <code>Ctrl+O</code> เปิด .bin • <code>Ctrl+E</code> เปิด .xdf • <code>F2</code> ดูข้อมูล XDF ของพารามิเตอร์ • <code>Ctrl+C</code> คัดลอกเซลล์ที่เลือก</li>
      </ul>
    `);
  }

  function cascadeWindows() {
    let idx = 0;
    state.windows.forEach((w) => {
      w.minimized = false;
      w.maximized = false;
      w.el.classList.remove('minimized', 'maximized');
      w.el.style.left = `${14 + idx * 28}px`;
      w.el.style.top = `${14 + idx * 28}px`;
      idx += 1;
    });
    renderTaskbar();
  }

  function tileWindows() {
    const visible = state.windows.filter((w) => !w.minimized);
    if (!visible.length) return;
    const canvas = $('mdiCanvas');
    const cw = canvas.clientWidth - 16;
    const ch = canvas.clientHeight - 16;
    const cols = Math.ceil(Math.sqrt(visible.length));
    const rows = Math.ceil(visible.length / cols);
    const cellW = Math.max(340, Math.floor(cw / cols) - 6);
    const cellH = Math.max(220, Math.floor(ch / rows) - 6);
    visible.forEach((w, i) => {
      const r = Math.floor(i / cols);
      const c = i % cols;
      w.maximized = false;
      w.el.classList.remove('maximized');
      w.el.style.left = `${8 + c * (cellW + 6)}px`;
      w.el.style.top = `${8 + r * (cellH + 6)}px`;
      w.el.style.width = `${cellW}px`;
      w.el.style.height = `${cellH}px`;
    });
  }

  function toggleTheme() {
    const html = document.documentElement;
    const next = html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    html.setAttribute('data-theme', next);
    if ($('themeToggleBtn')) $('themeToggleBtn').textContent = next === 'dark' ? '☀️ โหมดสว่าง' : '🌙 โหมดมืด';
    try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
  }

  function closeAllMenus() {
    document.querySelectorAll('.menu-item.open').forEach((m) => m.classList.remove('open'));
  }

  function handleMenuAction(act) {
    closeAllMenus();
    if (act === 'open-bin') $('hiddenBinInput').click();
    else if (act === 'open-xdf') $('hiddenXdfInput').click();
    else if (act === 'close-bin') {
      state.binName = '';
      state.origBinBytes = null;
      state.editBinBytes = null;
      refreshAllOpenWindows();
      updateTitleAndWelcome();
      hideAlert();
      showToast('ปิดไฟล์ .bin แล้ว');
    } else if (act === 'close-xdf') {
      state.xdfName = '';
      state.xdfDef = null;
      state.selectedNodeId = null;
      closeAllWindows();
      renderParamTree();
      updateTitleAndWelcome();
      hideAlert();
      showToast('ปิดไฟล์ .xdf แล้ว');
    } else if (act === 'export-active-csv') {
      const actWin = state.windows.find((w) => w.winId === state.activeWinId);
      downloadCsvForWindow(actWin);
    } else if (act === 'recent-xdf') showRecentXdfModal();
    else if (act === 'xdf-header') showXdfHeaderModal();
    else if (act === 'xdf-param-info') {
      const actWin = state.windows.find((w) => w.winId === state.activeWinId);
      const item = (actWin && actWin.item) || getItemById(state.selectedNodeId);
      showParameterInspectorModal(item);
    } else if (act === 'toggle-sidebar') {
      if ($('paramSidebar')) $('paramSidebar').classList.toggle('hidden');
    } else if (act === 'toggle-raw') {
      state.showRawInCells = !state.showRawInCells;
      if ($('menuRawState')) $('menuRawState').textContent = state.showRawInCells ? 'เปิด' : 'ปิด';
      refreshAllOpenWindows();
    } else if (act === 'toggle-theme') toggleTheme();
    else if (act === 'check-ecmid') {
      if (!state.editBinBytes || !state.xdfDef) {
        showToast('กรุณาเปิดทั้งไฟล์ .bin และ .xdf ก่อนตรวจเทียบ ECM ID');
        return;
      }
      const res = Bin.checkEcmIdConsistency(state.editBinBytes, state.xdfDef);
      if (!res.checked) showToast('ไม่พบตาราง "ECM ID" และแฟลก "ID.xxxx" คู่กันใน XDF นี้');
      else if (res.matched) showToast(`✅ ECM ID ตรงกัน: ${res.actualHex}`);
      else showAlert(res.warning, { isWarn: false });
    } else if (act === 'win-cascade') cascadeWindows();
    else if (act === 'win-tile') tileWindows();
    else if (act === 'win-close-all') closeAllWindows();
    else if (act === 'show-help') showHelpModal();
  }

  function init() {
    // Restore saved theme
    try {
      const savedTheme = localStorage.getItem(THEME_KEY);
      if (savedTheme === 'dark' || savedTheme === 'light') {
        document.documentElement.setAttribute('data-theme', savedTheme);
        if ($('themeToggleBtn')) $('themeToggleBtn').textContent = savedTheme === 'dark' ? '☀️ โหมดสว่าง' : '🌙 โหมดมืด';
      }
    } catch (_) {}

    // Menu dropdown open/close
    document.querySelectorAll('.menu-trigger').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const item = btn.closest('.menu-item');
        const wasOpen = item.classList.contains('open');
        closeAllMenus();
        if (!wasOpen) item.classList.add('open');
      });
    });
    document.querySelectorAll('.menu-dropdown button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => handleMenuAction(btn.dataset.action));
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.menubar')) closeAllMenus();
    });

    // Quick buttons
    $('quickOpenBinBtn').addEventListener('click', () => $('hiddenBinInput').click());
    $('quickOpenXdfBtn').addEventListener('click', () => $('hiddenXdfInput').click());
    $('welcomeOpenBinBtn').addEventListener('click', () => $('hiddenBinInput').click());
    $('welcomeOpenXdfBtn').addEventListener('click', () => $('hiddenXdfInput').click());
    $('themeToggleBtn').addEventListener('click', toggleTheme);
    $('alertDismissBtn').addEventListener('click', hideAlert);
    $('infoModalCloseBtn').addEventListener('click', closeInfoModal);
    $('infoModalBackdrop').addEventListener('click', (e) => {
      if (e.target === $('infoModalBackdrop')) closeInfoModal();
    });

    // File Inputs
    $('hiddenBinInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) await handleBinFile(f);
    });
    $('hiddenXdfInput').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) await handleXdfFile(f);
    });

    // Drag & Drop .bin / .xdf anywhere on workspace
    const canvas = $('mdiCanvas');
    canvas.addEventListener('dragover', (e) => {
      e.preventDefault();
      canvas.classList.add('drag-over');
    });
    canvas.addEventListener('dragleave', () => canvas.classList.remove('drag-over'));
    canvas.addEventListener('drop', async (e) => {
      e.preventDefault();
      canvas.classList.remove('drag-over');
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      for (const f of files) {
        const lower = f.name.toLowerCase();
        if (lower.endsWith('.bin')) await handleBinFile(f);
        else if (lower.endsWith('.xdf') || lower.endsWith('.xml')) await handleXdfFile(f);
        else showToast(`ไม่รองรับไฟล์ "${f.name}" (รองรับเฉพาะ .bin และ .xdf)`);
      }
    });

    // Tree controls
    $('treeViewModeSelect').addEventListener('change', (e) => {
      state.treeMode = e.target.value === 'category' ? 'category' : 'type';
      renderParamTree();
    });
    $('treeFilterInput').addEventListener('input', (e) => {
      state.filterText = e.target.value;
      $('treeFilterClearBtn').classList.toggle('hidden', !state.filterText);
      renderParamTree();
    });
    $('treeFilterClearBtn').addEventListener('click', () => {
      state.filterText = '';
      $('treeFilterInput').value = '';
      $('treeFilterClearBtn').classList.add('hidden');
      renderParamTree();
    });

    // Tree clicks & double-clicks
    $('paramTreeContainer').addEventListener('click', (e) => {
      const grpBtn = e.target.closest('[data-toggle-group]');
      if (grpBtn) {
        const key = grpBtn.dataset.toggleGroup;
        if (state.collapsedGroups.has(key)) state.collapsedGroups.delete(key);
        else state.collapsedGroups.add(key);
        renderParamTree();
        return;
      }
      const node = e.target.closest('.tree-node[data-item-id]');
      if (node) {
        state.selectedNodeId = node.dataset.itemId;
        $('paramTreeContainer').querySelectorAll('.tree-node.selected').forEach((n) => n.classList.remove('selected'));
        node.classList.add('selected');
      }
    });

    $('paramTreeContainer').addEventListener('dblclick', (e) => {
      const node = e.target.closest('.tree-node[data-item-id]');
      if (node) openParameterWindow(node.dataset.itemId);
    });

    $('paramTreeContainer').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const node = e.target.closest('.tree-node[data-item-id]');
        if (node) openParameterWindow(node.dataset.itemId);
      }
    });

    // Taskbar tab clicks
    $('mdiTaskbarTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-tb-win]');
      if (btn) focusWindow(btn.dataset.tbWin);
    });

    // Window drag & range selection mousemove/mouseup
    window.addEventListener('mousemove', (e) => {
      if (state.draggingWin) {
        const d = state.draggingWin;
        const nx = Math.max(0, d.origLeft + (e.clientX - d.startX));
        const ny = Math.max(0, d.origTop + (e.clientY - d.startY));
        d.winObj.el.style.left = `${nx}px`;
        d.winObj.el.style.top = `${ny}px`;
      }
    });
    window.addEventListener('mouseup', () => {
      state.draggingWin = null;
      state.selectingCells = null;
    });

    // Sidebar Resizer
    let resizingSide = false;
    $('sidebarResizer').addEventListener('mousedown', () => { resizingSide = true; });
    window.addEventListener('mousemove', (e) => {
      if (!resizingSide) return;
      const w = Math.max(190, Math.min(520, e.clientX));
      $('paramSidebar').style.width = `${w}px`;
    });
    window.addEventListener('mouseup', () => { resizingSide = false; });

    // Keyboard shortcuts: Ctrl+O, Ctrl+E, F2, Ctrl+C (TSV copy for Excel)
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        $('hiddenBinInput').click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        $('hiddenXdfInput').click();
      } else if (e.key === 'F2') {
        e.preventDefault();
        handleMenuAction('xdf-param-info');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
        const actWin = state.windows.find((w) => w.winId === state.activeWinId);
        if (!actWin || !actWin.tableView || !actWin.tableView.ok || !actWin.selectedCells.size) return;
        const coords = Array.from(actWin.selectedCells).map((k) => k.split(',').map(Number));
        const rMin = Math.min(...coords.map((p) => p[0]));
        const rMax = Math.max(...coords.map((p) => p[0]));
        const cMin = Math.min(...coords.map((p) => p[1]));
        const cMax = Math.max(...coords.map((p) => p[1]));
        const rows = [];
        for (let r = rMin; r <= rMax; r++) {
          const cols = [];
          for (let c = cMin; c <= cMax; c++) {
            cols.push(actWin.selectedCells.has(`${r},${c}`) ? actWin.tableView.formattedValues[r][c] : '');
          }
          rows.push(cols.join('\t'));
        }
        const tsv = rows.join('\n');
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(tsv).then(() => showToast(`คัดลอก ${actWin.selectedCells.size} ช่อง (TSV) แล้ว — วางใน Excel ได้ทันที`));
        }
      } else if (e.key === 'Escape') {
        closeAllMenus();
        closeInfoModal();
      }
    });

    updateTitleAndWelcome();
    renderParamTree();
  }

  document.addEventListener('DOMContentLoaded', init);
}());
