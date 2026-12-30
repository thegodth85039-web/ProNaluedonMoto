(function () {
  'use strict';

  // Tuning Pro runs on BOTH Web and Desktop (Desktop FTDI/folder features gated via IS_DESKTOP)
  if (!window.ecuAPI) return;
  const IS_DESKTOP = Boolean(window.ecuAPI.isDesktop);
  if (IS_DESKTOP) document.body.classList.add('is-desktop');

  const Xdf = window.XdfParser;
  const Cuw = window.CuwParser;
  const Rom = window.HondaRom;
  const EcuDb = window.HondaEcuDb;
  const Engine = window.TuneEditorEngine;
  const BinScanner = window.BinMapScanner || null;

  function hasFileExt(name, ext) {
    return String(name || '').trim().toLowerCase().endsWith(ext);
  }

  const meState = {
    binPath: '',
    binName: '',
    binDir: '',
    origBytes: null,
    editBytes: null,
    compareBytes: null,
    compareName: '',
    romInfo: null,
    romAnalysis: null,

    xdfPath: '',
    xdfName: '',
    xdfDef: null,
    allItems: [], // unified tables, constants, flags, patches
    autoScanFlashConfirmed: false,
    autoScanBinSeq: 0,

    libFolder: '',
    libBins: [],
    libXdfs: [],

    search: '',
    filter: 'all', // 'all' | 'table' | 'constant' | 'flag' | 'dirty'
    selectedItemId: null,
    viewMode: '2d', // '2d' | '3d' | 'split' | 'slice'
    displayMode: 'actual', // 'actual' | 'delta' | 'pct'
    treeMode: 'type', // 'type' | 'category'
    palette: 'tunerpro', // 'tunerpro' | 'thermal'
    openTabIds: [], // open parameter tabs in center strip
    graphCollapsed: false,
    graphMode: '3d', // '3d' | 'slice'

    selectedCells: new Set(),
    anchorCell: null, // [r, c]
    draggingSelection: false,
    editingCell: null, // { r, c }

    rawHexView: false,
    factoryQuickView: false,
    itemMapByUniqueId: new Map(),
    hexPage: 0,
    hexHighlightOffset: -1,
    editingHexByte: false,
    firstDataOffset: -1,

    liveTraceEnabled: true,
    liveConnected: false,
    traceAxisOverride: 'auto',
    liveTraceTrail: [], // up to 6 recent "r,c" keys
    lastTelemetry: null,
    liveTracePos: null, // { matched, row, col, ... }

    // Offline Mechanic Tuning Tools & ERR table audit
    aiPanelOpen: true,
    rightDockTab: '3d', // Default to 3D Surface side-by-side with 2D Table ('3d' | 'ai')
    sidebarCollapsed: false,
    tableExpanded: false,
    aiHighlightEnabled: true,
    aiLastAnalysis: null,
    aiSymptomId: null,
    aiSymptomRec: null,
    tableErrorAudit: { hasErrors: false, totalErrorCells: 0, errorItems: [] },

    // 5-Zone Quick-Tune State (Idle / Decel / Low / Mid / Top WOT)
    zoneOverlayEnabled: true,
    activeZoneIds: new Set(),
    zoneCustomCutoffsByTable: {},
    lastZoneMap: null,

    // 4-Step Read/Write ECU Wizard state
    wizStep: 1,
    hondaEcuFound: false,
    hondaEcuPath: '',
    detectedEcuLookup: null,
    detectedEcmidCompact: '',
    detectedEcmidHex: '',
    detectedVendor: '',
    powerOnBattery: false,
    lastBackupPath: '',

    history: Engine ? Engine.createHistoryStack(120) : null,

    camYaw: -0.68,
    camPitch: 0.56,
    camZoom: 1.0,
    camDragging: false,
    camLastX: 0,
    camLastY: 0,

    // Autotune AFR session
    autotuneSession: null,

    // ECM Library Modal (111 models)
    ecmLibEntries: [],
    ecmLibIsAdmin: false,
    ecmLibFilter: 'all',
    ecmLibSearch: '',
    ecmLibUploadTarget: null,

    // Read / Write ECU ROM Modal state (FTDI D2XX / Web Serial K-Line)
    ecuIoTab: 'read', // 'read' | 'write'
    rrMode: IS_DESKTOP ? 'ftdi' : 'webserial', // 'ftdi' | 'webserial'
    rrFtdiDevices: [],
    rrReading: false,
    rrAbortCtrl: null,
    rrDumpBytes: null,
    rrDumpName: '',
    fwPreFlightPassed: false,
    fwPreFlightResult: null,
    fwFlashing: false,
    fwOverrideBytes: null,
    fwOverrideName: ''
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToastMsg(msg, level = '') {
    const box = $('toastBox');
    if (!box) return;
    box.textContent = msg;
    box.className = 'toast show' + (level ? ` ${level}` : '');
    clearTimeout(box._timer);
    box._timer = setTimeout(() => box.classList.remove('show'), 3600);
  }

  function getActiveItem() {
    if (!meState.selectedItemId) return null;
    return meState.allItems.find((it) => it.id === meState.selectedItemId) || null;
  }

  function countModifiedBytes() {
    if (!meState.origBytes || !meState.editBytes) return 0;
    const len = Math.min(meState.origBytes.length, meState.editBytes.length);
    let diff = 0;
    for (let i = 0; i < len; i++) {
      if (meState.origBytes[i] !== meState.editBytes[i]) diff += 1;
    }
    return diff;
  }

  function rebuildItemContextMap() {
    const map = new Map();
    (meState.allItems || []).forEach((it) => {
      if (it && it.uniqueId) {
        map.set(String(it.uniqueId).trim().toLowerCase(), it);
      }
    });
    meState.itemMapByUniqueId = map;
  }

  function fastRawBytesChanged(origBytes, editBytes, tbl) {
    if (!origBytes || !editBytes || tbl.address === undefined || tbl.address < 0) return false;
    const elemSize = getTypeElemBytes(tbl.type);
    const rows = Math.max(1, tbl.rows || 1);
    const cols = Math.max(1, tbl.cols || 1);
    const stride = tbl.row_stride || (cols * elemSize);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const baseOff = tbl.colMajor
          ? tbl.address + (c * rows + r) * elemSize
          : tbl.address + r * stride + c * elemSize;
        for (let b = 0; b < elemSize; b++) {
          const o = baseOff + b;
          if (o >= 0 && o < origBytes.length && o < editBytes.length && origBytes[o] !== editBytes[o]) {
            return true;
          }
        }
      }
    }
    if (Array.isArray(tbl.mathVars) && tbl.mathVars.length && meState.itemMapByUniqueId.size) {
      for (const mv of tbl.mathVars) {
        if (mv && mv.linkid) {
          const ref = meState.itemMapByUniqueId.get(String(mv.linkid).trim().toLowerCase());
          if (ref && ref.address !== undefined && ref !== tbl) {
            const rLen = getTypeElemBytes(ref.type);
            for (let b = 0; b < rLen; b++) {
              const o = ref.address + b;
              if (o >= 0 && o < origBytes.length && o < editBytes.length && origBytes[o] !== editBytes[o]) return true;
            }
          }
        }
      }
    }
    return false;
  }

  function isItemDirty(item) {
    if (!item || !meState.origBytes || !meState.editBytes) return false;
    if (item.kind === 'table' || item.kind === 'constant') {
      return fastRawBytesChanged(meState.origBytes, meState.editBytes, item);
    }
    if (item.kind === 'flag') {
      return Cuw.readFlag(meState.origBytes, item) !== Cuw.readFlag(meState.editBytes, item);
    }
    if (item.kind === 'patch') {
      return Cuw.readPatchStatus(meState.origBytes, item) !== Cuw.readPatchStatus(meState.editBytes, item);
    }
    return false;
  }

  function getSmartChecksumState() {
    const forceFix = Boolean($('meForceChecksumCheckbox') && $('meForceChecksumCheckbox').checked);
    return Engine.evaluateSmartChecksum(meState.origBytes, meState.editBytes, meState.xdfDef, { forceFix });
  }

  function buildUnifiedItems(xdfDef) {
    const items = [];
    if (!xdfDef) return items;
    (xdfDef.tables || []).forEach((t) => items.push(t));
    (xdfDef.flags || []).forEach((f) => items.push(f));
    (xdfDef.patches || []).forEach((p) => items.push(p));
    return items;
  }

  function isAutoScannedMode() {
    return Boolean(meState.xdfDef && meState.xdfDef.isAutoScanned);
  }

  function isAutoScanFlashLocked() {
    // Only lock flashing when staging the edited workspace ROM (not an external pre-verified override file)
    if (meState.fwOverrideBytes && meState.fwOverrideBytes.length) return false;
    return isAutoScannedMode() && !meState.autoScanFlashConfirmed;
  }

  function closeBinFile(force = false) {
    if (!meState.editBytes || !meState.editBytes.length) return false;
    const diff = countModifiedBytes();
    if (!force && diff > 0) {
      const ok = window.confirm(`ไฟล์ "${meState.binName}" มีการแก้ไขค้างอยู่ ${diff} ไบต์ ยังไม่ได้บันทึก\nยืนยันปิดไฟล์ .bin นี้หรือไม่?`);
      if (!ok) return false;
    }
    meState.binPath = '';
    meState.binName = '';
    meState.binDir = '';
    meState.origBytes = null;
    meState.editBytes = null;
    meState.compareBytes = null;
    meState.compareName = '';
    meState.romInfo = null;
    meState.romAnalysis = null;
    meState.fwPreFlightPassed = false;
    meState.fwPreFlightResult = null;
    meState.fwOverrideBytes = null;
    meState.fwOverrideName = '';
    meState.selectedCells.clear();
    if (meState.history) meState.history.clear();
    if ($('meLibBinSelect')) $('meLibBinSelect').value = '';
    renderParamTree();
    renderActiveItem();
    showToastMsg('ปิดไฟล์ .bin แล้ว', 'info');
    return true;
  }

  function closeXdfFile() {
    if (!meState.xdfDef && !meState.xdfName && !meState.allItems.length) return false;
    meState.xdfPath = '';
    meState.xdfName = '';
    meState.xdfDef = null;
    meState.allItems = [];
    meState.selectedItemId = null;
    meState.openTabIds = [];
    meState.selectedCells.clear();
    meState.factoryQuickView = false;
    meState.autoScanFlashConfirmed = false;
    meState.tableErrorAudit = { hasErrors: false, totalErrorCells: 0, errorItems: [] };
    rebuildItemContextMap();
    if ($('meLibXdfSelect')) $('meLibXdfSelect').value = '';
    hideXdfBanner();
    renderParamTree();
    renderActiveItem();
    showToastMsg('ปิดไฟล์ .xdf แล้ว', 'info');
    return true;
  }

  function closeAllFiles(force = false) {
    const hasBin = Boolean(meState.editBytes && meState.editBytes.length);
    if (hasBin) {
      const ok = closeBinFile(force);
      if (!ok) return false;
    }
    closeXdfFile();
    return true;
  }

  function syncEmptyDropzoneSlots() {
    const hasBin = Boolean(meState.editBytes && meState.editBytes.length);
    const hasXdf = Boolean(meState.xdfDef && !meState.xdfDef.encrypted && meState.allItems.length);
    if ($('meSlotBinCard')) $('meSlotBinCard').classList.toggle('is-ready', hasBin);
    if ($('meSlotBinStatus')) {
      $('meSlotBinStatus').textContent = hasBin
        ? `✅ เปิดแล้ว: ${meState.binName} (${meState.romInfo ? `${meState.romInfo.sizeKb} KB` : `${meState.editBytes.length} B`})`
        : 'ยังไม่ได้เปิดไฟล์ .bin';
    }
    if ($('meSlotCloseBinBtn')) $('meSlotCloseBinBtn').classList.toggle('hidden', !hasBin);

    if ($('meSlotXdfCard')) $('meSlotXdfCard').classList.toggle('is-ready', hasXdf);
    if ($('meSlotXdfStatus')) {
      $('meSlotXdfStatus').textContent = hasXdf
        ? `✅ เปิดแล้ว: ${meState.xdfName} (${meState.allItems.length} ตาราง/พารามิเตอร์)`
        : (meState.xdfDef && meState.xdfDef.encrypted
          ? `⛔ ไฟล์ ${meState.xdfName} ถูกล็อก/เข้ารหัสจาก TunerPro (ต้องใช้ไฟล์ .xdf ที่ไม่ได้ล็อกรหัส)`
          : 'ยังไม่ได้เปิดไฟล์ .xdf');
    }
    if ($('meSlotCloseXdfBtn')) $('meSlotCloseXdfBtn').classList.toggle('hidden', !hasXdf && !(meState.xdfDef && meState.xdfDef.encrypted));
  }

  function updateHeaderAndSaveBar() {
    const hasBin = Boolean(meState.editBytes && meState.editBytes.length);
    const hasXdf = Boolean(meState.xdfDef && !meState.xdfDef.encrypted && meState.allItems.length);
    const hasAnyXdf = hasXdf || Boolean(meState.xdfDef && meState.xdfDef.encrypted);
    const diffBytes = countModifiedBytes();
    const chk = getSmartChecksumState();

    if ($('meFileBadge')) {
      $('meFileBadge').textContent = hasBin ? meState.binName : 'ยังไม่เปิด .bin';
    }
    if ($('meBinChipWrap')) $('meBinChipWrap').classList.toggle('is-loaded', hasBin);
    if ($('meCloseBinBtn')) $('meCloseBinBtn').classList.toggle('hidden', !hasBin);

    if ($('meXdfBadge')) {
      $('meXdfBadge').classList.remove('is-autoscan');
      $('meXdfBadge').textContent = hasXdf
        ? `${meState.xdfName} (${meState.allItems.length})`
        : (meState.xdfDef && meState.xdfDef.encrypted ? `${meState.xdfName} (Encrypted)` : 'ยังไม่เปิด .xdf');
    }
    if ($('meXdfChipWrap')) $('meXdfChipWrap').classList.toggle('is-loaded', hasXdf);
    if ($('meCloseXdfBtn')) $('meCloseXdfBtn').classList.toggle('hidden', !hasAnyXdf);
    if ($('meCloseAllBtn')) $('meCloseAllBtn').classList.toggle('hidden', !hasBin && !hasAnyXdf);
    syncEmptyDropzoneSlots();
    if ($('meEcuCodeBadge')) {
      const code = meState.romAnalysis && meState.romAnalysis.ecuCode ? meState.romAnalysis.ecuCode : '-';
      const model = meState.romAnalysis && meState.romAnalysis.model ? ` • ${meState.romAnalysis.model}` : '';
      $('meEcuCodeBadge').textContent = `ECUID: ${code}${model}`;
    }
    if ($('meSizeBadge')) {
      $('meSizeBadge').textContent = meState.romInfo ? `ขนาด: ${meState.romInfo.sizeKb} KB (${meState.romInfo.mcu})` : 'ขนาด: -';
    }
    if ($('meDiffBytesBadge')) {
      $('meDiffBytesBadge').textContent = `แก้ไขแล้ว: ${diffBytes} ไบต์${meState.compareBytes ? ` (เทียบกับ ${meState.compareName})` : ''}`;
    }

    const chkBadge = $('meChecksumBadge');
    const forceWrap = $('meForceChecksumWrap');
    if (chkBadge) {
      if (!hasBin) {
        chkBadge.className = 'st-pill st-mute';
        chkBadge.textContent = 'Checksum: รอเปิดไฟล์';
        if (forceWrap) forceWrap.classList.add('hidden');
      } else if (chk.mode === 'xdf-store' || chk.mode === 'honda-8bit') {
        chkBadge.className = 'st-pill st-ok';
        chkBadge.textContent = `Smart Checksum: Auto (${chk.offsetHex})`;
        if (forceWrap) forceWrap.classList.add('hidden');
      } else if (chk.mode === 'forced-honda-8bit') {
        chkBadge.className = 'st-pill st-warn';
        chkBadge.textContent = `Checksum: บังคับแก้ 8-bit (${chk.offsetHex})`;
        if (forceWrap) forceWrap.classList.remove('hidden');
      } else {
        chkBadge.className = 'st-pill st-warn';
        chkBadge.textContent = 'Checksum: ข้ามอัตโนมัติ (Shindengen/ไม่ใช่ 8-bit)';
        if (forceWrap) forceWrap.classList.remove('hidden');
      }
    }

    if ($('meUndoBtn')) {
      const canU = meState.history && meState.history.canUndo();
      $('meUndoBtn').disabled = !canU;
      $('meUndoBtn').title = canU ? `ย้อนกลับ: ${meState.history.peekUndoLabel()} (Ctrl+Z)` : 'ย้อนกลับ (Ctrl+Z)';
    }
    if ($('meRedoBtn')) {
      const canR = meState.history && meState.history.canRedo();
      $('meRedoBtn').disabled = !canR;
      $('meRedoBtn').title = canR ? `ทำซ้ำ: ${meState.history.peekRedoLabel()} (Ctrl+Y)` : 'ทำซ้ำ (Ctrl+Y)';
    }

    if ($('meRevertAllBtn')) $('meRevertAllBtn').disabled = !hasBin || diffBytes === 0;
    if ($('meSaveAsBtn')) $('meSaveAsBtn').disabled = !hasBin;
    const hasTableErrs = Boolean(meState.tableErrorAudit && meState.tableErrorAudit.hasErrors);
    const autoScanLocked = isAutoScanFlashLocked();
    if ($('meFlashEcuBtn')) {
      $('meFlashEcuBtn').disabled = !hasBin || hasTableErrs || autoScanLocked;
      $('meFlashEcuBtn').title = hasTableErrs
        ? 'บล็อกการอัด: พบช่อง ERR ในตาราง (ที่อยู่เกินไฟล์หรือสูตรผิด) กรุณาแก้ไขก่อน'
        : (autoScanLocked
          ? 'ล็อกการอัดเพื่อกันกล่องหลับ: กำลังใช้ตารางสแกนอัตโนมัติ กรุณาเปิด .xdf แท้ หรือติ๊กยืนยัน Address ในแถบสีเหลืองก่อน'
          : 'เปิดหน้าต่าง Wizard 4 ขั้น เพื่ออัดไฟล์ลงกล่อง ECU');
    }
    if ($('meReviewChangesBtn')) {
      const dirtyItemCount = (hasBin && hasXdf) ? meState.allItems.filter((it) => isItemDirty(it)).length : 0;
      $('meReviewChangesBtn').disabled = !hasBin;
      $('meReviewChangesBtn').textContent = hasXdf
        ? `สรุปรายการที่แก้ (${dirtyItemCount})`
        : `สรุปรายการที่แก้ (${diffBytes} B)`;
    }
    if ($('meFactoryQuickBtn')) {
      $('meFactoryQuickBtn').disabled = !hasBin;
      $('meFactoryQuickBtn').classList.toggle('active', Boolean(hasBin && meState.factoryQuickView));
    }
    if ($('meToggleHexBtn')) {
      $('meToggleHexBtn').disabled = !hasBin;
      $('meToggleHexBtn').textContent = (hasBin && !meState.factoryQuickView && (!getActiveItem() || meState.rawHexView))
        ? (getActiveItem() ? 'กลับดูตาราง 2D/3D' : 'ดู Hex / วิเคราะห์ .bin')
        : 'ดู Hex / วิเคราะห์ .bin';
    }
    if ($('meExportXdfBtn')) {
      $('meExportXdfBtn').disabled = !hasXdf;
    }

    updatePairGuidanceBanner();

    if ($('meSaveSummary')) {
      $('meSaveSummary').textContent = hasBin
        ? (diffBytes > 0
          ? `แก้ไขไปแล้ว ${diffBytes} ไบต์ — พร้อมบันทึกเป็นไฟล์ใหม่ (ไม่ทับ ${meState.binName})`
          : `ไฟล์พร้อมบันทึกเป็นไฟล์ใหม่ (ยังไม่มีการแก้ไบต์)`)
        : 'พร้อมบันทึกไฟล์ใหม่ (ไม่มีการเขียนทับไฟล์ต้นฉบับ 100%)';
    }
    if ($('meSaveChecksumNote')) {
      $('meSaveChecksumNote').textContent = hasBin ? chk.message : 'Smart Checksum จะคำนวณและตรวจสอบให้ก่อนเขียนลงไฟล์ใหม่';
    }
  }

  function getTreeIconSvg(kind) {
    if (kind === 'flag') {
      return '<span class="me-tree-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="13" height="13"><path fill="#dc2626" d="M3 1.5h1.5v13H3zm1.5 1h8l-1.8 3.2L12.5 9h-8z"/></svg></span>';
    }
    if (kind === 'constant') {
      return '<span class="me-tree-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="13" height="13"><rect x="2" y="4" width="12" height="2" rx="1" fill="#059669"/><circle cx="10" cy="5" r="2.3" fill="#10b981"/><rect x="2" y="10" width="12" height="2" rx="1" fill="#059669"/><circle cx="5.5" cy="11" r="2.3" fill="#10b981"/></svg></span>';
    }
    if (kind === 'patch') {
      return '<span class="me-tree-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="13" height="13"><path fill="#7c3aed" d="M3 2h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm4 3v2H5v2h2v2h2V9h2V7H9V5H7z"/></svg></span>';
    }
    return '<span class="me-tree-ico" aria-hidden="true"><svg viewBox="0 0 16 16" width="13" height="13"><rect x="1.5" y="2" width="13" height="12" rx="1.5" fill="none" stroke="#0284c7" stroke-width="1.4"/><path stroke="#0284c7" stroke-width="1.1" d="M1.5 6h13M1.5 10h13M6 6v8M10.5 6v8"/></svg></span>';
  }

  function buildTreeItemButtonHtml(it) {
    const isSel = it.id === meState.selectedItemId;
    const dirty = meState.editBytes ? isItemDirty(it) : false;
    if (it.kind === 'flag') {
      const hasBin = Boolean(meState.editBytes && meState.editBytes.length);
      const addrOk = hasBin && Number.isInteger(it.address) && it.address >= 0 && it.address < meState.editBytes.length;
      const isOn = addrOk ? Boolean(Cuw.readFlag(meState.editBytes, it)) : false;
      const swCls = addrOk ? (isOn ? ' is-on' : ' is-off') : ' is-disabled';
      const swLabel = addrOk ? (isOn ? 'ON' : 'OFF') : '—';
      const swTitle = addrOk
        ? (isOn ? 'เปิดอยู่ — คลิกเพื่อปิด (รองรับ Ctrl+Z)' : 'ปิดอยู่ — คลิกเพื่อเปิด (รองรับ Ctrl+Z)')
        : (hasBin ? 'ที่อยู่นอกขอบไฟล์ .bin' : 'เปิดไฟล์ .bin ก่อนเพื่อสลับค่า Flag');
      return `
        <div class="me-tree-item me-tree-flag-row${isSel ? ' active' : ''}${dirty ? ' is-dirty' : ''}" data-me-item-row="${escapeHtml(it.id)}">
          <button type="button" class="me-tree-flag-open" data-me-item="${escapeHtml(it.id)}" title="${escapeHtml(it.name)}">
            ${getTreeIconSvg(it.kind)}
            <span class="me-tree-name">${escapeHtml(it.name)}</span>
          </button>
          <span class="me-tree-right">
            ${dirty ? '<span class="me-dirty-dot" title="แก้ไขแล้ว"></span>' : ''}
            <button type="button" role="switch" aria-checked="${addrOk && isOn ? 'true' : 'false'}" class="me-flag-sw${swCls}" data-me-flag-toggle="${escapeHtml(it.id)}"${addrOk ? '' : ' disabled'} title="${escapeHtml(swTitle)}" aria-label="${escapeHtml(it.name)} ${swLabel}">
              <span class="me-flag-sw-track"><span class="me-flag-sw-thumb"></span></span>
              <span class="me-flag-sw-lbl mono">${swLabel}</span>
            </button>
          </span>
        </div>
      `;
    }
    const dimLabel = it.kind === 'table'
      ? `${it.rows}×${it.cols}`
      : (it.kind === 'constant' ? '1×1' : 'PATCH');
    return `
      <button type="button" class="me-tree-item${isSel ? ' active' : ''}" data-me-item="${escapeHtml(it.id)}">
        ${getTreeIconSvg(it.kind)}
        <span class="me-tree-name" title="${escapeHtml(it.name)}">${escapeHtml(it.name)}</span>
        <span class="me-tree-right">
          ${dirty ? '<span class="me-dirty-dot" title="แก้ไขแล้ว"></span>' : ''}
          <span class="me-kind-pill mono">${escapeHtml(dimLabel)}</span>
        </span>
      </button>
    `;
  }

  function renderParamTree() {
    const container = $('meParamTree');
    const countBadge = $('meParamCountBadge');
    if (!container) return;

    if (!meState.xdfDef || !meState.allItems.length) {
      if (countBadge) countBadge.textContent = '0 รายการ';
      container.innerHTML = (meState.xdfDef && meState.xdfDef.encrypted)
        ? '<div class="muted" style="font-size:12px; padding:12px;">ไฟล์ .xdf นี้ถูกล็อก/เข้ารหัสจาก TunerPro — กรุณาใช้ไฟล์ .xdf ที่ไม่ได้ล็อกรหัส</div>'
        : '<div class="muted" style="font-size:12px; padding:12px;">เปิดไฟล์ .bin และ .xdf เพื่อดูรายการตารางทั้งหมด</div>';
      return;
    }

    const q = meState.search.trim().toLowerCase();
    const filtered = meState.allItems.filter((it) => {
      if (meState.filter === 'table' && it.kind !== 'table') return false;
      if (meState.filter === 'constant' && it.kind !== 'constant') return false;
      if (meState.filter === 'flag' && it.kind !== 'flag' && it.kind !== 'patch') return false;
      if (meState.filter === 'dirty' && !isItemDirty(it)) return false;
      if (!q) return true;
      const catsStr = Array.isArray(it.categories) ? it.categories.join(' ') : (it.category || '');
      const hay = `${it.name || ''} ${catsStr} ${it.note || ''} ${it.unit || ''}`.toLowerCase();
      return hay.includes(q);
    });

    if (countBadge) countBadge.textContent = `${filtered.length}/${meState.allItems.length} รายการ`;
    if (!filtered.length) {
      container.innerHTML = '<div class="muted" style="font-size:12px; padding:12px;">ไม่พบรายการที่ตรงกับเงื่อนไขค้นหา</div>';
      return;
    }

    const autoCollapse = filtered.length > 60 && !q && meState.filter !== 'dirty';

    if (meState.treeMode === 'type') {
      const typeOrder = [
        { key: 'flag', label: 'Flags (สวิตช์ / ปิดโค้ด)', items: [] },
        { key: 'table', label: 'Tables (ตารางน้ำมัน / ไฟ)', items: [] },
        { key: 'constant', label: 'Constants (รอบตัด / ค่าเดี่ยว)', items: [] },
        { key: 'patch', label: 'Patches (แพตช์)', items: [] }
      ];
      const byKind = new Map(typeOrder.map((g) => [g.key, g]));
      filtered.forEach((it) => {
        const grp = byKind.get(it.kind) || byKind.get('table');
        grp.items.push(it);
      });
      let html = '';
      typeOrder.forEach((grp) => {
        if (!grp.items.length) return;
        const hasSel = grp.items.some((it) => it.id === meState.selectedItemId);
        const isOpen = (!autoCollapse || hasSel || grp.key === 'flag' || grp.key === 'table') ? ' open' : '';
        html += `
          <details class="me-cat-group" data-tree-kind="${grp.key}"${isOpen}>
            <summary class="me-cat-summary">
              <span>${escapeHtml(grp.label)}</span>
              <span class="muted mono">${grp.items.length}</span>
            </summary>
            <div class="me-tree-items">${grp.items.map(buildTreeItemButtonHtml).join('')}</div>
          </details>
        `;
      });
      container.innerHTML = html;
      return;
    }

    // Category mode: 2-level hierarchy
    const tree = new Map();
    filtered.forEach((it) => {
      const cats = Array.isArray(it.categories) && it.categories.length
        ? it.categories
        : [it.category || (it.kind === 'constant' ? 'Constants / ค่าเดี่ยว' : it.kind === 'flag' ? 'Flags / สวิตช์' : it.kind === 'patch' ? 'Patches' : 'ตารางทั่วไป')];
      const topCat = cats[0];
      const subCat = cats.length > 1 ? cats.slice(1).join(' / ') : '';
      if (!tree.has(topCat)) tree.set(topCat, { direct: [], subcats: new Map(), total: 0, hasSelected: false });
      const node = tree.get(topCat);
      node.total += 1;
      if (it.id === meState.selectedItemId) node.hasSelected = true;
      if (subCat) {
        if (!node.subcats.has(subCat)) node.subcats.set(subCat, []);
        node.subcats.get(subCat).push(it);
      } else {
        node.direct.push(it);
      }
    });

    let html = '';
    tree.forEach((node, topName) => {
      let innerHtml = '';
      if (node.direct.length) {
        innerHtml += `<div class="me-tree-items">${node.direct.map(buildTreeItemButtonHtml).join('')}</div>`;
      }
      node.subcats.forEach((subItems, subName) => {
        const subHasSel = subItems.some((it) => it.id === meState.selectedItemId);
        const subOpen = (!autoCollapse || subHasSel) ? ' open' : '';
        innerHtml += `
          <details class="me-subcat-group"${subOpen}>
            <summary class="me-subcat-summary">
              <span>${escapeHtml(subName)}</span>
              <span class="mono">${subItems.length}</span>
            </summary>
            <div class="me-tree-items">${subItems.map(buildTreeItemButtonHtml).join('')}</div>
          </details>
        `;
      });

      const topOpen = (!autoCollapse || node.hasSelected) ? ' open' : '';
      html += `
        <details class="me-cat-group"${topOpen}>
          <summary class="me-cat-summary">
            <span>${escapeHtml(topName)}</span>
            <span class="muted mono">${node.total}</span>
          </summary>
          ${innerHtml}
        </details>
      `;
    });

    container.innerHTML = html;
  }

  function openItemTab(itemId) {
    if (!itemId) return;
    if (!meState.openTabIds.includes(itemId)) {
      meState.openTabIds.push(itemId);
      if (meState.openTabIds.length > 12) meState.openTabIds.shift();
    }
  }

  function closeItemTab(itemId) {
    const idx = meState.openTabIds.indexOf(itemId);
    if (idx === -1) return;
    meState.openTabIds.splice(idx, 1);
    if (meState.selectedItemId === itemId) {
      const nextId = meState.openTabIds[Math.max(0, idx - 1)] || meState.openTabIds[0] || null;
      meState.selectedItemId = nextId;
    }
    renderOpenTabsBar();
    renderParamTree();
    renderActiveItem();
  }

  function renderOpenTabsBar() {
    const bar = $('meOpenTabsBar');
    if (!bar) return;
    const validIds = meState.openTabIds.filter((id) => meState.allItems.some((it) => it.id === id));
    meState.openTabIds = validIds;
    if (!validIds.length || !meState.editBytes) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = validIds.map((id) => {
      const it = meState.allItems.find((x) => x.id === id);
      if (!it) return '';
      const active = it.id === meState.selectedItemId && !meState.rawHexView && !meState.factoryQuickView;
      const dirty = isItemDirty(it);
      return `
        <div class="me-open-tab${active ? ' active' : ''}" role="tab" data-open-tab="${escapeHtml(it.id)}" title="${escapeHtml(it.name)}">
          ${getTreeIconSvg(it.kind)}
          <span class="me-open-tab-title">${escapeHtml(it.name)}</span>
          ${dirty ? '<span class="me-dirty-dot"></span>' : ''}
          <button type="button" class="me-open-tab-close" data-close-tab="${escapeHtml(it.id)}" aria-label="ปิดแท็บ">×</button>
        </div>
      `;
    }).join('');
  }

  function refreshSelectionStats(tableData) {
    const el = $('meSelStats');
    if (!el || !tableData) return;
    const count = meState.selectedCells.size;
    if (!count) {
      el.textContent = 'คลิกหรือลากคลุมช่องเพื่อปรับค่า (0 ช่อง)';
      return;
    }
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    let n = 0;
    meState.selectedCells.forEach((key) => {
      const [r, c] = key.split(',').map(Number);
      if (tableData.values[r] && tableData.values[r][c] !== undefined) {
        const v = Number(tableData.values[r][c]);
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
        n += 1;
      }
    });
    const avg = n ? (sum / n).toFixed(2) : '-';
    el.textContent = `เลือก ${n} ช่อง • ต่ำสุด ${min} • สูงสุด ${max} • เฉลี่ย ${avg}`;
  }

  function refreshTableErrorAudit() {
    if (!meState.editBytes || !meState.editBytes.length || !meState.allItems.length || !Engine.auditAllTablesForErrors) {
      meState.tableErrorAudit = { hasErrors: false, totalErrorCells: 0, errorItems: [] };
    } else {
      meState.tableErrorAudit = Engine.auditAllTablesForErrors(meState.editBytes, meState.allItems, meState.itemMapByUniqueId);
    }
    const errBanner = $('meErrTableBanner');
    if (errBanner) {
      if (meState.tableErrorAudit.hasErrors) {
        const names = meState.tableErrorAudit.errorItems.slice(0, 4).map((x) => x.name).join(', ');
        errBanner.textContent = `⛔ พบช่อง ERR จำนวน ${meState.tableErrorAudit.totalErrorCells} ช่อง ใน ${meState.tableErrorAudit.errorItems.length} ตาราง (${names}) — ที่อยู่เกินขนาดไฟล์ .bin หรือสูตรผิด ระบบบล็อกการอัดลงกล่องจนกว่าจะแก้ไข`;
        errBanner.classList.remove('hidden');
        errBanner.classList.remove('is-info');
      } else {
        errBanner.classList.add('hidden');
      }
    }
    return meState.tableErrorAudit;
  }

  function renderAiAssistPanel(tblDef, tblData) {
    const btn = $('meAiAssistBtn');
    const isAiVisible = Boolean(!meState.graphCollapsed && !meState.tableExpanded && meState.rightDockTab === 'ai');
    if (btn) btn.classList.toggle('active', isAiVisible);
    if (!Engine.analyzeTableForBeginner || !tblDef) {
      meState.aiLastAnalysis = null;
      return null;
    }

    const analysis = Engine.analyzeTableForBeginner(tblDef, tblData || null, {
      autotuneSession: meState.autotuneSession,
      maxPctStep: 5,
      minSamples: 3
    });
    meState.aiLastAnalysis = analysis;

    // Recompute active symptom preview if one is selected for this table
    let symRec = null;
    if (meState.aiSymptomId && tblData && Engine.buildAiSymptomRecommendation) {
      symRec = Engine.buildAiSymptomRecommendation(tblDef, tblData, meState.aiSymptomId);
      meState.aiSymptomRec = symRec;
    } else {
      meState.aiSymptomRec = null;
    }

    // Highlight active symptom pill
    document.querySelectorAll('[data-ai-symptom]').forEach((b) => {
      b.classList.toggle('active', Boolean(meState.aiSymptomId && b.dataset.aiSymptom === meState.aiSymptomId));
    });

    const symPrev = $('meAiSymptomPreview');
    const symTxt = $('meAiSymptomText');
    const symApplyBtn = $('meAiApplySymptomBtn');
    if (symPrev && symTxt && symApplyBtn) {
      if (symRec) {
        symPrev.classList.remove('hidden');
        if (symRec.ok) {
          symTxt.innerHTML = `<strong>${escapeHtml(symRec.title)}</strong> — เสนอปรับ <b>${escapeHtml(symRec.deltaSummary)}</b> จำนวน <b>${symRec.cellCount} ช่อง</b> (ไฮไลต์สีเขียวบนตารางแล้ว)<div class="muted" style="margin-top:3px; font-size:11.5px;">${escapeHtml(symRec.summary)}</div>`;
          symApplyBtn.disabled = false;
        } else {
          symTxt.innerHTML = `<span style="color:#d97706;">⚠️ ${escapeHtml(symRec.error)}</span>`;
          symApplyBtn.disabled = true;
        }
      } else {
        symPrev.classList.add('hidden');
      }
    }

    const pill = $('meAiStatusPill');
    if (pill) {
      if (analysis.dangerCount > 0) {
        pill.className = 'st-pill st-bad';
        pill.textContent = `อันตราย ${analysis.dangerCount} จุด`;
      } else if (analysis.warnCount > 0) {
        pill.className = 'st-pill st-warn';
        pill.textContent = `ควรระวัง ${analysis.warnCount} จุด`;
      } else {
        pill.className = 'st-pill st-ok';
        pill.textContent = 'ปลอดภัย';
      }
    }

    if ($('meAiExplainBox')) {
      $('meAiExplainBox').innerHTML = `
        <strong>${escapeHtml(analysis.explanation.title)}</strong>
        <div style="margin-top:3px;">${escapeHtml(analysis.explanation.summary)}</div>
        <div class="muted" style="margin-top:4px; font-size:11.5px;">💡 <b>คำแนะนำมือใหม่:</b> ${escapeHtml(analysis.explanation.beginnerTip)}</div>
      `;
    }

    if ($('meAiWarningsList')) {
      if (!analysis.warnings.length) {
        $('meAiWarningsList').innerHTML = '<div class="muted" style="font-size:11.8px;">✅ ไม่พบค่าอันตราย (ไฟแก่เกิน / รอบตัดสูงเกิน / จุดกระโดด)</div>';
      } else {
        $('meAiWarningsList').innerHTML = analysis.warnings.map((w) => `
          <div class="me-ai-warn-row ${w.level === 'danger' ? 'is-danger' : ''}">
            <strong>${w.level === 'danger' ? '⛔' : '⚠️'} ${escapeHtml(w.title)}</strong>
            <div style="margin-top:2px;">${escapeHtml(w.detail)}</div>
          </div>
        `).join('');
      }
    }

    const sugList = $('meAiSuggestList');
    const sugBtn = $('meAiApplySuggestBtn');
    const sugTitle = $('meAiSuggestTitle');
    if (sugList && sugBtn) {
      const hasSug = analysis.suggestions.length > 0;
      if (sugTitle) {
        sugTitle.textContent = hasSug
          ? `③ ปรับน้ำมันจาก AFR/O2 จริง (${analysis.suggestions.length} ช่อง • จำกัด ±5%)`
          : '③ ปรับน้ำมันจากค่า AFR/O2 จริง (จำกัด ±5%)';
      }
      sugBtn.disabled = !hasSug;
      sugList.innerHTML = hasSug
        ? analysis.suggestions.slice(0, 14).map((s) => {
            const sign = s.pctDelta >= 0 ? '+' : '';
            return `<span class="me-ai-suggest-chip" title="${escapeHtml(s.reason)}">R${s.row + 1}C${s.col + 1}: ${s.currentVal}→<b>${s.suggestedVal}</b> (${sign}${s.pctDelta}%)</span>`;
          }).join('')
        : '<span class="muted">ต่อสายจริงแล้วกด "เริ่มเก็บ Autotune" เพื่อเก็บตัวอย่าง AFR/O2 (แนะนำ Wideband)</span>';
    }

    // Merge symptom cell highlights onto analysis.cellMarks so render2dTable paints them immediately
    if (symRec && symRec.ok && symRec.cellMarks) {
      Object.keys(symRec.cellMarks).forEach((k) => {
        if (!analysis.cellMarks[k] || analysis.cellMarks[k].level === 'suggest') {
          analysis.cellMarks[k] = symRec.cellMarks[k];
        }
      });
    }

    return analysis;
  }

  function updateLiveTraceHighlights(tblDef, tblData) {
    const badge = $('meLiveTraceBadge');
    const wrap = $('meTableWrap');
    const clearAll = () => {
      if (wrap) {
        wrap.querySelectorAll('.cell-live-trace, .cell-live-trail-1, .cell-live-trail-2, .cell-live-trail-3').forEach((td) => {
          td.classList.remove('cell-live-trace', 'cell-live-trail-1', 'cell-live-trail-2', 'cell-live-trail-3');
        });
      }
    };

    if (!meState.liveConnected || !meState.liveTraceEnabled || !meState.lastTelemetry || !tblDef || !tblData) {
      meState.liveTracePos = null;
      if (badge) {
        badge.textContent = !meState.liveConnected
          ? 'Live Trace: รอเชื่อมสายจริง'
          : (meState.liveTraceEnabled ? 'Live Trace: รอสัญญาณ' : 'Live Trace: ปิดอยู่');
      }
      clearAll();
      return;
    }

    const pos = Engine.locateLiveTraceCell(tblDef, tblData, meState.lastTelemetry, {
      loadAxisOverride: meState.traceAxisOverride || 'auto'
    });
    meState.liveTracePos = pos;
    if (badge) {
      if (pos.matched) {
        const rpmTxt = Number.isFinite(Number(meState.lastTelemetry.rpm)) ? `${Math.round(meState.lastTelemetry.rpm)} RPM` : '—';
        const loadKey = pos.xMetric === 'map' || pos.yMetric === 'map' ? 'MAP' : 'TPS';
        const loadNum = loadKey === 'MAP' ? meState.lastTelemetry.map : meState.lastTelemetry.throttle;
        const loadTxt = Number.isFinite(Number(loadNum)) ? `${loadKey} ${Number(loadNum).toFixed(1)}` : `${loadKey} —`;
        badge.textContent = `Live: [${pos.row + 1},${pos.col + 1}] • ${rpmTxt} • ${loadTxt}`;
      } else {
        badge.textContent = 'Live Trace: แกนไม่ตรงตารางนี้';
      }
    }

    clearAll();
    if (wrap && pos.matched) {
      const curKey = `${pos.row},${pos.col}`;
      meState.liveTraceTrail = [curKey, ...meState.liveTraceTrail.filter((k) => k !== curKey)].slice(0, 6);
      meState.liveTraceTrail.forEach((k, idx) => {
        const [tr, tc] = k.split(',').map(Number);
        const cell = wrap.querySelector(`td[data-r="${tr}"][data-c="${tc}"]`);
        if (!cell) return;
        if (idx === 0) cell.classList.add('cell-live-trace');
        else if (idx === 1) cell.classList.add('cell-live-trail-1');
        else if (idx <= 3) cell.classList.add('cell-live-trail-2');
        else cell.classList.add('cell-live-trail-3');
      });
    }
  }

  function render2dTable(tblDef, tblData, diffData) {
    const wrap = $('meTableWrap');
    if (!wrap) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const dec = Number.isInteger(tblDef.decimalpl) ? tblDef.decimalpl : 2;
    const mode = meState.displayMode;
    const aiAnalysis = renderAiAssistPanel(tblDef, tblData);
    const aiMarks = (meState.aiHighlightEnabled && aiAnalysis && aiAnalysis.cellMarks) ? aiAnalysis.cellMarks : {};

    // Range for heatmap
    let hMin = tblData.min;
    let hMax = tblData.max;
    if (mode === 'delta') {
      const lim = Math.max(0.01, diffData.maxAbsDelta || 0.01);
      hMin = -lim;
      hMax = lim;
    } else if (mode === 'pct') {
      hMin = -25;
      hMax = 25;
    }

    const corner = `${escapeHtml(tblDef.y_unit || 'Y')} \\ ${escapeHtml(tblDef.x_unit || 'X')}`;
    const zoneMap = (Engine && typeof Engine.computeTableZones === 'function')
      ? Engine.computeTableZones(tblDef, tblData, meState.zoneCustomCutoffsByTable[tblDef.id])
      : null;
    meState.lastZoneMap = zoneMap;
    const zoneById = {};
    if (Engine && Array.isArray(Engine.ZONE_DEFS)) {
      Engine.ZONE_DEFS.forEach((z) => { zoneById[z.id] = z; });
    }
    if (zoneMap) {
      ['idle', 'decel', 'low', 'mid', 'top'].forEach((zid) => {
        const cntEl = document.querySelector(`[data-zone-cnt="${zid}"]`);
        const chipEl = document.querySelector(`[data-zone-id="${zid}"]`);
        const count = (zoneMap.zoneCells[zid] || []).length;
        if (cntEl) cntEl.textContent = String(count);
        if (chipEl) {
          chipEl.disabled = count === 0;
          chipEl.classList.toggle('active', meState.activeZoneIds && meState.activeZoneIds.has(zid));
        }
      });
      if ($('meZoneIdleMaxInp') && document.activeElement !== $('meZoneIdleMaxInp')) {
        $('meZoneIdleMaxInp').value = String(Math.round(zoneMap.cutoffs.idleMax));
      }
      if ($('meZoneLowMaxInp') && document.activeElement !== $('meZoneLowMaxInp')) {
        $('meZoneLowMaxInp').value = String(Math.round(zoneMap.cutoffs.lowMax));
      }
      if ($('meZoneMidMaxInp') && document.activeElement !== $('meZoneMidMaxInp')) {
        $('meZoneMidMaxInp').value = String(Math.round(zoneMap.cutoffs.midMax));
      }
    }

    let thead = `<thead><tr><th class="me-axis-corner" data-select-all="1" title="คลิกเพื่อเลือกทั้งตาราง">${corner}</th>`;
    for (let c = 0; c < tblDef.cols; c++) {
      thead += `<th class="me-axis-x" data-axis-col="${c}" title="คลิกเพื่อเลือกทั้งคอลัมน์นี้">${escapeHtml(tblData.xAxis[c] !== undefined ? tblData.xAxis[c] : c + 1)}</th>`;
    }
    thead += '</tr></thead>';

    let tbody = '<tbody>';
    for (let r = 0; r < tblDef.rows; r++) {
      const yLbl = tblData.yAxis[r] !== undefined ? tblData.yAxis[r] : r + 1;
      tbody += `<tr data-tr-r="${r}"><th class="me-axis-y" data-axis-row="${r}" title="คลิกเพื่อเลือกทั้งแถวนี้">${escapeHtml(yLbl)}</th>`;
      for (let c = 0; c < tblDef.cols; c++) {
        const key = `${r},${c}`;
        const cellErr = tblData.errors && tblData.errors[r] && tblData.errors[r][c];
        const val = Number(tblData.values[r][c]);
        if (cellErr || !Number.isFinite(val)) {
          const errTip = `R${r + 1} C${c + 1} | ERR: ${cellErr || 'ไม่สามารถอ่านค่าจากไฟล์ .bin ได้ (แก้ไขไม่ได้)'}`;
          tbody += `<td class="hm-cell cell-err" data-r="${r}" data-c="${c}" data-err="1" title="${escapeHtml(errTip)}">ERR</td>`;
          continue;
        }

        const delta = Number(diffData.deltaValues[r][c]);
        const pct = Number(diffData.pctValues[r][c]);
        const isDirty = diffData.changedCells.has(key);
        const isSel = meState.selectedCells.has(key);
        const isLive = meState.liveConnected && meState.liveTracePos && meState.liveTracePos.matched && meState.liveTracePos.row === r && meState.liveTracePos.col === c;
        const aiMark = aiMarks[key] || null;

        let dispText = val.toFixed(dec);
        let colorVal = val;
        if (mode === 'delta') {
          dispText = (delta > 0 ? '+' : '') + delta.toFixed(dec);
          colorVal = delta;
        } else if (mode === 'pct') {
          dispText = (pct > 0 ? '+' : '') + pct.toFixed(1) + '%';
          colorVal = pct;
        }

        const css = Engine.valueToHeatmapCss(colorVal, hMin, hMax, isDark, meState.palette);
        const cls = ['hm-cell'];
        if (isSel) cls.push('cell-selected');
        if (isDirty) cls.push('cell-dirty');
        if (isLive) cls.push('cell-live-trace');
        if (aiMark) {
          if (aiMark.level === 'danger') cls.push('cell-ai-danger');
          else if (aiMark.level === 'warn') cls.push('cell-ai-warn');
          else if (aiMark.level === 'suggest') cls.push('cell-ai-suggest');
        }

        const baseVal = Number(diffData.baseValues[r][c]);
        const aiTip = aiMark ? ` | คำแนะนำ: ${aiMark.reason}` : '';
        const zid = zoneMap && zoneMap.cellZones ? zoneMap.cellZones[key] : null;
        const zDef = zid ? zoneById[zid] : null;
        const zoneTip = zDef ? ` | โซน: ${zDef.name}` : '';
        let title = `R${r + 1} C${c + 1} | เดิม: ${Number.isFinite(baseVal) ? baseVal.toFixed(dec) : '—'} | ปัจจุบัน: ${val.toFixed(dec)} | ต่าง: ${delta >= 0 ? '+' : ''}${delta.toFixed(dec)}${zoneTip}${aiTip}`;
        let cellStyle = `background:${css.bg}; color:${css.fg};`;

        if (meState.zoneOverlayEnabled && zoneMap && zid && zDef) {
          cellStyle += ` --zone-col:${zDef.color};`;
          if (r === 0 || zoneMap.cellZones[`${r - 1},${c}`] !== zid) cls.push('z-edge-t');
          if (r === tblDef.rows - 1 || zoneMap.cellZones[`${r + 1},${c}`] !== zid) cls.push('z-edge-b');
          if (c === 0 || zoneMap.cellZones[`${r},${c - 1}`] !== zid) cls.push('z-edge-l');
          if (c === tblDef.cols - 1 || zoneMap.cellZones[`${r},${c + 1}`] !== zid) cls.push('z-edge-r');
        }

        if (mode === 'afr' || mode === 'hits') {
          const sess = meState.autotuneSession;
          const afrCell = (sess && sess.tableId === tblDef.id && sess.cells) ? sess.cells[key] : null;
          const targetAfr = (sess && Number.isFinite(Number(sess.targetAfr)))
            ? Number(sess.targetAfr)
            : (Number($('meAfrTargetBarInput') ? $('meAfrTargetBarInput').value : 13.2) || 13.2);
          if (afrCell && afrCell.hits > 0 && Number.isFinite(Number(afrCell.avgAfr))) {
            if (mode === 'afr') {
              const avg = Number(afrCell.avgAfr);
              const diffAfr = avg - targetAfr;
              dispText = avg.toFixed(1);
              if (diffAfr > 0.35) {
                const intensity = Math.min(1, (diffAfr - 0.35) / 2.0);
                cellStyle = `background:rgba(2, 132, 199, ${(0.28 + intensity * 0.55).toFixed(2)}); color:${isDark || intensity > 0.45 ? '#ffffff' : '#0c4a6e'};`;
              } else if (diffAfr < -0.35) {
                const intensity = Math.min(1, (-diffAfr - 0.35) / 2.0);
                cellStyle = `background:rgba(220, 38, 38, ${(0.28 + intensity * 0.55).toFixed(2)}); color:${isDark || intensity > 0.45 ? '#ffffff' : '#7f1d1d'};`;
              } else {
                cellStyle = `background:rgba(16, 185, 129, ${isDark ? '0.42' : '0.32'}); color:${isDark ? '#ecfdf5' : '#064e3b'};`;
              }
            } else {
              const h = afrCell.hits;
              const hAlpha = Math.min(0.85, 0.2 + Math.log10(h + 1) * 0.45);
              dispText = String(h);
              cellStyle = `background:rgba(16, 185, 129, ${hAlpha.toFixed(2)}); color:${isDark || hAlpha > 0.48 ? '#ffffff' : '#064e3b'};`;
            }
            const sugTxt = Number.isFinite(Number(afrCell.suggestedPct))
              ? `${afrCell.suggestedPct >= 0 ? '+' : ''}${Number(afrCell.suggestedPct).toFixed(1)}%`
              : '0%';
            title = `R${r + 1} C${c + 1} | AFR เฉลี่ย: ${Number(afrCell.avgAfr).toFixed(2)} (เป้า ${targetAfr.toFixed(1)}) | Hits: ${afrCell.hits} | แนะนำ: ${sugTxt} | ค่าตาราง: ${val.toFixed(dec)}`;
          } else {
            dispText = '—';
            cellStyle = isDark
              ? 'background:rgba(30, 41, 59, 0.45); color:#64748b;'
              : 'background:rgba(241, 245, 249, 0.85); color:#94a3b8;';
            title = `R${r + 1} C${c + 1} | ยังไม่มีข้อมูล AFR (กด "● เก็บ AFR" แล้ววิ่ง/เร่งเครื่องผ่านจุดนี้) | ค่าตาราง: ${val.toFixed(dec)}`;
          }
        }

        tbody += `<td class="${cls.join(' ')}" data-r="${r}" data-c="${c}" title="${escapeHtml(title)}" style="${cellStyle}">${escapeHtml(dispText)}</td>`;
      }
      tbody += '</tr>';
    }
    tbody += '</tbody>';

    wrap.innerHTML = `<table class="heatmap-table is-compact">${thead}${tbody}</table>`;
    meState.lastRendered2d = { def: tblDef, data: tblData, diff: diffData, dec };
    refreshSelectionStats(tblData);
  }

  function render3dSurface(tblDef, tblData) {
    const canvas = $('meCanvas3d');
    if (!canvas || !tblDef || !tblData) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(260, rect.width || canvas.clientWidth || 380);
    const h = Math.max(280, rect.height || canvas.clientHeight || 440);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    if ($('me3dTitle')) $('me3dTitle').textContent = tblDef.name || 'กราฟ 3D';
    if ($('me3dSelBadge')) {
      const selN = meState.selectedCells.size;
      $('me3dSelBadge').textContent = `${selN} Point${selN === 1 ? '' : 's'} Selected`;
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    ctx.fillStyle = isDark ? '#0f172a' : '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const rows = tblDef.rows;
    const cols = tblDef.cols;
    const vals = tblData.values;
    const vMin = tblData.min;
    const vMax = tblData.max;
    const span = Math.abs(vMax - vMin) > 1e-9 ? (vMax - vMin) : 1;

    const cosY = Math.cos(meState.camYaw);
    const sinY = Math.sin(meState.camYaw);
    const cosP = Math.cos(meState.camPitch);
    const sinP = Math.sin(meState.camPitch);
    const scale = Math.min(w, h) * 0.42 * meState.camZoom;
    const cx = w * 0.51;
    const cy = h * 0.54;

    function projectNorm(xn, yn, zn) {
      const nx = (xn - 0.5) * 1.75;
      const ny = (yn - 0.5) * 1.75;
      const nz = (zn - 0.42) * 1.05;
      const x1 = nx * cosY - ny * sinY;
      const y1 = nx * sinY + ny * cosY;
      const y2 = y1 * cosP - nz * sinP;
      const z2 = y1 * sinP + nz * cosP;
      const fov = 3.8;
      const k = fov / Math.max(1.0, fov - y2 * 0.65);
      return {
        x: cx + x1 * scale * k,
        y: cy - z2 * scale * k,
        depth: y2
      };
    }

    function project(r, c, zNorm) {
      const xn = cols > 1 ? c / (cols - 1) : 0.5;
      const yn = rows > 1 ? r / (rows - 1) : 0.5;
      return projectNorm(xn, yn, zNorm);
    }

    // Draw classic TunerPro 3D bounding cube back-grid & axes (X / Y / Z)
    const gridStroke = isDark ? 'rgba(148,163,184,0.22)' : 'rgba(100,116,139,0.25)';
    const axisStroke = isDark ? 'rgba(148,163,184,0.55)' : 'rgba(71,85,105,0.55)';
    ctx.strokeStyle = gridStroke;
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2, 2]);
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      // Z horizontal lines on back walls (y=0 plane and x=0 plane)
      let pA = projectNorm(0, 0, f);
      let pB = projectNorm(1, 0, f);
      ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
      pA = projectNorm(0, 0, f);
      pB = projectNorm(0, 1, f);
      ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
      // Floor grid lines
      pA = projectNorm(f, 0, 0);
      pB = projectNorm(f, 1, 0);
      ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
      pA = projectNorm(0, f, 0);
      pB = projectNorm(1, f, 0);
      ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
    }
    ctx.setLineDash([]);

    // Vertical corner edges of the bounding box
    ctx.strokeStyle = axisStroke;
    ctx.lineWidth = 1.1;
    [[0, 0], [1, 0], [0, 1]].forEach(([ax, ay]) => {
      const b0 = projectNorm(ax, ay, 0);
      const b1 = projectNorm(ax, ay, 1);
      ctx.beginPath(); ctx.moveTo(b0.x, b0.y); ctx.lineTo(b1.x, b1.y); ctx.stroke();
    });

    // Z-axis numeric ticks (Blue like TunerPro)
    const dec = Number.isInteger(tblDef.decimalpl) ? Math.min(2, tblDef.decimalpl) : 1;
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = isDark ? '#60a5fa' : '#2563eb';
    for (let i = 0; i <= 4; i++) {
      const f = i / 4;
      const zv = vMin + span * f;
      const pz = projectNorm(1, 0, f);
      ctx.fillText(zv.toFixed(dec), pz.x + 5, pz.y + 3);
    }

    // X & Y axis numeric ticks along bottom perimeter (Red/Amber like TunerPro)
    ctx.fillStyle = isDark ? '#f87171' : '#dc2626';
    const xTicks = [0, Math.floor((cols - 1) / 2), cols - 1];
    xTicks.forEach((ci) => {
      if (ci < 0 || ci >= cols) return;
      const px = project(rows - 1, ci, 0);
      const lbl = tblData.xAxis[ci] !== undefined ? tblData.xAxis[ci] : ci + 1;
      ctx.fillText(String(lbl), px.x - 8, px.y + 13);
    });
    const yTicks = [0, Math.floor((rows - 1) / 2), rows - 1];
    yTicks.forEach((ri) => {
      if (ri < 0 || ri >= rows) return;
      const py = project(ri, cols - 1, 0);
      const lbl = tblData.yAxis[ri] !== undefined ? tblData.yAxis[ri] : ri + 1;
      ctx.fillText(String(lbl), py.x + 6, py.y + 10);
    });

    // Build projected vertices
    const pts = [];
    for (let r = 0; r < rows; r++) {
      const pRow = [];
      for (let c = 0; c < cols; c++) {
        const v = Number(vals[r][c]);
        const zN = Math.abs(vMax - vMin) > 1e-9 ? (v - vMin) / span : 0.5;
        pRow.push({ ...project(r, c, zN), v, zN });
      }
      pts.push(pRow);
    }

    if (rows === 1 || cols === 1) {
      ctx.strokeStyle = '#0284c7';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      let started = false;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const p = pts[r][c];
          if (!started) { ctx.moveTo(p.x, p.y); started = true; }
          else ctx.lineTo(p.x, p.y);
        }
      }
      ctx.stroke();
    } else {
      const quads = [];
      for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
          const p00 = pts[r][c];
          const p01 = pts[r][c + 1];
          const p11 = pts[r + 1][c + 1];
          const p10 = pts[r + 1][c];
          const avgDepth = (p00.depth + p01.depth + p11.depth + p10.depth) / 4;
          const avgVal = (p00.v + p01.v + p11.v + p10.v) / 4;
          quads.push({ p00, p01, p11, p10, avgDepth, avgVal, r, c });
        }
      }
      quads.sort((a, b) => a.avgDepth - b.avgDepth);

      for (const q of quads) {
        const fill = Engine.valueTo3dSurfaceCss ? Engine.valueTo3dSurfaceCss(q.avgVal, vMin, vMax) : Engine.valueToHeatmapCss(q.avgVal, vMin, vMax, isDark).bg;
        ctx.beginPath();
        ctx.moveTo(q.p00.x, q.p00.y);
        ctx.lineTo(q.p01.x, q.p01.y);
        ctx.lineTo(q.p11.x, q.p11.y);
        ctx.lineTo(q.p10.x, q.p10.y);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.globalAlpha = 0.92;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = isDark ? 'rgba(15,23,42,0.55)' : 'rgba(15,23,42,0.42)';
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }
    }

    // Highlight selected vertices from 2D table
    meState.selectedCells.forEach((key) => {
      const [r, c] = key.split(',').map(Number);
      if (pts[r] && pts[r][c]) {
        const p = pts[r][c];
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = '#1d4ed8';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
    });

    // Live Trace marker
    if (meState.liveTracePos && meState.liveTracePos.matched) {
      const lr = meState.liveTracePos.row;
      const lc = meState.liveTracePos.col;
      if (pts[lr] && pts[lr][lc]) {
        const p = pts[lr][lc];
        ctx.beginPath();
        ctx.arc(p.x, p.y, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#facc15';
        ctx.fill();
        ctx.strokeStyle = '#1d4ed8';
        ctx.lineWidth = 2.2;
        ctx.stroke();
      }
    }

    // Legend top-left
    ctx.fillStyle = isDark ? '#cbd5e1' : '#334155';
    ctx.font = '11px Prompt, sans-serif';
    ctx.fillText(`${tblDef.x_unit || 'X'} / ${tblDef.y_unit || 'Y'}  •  ${vMin.toFixed(dec)}–${vMax.toFixed(dec)} ${tblDef.unit || ''}`, 10, 18);
    ctx.restore();
  }

  function renderSliceChart(tblDef, tblData, diffData) {
    const canvas = $('meCanvasSlice');
    if (!canvas || !tblDef || !tblData) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(240, rect.width || canvas.clientWidth || 480);
    const h = Math.max(220, rect.height || canvas.clientHeight || 360);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }

    const ctx = canvas.getContext('2d');
    ctx.save();
    ctx.scale(dpr, dpr);
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    ctx.fillStyle = isDark ? '#0f172a' : '#ffffff';
    ctx.fillRect(0, 0, w, h);

    const padL = 54;
    const padR = 20;
    const padT = 32;
    const padB = 34;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    // Determine target row (from selected cell or middle row)
    let targetRow = Math.floor(tblDef.rows / 2);
    if (meState.anchorCell && Number.isInteger(meState.anchorCell[0])) {
      targetRow = Math.max(0, Math.min(tblDef.rows - 1, meState.anchorCell[0]));
    } else if (meState.selectedCells.size) {
      const first = Array.from(meState.selectedCells)[0].split(',').map(Number);
      if (Number.isInteger(first[0])) targetRow = Math.max(0, Math.min(tblDef.rows - 1, first[0]));
    }

    const baseRow = diffData.baseValues[targetRow] || tblData.values[targetRow];
    const modRow = tblData.values[targetRow];
    let lo = Infinity;
    let hi = -Infinity;
    for (let c = 0; c < tblDef.cols; c++) {
      lo = Math.min(lo, baseRow[c], modRow[c]);
      hi = Math.max(hi, baseRow[c], modRow[c]);
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || Math.abs(hi - lo) < 1e-6) {
      lo = (Number.isFinite(lo) ? lo : 0) - 5;
      hi = (Number.isFinite(hi) ? hi : 10) + 5;
    } else {
      const pad = (hi - lo) * 0.12;
      lo -= pad;
      hi += pad;
    }

    const mapX = (c) => padL + (tblDef.cols > 1 ? (c / (tblDef.cols - 1)) * pw : pw / 2);
    const mapY = (v) => padT + ph - ((v - lo) / (hi - lo)) * ph;

    // Grid
    ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.1)';
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const gy = padT + (ph * i) / 4;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      const gv = hi - ((hi - lo) * i) / 4;
      ctx.fillStyle = isDark ? '#94a3b8' : '#64748b';
      ctx.font = '11px Prompt, monospace';
      ctx.fillText(gv.toFixed(1), 6, gy + 4);
    }

    // Stock dashed line
    if (diffData.hasBase) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let c = 0; c < tblDef.cols; c++) {
        const x = mapX(c);
        const y = mapY(baseRow[c]);
        if (c === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Tuned solid line
    ctx.strokeStyle = '#0284c7';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    for (let c = 0; c < tblDef.cols; c++) {
      const x = mapX(c);
      const y = mapY(modRow[c]);
      if (c === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Points + X labels
    ctx.fillStyle = isDark ? '#cbd5e1' : '#334155';
    ctx.font = '11px Prompt, sans-serif';
    const yLbl = tblData.yAxis[targetRow] !== undefined ? tblData.yAxis[targetRow] : targetRow + 1;
    ctx.fillText(`แถว ${targetRow + 1} (${yLbl} ${tblDef.y_unit || ''}) — เส้นประ: เดิม | เส้นทึบฟ้า: ปรับจูน`, padL, 18);

    const step = Math.max(1, Math.ceil(tblDef.cols / 10));
    for (let c = 0; c < tblDef.cols; c++) {
      const x = mapX(c);
      const y = mapY(modRow[c]);
      ctx.beginPath();
      ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#0284c7';
      ctx.fill();
      if (c % step === 0 || c === tblDef.cols - 1) {
        ctx.fillStyle = isDark ? '#94a3b8' : '#64748b';
        ctx.fillText(String(tblData.xAxis[c] ?? c + 1), x - 10, padT + ph + 18);
      }
    }

    ctx.restore();
  }

  function showXdfBanner(msg, isInfo = false) {
    const el = $('meXdfErrorBanner');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    el.classList.toggle('is-info', Boolean(isInfo));
  }

  function hideXdfBanner() {
    const el = $('meXdfErrorBanner');
    if (el) el.classList.add('hidden');
  }

  function updatePairGuidanceBanner() {
    const hasBin = Boolean(meState.editBytes && meState.editBytes.length);
    const hasXdf = Boolean(meState.xdfDef && !meState.xdfDef.encrypted && meState.allItems.length > 0);
    if (meState.xdfDef && (meState.xdfDef.encrypted || meState.xdfDef.error)) {
      return; // Preserve explicit encrypted/error banner
    }
    if (hasBin && hasXdf) {
      hideXdfBanner();
    } else if (hasXdf && !hasBin) {
      showXdfBanner(
        `เปิดไฟล์ .xdf (${meState.xdfName}) สำเร็จ — พบ ${meState.allItems.length} ตาราง/พารามิเตอร์แล้ว กรุณากด "เปิดไฟล์ .bin" หรือ "ดูดไฟล์จากกล่อง (.bin)" คู่กันเพื่อแสดงค่าในตาราง`,
        true
      );
    } else if (hasBin && !hasXdf) {
      showXdfBanner(
        `เปิดไฟล์ .bin (${meState.binName}) สำเร็จแล้ว — กด "เปิดไฟล์ .xdf" (ไฟล์ XML มาตรฐาน) หรือ "ECM Library" เพื่อเปิดดูตารางไฟ/น้ำมัน/รอบในไฟล์นี้`,
        true
      );
    } else {
      hideXdfBanner();
    }
  }

  function findFirstNonTrivialOffset(u8) {
    if (!u8 || !u8.length) return -1;
    for (let i = 0; i < u8.length; i++) {
      if (u8[i] !== 0x00 && u8[i] !== 0xff) return i;
    }
    return -1;
  }

  function parseHexOrDecOffset(str) {
    const s = String(str || '').trim();
    if (!s) return NaN;
    if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    if (/^[0-9a-f]+$/i.test(s) && /[a-f]/i.test(s)) return parseInt(s, 16);
    if (/^[0-9a-f]+$/i.test(s) && s.length >= 3) return parseInt(s, 16);
    return parseInt(s, 10);
  }

  function getTypeElemBytes(typeStr) {
    const t = String(typeStr || 'u8').toLowerCase();
    if (t.includes('32')) return 4;
    if (t.includes('16')) return 2;
    return 1;
  }

  function formatOffsetHex(off) {
    return `0x${Math.max(0, Number(off) || 0).toString(16).toUpperCase().padStart(5, '0')}`;
  }

  function countNonTrivialBytes(u8) {
    if (!u8 || !u8.length) return { count: 0, pct: 0, firstOff: -1 };
    let count = 0;
    let firstOff = -1;
    for (let i = 0; i < u8.length; i++) {
      if (u8[i] !== 0x00 && u8[i] !== 0xff) {
        count += 1;
        if (firstOff < 0) firstOff = i;
      }
    }
    return {
      count,
      pct: (count / u8.length) * 100,
      firstOff
    };
  }

  function startInlineHexEdit(td, off) {
    if (!meState.editBytes || meState.editingHexByte) return;
    if (off < 0 || off >= meState.editBytes.length) return;
    meState.editingHexByte = true;
    const curHex = meState.editBytes[off].toString(16).toUpperCase().padStart(2, '0');
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.maxLength = 2;
    inp.className = 'hm-edit-input mono';
    inp.style.width = '28px';
    inp.style.textAlign = 'center';
    inp.value = curHex;
    td.textContent = '';
    td.appendChild(inp);
    inp.focus();
    inp.select();

    const finish = (commit) => {
      if (!meState.editingHexByte) return;
      const raw = String(inp.value || '').trim();
      meState.editingHexByte = false;
      if (commit && /^[0-9a-f]{1,2}$/i.test(raw)) {
        const nextByte = parseInt(raw, 16) & 0xff;
        if (nextByte !== meState.editBytes[off]) {
          meState.hexHighlightOffset = off;
          commitMutation(`แก้ไบต์ ${formatOffsetHex(off)} = ${nextByte.toString(16).toUpperCase().padStart(2, '0')}`, (bytes) => {
            bytes[off] = nextByte;
            return { ok: true };
          });
          return;
        }
      }
      renderBinRawPanel();
    };

    inp.addEventListener('blur', () => finish(true));
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        finish(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        finish(false);
      }
    });
  }

  function renderBinRawPanel() {
    const bytes = meState.editBytes;
    const grid = $('meHexGrid');
    const summaryEl = $('meRawSummaryGrid');
    const warnEl = $('meRawWarnNote');
    if (!bytes || !bytes.length || !grid) return;

    const info = meState.romInfo || Rom.inspectHondaRom(bytes);
    const analysis = meState.romAnalysis || {};
    const stats = countNonTrivialBytes(bytes);
    meState.firstDataOffset = stats.firstOff;

    const catalogMatch = (EcuDb && analysis.ecuCode && typeof EcuDb.lookupEcmid === 'function')
      ? (EcuDb.HONDA_ECU_CATALOG || []).find((e) => String(e.partCode || '').toUpperCase() === String(analysis.ecuCode).toUpperCase())
      : null;

    const asciiHints = (Rom && typeof Rom.scanRomAsciiStrings === 'function')
      ? Rom.scanRomAsciiStrings(bytes, 5, 6).map((h) => h.text).join(' • ')
      : '';

    if (warnEl) {
      const notes = [];
      if (stats.count === 0) {
        notes.push('ไฟล์นี้ว่างเปล่าทั้งหมด (มีแต่ 0x00 หรือ 0xFF)');
      } else if (stats.pct < 2) {
        notes.push(`ไฟล์มีข้อมูลจริงเพียง ${stats.pct.toFixed(2)}% (${stats.count} ไบต์) — ข้อมูลเริ่มที่ ${formatOffsetHex(stats.firstOff)}`);
      }
      if (catalogMatch && catalogMatch.sizeKb && catalogMatch.sizeKb !== info.sizeKb) {
        notes.push(`ขนาดไฟล์จริง ${info.sizeKb} KB ต่างจากขนาดมาตรฐานของรุ่น (${catalogMatch.sizeKb} KB)`);
      }
      if (meState.xdfDef && meState.xdfDef.encrypted) {
        notes.push('ไฟล์ .xdf ที่เปิดคู่กันถูกเข้ารหัส (Encrypted) จึงแสดงข้อมูลดิบจาก .bin แทน — กด "สร้างตารางกำหนด Address เอง" ด้านล่างได้เลย');
      } else if (!meState.xdfDef || !meState.allItems.length) {
        notes.push('ยังไม่มีไฟล์ .xdf XML คู่กัน — ดู/แก้ไบต์ Hex หรือสร้างตารางกำหนด Address เองด้านล่างได้ทันที');
      }
      warnEl.textContent = notes.length ? notes.join(' | ') : `ข้อมูลพร้อมใช้งาน (${stats.pct.toFixed(1)}% มีข้อมูล • กดดับเบิลคลิกไบต์เพื่อแก้ค่าได้)`;
    }

    if (summaryEl) {
      const modelTxt = analysis.model
        ? `${analysis.model} (${analysis.partNumber || analysis.ecuCode || '-'})`
        : (analysis.ecuCode || 'ยังไม่ทราบรุ่นจากชื่อ/ข้อมูลไฟล์');
      summaryEl.innerHTML = [
        { k: 'ไฟล์ .bin', v: meState.binName || '-' },
        { k: 'รุ่นรถ / Part Code', v: `${modelTxt}${analysis.vendor ? ` • ${analysis.vendor}` : ''}` },
        { k: 'ขนาดไฟล์', v: `${info.sizeKb} KB (${bytes.length.toLocaleString()} B)` },
        { k: 'CRC32', v: info.crc32Hex || '-' },
        { k: 'สัดส่วนข้อมูลจริง', v: `${stats.pct.toFixed(2)}% (${stats.count.toLocaleString()} B)` },
        { k: 'ข้อมูลจริงแรกที่', v: stats.firstOff >= 0 ? formatOffsetHex(stats.firstOff) : 'ไม่มี (0x00/0xFF ทั้งไฟล์)' },
        asciiHints ? { k: 'ข้อความ ASCII ในไฟล์', v: asciiHints } : null
      ].filter(Boolean).map((it) =>
        `<div class="me-raw-stat"><span>${escapeHtml(it.k)}</span><strong class="mono">${escapeHtml(it.v)}</strong></div>`
      ).join('');
    }

    const jumpDataBtn = $('meHexJumpDataBtn');
    if (jumpDataBtn) {
      jumpDataBtn.disabled = stats.firstOff < 0;
      jumpDataBtn.textContent = stats.firstOff >= 0
        ? `ไปตำแหน่งข้อมูลจริง (${formatOffsetHex(stats.firstOff)})`
        : 'ไม่พบข้อมูลที่ไม่ใช่ 0x00/0xFF';
    }

    const pageSize = 256;
    const totalPages = Math.max(1, Math.ceil(bytes.length / pageSize));
    meState.hexPage = Math.max(0, Math.min(totalPages - 1, meState.hexPage));
    const startOff = meState.hexPage * pageSize;
    const endOff = Math.min(bytes.length, startOff + pageSize);

    if ($('meHexPageInfo')) {
      $('meHexPageInfo').textContent = `หน้า ${meState.hexPage + 1} / ${totalPages} (${formatOffsetHex(startOff)} - ${formatOffsetHex(Math.max(startOff, endOff - 1))})`;
    }
    if ($('meHexPrevBtn')) $('meHexPrevBtn').disabled = meState.hexPage <= 0;
    if ($('meHexNextBtn')) $('meHexNextBtn').disabled = meState.hexPage >= totalPages - 1;
    if ($('meHexNextDiffBtn')) {
      const hasAnyDiff = countModifiedBytes() > 0 || Boolean(meState.compareBytes && meState.compareBytes.length);
      $('meHexNextDiffBtn').disabled = !hasAnyDiff;
    }

    let thead = '<thead><tr><th>Offset</th>';
    for (let c = 0; c < 16; c++) {
      thead += `<th>${c.toString(16).toUpperCase().padStart(2, '0')}</th>`;
    }
    thead += '<th>ASCII</th></tr></thead>';

    let tbody = '<tbody>';
    for (let rowOff = startOff; rowOff < endOff; rowOff += 16) {
      let cells = '';
      let ascii = '';
      for (let c = 0; c < 16; c++) {
        const off = rowOff + c;
        if (off >= bytes.length) {
          cells += '<td class="muted">..</td>';
          ascii += ' ';
          continue;
        }
        const b = bytes[off];
        const hex = b.toString(16).toUpperCase().padStart(2, '0');
        const isDirty = meState.origBytes && off < meState.origBytes.length && meState.origBytes[off] !== b;
        const isCompDiff = meState.compareBytes && off < meState.compareBytes.length && meState.compareBytes[off] !== b;
        const isHit = meState.hexHighlightOffset === off;
        const cls = ['me-hex-byte'];
        if (b !== 0x00 && b !== 0xff) cls.push('hex-data');
        if (isCompDiff) cls.push('hex-diff');
        if (isDirty) cls.push('hex-dirty');
        if (isHit) cls.push('hex-hit');

        const origHex = meState.origBytes && off < meState.origBytes.length
          ? meState.origBytes[off].toString(16).toUpperCase().padStart(2, '0')
          : hex;
        const tip = `${formatOffsetHex(off)} | Val: 0x${hex} (${b}) | Orig: 0x${origHex}`;
        cells += `<td class="${cls.join(' ')}" data-off="${off}" title="${escapeHtml(tip)}">${hex}</td>`;
        ascii += (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.';
      }
      tbody += `<tr><td class="me-hex-off">${formatOffsetHex(rowOff)}</td>${cells}<td class="me-hex-ascii">${escapeHtml(ascii)}</td></tr>`;
    }
    tbody += '</tbody>';
    grid.innerHTML = `<table class="me-hex-table">${thead}${tbody}</table>`;

    const newAddrInput = $('meNewTblAddr');
    if (newAddrInput && !newAddrInput.dataset.userEdited && stats.firstOff >= 0) {
      newAddrInput.value = `0x${stats.firstOff.toString(16).toUpperCase()}`;
    }
  }

  function jumpToHexOffset(off) {
    if (!meState.editBytes || !Number.isFinite(off)) return;
    const clamped = Math.max(0, Math.min(meState.editBytes.length - 1, Math.floor(off)));
    meState.hexPage = Math.floor(clamped / 256);
    meState.hexHighlightOffset = clamped;
    renderBinRawPanel();
  }

  function findNextDiffOffset(startFrom) {
    const cur = meState.editBytes;
    const base = meState.compareBytes || meState.origBytes;
    if (!cur || !base) return -1;
    const len = Math.min(cur.length, base.length);
    for (let i = startFrom; i < len; i++) {
      if (cur[i] !== base[i] || (meState.origBytes && cur[i] !== meState.origBytes[i])) return i;
    }
    for (let i = 0; i < Math.min(startFrom, len); i++) {
      if (cur[i] !== base[i] || (meState.origBytes && cur[i] !== meState.origBytes[i])) return i;
    }
    return -1;
  }

  function searchHexOrAscii(query, startFrom) {
    const bytes = meState.editBytes;
    if (!bytes || !bytes.length) return -1;
    const q = String(query || '').trim();
    if (!q) return -1;

    const hexClean = q.replace(/0x/gi, '').replace(/[\s,:-]+/g, '');
    let needle = null;
    if (hexClean.length >= 2 && hexClean.length % 2 === 0 && /^[0-9a-f]+$/i.test(hexClean) && (q.includes(' ') || /^[0-9a-f\s]+$/i.test(q))) {
      needle = [];
      for (let i = 0; i < hexClean.length; i += 2) {
        needle.push(parseInt(hexClean.slice(i, i + 2), 16));
      }
    } else {
      needle = Array.from(q).map((ch) => ch.charCodeAt(0) & 0xff);
    }
    if (!needle.length || needle.length > bytes.length) return -1;

    const maxStart = bytes.length - needle.length;
    const searchRange = (from, to) => {
      for (let i = from; i <= to; i++) {
        let ok = true;
        for (let j = 0; j < needle.length; j++) {
          if (bytes[i + j] !== needle[j]) { ok = false; break; }
        }
        if (ok) return i;
      }
      return -1;
    };
    const first = searchRange(Math.max(0, startFrom), maxStart);
    if (first >= 0) return first;
    return searchRange(0, Math.min(maxStart, Math.max(0, startFrom - 1)));
  }

  function createCustomTableFromUi() {
    if (!meState.editBytes || !meState.editBytes.length) {
      showToastMsg('กรุณาเปิดไฟล์ .bin ก่อนสร้างตาราง', 'warn');
      return false;
    }
    const name = String($('meNewTblName') ? $('meNewTblName').value : '').trim() || `Custom Map ${meState.allItems.length + 1}`;
    const addr = parseHexOrDecOffset($('meNewTblAddr') ? $('meNewTblAddr').value : '0');
    const rows = Math.max(1, Math.min(64, parseInt($('meNewTblRows') ? $('meNewTblRows').value : 8, 10) || 1));
    const cols = Math.max(1, Math.min(64, parseInt($('meNewTblCols') ? $('meNewTblCols').value : 8, 10) || 1));
    const type = String($('meNewTblType') ? $('meNewTblType').value : 'u8') || 'u8';
    const equation = String($('meNewTblEq') ? $('meNewTblEq').value : '').trim() || 'X';
    const unit = String($('meNewTblUnit') ? $('meNewTblUnit').value : '').trim();

    if (!Number.isFinite(addr) || addr < 0) {
      showToastMsg('Start Address ไม่ถูกต้อง (ตัวอย่าง: 0x4200)', 'bad');
      return false;
    }
    const elemBytes = getTypeElemBytes(type);
    const totalBytes = rows * cols * elemBytes;
    if (addr + totalBytes > meState.editBytes.length) {
      showToastMsg(
        `ขนาดตาราง (${totalBytes} ไบต์ จาก ${formatOffsetHex(addr)}) เกินขนาดไฟล์ (${meState.editBytes.length} ไบต์)`,
        'bad'
      );
      return false;
    }

    const hadBadXdf = Boolean(meState.xdfDef && (meState.xdfDef.encrypted || meState.xdfDef.error));
    if (!meState.xdfDef || hadBadXdf) {
      meState.xdfDef = {
        meta: {
          deftitle: `${meState.binName || 'Custom'} Definition`,
          description: 'Custom tables created in ProNaluedon Moto',
          author: 'ProNaluedon Moto',
          fileversion: '1.0',
          expectedRomSize: meState.editBytes.length
        },
        categories: [],
        tables: [],
        flags: [],
        patches: [],
        checksums: []
      };
      if (!meState.xdfName || hadBadXdf) {
        meState.xdfName = `${(meState.binName || 'custom').replace(/\.[^.]+$/, '')}_custom.xdf`;
      }
      meState.allItems = [];
      hideXdfBanner();
    }

    const cat = Xdf.inferSmartCategory(name, unit, 'table');
    const newTbl = {
      id: `custom_tbl_${Date.now()}_${meState.allItems.length + 1}`,
      uniqueId: `0x${(0x2000 + meState.allItems.length).toString(16).toUpperCase()}`,
      kind: 'table',
      name,
      category: cat,
      categories: [cat],
      cpu: 'XDF',
      cal: meState.xdfDef.meta.deftitle || 'Custom XDF',
      address: addr,
      rows,
      cols,
      type,
      colMajor: false,
      scale: 1,
      offset: 0,
      equation,
      decimalpl: equation === 'X' ? 0 : 2,
      unit,
      row_stride: cols * elemBytes,
      x_address: null,
      x_type: 'u8',
      x_scale: 1,
      x_offset: 0,
      x_unit: '',
      staticXAxis: Array.from({ length: cols }, (_, c) => c + 1),
      y_address: null,
      y_type: 'u8',
      y_scale: 1,
      y_offset: 0,
      y_unit: '',
      staticYAxis: Array.from({ length: rows }, (_, r) => r + 1),
      note: `Custom table @ ${formatOffsetHex(addr)} (${rows}×${cols} ${type})`
    };

    meState.xdfDef.tables = meState.xdfDef.tables || [];
    meState.xdfDef.tables.push(newTbl);
    meState.allItems.push(newTbl);
    rebuildItemContextMap();
    meState.selectedItemId = newTbl.id;
    openItemTab(meState.selectedItemId);
    meState.rawHexView = false;
    meState.factoryQuickView = false;
    meState.selectedCells.clear();
    meState.anchorCell = null;

    renderParamTree();
    renderActiveItem();
    showToastMsg(`สร้างตาราง "${name}" (${rows}×${cols} @ ${formatOffsetHex(addr)}) สำเร็จ!`, 'ok');
    return true;
  }

  async function exportCurrentXdfXml() {
    if (!meState.allItems.length) {
      showToastMsg('ยังไม่มีตารางสำหรับส่งออก .xdf', 'warn');
      return;
    }
    const meta = Object.assign({
      deftitle: meState.xdfName || 'ProNaluedon Custom XDF',
      expectedRomSize: meState.editBytes ? meState.editBytes.length : null
    }, (meState.xdfDef && meState.xdfDef.meta) || {});
    const xml = Xdf.buildXdfXml(meta, meState.allItems);
    const defaultName = (meState.xdfName && meState.xdfName.toLowerCase().endsWith('.xdf'))
      ? meState.xdfName
      : `${(meState.binName || 'custom_tune').replace(/\.[^.]+$/, '')}.xdf`;
    const sv = await window.ecuAPI.saveFile({
      title: 'ส่งออกนิยามตาราง (.xdf มาตรฐาน)',
      defaultPath: defaultName,
      filters: [{ name: 'TunerPro XDF (.xdf)', extensions: ['xdf'] }],
      isText: true,
      text: xml
    });
    if (sv && !sv.canceled) {
      showToastMsg(`ส่งออกไฟล์ .xdf (XML) สำเร็จ: ${sv.fileName}`, 'ok');
    }
  }

  function revertItemToStock(item) {
    if (!item || !meState.origBytes || !meState.editBytes) return;
    commitMutation(`คืนค่า ${item.name}`, (bytes) => {
      if (item.kind === 'table' || item.kind === 'constant') {
        const origTbl = Cuw.readTable(meState.origBytes, item, meState.itemMapByUniqueId);
        for (let r = 0; r < item.rows; r++) {
          for (let c = 0; c < item.cols; c++) {
            Cuw.writeTableCell(bytes, item, r, c, origTbl.values[r][c], meState.itemMapByUniqueId);
          }
        }
      } else if (item.kind === 'flag') {
        Cuw.writeFlag(bytes, item, Cuw.readFlag(meState.origBytes, item));
      } else if (item.kind === 'patch') {
        Cuw.applyPatch(bytes, item, 'revert');
      }
      return { ok: true };
    });
  }

  function renderFactoryQuickPanel() {
    const noXdf = $('meFactoryNoXdfHint');
    const secWrap = $('meFactorySections');
    const hasXdf = Boolean(meState.xdfDef && !meState.xdfDef.encrypted && meState.allItems.length);
    if (noXdf) noXdf.classList.toggle('hidden', hasXdf);
    if (secWrap) secWrap.classList.toggle('hidden', !hasXdf);
    if (!hasXdf || !meState.editBytes) return;

    const buckets = Engine.categorizeFactoryQuickItems(meState.allItems);
    const isAutoScan = isAutoScannedMode();
    const quickLimiters = (isAutoScan && !buckets.limiters.length)
      ? meState.allItems.filter((it) => it.kind === 'constant')
      : buckets.limiters;
    const quickMaps = (isAutoScan && !buckets.fuelMaps.length && !buckets.ignMaps.length)
      ? meState.allItems.filter((it) => it.kind === 'table' && it.rows > 1 && it.cols > 1).map((it) => ({ it, mode: 'fuel' }))
      : [
          ...buckets.fuelMaps.map((it) => ({ it, mode: 'fuel' })),
          ...buckets.ignMaps.map((it) => ({ it, mode: 'ign' }))
        ];

    const limList = $('meQuickLimitersList');
    if (limList) {
      if (!quickLimiters.length) {
        limList.innerHTML = '<div class="muted" style="font-size:12.5px;">ไม่พบค่าเดี่ยวกลุ่มรอบตัด/เดินเบาในไฟล์นี้ (ดูตารางทั้งหมดได้ในแถบด้านซ้าย)</div>';
      } else {
        limList.innerHTML = quickLimiters.map((it) => {
          const curTbl = Cuw.readTable(meState.editBytes, it, meState.itemMapByUniqueId);
          const origTbl = Cuw.readTable(meState.origBytes, it, meState.itemMapByUniqueId);
          const dec = Number.isInteger(it.decimalpl) ? it.decimalpl : 0;
          const curVal = Number(curTbl.values[0][0]);
          const origVal = Number(origTbl.values[0][0]);
          const dirty = isItemDirty(it);
          const isRpm = /rpm|รอบ/i.test(`${it.unit || ''} ${it.name || ''}`);
          const stepDelta = isRpm && curVal > 2500 ? 500 : 100;
          return `
            <div class="me-qf-card${dirty ? ' is-dirty' : ''}" data-qf-id="${escapeHtml(it.id)}">
              <div class="row" style="justify-content:space-between; align-items:flex-start; gap:6px;">
                <strong style="font-size:13px;">${escapeHtml(it.name)}</strong>
                <span class="me-qf-stock-pill mono">เดิม: ${origVal.toFixed(dec)} ${escapeHtml(it.unit || '')}</span>
              </div>
              <div class="row" style="gap:6px; flex-wrap:wrap; align-items:center;">
                <input type="number" step="any" class="me-qf-inp mono" data-qf-const-inp="${escapeHtml(it.id)}" value="${curVal.toFixed(dec)}" />
                <span class="muted" style="font-size:12px;">${escapeHtml(it.unit || '')}</span>
                <button type="button" class="btn sm" data-qf-const-delta="${-stepDelta}" data-qf-target="${escapeHtml(it.id)}">-${stepDelta}</button>
                <button type="button" class="btn sm" data-qf-const-delta="${stepDelta}" data-qf-target="${escapeHtml(it.id)}">+${stepDelta}</button>
                <button type="button" class="btn p sm" data-qf-const-save="${escapeHtml(it.id)}">บันทึก</button>
                ${dirty ? `<button type="button" class="btn sm" data-qf-revert="${escapeHtml(it.id)}">คืนเดิม</button>` : ''}
              </div>
            </div>
          `;
        }).join('');
      }
    }

    const mapList = $('meQuickMapsList');
    if (mapList) {
      const maps = quickMaps;
      if (!maps.length) {
        mapList.innerHTML = '<div class="muted" style="font-size:12.5px;">ไม่พบตารางน้ำมัน/ไฟอัตโนมัติใน .xdf นี้ (เลือกตารางจากแถบด้านซ้ายเพื่อปรับได้โดยตรง)</div>';
      } else {
        mapList.innerHTML = maps.map(({ it, mode }) => {
          const curTbl = Cuw.readTable(meState.editBytes, it, meState.itemMapByUniqueId);
          const origTbl = Cuw.readTable(meState.origBytes, it, meState.itemMapByUniqueId);
          const dec = Number.isInteger(it.decimalpl) ? it.decimalpl : 2;
          const dirty = isItemDirty(it);
          const btnsHtml = mode === 'fuel'
            ? `
              <button type="button" class="btn sm" data-qf-map-pct="-5" data-qf-target="${escapeHtml(it.id)}">-5%</button>
              <button type="button" class="btn sm" data-qf-map-pct="-2" data-qf-target="${escapeHtml(it.id)}">-2%</button>
              <button type="button" class="btn sm p" data-qf-map-pct="2" data-qf-target="${escapeHtml(it.id)}">+2%</button>
              <button type="button" class="btn sm p" data-qf-map-pct="5" data-qf-target="${escapeHtml(it.id)}">+5%</button>
            `
            : `
              <button type="button" class="btn sm" data-qf-map-add="-2" data-qf-target="${escapeHtml(it.id)}">-2°</button>
              <button type="button" class="btn sm" data-qf-map-add="-1" data-qf-target="${escapeHtml(it.id)}">-1°</button>
              <button type="button" class="btn sm p" data-qf-map-add="1" data-qf-target="${escapeHtml(it.id)}">+1°</button>
              <button type="button" class="btn sm p" data-qf-map-add="2" data-qf-target="${escapeHtml(it.id)}">+2°</button>
            `;
          return `
            <div class="me-qf-card${dirty ? ' is-dirty' : ''}">
              <div class="row" style="justify-content:space-between; align-items:flex-start; gap:6px;">
                <strong style="font-size:13px;">${escapeHtml(it.name)} (${it.rows}×${it.cols})</strong>
                <span class="me-qf-stock-pill mono">เดิม: ${origTbl.min.toFixed(dec)}..${origTbl.max.toFixed(dec)} ${escapeHtml(it.unit || '')}</span>
              </div>
              <div class="mono muted" style="font-size:12px;">ปัจจุบัน: ${curTbl.min.toFixed(dec)} .. ${curTbl.max.toFixed(dec)} ${escapeHtml(it.unit || '')}</div>
              <div class="row" style="gap:5px; flex-wrap:wrap;">
                ${btnsHtml}
                <button type="button" class="btn sm" data-qf-open-pro="${escapeHtml(it.id)}">เปิดตาราง 2D/3D</button>
                ${dirty ? `<button type="button" class="btn sm" data-qf-revert="${escapeHtml(it.id)}">คืนเดิม</button>` : ''}
              </div>
            </div>
          `;
        }).join('');
      }
    }

    const swList = $('meQuickSwitchesList');
    if (swList) {
      if (!buckets.switches.length) {
        swList.innerHTML = '<div class="muted" style="font-size:12.5px;">ไม่พบสวิตช์หรือแพตช์โรงงานใน .xdf นี้</div>';
      } else {
        swList.innerHTML = buckets.switches.map((it) => {
          const dirty = isItemDirty(it);
          if (it.kind === 'flag') {
            const onNow = Cuw.readFlag(meState.editBytes, it);
            const onOrig = Cuw.readFlag(meState.origBytes, it);
            return `
              <div class="me-qf-card${dirty ? ' is-dirty' : ''}">
                <div class="row" style="justify-content:space-between; align-items:flex-start; gap:6px;">
                  <strong style="font-size:13px;">${escapeHtml(it.name)}</strong>
                  <span class="me-qf-stock-pill mono">เดิม: ${onOrig ? 'ON' : 'OFF'}</span>
                </div>
                <div class="row" style="gap:6px; flex-wrap:wrap; align-items:center;">
                  <span class="st-pill ${onNow ? 'st-ok' : 'st-mute'}">${onNow ? 'ON (เปิด)' : 'OFF (ปิด)'}</span>
                  <button type="button" class="btn sm ${!onNow ? 'p' : ''}" data-qf-flag-toggle="1" data-qf-target="${escapeHtml(it.id)}">เปิด ON</button>
                  <button type="button" class="btn sm ${onNow ? 'p' : ''}" data-qf-flag-toggle="0" data-qf-target="${escapeHtml(it.id)}">ปิด OFF</button>
                </div>
              </div>
            `;
          }
          const st = Cuw.readPatchStatus(meState.editBytes, it);
          const origSt = Cuw.readPatchStatus(meState.origBytes, it);
          return `
            <div class="me-qf-card${dirty ? ' is-dirty' : ''}">
              <div class="row" style="justify-content:space-between; align-items:flex-start; gap:6px;">
                <strong style="font-size:13px;">${escapeHtml(it.name)}</strong>
                <span class="me-qf-stock-pill mono">เดิม: ${escapeHtml(origSt)}</span>
              </div>
              <div class="row" style="gap:6px; flex-wrap:wrap; align-items:center;">
                <span class="st-pill ${st === 'applied' ? 'st-ok' : 'st-mute'}">${escapeHtml(st)}</span>
                <button type="button" class="btn sm p" data-qf-patch-mode="apply" data-qf-target="${escapeHtml(it.id)}">ใช้ Patch</button>
                <button type="button" class="btn sm" data-qf-patch-mode="revert" data-qf-target="${escapeHtml(it.id)}">คืน Stock</button>
              </div>
            </div>
          `;
        }).join('');
      }
    }
  }

  function renderChangeSummaryModalContent() {
    const modal = $('changeSummaryModal');
    if (!modal || !meState.editBytes) return;
    const summary = Engine.buildFactoryChangeSummary(
      meState.origBytes,
      meState.editBytes,
      meState.allItems,
      meState.itemMapByUniqueId
    );
    const chk = getSmartChecksumState();
    if ($('csSummaryMeta')) {
      $('csSummaryMeta').textContent = `ไฟล์: ${meState.binName || '-'} • แก้ไขทั้งหมด ${summary.totalChangedItems} พารามิเตอร์ (${summary.totalChangedBytes} ไบต์)`;
    }
    if ($('csChecksumLine')) {
      $('csChecksumLine').className = `me-alert-banner ${chk.supported || chk.willAutoFix ? 'is-info' : ''}`;
      $('csChecksumLine').textContent = chk.message || 'Smart Checksum พร้อมตรวจสอบ';
    }
    const listEl = $('csDiffList');
    if (listEl) {
      if (!summary.items.length) {
        listEl.innerHTML = summary.totalChangedBytes > 0
          ? `<div class="cs-diff-row"><span>แก้ไขไบต์ดิบใน Hex Editor จำนวน <b>${summary.totalChangedBytes}</b> ไบต์ (ไม่ได้อยู่ในตาราง .xdf)</span></div>`
          : '<div class="muted" style="padding:14px; text-align:center;">ยังไม่มีการเปลี่ยนแปลงค่าจากไฟล์ต้นฉบับ</div>';
      } else {
        listEl.innerHTML = summary.items.map((row) => `
          <div class="cs-diff-row">
            <div>
              <strong>${escapeHtml(row.name)}</strong>
              <div class="muted mono" style="font-size:12px;">${escapeHtml(row.summaryText)}</div>
            </div>
            <div class="row" style="gap:6px;">
              <button type="button" class="btn sm" data-cs-jump="${escapeHtml(row.id)}">ดูตาราง</button>
              <button type="button" class="btn sm danger" data-cs-revert="${escapeHtml(row.id)}">คืนเดิม</button>
            </div>
          </div>
        `).join('');
      }
    }
  }

  function openChangeSummaryModal() {
    const modal = $('changeSummaryModal');
    if (!modal || !meState.editBytes) return;
    renderChangeSummaryModalContent();
    modal.classList.remove('hidden');
  }

  function renderRightGraphPane(item, tblData, diffData) {
    const wb = $('meWorkbench');
    const gp = $('meGraphPane');
    const showBtn = $('meShowGraphBtn');
    const sideBtn = $('meToggleSidebarBtn');
    const expBtn = $('meExpandTableBtn');

    if (wb) {
      wb.classList.toggle('is-sidebar-collapsed', Boolean(meState.sidebarCollapsed && !meState.tableExpanded));
      wb.classList.toggle('is-table-expanded', Boolean(meState.tableExpanded));
    }
    if (sideBtn) {
      sideBtn.textContent = meState.sidebarCollapsed ? '▶ เปิดแผงซ้าย' : '◀ พับแผงซ้าย';
    }
    if (expBtn) {
      expBtn.classList.toggle('active', Boolean(meState.tableExpanded));
      expBtn.textContent = meState.tableExpanded ? '✕ ออกจากเต็มจอ' : '⛶ เต็มจอตาราง';
    }

    const shouldShow = Boolean(
      meState.editBytes &&
      !meState.rawHexView &&
      !meState.factoryQuickView &&
      item &&
      !meState.graphCollapsed &&
      !meState.tableExpanded
    );
    if (wb) wb.classList.toggle('is-two-pane', !shouldShow);
    if (gp) gp.classList.toggle('hidden', !shouldShow);
    if (showBtn) {
      const canShow = Boolean(meState.editBytes && item && (meState.graphCollapsed || meState.tableExpanded));
      showBtn.classList.toggle('hidden', !canShow);
    }

    // Update AI panel for non-table items (constants/flags/patches) as well
    if (item && item.kind !== 'table') {
      renderAiAssistPanel(item, tblData);
    }

    if (!shouldShow) return;

    const activeTab = (item.kind !== 'table') ? 'ai' : (meState.rightDockTab === '3d' ? '3d' : 'ai');
    if ($('meRightTabAiBtn')) $('meRightTabAiBtn').classList.toggle('active', activeTab === 'ai');
    if ($('meRightTab3dBtn')) {
      $('meRightTab3dBtn').classList.toggle('active', activeTab === '3d');
      $('meRightTab3dBtn').disabled = item.kind !== 'table';
    }
    if ($('meRightAiPane')) $('meRightAiPane').classList.toggle('hidden', activeTab !== 'ai');
    if ($('meRight3dPane')) $('meRight3dPane').classList.toggle('hidden', activeTab !== '3d');
    if ($('meAiAssistBtn')) $('meAiAssistBtn').classList.toggle('active', activeTab === 'ai');

    if (activeTab !== '3d' || !tblData) return;

    const p3d = $('me3dPane');
    const pSlice = $('meSlicePane');
    const sliceBtn = $('me3dSliceToggleBtn');
    if (p3d) p3d.classList.toggle('hidden', meState.graphMode !== '3d');
    if (pSlice) pSlice.classList.toggle('hidden', meState.graphMode !== 'slice');
    if (sliceBtn) sliceBtn.textContent = meState.graphMode === 'slice' ? '3D' : 'Slice';

    updateLiveTraceHighlights(item, tblData);
    if (meState.graphMode === 'slice') {
      renderSliceChart(item, tblData, diffData || Engine.computeTableDiff(meState.compareBytes || meState.origBytes, meState.editBytes, item, meState.itemMapByUniqueId));
    } else {
      render3dSurface(item, tblData);
    }
  }

  function renderActiveItem() {
    const item = getActiveItem();
    const emptyEl = $('meEmptyState');
    const stageEl = $('meActiveStage');
    const rawEl = $('meBinRawPanel');
    const qfEl = $('meFactoryPanel');
    const hasBin = Boolean(meState.editBytes && meState.editBytes.length);

    renderOpenTabsBar();

    if (!hasBin) {
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (stageEl) stageEl.classList.add('hidden');
      if (rawEl) rawEl.classList.add('hidden');
      if (qfEl) qfEl.classList.add('hidden');
      renderRightGraphPane(null, null, null);
      updateHeaderAndSaveBar();
      return;
    }

    if (meState.factoryQuickView) {
      if (emptyEl) emptyEl.classList.add('hidden');
      if (stageEl) stageEl.classList.add('hidden');
      if (rawEl) rawEl.classList.add('hidden');
      if (qfEl) qfEl.classList.remove('hidden');
      renderFactoryQuickPanel();
      renderRightGraphPane(null, null, null);
      updateHeaderAndSaveBar();
      return;
    }

    if (qfEl) qfEl.classList.add('hidden');

    if (!item) {
      // Never force raw Hex view — keep clean empty/status panel instead
      if (emptyEl) emptyEl.classList.remove('hidden');
      if (stageEl) stageEl.classList.add('hidden');
      if (rawEl) rawEl.classList.add('hidden');
      renderRightGraphPane(null, null, null);
      updateHeaderAndSaveBar();
      return;
    }

    if (meState.rawHexView) {
      meState.rawHexView = false;
    }

    if (emptyEl) emptyEl.classList.add('hidden');
    if (rawEl) rawEl.classList.add('hidden');
    if (stageEl) stageEl.classList.remove('hidden');

    $('meItemTitle').textContent = item.name || '-';
    $('meItemAddr').textContent = item.address !== undefined ? `0x${Number(item.address).toString(16).toUpperCase().padStart(4, '0')}` : '-';
    $('meItemType').textContent = item.type || (item.kind === 'patch' ? 'PATCH' : 'u8');
    $('meItemUnit').textContent = item.unit || (item.kind === 'flag' ? 'สวิตช์' : '-');
    $('meItemMeta').textContent = [
      item.category ? `หมวด: ${item.category}` : null,
      item.equation ? `สูตร: ${item.equation}` : null,
      item.note || null
    ].filter(Boolean).join(' • ') || 'ตารางมาตรฐาน';

    const tblToolbar = $('meTableToolbar');
    const batchBar = $('meBatchBar');
    const viewArea = $('meViewArea');
    const constPanel = $('meConstantPanel');
    const flagPanel = $('meFlagPanel');
    const patchPanel = $('mePatchPanel');

    tblToolbar.classList.toggle('hidden', item.kind !== 'table');
    batchBar.classList.toggle('hidden', item.kind !== 'table');
    if ($('meZoneBar')) $('meZoneBar').classList.toggle('hidden', item.kind !== 'table');
    if ($('meAfrCollectBar')) $('meAfrCollectBar').classList.toggle('hidden', item.kind !== 'table');
    viewArea.classList.toggle('hidden', item.kind !== 'table');
    constPanel.classList.toggle('hidden', item.kind !== 'constant');
    flagPanel.classList.toggle('hidden', item.kind !== 'flag');
    patchPanel.classList.toggle('hidden', item.kind !== 'patch');
    if ($('meExportCsvBtn')) $('meExportCsvBtn').classList.toggle('hidden', item.kind !== 'table');

    if (item.kind === 'table') {
      const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
      const baseSrc = meState.compareBytes || meState.origBytes;
      const diffData = Engine.computeTableDiff(baseSrc, meState.editBytes, item, meState.itemMapByUniqueId);

      const p2d = $('me2dPane');
      if (p2d) p2d.classList.remove('hidden');
      render2dTable(item, tblData, diffData);
      updateLiveTraceHighlights(item, tblData);
      renderRightGraphPane(item, tblData, diffData);
    } else if (item.kind === 'constant') {
      const curTbl = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
      const origTbl = Cuw.readTable(meState.origBytes, item, meState.itemMapByUniqueId);
      const dec = Number.isInteger(item.decimalpl) ? item.decimalpl : 2;
      $('meConstUnitLbl').textContent = item.unit || 'ค่า';
      $('meConstValueInput').value = Number(curTbl.values[0][0]).toFixed(dec);
      $('meConstOrigVal').textContent = `${Number(origTbl.values[0][0]).toFixed(dec)} ${item.unit || ''}`.trim();
      $('meConstRawMeta').textContent = `Raw ปัจจุบัน: ${curTbl.rawValues[0][0]} • Raw เดิม: ${origTbl.rawValues[0][0]} • สูตร: ${item.equation || 'X'}`;
      renderRightGraphPane(item, null, null);
    } else if (item.kind === 'flag') {
      const onNow = Cuw.readFlag(meState.editBytes, item);
      const onOrig = Cuw.readFlag(meState.origBytes, item);
      $('meFlagStateTitle').textContent = `สถานะปัจจุบัน: ${onNow ? 'เปิดใช้งาน (ON / 1)' : 'ปิดใช้งาน (OFF / 0)'}`;
      $('meFlagMeta').textContent = `สถานะต้นฉบับ: ${onOrig ? 'ON' : 'OFF'} • Mask: 0x${Number(item.mask || 1).toString(16).toUpperCase().padStart(2, '0')}`;
      $('meFlagEnableBtn').classList.toggle('p', !onNow);
      $('meFlagDisableBtn').classList.toggle('p', onNow);
      renderRightGraphPane(item, null, null);
    } else if (item.kind === 'patch') {
      const st = Cuw.readPatchStatus(meState.editBytes, item);
      const stMap = { applied: 'ใช้งาน Patch แล้ว (Applied)', stock: 'ค่าเดิมจากโรงงาน (Stock)', partial: 'ใช้บางส่วน (Partial)', unknown: 'ไม่ตรงกับรูปแบบเดิม/Patch' };
      $('mePatchStatusTitle').textContent = `สถานะ: ${stMap[st] || st}`;
      $('mePatchMeta').textContent = `จำนวนตำแหน่งแก้: ${(item.entries || []).length} จุด`;
      renderRightGraphPane(item, null, null);
    }

    refreshTableErrorAudit();
    updateHeaderAndSaveBar();
  }

  function commitMutation(label, mutatorFn) {
    if (!meState.editBytes) return;
    const before = new Uint8Array(meState.editBytes);
    const res = mutatorFn(meState.editBytes);
    const recorded = meState.history && meState.history.record(before, meState.editBytes, label);
    if (recorded || (res && res.ok)) {
      renderParamTree();
      renderActiveItem();
    }
    return res;
  }

  function applyAutoScanToCurrentBin(reasonNote = '') {
    if (!BinScanner || !meState.editBytes || !meState.editBytes.length) return false;
    const scanned = BinScanner.scanBinForTables(meState.editBytes, {
      fileName: meState.binName || 'factory.bin',
      maxTables: 12
    });
    const items = buildUnifiedItems(scanned);
    if (!items.length) return false;

    meState.xdfPath = '';
    const base = String(meState.binName || 'factory').replace(/\.[^.]+$/, '');
    meState.xdfName = `${base} [Auto-Scan]`;
    meState.xdfDef = scanned;
    meState.allItems = items;
    meState.autoScanFlashConfirmed = false;
    rebuildItemContextMap();
    meState.openTabIds = [];
    meState.rawHexView = false;
    meState.factoryQuickView = false;
    meState.graphCollapsed = false;
    meState.tableExpanded = false;
    meState.rightDockTab = '3d';
    meState.graphMode = '3d';
    meState.selectedCells.clear();

    const firstMap = meState.allItems.find((it) => it.kind === 'table' && it.rows > 1 && it.cols > 1);
    meState.selectedItemId = firstMap ? firstMap.id : meState.allItems[0].id;
    openItemTab(meState.selectedItemId);
    renderParamTree();
    renderActiveItem();
    broadcastXdfFuelAxes();

    if (reasonNote) {
      showXdfBanner(reasonNote, true);
    } else {
      hideXdfBanner();
    }
    const st = scanned.scanStats || {};
    showToastMsg(`สแกนตาราง 2D/3D จากไบต์จริงสำเร็จ: พบ ${st.tableCount || 0} ตาราง • ${st.axisCount || 0} แกน • ${st.constantCount || 0} ค่าเดี่ยว`, 'ok');
    return true;
  }

  async function tryAutoMatchServerXdfForBin(seq, romAnalysis, binName) {
    if (!window.ecuAPI || !window.ecuAPI.ecmLibraryList || !window.ecuAPI.ecmLibraryReadFile) {
      if (meState.autoScanBinSeq === seq && (!meState.xdfDef || meState.xdfDef.encrypted || !meState.allItems.length)) {
        applyAutoScanToCurrentBin();
      }
      return false;
    }
    try {
      const listRes = await window.ecuAPI.ecmLibraryList();
      if (meState.autoScanBinSeq !== seq) return false;
      const entries = (listRes && listRes.ok && Array.isArray(listRes.entries)) ? listRes.entries : [];
      const code = String((romAnalysis && romAnalysis.ecuCode) || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
      const ecmid = String((romAnalysis && romAnalysis.ecmidCompact) || '').toUpperCase().replace(/[^0-9A-F]/g, '');
      const upperName = String(binName || '').toUpperCase();

      const matched = entries.find((e) => {
        if (!e || !e.hasXdf || !e.xdfFile) return false;
        if (ecmid && String(e.ecmidCompact || '').toUpperCase() === ecmid) return true;
        const pc = String(e.partCode || '').toUpperCase();
        if (code && pc && (pc === code || pc.includes(code) || code.includes(pc))) return true;
        if (pc && pc.length >= 5 && upperName.includes(pc)) return true;
        return false;
      });

      if (matched && matched.xdfFile) {
        const xr = await window.ecuAPI.ecmLibraryReadFile({ fileName: matched.xdfFile, asText: true });
        if (meState.autoScanBinSeq !== seq) return false;
        if (xr && xr.ok && xr.text) {
          const ok = loadXdfXml('', matched.xdfFile, xr.text, { fallbackAutoScanOnEncrypted: true });
          if (ok) return true;
        }
      }
    } catch (_) {
      // ignore network error and fall through to local Auto-Scan
    }
    if (meState.autoScanBinSeq === seq && (!meState.xdfDef || meState.xdfDef.encrypted || !meState.allItems.length)) {
      applyAutoScanToCurrentBin();
    }
    return false;
  }

  function loadBinAndMetadata(filePath, fileName, dirPath, bytesArrayLike, opts = {}) {
    const u8 = new Uint8Array(bytesArrayLike || []);
    if (!u8.length) {
      showToastMsg('ไฟล์ .bin ว่างเปล่า', 'bad');
      return;
    }
    meState.autoScanBinSeq += 1;
    const mySeq = meState.autoScanBinSeq;
    meState.binPath = filePath || '';
    meState.binName = fileName || 'rom.bin';
    meState.binDir = dirPath || '';
    meState.origBytes = new Uint8Array(u8);
    meState.editBytes = new Uint8Array(u8);
    meState.romInfo = Rom.inspectHondaRom(u8);
    meState.romAnalysis = EcuDb ? EcuDb.identifyRomFile(u8, meState.binName, meState.binPath) : null;
    if (meState.history) meState.history.clear();
    meState.selectedCells.clear();
    meState.fwPreFlightPassed = false;
    meState.fwPreFlightResult = null;
    meState.fwOverrideBytes = null;
    meState.fwOverrideName = '';
    meState.autoScanFlashConfirmed = false;

    // Clear stale Auto-Scan or encrypted XDF from a previous .bin so the new file gets fresh detection
    if (meState.xdfDef && (meState.xdfDef.isAutoScanned || meState.xdfDef.encrypted)) {
      meState.xdfPath = '';
      meState.xdfName = '';
      meState.xdfDef = null;
      meState.allItems = [];
      meState.selectedItemId = null;
      meState.openTabIds = [];
      rebuildItemContextMap();
    }

    const firstNonTrivial = findFirstNonTrivialOffset(u8);
    meState.firstDataOffset = firstNonTrivial;
    meState.hexPage = firstNonTrivial >= 0 ? Math.floor(firstNonTrivial / 256) : 0;
    meState.hexHighlightOffset = firstNonTrivial >= 0 ? firstNonTrivial : -1;
    const newAddrInput = $('meNewTblAddr');
    if (newAddrInput) {
      delete newAddrInput.dataset.userEdited;
      if (firstNonTrivial >= 0) newAddrInput.value = `0x${firstNonTrivial.toString(16).toUpperCase()}`;
    }

    // 1) Auto-select matching standard XML .xdf from Desktop local library if available
    if (meState.libXdfs.length && (!meState.xdfPath || meState.romAnalysis)) {
      const binMeta = {
        fileName: meState.binName,
        relativePath: meState.binPath,
        ecuCode: meState.romAnalysis ? meState.romAnalysis.ecuCode : '',
        ecuGroup: meState.romAnalysis ? meState.romAnalysis.ecuGroup : ''
      };
      const matches = Rom.findMatchingXdfs(binMeta, meState.libXdfs);
      if (matches && matches.length && !meState.xdfPath) {
        selectLibraryXdf(matches[0].filePath);
      }
    }

    const hasRealXdf = Boolean(meState.xdfDef && !meState.xdfDef.encrypted && !meState.xdfDef.isAutoScanned && meState.allItems.length);
    meState.rawHexView = false;
    meState.factoryQuickView = false;
    if (hasRealXdf) {
      meState.graphCollapsed = false;
      meState.tableExpanded = false;
      meState.rightDockTab = '3d';
      meState.graphMode = '3d';
      if (!getActiveItem() && meState.allItems.length) {
        const firstMap = meState.allItems.find((it) => it.kind === 'table' && it.rows > 1 && it.cols > 1);
        meState.selectedItemId = firstMap ? firstMap.id : meState.allItems[0].id;
        openItemTab(meState.selectedItemId);
      }
    }
    renderParamTree();
    renderActiveItem();
  }

  function loadXdfXml(filePath, fileName, xdfText, opts = {}) {
    try {
      const parsed = Xdf.parseXdf(xdfText);
      if (parsed && (parsed.encrypted || parsed.error)) {
        const encName = fileName || 'definition.xdf';
        const errMsg = parsed.error || `ไฟล์ "${encName}" ถูกล็อก/เข้ารหัสจากผู้สร้างไฟล์ใน TunerPro จึงอ่านตารางไม่ได้ — กรุณาใช้ไฟล์ .xdf ที่ไม่ได้ล็อกรหัส`;
        meState.xdfPath = '';
        meState.xdfName = encName;
        meState.xdfDef = parsed;
        meState.allItems = [];
        rebuildItemContextMap();
        meState.selectedItemId = null;
        meState.openTabIds = [];
        meState.selectedCells.clear();
        meState.rawHexView = false;
        renderParamTree();
        renderActiveItem();
        showXdfBanner(errMsg, false);
        showToastMsg(errMsg, 'bad');
        return false;
      }

      const items = buildUnifiedItems(parsed);
      if (!items.length) {
        meState.xdfPath = '';
        meState.xdfName = fileName || '';
        meState.xdfDef = null;
        meState.allItems = [];
        rebuildItemContextMap();
        meState.selectedItemId = null;
        meState.rawHexView = false;
        renderParamTree();
        renderActiveItem();
        const msg = `ไฟล์ "${fileName || '.xdf'}" ไม่มีตาราง XDFTABLE / XDFCONSTANT / XDFFLAG ที่อ่านได้`;
        showXdfBanner(msg, false);
        showToastMsg(msg, 'warn');
        return false;
      }

      meState.xdfPath = filePath || '';
      meState.xdfName = fileName || 'definition.xdf';
      meState.xdfDef = parsed;
      meState.allItems = items;
      meState.autoScanFlashConfirmed = false;
      rebuildItemContextMap();
      meState.openTabIds = [];
      meState.rawHexView = false;
      meState.factoryQuickView = false;
      meState.graphCollapsed = false;
      meState.tableExpanded = false;
      meState.rightDockTab = '3d';
      meState.graphMode = '3d';
      meState.selectedCells.clear();
      // Prefer selecting a 2D map (Fuel/Ignition) first if available
      const firstMap = meState.allItems.find((it) => it.kind === 'table' && it.rows > 1 && it.cols > 1);
      meState.selectedItemId = firstMap ? firstMap.id : meState.allItems[0].id;
      openItemTab(meState.selectedItemId);
      renderParamTree();
      renderActiveItem();
      broadcastXdfFuelAxes();
      if (!opts.silent) {
        showToastMsg(`โหลด .xdf แท้สำเร็จ: พบ ${meState.allItems.length} ตาราง/พารามิเตอร์`, 'ok');
      }
      return true;
    } catch (err) {
      const msg = err.message || 'ไม่สามารถอ่านไฟล์ .xdf นี้ได้';
      showXdfBanner(msg, false);
      showToastMsg(msg, 'bad');
      return false;
    }
  }

  async function selectLibraryBin(filePath) {
    if (!filePath) return;
    const res = await window.ecuAPI.romLibraryReadFile({ filePath });
    if (!res || !res.ok) {
      showToastMsg((res && res.error) || 'เปิดไฟล์ .bin ไม่สำเร็จ', 'bad');
      return;
    }
    loadBinAndMetadata(res.filePath, res.fileName, res.dirPath, res.bytes);
    showToastMsg(`เปิดไฟล์ .bin: ${res.fileName}`, 'ok');
  }

  async function selectLibraryXdf(filePath) {
    if (!filePath) return;
    const res = await window.ecuAPI.romLibraryReadFile({ filePath, asText: true });
    if (!res || !res.ok) {
      showToastMsg((res && res.error) || 'เปิดไฟล์ .xdf ไม่สำเร็จ', 'bad');
      return;
    }
    loadXdfXml(res.filePath, res.fileName, res.text);
  }

  function populateLibraryDropdowns(binFiles, xdfFiles) {
    meState.libBins = Array.isArray(binFiles) ? binFiles : [];
    meState.libXdfs = Array.isArray(xdfFiles) ? xdfFiles : [];

    const binSel = $('meLibBinSelect');
    if (binSel) {
      const cur = meState.binPath;
      let opts = '<option value="">-- เลือกไฟล์ .bin จากคลัง หรือกดเปิดไฟล์ --</option>';
      meState.libBins.forEach((b) => {
        const tag = b.ecuCode ? `[${b.ecuCode}] ` : '';
        opts += `<option value="${escapeHtml(b.filePath)}">${escapeHtml(tag + b.fileName)} (${b.sizeKb} KB)</option>`;
      });
      binSel.innerHTML = opts;
      if (cur && meState.libBins.some((b) => b.filePath === cur)) binSel.value = cur;
    }

    const xdfSel = $('meLibXdfSelect');
    if (xdfSel) {
      const cur = meState.xdfPath;
      let opts = '<option value="">-- เลือกไฟล์ .xdf จากคลัง หรือกดเปิดไฟล์ --</option>';
      meState.libXdfs.forEach((x) => {
        const tag = x.ecuCode ? `[${x.ecuCode}] ` : '';
        opts += `<option value="${escapeHtml(x.filePath)}">${escapeHtml(tag + x.fileName)}</option>`;
      });
      xdfSel.innerHTML = opts;
      if (cur && meState.libXdfs.some((x) => x.filePath === cur)) xdfSel.value = cur;
    }
  }

  async function saveEditedRom() {
    if (!meState.editBytes || !meState.editBytes.length) return;
    const forceFix = Boolean($('meForceChecksumCheckbox') && $('meForceChecksumCheckbox').checked);
    const smartRes = Engine.applySmartChecksum(meState.origBytes, meState.editBytes, meState.xdfDef, { forceFix });

    if (smartRes.mode === 'skip-nonstandard') {
      const okProceed = window.confirm(
        `${smartRes.message}\n\nระบบจะบันทึกเฉพาะไบต์ตารางที่คุณแก้ไขโดยไม่แก้ไบต์ Checksum ต้องการบันทึกไฟล์ใหม่หรือไม่?`
      );
      if (!okProceed) return;
    }

    const saveRes = await window.ecuAPI.saveNewBin({
      title: 'บันทึกไฟล์จูนเป็นไฟล์ใหม่ (.bin — ไม่ทับไฟล์เดิม)',
      defaultDir: meState.binDir || undefined,
      originalPath: meState.binPath || undefined,
      originalName: meState.binName || 'tuned_ecu.bin',
      protectedPaths: meState.binPath ? [meState.binPath] : [],
      bytes: Array.from(smartRes.bytes)
    });

    if (!saveRes || saveRes.canceled) return;
    if (!saveRes.ok) {
      window.alert(saveRes.error || 'บันทึกไฟล์ไม่สำเร็จ');
      return;
    }

    showToastMsg(`บันทึกไฟล์ใหม่สำเร็จ: ${saveRes.fileName} (${smartRes.applied ? 'แก้ Checksum แล้ว' : 'คง Checksum เดิม'})`, 'ok');
  }

  // ---------- ECM Library (111 Models — Synced in BOTH #tab-tune Drawer & #tab-ecui Sub-Tab) ----------
  function renderEcmLibraryModalTable() {
    const q = meState.ecmLibSearch.trim().toLowerCase();
    const flt = meState.ecmLibFilter;

    const list = (meState.ecmLibEntries || []).filter((e) => {
      if (flt === 'ready' && !e.ready) return false;
      if (flt === 'keihin' && String(e.vendor || '').toLowerCase() !== 'keihin') return false;
      if (flt === 'shindengen' && String(e.vendor || '').toLowerCase() !== 'shindengen') return false;
      if (!q) return true;
      const hay = `${e.ecmidCompact} ${e.ecmidHex} ${e.partCode} ${e.partNumber} ${e.model} ${e.vendor} ${e.binFile} ${e.xdfFile}`.toLowerCase();
      return hay.includes(q);
    });

    const readyCount = (meState.ecmLibEntries || []).filter((e) => e.ready).length;
    const subText = `พบ ${list.length} รุ่น (จากทั้งหมด ${meState.ecmLibEntries.length} รุ่น • มีไฟล์พร้อมเปิด ${readyCount} รุ่น)${meState.ecmLibIsAdmin ? ' • สิทธิ์ Admin: อัปโหลดคู่ .bin/.xdf เก็บเข้าคลังได้ทันที' : ''}`;
    if ($('ecmLibSub')) $('ecmLibSub').textContent = subText;
    if ($('tuneLibSub')) $('tuneLibSub').textContent = subText;

    const rowsHtml = !list.length
      ? '<tr><td colspan="6" class="muted" style="text-align:center; padding:18px;">ไม่พบรุ่นกล่องที่ตรงกับคำค้นหา</td></tr>'
      : list.map((e) => {
          const filesHtml = e.ready
            ? `<div class="mono" style="font-size:11px;">` +
                `${e.hasXdf ? `<div>XDF: ${escapeHtml(e.xdfFile)}</div>` : ''}` +
                `${e.hasBin ? `<div>BIN: ${escapeHtml(e.binFile)}</div>` : ''}` +
              `</div>`
            : `<span class="muted" style="font-size:11.5px;">ยังไม่มีไฟล์ในคลัง</span>`;

          const loadBtn = e.ready
            ? `<button type="button" class="btn sm me-btn-ecm-lib" data-ecmlib-load="${escapeHtml(e.key)}">เปิดจูนทันที</button>`
            : '';
          const adminBtns = meState.ecmLibIsAdmin
            ? `<button type="button" class="btn sm" data-ecmlib-up="${escapeHtml(e.key)}">${e.ready ? 'อัปเดตไฟล์' : 'อัปโหลด .bin/.xdf'}</button>` +
              (e.ready ? ` <button type="button" class="btn sm danger" data-ecmlib-del="${escapeHtml(e.key)}">ลบ</button>` : '')
            : '';

          return `
            <tr>
              <td class="mono"><strong>${escapeHtml(e.ecmidCompact)}</strong></td>
              <td><div><strong>${escapeHtml(e.partNumber)}</strong></div><div class="muted" style="font-size:11.5px;">${escapeHtml(e.model)} (${escapeHtml(e.year || '-')})</div></td>
              <td>${escapeHtml(e.vendor)}</td>
              <td class="mono">${escapeHtml(e.sizeKb)} KB</td>
              <td>${filesHtml}</td>
              <td><div class="row" style="gap:5px; flex-wrap:wrap;">${loadBtn}${adminBtns}</div></td>
            </tr>
          `;
        }).join('');

    if ($('ecmLibTableBody')) $('ecmLibTableBody').innerHTML = rowsHtml;
    if ($('tuneLibTableBody')) $('tuneLibTableBody').innerHTML = rowsHtml;
  }

  async function refreshEcmLibraryData() {
    if (!window.ecuAPI.ecmLibraryList) return;
    const res = await window.ecuAPI.ecmLibraryList();
    if (res && res.ok) {
      meState.ecmLibEntries = Array.isArray(res.entries) ? res.entries : [];
      meState.ecmLibIsAdmin = Boolean(res.isAdmin);
    }
    renderEcmLibraryModalTable();
  }

  async function openEcmLibraryModal(prefillSearch = '') {
    window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'tune' } }));
    if ($('tuneEcmLibDrawer')) $('tuneEcmLibDrawer').classList.remove('hidden');
    if ($('tuneLibUploadDrawer')) $('tuneLibUploadDrawer').classList.add('hidden');
    if (typeof prefillSearch === 'string' && prefillSearch.trim()) {
      meState.ecmLibSearch = prefillSearch.trim();
      meState.ecmLibFilter = 'all';
      if ($('tuneLibSearchInput')) $('tuneLibSearchInput').value = meState.ecmLibSearch;
      document.querySelectorAll('[data-tunelib-filter]').forEach((b) => {
        b.classList.toggle('active', b.dataset.tunelibFilter === 'all');
      });
    }
    await refreshEcmLibraryData();
  }

  function closeEcmLibraryModal() {
    // ECM Library now lives inside the dedicated #tab-ecui tab
  }

  async function loadEcmLibraryEntry(key) {
    const entry = (meState.ecmLibEntries || []).find((e) => e.key === key);
    if (!entry) return;
    let loadedAny = false;
    let xdfLoadedOk = false;
    if (entry.hasBin && entry.binFile) {
      const binRes = await window.ecuAPI.ecmLibraryReadFile({ fileName: entry.binFile, asText: false });
      if (binRes && binRes.ok) {
        loadBinAndMetadata('', binRes.fileName, '', binRes.bytes);
        loadedAny = true;
      } else {
        showToastMsg((binRes && binRes.error) || 'โหลดไฟล์ .bin ไม่สำเร็จ', 'bad');
      }
    }
    if (entry.hasXdf && entry.xdfFile) {
      const xdfRes = await window.ecuAPI.ecmLibraryReadFile({ fileName: entry.xdfFile, asText: true });
      if (xdfRes && xdfRes.ok) {
        xdfLoadedOk = loadXdfXml('', xdfRes.fileName, xdfRes.text);
        loadedAny = true;
      } else {
        showToastMsg((xdfRes && xdfRes.error) || 'โหลดไฟล์ .xdf ไม่สำเร็จ', 'bad');
      }
    }
    if (loadedAny) {
      if ($('tuneEcmLibDrawer')) $('tuneEcmLibDrawer').classList.add('hidden');
      window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'tune' } }));
      showToastMsg(
        xdfLoadedOk
          ? `เปิดชุด ${entry.partNumber} (${entry.model}) ในหน้าเขียน/จูนไฟล์สำเร็จ`
          : `โหลดไฟล์ .bin รุ่น ${entry.partNumber} (${entry.model}) แล้ว — เปิดไฟล์ .xdf มาตรฐานคู่กันเพื่อดูตาราง`,
        xdfLoadedOk ? 'ok' : 'info'
      );
    }
  }

  function closeFactoryFilesModal() {
    const modal = $('factoryFilesModal');
    if (modal) modal.classList.add('hidden');
  }

  function renderFactoryFilesModalList() {
    const listEl = $('factoryFilesList');
    const cntEl = $('factoryFilesCount');
    if (!listEl) return;
    const q = String(($('factoryFilesSearch') && $('factoryFilesSearch').value) || '').trim().toLowerCase();
    const allReady = (meState.ecmLibEntries || []).filter((e) => e && e.hasBin && e.binFile);
    const filtered = allReady.filter((e) => {
      if (!q) return true;
      const hay = `${e.model || ''} ${e.partCode || ''} ${e.partNumber || ''} ${e.ecmidCompact || ''} ${e.vendor || ''} ${e.binFile || ''}`.toLowerCase();
      return hay.includes(q);
    });
    if (cntEl) cntEl.textContent = String(allReady.length);

    if (!allReady.length) {
      listEl.innerHTML = `
        <div class="factory-file-row">
          <div>
            <div class="factory-file-title">ยังไม่มีไฟล์โรงงาน (.bin) อัปโหลดไว้ในคลัง ECM Library</div>
            <div class="factory-file-meta">กดปุ่ม "📂 เลือกไฟล์ .bin จากเครื่อง" ด้านบนเพื่อเปิดไฟล์โรงงานเป็นตาราง 2D/3D ได้ทันที หรือกด "เปิดคลัง ECM Library" เพื่ออัปโหลดไฟล์เข้าคลัง</div>
          </div>
        </div>
      `;
      return;
    }

    if (!filtered.length) {
      listEl.innerHTML = '<div class="muted" style="font-size:12.5px; padding:10px;">ไม่พบรุ่นที่ตรงกับคำค้นหา</div>';
      return;
    }

    listEl.innerHTML = filtered.map((e) => {
      const badge = e.hasXdf
        ? '<span class="st-pill st-ok">มี .bin + .xdf คู่กัน</span>'
        : '<span class="st-pill st-warn">มี .bin • สแกน 2D/3D อัตโนมัติ</span>';
      return `
        <div class="factory-file-row">
          <div>
            <div class="factory-file-title">${escapeHtml(e.model || '-')} <span class="mono" style="opacity:.8;">(${escapeHtml(e.partNumber || e.partCode || '-')})</span></div>
            <div class="factory-file-meta mono">ECMID: ${escapeHtml(e.ecmidCompact || '-')} • ${escapeHtml(e.vendor || '-')} • ${escapeHtml(String(e.sizeKb || '-'))} KB • ${escapeHtml(e.binFile || '')}</div>
          </div>
          <div class="row" style="gap:8px; align-items:center; flex-wrap:wrap;">
            ${badge}
            <button type="button" class="btn p sm me-btn-factory" data-factory-open="${escapeHtml(e.key)}">เปิดตาราง 2D/3D เลย</button>
          </div>
        </div>
      `;
    }).join('');
  }

  async function openFactoryFilesModal() {
    const modal = $('factoryFilesModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    if ($('factoryFilesList')) {
      $('factoryFilesList').innerHTML = '<div class="muted" style="font-size:12.5px; padding:12px;">กำลังโหลดรายการไฟล์โรงงานในคลัง...</div>';
    }
    await refreshEcmLibraryData();
    renderFactoryFilesModalList();
  }

  function readFileAsBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const str = String(reader.result || '');
        const comma = str.indexOf(',');
        resolve(comma >= 0 ? str.slice(comma + 1) : str);
      };
      reader.onerror = () => reject(new Error('อ่านไฟล์ไม่สำเร็จ'));
      reader.readAsDataURL(file);
    });
  }

  function updateAutotuneButtonsUI() {
    const tBtn = $('meAutotuneToggleBtn');
    const aBtn = $('meApplyAutotuneBtn');
    const recBtn = $('meAfrRecBtn');
    const applyBarBtn = $('meAfrApplyBarBtn');
    const csvBtn = $('meAfrExportCsvBtn');
    const clearBtn = $('meAfrClearBtn');
    const pill = $('meAfrSourcePill');
    const s = meState.autotuneSession;
    const isOn = Boolean(s && s.active);
    const cellCount = s && s.cells ? Object.keys(s.cells).length : 0;
    const sampleCount = s ? (s.totalSamples || 0) : 0;
    const readyCells = s && s.cells ? Object.values(s.cells).filter((c) => c && c.hits >= 3).length : 0;

    if (tBtn) {
      tBtn.textContent = isOn ? 'หยุดเก็บ Autotune' : 'เริ่มเก็บ Autotune';
      tBtn.classList.toggle('danger', isOn);
    }
    if (aBtn) {
      aBtn.textContent = `ปรับกราฟอัตโนมัติ (${cellCount} จุด | ${sampleCount})`;
      aBtn.disabled = !s || cellCount === 0;
    }
    if (recBtn) {
      recBtn.textContent = isOn ? '⏹ หยุดเก็บ AFR' : '● เก็บ AFR';
      recBtn.classList.toggle('is-rec', isOn);
    }
    if (applyBarBtn) {
      applyBarBtn.disabled = !s || cellCount === 0;
      applyBarBtn.textContent = readyCells > 0
        ? `⚡ ปรับน้ำมันตาม AFR (${readyCells} ช่อง • ±5%)`
        : '⚡ ปรับน้ำมันตาม AFR (±5%)';
    }
    if (csvBtn) csvBtn.disabled = !s || cellCount === 0;
    if (clearBtn) clearBtn.disabled = !s || cellCount === 0;
    if (pill) {
      const wbSt = window.__PND_WIDEBAND_STATE__ || null;
      const wbReady = Boolean(wbSt && wbSt.connected && wbSt.status === 'ready' && Number.isFinite(wbSt.afr));
      const isWb = wbReady || meState.lastAfrSource === 'wideband';
      const protoTag = wbSt && wbSt.connected && wbSt.protocol ? ` (${String(wbSt.protocol).toUpperCase()})` : '';
      const srcLbl = isWb
        ? `🎯 Wideband AFR แท้${protoTag}`
        : (meState.lastAfrSource === 'narrowband' ? 'O2 เดิม (ประมาณ)' : (isOn ? 'กำลังรอสัญญาณ AFR/O2' : 'รอสัญญาณ'));
      pill.textContent = `${srcLbl} • ${cellCount} ช่อง (${sampleCount} Hit)`;
      pill.classList.toggle('is-wideband', isWb);
    }
  }

  function syncWidebandQuickUi(wbSt) {
    const btn = $('meWbQuickConnectBtn');
    const livePill = $('meWbLivePill');
    const st = wbSt || window.__PND_WIDEBAND_STATE__ || null;
    const connected = Boolean(st && st.connected);
    if (btn) {
      btn.classList.toggle('is-connected', connected);
      btn.textContent = connected
        ? `🔌 ตัด Wideband (${String(st.protocol || 'WB').toUpperCase()})`
        : '🎯 เชื่อม Wideband';
    }
    if (livePill) {
      if (!connected) {
        livePill.classList.add('hidden');
        livePill.textContent = 'WB: —';
      } else {
        livePill.classList.remove('hidden');
        if (st.status === 'ready' && Number.isFinite(st.afr)) {
          livePill.textContent = `WB: ${st.afr.toFixed(2)} (λ${Number(st.lambda || 0).toFixed(3)})`;
        } else {
          livePill.textContent = `WB: ${st.statusText || 'รอสัญญาณ...'}`;
        }
      }
    }
    updateAutotuneButtonsUI();
  }

  function setLiveBar(id, pct) {
    const el = $(id);
    if (!el) return;
    const p = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
    el.style.width = `${p.toFixed(1)}%`;
  }

  function updateLiveRibbonUI(sample) {
    const battCell = $('meLiveBattCell');
    const ectCell = $('meLiveEctCell');
    if (!sample) {
      if ($('meLiveRpm')) $('meLiveRpm').textContent = '—';
      if ($('meLiveTps')) $('meLiveTps').textContent = '—';
      if ($('meLiveAfr')) $('meLiveAfr').textContent = '—';
      if ($('meLiveIgn')) $('meLiveIgn').textContent = '—';
      if ($('meLiveInj')) $('meLiveInj').textContent = '—';
      if ($('meLiveBatt')) $('meLiveBatt').textContent = '—';
      if ($('meLiveEct')) $('meLiveEct').textContent = '—';
      setLiveBar('meLiveRpmBar', 0);
      setLiveBar('meLiveTpsBar', 0);
      setLiveBar('meLiveAfrBar', 0);
      setLiveBar('meLiveIgnBar', 0);
      setLiveBar('meLiveInjBar', 0);
      setLiveBar('meLiveBattBar', 0);
      setLiveBar('meLiveEctBar', 0);
      if (battCell) battCell.classList.remove('is-warn', 'is-bad');
      if (ectCell) ectCell.classList.remove('is-warn', 'is-bad');
      return;
    }

    const rpmOk = Number.isFinite(Number(sample.rpm));
    if ($('meLiveRpm')) $('meLiveRpm').textContent = rpmOk ? Math.round(sample.rpm) : '—';
    setLiveBar('meLiveRpmBar', rpmOk ? (Number(sample.rpm) / 12000) * 100 : 0);

    const tpsOk = Number.isFinite(Number(sample.throttle));
    if ($('meLiveTps')) $('meLiveTps').textContent = tpsOk ? Number(sample.throttle).toFixed(1) : '—';
    setLiveBar('meLiveTpsBar', tpsOk ? Number(sample.throttle) : 0);

    const derivedAfr = Engine && Engine.deriveSampleAfr ? Engine.deriveSampleAfr(sample) : null;
    const o2Ok = Number.isFinite(Number(sample.o2Voltage));
    if ($('meLiveAfr')) {
      $('meLiveAfr').textContent = Number.isFinite(derivedAfr)
        ? derivedAfr.toFixed(2)
        : (o2Ok ? `${Number(sample.o2Voltage).toFixed(3)}V` : '—');
    }
    setLiveBar('meLiveAfrBar', Number.isFinite(derivedAfr) ? ((derivedAfr - 10) / 8) * 100 : (o2Ok ? Number(sample.o2Voltage) * 100 : 0));

    const ignOk = Number.isFinite(Number(sample.timing));
    if ($('meLiveIgn')) $('meLiveIgn').textContent = ignOk ? Number(sample.timing).toFixed(1) : '—';
    setLiveBar('meLiveIgnBar', ignOk ? (Number(sample.timing) / 45) * 100 : 0);

    const injOk = Number.isFinite(Number(sample.injectorMs));
    if ($('meLiveInj')) $('meLiveInj').textContent = injOk ? Number(sample.injectorMs).toFixed(2) : '—';
    setLiveBar('meLiveInjBar', injOk ? (Number(sample.injectorMs) / 15) * 100 : 0);

    const battVal = Number(sample.voltage);
    const battOk = Number.isFinite(battVal) && battVal > 0;
    if ($('meLiveBatt')) $('meLiveBatt').textContent = battOk ? battVal.toFixed(1) : '—';
    setLiveBar('meLiveBattBar', battOk ? ((battVal - 10) / 5) * 100 : 0);
    if (battCell) {
      battCell.classList.toggle('is-bad', battOk && (battVal < 11.8 || battVal > 15.2));
      battCell.classList.toggle('is-warn', battOk && battVal >= 11.8 && battVal < 12.2);
    }

    const ectVal = Number(sample.coolant);
    const ectOk = Number.isFinite(ectVal);
    if ($('meLiveEct')) $('meLiveEct').textContent = ectOk ? Math.round(ectVal) : '—';
    setLiveBar('meLiveEctBar', ectOk ? ((ectVal - 20) / 100) * 100 : 0);
    if (ectCell) {
      ectCell.classList.toggle('is-bad', ectOk && ectVal >= 108);
      ectCell.classList.toggle('is-warn', ectOk && ectVal >= 98 && ectVal < 108);
    }
  }

  function startInlineCellEdit(r, c, initialChar = '') {
    const item = getActiveItem();
    if (!item || item.kind !== 'table' || !meState.editBytes) return;
    const wrap = $('meTableWrap');
    const td = wrap && wrap.querySelector(`td[data-r="${r}"][data-c="${c}"]`);
    if (!td || meState.editingCell) return;

    const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
    if ((tblData.errors && tblData.errors[r] && tblData.errors[r][c]) || !Number.isFinite(Number(tblData.values[r][c]))) {
      showToastMsg('ช่องนี้มีสถานะ ERR (ที่อยู่เกินขนาดไฟล์หรือสูตรผิด) แก้ไขไม่ได้', 'bad');
      return;
    }

    meState.editingCell = { r, c };
    const dec = Number.isInteger(item.decimalpl) ? item.decimalpl : 2;
    const curVal = Number(tblData.values[r][c]).toFixed(dec);

    const inp = document.createElement('input');
    inp.type = 'number';
    inp.step = 'any';
    inp.className = 'hm-edit-input';
    inp.value = initialChar !== '' ? initialChar : curVal;
    td.textContent = '';
    td.appendChild(inp);
    inp.focus();
    if (initialChar === '') inp.select();

    const finish = (commit) => {
      if (!meState.editingCell) return;
      const newVal = Number(inp.value);
      meState.editingCell = null;
      if (commit && Number.isFinite(newVal)) {
        commitMutation(`แก้ช่อง [${r + 1},${c + 1}]`, (bytes) => {
          const ok = Cuw.writeTableCell(bytes, item, r, c, newVal, meState.itemMapByUniqueId);
          return { ok };
        });
      } else {
        renderActiveItem();
      }
    };

    inp.addEventListener('blur', () => finish(true));
    inp.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        finish(true);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        finish(false);
      }
    });
  }

  function bindEvents() {
    if ($('meOpenBinBtn')) {
      $('meOpenBinBtn').addEventListener('click', async () => {
        try {
          const res = await window.ecuAPI.openFile({
            title: 'เลือกไฟล์ .bin ต้นฉบับสำหรับเขียน/จูน',
            filters: [
              { name: 'ECU Binary (.bin)', extensions: ['bin'] }
            ]
          });
          if (!res || res.canceled) {
            if (res && res.error) {
              showXdfBanner(`เปิดไฟล์ .bin ไม่สำเร็จ: ${res.error}`, false);
              showToastMsg(`เปิดไฟล์ .bin ไม่สำเร็จ: ${res.error}`, 'bad');
            }
            return;
          }
          if (!hasFileExt(res.fileName, '.bin')) {
            showXdfBanner('อนุญาตเฉพาะไฟล์ .bin เท่านั้น', false);
            showToastMsg('อนุญาตเฉพาะไฟล์ .bin เท่านั้น', 'bad');
            return;
          }
          loadBinAndMetadata(res.filePath, res.fileName, res.dirPath, res.bytes);
          showToastMsg(`เปิดไฟล์ .bin: ${res.fileName}`, 'ok');
        } catch (err) {
          const msg = `เปิดไฟล์ .bin ไม่สำเร็จ: ${err.message || err}`;
          showXdfBanner(msg, false);
          showToastMsg(msg, 'bad');
        }
      });
    }

    if ($('meOpenXdfBtn')) {
      $('meOpenXdfBtn').addEventListener('click', async () => {
        try {
          const res = await window.ecuAPI.openFile({
            title: 'เลือกไฟล์นิยามตาราง (.xdf)',
            asText: true,
            filters: [
              { name: 'TunerPro XDF (.xdf)', extensions: ['xdf'] }
            ]
          });
          if (!res || res.canceled) {
            if (res && res.error) {
              showXdfBanner(`เปิดไฟล์ .xdf ไม่สำเร็จ: ${res.error}`, false);
              showToastMsg(`เปิดไฟล์ .xdf ไม่สำเร็จ: ${res.error}`, 'bad');
            }
            return;
          }
          if (!hasFileExt(res.fileName, '.xdf')) {
            showXdfBanner('อนุญาตเฉพาะไฟล์ .xdf เท่านั้น', false);
            showToastMsg('อนุญาตเฉพาะไฟล์ .xdf เท่านั้น', 'bad');
            return;
          }
          loadXdfXml(res.filePath, res.fileName, res.text);
        } catch (err) {
          const msg = `เปิดไฟล์ .xdf ไม่สำเร็จ: ${err.message || err}`;
          showXdfBanner(msg, false);
          showToastMsg(msg, 'bad');
        }
      });
    }

    if ($('meCompareBinBtn')) {
      $('meCompareBinBtn').addEventListener('click', async () => {
        try {
          const res = await window.ecuAPI.openFile({
            title: 'เลือกไฟล์ .bin ต้นฉบับสำหรับเปรียบเทียบ',
            filters: [
              { name: 'ECU Binary (.bin)', extensions: ['bin'] }
            ]
          });
          if (!res || res.canceled) {
            if (res && res.error) showToastMsg(`เปิดไฟล์เทียบไม่สำเร็จ: ${res.error}`, 'bad');
            return;
          }
          if (!hasFileExt(res.fileName, '.bin')) {
            showToastMsg('อนุญาตเฉพาะไฟล์ .bin เท่านั้น', 'bad');
            return;
          }
          meState.compareBytes = new Uint8Array(res.bytes || []);
          meState.compareName = res.fileName;
          renderActiveItem();
          showToastMsg(`เปรียบเทียบกับ: ${res.fileName}`, 'ok');
        } catch (err) {
          showToastMsg(`เปิดไฟล์เทียบไม่สำเร็จ: ${err.message || err}`, 'bad');
        }
      });
    }

    if ($('meToggleHexBtn')) {
      $('meToggleHexBtn').addEventListener('click', () => {
        if (!meState.editBytes || !meState.editBytes.length) return;
        meState.factoryQuickView = false;
        if (!getActiveItem()) {
          meState.rawHexView = true;
        } else {
          meState.rawHexView = !meState.rawHexView;
        }
        renderActiveItem();
      });
    }

    if ($('meFactoryQuickBtn')) {
      $('meFactoryQuickBtn').addEventListener('click', () => {
        if (!meState.editBytes || !meState.editBytes.length) return;
        meState.factoryQuickView = !meState.factoryQuickView;
        if (meState.factoryQuickView) meState.rawHexView = false;
        renderActiveItem();
      });
    }

    if ($('meQuickToProBtn')) {
      $('meQuickToProBtn').addEventListener('click', () => {
        meState.factoryQuickView = false;
        if (!getActiveItem() && meState.allItems.length) {
          const firstMap = meState.allItems.find((it) => it.kind === 'table' && it.rows > 1 && it.cols > 1);
          meState.selectedItemId = firstMap ? firstMap.id : meState.allItems[0].id;
          openItemTab(meState.selectedItemId);
        }
        renderParamTree();
        renderActiveItem();
      });
    }

    if ($('meCloseBinBtn')) $('meCloseBinBtn').addEventListener('click', () => closeBinFile(false));
    if ($('meSlotCloseBinBtn')) $('meSlotCloseBinBtn').addEventListener('click', () => closeBinFile(false));
    if ($('meCloseXdfBtn')) $('meCloseXdfBtn').addEventListener('click', () => closeXdfFile());
    if ($('meSlotCloseXdfBtn')) $('meSlotCloseXdfBtn').addEventListener('click', () => closeXdfFile());
    if ($('meCloseAllBtn')) $('meCloseAllBtn').addEventListener('click', () => closeAllFiles(false));

    if ($('meEmptyOpenBinBtn')) {
      $('meEmptyOpenBinBtn').addEventListener('click', () => {
        if ($('meOpenBinBtn')) $('meOpenBinBtn').click();
      });
    }
    if ($('meEmptyOpenXdfBtn')) {
      $('meEmptyOpenXdfBtn').addEventListener('click', () => {
        if ($('meOpenXdfBtn')) $('meOpenXdfBtn').click();
      });
    }
    if ($('meEmptyGoEcuiBtn')) {
      $('meEmptyGoEcuiBtn').addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'ecui' } }));
      });
    }
    if ($('meQfOpenBinBtn')) {
      $('meQfOpenBinBtn').addEventListener('click', () => {
        if ($('meOpenBinBtn')) $('meOpenBinBtn').click();
      });
    }
    if ($('meQfOpenXdfBtn')) {
      $('meQfOpenXdfBtn').addEventListener('click', () => {
        if ($('meOpenXdfBtn')) $('meOpenXdfBtn').click();
      });
    }
    if ($('ecuiGoTuneTabBtn')) {
      $('ecuiGoTuneTabBtn').addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'tune' } }));
      });
    }

    if ($('meQfGoHexBtn')) {
      $('meQfGoHexBtn').addEventListener('click', () => {
        meState.factoryQuickView = false;
        meState.rawHexView = true;
        renderActiveItem();
      });
    }

    // Delegated handler for Quick Factory Tuning cards
    if ($('meFactoryPanel')) {
      $('meFactoryPanel').addEventListener('click', (e) => {
        const target = e.target;
        const deltaBtn = target.closest('[data-qf-const-delta]');
        if (deltaBtn) {
          const id = deltaBtn.dataset.qfTarget;
          const item = meState.allItems.find((it) => it.id === id);
          if (!item || !meState.editBytes) return;
          const curTbl = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
          const next = Number(curTbl.values[0][0]) + Number(deltaBtn.dataset.qfConstDelta || 0);
          commitMutation(`ปรับ ${item.name}`, (bytes) => ({ ok: Cuw.writeTableCell(bytes, item, 0, 0, next, meState.itemMapByUniqueId) }));
          return;
        }
        const saveBtn = target.closest('[data-qf-const-save]');
        if (saveBtn) {
          const id = saveBtn.dataset.qfConstSave;
          const item = meState.allItems.find((it) => it.id === id);
          const inp = $('meFactoryPanel').querySelector(`[data-qf-const-inp="${id}"]`);
          const v = inp ? Number(inp.value) : NaN;
          if (!item || !Number.isFinite(v)) {
            showToastMsg('กรุณากรอกตัวเลขที่ถูกต้อง', 'warn');
            return;
          }
          commitMutation(`แก้ ${item.name}`, (bytes) => ({ ok: Cuw.writeTableCell(bytes, item, 0, 0, v, meState.itemMapByUniqueId) }));
          return;
        }
        const pctBtn = target.closest('[data-qf-map-pct]');
        if (pctBtn) {
          const id = pctBtn.dataset.qfTarget;
          const item = meState.allItems.find((it) => it.id === id);
          if (!item || !meState.editBytes) return;
          const allKeys = new Set();
          for (let r = 0; r < item.rows; r++) {
            for (let c = 0; c < item.cols; c++) allKeys.add(`${r},${c}`);
          }
          const pct = Number(pctBtn.dataset.qfMapPct || 0);
          commitMutation(`ปรับ ${item.name} (${pct >= 0 ? '+' : ''}${pct}%)`, (bytes) =>
            Engine.applyBatchEdit(bytes, item, allKeys, 'pct', pct, meState.itemMapByUniqueId)
          );
          return;
        }
        const addBtn = target.closest('[data-qf-map-add]');
        if (addBtn) {
          const id = addBtn.dataset.qfTarget;
          const item = meState.allItems.find((it) => it.id === id);
          if (!item || !meState.editBytes) return;
          const allKeys = new Set();
          for (let r = 0; r < item.rows; r++) {
            for (let c = 0; c < item.cols; c++) allKeys.add(`${r},${c}`);
          }
          const deg = Number(addBtn.dataset.qfMapAdd || 0);
          commitMutation(`ปรับ ${item.name} (${deg >= 0 ? '+' : ''}${deg}°)`, (bytes) =>
            Engine.applyBatchEdit(bytes, item, allKeys, 'add', deg, meState.itemMapByUniqueId)
          );
          return;
        }
        const flagBtn = target.closest('[data-qf-flag-toggle]');
        if (flagBtn) {
          const id = flagBtn.dataset.qfTarget;
          const item = meState.allItems.find((it) => it.id === id);
          if (!item) return;
          const on = flagBtn.dataset.qfFlagToggle === '1';
          commitMutation(`${on ? 'เปิด' : 'ปิด'} ${item.name}`, (bytes) => ({ ok: Cuw.writeFlag(bytes, item, on) }));
          return;
        }
        const patchBtn = target.closest('[data-qf-patch-mode]');
        if (patchBtn) {
          const id = patchBtn.dataset.qfTarget;
          const item = meState.allItems.find((it) => it.id === id);
          if (!item) return;
          const mode = patchBtn.dataset.qfPatchMode;
          commitMutation(`${mode === 'apply' ? 'ใช้' : 'ถอด'} ${item.name}`, (bytes) => Cuw.applyPatch(bytes, item, mode));
          return;
        }
        const revBtn = target.closest('[data-qf-revert]');
        if (revBtn) {
          const item = meState.allItems.find((it) => it.id === revBtn.dataset.qfRevert);
          if (item) revertItemToStock(item);
          return;
        }
        const proBtn = target.closest('[data-qf-open-pro]');
        if (proBtn) {
          meState.selectedItemId = proBtn.dataset.qfOpenPro;
          openItemTab(meState.selectedItemId);
          meState.factoryQuickView = false;
          meState.rawHexView = false;
          renderParamTree();
          renderActiveItem();
        }
      });
    }

    if ($('meExportXdfBtn')) {
      $('meExportXdfBtn').addEventListener('click', () => exportCurrentXdfXml());
    }

    if ($('meHexPrevBtn')) {
      $('meHexPrevBtn').addEventListener('click', () => {
        if (meState.hexPage > 0) {
          meState.hexPage -= 1;
          renderBinRawPanel();
        }
      });
    }
    if ($('meHexNextBtn')) {
      $('meHexNextBtn').addEventListener('click', () => {
        meState.hexPage += 1;
        renderBinRawPanel();
      });
    }
    if ($('meHexJumpDataBtn')) {
      $('meHexJumpDataBtn').addEventListener('click', () => {
        if (meState.firstDataOffset >= 0) jumpToHexOffset(meState.firstDataOffset);
      });
    }
    if ($('meHexJumpBtn')) {
      $('meHexJumpBtn').addEventListener('click', () => {
        const off = parseHexOrDecOffset($('meHexOffsetInput') ? $('meHexOffsetInput').value : '');
        if (!Number.isFinite(off) || off < 0) {
          showToastMsg('กรุณากรอก Offset เช่น 0x4200 หรือ 4200', 'warn');
          return;
        }
        jumpToHexOffset(off);
      });
    }
    if ($('meHexOffsetInput')) {
      $('meHexOffsetInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if ($('meHexJumpBtn')) $('meHexJumpBtn').click();
        }
      });
    }
    if ($('meHexSearchBtn')) {
      $('meHexSearchBtn').addEventListener('click', () => {
        const q = $('meHexSearchInput') ? $('meHexSearchInput').value : '';
        const start = meState.hexHighlightOffset >= 0 ? meState.hexHighlightOffset + 1 : meState.hexPage * 256;
        const hit = searchHexOrAscii(q, start);
        if (hit < 0) {
          showToastMsg(`ไม่พบ "${q}" ในไฟล์ .bin`, 'warn');
          return;
        }
        jumpToHexOffset(hit);
        showToastMsg(`พบข้อมูลที่ ${formatOffsetHex(hit)}`, 'ok');
      });
    }
    if ($('meHexSearchInput')) {
      $('meHexSearchInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if ($('meHexSearchBtn')) $('meHexSearchBtn').click();
        }
      });
    }
    if ($('meHexNextDiffBtn')) {
      $('meHexNextDiffBtn').addEventListener('click', () => {
        const start = meState.hexHighlightOffset >= 0 ? meState.hexHighlightOffset + 1 : 0;
        const hit = findNextDiffOffset(start);
        if (hit < 0) {
          showToastMsg('ไม่พบไบต์ที่แตกต่างจากไฟล์ต้นฉบับ/เทียบ', 'info');
          return;
        }
        jumpToHexOffset(hit);
      });
    }
    if ($('meHexGrid')) {
      $('meHexGrid').addEventListener('click', (e) => {
        const td = e.target.closest('td[data-off]');
        if (!td || meState.editingHexByte) return;
        startInlineHexEdit(td, Number(td.dataset.off));
      });
    }
    if ($('meNewTblAddr')) {
      $('meNewTblAddr').addEventListener('input', () => {
        $('meNewTblAddr').dataset.userEdited = '1';
      });
    }
    if ($('meAddCustomTblBtn')) {
      $('meAddCustomTblBtn').addEventListener('click', () => createCustomTableFromUi());
    }

    if ($('meLoadDemoBtn')) {
      $('meLoadDemoBtn').addEventListener('click', () => {
        const demo = Rom.buildThaiMotoDemoRomAndXdf ? Rom.buildThaiMotoDemoRomAndXdf() : Rom.buildDemoHondaRomAndXdf();
        loadBinAndMetadata('', demo.romFileName, '', demo.romBytes, { skipAutoScan: true });
        loadXdfXml('', demo.xdfFileName, demo.xdfXml);
        showToastMsg('โหลดไฟล์ตัวอย่าง Honda 256KB + ตารางไทย 3 ช่องสำเร็จ', 'ok');
      });
    }

    if ($('meLibBinSelect')) {
      $('meLibBinSelect').addEventListener('change', (e) => selectLibraryBin(e.target.value));
    }
    if ($('meLibXdfSelect')) {
      $('meLibXdfSelect').addEventListener('change', (e) => selectLibraryXdf(e.target.value));
    }
    if ($('mePickFolderBtn')) {
      $('mePickFolderBtn').addEventListener('click', async () => {
        const res = await window.ecuAPI.romLibraryPickFolder();
        if (res && res.ok) {
          populateLibraryDropdowns(res.binFiles, res.xdfFiles);
          window.dispatchEvent(new CustomEvent('romLibrary:loaded', { detail: res }));
          showToastMsg(`โหลดคลัง ROM: พบ ${res.binFiles.length} .bin / ${res.xdfFiles.length} .xdf`, 'ok');
        }
      });
    }

    if ($('meForceChecksumCheckbox')) {
      $('meForceChecksumCheckbox').addEventListener('change', updateHeaderAndSaveBar);
    }

    // Drag & drop .bin / .xdf onto Tab 6.5
    const tunePane = $('tab-tune');
    if (tunePane) {
      tunePane.addEventListener('dragover', (e) => {
        e.preventDefault();
        const card = tunePane.querySelector('.me-file-card');
        if (card) card.classList.add('tp-drop-active');
      });
      tunePane.addEventListener('dragleave', () => {
        const card = tunePane.querySelector('.me-file-card');
        if (card) card.classList.remove('tp-drop-active');
      });
      tunePane.addEventListener('drop', async (e) => {
        e.preventDefault();
        const card = tunePane.querySelector('.me-file-card');
        if (card) card.classList.remove('tp-drop-active');
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        const rejected = [];
        for (const f of files) {
          const fp = window.ecuAPI.getPathForFile(f);
          if (hasFileExt(f.name, '.bin')) {
            if (fp) await selectLibraryBin(fp);
            else {
              const buf = await f.arrayBuffer();
              loadBinAndMetadata('', f.name, '', buf);
            }
          } else if (hasFileExt(f.name, '.xdf')) {
            if (fp) await selectLibraryXdf(fp);
            else {
              const buf = await f.arrayBuffer();
              loadXdfXml('', f.name, Xdf.decodeXdfBytes(new Uint8Array(buf)));
            }
          } else {
            rejected.push(f.name);
          }
        }
        if (rejected.length) {
          const msg = `รองรับเฉพาะไฟล์ .bin และ .xdf เท่านั้น (ข้าม: ${rejected.join(', ')})`;
          showXdfBanner(msg, false);
          showToastMsg(msg, 'bad');
        }
      });
    }

    // Search, Tree Mode & Filters
    document.querySelectorAll('[data-me-tree-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        meState.treeMode = btn.dataset.meTreeMode === 'category' ? 'category' : 'type';
        document.querySelectorAll('[data-me-tree-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderParamTree();
      });
    });
    if ($('meSearchInput')) {
      $('meSearchInput').addEventListener('input', (e) => {
        meState.search = e.target.value;
        renderParamTree();
      });
    }
    document.querySelectorAll('[data-me-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        meState.filter = btn.dataset.meFilter || 'all';
        document.querySelectorAll('[data-me-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderParamTree();
      });
    });

    if ($('meParamTree')) {
      $('meParamTree').addEventListener('click', (e) => {
        const flagSw = e.target.closest('[data-me-flag-toggle]');
        if (flagSw) {
          e.preventDefault();
          e.stopPropagation();
          if (flagSw.disabled || !meState.editBytes || !meState.editBytes.length) return;
          const flagId = flagSw.dataset.meFlagToggle;
          const item = meState.allItems.find((x) => x.id === flagId);
          if (!item || item.kind !== 'flag') return;
          if (!Number.isInteger(item.address) || item.address < 0 || item.address >= meState.editBytes.length) {
            showToastMsg(`ที่อยู่ของ ${item.name} อยู่นอกขอบไฟล์ .bin`, 'err');
            return;
          }
          const nextOn = !Boolean(Cuw.readFlag(meState.editBytes, item));
          const res = commitMutation(`${nextOn ? 'เปิด' : 'ปิด'} ${item.name}`, (bytes) => ({ ok: Cuw.writeFlag(bytes, item, nextOn) }));
          if (res && res.ok) {
            showToastMsg(`${nextOn ? 'เปิด' : 'ปิด'} Flag "${item.name}" แล้ว (Ctrl+Z เพื่อยกเลิก)`, 'ok');
          }
          return;
        }
        const btn = e.target.closest('[data-me-item]');
        if (!btn) return;
        meState.selectedItemId = btn.dataset.meItem;
        openItemTab(meState.selectedItemId);
        meState.rawHexView = false;
        meState.factoryQuickView = false;
        meState.selectedCells.clear();
        meState.anchorCell = null;
        renderParamTree();
        renderActiveItem();
      });
    }

    if ($('meOpenTabsBar')) {
      $('meOpenTabsBar').addEventListener('click', (e) => {
        const closeBtn = e.target.closest('[data-close-tab]');
        if (closeBtn) {
          e.stopPropagation();
          closeItemTab(closeBtn.dataset.closeTab);
          return;
        }
        const tabEl = e.target.closest('[data-open-tab]');
        if (tabEl) {
          meState.selectedItemId = tabEl.dataset.openTab;
          meState.rawHexView = false;
          meState.factoryQuickView = false;
          meState.selectedCells.clear();
          meState.anchorCell = null;
          renderParamTree();
          renderActiveItem();
        }
      });
    }

    // Display palette, graph toggle & slice switcher
    document.querySelectorAll('[data-me-disp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        meState.displayMode = btn.dataset.meDisp || 'actual';
        document.querySelectorAll('[data-me-disp]').forEach((b) => b.classList.toggle('active', b === btn));
        renderActiveItem();
      });
    });
    if ($('mePaletteBtn')) {
      $('mePaletteBtn').addEventListener('click', () => {
        meState.palette = meState.palette === 'tunerpro' ? 'thermal' : 'tunerpro';
        $('mePaletteBtn').textContent = meState.palette === 'tunerpro' ? 'สี: น้ำเงิน-แดง' : 'สี: เขียว-แดง';
        renderActiveItem();
      });
    }
    if ($('meCollapseGraphBtn')) {
      $('meCollapseGraphBtn').addEventListener('click', () => {
        meState.graphCollapsed = true;
        renderActiveItem();
      });
    }
    if ($('meShowGraphBtn')) {
      $('meShowGraphBtn').addEventListener('click', () => {
        meState.graphCollapsed = false;
        meState.tableExpanded = false;
        renderActiveItem();
      });
    }
    if ($('me3dSliceToggleBtn')) {
      $('me3dSliceToggleBtn').addEventListener('click', () => {
        meState.graphMode = meState.graphMode === 'slice' ? '3d' : 'slice';
        renderActiveItem();
      });
    }
    if ($('meLiveTraceToggle')) {
      $('meLiveTraceToggle').addEventListener('change', (e) => {
        meState.liveTraceEnabled = Boolean(e.target.checked);
        renderActiveItem();
      });
    }

    // Undo / Redo / Revert / CSV
    if ($('meUndoBtn')) {
      $('meUndoBtn').addEventListener('click', () => {
        if (meState.history && meState.editBytes && meState.history.undo(meState.editBytes).ok) {
          renderParamTree();
          renderActiveItem();
        }
      });
    }
    if ($('meRedoBtn')) {
      $('meRedoBtn').addEventListener('click', () => {
        if (meState.history && meState.editBytes && meState.history.redo(meState.editBytes).ok) {
          renderParamTree();
          renderActiveItem();
        }
      });
    }
    if ($('meRevertItemBtn')) {
      $('meRevertItemBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (item) revertItemToStock(item);
      });
    }
    if ($('meRevertAllBtn')) {
      $('meRevertAllBtn').addEventListener('click', () => {
        if (!meState.origBytes || !meState.editBytes) return;
        commitMutation('คืนค่าเดิมทั้งหมด', (bytes) => {
          bytes.set(meState.origBytes);
          return { ok: true };
        });
      });
    }
    if ($('meExportCsvBtn')) {
      $('meExportCsvBtn').addEventListener('click', async () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
        const diffData = Engine.computeTableDiff(meState.compareBytes || meState.origBytes, meState.editBytes, item, meState.itemMapByUniqueId);
        const csv = Engine.exportTableToCsv(item, tblData, {
          displayMode: meState.displayMode === 'delta' ? 'delta' : 'actual',
          deltaValues: diffData.deltaValues
        });
        const safeStem = (item.name || 'table').replace(/[^\w\u0E00-\u0E7F-]+/g, '_');
        const res = await window.ecuAPI.saveFile({
          title: 'ส่งออกตารางเป็น CSV',
          defaultPath: `${safeStem}.csv`,
          filters: [{ name: 'CSV Spreadsheet (.csv)', extensions: ['csv'] }],
          isText: true,
          text: csv
        });
        if (res && !res.canceled) showToastMsg(`ส่งออก CSV สำเร็จ: ${res.fileName}`, 'ok');
      });
    }

    // TunerPro Function Bar Execute + Batch edit actions
    if ($('meFnExecuteBtn')) {
      $('meFnExecuteBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        if (!meState.selectedCells.size) {
          showToastMsg('กรุณาคลิกหรือลากคลุมช่องในตารางก่อน', 'warn');
          return;
        }
        const mode = ($('meFnModeSelect') && $('meFnModeSelect').value) || 'add';
        const amount = Number($('meBatchInput') ? $('meBatchInput').value : 0);
        if (!Number.isFinite(amount)) {
          showToastMsg('กรุณาระบุตัวเลขที่ถูกต้อง', 'warn');
          return;
        }
        const out = commitMutation(`ปรับตาราง (${mode} ${amount})`, (bytes) =>
          Engine.applyBatchEdit(bytes, item, meState.selectedCells, mode, amount, meState.itemMapByUniqueId)
        );
        if (out && out.clampedCount > 0) {
          showToastMsg(`ปรับแล้ว ${out.count} ช่อง (มี ${out.clampedCount} ช่องติดเพดานสูงสุด/ต่ำสุดของชนิดข้อมูล ${item.type})`, 'warn');
        }
      });
    }
    document.querySelectorAll('[data-me-batch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        if (!meState.selectedCells.size) {
          showToastMsg('กรุณาคลิกหรือลากคลุมช่องในตารางก่อน', 'warn');
          return;
        }
        const mode = btn.dataset.meBatch;
        const amount = Number($('meBatchInput') ? $('meBatchInput').value : 0);
        const out = commitMutation(`ปรับตาราง (${mode} ${amount})`, (bytes) =>
          Engine.applyBatchEdit(bytes, item, meState.selectedCells, mode, amount, meState.itemMapByUniqueId)
        );
        if (out && out.clampedCount > 0) {
          showToastMsg(`ปรับแล้ว ${out.count} ช่อง (มี ${out.clampedCount} ช่องติดเพดานสูงสุด/ต่ำสุดของชนิดข้อมูล ${item.type})`, 'warn');
        }
      });
    });

    if ($('meInterpolateBtn')) {
      $('meInterpolateBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        if (meState.selectedCells.size < 2) {
          showToastMsg('เลือกอย่างน้อย 2 ช่อง (หัว-ท้าย หรือ 4 มุม) เพื่อเกลี่ย 2D', 'warn');
          return;
        }
        commitMutation('เกลี่ยค่า 2D Interpolate', (bytes) =>
          Cuw.interpolateTableSelection(bytes, item, meState.selectedCells, 'auto')
        );
      });
    }

    if ($('meSmoothBtn')) {
      $('meSmoothBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        if (!meState.selectedCells.size) {
          showToastMsg('เลือกช่องที่ต้องการ Smooth ก่อน', 'warn');
          return;
        }
        commitMutation('Smooth 3x3', (bytes) =>
          Cuw.smoothTableSelection(bytes, item, meState.selectedCells, 0.5)
        );
      });
    }

    if ($('meRevertSelBtn')) {
      $('meRevertSelBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes || !meState.origBytes) return;
        if (!meState.selectedCells.size) return;
        const origTbl = Cuw.readTable(meState.origBytes, item, meState.itemMapByUniqueId);
        commitMutation('คืนค่าเฉพาะช่องที่เลือก', (bytes) => {
          meState.selectedCells.forEach((key) => {
            const [r, c] = key.split(',').map(Number);
            if (origTbl.values[r] && origTbl.values[r][c] !== undefined) {
              Cuw.writeTableCell(bytes, item, r, c, origTbl.values[r][c], meState.itemMapByUniqueId);
            }
          });
          return { ok: true };
        });
      });
    }

    // Constant / Flag / Patch editors
    if ($('meConstApplyBtn')) {
      $('meConstApplyBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'constant' || !meState.editBytes) return;
        const v = Number($('meConstValueInput').value);
        if (!Number.isFinite(v)) {
          showToastMsg('กรุณากรอกตัวเลขที่ถูกต้อง', 'warn');
          return;
        }
        commitMutation(`แก้ ${item.name}`, (bytes) => ({ ok: Cuw.writeTableCell(bytes, item, 0, 0, v, meState.itemMapByUniqueId) }));
      });
    }
    if ($('meConstRevertBtn')) {
      $('meConstRevertBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'constant' || !meState.origBytes) return;
        const origTbl = Cuw.readTable(meState.origBytes, item, meState.itemMapByUniqueId);
        commitMutation(`คืนค่า ${item.name}`, (bytes) => ({ ok: Cuw.writeTableCell(bytes, item, 0, 0, origTbl.values[0][0], meState.itemMapByUniqueId) }));
      });
    }
    if ($('meFlagEnableBtn')) {
      $('meFlagEnableBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'flag') return;
        commitMutation(`เปิด ${item.name}`, (bytes) => ({ ok: Cuw.writeFlag(bytes, item, true) }));
      });
    }
    if ($('meFlagDisableBtn')) {
      $('meFlagDisableBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'flag') return;
        commitMutation(`ปิด ${item.name}`, (bytes) => ({ ok: Cuw.writeFlag(bytes, item, false) }));
      });
    }
    if ($('mePatchApplyBtn')) {
      $('mePatchApplyBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'patch') return;
        commitMutation(`ใช้ Patch ${item.name}`, (bytes) => Cuw.applyPatch(bytes, item, 'apply'));
      });
    }
    if ($('mePatchRevertBtn')) {
      $('mePatchRevertBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'patch') return;
        commitMutation(`ถอด Patch ${item.name}`, (bytes) => Cuw.applyPatch(bytes, item, 'revert'));
      });
    }

    // 2D Heatmap table mouse selection, Axis-Click Select, Crosshair, Live Hover Pill & Zoom
    const wrap = $('meTableWrap');
    const ZOOM_STEPS = [0.7, 0.85, 1.0, 1.15, 1.3, 1.45];
    let currentZoom = 1.0;

    function applyTableZoom(z) {
      const clamped = Math.max(0.6, Math.min(1.6, Math.round(z * 100) / 100));
      currentZoom = clamped;
      if (wrap) wrap.style.setProperty('--me-tbl-zoom', String(clamped));
      if ($('meZoomLabel')) $('meZoomLabel').textContent = `${Math.round(clamped * 100)}%`;
    }

    if ($('meZoomOutBtn')) {
      $('meZoomOutBtn').addEventListener('click', () => {
        const lower = ZOOM_STEPS.slice().reverse().find((s) => s < currentZoom - 0.02);
        applyTableZoom(lower !== undefined ? lower : ZOOM_STEPS[0]);
      });
    }
    if ($('meZoomInBtn')) {
      $('meZoomInBtn').addEventListener('click', () => {
        const higher = ZOOM_STEPS.find((s) => s > currentZoom + 0.02);
        applyTableZoom(higher !== undefined ? higher : ZOOM_STEPS[ZOOM_STEPS.length - 1]);
      });
    }
    if ($('meZoomFitBtn')) {
      $('meZoomFitBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!wrap || !item || item.kind !== 'table') {
          applyTableZoom(1.0);
          return;
        }
        const availW = Math.max(300, wrap.clientWidth - 24);
        const totalCols = Math.max(1, (item.cols || 1) + 1);
        const idealZoom = availW / (totalCols * 50);
        applyTableZoom(Math.max(0.65, Math.min(1.25, idealZoom)));
      });
    }

    if (wrap) {
      let lastCrossEls = [];
      let lastCrossKey = '';

      const clearCrosshair = () => {
        for (let i = 0; i < lastCrossEls.length; i++) {
          lastCrossEls[i].classList.remove('me-row-hover', 'me-col-hover', 'me-cross-head', 'me-cross-active');
        }
        lastCrossEls = [];
        lastCrossKey = '';
      };

      const updateHoverInspector = (r, c) => {
        const pill = $('meHoverCellPill');
        if (!pill) return;
        const snap = meState.lastRendered2d;
        if (!snap || !snap.def || !snap.data) {
          pill.textContent = '📍 ชี้ช่องเพื่อดูพิกัด';
          pill.classList.remove('is-changed');
          return;
        }
        const yUnit = snap.def.y_unit || 'Y';
        const xUnit = snap.def.x_unit || 'X';
        const yLbl = snap.data.yAxis && snap.data.yAxis[r] !== undefined ? snap.data.yAxis[r] : (r + 1);
        const xLbl = snap.data.xAxis && snap.data.xAxis[c] !== undefined ? snap.data.xAxis[c] : (c + 1);
        const val = snap.data.values && snap.data.values[r] ? Number(snap.data.values[r][c]) : NaN;
        const base = snap.diff && snap.diff.baseValues && snap.diff.baseValues[r] ? Number(snap.diff.baseValues[r][c]) : val;
        const pct = snap.diff && snap.diff.pctValues && snap.diff.pctValues[r] ? Number(snap.diff.pctValues[r][c]) : 0;
        const dec = Number.isInteger(snap.dec) ? snap.dec : 2;
        const changed = Boolean(snap.diff && snap.diff.changedCells && snap.diff.changedCells.has(`${r},${c}`));

        if (!Number.isFinite(val)) {
          pill.textContent = `📍 ${yUnit} ${yLbl} • ${xUnit} ${xLbl} | ERR`;
          pill.classList.remove('is-changed');
          return;
        }
        const valPart = changed && Number.isFinite(base)
          ? `เดิม ${base.toFixed(dec)} → ${val.toFixed(dec)} (${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%)`
          : `ค่า ${val.toFixed(dec)}${snap.def.unit ? ` ${snap.def.unit}` : ''}`;
        pill.textContent = `📍 ${yUnit} ${yLbl} • ${xUnit} ${xLbl} | ${valPart}`;
        pill.classList.toggle('is-changed', changed);
      };

      const applyCrosshair = (td) => {
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        const key = `${r},${c}`;
        if (key === lastCrossKey) return;
        clearCrosshair();
        lastCrossKey = key;

        const tr = td.parentElement;
        if (tr) {
          tr.classList.add('me-row-hover');
          lastCrossEls.push(tr);
          const rowTh = tr.querySelector('th[data-axis-row]');
          if (rowTh) {
            rowTh.classList.add('me-cross-head');
            lastCrossEls.push(rowTh);
          }
        }
        const colTh = wrap.querySelector(`th[data-axis-col="${c}"]`);
        if (colTh) {
          colTh.classList.add('me-cross-head');
          lastCrossEls.push(colTh);
        }
        wrap.querySelectorAll(`td[data-c="${c}"]`).forEach((cell) => {
          cell.classList.add('me-col-hover');
          lastCrossEls.push(cell);
        });
        td.classList.add('me-cross-active');
        lastCrossEls.push(td);
        updateHoverInspector(r, c);
      };

      const selectRange = (r1, c1, r2, c2) => {
        meState.selectedCells.clear();
        const rMin = Math.min(r1, r2);
        const rMax = Math.max(r1, r2);
        const cMin = Math.min(c1, c2);
        const cMax = Math.max(c1, c2);
        for (let r = rMin; r <= rMax; r++) {
          for (let c = cMin; c <= cMax; c++) {
            meState.selectedCells.add(`${r},${c}`);
          }
        }
        wrap.querySelectorAll('td[data-r]').forEach((el) => {
          const k = `${el.dataset.r},${el.dataset.c}`;
          el.classList.toggle('cell-selected', meState.selectedCells.has(k));
        });
        const item = getActiveItem();
        if (item && item.kind === 'table' && meState.editBytes) {
          const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
          refreshSelectionStats(tblData);
          if (!meState.graphCollapsed) {
            if (meState.graphMode === 'slice') {
              renderSliceChart(item, tblData, Engine.computeTableDiff(meState.compareBytes || meState.origBytes, meState.editBytes, item, meState.itemMapByUniqueId));
            } else {
              render3dSurface(item, tblData);
            }
          }
        }
      };

      wrap.addEventListener('mousedown', (e) => {
        if (meState.editingCell) return;
        const item = getActiveItem();
        if (item && item.kind === 'table') {
          const cornerTh = e.target.closest('th[data-select-all]');
          if (cornerTh) {
            e.preventDefault();
            meState.anchorCell = [0, 0];
            selectRange(0, 0, item.rows - 1, item.cols - 1);
            return;
          }
          const rowTh = e.target.closest('th[data-axis-row]');
          if (rowTh) {
            e.preventDefault();
            const r = Number(rowTh.dataset.axisRow);
            meState.anchorCell = [r, 0];
            selectRange(r, 0, r, item.cols - 1);
            return;
          }
          const colTh = e.target.closest('th[data-axis-col]');
          if (colTh) {
            e.preventDefault();
            const c = Number(colTh.dataset.axisCol);
            meState.anchorCell = [0, c];
            selectRange(0, c, item.rows - 1, c);
            return;
          }
        }

        const td = e.target.closest('td[data-r]');
        if (!td) return;
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        if (e.shiftKey && meState.anchorCell) {
          selectRange(meState.anchorCell[0], meState.anchorCell[1], r, c);
        } else {
          meState.anchorCell = [r, c];
          selectRange(r, c, r, c);
        }
        meState.draggingSelection = true;
      });

      wrap.addEventListener('mouseover', (e) => {
        const td = e.target.closest('td[data-r]');
        if (!td) return;
        applyCrosshair(td);
        if (meState.draggingSelection && meState.anchorCell) {
          selectRange(meState.anchorCell[0], meState.anchorCell[1], Number(td.dataset.r), Number(td.dataset.c));
        }
      });

      wrap.addEventListener('mouseleave', () => {
        clearCrosshair();
        const pill = $('meHoverCellPill');
        if (pill) {
          pill.textContent = '📍 ชี้ช่องเพื่อดูพิกัด';
          pill.classList.remove('is-changed');
        }
      });

      wrap.addEventListener('dblclick', (e) => {
        const td = e.target.closest('td[data-r]');
        if (!td) return;
        startInlineCellEdit(Number(td.dataset.r), Number(td.dataset.c));
      });
    }

    window.addEventListener('mouseup', () => {
      meState.draggingSelection = false;
      meState.camDragging = false;
    });

    // 3D Canvas orbit & zoom
    const c3d = $('meCanvas3d');
    if (c3d) {
      c3d.addEventListener('mousedown', (e) => {
        meState.camDragging = true;
        meState.camLastX = e.clientX;
        meState.camLastY = e.clientY;
      });
      window.addEventListener('mousemove', (e) => {
        if (!meState.camDragging) return;
        const dx = e.clientX - meState.camLastX;
        const dy = e.clientY - meState.camLastY;
        meState.camLastX = e.clientX;
        meState.camLastY = e.clientY;
        meState.camYaw += dx * 0.01;
        meState.camPitch = Math.max(0.15, Math.min(1.45, meState.camPitch + dy * 0.01));
        const item = getActiveItem();
        if (item && item.kind === 'table' && meState.editBytes) {
          render3dSurface(item, Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId));
        }
      });
      c3d.addEventListener('wheel', (e) => {
        e.preventDefault();
        meState.camZoom = Math.max(0.6, Math.min(1.8, meState.camZoom * (e.deltaY > 0 ? 0.92 : 1.08)));
        const item = getActiveItem();
        if (item && item.kind === 'table' && meState.editBytes) {
          render3dSurface(item, Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId));
        }
      }, { passive: false });
    }

    if ($('meResetCamBtn')) {
      $('meResetCamBtn').addEventListener('click', () => {
        meState.camYaw = -0.68;
        meState.camPitch = 0.56;
        meState.camZoom = 1.0;
        const item = getActiveItem();
        if (item && item.kind === 'table' && meState.editBytes) {
          render3dSurface(item, Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId));
        }
      });
    }

    // Save As & Factory Change Summary Modal
    if ($('meSaveAsBtn')) $('meSaveAsBtn').addEventListener('click', () => saveEditedRom());
    if ($('meReviewChangesBtn')) $('meReviewChangesBtn').addEventListener('click', openChangeSummaryModal);
    if ($('csCloseBtn') && $('changeSummaryModal')) {
      $('csCloseBtn').addEventListener('click', () => $('changeSummaryModal').classList.add('hidden'));
    }
    if ($('csSaveAsBtn')) {
      $('csSaveAsBtn').addEventListener('click', async () => {
        if ($('changeSummaryModal')) $('changeSummaryModal').classList.add('hidden');
        await saveEditedRom();
      });
    }
    if ($('csDiffList')) {
      $('csDiffList').addEventListener('click', (e) => {
        const jumpBtn = e.target.closest('[data-cs-jump]');
        if (jumpBtn) {
          meState.selectedItemId = jumpBtn.dataset.csJump;
          openItemTab(meState.selectedItemId);
          meState.factoryQuickView = false;
          meState.rawHexView = false;
          if ($('changeSummaryModal')) $('changeSummaryModal').classList.add('hidden');
          renderParamTree();
          renderActiveItem();
          return;
        }
        const revBtn = e.target.closest('[data-cs-revert]');
        if (revBtn) {
          const item = meState.allItems.find((it) => it.id === revBtn.dataset.csRevert);
          if (item) {
            revertItemToStock(item);
            renderChangeSummaryModalContent();
          }
        }
      });
    }

    // Toggle collapsible Live Telemetry Ribbon
    if ($('meToggleLiveRibbonBtn') && $('meLiveRibbonCard')) {
      $('meToggleLiveRibbonBtn').addEventListener('click', () => {
        const card = $('meLiveRibbonCard');
        const willShow = card.classList.contains('is-collapsed') || card.classList.contains('hidden');
        card.classList.toggle('is-collapsed', !willShow);
        card.classList.remove('hidden');
        $('meToggleLiveRibbonBtn').textContent = willShow ? '📡 ซ่อนค่าสด ▴' : '📡 ค่าสด ▾';
      });
    }

    // Initialize standalone Web Serial K-Line Session (works for Live Trace & Read ROM modal)
    const webKline = (window.WebKlineFlasher && typeof window.WebKlineFlasher.createWebKlineSession === 'function')
      ? window.WebKlineFlasher.createWebKlineSession({
          serialApi: typeof navigator !== 'undefined' ? navigator.serial : null,
          onLog: (ev) => {
            if (ev && ev.msg) appendRrLog(ev.msg);
          },
          onTelemetry: (sample) => {
            if (!sample) return;
            try { window.dispatchEvent(new CustomEvent('ecu:telemetry', { detail: sample })); } catch (_) {}
          },
          onStatus: (st) => {
            const b = $('meWebSerStatusBadge');
            if (b) {
              b.className = `st-pill ${st.connected ? 'st-ok' : (st.state === 'error' ? 'st-bad' : 'st-mute')}`;
              b.textContent = st.detail || (st.connected ? 'เชื่อมต่อ K-Line แล้ว' : 'ยังไม่เชื่อมต่อสาย');
            }
            if ($('rrWebSerStatus')) {
              $('rrWebSerStatus').className = `st-pill ${st.connected ? 'st-ok' : (st.state === 'error' ? 'st-bad' : 'st-mute')}`;
              $('rrWebSerStatus').textContent = st.detail || (st.connected ? 'เชื่อมต่อสาย Serial แล้ว' : 'ยังไม่เลือกสาย Serial');
            }
            if ($('meSerLiveBtn')) $('meSerLiveBtn').textContent = st.livePolling ? 'หยุด Live' : 'เริ่ม Live';
          }
        })
      : null;

    async function runWithSharedWebKline(opFn, { ensureConnected = true } = {}) {
      if (!webKline) return { ok: false, error: 'เบราว์เซอร์ไม่รองรับ Web Serial K-Line' };
      const hub = window.UnifiedCableHub;
      if (hub && typeof hub.withExclusiveSerialPort === 'function') {
        if (ensureConnected && !hub.isConnected()) {
          const ok = await hub.connectOneClick();
          if (!ok && !hub.getActivePort()) {
            return { ok: false, error: 'ยังไม่ได้เชื่อมต่อสายจูน USB' };
          }
        }
        return hub.withExclusiveSerialPort(async (sharedPort) => {
          if (sharedPort) {
            const att = await webKline.attachPort(sharedPort, { alreadyOpen: true });
            if (!att || !att.ok) return att || { ok: false, error: 'ไม่สามารถใช้สาย Serial ที่เปิดอยู่ได้' };
            try {
              return await opFn(webKline);
            } finally {
              await webKline.detachPortKeepOpen();
            }
          }
          return opFn(webKline);
        });
      }
      return opFn(webKline);
    }

    window.WebKlineHub = {
      selectPort: async () => {
        if (window.UnifiedCableHub) {
          const ok = await window.UnifiedCableHub.connectOneClick({ forcePicker: true });
          return { ok };
        }
        return webKline ? webKline.selectPort() : { ok: false };
      },
      connect: async () => {
        if (window.UnifiedCableHub) {
          const ok = await window.UnifiedCableHub.connectOneClick();
          return { ok };
        }
        return webKline ? webKline.connect() : { ok: false };
      },
      disconnect: async () => {
        if (window.UnifiedCableHub) {
          await window.UnifiedCableHub.disconnect();
          return { ok: true };
        }
        return webKline ? webKline.disconnect() : { ok: true };
      },
      toggleLive: async () => {
        if (window.UnifiedCableHub) {
          if (!window.UnifiedCableHub.isConnected()) {
            await window.UnifiedCableHub.connectOneClick();
          } else {
            const toggleBtn = $('toggleLiveStreamBtn');
            if (toggleBtn) toggleBtn.click();
          }
          return;
        }
        if (!webKline) return;
        if (webKline.isLivePolling()) webKline.stopLivePolling();
        else await webKline.startLivePolling(150);
      },
      readDtcs: async () => {
        const r = await runWithSharedWebKline((wk) => wk.readDtcs());
        if (r && r.ok) showToastMsg(r.codes.length ? `พบ DTC: ${r.codes.join(', ')}` : 'ไม่พบโค้ด DTC', 'info');
        else if (r && r.error) showToastMsg(r.error, 'warn');
      },
      clearDtcs: async () => {
        const r = await runWithSharedWebKline((wk) => wk.clearDtcs());
        if (r && r.ok) showToastMsg('ล้างโค้ด DTC สำเร็จ', 'ok');
        else if (r && r.error) showToastMsg(r.error, 'warn');
      },
      resetEcu: async () => {
        if (!window.confirm('ต้องการสั่งรีเซ็ตกล่อง ECU ใช่หรือไม่?')) return;
        const r = await runWithSharedWebKline((wk) => wk.resetEcu());
        if (r && r.ok) showToastMsg('สั่งรีเซ็ตกล่อง ECU แล้ว', 'ok');
        else if (r && r.error) showToastMsg(r.error, 'warn');
      }
    };

    // 4-Step Dark-Green Read / Write ECU Wizard logic
    function appendRrLog(msg) {
      const box = $('rrLogBox');
      if (!box) return;
      const t = new Date().toLocaleTimeString('th-TH', { hour12: false });
      const prev = box.textContent ? `${box.textContent}\n` : '';
      const lines = (`${prev}[${t}] ${msg}`).split('\n').slice(-60);
      box.textContent = lines.join('\n');
      box.scrollTop = box.scrollHeight;
    }

    function setRrProgress(pct, speedText) {
      const p = Math.max(0, Math.min(100, Number(pct) || 0));
      if ($('rrProgressFill')) $('rrProgressFill').style.width = `${p}%`;
      if ($('rrProgressPct')) $('rrProgressPct').textContent = `${p.toFixed(1)}%`;
      if ($('rrProgressText') && speedText !== undefined) $('rrProgressText').textContent = speedText;
    }

    function setWizStep(stepNum) {
      const n = Math.max(1, Math.min(4, Number(stepNum) || 1));
      meState.wizStep = n;
      for (let i = 1; i <= 4; i++) {
        const pane = $(`wizPane${i}`);
        const btn = $(`wizStepBtn${i}`);
        if (pane) pane.classList.toggle('hidden', i !== n);
        if (btn) {
          btn.classList.toggle('active', i === n);
          btn.classList.toggle('done', i < n);
        }
      }
      if (n === 3 && meState.ecuIoTab === 'write') {
        refreshWritePaneSummary();
        updateFlashButtonsUI();
      }
    }

    function setRrMode(mode) {
      meState.rrMode = (mode === 'ftdi' && IS_DESKTOP) ? 'ftdi' : 'webserial';
      if ($('rrModeFtdiBtn')) $('rrModeFtdiBtn').classList.toggle('active', meState.rrMode === 'ftdi');
      if ($('rrModeWebSerBtn')) $('rrModeWebSerBtn').classList.toggle('active', meState.rrMode === 'webserial');
      if ($('rrFtdiBox')) $('rrFtdiBox').classList.toggle('hidden', meState.rrMode !== 'ftdi');
      if ($('rrWebSerBox')) $('rrWebSerBox').classList.toggle('hidden', meState.rrMode !== 'webserial');
    }

    function isDetectedShindengen() {
      const selType = $('rrTypeSelect') ? $('rrTypeSelect').value : '';
      return String(meState.detectedVendor || '').toLowerCase() === 'shindengen'
        || (!meState.detectedVendor && selType === 'shindengen');
    }

    function needsCandidateConfirmation() {
      return Array.isArray(meState.pendingCandidates)
        && meState.pendingCandidates.length > 1
        && !meState.confirmedCandidate;
    }

    function findMatchingLibraryEntryForDetected() {
      const entries = Array.isArray(meState.ecmLibEntries) ? meState.ecmLibEntries : [];
      if (!entries.length) return null;
      const normId = String(meState.detectedEcmidCompact || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      const lk = meState.detectedEcuLookup || {};
      const normPart = String(lk.partCode || lk.ecuCode || lk.partNumber || '').trim().toUpperCase();
      if (normPart) {
        const byPart = entries.find((e) =>
          String(e.partCode || '').toUpperCase() === normPart
          || String(e.partNumber || '').toUpperCase() === normPart
        );
        if (byPart) return byPart;
      }
      if (normId) {
        const byId = entries.find((e) => String(e.ecmidCompact || '').toUpperCase() === normId);
        if (byId) return byId;
      }
      return null;
    }

    async function refreshShindengenStockAction() {
      const isShin = isDetectedShindengen();
      const step3Card = $('wizReadShindengenCard');
      if (step3Card) step3Card.classList.toggle('hidden', !isShin);
      if (!isShin) return;

      if ((!meState.ecmLibEntries || !meState.ecmLibEntries.length) && window.ecuAPI && window.ecuAPI.ecmLibraryList) {
        await refreshEcmLibraryData().catch(() => {});
      }

      const lk = meState.detectedEcuLookup || {};
      const partLabel = lk.partCode || lk.ecuCode || lk.partNumber || '';
      const modelLabel = lk.model || 'Shindengen';
      const entry = findMatchingLibraryEntryForDetected();
      const hasStockBin = Boolean(entry && entry.hasBin);

      const btnTextStep2 = hasStockBin
        ? `⚡ Virtual Read: ดึงไฟล์ Stock (${entry.partCode || partLabel} • ${entry.model || modelLabel}) ทันที`
        : `⚡ Virtual Read / เพิ่มไฟล์ต้นฉบับ ${partLabel || modelLabel}`;
      const hintText = hasStockBin
        ? `✅ พร้อม Virtual Read 1 คลิก: มีไฟล์ในคลังแล้ว (${[entry.hasBin ? entry.binFile : '', entry.hasXdf ? entry.xdfFile : ''].filter(Boolean).join(' + ')})`
        : (partLabel
          ? `ยังไม่มีไฟล์ Stock ของรหัส ${partLabel} ในคลัง — กดเริ่ม Virtual Read เพื่อเพิ่มไฟล์ต้นฉบับเข้าคลังครั้งเดียวจบ`
          : 'กดเริ่ม Virtual Read เพื่อตรวจ ECM ID และดึงไฟล์ต้นฉบับจากคลัง');

      if ($('wizShindengenLoadStockBtn')) $('wizShindengenLoadStockBtn').textContent = btnTextStep2;
      if ($('wizShindengenStockHint')) $('wizShindengenStockHint').textContent = hintText;
      if ($('wizReadShindengenLoadBtn')) {
        $('wizReadShindengenLoadBtn').textContent = partLabel
          ? `📂 เปิดดูคลัง ECM Library (${partLabel})`
          : '📂 เปิดดูคลัง ECM Library';
      }
      if ($('wizReadShindengenHint')) $('wizReadShindengenHint').textContent = hintText;
    }

    async function triggerShindengenStockAction() {
      setRrReadMethod('vr');
      await runShindengenVirtualRead();
    }

    function setRrReadMethod(method) {
      const wantSim = method === 'sim' && Boolean(window.__PND_IS_ADMIN__);
      const m = wantSim ? 'sim' : (method === 'vr' ? 'vr' : 'direct');
      meState.rrReadMethod = m;
      if ($('rrMethodDirectBtn')) $('rrMethodDirectBtn').classList.toggle('active', m === 'direct');
      if ($('rrMethodVrBtn')) $('rrMethodVrBtn').classList.toggle('active', m === 'vr');
      if ($('rrMethodSimBtn')) $('rrMethodSimBtn').classList.toggle('active', m === 'sim');
      if ($('rrMethodDesc')) {
        $('rrMethodDesc').innerHTML = m === 'sim'
          ? '<strong>🧪 ดูดจำลอง (เฉพาะ Admin):</strong> จำลองขั้นตอนการดูด ROM จากกล่องจริงพร้อมแถบความคืบหน้า แล้วโหลดชุดไฟล์ตัวอย่าง <code>.bin + .xdf</code> เข้าหน้าจูนทันที (ไม่ยุ่งกับสาย USB และไม่อัปทับคลังจริง)'
          : (m === 'vr'
            ? '<strong>Virtual Read (VR):</strong> อ่าน <code>ECM ID จริง 5 ไบต์</code> จากกล่องแล้วดึงไฟล์ต้นฉบับตรงรหัสจากคลัง ECM Library มาจูนทันที (แนะนำสำหรับ Shindengen ที่โรงงานล็อกการอ่าน K-Line)'
            : '<strong>ดูดตรงจากกล่อง (Direct K-Line):</strong> ยิงคำสั่งอ่านจริงผ่านสาย FTDI โดยไม่ต้องมีไฟล์ในคลัง → ตรวจขนาด &amp; Checksum เข้ม (ไม่ตอบ/ไม่ครบ = หยุดและแสดง Hex จริง ไม่สร้างไฟล์ปลอม) → อัปลงคลังอัตโนมัติ');
      }
      if ($('rrWebReadEngineWrap')) {
        $('rrWebReadEngineWrap').classList.toggle('hidden', m !== 'direct');
      }
      if ($('rrAdminSimPresetWrap')) {
        $('rrAdminSimPresetWrap').classList.toggle('hidden', m !== 'sim');
      }
      if ($('rrAutoUploadLibWrap')) {
        $('rrAutoUploadLibWrap').classList.toggle('hidden', m === 'sim');
      }
      refreshVendorLockUI();
    }

    async function runAdminSimulatedRead() {
      if (!window.__PND_IS_ADMIN__) {
        showToastMsg('โหมดดูดจำลองใช้งานได้เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น', 'bad');
        return;
      }
      if (meState.rrReading) return;
      meState.rrReading = true;
      meState.rrAbortCtrl = new AbortController();
      const sig = meState.rrAbortCtrl.signal;
      if ($('rrStartBtn')) $('rrStartBtn').disabled = true;
      if ($('rrCancelBtn')) $('rrCancelBtn').disabled = false;
      if ($('rrSaveBtn')) $('rrSaveBtn').disabled = true;
      if ($('rrUploadLibBtn')) $('rrUploadLibBtn').disabled = true;
      if ($('rrLoadTuneBtn')) $('rrLoadTuneBtn').disabled = true;
      if ($('wizAutoUploadLibStatus')) $('wizAutoUploadLibStatus').classList.add('hidden');
      if ($('wizAutoXdfStatus')) $('wizAutoXdfStatus').classList.add('hidden');
      if ($('wizStockCompareCard')) $('wizStockCompareCard').classList.add('hidden');
      if ($('wizBackupPathLine')) $('wizBackupPathLine').classList.add('hidden');
      if ($('wizVrMissingCard')) $('wizVrMissingCard').classList.add('hidden');

      setWizStep(4);
      const preset = ($('rrSimModelSelect') && $('rrSimModelSelect').value) || 'demo_thai_256';
      const demoPack = preset === 'demo_keihin_64'
        ? Rom.buildDemoHondaRomAndXdf()
        : (Rom.buildThaiMotoDemoRomAndXdf ? Rom.buildThaiMotoDemoRomAndXdf() : Rom.buildDemoHondaRomAndXdf());
      const romBytes = new Uint8Array(demoPack.romBytes);
      const totalBytes = romBytes.length;
      const totalKb = Math.round(totalBytes / 1024);

      appendRrLog(`[ADMIN SIM] เริ่มโหมดดูดจำลอง: ${demoPack.romFileName} (${totalKb} KB) — ไม่มีการส่งคำสั่งไปยังกล่องจริง`);
      setRrProgress(4, `[ADMIN SIM] กำลังจำลอง Fast-Init & Security Access (${totalKb} KB)...`);

      try {
        const steps = 16;
        for (let i = 1; i <= steps; i++) {
          if (sig && sig.aborted) {
            setRrProgress(0, '[ADMIN SIM] ยกเลิกการดูดจำลองแล้ว');
            appendRrLog('[ADMIN SIM] ยกเลิกโดยผู้ดูแลระบบ');
            return;
          }
          await new Promise((r) => setTimeout(r, 95));
          const readBytes = Math.round((totalBytes * i) / steps);
          const pct = Math.min(100, Math.round((i / steps) * 100));
          setRrProgress(pct, `[ADMIN SIM] ${(readBytes / 1024).toFixed(1)} / ${totalKb}.0 KB • 16.4 KB/s • จำลองเท่านั้น`);
        }

        meState.rrDumpBytes = romBytes;
        meState.rrDumpName = demoPack.romFileName || `sim_${totalKb}kb.bin`;
        if ($('rrSaveBtn')) $('rrSaveBtn').disabled = false;
        if ($('rrUploadLibBtn')) $('rrUploadLibBtn').disabled = true; // Never pollute real ECM Library with simulated ROM!
        if ($('rrLoadTuneBtn')) $('rrLoadTuneBtn').disabled = false;

        loadBinAndMetadata('', meState.rrDumpName, '', romBytes);
        if (demoPack.xdfXml) {
          loadXdfXml('', demoPack.xdfFileName || 'sim.xdf', demoPack.xdfXml);
        }

        if ($('wizAutoUploadLibStatus')) {
          $('wizAutoUploadLibStatus').className = 'wiz-banner is-info';
          $('wizAutoUploadLibStatus').textContent = `🧪 [ADMIN SIM] ดูดจำลองสำเร็จ (${meState.rrDumpName} • ${totalKb} KB + .xdf) — โหลดเข้าหน้าจูนเรียบร้อยแล้ว (โหมดจำลองจะไม่อัปทับคลัง ECM Library จริง)`;
          $('wizAutoUploadLibStatus').classList.remove('hidden');
        }
        appendRrLog(`[ADMIN SIM] ดูดจำลองเสร็จสมบูรณ์ (${totalBytes.toLocaleString()} bytes) + โหลด .xdf เข้าหน้าจูนแล้ว`);
        setRrProgress(100, `🧪 [ADMIN SIM] ดูดจำลองสำเร็จ! ${meState.rrDumpName} (${totalKb} KB)`);
        showToastMsg(`ดูดจำลอง (Admin) สำเร็จ: ${meState.rrDumpName}`, 'ok');
      } finally {
        meState.rrReading = false;
        meState.rrAbortCtrl = null;
        if ($('rrCancelBtn')) $('rrCancelBtn').disabled = true;
        refreshVendorLockUI();
      }
    }

    async function openLibraryFilteredForDetected() {
      const lk = meState.detectedEcuLookup || {};
      const q = lk.partCode || lk.ecuCode || meState.detectedEcmidCompact || 'Shindengen';
      if ($('readRomModal')) $('readRomModal').classList.add('hidden');
      await openEcmLibraryModal(q);
    }

    function getVrTargetContext() {
      const entry = findMatchingLibraryEntryForDetected();
      const lk = meState.detectedEcuLookup || {};
      const ecmId = (entry && entry.ecmidCompact) || meState.detectedEcmidCompact || '';
      const ecmHex = (entry && entry.ecmidHex) || meState.detectedEcmidHex || '—';
      const partCode = (entry && entry.partCode) || lk.partCode || lk.ecuCode || '';
      const model = (entry && entry.model) || lk.model || 'Shindengen ECU';
      const expectedKb = Number((entry && entry.sizeKb) || lk.expectedRomKb || ($('rrSizeSelect') ? $('rrSizeSelect').value : 0) || 0);
      return {
        entry,
        key: (entry && entry.key) || '',
        ecmidCompact: ecmId,
        ecmidHex: ecmHex,
        partCode,
        model,
        expectedKb,
        expectedBytes: expectedKb > 0 ? expectedKb * 1024 : 0
      };
    }

    function showVrMissingInlineCard() {
      const card = $('wizVrMissingCard');
      if (!card) return;
      const ctx = getVrTargetContext();
      if ($('wizVrTargetMeta')) {
        $('wizVrTargetMeta').textContent = `${ctx.model} • Part Code: ${ctx.partCode || '—'} • ECM ID: ${ctx.ecmidHex} • ขนาดที่ต้องตรงรุ่น: ${ctx.expectedKb ? `${ctx.expectedKb} KB (${ctx.expectedBytes.toLocaleString()} bytes)` : 'ไม่ระบุ'}`;
      }
      if ($('wizVrRoleNote')) {
        $('wizVrRoleNote').textContent = meState.ecmLibIsAdmin
          ? 'สิทธิ์ผู้ดูแลระบบ (Admin): เลือกไฟล์ต้นฉบับ .bin (+ .xdf ถ้ามี) จากเครื่อง ระบบจะตรวจขนาดให้ตรงรุ่นและบันทึกเข้าคลังกลางให้ทุกคนใช้ Virtual Read ได้ทันที'
          : 'สิทธิ์ผู้ใช้ทั่วไป: เลือกไฟล์ .bin (+ .xdf ถ้ามี) จากเครื่องเพื่อตรวจสอบขนาดและเปิดจูนเฉพาะเครื่องนี้ (การบันทึกเข้าคลังกลางสงวนสิทธิ์เฉพาะ Admin)';
      }
      if ($('wizVrSubmitBtn')) {
        $('wizVrSubmitBtn').textContent = meState.ecmLibIsAdmin
          ? '☁️ ตรวจสอบขนาด & บันทึกเข้าคลัง ECM Library + เปิดจูนทันที'
          : '📂 ตรวจสอบขนาด & เปิดไฟล์นี้เข้าหน้าจูน (เฉพาะเครื่องนี้)';
        $('wizVrSubmitBtn').disabled = true;
      }
      if ($('wizVrBinInput')) $('wizVrBinInput').value = '';
      if ($('wizVrXdfInput')) $('wizVrXdfInput').value = '';
      if ($('wizVrSizeCheckLine')) {
        $('wizVrSizeCheckLine').className = 'wiz-vr-size-check hidden';
        $('wizVrSizeCheckLine').textContent = '';
      }
      card.classList.remove('hidden');
    }

    function validateVrSelectedBinInput() {
      const binInp = $('wizVrBinInput');
      const line = $('wizVrSizeCheckLine');
      const btn = $('wizVrSubmitBtn');
      const file = binInp && binInp.files && binInp.files[0];
      if (!file) {
        if (line) line.classList.add('hidden');
        if (btn) btn.disabled = true;
        return false;
      }
      if (!hasFileExt(file.name, '.bin')) {
        if (line) {
          line.className = 'wiz-vr-size-check is-bad';
          line.textContent = '⛔ อนุญาตเฉพาะไฟล์ .bin เท่านั้น';
          line.classList.remove('hidden');
        }
        if (btn) btn.disabled = true;
        return false;
      }
      const ctx = getVrTargetContext();
      if (ctx.expectedBytes > 0 && file.size !== ctx.expectedBytes) {
        if (line) {
          line.className = 'wiz-vr-size-check is-bad';
          line.textContent = `⛔ ขนาดไฟล์ไม่ตรงรุ่น! ไฟล์ที่เลือก = ${(file.size / 1024).toFixed(1)} KB (${file.size.toLocaleString()} bytes) แต่ ${ctx.partCode || ctx.model} ต้องเป็น ${ctx.expectedKb} KB (${ctx.expectedBytes.toLocaleString()} bytes) เท่านั้น`;
          line.classList.remove('hidden');
        }
        if (btn) btn.disabled = true;
        return false;
      }
      if (line) {
        line.className = 'wiz-vr-size-check is-ok';
        line.textContent = `✅ ขนาดไฟล์ตรงรุ่น 100% (${(file.size / 1024).toFixed(0)} KB = ${file.size.toLocaleString()} bytes) — พร้อมใช้งาน`;
        line.classList.remove('hidden');
      }
      if (btn) btn.disabled = false;
      return true;
    }

    async function runShindengenVirtualRead() {
      if (meState.rrReading) return;
      meState.rrReading = true;
      if ($('rrStartBtn')) $('rrStartBtn').disabled = true;
      if ($('rrCancelBtn')) $('rrCancelBtn').disabled = true;
      if ($('rrSaveBtn')) $('rrSaveBtn').disabled = true;
      if ($('rrUploadLibBtn')) $('rrUploadLibBtn').disabled = true;
      if ($('rrLoadTuneBtn')) $('rrLoadTuneBtn').disabled = true;
      if ($('wizAutoUploadLibStatus')) $('wizAutoUploadLibStatus').classList.add('hidden');
      if ($('wizAutoXdfStatus')) $('wizAutoXdfStatus').classList.add('hidden');
      if ($('wizStockCompareCard')) $('wizStockCompareCard').classList.add('hidden');
      if ($('wizBackupPathLine')) $('wizBackupPathLine').classList.add('hidden');
      if ($('wizVrMissingCard')) $('wizVrMissingCard').classList.add('hidden');

      setWizStep(4);
      setRrProgress(12, '⚡ Virtual Read (VR): กำลังยืนยัน ECM ID จริงจากกล่อง...');
      appendRrLog('เริ่มขั้นตอน Virtual Read (VR) สำหรับกล่อง Shindengen...');

      try {
        // Step 1: Ensure real 5-byte ECM ID has been read from the ECU (never fabricated)
        if (!meState.detectedEcmidCompact) {
          appendRrLog('ยังไม่มี ECM ID จริงในเซสชัน — กำลังอ่านจากกล่องผ่านสาย K-Line...');
          if (meState.rrMode === 'ftdi' && IS_DESKTOP && window.ecuAPI.ftdiProbe) {
            const devIdx = Number($('rrFtdiSelect') ? $('rrFtdiSelect').value : 0) || 0;
            const pr = await window.ecuAPI.ftdiProbe({ deviceIndex: devIdx });
            if (pr && pr.ecuIdDecoded && pr.ecuIdDecoded.valid) {
              applyDetectedEcuToReadRom(pr.ecuIdDecoded, pr.ecuLookup, pr.voltage, pr.rpm, pr.debugTrace);
            }
          } else if (webKline) {
            const pr = await runWithSharedWebKline((wk) => wk.readEcmId(), { ensureConnected: true });
            if (pr && pr.ecuIdDecoded && pr.ecuIdDecoded.valid) {
              applyDetectedEcuToReadRom(pr.ecuIdDecoded, pr.ecuLookup, pr.voltage, pr.rpm, pr.debugTrace);
            }
          }
        }

        if (!meState.detectedEcmidCompact) {
          const msg = 'ยังไม่ได้รับ ECM ID จริงจากกล่อง ECU — กรุณาต่อสาย K-Line เปิดกุญแจ ON แล้วกด "อ่านกล่อง" ก่อนทำ Virtual Read';
          setRrProgress(0, msg);
          appendRrLog(`VR BLOCKED: ${msg}`);
          showToastMsg(msg, 'warn');
          return;
        }

        setRrProgress(40, `⚡ Virtual Read (VR): พบ ECM ID จริง ${meState.detectedEcmidHex} — กำลังค้นหาไฟล์ต้นฉบับในคลัง ECM Library...`);
        await refreshEcmLibraryData().catch(() => {});

        const ctx = getVrTargetContext();
        appendRrLog(`VR ค้นหาคลัง: ${ctx.model} | Part Code: ${ctx.partCode || '—'} | ECM ID: ${ctx.ecmidHex} (${ctx.expectedKb || '?'} KB)`);

        if (ctx.entry && ctx.entry.hasBin && ctx.entry.binFile && window.ecuAPI && window.ecuAPI.ecmLibraryReadFile) {
          setRrProgress(72, `กำลังดาวน์โหลดไฟล์ต้นฉบับ ${ctx.entry.binFile} จากคลัง ECM Library...`);
          const br = await window.ecuAPI.ecmLibraryReadFile({ fileName: ctx.entry.binFile, asText: false });
          if (!br || !br.ok || !Array.isArray(br.bytes) || !br.bytes.length) {
            const errMsg = (br && br.error) || 'โหลดไฟล์ต้นฉบับจากคลังไม่สำเร็จ';
            setRrProgress(0, errMsg);
            appendRrLog(`VR FAIL: ${errMsg}`);
            showToastMsg(errMsg, 'bad');
            return;
          }
          const u8 = new Uint8Array(br.bytes);
          meState.rrDumpBytes = u8;
          meState.rrDumpName = ctx.entry.binFile;
          if ($('rrSaveBtn')) $('rrSaveBtn').disabled = false;
          if ($('rrLoadTuneBtn')) $('rrLoadTuneBtn').disabled = false;
          setRrProgress(100, `✅ Virtual Read (VR) สำเร็จ! ${ctx.partCode} (${ctx.model}) • ${(u8.length / 1024).toFixed(0)} KB`);
          appendRrLog(`VR สำเร็จ: โหลดไฟล์ต้นฉบับ ${ctx.entry.binFile} (${u8.length.toLocaleString()} bytes) ตรงรหัส ${ctx.ecmidHex}`);

          if ($('wizAutoUploadLibStatus')) {
            $('wizAutoUploadLibStatus').className = 'wiz-banner is-ok';
            $('wizAutoUploadLibStatus').textContent = `⚡ Virtual Read (VR) สำเร็จ 100%! ดึงไฟล์ต้นฉบับตรงรหัส ${ctx.partCode} (${ctx.model} • ECM ID ${ctx.ecmidHex}) จากคลัง ECM Library เข้าหน้าจูนเรียบร้อยแล้ว`;
            $('wizAutoUploadLibStatus').classList.remove('hidden');
          }

          loadBinAndMetadata('', ctx.entry.binFile, '', u8);
          await tryAutoMatchXdfForEcmid(ctx.ecmidCompact, ctx.partCode);
          showToastMsg(`Virtual Read สำเร็จ: ${ctx.partCode} (${ctx.model})`, 'ok');
          return;
        }

        // Stock .bin NOT yet in ECM Library -> show clean inline 1-time registration card right in Step 4!
        setRrProgress(50, `ยังไม่มีไฟล์ต้นฉบับของ ${ctx.partCode || ctx.ecmidHex} ในคลัง — เลือกไฟล์ .bin ด้านล่างเพื่อเพิ่มเข้าคลังครั้งเดียวจบ`);
        appendRrLog(`VR: ยังไม่พบไฟล์ Stock .bin ของ ${ctx.partCode || ctx.ecmidHex} ในคลัง ECM Library — แสดงกล่องอัปโหลดครั้งเดียวจบ`);
        showVrMissingInlineCard();
      } finally {
        meState.rrReading = false;
        refreshVendorLockUI();
      }
    }

    async function handleVrInlineSubmit() {
      if (!validateVrSelectedBinInput()) return;
      const binFile = $('wizVrBinInput') && $('wizVrBinInput').files && $('wizVrBinInput').files[0];
      const xdfFile = $('wizVrXdfInput') && $('wizVrXdfInput').files && $('wizVrXdfInput').files[0];
      if (!binFile) return;
      if (xdfFile && !hasFileExt(xdfFile.name, '.xdf')) {
        showToastMsg('ไฟล์นิยามตารางต้องเป็นนามสกุล .xdf เท่านั้น', 'bad');
        return;
      }

      const ctx = getVrTargetContext();
      const btn = $('wizVrSubmitBtn');
      if (btn) btn.disabled = true;

      try {
        const binBuf = new Uint8Array(await binFile.arrayBuffer());
        const insp = Rom.inspectHondaRom(binBuf);
        if (!binBuf.length || insp.isCorruptOrBlank) {
          throw new Error('ไฟล์ .bin ที่เลือกว่างเปล่าทั้งหมด (0xFF/0x00) — ปฏิเสธเพื่อความปลอดภัย');
        }
        if (ctx.expectedBytes > 0 && binBuf.length !== ctx.expectedBytes) {
          throw new Error(`ขนาดไฟล์ไม่ตรงรุ่น (${(binBuf.length / 1024).toFixed(1)} KB ≠ ${ctx.expectedKb} KB)`);
        }

        let xdfText = '';
        if (xdfFile) {
          const xdfBuf = new Uint8Array(await xdfFile.arrayBuffer());
          xdfText = Xdf.decodeXdfBytes ? Xdf.decodeXdfBytes(xdfBuf) : new TextDecoder('utf-8').decode(xdfBuf);
        }

        if (meState.ecmLibIsAdmin && window.ecuAPI && window.ecuAPI.ecmLibraryUpload && (ctx.key || ctx.partCode || ctx.ecmidCompact)) {
          setRrProgress(75, `กำลังอัปโหลด ${binFile.name} เข้าคลัง ECM Library (ตรวจขนาดตรงรุ่น ${ctx.expectedKb} KB)...`);
          const upBin = await window.ecuAPI.ecmLibraryUpload({
            key: ctx.key,
            ecmidCompact: ctx.ecmidCompact,
            partCode: ctx.partCode,
            kind: 'bin',
            fileName: binFile.name,
            base64Data: uint8ToBase64(binBuf),
            enforceExpectedSize: true,
            notes: `Stock Virtual Read (${ctx.model} • ${new Date().toLocaleString('th-TH')})`
          });
          if (!upBin || !upBin.ok) {
            throw new Error((upBin && upBin.error) || 'อัปโหลดไฟล์ .bin เข้าคลังไม่สำเร็จ');
          }
          appendRrLog(`บันทึกไฟล์ Stock .bin เข้าคลังสำเร็จ: ${upBin.fileName}`);

          if (xdfFile) {
            const xdfB64 = await readFileAsBase64(xdfFile);
            const upXdf = await window.ecuAPI.ecmLibraryUpload({
              key: ctx.key,
              ecmidCompact: ctx.ecmidCompact,
              partCode: ctx.partCode,
              kind: 'xdf',
              fileName: xdfFile.name,
              base64Data: xdfB64
            });
            if (!upXdf || !upXdf.ok) {
              appendRrLog(`คำเตือน: อัปโหลด .xdf ไม่สำเร็จ (${(upXdf && upXdf.error) || 'unknown'})`);
            } else {
              appendRrLog(`บันทึกไฟล์ .xdf เข้าคลังสำเร็จ: ${upXdf.fileName}`);
            }
          }

          await refreshEcmLibraryData().catch(() => {});
          if ($('wizAutoUploadLibStatus')) {
            $('wizAutoUploadLibStatus').className = 'wiz-banner is-ok';
            $('wizAutoUploadLibStatus').textContent = `✅ บันทึกไฟล์ต้นฉบับ ${ctx.partCode || ctx.ecmidHex} (${ctx.model}) เข้าคลัง ECM Library แล้ว! ครั้งต่อไปทุกคนกด Virtual Read รุ่นนี้ได้ทันทีใน 1 คลิก`;
            $('wizAutoUploadLibStatus').classList.remove('hidden');
          }
        } else {
          if ($('wizAutoUploadLibStatus')) {
            $('wizAutoUploadLibStatus').className = 'wiz-banner is-ok';
            $('wizAutoUploadLibStatus').textContent = `✅ ตรวจสอบขนาดตรงรุ่น ${ctx.expectedKb} KB และเปิดไฟล์เข้าหน้าจูน (เฉพาะเครื่องนี้) เรียบร้อยแล้ว`;
            $('wizAutoUploadLibStatus').classList.remove('hidden');
          }
        }

        meState.rrDumpBytes = binBuf;
        meState.rrDumpName = binFile.name;
        loadBinAndMetadata('', binFile.name, '', binBuf);
        if (xdfFile && xdfText) {
          loadXdfXml('', xdfFile.name, xdfText);
        } else {
          await tryAutoMatchXdfForEcmid(ctx.ecmidCompact, ctx.partCode);
        }
        if ($('wizVrMissingCard')) $('wizVrMissingCard').classList.add('hidden');
        if ($('rrSaveBtn')) $('rrSaveBtn').disabled = false;
        if ($('rrLoadTuneBtn')) $('rrLoadTuneBtn').disabled = false;
        setRrProgress(100, `✅ พร้อมจูนแล้ว! ${binFile.name} (${(binBuf.length / 1024).toFixed(0)} KB)`);
        showToastMsg(`Virtual Read พร้อมจูนแล้ว: ${binFile.name}`, 'ok');
      } catch (err) {
        const msg = err.message || 'ไม่สามารถนำเข้าไฟล์ได้';
        if ($('wizVrSizeCheckLine')) {
          $('wizVrSizeCheckLine').className = 'wiz-vr-size-check is-bad';
          $('wizVrSizeCheckLine').textContent = `⛔ ${msg}`;
          $('wizVrSizeCheckLine').classList.remove('hidden');
        }
        appendRrLog(`VR UPLOAD FAIL: ${msg}`);
        showToastMsg(msg, 'bad');
        if (btn) btn.disabled = false;
      }
    }

    function getSelectedWebReadEngine() {
      const sel = $('rrWebReadEngineSelect');
      if (!sel || IS_DESKTOP) return 'desktop';
      return sel.value === 'bridge' && meState.hondaEcuFound ? 'bridge' : 'webserial';
    }

    function refreshVendorLockUI() {
      const lockedShindengen = isDetectedShindengen();
      const pendingConfirm = needsCandidateConfirmation();
      const webWriteBlocked = !IS_DESKTOP;
      const lockBanner = $('wizShindengenLockBanner');
      if (lockBanner) lockBanner.classList.toggle('hidden', !lockedShindengen);

      const readMethod = (meState.rrReadMethod === 'sim' && window.__PND_IS_ADMIN__)
        ? 'sim'
        : (meState.rrReadMethod === 'vr' ? 'vr' : 'direct');
      if ($('rrStartBtn')) {
        $('rrStartBtn').disabled = Boolean(meState.rrReading);
        const webEngine = getSelectedWebReadEngine();
        if (readMethod === 'sim') {
          $('rrStartBtn').textContent = '🧪 เริ่มดูดจำลอง (Admin Test)';
          $('rrStartBtn').title = 'เฉพาะ Admin: จำลองการดูดไฟล์ .bin + .xdf เพื่อทดสอบหน้าจูน (ไม่ยุ่งกับกล่องรถจริงและไม่อัปเข้าคลังจริง)';
        } else if (readMethod === 'vr') {
          $('rrStartBtn').textContent = '⚡ เริ่ม Virtual Read (ดึงไฟล์เดิมจากคลัง)';
          $('rrStartBtn').title = 'Virtual Read (VR): อ่าน ECM ID จริงจากสาย K-Line แล้วดึงไฟล์ Stock ตรงรหัสจากคลัง ECM Library มาจูนทันที';
        } else {
          $('rrStartBtn').textContent = !IS_DESKTOP
            ? (webEngine === 'bridge' && !lockedShindengen
              ? '🔌 ดูดตรงจากกล่องผ่าน Local HondaECU Bridge'
              : '🔌 เริ่มดูดตรงจากกล่อง K-Line (ไม่ต้องมีไฟล์ในคลัง)')
            : '🔌 เริ่มดูดตรงจากกล่อง ECU';
          $('rrStartBtn').title = 'ดูดตรงจากกล่องผ่าน K-Line (Read-Only ไม่เสี่ยงกล่องดับ): หากกล่องตอบกลับจริงจะดูดและอัปลงคลังอัตโนมัติ แต่หากกล่องล็อกไม่ตอบ (EMPTY/7F) จะหยุดและโชว์ Hex จริงทันที';
        }
      }
      if ($('wizGoReadStepBtn')) {
        $('wizGoReadStepBtn').disabled = false;
        $('wizGoReadStepBtn').textContent = 'ไปขั้น 3: ดูดไฟล์ .bin →';
        if (pendingConfirm) {
          $('wizGoReadStepBtn').title = 'แนะนำกดยืนยันรุ่นจากรหัสบนกล่องด้านบนก่อน (แต่เข้าหน้าดูดได้)';
        }
      }
      if ($('wizGoWriteStepBtn')) {
        $('wizGoWriteStepBtn').disabled = Boolean(lockedShindengen || webWriteBlocked || pendingConfirm);
        $('wizGoWriteStepBtn').title = pendingConfirm
          ? 'กรุณากดยืนยันรุ่นจากรหัสบนกล่องด้านบนก่อน'
          : (webWriteBlocked
            ? 'หน้าเว็บดูดไฟล์ได้อย่างเดียว — การอัดไฟล์ลงกล่องต้องใช้โปรแกรม Desktop (.exe) เพื่อความปลอดภัย'
            : (lockedShindengen ? 'กล่อง Shindengen ยังไม่รองรับการอัด' : 'ไปหน้าอัดไฟล์ลงกล่อง ECU'));
      }
      refreshShindengenStockAction();
      updateFlashButtonsUI();
    }

    async function detectHondaEcuInWizard() {
      const stEl = $('wizHondaEcuStatus');
      const pathInp = $('wizHondaEcuPathInput');
      const engSel = $('rrWebReadEngineSelect');
      const engHint = $('rrWebReadEngineHint');
      if (!window.ecuAPI || !window.ecuAPI.hondaEcuDetect) {
        meState.hondaEcuFound = false;
        if (stEl) stEl.textContent = 'ไม่พบตัวตรวจจับ HondaECU';
        return;
      }
      const det = await window.ecuAPI.hondaEcuDetect().catch(() => ({ found: false, recommendedPath: '' }));
      meState.hondaEcuFound = Boolean(det && det.found);
      if (det && det.recommendedPath) {
        meState.hondaEcuPath = det.recommendedPath;
        if (pathInp && !pathInp.value.trim()) pathInp.value = det.recommendedPath;
      }
      if (stEl) {
        stEl.textContent = meState.hondaEcuFound
          ? `✅ พบ HondaECU พร้อมใช้งาน: ${det.recommendedPath}`
          : '⚠️ ยังไม่พบ HondaECU ในเครื่อง — กดปุ่ม "วิธีติดตั้ง HondaECU ↗" เพื่อดาวน์โหลดฟรี แล้วกด "ค้นหาใหม่"';
      }
      if (!IS_DESKTOP && engSel) {
        const bridgeOpt = engSel.querySelector('option[value="bridge"]');
        if (bridgeOpt) {
          bridgeOpt.disabled = !meState.hondaEcuFound;
          bridgeOpt.textContent = meState.hondaEcuFound
            ? `Local HondaECU Bridge (✅ พร้อมใช้งาน: ${det.recommendedPath})`
            : 'Local HondaECU Bridge (ยังไม่พบ HondaECU.exe/.py บนเครื่องเซิร์ฟเวอร์)';
        }
        if (!meState.hondaEcuFound && engSel.value === 'bridge') {
          engSel.value = 'webserial';
        }
        if (engHint) {
          engHint.textContent = meState.hondaEcuFound
            ? `✅ ตรวจพบ HondaECU บนเครื่องเซิร์ฟเวอร์แล้ว — เลือกได้ทั้ง Web Serial ในเบราว์เซอร์ หรือ Local HondaECU Bridge`
            : 'พร้อมดูดผ่าน Web Serial ในเบราว์เซอร์ทันที (โปรโตคอล HondaECU 2-Part Key + Auto-Retry 3x) — หากต้องการใช้ Local Bridge ให้วาง HondaECU.exe ไว้ในเครื่องเซิร์ฟเวอร์แล้วกด "ตรวจ Bridge ใหม่"';
        }
      }
      refreshVendorLockUI();
    }

    async function refreshLaptopPowerState() {
      const hint = $('rrDetectedPowerHint');
      if (!window.ecuAPI || !window.ecuAPI.getPowerState) {
        meState.powerOnBattery = false;
        return;
      }
      const pw = await window.ecuAPI.getPowerState().catch(() => ({ ok: true, onBattery: false }));
      meState.powerOnBattery = Boolean(pw && pw.onBattery);
      if (hint) {
        hint.textContent = meState.powerOnBattery
          ? '⚠️ โน๊ตบุ๊กใช้แบตเตอรี่ — แนะนำเสียบสายชาร์จก่อนอัด!'
          : '✅ ไฟคอมปกติ + เปิดกันคอมหลับอัตโนมัติระหว่างดูด/อัด';
      }
    }

    async function scanRrFtdiDevices() {
      if (!IS_DESKTOP || !window.ecuAPI.ftdiDiscover) return;
      const res = await window.ecuAPI.ftdiDiscover().catch(() => ({ devices: [] }));
      meState.rrFtdiDevices = (res && res.devices) || [];
      const sel = $('rrFtdiSelect');
      if (!sel) return;
      if (!meState.rrFtdiDevices.length) {
        sel.innerHTML = '<option value="0">-- ไม่พบสาย FTDI USB เสียบอยู่ --</option>';
      } else {
        sel.innerHTML = meState.rrFtdiDevices.map((d) =>
          `<option value="${d.index}">[${d.index}] ${escapeHtml(d.description)} (SN: ${escapeHtml(d.serialNumber)})</option>`
        ).join('');
      }
    }

    function setCardPill(elId, stateKind, labelText) {
      const el = $(elId);
      if (!el) return;
      el.className = `wiz-card-pill is-${stateKind}`;
      el.textContent = labelText;
    }

    function setCardNote(elId, text, stateKind = '') {
      const el = $(elId);
      if (!el) return;
      el.className = `wiz-stat-note${stateKind ? ` is-${stateKind}` : ''}`;
      el.textContent = text || '';
    }

    function renderEcmDebugPanel(debugTrace, ecuIdDecoded, ecuLookup) {
      const auditEl = $('wizDbgDbAudit');
      if (auditEl && EcuDb && EcuDb.CATALOG_INTEGRITY_REPORT) {
        const rep = EcuDb.CATALOG_INTEGRITY_REPORT;
        auditEl.textContent = rep.ok
          ? `ฐานข้อมูล ${rep.totalRows} รุ่น (${rep.uniqueEcmids} ECM ID ไม่ซ้ำ, ${rep.sharedEcmids.length} รหัสใช้ร่วมหลายรุ่น) • ตรวจแล้วปกติ`
          : `⚠️ พบความผิดปกติในฐานข้อมูล: ${rep.errors.length} รายการ`;
      }

      const trace = debugTrace || null;
      const dec = ecuIdDecoded || (trace && trace.frameDecode) || null;
      const lk = ecuLookup || (trace && trace.ecuLookup) || null;
      const hexByte = (v) => (v === null || v === undefined ? '—' : `0x${(v & 0xFF).toString(16).toUpperCase().padStart(2, '0')}`);

      if ($('wizDbgRawHex')) {
        const raw = (dec && dec.rawHex) || (trace && trace.lastRawHex) || '—';
        $('wizDbgRawHex').textContent = raw;
      }

      if ($('wizDbgChecksum')) {
        if (!dec || (!dec.rawHex && dec.expectedChecksum === null)) {
          $('wizDbgChecksum').textContent = 'ยังไม่มีเฟรมตอบกลับ';
        } else if (dec.expectedChecksum !== null && dec.actualChecksum !== null) {
          $('wizDbgChecksum').textContent = dec.checksumOk
            ? `✓ ผ่าน (Expected ${hexByte(dec.expectedChecksum)} == Actual ${hexByte(dec.actualChecksum)})`
            : `✕ ไม่ผ่าน (Expected ${hexByte(dec.expectedChecksum)} != Actual ${hexByte(dec.actualChecksum)})`;
        } else {
          $('wizDbgChecksum').textContent = dec.errorText || 'ตรวจไม่ได้ (เฟรมไม่ครบ)';
        }
      }

      if ($('wizDbgDecodeSteps')) {
        if (!dec) {
          $('wizDbgDecodeSteps').textContent = 'ยังไม่มีข้อมูลการสื่อสารจากกล่อง ECU';
        } else {
          const steps = [
            `1. Transport      : ${(trace && trace.transport) || (IS_DESKTOP ? 'FTDI D2XX / Web Serial' : 'Web Serial K-Line (10400 baud)')}`,
            `2. Frame Header   : ${dec.headerHex || '—'} (FrameLen=${dec.frameLen || 0}, Received=${dec.receivedLen || 0})`,
            `3. Checksum       : ${dec.checksumOk ? 'PASS' : `FAIL (${dec.errorCode || 'invalid'})`}`,
            `4. ECM ID Offsets : ${dec.frameOffsetStart !== null && dec.frameOffsetStart !== undefined ? `Offset ${dec.frameOffsetStart}..${dec.frameOffsetEnd} (Payload: ${dec.payloadHex || '—'})` : '—'}`,
            `5. 5-Byte ECM ID  : ${dec.valid ? dec.ecmidHex : `INVALID — ${dec.errorText || '—'}`}`,
            `6. Exact DB Match : ${lk && lk.known ? `พบตรงกัน ${lk.matchCount || 1} รุ่น → ${lk.model} (${lk.partNumber}) [${lk.vendor}]` : (dec.valid ? '0 รุ่น (ไม่พบในฐานข้อมูล 111 รุ่น)' : 'ข้าม (ECM ID ไม่ valid)')}`
          ];
          if (lk && lk.known && Array.isArray(lk.matches) && lk.matches.length > 1) {
            steps.push('   รายการที่ตรงทั้งหมด (Shared ECM ID):');
            lk.matches.forEach((m, idx) => {
              steps.push(`     #${idx + 1}: ${m.model} | ${m.partNumber || m.partCode} | ${m.vendor} | ${m.romKb || '-'} KB`);
            });
          }
          $('wizDbgDecodeSteps').textContent = steps.join('\n');
        }
      }

      if ($('wizDbgTxRxLog')) {
        const logRows = (trace && Array.isArray(trace.txRxLog) && trace.txRxLog.length) ? trace.txRxLog : [];
        if (!logRows.length) {
          $('wizDbgTxRxLog').textContent = '—';
        } else {
          $('wizDbgTxRxLog').textContent = logRows.map((r) => {
            const t = r.ts ? r.ts.slice(11, 23) : '--:--:--.---';
            const status = r.valid ? `OK (${r.ecmidHex || 'DATA'})` : (r.errorText || r.errorCode || 'NO DATA');
            return `[${t}] ${r.cmd}${r.attempt ? ` #${r.attempt}` : ''} TX:[${r.txHex}] → RX:[${r.rxHex || 'EMPTY'}] => ${status}`;
          }).join('\n');
        }
      }
    }

    function renderCandidatePickerUI(candidates, confirmedCand) {
      const box = $('wizCandidatePickerBox');
      const list = $('wizCandidateList');
      const sub = $('wizCandidateSub');
      if (!box || !list) return;
      if (!Array.isArray(candidates) || candidates.length <= 1) {
        box.classList.add('hidden');
        box.classList.remove('is-confirmed');
        list.innerHTML = '';
        return;
      }
      box.classList.remove('hidden');
      box.classList.toggle('is-confirmed', Boolean(confirmedCand));
      if (sub) {
        sub.textContent = confirmedCand
          ? `✅ ยืนยันแล้ว: ${confirmedCand.model} (${confirmedCand.part_code || confirmedCand.partCode}) — กดเปลี่ยนได้หากเลือกรหัสผิด`
          : 'กรุณาดูสติกเกอร์รหัสบนกล่อง ECU จริงของรถ แล้วกดเลือกรุ่นที่ตรงกันเพื่อปลดล็อกปุ่มดูด/อัดไฟล์';
      }
      list.innerHTML = candidates.map((c, idx) => {
        const pCode = c.part_code || c.partCode || '—';
        const mfr = String(c.manufacturer || c.vendor || '—').toUpperCase();
        const kb = c.rom_kb || c.romKb || '-';
        const yrs = c.years || '-';
        const isSel = Boolean(confirmedCand && (confirmedCand.part_code || confirmedCand.partCode) === pCode && confirmedCand.model === c.model);
        return `
          <button type="button" class="wiz-cand-btn${isSel ? ' selected' : ''}" data-cand-idx="${idx}">
            <strong>${isSel ? '✓ ' : ''}${escapeHtml(c.model)}</strong>
            <span class="mono">Part Code: ${escapeHtml(pCode)} • ${escapeHtml(mfr)} • ${escapeHtml(String(kb))} KB • ปี ${escapeHtml(yrs)}</span>
          </button>
        `;
      }).join('');
    }

    function selectConfirmedCandidate(idx) {
      const cands = Array.isArray(meState.pendingCandidates) ? meState.pendingCandidates : [];
      const chosen = cands[idx];
      if (!chosen) return;
      meState.confirmedCandidate = chosen;
      const pCode = chosen.part_code || chosen.partCode || '—';
      const mfr = String(chosen.manufacturer || chosen.vendor || '—').toUpperCase();
      const kb = chosen.rom_kb || chosen.romKb || null;
      meState.detectedVendor = mfr;
      meState.detectedEcuLookup = Object.assign({}, meState.detectedEcuLookup || {}, {
        known: true,
        ambiguous: false,
        confirmedByUser: true,
        model: chosen.model,
        partCode: pCode,
        ecuCode: pCode,
        partNumber: chosen.partNumber || pCode,
        vendor: mfr,
        manufacturer: mfr,
        expectedRomKb: kb
      });

      if ($('rrDetectedModel')) $('rrDetectedModel').textContent = chosen.model;
      if ($('rrDetectedVendor')) {
        $('rrDetectedVendor').textContent = `ค่ายกล่อง: ${mfr}${kb ? ` • ${kb} KB` : ''}`;
      }
      if ($('rrDetectedPart')) $('rrDetectedPart').textContent = `Part Code: ${pCode}`;
      setCardPill('rrModelStatusBadge', 'live', 'อ่านจากกล่องจริง');
      setCardNote('rrModelStatusNote', 'ยืนยันรุ่นจากรหัสบนกล่องแล้ว', 'live');
      if ($('rrTypeSelect')) {
        $('rrTypeSelect').value = mfr === 'SHINDENGEN' ? 'shindengen' : 'keihin';
      }
      if ($('rrSizeSelect') && kb) {
        const optExists = Array.from($('rrSizeSelect').options).some((o) => Number(o.value) === Number(kb));
        if (optExists) $('rrSizeSelect').value = String(kb);
      }
      if ($('meLiveEcuIdentityBadge') && meState.detectedEcmidHex) {
        $('meLiveEcuIdentityBadge').textContent = `${pCode} • ${chosen.model} (${meState.detectedEcmidHex})`;
      }
      renderCandidatePickerUI(cands, chosen);
      refreshVendorLockUI();
      showToastMsg(`ยืนยันรุ่นกล่องแล้ว: ${chosen.model} (${pCode})`, 'ok');
    }

    /**
     * Strictly clear all ECU identity state & cards to "—" (Rule 4: zero stale data on disconnect/new bike).
     */
    function clearDetectedEcuCards(statusReason = 'ยังไม่ได้เชื่อมต่อ', badgeState = 'empty', debugTrace = null, ecuIdDecoded = null) {
      meState.detectedEcuLookup = null;
      meState.detectedEcmidCompact = '';
      meState.detectedEcmidHex = '';
      meState.detectedVendor = '';
      meState.pendingCandidates = [];
      meState.confirmedCandidate = null;
      renderCandidatePickerUI([], null);

      const pillLabel = badgeState === 'error' ? 'ผิดพลาด' : 'ไม่มีข้อมูล';
      const noteKind = badgeState === 'error' ? 'error' : '';

      if ($('rrDetectedModel')) $('rrDetectedModel').textContent = '—';
      if ($('rrDetectedVendor')) $('rrDetectedVendor').textContent = 'ค่ายกล่อง: —';
      setCardPill('rrModelStatusBadge', badgeState, pillLabel);
      setCardNote('rrModelStatusNote', statusReason, noteKind);

      if ($('rrDetectedEcmid')) $('rrDetectedEcmid').textContent = '—';
      if ($('rrDetectedPart')) $('rrDetectedPart').textContent = 'Part Code: —';
      setCardPill('rrEcmidStatusBadge', badgeState, pillLabel);
      setCardNote('rrEcmidStatusNote', statusReason, noteKind);

      if ($('rrDetectedVolt')) $('rrDetectedVolt').textContent = '—';
      if ($('rrDetectedVoltHint')) $('rrDetectedVoltHint').textContent = statusReason;
      if ($('rrDetectedRpm')) $('rrDetectedRpm').textContent = '—';

      if ($('meLiveEcuIdentityBadge')) $('meLiveEcuIdentityBadge').textContent = 'ECMID: —';
      renderEcmDebugPanel(debugTrace, ecuIdDecoded, null);
      refreshVendorLockUI();
    }

    function applyDetectedEcuToReadRom(ecuIdDecoded, ecuLookup, voltage, rpm, debugTrace = null) {
      const dec = ecuIdDecoded || { valid: false };

      // Rule 3 & D: Update the 2 cards ONLY when decode succeeded and valid === true
      if (!dec.valid) {
        const errReason = dec.errorText
          || (dec.errorCode === 'bad_checksum' ? 'Checksum ไม่ถูกต้อง'
            : dec.errorCode === 'incomplete_frame' ? 'ความยาวเฟรมไม่ครบ'
            : dec.errorCode === 'no_response' ? 'ECU ไม่ตอบ'
            : 'ยังไม่ได้เชื่อมต่อ');
        const isErr = Boolean(dec.errorCode && dec.errorCode !== 'disconnected');
        clearDetectedEcuCards(errReason, isErr ? 'error' : 'empty', debugTrace, dec);
        // Still display real battery/RPM if table telemetry responded independently
        if (Number.isFinite(Number(voltage)) && $('rrDetectedVolt')) {
          $('rrDetectedVolt').textContent = `${Number(voltage).toFixed(1)} V`;
          if ($('rrDetectedVoltHint')) {
            $('rrDetectedVoltHint').textContent = Number(voltage) < 12.2 ? '⛔ แบตต่ำกว่า 12.2V (ห้ามอัด)' : '✅ แรงดันแบตผ่านเกณฑ์';
          }
        }
        if (Number.isFinite(Number(rpm)) && $('rrDetectedRpm')) {
          $('rrDetectedRpm').textContent = `${Math.round(Number(rpm))} RPM`;
        }
        return;
      }

      // Pure exact match via matchModel (never guesses or picks first when multiple candidates exist)
      const exactMatch = (EcuDb && typeof EcuDb.matchModel === 'function')
        ? EcuDb.matchModel(dec.ecmidBytes && dec.ecmidBytes.length === 5 ? dec.ecmidBytes : dec.ecmidCompact)
        : null;
      const lk = (ecuLookup && ecuLookup.known)
        ? ecuLookup
        : (exactMatch && exactMatch.matched && EcuDb ? EcuDb.lookupEcmid(dec.ecmidCompact) : { known: false, candidates: [], matches: [] });
      const candidates = (exactMatch && Array.isArray(exactMatch.candidates) && exactMatch.candidates.length)
        ? exactMatch.candidates
        : (Array.isArray(lk.candidates) ? lk.candidates : (Array.isArray(lk.matches) ? lk.matches : []));
      const isKnown = Boolean(lk && lk.known);
      const isMulti = isKnown && candidates.length > 1;
      const displayPart = (exactMatch && exactMatch.matched && exactMatch.displayPartCode)
        ? exactMatch.displayPartCode
        : (lk.partCode || lk.ecuCode || lk.partNumber || '—');
      const displayVendor = String((exactMatch && exactMatch.matched && exactMatch.displayVendor) || lk.manufacturer || lk.vendor || '—').toUpperCase();

      meState.detectedEcuLookup = isKnown ? lk : null;
      meState.detectedEcmidCompact = dec.ecmidCompact || '';
      meState.detectedEcmidHex = dec.ecmidHex || '';
      meState.detectedVendor = isKnown ? displayVendor : '';
      meState.pendingCandidates = isMulti ? candidates : [];
      meState.confirmedCandidate = null;

      // Card 2: Raw 5-byte ECM ID + exact part_code from ecm_database.json (never synthesized prefix)
      if ($('rrDetectedEcmid')) $('rrDetectedEcmid').textContent = dec.ecmidHex;
      if ($('rrDetectedPart')) {
        $('rrDetectedPart').textContent = isKnown
          ? `Part Code: ${displayPart}`
          : 'Part Code: — (ไม่พบในฐานข้อมูล)';
      }
      setCardPill('rrEcmidStatusBadge', 'live', 'อ่านจากกล่องจริง');
      setCardNote(
        'rrEcmidStatusNote',
        dec.frameOffsetStart !== null && dec.frameOffsetStart !== undefined
          ? `Checksum ผ่าน • Offset ${dec.frameOffsetStart}–${dec.frameOffsetEnd}`
          : 'Checksum ผ่าน (5 ไบต์จริง)',
        'live'
      );

      // Card 1: Model from 111-model exact database + uppercase manufacturer (KEIHIN / SHINDENGEN)
      if ($('rrDetectedModel')) {
        $('rrDetectedModel').textContent = isKnown ? lk.model : 'ไม่พบในฐานข้อมูล';
      }
      if ($('rrDetectedVendor')) {
        $('rrDetectedVendor').textContent = isKnown
          ? `ค่ายกล่อง: ${displayVendor}${(!isMulti && lk.expectedRomKb) ? ` • ${lk.expectedRomKb} KB` : ''}`
          : 'ค่ายกล่อง: —';
      }
      if (isKnown && !isMulti) {
        setCardPill('rrModelStatusBadge', 'live', 'อ่านจากกล่องจริง');
        setCardNote('rrModelStatusNote', 'เทียบตรง 100% จาก ecm_database.json (111 รุ่น)', 'live');
      } else if (isMulti) {
        setCardPill('rrModelStatusBadge', 'live', 'อ่านจากกล่องจริง');
        setCardNote('rrModelStatusNote', 'ECM ID นี้ใช้ร่วมกันหลายรุ่น ต้องยืนยันจากรหัสบนกล่อง', 'error');
      } else {
        setCardPill('rrModelStatusBadge', 'empty', 'ไม่มีข้อมูล');
        setCardNote('rrModelStatusNote', 'อ่าน ECM ID จริงได้แล้ว แต่ไม่มีรหัสนี้ในฐานข้อมูล 111 รุ่น', '');
      }

      renderCandidatePickerUI(isMulti ? candidates : [], null);

      if ($('rrDetectedVolt')) {
        $('rrDetectedVolt').textContent = Number.isFinite(Number(voltage)) ? `${Number(voltage).toFixed(1)} V` : '—';
      }
      if ($('rrDetectedVoltHint')) {
        if (!Number.isFinite(Number(voltage))) $('rrDetectedVoltHint').textContent = 'ยังไม่อ่านค่าแบตได้';
        else if (Number(voltage) < 12.2) $('rrDetectedVoltHint').textContent = '⛔ แบตต่ำกว่า 12.2V (ห้ามอัด)';
        else $('rrDetectedVoltHint').textContent = '✅ แรงดันแบตผ่านเกณฑ์';
      }
      if ($('rrDetectedRpm')) {
        $('rrDetectedRpm').textContent = Number.isFinite(Number(rpm)) ? `${Math.round(Number(rpm))} RPM` : '—';
      }

      if (isKnown && !isMulti) {
        if ($('rrTypeSelect') && displayVendor) {
          $('rrTypeSelect').value = displayVendor.includes('SHINDENGEN') ? 'shindengen' : 'keihin';
        }
        if ($('rrSizeSelect') && lk.expectedRomKb) {
          const optExists = Array.from($('rrSizeSelect').options).some((o) => Number(o.value) === Number(lk.expectedRomKb));
          if (optExists) $('rrSizeSelect').value = String(lk.expectedRomKb);
        }
      }
      if ($('meLiveEcuIdentityBadge')) {
        $('meLiveEcuIdentityBadge').textContent = isKnown
          ? `${displayPart} • ${lk.model} (${dec.ecmidHex})`
          : `ECMID: ${dec.ecmidHex} (ไม่พบในฐานข้อมูล)`;
      }
      renderEcmDebugPanel(debugTrace, dec, lk);
      refreshVendorLockUI();
    }

    function uint8ToBase64(u8) {
      const arr = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8 || []);
      let bin = '';
      const step = 0x8000;
      for (let i = 0; i < arr.length; i += step) {
        bin += String.fromCharCode.apply(null, arr.subarray(i, i + step));
      }
      return btoa(bin);
    }

    async function uploadDumpedRomToEcmLibrary(bytes, fileName, ecmidCompact, partCode, { auto = false } = {}) {
      const card = $('wizAutoUploadLibStatus');
      if (!bytes || !bytes.length) return { ok: false, error: 'ไม่มีข้อมูลไฟล์ .bin' };
      if (!window.ecuAPI || !window.ecuAPI.ecmLibraryUpload) {
        if (card && !auto) {
          card.className = 'wiz-banner is-warn';
          card.textContent = '⚠️ โหมดนี้ยังไม่เชื่อมต่อ API คลัง ECM Library กลาง';
          card.classList.remove('hidden');
        }
        return { ok: false, error: 'ไม่มี API อัปโหลดเข้าคลัง' };
      }
      const normId = String(ecmidCompact || meState.detectedEcmidCompact || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      const lk = meState.detectedEcuLookup || {};
      const normPart = String(partCode || lk.partCode || lk.ecuCode || '').trim().toUpperCase();
      if (!normId && !normPart) {
        const msg = 'ยังไม่มี ECM ID หรือ Part Code ของกล่องนี้ — ไม่สามารถจับคู่รุ่นเพื่ออัปลงคลังอัตโนมัติได้';
        if (card) {
          card.className = 'wiz-banner is-warn';
          card.textContent = `⚠️ ${msg}`;
          card.classList.remove('hidden');
        }
        return { ok: false, error: msg };
      }

      if (card) {
        card.className = 'wiz-banner is-info';
        card.textContent = `☁️ กำลังอัปโหลดไฟล์ ${fileName} เข้าคลัง ECM Library...`;
        card.classList.remove('hidden');
      }
      try {
        const entry = findMatchingLibraryEntryForDetected();
        const upRes = await window.ecuAPI.ecmLibraryUpload({
          key: (entry && entry.key) || '',
          ecmidCompact: normId,
          partCode: normPart,
          kind: 'bin',
          fileName: fileName || `${normPart || normId}_stock.bin`,
          base64Data: uint8ToBase64(bytes),
          notes: `ดูดจากกล่องจริงผ่าน K-Line (${new Date().toLocaleString('th-TH')})`
        });
        if (upRes && upRes.ok) {
          const ent = upRes.entry || {};
          const lbl = ent.model ? `${ent.partCode || normPart} (${ent.model})` : (normPart || normId);
          if (card) {
            card.className = 'wiz-banner is-ok';
            card.textContent = `☁️ อัปโหลดไฟล์เข้าคลัง ECM Library สำเร็จแล้ว! รุ่น ${lbl} → ไฟล์ ${upRes.fileName}`;
            card.classList.remove('hidden');
          }
          appendRrLog(`อัปโหลดไฟล์เข้าคลัง ECM Library สำเร็จ: ${upRes.fileName} (${lbl})`);
          await refreshEcmLibraryData().catch(() => {});
          if (!auto) showToastMsg(`อัปโหลดเข้าคลัง ECM Library สำเร็จ (${lbl})`, 'ok');
          return upRes;
        }
        const errTxt = (upRes && upRes.error) || 'อัปโหลดเข้าคลังไม่สำเร็จ';
        if (card) {
          card.className = 'wiz-banner is-warn';
          card.textContent = `⚠️ ยังอัปโหลดเข้าคลังไม่ได้: ${errTxt}`;
          card.classList.remove('hidden');
        }
        appendRrLog(`อัปโหลดเข้าคลังไม่สำเร็จ: ${errTxt}`);
        if (!auto) showToastMsg(errTxt, 'warn');
        return { ok: false, error: errTxt };
      } catch (err) {
        const errTxt = err.message || 'อัปโหลดเข้าคลังผิดพลาด';
        if (card) {
          card.className = 'wiz-banner is-warn';
          card.textContent = `⚠️ อัปโหลดเข้าคลังผิดพลาด: ${errTxt}`;
          card.classList.remove('hidden');
        }
        return { ok: false, error: errTxt };
      }
    }

    async function tryAutoMatchXdfForEcmid(ecmidCompact, partCode) {
      const card = $('wizAutoXdfStatus');
      if (!window.ecuAPI || !window.ecuAPI.ecmLibraryList) return false;
      const listRes = await window.ecuAPI.ecmLibraryList().catch(() => null);
      const entries = (listRes && listRes.ok && Array.isArray(listRes.entries)) ? listRes.entries : [];
      const normId = String(ecmidCompact || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      const normPart = String(partCode || '').trim().toUpperCase();
      const matched = entries.find((e) =>
        (normPart && String(e.partCode || '').toUpperCase() === normPart && e.hasXdf)
        || (normId && String(e.ecmidCompact || '').toUpperCase() === normId && e.hasXdf)
      );
      const xdfName = matched && (matched.xdfFile || matched.xdfFileName);
      if (matched && xdfName && window.ecuAPI.ecmLibraryReadFile) {
        const xr = await window.ecuAPI.ecmLibraryReadFile({ fileName: xdfName, asText: true }).catch(() => null);
        if (xr && xr.ok && xr.text) {
          loadXdfXml('', xdfName, xr.text);
          if (card) {
            card.className = 'wiz-banner is-ok';
            card.textContent = `✅ จับคู่ .xdf จากคลัง ECM Library อัตโนมัติสำเร็จ: ${xdfName} (${matched.partNumber} • ${matched.model}) — พร้อมเปิดตารางทันที!`;
            card.classList.remove('hidden');
          }
          appendRrLog(`จับคู่ .xdf อัตโนมัติจากคลัง ECM Library: ${xdfName}`);
          return true;
        }
      }
      if (card) {
        card.className = 'wiz-banner is-warn';
        card.textContent = `⚠️ ยังไม่มี .xdf ของรหัสนี้${normId ? ` (${normId})` : ''} ในคลัง ECM Library — คุณยังบันทึกไฟล์ .bin หรือเปิดไฟล์ .xdf เองจากเครื่องได้`;
        card.classList.remove('hidden');
      }
      return false;
    }

    async function tryCompareReadRomWithStock(dumpedBytes, ecmidCompact, partCode) {
      const card = $('wizStockCompareCard');
      if (!card || !dumpedBytes || !dumpedBytes.length) return null;
      if (!window.ecuAPI || !window.ecuAPI.ecmLibraryList || !window.ecuAPI.ecmLibraryReadFile) {
        card.classList.add('hidden');
        return null;
      }
      const listRes = await window.ecuAPI.ecmLibraryList().catch(() => null);
      const entries = (listRes && listRes.ok && Array.isArray(listRes.entries)) ? listRes.entries : [];
      const normId = String(ecmidCompact || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
      const normPart = String(partCode || '').trim().toUpperCase();
      const matched = entries.find((e) =>
        (normPart && String(e.partCode || '').toUpperCase() === normPart && e.hasBin)
        || (normId && String(e.ecmidCompact || '').toUpperCase() === normId && e.hasBin)
      );

      let stockBytes = null;
      let stockLabel = '';
      const binName = matched && (matched.binFile || matched.binFileName);
      if (matched && binName) {
        const br = await window.ecuAPI.ecmLibraryReadFile({ fileName: binName, asText: false }).catch(() => null);
        if (br && br.ok && Array.isArray(br.bytes) && br.bytes.length) {
          stockBytes = new Uint8Array(br.bytes);
          stockLabel = `${matched.partNumber || matched.partCode} (${matched.model})`;
        }
      }

      const xdfItems = meState.allItems && meState.allItems.length ? meState.allItems : [];
      const cmp = Engine.compareReadRomAgainstStock(dumpedBytes, stockBytes, xdfItems, meState.itemMapByUniqueId);

      card.classList.remove('hidden', 'is-stock', 'is-tuned', 'is-no-stock');
      if (cmp.verdict === 'stock') {
        card.classList.add('is-stock');
        card.innerHTML = `
          <div><strong>🟢 ผลเทียบไฟล์ Stock: กล่องเดิมโรงงาน (Stock 100%)</strong></div>
          <div style="font-size:12.5px; opacity:0.9;">ตรงกับไฟล์ Stock ${escapeHtml(stockLabel)} ในคลัง ECM Library ทุกไบต์ (ไม่เคยถูกแก้ไข)</div>
        `;
        appendRrLog(`ผลเทียบไฟล์ Stock: กล่องเดิมโรงงาน 100% (${stockLabel})`);
      } else if (cmp.verdict === 'tuned') {
        card.classList.add('is-tuned');
        const chipsHtml = (cmp.changedItems || []).slice(0, 10).map((it) => (
          `<span class="wiz-stock-diff-chip">${escapeHtml(it.name)}: ${escapeHtml(it.afterText || `${it.changedCells} ช่อง`)}</span>`
        )).join('');
        const moreCount = Math.max(0, (cmp.changedItems || []).length - 10);
        card.innerHTML = `
          <div><strong>🟠 ผลเทียบไฟล์ Stock: กล่องนี้เคยถูกจูนมาแล้ว!</strong></div>
          <div style="font-size:12.5px;">${escapeHtml(cmp.summaryText)} (เทียบกับ ${escapeHtml(stockLabel)})</div>
          ${chipsHtml ? `<div class="wiz-stock-diff-list">${chipsHtml}${moreCount > 0 ? `<span class="wiz-stock-diff-chip">+อีก ${moreCount} รายการ</span>` : ''}</div>` : ''}
        `;
        appendRrLog(`ผลเทียบไฟล์ Stock: ${cmp.summaryText}`);
      } else {
        card.classList.add('is-no-stock');
        card.innerHTML = `
          <div><strong>ℹ️ เทียบไฟล์ Stock:</strong> ${escapeHtml(cmp.summaryText)}</div>
        `;
      }
      return cmp;
    }

    if (IS_DESKTOP && window.ecuAPI.onFlashProgress) {
      window.ecuAPI.onFlashProgress((p) => {
        if (!p || (!meState.rrReading && !meState.fwFlashing)) return;
        if (typeof p.pct === 'number') {
          if (meState.fwRecoverySession && meState.fwFlashing) {
            meState.fwRecoverySession.lastPct = p.pct;
          }
          const speedStr = p.readBytes !== undefined
            ? `${((p.readBytes || 0) / 1024).toFixed(1)} / ${((p.totalBytes || 0) / 1024).toFixed(1)} KB • ${p.kbps || 0} KB/s • ETA ${p.etaSec || 0}s`
            : (p.message || '');
          setRrProgress(p.pct, speedStr);
        }
        if (p.message) appendRrLog(p.message);
      });
    }

    function setFwLiveGuidePhase(phase = 'pre') {
      const box = $('fwLiveGuideBox');
      const title = $('fwGuideTitle');
      const badge = $('fwGuideBadge');
      const steps = $('fwGuideSteps');
      if (!box) return;
      const p = (phase === 'flashing' || phase === 'done') ? phase : 'pre';
      box.dataset.phase = p;
      if (p === 'flashing') {
        if (title) title.textContent = '🚨 กำลังเขียนข้อมูลลงกล่อง ECU — ห้ามทำ 4 อย่างนี้เด็ดขาด!';
        if (badge) badge.textContent = 'ระยะที่ 2/3 • กำลังอัดไฟล์ (ห้ามแตะสาย)';
        if (steps) {
          steps.innerHTML = `
            <li><span class="fw-guide-num mono">!</span><span><b>ห้ามถอดสาย USB หรือปลั๊ก 4-Pin เด็ดขาด</b> จนกว่าแถบสถานะจะขึ้นสำเร็จครบ 100%</span></li>
            <li><span class="fw-guide-num mono">!</span><span><b>ห้ามปิดสวิตช์กุญแจ OFF และห้ามกดสตาร์ทเครื่อง</b> ขณะกำลังลบและเขียนหน่วยความจำกล่อง</span></li>
            <li><span class="fw-guide-num mono">!</span><span><b>ห้ามปิดโปรแกรมหรือพับหน้าจอโน้ตบุ๊ก</b> ปล่อยให้โปรแกรมทำงานจนจบขั้นตอนตรวจซ้ำ</span></li>
            <li><span class="fw-guide-num mono">💡</span><span><b>หากสายหลุดกลางคัน:</b> อย่าเพิ่งตกใจ ให้เสียบสายกลับเข้าที่แล้วกดปุ่ม <b>สายหลุด / อัดต่อ (Recovery)</b></span></li>
          `;
        }
      } else if (p === 'done') {
        if (title) title.textContent = '✅ อัดไฟล์ลงกล่อง ECU สำเร็จครบ 100%! ทำตาม 4 ขั้นตอนนี้ก่อนสตาร์ทรถ';
        if (badge) badge.textContent = 'ระยะที่ 3/3 • อัดเสร็จสมบูรณ์';
        if (steps) {
          steps.innerHTML = `
            <li><span class="fw-guide-num mono">1</span><span><b>บิดสวิตช์กุญแจเป็น OFF รอ 5–10 วินาที</b> เพื่อให้กล่อง ECU บันทึกค่าและรีเซ็ตหน่วยความจำเรียบร้อย</span></li>
            <li><span class="fw-guide-num mono">2</span><span><b>บิดสวิตช์กุญแจกลับมาเป็น ON</b> สังเกตไฟรูปเครื่องยนต์ (MIL) ติดแล้วดับปกติ และเสียงปั๊มติ๊กทำงาน</span></li>
            <li><span class="fw-guide-num mono">3</span><span><b>เช็กโค้ด DTC และรีเซ็ตลิ้นเร่ง (TPS)</b> หากมีการเปลี่ยนแมพใหญ่หรือเปลี่ยนเรือนลิ้นเร่ง</span></li>
            <li><span class="fw-guide-num mono">4</span><span><b>สตาร์ทเครื่องเดินเบาเช็กค่าสดและ AFR</b> ในหน้าค่าสดหรือตาราง 2D ก่อนนำไปทดลองขี่จริง</span></li>
          `;
        }
      } else {
        if (title) title.textContent = '📋 คำแนะนำก่อนอัดไฟล์ลงกล่อง ECU (ตรวจครบ 4 ข้อเพื่อกันกล่องหลับ)';
        if (badge) badge.textContent = 'ระยะที่ 1/3 • เตรียมก่อนอัด';
        if (steps) {
          steps.innerHTML = `
            <li><span class="fw-guide-num mono">1</span><span><b>บิดสวิตช์กุญแจเป็น ON แต่ห้ามสตาร์ทเครื่อง</b> — รอบเครื่องต้องเป็น 0 RPM และปิดไฟหน้า/โหลดไฟที่ไม่จำเป็น</span></li>
            <li><span class="fw-guide-num mono">2</span><span><b>เช็กแรงดันแบตเตอรี่ ≥ 12.2V</b> — แนะนำคีบเครื่องชาร์จไฟเลี้ยง 13.5V ไว้ตลอดการอัดเพื่อกันไฟตกกลางคัน</span></li>
            <li><span class="fw-guide-num mono">3</span><span><b>ตรวจไฟล์ .bin ให้ตรงรุ่นและขนาดกล่อง 100%</b> — เสียบสาย FTDI 4-Pin ให้แน่น และปิดโปรแกรมจูนอื่นที่แย่งพอร์ต COM</span></li>
            <li><span class="fw-guide-num mono">4</span><span><b>เสียบสายชาร์จโน้ตบุ๊ก</b> — ห้ามปล่อยให้คอมพิวเตอร์พักหน้าจอหรือแบตหมดระหว่างกำลังเขียนข้อมูล</span></li>
          `;
        }
      }
    }

    function askFwSafetyConfirmation(meta = {}) {
      const modal = $('fwConfirmModal');
      const goBtn = $('fwConfirmGoBtn');
      const cancelBtn = $('fwConfirmCancelBtn');
      if (!modal || !goBtn || !cancelBtn) {
        return Promise.resolve(window.confirm(`ยืนยันเริ่มอัดไฟล์ ${meta.fileName || ''} ลงกล่อง ECU?`));
      }
      if ($('fwConfModel')) $('fwConfModel').textContent = meta.model || 'ตามรุ่นที่ตรวจพบจากกล่อง';
      if ($('fwConfEcmid')) $('fwConfEcmid').textContent = meta.ecmidHex || '—';
      if ($('fwConfFile')) $('fwConfFile').textContent = meta.fileName || '—';
      if ($('fwConfMode')) $('fwConfMode').textContent = meta.modeLabel || 'อัดมาตรฐาน';
      modal.classList.remove('hidden');

      return new Promise((resolve) => {
        const cleanup = (ok) => {
          modal.classList.add('hidden');
          goBtn.removeEventListener('click', onGo);
          cancelBtn.removeEventListener('click', onCancel);
          modal.removeEventListener('click', onBackdrop);
          resolve(ok);
        };
        const onGo = () => cleanup(true);
        const onCancel = () => cleanup(false);
        const onBackdrop = (ev) => {
          if (ev.target === modal) cleanup(false);
        };
        goBtn.addEventListener('click', onGo);
        cancelBtn.addEventListener('click', onCancel);
        modal.addEventListener('click', onBackdrop);
      });
    }

    function setFwStageTracker(stageMap = {}) {
      const wrap = $('fwStageTracker');
      if (!wrap) return;
      wrap.querySelectorAll('[data-fw-stage]').forEach((el) => {
        const k = el.dataset.fwStage;
        const st = stageMap[k] || 'idle';
        el.classList.toggle('is-active', st === 'active');
        el.classList.toggle('is-done', st === 'done');
        el.classList.toggle('is-error', st === 'error');
      });
    }

    function setFwTrafficState(mode, titleTxt, hintTxt) {
      const m = mode === 'pass' ? 'pass' : (mode === 'block' ? 'block' : 'wait');
      const applyCls = (el) => {
        if (!el) return;
        el.classList.remove('is-wait', 'is-pass', 'is-block');
        el.classList.add(`is-${m}`);
      };
      applyCls($('fwMasterLed'));
      applyCls($('fwDockLed'));
      const pill = $('fwTrafficPill');
      if (pill) {
        applyCls(pill);
        pill.textContent = m === 'pass' ? '🟢 ผ่านครบ 7 ข้อ' : (m === 'block' ? '🔴 บล็อก • ห้ามอัด' : '🟡 รอตรวจ');
      }
      const dock = $('fwActionDock');
      if (dock) dock.classList.toggle('is-armed', m === 'pass');
      if ($('fwReadyTitle') && titleTxt) $('fwReadyTitle').textContent = titleTxt;
      if ($('fwReadyHint') && hintTxt) $('fwReadyHint').textContent = hintTxt;
    }

    function updateFlashButtonsUI() {
      const btn = $('fwFlashStartBtn');
      const hasErr = Boolean(meState.tableErrorAudit && meState.tableErrorAudit.hasErrors);
      const autoLocked = isAutoScanFlashLocked();
      const shindengenLocked = isDetectedShindengen();
      const locked = !IS_DESKTOP || shindengenLocked || hasErr || autoLocked || needsCandidateConfirmation();
      const armed = !locked && meState.fwPreFlightPassed && !meState.fwFlashing;
      if (btn) {
        btn.disabled = !armed;
        btn.textContent = meState.fwFlashing
          ? (meState.fwFastMode ? '⚡ กำลังอัดไว (Fast Flash)...' : '⚡ กำลังอัดไฟล์ลงกล่อง ECU...')
          : (meState.fwFastMode ? '⚡ เริ่มอัดไว (Fast Flash)' : '⚡ เริ่มอัดไฟล์ลงกล่อง ECU');
      }
      if (meState.fwFlashing) {
        setFwTrafficState('pass', 'กำลังอัดไฟล์ลงกล่อง ECU...', 'ห้ามปิดสวิตช์กุญแจหรือถอดสาย USB จนกว่าจะเสร็จ 100%');
      } else if (armed) {
        setFwTrafficState('pass', 'พร้อมอัดไฟล์ลงกล่อง ECU แล้ว', 'ผ่านเช็กลิสต์ทั้ง 7 ข้อ — ระบบจะสำรองไฟล์เดิมและตรวจกล่องตื่นให้อัตโนมัติ');
      } else if (!IS_DESKTOP) {
        setFwTrafficState('block', 'โหมดเว็บไม่สามารถอัดไฟล์ลงกล่องได้', 'กรุณาใช้โปรแกรม Desktop (.exe) + HondaECU เพื่อความปลอดภัยสูงสุด');
      } else if (shindengenLocked) {
        setFwTrafficState('block', 'ล็อกการอัดสำหรับกล่อง Shindengen', 'รุ่นนี้ยังไม่ปลดล็อกการอัดไฟล์ (สามารถแก้ตารางและดูค่าสดได้ตามปกติ)');
      } else if (meState.fwPreFlightResult && !meState.fwPreFlightPassed) {
        setFwTrafficState('block', 'บล็อกการอัดไฟล์ (ไม่ผ่านเช็กลิสต์)', 'แก้ไขรายการไฟแดงด้านขวาให้ผ่านครบก่อนเพื่อป้องกันกล่องหลับ');
      } else {
        setFwTrafficState('wait', 'ยังไม่พร้อมอัดไฟล์ลงกล่อง', 'เลือกไฟล์ .bin และกดตรวจเช็กลิสต์ทั้ง 7 ข้อให้ผ่านก่อนเพื่อปลดล็อกปุ่มอัด');
      }
    }

    function getStagedWriteRom() {
      if (meState.fwOverrideBytes && meState.fwOverrideBytes.length) {
        return {
          bytes: meState.fwOverrideBytes,
          name: meState.fwOverrideName || 'selected_rom.bin',
          info: Rom.inspectHondaRom(meState.fwOverrideBytes),
          chkMsg: 'ไฟล์จากเครื่อง (ระบบจะตรวจ/แก้ Checksum ก่อนอัด)'
        };
      }
      if (!meState.editBytes || !meState.editBytes.length) return null;
      const forceFix = Boolean($('meForceChecksumCheckbox') && $('meForceChecksumCheckbox').checked);
      const smart = Engine.applySmartChecksum(meState.origBytes, meState.editBytes, meState.xdfDef, { forceFix });
      const baseName = meState.binName || 'tuned_ecu.bin';
      return {
        bytes: smart.bytes,
        name: countModifiedBytes() > 0 ? baseName.replace(/(\.[^.]+)?$/, '_tuned$1') : baseName,
        info: Rom.inspectHondaRom(smart.bytes),
        chkMsg: smart.message
      };
    }

    function refreshWritePaneSummary() {
      const el = $('fwRomSummary');
      const dz = $('fwDropZone');
      const fnEl = $('fwRomFileName');
      const srcChip = $('fwRomSourceChip');
      const sizeEl = $('fwMetaSize');
      const crcEl = $('fwMetaCrc');
      const modelEl = $('fwMetaModel');
      const chkEl = $('fwMetaChk');
      const staged = getStagedWriteRom();
      if (!staged) {
        if (el) el.textContent = 'ยังไม่ได้เปิดไฟล์ .bin — กรุณาเปิดไฟล์ในหน้าจูนหรือลากวางไฟล์ .bin ที่นี่';
        if (fnEl) fnEl.textContent = 'ลากวางไฟล์ .bin ที่นี่ หรือกดเลือกไฟล์';
        if (dz) dz.classList.remove('has-file');
        if (srcChip) {
          srcChip.textContent = 'ยังไม่ได้เลือก';
          srcChip.classList.remove('is-ready');
        }
        if (sizeEl) sizeEl.textContent = '—';
        if (crcEl) crcEl.textContent = '—';
        if (modelEl) modelEl.textContent = '—';
        if (chkEl) chkEl.textContent = '—';
        return;
      }
      const analysis = EcuDb ? EcuDb.identifyRomFile(staged.bytes, staged.name, '') : {};
      const modelTxt = analysis.model ? `${analysis.partNumber || analysis.ecuCode} (${analysis.model})` : (analysis.ecuCode || '—');
      if (el) el.textContent = `${staged.name} • ${staged.info.sizeKb} KB • CRC32 ${staged.info.crc32Hex} • ${modelTxt} • ${staged.chkMsg}`;
      if (fnEl) fnEl.textContent = staged.name;
      if (dz) dz.classList.add('has-file');
      if (srcChip) {
        srcChip.textContent = (meState.fwOverrideBytes && meState.fwOverrideBytes.length) ? 'ไฟล์จากเครื่อง' : 'จากหน้าจูน (.bin)';
        srcChip.classList.add('is-ready');
      }
      if (sizeEl) sizeEl.textContent = `${staged.info.sizeKb} KB`;
      if (crcEl) crcEl.textContent = staged.info.crc32Hex || '—';
      if (modelEl) modelEl.textContent = modelTxt;
      if (chkEl) chkEl.textContent = staged.chkMsg || 'แก้ไขอัตโนมัติ';
      if ($('fwTypeSelect') && analysis.vendor) {
        $('fwTypeSelect').value = String(analysis.vendor).toLowerCase().includes('shindengen') ? 'shindengen' : 'keihin';
      }
    }

    function resetWritePreFlightUI(msg) {
      meState.fwPreFlightPassed = false;
      meState.fwPreFlightResult = null;
      setFwStageTracker({ backup: 'idle', write: 'idle', verify: 'idle' });
      if ($('fwSafetyBanner')) {
        $('fwSafetyBanner').className = 'wiz-banner is-info';
        $('fwSafetyBanner').textContent = msg || 'กด "ตรวจเช็กลิสต์ทั้ง 7 ข้อเดี๋ยวนี้" เพื่อตรวจ ECM ID จริง, ขนาดไฟล์, Checksum, แบตเตอรี่ และสถานะไฟคอม';
      }
      if ($('fwSafetyList')) {
        $('fwSafetyList').innerHTML = '<div class="fw-led-placeholder">กดปุ่มสีเขียวด้านบนเพื่อสแกนกล่อง ECU จริงและเปิดไฟสถานะเช็กลิสต์ทั้ง 7 ข้อ</div>';
      }
      if ($('fwConfirmChk')) $('fwConfirmChk').checked = false;
      if ($('fwConfirmWordInput')) $('fwConfirmWordInput').value = '';
      updateFlashButtonsUI();
    }

    function renderWritePreFlightResult(evalObj, errorMsg) {
      const banner = $('fwSafetyBanner');
      const list = $('fwSafetyList');
      const ev = evalObj || null;
      const hasTableErrs = Boolean(meState.tableErrorAudit && meState.tableErrorAudit.hasErrors);
      const autoLocked = isAutoScanFlashLocked();
      meState.fwPreFlightPassed = Boolean(ev && ev.canFlash && !hasTableErrs && !autoLocked && IS_DESKTOP && !isDetectedShindengen());
      meState.fwPreFlightResult = ev;
      if (banner) {
        if (meState.fwPreFlightPassed) {
          banner.className = 'wiz-banner is-ok';
          banner.textContent = `✅ ผ่านครบทุกด่าน! กล่องตรงรุ่น (${ev.liveSummary.partNumber} • ${ev.liveSummary.model}) • แบต ${ev.liveSummary.voltage}V • พร้อมกด "⚡ เริ่มอัดไฟล์ลงกล่อง ECU" ได้ทันที`;
        } else {
          banner.className = 'wiz-banner is-danger';
          const reasons = [];
          if (autoLocked) reasons.push('กำลังใช้ตารางสแกนอัตโนมัติ (Auto-Scan) — กรุณาเปิด .xdf แท้ หรือติ๊กยืนยัน Address ในแถบสีเหลืองก่อนอัด');
          if (ev && ev.blockingReasons && ev.blockingReasons.length) reasons.push(...ev.blockingReasons);
          banner.textContent = `⛔ บล็อกการอัด (ห้ามอัด): ${reasons.length ? reasons.join(' | ') : (errorMsg || 'ตรวจความปลอดภัยไม่ผ่าน — ห้ามอัดลงกล่องเพื่อกันกล่องหลับ')}`;
        }
      }
      if (list) {
        const checks = (ev && Array.isArray(ev.checks)) ? ev.checks.slice() : [];
        if (isAutoScannedMode()) {
          checks.push({
            title: 'ความถูกต้องของนิยามตาราง (.xdf / Address)',
            status: autoLocked ? 'block' : 'warn',
            detail: autoLocked
              ? 'กำลังใช้ตารางสแกนอัตโนมัติ (ไม่มี .xdf แท้) — กรุณาเปิด .xdf แท้ หรือติ๊กยืนยัน Address ในแถบสีเหลืองหน้าจูนก่อนอัด'
              : 'ผู้ใช้ยืนยัน Address ตารางสแกนอัตโนมัติด้วยตนเองแล้ว (แนะนำให้ใช้ .xdf แท้เสมอ)'
          });
        }
        // Append explicit laptop sleep/power guard + post-flash wake check indicators
        checks.push({
          title: 'กันคอมหลับ & สถานะสายชาร์จโน๊ตบุ๊ก',
          status: meState.powerOnBattery ? 'warn' : 'pass',
          detail: meState.powerOnBattery
            ? 'ตรวจพบว่ากำลังใช้แบตโน๊ตบุ๊ก — กรุณาเสียบสายชาร์จ (ระบบกันคอมหลับทำงานอัตโนมัติ)'
            : 'เสียบไฟปกติ + ล็อกป้องกันคอมหลับ/ปิดจอระหว่างอัดอัตโนมัติ'
        });
        checks.push({
          title: 'สำรองไฟล์เดิม + อ่าน ECM ID ซ้ำหลังอัด',
          status: 'pass',
          detail: 'ระบบจะสำรองไฟล์อัตโนมัติและอ่าน ECM ID ซ้ำหลังอัดเพื่อยืนยันว่ากล่องตื่นปกติ'
        });
        list.innerHTML = checks.map((c) => {
          const rowCls = c.status === 'pass' ? 'is-pass' : (c.status === 'warn' ? 'is-warn' : 'is-block');
          const badgeCls = c.status === 'pass' ? 'st-ok' : (c.status === 'warn' ? 'st-warn' : 'st-bad');
          const badgeTxt = c.status === 'pass' ? '✓ PASS' : (c.status === 'warn' ? '! WARN' : '✕ BLOCK');
          return `<div class="fw-check-row ${rowCls}"><span style="display:flex; align-items:center; min-width:0;"><span class="fw-led-dot ${rowCls}" aria-hidden="true"></span><span><strong>${escapeHtml(c.title || c.label || '')}</strong>: ${escapeHtml(c.detail)}</span></span><span class="st-pill ${badgeCls}">${badgeTxt}</span></div>`;
        }).join('');
      }
      updateFlashButtonsUI();
    }

    function setEcuIoTab(tab) {
      const cleanTab = tab === 'write' ? 'write' : 'read';
      meState.ecuIoTab = cleanTab;
      if ($('ecuiSubTabReadBtn')) $('ecuiSubTabReadBtn').classList.toggle('active', cleanTab === 'read');
      if ($('ecuiSubTabWriteBtn')) $('ecuiSubTabWriteBtn').classList.toggle('active', cleanTab === 'write');
      if ($('ecuIoReadPane')) $('ecuIoReadPane').classList.toggle('hidden', cleanTab !== 'read');
      if ($('ecuIoWritePane')) $('ecuIoWritePane').classList.toggle('hidden', cleanTab !== 'write');
      if ($('ecuiProgressSection')) $('ecuiProgressSection').classList.remove('hidden');
      if (cleanTab === 'write') {
        refreshWritePaneSummary();
        updateFlashButtonsUI();
      }
      refreshVendorLockUI();
    }

    async function refreshEcuiPageState(initialTab = null) {
      setRrMode(IS_DESKTOP ? 'ftdi' : 'webserial');
      if (IS_DESKTOP) {
        scanRrFtdiDevices();
      }
      detectHondaEcuInWizard();
      refreshLaptopPowerState();
      if (initialTab === 'write') resetWritePreFlightUI();
      if (initialTab) setEcuIoTab(initialTab);
      else setEcuIoTab(meState.ecuIoTab || 'read');

      const hub = window.UnifiedCableHub;
      if (hub && hub.isConnected()) {
        if ($('rrWebSerStatus')) {
          $('rrWebSerStatus').className = 'st-pill st-ok';
          $('rrWebSerStatus').textContent = '✅ ใช้สายที่เชื่อมต่อจากแถบด้านบนแล้ว (ไม่ต้องเลือกสายซ้ำ)';
        }
        const idInfo = hub.getIdentity ? hub.getIdentity() : null;
        if (idInfo && idInfo.ecuIdDecoded && idInfo.ecuIdDecoded.valid) {
          const lastT = meState.lastTelemetry || {};
          applyDetectedEcuToReadRom(idInfo.ecuIdDecoded, idInfo.ecuLookup, lastT.voltage, lastT.rpm);
        } else {
          clearDetectedEcuCards('เชื่อมต่อสายแล้ว — กด "อ่านกล่องซ้ำ" เพื่ออ่าน ECM ID', 'empty');
        }
      } else {
        clearDetectedEcuCards('ยังไม่ได้เชื่อมต่อ', 'empty');
      }
      refreshWritePaneSummary();
      refreshVendorLockUI();
    }

    async function openReadWriteEcuModal(initialTab = 'read') {
      window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'ecui' } }));
      if ($('wizPostVerifyCard')) $('wizPostVerifyCard').classList.add('hidden');
      if ($('wizAutoUploadLibStatus')) $('wizAutoUploadLibStatus').classList.add('hidden');
      if ($('wizAutoXdfStatus')) $('wizAutoXdfStatus').classList.add('hidden');
      if ($('wizStockCompareCard')) $('wizStockCompareCard').classList.add('hidden');
      if ($('wizBackupPathLine')) $('wizBackupPathLine').classList.add('hidden');
      if ($('wizVrMissingCard')) $('wizVrMissingCard').classList.add('hidden');
      await refreshEcuiPageState(initialTab);
    }

    document.querySelectorAll('[data-ecui-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => setEcuIoTab(btn.dataset.ecuiSubtab));
    });
    window.addEventListener('ecui:activated', () => {
      refreshEcuiPageState(null);
    });
    window.addEventListener('ecui:selectSubTab', (ev) => {
      const st = ev && ev.detail && ev.detail.subtab;
      if (st) setEcuIoTab(st);
    });

    if ($('wizCandidateList')) {
      $('wizCandidateList').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-cand-idx]');
        if (!btn) return;
        const idx = Number(btn.dataset.candIdx);
        if (Number.isInteger(idx)) selectConfirmedCandidate(idx);
      });
    }

    let klineScanAbortCtrl = null;
    let lastKlineScanReport = '';
    let klineScanning = false;

    async function runReadOnlyKlineScanner() {
      if (klineScanning) return;
      if (!webKline) {
        showToastMsg('เบราว์เซอร์นี้ไม่รองรับ Web Serial K-Line (เปิดผ่าน Chrome หรือ Edge บน Windows/Mac)', 'warn');
        return;
      }
      setWizStep(2);
      const panel = $('wizKlineScanPanel');
      const statusEl = $('wizKlineScanStatus');
      const sumEl = $('wizKlineScanSummary');
      const outEl = $('wizKlineScanOutput');
      const stopBtn = $('wizKlineScanStopBtn');
      const copyBtn = $('wizKlineScanCopyBtn');
      const scanBtn = $('wizKlineScanBtn');
      if (panel) panel.classList.remove('hidden');

      klineScanning = true;
      klineScanAbortCtrl = new AbortController();
      lastKlineScanReport = '';
      if (scanBtn) scanBtn.disabled = true;
      if (stopBtn) stopBtn.disabled = false;
      if (copyBtn) copyBtn.disabled = true;
      if (statusEl) statusEl.textContent = '🔬 กำลังสแกนคำสั่ง K-Line (Read-Only 100%)... กรุณาเปิดกุญแจ ON (เครื่องดับ)';
      if (sumEl) sumEl.textContent = 'กำลังเริ่มสแกน...';
      if (outEl) outEl.textContent = 'กำลังปลุกสาย K-Line และเริ่มยิงตรวจคำสั่งอ่านทั้งหมด...';

      const liveLines = [];
      try {
        const res = await runWithSharedWebKline((wk) => wk.scanKlineServices({
          signal: klineScanAbortCtrl ? klineScanAbortCtrl.signal : null,
          onProgress: (p) => {
            if (!p || !p.row) return;
            const r = p.row;
            const icon = r.status === 'ACK' ? '✅' : (r.status === 'NRC_7F' ? '⛔' : '·');
            liveLines.push(`${icon} [${String(p.current).padStart(2, '0')}/${p.total}] ${r.name} -> RX [${r.rxHex}]${r.status !== 'EMPTY' ? ` (${r.note})` : ''}`);
            if (statusEl) statusEl.textContent = `🔬 กำลังสแกน (${p.current}/${p.total} • ${p.pct}%) — ${r.name}`;
            if (sumEl) sumEl.textContent = `ตอบกลับ (ACK): ${p.ackCount} • ปฏิเสธ (7F): ${p.nrcCount} • ไม่ตอบ (EMPTY): ${p.emptyCount}`;
            if (outEl) {
              outEl.textContent = liveLines.join('\n');
              outEl.scrollTop = outEl.scrollHeight;
            }
          }
        }), { ensureConnected: true });

        if (res && res.ok) {
          lastKlineScanReport = res.reportText || liveLines.join('\n');
          if (statusEl) statusEl.textContent = `✅ สแกนครบ ${res.scanned} คำสั่ง (Read-Only) — กด "คัดลอกผลสแกนทั้งหมด" ส่งมาวิเคราะห์ต่อได้เลย!`;
          if (sumEl) sumEl.textContent = `ECM ID: ${res.ecmidHex || '—'} • ตอบกลับ (ACK): ${res.ackCount} • ปฏิเสธ (7F): ${res.nrcCount} • ไม่ตอบ (EMPTY): ${res.emptyCount}`;
          if (outEl) outEl.textContent = lastKlineScanReport;
          if (copyBtn) copyBtn.disabled = false;
          showToastMsg(`สแกน K-Line เสร็จสิ้น: กล่องตอบกลับ ${res.ackCount}/${res.scanned} คำสั่ง`, 'ok');
        } else {
          const msg = (res && res.error) || 'สแกนไม่สำเร็จ (ตรวจสอบสาย USB และสวิตช์กุญแจ ON)';
          if (statusEl) statusEl.textContent = `⚠️ ${msg}`;
          if (liveLines.length) {
            lastKlineScanReport = liveLines.join('\n');
            if (copyBtn) copyBtn.disabled = false;
          }
          showToastMsg(msg, 'warn');
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = `⚠️ สแกนผิดพลาด: ${err.message || err}`;
      } finally {
        klineScanning = false;
        klineScanAbortCtrl = null;
        if (scanBtn) scanBtn.disabled = false;
        if (stopBtn) stopBtn.disabled = true;
      }
    }

    if ($('wizKlineScanBtn')) $('wizKlineScanBtn').addEventListener('click', runReadOnlyKlineScanner);
    if ($('wizReadKlineScanBtn')) $('wizReadKlineScanBtn').addEventListener('click', runReadOnlyKlineScanner);
    if ($('wizKlineScanStopBtn')) {
      $('wizKlineScanStopBtn').addEventListener('click', () => {
        if (klineScanAbortCtrl) klineScanAbortCtrl.abort();
      });
    }
    if ($('wizKlineScanCopyBtn')) {
      $('wizKlineScanCopyBtn').addEventListener('click', async () => {
        if (!lastKlineScanReport) return;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(lastKlineScanReport);
            showToastMsg('คัดลอกผลสแกน K-Line ทั้งหมดแล้ว — วางส่งมาให้วิเคราะห์ได้เลย!', 'ok');
          }
        } catch (_) {
          showToastMsg('คัดลอกอัตโนมัติไม่ได้ — สามารถลากคลุมข้อความในกล่องแล้วกด Ctrl+C ได้เลย', 'warn');
        }
      });
    }

    if ($('wizEcmDebugToggleBtn') && $('wizEcmDebugPanel')) {
      $('wizEcmDebugToggleBtn').addEventListener('click', () => {
        const panel = $('wizEcmDebugPanel');
        const willShow = panel.classList.contains('hidden');
        panel.classList.toggle('hidden', !willShow);
        $('wizEcmDebugToggleBtn').setAttribute('aria-expanded', willShow ? 'true' : 'false');
        $('wizEcmDebugToggleBtn').textContent = willShow ? '🔍 ซ่อนโหมด Debug ECM ID' : '🔍 โหมด Debug ECM ID';
      });
    }

    if ($('meOpenReadRomBtn')) $('meOpenReadRomBtn').addEventListener('click', () => openReadWriteEcuModal('read'));
    if ($('meFlashEcuBtn')) $('meFlashEcuBtn').addEventListener('click', () => openReadWriteEcuModal('write'));
    if ($('csFlashBtn')) {
      $('csFlashBtn').addEventListener('click', () => {
        if ($('changeSummaryModal')) $('changeSummaryModal').classList.add('hidden');
        openReadWriteEcuModal('write');
      });
    }
    for (let s = 1; s <= 4; s++) {
      const sb = $(`wizStepBtn${s}`);
      if (sb) sb.addEventListener('click', () => setWizStep(s));
    }
    if ($('wizNextToStep2Btn')) $('wizNextToStep2Btn').addEventListener('click', () => setWizStep(2));
    if ($('wizBackToStep1Btn')) $('wizBackToStep1Btn').addEventListener('click', () => setWizStep(1));
    if ($('wizBackFromReadBtn')) $('wizBackFromReadBtn').addEventListener('click', () => setWizStep(2));
    if ($('wizBackFromWriteBtn')) $('wizBackFromWriteBtn').addEventListener('click', () => setWizStep(2));
    if ($('wizBackToStep3Btn')) $('wizBackToStep3Btn').addEventListener('click', () => setWizStep(3));
    if ($('wizGoReadStepBtn')) $('wizGoReadStepBtn').addEventListener('click', () => { setEcuIoTab('read'); setWizStep(3); });
    if ($('wizGoWriteStepBtn')) $('wizGoWriteStepBtn').addEventListener('click', () => { setEcuIoTab('write'); setWizStep(3); });
    if ($('wizHondaEcuRefreshBtn')) $('wizHondaEcuRefreshBtn').addEventListener('click', detectHondaEcuInWizard);
    if ($('wizHondaEcuGuideBtn')) {
      $('wizHondaEcuGuideBtn').addEventListener('click', () => {
        if (window.ecuAPI && window.ecuAPI.hondaEcuOpenDownloadGuide) {
          window.ecuAPI.hondaEcuOpenDownloadGuide();
        }
      });
    }
    if ($('rrTypeSelect')) $('rrTypeSelect').addEventListener('change', refreshVendorLockUI);
    if ($('rrMethodDirectBtn')) $('rrMethodDirectBtn').addEventListener('click', () => setRrReadMethod('direct'));
    if ($('rrMethodVrBtn')) $('rrMethodVrBtn').addEventListener('click', () => setRrReadMethod('vr'));
    if ($('rrMethodSimBtn')) $('rrMethodSimBtn').addEventListener('click', () => setRrReadMethod('sim'));
    if ($('rrWebReadEngineSelect')) $('rrWebReadEngineSelect').addEventListener('change', refreshVendorLockUI);
    if ($('rrWebBridgeRefreshBtn')) $('rrWebBridgeRefreshBtn').addEventListener('click', detectHondaEcuInWizard);
    if ($('wizShindengenLoadStockBtn')) $('wizShindengenLoadStockBtn').addEventListener('click', triggerShindengenStockAction);
    if ($('wizReadShindengenLoadBtn')) $('wizReadShindengenLoadBtn').addEventListener('click', openLibraryFilteredForDetected);
    if ($('wizVrBinInput')) $('wizVrBinInput').addEventListener('change', validateVrSelectedBinInput);
    if ($('wizVrSubmitBtn')) $('wizVrSubmitBtn').addEventListener('click', handleVrInlineSubmit);
    if ($('wizVrOpenLibBtn')) $('wizVrOpenLibBtn').addEventListener('click', openLibraryFilteredForDetected);
    if ($('ecuIoReadTabBtn')) $('ecuIoReadTabBtn').addEventListener('click', () => setEcuIoTab('read'));
    if ($('ecuIoWriteTabBtn')) $('ecuIoWriteTabBtn').addEventListener('click', () => setEcuIoTab('write'));
    if ($('rrCloseBtn') && $('readRomModal')) {
      $('rrCloseBtn').addEventListener('click', () => {
        if (meState.rrReading || meState.fwFlashing) {
          showToastMsg('กรุณารอหรือกดยกเลิกการทำงานก่อนปิดหน้าต่าง', 'warn');
          return;
        }
        $('readRomModal').classList.add('hidden');
      });
    }
    if ($('rrModeFtdiBtn')) $('rrModeFtdiBtn').addEventListener('click', () => { setRrMode('ftdi'); resetWritePreFlightUI(); });
    if ($('rrModeWebSerBtn')) $('rrModeWebSerBtn').addEventListener('click', () => { setRrMode('webserial'); resetWritePreFlightUI(); });
    if ($('rrFtdiScanBtn')) $('rrFtdiScanBtn').addEventListener('click', scanRrFtdiDevices);
    if ($('fwDryRunChk')) $('fwDryRunChk').addEventListener('change', updateFlashButtonsUI);
    if ($('fwConfirmChk')) $('fwConfirmChk').addEventListener('change', updateFlashButtonsUI);
    if ($('fwConfirmWordInput')) $('fwConfirmWordInput').addEventListener('input', updateFlashButtonsUI);

    if ($('fwPickOtherBtn')) {
      $('fwPickOtherBtn').addEventListener('click', async (e) => {
        if (e) e.stopPropagation();
        const res = await window.ecuAPI.openFile({
          title: 'เลือกไฟล์ .bin ที่ต้องการเขียนลงกล่อง ECU',
          filters: [
            { name: 'ECU Binary (.bin)', extensions: ['bin'] }
          ]
        });
        if (!res || res.canceled || !res.bytes) return;
        if (!hasFileExt(res.fileName, '.bin')) {
          showToastMsg('อนุญาตเฉพาะไฟล์ .bin เท่านั้น', 'bad');
          return;
        }
        meState.fwOverrideBytes = new Uint8Array(res.bytes);
        meState.fwOverrideName = res.fileName || 'custom_flash.bin';
        refreshWritePaneSummary();
        resetWritePreFlightUI('เลือกไฟล์ใหม่แล้ว กรุณากด "ตรวจเช็กลิสต์ทั้ง 7 ข้อเดี๋ยวนี้" ใหม่อีกครั้ง');
      });
    }

    if ($('fwDropZone')) {
      const dz = $('fwDropZone');
      dz.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('button')) return;
        if ($('fwPickOtherBtn')) $('fwPickOtherBtn').click();
      });
      dz.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if ($('fwPickOtherBtn')) $('fwPickOtherBtn').click();
        }
      });
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('is-dragover');
      });
      dz.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
      dz.addEventListener('drop', async (e) => {
        e.preventDefault();
        dz.classList.remove('is-dragover');
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        const binFile = files.find((f) => hasFileExt(f.name, '.bin'));
        if (!binFile) {
          showToastMsg('กรุณาลากวางเฉพาะไฟล์ .bin เท่านั้น', 'bad');
          return;
        }
        try {
          const buf = await binFile.arrayBuffer();
          meState.fwOverrideBytes = new Uint8Array(buf);
          meState.fwOverrideName = binFile.name || 'dropped_flash.bin';
          refreshWritePaneSummary();
          resetWritePreFlightUI(`โหลดไฟล์ "${binFile.name}" แล้ว — กด "ตรวจเช็กลิสต์ทั้ง 7 ข้อเดี๋ยวนี้" ก่อนอัด`);
        } catch (err) {
          showToastMsg(`อ่านไฟล์ไม่สำเร็จ: ${err.message}`, 'bad');
        }
      });
    }

    if ($('fwPreFlightBtn')) {
      $('fwPreFlightBtn').addEventListener('click', async () => {
        await refreshLaptopPowerState();
        const audit = refreshTableErrorAudit();
        const staged = getStagedWriteRom();
        if (!staged || !staged.bytes || !staged.bytes.length) {
          showToastMsg('ยังไม่มีไฟล์ .bin สำหรับตรวจสอบ', 'warn');
          return;
        }
        if (audit.hasErrors) {
          renderWritePreFlightResult(null, `พบช่อง ERR ${audit.totalErrorCells} ช่องในตาราง — ห้ามอัดลงกล่องจนกว่าจะแก้ไข`);
          return;
        }
        resetWritePreFlightUI('กำลังปลุกกล่องและตรวจเช็กลิสต์กันกล่องหลับทั้ง 7 ข้อ...');
        try {
          if (meState.rrMode === 'ftdi' && IS_DESKTOP && window.ecuAPI.ftdiPreFlight) {
            const devIdx = Number($('rrFtdiSelect') ? $('rrFtdiSelect').value : 0) || 0;
            const tmpRes = await window.ecuAPI.tuneWriteTempRom({ fileName: staged.name, bytes: Array.from(staged.bytes) });
            if (!tmpRes || !tmpRes.ok) {
              renderWritePreFlightResult(null, (tmpRes && tmpRes.error) || 'สร้างไฟล์ชั่วคราวไม่สำเร็จ');
              return;
            }
            const pf = await window.ecuAPI.ftdiPreFlight({
              deviceIndex: devIdx,
              romPath: tmpRes.filePath,
              romName: staged.name,
              fixChecksum: true,
              requireChecksum: true,
              enforceVendorSupport: true,
              hasTableErrors: audit.hasErrors
            });
            if (pf && pf.liveProbe) {
              applyDetectedEcuToReadRom(pf.liveProbe.ecuIdDecoded, pf.evaluation && pf.evaluation.liveSummary, pf.liveProbe.voltage, pf.liveProbe.rpm);
            }
            if (pf && Array.isArray(pf.log)) pf.log.forEach((l) => appendRrLog(l));
            renderWritePreFlightResult(pf && pf.evaluation, pf && pf.error);
          } else if (webKline) {
            const pf = await webKline.runPreFlightCheck(staged.bytes, staged.name, {
              fixChecksum: true,
              requireChecksum: true,
              enforceVendorSupport: true,
              hasTableErrors: audit.hasErrors
            });
            if (pf && pf.evaluation && pf.evaluation.liveSummary) {
              applyDetectedEcuToReadRom(
                { valid: Boolean(pf.evaluation.liveSummary.ecmidCompact), ecmidHex: pf.evaluation.liveSummary.ecmidHex, ecmidCompact: pf.evaluation.liveSummary.ecmidCompact },
                pf.evaluation.liveSummary,
                pf.evaluation.liveSummary.voltage,
                pf.evaluation.liveSummary.rpm
              );
            }
            renderWritePreFlightResult(pf && pf.evaluation, pf && pf.error);
          } else {
            renderWritePreFlightResult(null, 'ไม่มีช่องทางเชื่อมต่อสายจูนสำหรับ Pre-Flight');
          }
        } catch (err) {
          renderWritePreFlightResult(null, err.message || 'Pre-Flight Check ผิดพลาด');
        }
      });
    }

    function showFwRecoveryBanner(titleTxt, subTxt) {
      const b = $('fwRecoveryBanner');
      if (!b) return;
      b.classList.remove('hidden');
      if ($('fwRecoveryTitle') && titleTxt) $('fwRecoveryTitle').textContent = titleTxt;
      if ($('fwRecoverySub') && subTxt) $('fwRecoverySub').textContent = subTxt;
    }

    function hideFwRecoveryBanner() {
      if ($('fwRecoveryBanner')) $('fwRecoveryBanner').classList.add('hidden');
    }

    function setFwFastMode(isFast) {
      meState.fwFastMode = Boolean(isFast);
      if ($('fwStdFlashModeBtn')) $('fwStdFlashModeBtn').classList.toggle('active', !meState.fwFastMode);
      if ($('fwFastFlashModeBtn')) $('fwFastFlashModeBtn').classList.toggle('active', meState.fwFastMode);
      updateFlashButtonsUI();
    }

    async function runRecoveryResumeFlash() {
      if (!IS_DESKTOP) {
        showToastMsg('การอัด/กู้คืนไฟล์ลงกล่องต้องใช้โปรแกรม Desktop (.exe) + HondaECU', 'bad');
        return;
      }
      if (meState.fwFlashing) return;
      const saved = meState.fwRecoverySession;
      const staged = (saved && saved.bytes && saved.bytes.length)
        ? {
          bytes: saved.bytes,
          name: saved.romName || 'recovery_rom.bin',
          info: Rom.inspectHondaRom(saved.bytes)
        }
        : getStagedWriteRom();
      if (!staged || !staged.bytes || !staged.bytes.length) {
        showToastMsg('กรุณาเลือกไฟล์ .bin ที่ต้องการกู้คืน/อัดต่อในช่องด้านซ้ายก่อน', 'warn');
        return;
      }
      const toolPath = ($('wizHondaEcuPathInput') && $('wizHondaEcuPathInput').value.trim()) || meState.hondaEcuPath || (saved && saved.toolPath) || '';
      if (!toolPath) {
        showToastMsg('กรุณาระบุเส้นทาง HondaECU.exe / HondaECU.py ก่อนกู้คืนกล่อง', 'bad');
        return;
      }
      // Strict model-match guard even in Recovery mode: file MUST match the ECU model/size!
      const expectedEcmid = (saved && saved.ecmidCompact) || meState.detectedEcmidCompact || '';
      if (EcuDb && expectedEcmid) {
        const expLookup = EcuDb.lookupEcmid(expectedEcmid, {});
        const romAnalysis = EcuDb.identifyRomFile(staged.bytes, staged.name, '');
        if (expLookup && expLookup.known) {
          if (expLookup.expectedRomKb && romAnalysis.sizeKb !== expLookup.expectedRomKb) {
            const msg = `⛔ บล็อกการอัดต่อ: ขนาดไฟล์ (${romAnalysis.sizeKb} KB) ไม่ตรงรุ่นกล่อง (${expLookup.expectedRomKb} KB • ${expLookup.model}) ห้ามอัดข้ามรุ่นเด็ดขาด!`;
            appendRrLog(msg);
            showToastMsg(msg, 'bad');
            return;
          }
          const expCode = String(expLookup.ecuCode || '').toUpperCase();
          const fileCode = String(romAnalysis.ecuCode || '').toUpperCase();
          if (expCode && fileCode && expCode !== fileCode) {
            const msg = `⛔ บล็อกการอัดต่อ: ไฟล์ไม่ตรงรุ่นกล่อง (ไฟล์ ${fileCode} ≠ กล่อง ${expCode} • ${expLookup.model}) ห้ามอัดข้ามรุ่นเด็ดขาด!`;
            appendRrLog(msg);
            showToastMsg(msg, 'bad');
            return;
          }
        }
      }
      const confirmedRec = await askFwSafetyConfirmation({
        model: (meState.detectedEcuLookup && meState.detectedEcuLookup.model) || 'กล่องที่เชื่อมต่อ (Recovery)',
        ecmidHex: meState.detectedEcmidHex || (saved && saved.ecmidHex) || '—',
        fileName: `${staged.name} (${staged.info ? staged.info.sizeKb : Math.round(staged.bytes.length / 1024)} KB)`,
        modeLabel: '🩹 กู้คืน / อัดต่อจาก Bootloader (Recovery)'
      });
      if (!confirmedRec) return;

      await scanRrFtdiDevices();
      const devIdx = Number($('rrFtdiSelect') ? $('rrFtdiSelect').value : (saved ? saved.devIdx : 0)) || 0;

      meState.fwFlashing = true;
      updateFlashButtonsUI();
      setFwLiveGuidePhase('flashing');
      setFwStageTracker({ backup: 'done', write: 'active', verify: 'idle' });
      setRrProgress(6, `กำลังเชื่อมสายใหม่และกู้คืน/อัดต่อจาก Bootloader (${staged.name})...`);
      appendRrLog(`เริ่มโหมด Recovery / อัดต่อจาก Bootloader: ${staged.name} (FTDI #${devIdx})`);

      let res = null;
      try {
        const tmpRes = await window.ecuAPI.tuneWriteTempRom({ fileName: staged.name, bytes: Array.from(staged.bytes) });
        if (!tmpRes || !tmpRes.ok) {
          res = { ok: false, error: (tmpRes && tmpRes.error) || 'สร้างไฟล์ชั่วคราวไม่สำเร็จ' };
        } else {
          res = await window.ecuAPI.hondaEcuRun({
            toolPath,
            action: 'recover',
            romPath: tmpRes.filePath,
            checksumHex: staged.info.checksumOffsetHex,
            expectedEcmid,
            fixChecksum: true,
            fastMode: true,
            deviceIndex: devIdx
          });
        }
      } finally {
        meState.fwFlashing = false;
        updateFlashButtonsUI();
      }

      if (res && res.ok) {
        meState.fwRecoverySession = null;
        try { localStorage.removeItem('pronaluedon_fw_recovery_meta'); } catch (_) {}
        hideFwRecoveryBanner();
        const verifyOk = !res.postFlashVerify || res.postFlashVerify.ok;
        setFwLiveGuidePhase('done');
        setFwStageTracker({ backup: 'done', write: 'done', verify: verifyOk ? 'done' : 'error' });
        setRrProgress(100, `กู้คืนและอัดไฟล์ลงกล่องสำเร็จครบ 100%! (${staged.name})`);
        appendRrLog(`✅ Recovery Flash สำเร็จ! กล่องตื่นปกติ`);
        showToastMsg('กู้คืนและอัดไฟล์ลงกล่องสำเร็จแล้ว!', 'ok');
      } else {
        setFwLiveGuidePhase('pre');
        setFwStageTracker({ backup: 'done', write: 'error', verify: 'idle' });
        const errTxt = (res && res.error) || 'กู้คืน/อัดต่อไม่สำเร็จ — กรุณาบิดกุญแจ OFF → ON และเช็กสาย USB แล้วกดลองอีกครั้ง';
        setRrProgress(0, errTxt);
        appendRrLog(`FAIL Recovery: ${errTxt}`);
        showFwRecoveryBanner(
          '🔌 ยังอัดต่อไม่สำเร็จ — ลองเสียบสายใหม่แล้วกดอัดต่ออีกครั้งได้ทันที',
          `${staged.name} • ${errTxt}`
        );
        showToastMsg(errTxt, 'bad');
      }
    }

    if ($('fwStdFlashModeBtn')) $('fwStdFlashModeBtn').addEventListener('click', () => setFwFastMode(false));
    if ($('fwFastFlashModeBtn')) $('fwFastFlashModeBtn').addEventListener('click', () => setFwFastMode(true));
    if ($('fwRecoveryFlashBtn')) $('fwRecoveryFlashBtn').addEventListener('click', runRecoveryResumeFlash);
    if ($('fwRecoveryDismissBtn')) $('fwRecoveryDismissBtn').addEventListener('click', hideFwRecoveryBanner);
    if ($('fwOpenRecoveryBtn')) {
      $('fwOpenRecoveryBtn').addEventListener('click', () => {
        showFwRecoveryBanner(
          '🩹 โหมดกู้กล่อง / เสียบปลั๊กใหม่แล้วอัดต่อ (Bootloader Recovery)',
          'เลือกไฟล์ .bin ด้านซ้าย → บิดกุญแจ OFF → ON → เสียบสาย USB ให้แน่น → กด "🔄 เชื่อมสายใหม่ & อัดต่อ (Recovery)" เพื่อปลุกกล่องและเขียนทับให้สมบูรณ์ 100%'
        );
      });
    }

    if ($('fwFlashStartBtn')) {
      $('fwFlashStartBtn').addEventListener('click', async () => {
        if (!IS_DESKTOP) {
          showToastMsg('หน้าเว็บดูด/อัด ROM ไม่ได้ กรุณาใช้โปรแกรม Desktop (.exe)', 'bad');
          return;
        }
        if (isDetectedShindengen()) {
          showToastMsg('กล่อง Shindengen รุ่นนี้ยังไม่รองรับการดูด/อัด', 'bad');
          return;
        }
        if (!meState.fwPreFlightPassed || meState.fwFlashing) return;
        const staged = getStagedWriteRom();
        if (!staged || !staged.bytes || !staged.bytes.length) return;
        const dryRun = false;
        const fastMode = Boolean(meState.fwFastMode);
        const backupFirst = !fastMode;
        const toolPath = ($('wizHondaEcuPathInput') && $('wizHondaEcuPathInput').value.trim()) || meState.hondaEcuPath || '';
        const devIdx = Number($('rrFtdiSelect') ? $('rrFtdiSelect').value : 0) || 0;

        if (!dryRun && !toolPath) {
          showToastMsg('กรุณาติดตั้งและระบุเส้นทาง HondaECU.exe / HondaECU.py ในขั้นที่ 1 ก่อนอัดจริง', 'bad');
          setWizStep(1);
          return;
        }

        const confirmedGo = await askFwSafetyConfirmation({
          model: (meState.detectedEcuLookup && meState.detectedEcuLookup.model) || 'ตามรุ่นที่ตรวจพบจากกล่อง',
          ecmidHex: meState.detectedEcmidHex || '—',
          fileName: `${staged.name} (${staged.info ? staged.info.sizeKb : Math.round(staged.bytes.length / 1024)} KB)`,
          modeLabel: fastMode ? '⚡ อัดไว (Fast Flash — ข้ามดูดสำรองซ้ำ)' : '🛡️ อัดมาตรฐาน (ดูดสำรองก่อนเขียน)'
        });
        if (!confirmedGo) return;

        // Save Flash Session Checkpoint BEFORE writing so cable unplug mid-flash can recover/resume cleanly!
        meState.fwRecoverySession = {
          romName: staged.name,
          bytes: new Uint8Array(staged.bytes),
          checksumHex: staged.info.checksumOffsetHex,
          ecmidHex: meState.detectedEcmidHex || '',
          ecmidCompact: meState.detectedEcmidCompact || '',
          toolPath,
          devIdx,
          lastPct: 0,
          startedAt: Date.now()
        };
        try {
          localStorage.setItem('pronaluedon_fw_recovery_meta', JSON.stringify({
            romName: staged.name,
            sizeKb: staged.info.sizeKb,
            crc32Hex: staged.info.crc32Hex,
            ecmidHex: meState.detectedEcmidHex || '',
            startedAt: Date.now()
          }));
        } catch (_) {}
        hideFwRecoveryBanner();

        meState.fwFlashing = true;
        updateFlashButtonsUI();
        setFwLiveGuidePhase('flashing');
        setWizStep(4);
        if ($('wizPostVerifyCard')) $('wizPostVerifyCard').classList.add('hidden');
        if ($('wizBackupPathLine')) $('wizBackupPathLine').classList.add('hidden');
        setRrProgress(3, fastMode ? '⚡ โหมดอัดไว (Fast Flash): กำลังเตรียมไฟล์และล็อกกันคอมหลับ...' : 'กำลังเตรียมไฟล์และล็อกกันคอมหลับ...');

        let res = null;
        try {
          if (dryRun) {
            res = await window.ecuAPI.ftdiFlash({
              deviceIndex: devIdx,
              romBytes: Array.from(staged.bytes),
              romName: staged.name,
              dryRun: true,
              fixChecksum: true,
              hasTableErrors: Boolean(meState.tableErrorAudit && meState.tableErrorAudit.hasErrors)
            });
          } else {
            if (backupFirst && window.ecuAPI.hondaEcuRun) {
              setFwStageTracker({ backup: 'active', write: 'idle', verify: 'idle' });
              setRrProgress(8, 'กำลังดูดไฟล์เดิมจากกล่องสำรองไว้ก่อนอัด...');
              appendRrLog('เริ่มดูดสำรองไฟล์เดิมจากกล่องผ่าน HondaECU ก่อนเขียนทับ...');
              const bk = await window.ecuAPI.hondaEcuRun({
                toolPath,
                action: 'read',
                romSizeKb: Math.round(staged.bytes.length / 1024) || 64,
                deviceIndex: devIdx
              });
              if (!bk || !bk.ok) {
                setFwStageTracker({ backup: 'error', write: 'idle', verify: 'idle' });
                res = { ok: false, error: `สำรองไฟล์เดิมก่อนอัดไม่สำเร็จ (ยกเลิกการเขียนเพื่อความปลอดภัย): ${(bk && bk.error) || 'Read failed'}` };
              } else {
                meState.lastBackupPath = bk.outputPath || '';
                appendRrLog(`สำรองไฟล์เดิมสำเร็จที่: ${meState.lastBackupPath}`);
                setFwStageTracker({ backup: 'done', write: 'active', verify: 'idle' });
              }
            } else if (fastMode) {
              appendRrLog('⚡ โหมดอัดไว (Fast Flash): ข้ามการดูดสำรองซ้ำ เริ่มเขียน ROM ทันที...');
              setFwStageTracker({ backup: 'done', write: 'active', verify: 'idle' });
            }

            if (!res) {
              setFwStageTracker({ backup: 'done', write: 'active', verify: 'idle' });
              const tmpRes = await window.ecuAPI.tuneWriteTempRom({ fileName: staged.name, bytes: Array.from(staged.bytes) });
              if (!tmpRes || !tmpRes.ok) {
                setFwStageTracker({ backup: 'done', write: 'error', verify: 'idle' });
                res = { ok: false, error: (tmpRes && tmpRes.error) || 'สร้างไฟล์ชั่วคราวไม่สำเร็จ' };
              } else {
                res = await window.ecuAPI.hondaEcuRun({
                  toolPath,
                  action: 'write',
                  romPath: tmpRes.filePath,
                  checksumHex: staged.info.checksumOffsetHex,
                  fixChecksum: true,
                  fastMode,
                  hasTableErrors: Boolean(meState.tableErrorAudit && meState.tableErrorAudit.hasErrors),
                  deviceIndex: devIdx
                });
              }
            }
          }
        } finally {
          meState.fwFlashing = false;
          meState.rrAbortCtrl = null;
          updateFlashButtonsUI();
        }

        if (res && res.ok) {
          meState.fwRecoverySession = null;
          try { localStorage.removeItem('pronaluedon_fw_recovery_meta'); } catch (_) {}
          hideFwRecoveryBanner();
          const verifyOk = !res.postFlashVerify || res.postFlashVerify.ok;
          setFwLiveGuidePhase('done');
          setFwStageTracker({ backup: 'done', write: 'done', verify: verifyOk ? 'done' : 'error' });
          setRrProgress(100, fastMode ? '⚡ อัดไว (Fast Flash) ลงกล่อง ECU สำเร็จครบ 100%!' : 'อัดไฟล์ลงกล่อง ECU สำเร็จครบ 100%!');
          const bkLine = $('wizBackupPathLine');
          const bkPath = meState.lastBackupPath || res.backupPath || '';
          if (bkLine && bkPath) {
            bkLine.textContent = `ไฟล์สำรองอัตโนมัติ: ${bkPath}`;
            bkLine.classList.remove('hidden');
          }
          const pvCard = $('wizPostVerifyCard');
          if (pvCard && res.postFlashVerify) {
            pvCard.className = `wiz-banner ${res.postFlashVerify.ok ? 'is-ok' : 'is-warn'}`;
            pvCard.textContent = `${res.postFlashVerify.ok ? '✅' : '⚠️'} ยืนยันหลังอัด: ${res.postFlashVerify.message}`;
            pvCard.classList.remove('hidden');
          }
          showToastMsg(fastMode ? '⚡ อัดไวลงกล่อง ECU สำเร็จ!' : 'อัดไฟล์ลงกล่อง ECU สำเร็จ!', 'ok');
        } else {
          const lastPct = (meState.fwRecoverySession && meState.fwRecoverySession.lastPct) || 0;
          setFwLiveGuidePhase('pre');
          setFwStageTracker({ backup: 'done', write: 'error', verify: 'idle' });
          const errMsg = (res && res.error) || 'อัดไฟล์ไม่สำเร็จ (อาจเกิดจากสายหลุดกลางทาง)';
          setRrProgress(0, errMsg);
          appendRrLog(`FAIL: ${errMsg}`);
          showFwRecoveryBanner(
            `🔌 อัดไฟล์ไม่จบ${lastPct > 0 ? ` (หยุดที่ ${lastPct}%)` : ''} — เสียบสายใหม่แล้วอัดต่อได้เลย!`,
            `ไฟล์ ${staged.name} ถูกเก็บไว้พร้อมแล้ว: เสียบสาย USB ให้แน่น + บิดกุญแจ OFF → ON แล้วกด "🔄 เชื่อมสายใหม่ & อัดต่อ (Recovery)"`
          );
          showToastMsg(errMsg, 'bad');
        }
      });
    }

    async function probeEcuInWizard() {
      // Rule 5: Immediately wipe previous ECU values before probing so stale data can NEVER remain
      clearDetectedEcuCards('กำลังอ่าน ECM ID จากกล่อง ECU...', 'empty');
      await refreshLaptopPowerState();
      if (meState.rrMode === 'ftdi' && IS_DESKTOP && window.ecuAPI.ftdiProbe) {
        const devIdx = Number($('rrFtdiSelect') ? $('rrFtdiSelect').value : 0) || 0;
        appendRrLog('กำลังปลุกกล่อง K-Line และอ่าน ECM ID ดิบผ่าน FTDI D2XX (สูงสุด 3 ครั้ง)...');
        const res = await window.ecuAPI.ftdiProbe({ deviceIndex: devIdx });
        const dec = (res && res.ecuIdDecoded) || {
          valid: false,
          errorCode: (res && res.errorCode) || 'no_response',
          errorText: (res && (res.errorText || res.error)) || 'ECU ไม่ตอบ'
        };
        applyDetectedEcuToReadRom(dec, res && res.ecuLookup, res && res.voltage, res && res.rpm, res && res.debugTrace);
        setWizStep(2);
        appendRrLog(res && res.message ? res.message : (dec.errorText || 'อ่านกล่องไม่สำเร็จ'));
      } else if (webKline) {
        appendRrLog('กำลังอ่าน ECM ID จริงจากกล่องผ่านสายที่เชื่อมต่อไว้ (สูงสุด 3 ครั้ง)...');
        const res = await runWithSharedWebKline((wk) => wk.readEcmId(), { ensureConnected: true });
        const dec = (res && res.ecuIdDecoded) || {
          valid: false,
          errorCode: (res && res.errorCode) || 'no_response',
          errorText: (res && (res.errorText || res.error)) || 'ECU ไม่ตอบ'
        };
        applyDetectedEcuToReadRom(dec, res && res.ecuLookup, res && res.voltage, res && res.rpm, res && res.debugTrace);
        if (dec.valid && window.UnifiedCableHub && typeof window.UnifiedCableHub.adoptLiveIdentity === 'function') {
          window.UnifiedCableHub.adoptLiveIdentity(dec, res && res.ecuLookup);
        }
        setWizStep(2);
        appendRrLog(res && res.message ? res.message : (dec.errorText || 'อ่านกล่องไม่สำเร็จ'));
      }
    }

    if ($('rrFtdiProbeBtn')) $('rrFtdiProbeBtn').addEventListener('click', probeEcuInWizard);
    if ($('wizReprobeBtn')) $('wizReprobeBtn').addEventListener('click', probeEcuInWizard);
    if ($('rrWebSerPickBtn')) $('rrWebSerPickBtn').addEventListener('click', () => window.WebKlineHub && window.WebKlineHub.selectPort());
    if ($('rrWebSerDiscBtn')) $('rrWebSerDiscBtn').addEventListener('click', () => window.WebKlineHub && window.WebKlineHub.disconnect());
    if ($('rrWebSerConnectBtn')) $('rrWebSerConnectBtn').addEventListener('click', probeEcuInWizard);

    if ($('rrStartBtn')) {
      $('rrStartBtn').addEventListener('click', async () => {
        if (meState.rrReading) return;
        const readMethod = (meState.rrReadMethod === 'sim' && window.__PND_IS_ADMIN__)
          ? 'sim'
          : (meState.rrReadMethod === 'vr' ? 'vr' : 'direct');
        if (readMethod === 'sim') {
          await runAdminSimulatedRead();
          return;
        }
        if (readMethod === 'vr') {
          await runShindengenVirtualRead();
          return;
        }
        const isShindengenNow = isDetectedShindengen();
        const romSizeKb = Number($('rrSizeSelect') ? $('rrSizeSelect').value : 64) || 64;
        const devIdx = Number($('rrFtdiSelect') ? $('rrFtdiSelect').value : 0) || 0;
        const toolPath = ($('wizHondaEcuPathInput') && $('wizHondaEcuPathInput').value.trim()) || meState.hondaEcuPath || '';
        const webEngine = getSelectedWebReadEngine();
        const binOnlyMode = !$('rrBinOnlyChk') || $('rrBinOnlyChk').checked;
        const allowEngineRunning = !$('rrAllowRunningEngineChk') || $('rrAllowRunningEngineChk').checked;
        const liveRpmNow = Number(meState.lastTelemetry && meState.lastTelemetry.rpm);
        if (Number.isFinite(liveRpmNow) && liveRpmNow > 0) {
          if (!allowEngineRunning) {
            showToastMsg(`เครื่องยนต์กำลังติดอยู่ (${Math.round(liveRpmNow)} RPM) — กรุณาดับเครื่อง หรือติ๊ก "อนุญาตดูดไฟล์ขณะสตาร์ตเครื่องได้"`, 'warn');
            return;
          }
          appendRrLog(`🏍️ ตรวจพบเครื่องยนต์กำลังติดอยู่ (${Math.round(liveRpmNow)} RPM) — ดำเนินการดูดไฟล์ .bin แบบ Read-Only (แนะนำเดินเบานิ่งๆ ไม่เร่งเครื่อง)`);
        }

        if (IS_DESKTOP && !isShindengenNow && !toolPath) {
          showToastMsg('ยังไม่พบ HondaECU ในเครื่อง — กรุณากด "วิธีติดตั้ง HondaECU" ในขั้นที่ 1 ก่อนดูดไฟล์จริง', 'warn');
          setWizStep(1);
          return;
        }

        meState.rrReading = true;
        meState.rrAbortCtrl = new AbortController();
        $('rrStartBtn').disabled = true;
        $('rrCancelBtn').disabled = false;
        $('rrSaveBtn').disabled = true;
        if ($('rrUploadLibBtn')) $('rrUploadLibBtn').disabled = true;
        $('rrLoadTuneBtn').disabled = true;
        if ($('wizAutoUploadLibStatus')) $('wizAutoUploadLibStatus').classList.add('hidden');
        if ($('wizAutoXdfStatus')) $('wizAutoXdfStatus').classList.add('hidden');
        if ($('wizStockCompareCard')) $('wizStockCompareCard').classList.add('hidden');
        if ($('wizBackupPathLine')) $('wizBackupPathLine').classList.add('hidden');
        if ($('wizVrMissingCard')) $('wizVrMissingCard').classList.add('hidden');
        setWizStep(4);
        setRrProgress(
          3,
          IS_DESKTOP && !isShindengenNow
            ? 'กำลังเริ่มดูดตรงจากกล่องผ่าน HondaECU...'
            : (isShindengenNow
              ? 'กำลังส่งคำสั่งดูดตรง (Direct K-Line Read-Only) ไปยังกล่อง Shindengen — ไม่ต้องมีไฟล์ในคลัง...'
              : (webEngine === 'bridge'
                ? 'กำลังส่งคำสั่งดูดตรงจากกล่องผ่าน Local HondaECU Bridge...'
                : 'กำลังเริ่มดูดตรงจากกล่อง K-Line (โปรโตคอล HondaECU 2-Part Key + Auto-Retry 3x)...'))
        );

        let res = null;
        try {
          if (IS_DESKTOP && !isShindengenNow) {
            res = await window.ecuAPI.hondaEcuRun({
              toolPath,
              action: 'read',
              romSizeKb,
              allowEngineRunning,
              deviceIndex: devIdx
            });
          } else if (!IS_DESKTOP && webEngine === 'bridge' && !isShindengenNow) {
            if (window.UnifiedCableHub && window.UnifiedCableHub.isConnected && window.UnifiedCableHub.isConnected()) {
              appendRrLog('กำลังคืนพอร์ต USB ชั่วคราวให้ Local HondaECU Bridge...');
              await window.UnifiedCableHub.disconnect().catch(() => {});
            }
            setRrProgress(12, 'กำลังรอ Local HondaECU Bridge ดูดไฟล์จากกล่อง Keihin...');
            res = await window.ecuAPI.hondaEcuRun({
              toolPath: meState.hondaEcuPath || '',
              action: 'read',
              romSizeKb,
              allowEngineRunning,
              deviceIndex: 0
            });
            if (res && Array.isArray(res.logs)) {
              res.logs.forEach((line) => appendRrLog(`[Bridge] ${line}`));
            }
          } else {
            const startOffset = ($('rrOffsetInput') && $('rrOffsetInput').value.trim()) || '00000000';
            const securityKey = ($('rrKeyInput') && $('rrKeyInput').value.trim()) || 'HelloHowAreYou';
            res = await runWithSharedWebKline((wk) => wk.readRom({
              romType: isShindengenNow ? 'shindengen' : 'keihin',
              allowShindengenReadProbe: isShindengenNow,
              allowEngineRunning,
              romSizeKb,
              startOffset,
              securityKey,
              maxBlockRetries: allowEngineRunning ? 4 : 3,
              signal: meState.rrAbortCtrl ? meState.rrAbortCtrl.signal : null,
              onProgress: (p) => {
                if (!p) return;
                const retryTxt = p.retries > 0 ? ` • กู้บล็อกซ้ำ ${p.retries}x` : '';
                const speedStr = p.readBytes !== undefined
                  ? `${((p.readBytes || 0) / 1024).toFixed(1)} / ${((p.totalBytes || 0) / 1024).toFixed(1)} KB • ${p.kbps || 0} KB/s • ETA ${p.etaSec || 0}s${retryTxt}`
                  : (p.message || '');
                setRrProgress(p.pct || 0, speedStr);
              }
            }), { ensureConnected: true });
          }
        } finally {
          meState.rrReading = false;
          meState.rrAbortCtrl = null;
          $('rrCancelBtn').disabled = true;
          refreshVendorLockUI();
        }

        if (res && res.ok && !res.corrupt && res.bytes && res.bytes.length === romSizeKb * 1024) {
          const ecmId = res.ecmidCompact || meState.detectedEcmidCompact || '';
          const partCode = (res.ecuLookup && (res.ecuLookup.partCode || res.ecuLookup.ecuCode))
            || (meState.detectedEcuLookup && (meState.detectedEcuLookup.partCode || meState.detectedEcuLookup.ecuCode))
            || '';
          meState.rrDumpBytes = new Uint8Array(res.bytes);
          meState.rrDumpName = (partCode ? `${partCode}_${ecmId || `${romSizeKb}kb`}_read.bin` : '')
            || res.fileName
            || `keihin_${romSizeKb}kb_read.bin`;
          $('rrSaveBtn').disabled = false;
          if ($('rrUploadLibBtn')) $('rrUploadLibBtn').disabled = false;
          $('rrLoadTuneBtn').disabled = false;
          setRrProgress(100, `ดูดไฟล์ .bin สำเร็จ! ${meState.rrDumpName} (${(meState.rrDumpBytes.length / 1024).toFixed(0)} KB)`);
          appendRrLog(`ดูดไฟล์ .bin สำเร็จ (${meState.rrDumpBytes.length.toLocaleString()} bytes)`);
          if (res.outputPath && $('wizBackupPathLine')) {
            $('wizBackupPathLine').textContent = `บันทึกสำรองอัตโนมัติไว้ที่: ${res.outputPath}`;
            $('wizBackupPathLine').classList.remove('hidden');
          }
          // Load dumped .bin directly — in .bin-only mode, no .xdf or stock .bin is needed!
          loadBinAndMetadata(res.outputPath || '', meState.rrDumpName, '', meState.rrDumpBytes);
          if (binOnlyMode) {
            if ($('wizAutoXdfStatus')) {
              $('wizAutoXdfStatus').className = 'wiz-banner is-ok';
              $('wizAutoXdfStatus').textContent = `✅ ดูดไฟล์ .bin อย่างเดียวสำเร็จ (${meState.rrDumpName} • ${(meState.rrDumpBytes.length / 1024).toFixed(0)} KB) — ไม่ต้องใช้ .xdf กด "💾 บันทึกไฟล์ .bin ลงเครื่อง" ได้ทันที`;
              $('wizAutoXdfStatus').classList.remove('hidden');
            }
          } else {
            await tryAutoMatchXdfForEcmid(ecmId, partCode);
            await tryCompareReadRomWithStock(meState.rrDumpBytes, ecmId, partCode);
          }
          if ($('rrAutoUploadLibChk') && $('rrAutoUploadLibChk').checked) {
            await uploadDumpedRomToEcmLibrary(meState.rrDumpBytes, meState.rrDumpName, ecmId, partCode, { auto: true });
          }
        } else {
          const errMsg = (res && res.error)
            || (res && res.bytes && res.bytes.length !== romSizeKb * 1024
              ? `ขนาดไฟล์ไม่ครบ (${res.bytes.length}/${romSizeKb * 1024} bytes) — ทิ้งไฟล์อัตโนมัติ`
              : 'ดูดไฟล์ไม่สำเร็จ (ยกเลิกเพื่อไม่ให้ได้ไฟล์มั่ว)');
          setRrProgress(0, errMsg);
          appendRrLog(`FAIL: ${errMsg}`);
          showToastMsg(errMsg, 'bad');
        }
      });
    }

    if ($('rrCancelBtn')) {
      $('rrCancelBtn').addEventListener('click', () => {
        if (meState.rrMode === 'ftdi' && IS_DESKTOP && window.ecuAPI.ftdiCancelReadRom) {
          window.ecuAPI.ftdiCancelReadRom();
        }
        if (meState.rrAbortCtrl) meState.rrAbortCtrl.abort();
      });
    }

    if ($('rrUploadLibBtn')) {
      $('rrUploadLibBtn').addEventListener('click', async () => {
        if (!meState.rrDumpBytes) return;
        const lk = meState.detectedEcuLookup || {};
        await uploadDumpedRomToEcmLibrary(
          meState.rrDumpBytes,
          meState.rrDumpName || 'ecu_read.bin',
          meState.detectedEcmidCompact || '',
          lk.partCode || lk.ecuCode || '',
          { auto: false }
        );
      });
    }

    if ($('rrSaveBtn')) {
      $('rrSaveBtn').addEventListener('click', async () => {
        if (!meState.rrDumpBytes) return;
        const sv = await window.ecuAPI.saveFile({
          title: 'บันทึกไฟล์ .bin ที่ดูดจากกล่องรถ',
          defaultPath: meState.rrDumpName || 'ecu_read.bin',
          filters: [{ name: 'ECU Binary (.bin)', extensions: ['bin'] }],
          bytes: Array.from(meState.rrDumpBytes)
        });
        if (sv && !sv.canceled) showToastMsg(`บันทึกไฟล์สำเร็จ: ${sv.fileName}`, 'ok');
      });
    }

    if ($('rrLoadTuneBtn')) {
      $('rrLoadTuneBtn').addEventListener('click', () => {
        if (!meState.rrDumpBytes) return;
        loadBinAndMetadata('', meState.rrDumpName || 'ecu_read.bin', '', meState.rrDumpBytes);
        window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'tune' } }));
        showToastMsg(`ส่งไฟล์ ${meState.rrDumpName} ไปหน้าเขียน/จูนไฟล์แล้ว`, 'ok');
      });
    }

    // Live Trace Axis Selector & Clear Trace
    if ($('meTraceAxisSelect')) {
      $('meTraceAxisSelect').addEventListener('change', (e) => {
        meState.traceAxisOverride = e.target.value || 'auto';
        const item = getActiveItem();
        if (item && item.kind === 'table' && meState.editBytes) {
          const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
          updateLiveTraceHighlights(item, tblData);
        }
      });
    }

    if ($('meClearTraceBtn')) {
      $('meClearTraceBtn').addEventListener('click', () => {
        meState.liveTracePos = null;
        meState.liveTraceTrail = [];
        if ($('meLiveTraceBadge')) $('meLiveTraceBadge').textContent = 'ล้างรอย Trace แล้ว';
        const wrapEl = $('meTableWrap');
        if (wrapEl) {
          wrapEl.querySelectorAll('.cell-live-trace, .cell-live-trail-1, .cell-live-trail-2, .cell-live-trail-3').forEach((td) => {
            td.classList.remove('cell-live-trace', 'cell-live-trail-1', 'cell-live-trail-2', 'cell-live-trail-3');
          });
        }
      });
    }

    // Expand/Collapse all sidebar categories, Collapse Sidebar, Expand Table, Draggable Resizer & Right Dock Tabs
    if ($('meExpandAllCatsBtn')) {
      $('meExpandAllCatsBtn').addEventListener('click', () => {
        const tree = $('meParamTree');
        if (tree) tree.querySelectorAll('details.me-cat-group').forEach((d) => { d.open = true; });
      });
    }
    if ($('meCollapseAllCatsBtn')) {
      $('meCollapseAllCatsBtn').addEventListener('click', () => {
        const tree = $('meParamTree');
        if (tree) tree.querySelectorAll('details.me-cat-group').forEach((d) => { d.open = false; });
      });
    }
    if ($('meToggleSidebarBtn')) {
      $('meToggleSidebarBtn').addEventListener('click', () => {
        meState.tableExpanded = false;
        meState.sidebarCollapsed = !meState.sidebarCollapsed;
        renderActiveItem();
      });
    }
    if ($('meExpandTableBtn')) {
      $('meExpandTableBtn').addEventListener('click', () => {
        meState.tableExpanded = !meState.tableExpanded;
        renderActiveItem();
      });
    }
    if ($('meSidebarResizer') && $('meWorkbench')) {
      const savedW = Number(localStorage.getItem('pnd_me_sidebar_w') || 0);
      if (savedW >= 190 && savedW <= 420) {
        $('meWorkbench').style.setProperty('--me-sidebar-w', `${savedW}px`);
      }
      const resizer = $('meSidebarResizer');
      let resizing = false;
      resizer.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        resizing = true;
        resizer.classList.add('is-dragging');
      });
      window.addEventListener('mousemove', (ev) => {
        if (!resizing) return;
        const wbRect = $('meWorkbench').getBoundingClientRect();
        const nextW = Math.max(190, Math.min(420, Math.round(ev.clientX - wbRect.left)));
        $('meWorkbench').style.setProperty('--me-sidebar-w', `${nextW}px`);
        try { localStorage.setItem('pnd_me_sidebar_w', String(nextW)); } catch (_) {}
      });
      window.addEventListener('mouseup', () => {
        if (!resizing) return;
        resizing = false;
        resizer.classList.remove('is-dragging');
      });
    }

    document.querySelectorAll('[data-me-right-tab]').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => {
        meState.rightDockTab = tabBtn.dataset.meRightTab === '3d' ? '3d' : 'ai';
        meState.graphCollapsed = false;
        meState.tableExpanded = false;
        renderActiveItem();
      });
    });

    // Offline Beginner AI Tuning Assistant controls (Right Dock)
    if ($('meAiAssistBtn')) {
      $('meAiAssistBtn').addEventListener('click', () => {
        if (!meState.graphCollapsed && !meState.tableExpanded && meState.rightDockTab === 'ai') {
          meState.graphCollapsed = true;
        } else {
          meState.graphCollapsed = false;
          meState.tableExpanded = false;
          meState.rightDockTab = 'ai';
        }
        renderActiveItem();
      });
    }
    if ($('meAiHighlightChk')) {
      $('meAiHighlightChk').addEventListener('change', (e) => {
        meState.aiHighlightEnabled = Boolean(e.target.checked);
        renderActiveItem();
      });
    }
    document.querySelectorAll('[data-ai-symptom]').forEach((symBtn) => {
      symBtn.addEventListener('click', () => {
        const sid = symBtn.dataset.aiSymptom || '';
        meState.aiSymptomId = meState.aiSymptomId === sid ? null : sid;
        renderActiveItem();
      });
    });
    if ($('meAiClearSymptomBtn')) {
      $('meAiClearSymptomBtn').addEventListener('click', () => {
        meState.aiSymptomId = null;
        meState.aiSymptomRec = null;
        renderActiveItem();
      });
    }
    if ($('meAiApplySymptomBtn')) {
      $('meAiApplySymptomBtn').addEventListener('click', () => {
        const item = getActiveItem();
        const rec = meState.aiSymptomRec;
        if (!item || item.kind !== 'table' || !rec || !rec.ok || !rec.suggestions || !rec.suggestions.length) return;
        const okConfirm = window.confirm(
          `ยืนยันปรับตาราง "${item.name}" ตามอาการ "${rec.title}" (${rec.deltaSummary}, จำนวน ${rec.cellCount} ช่อง)?\nสามารถกด Ctrl+Z ย้อนกลับได้ทันที`
        );
        if (!okConfirm) return;
        const res = commitMutation(`สูตรจูนอาการ: ${rec.title} (${rec.deltaSummary})`, (bytes) =>
          Engine.applyAiSymptomSuggestions(bytes, item, rec.suggestions, meState.itemMapByUniqueId)
        );
        if (res && res.ok) {
          meState.aiSymptomId = null;
          meState.aiSymptomRec = null;
          renderActiveItem();
          showToastMsg(`ปรับตารางตามสูตรสำเร็จ ${res.updatedCells} ช่อง (${rec.deltaSummary}) — กด Ctrl+Z ย้อนกลับได้`, 'ok');
        }
      });
    }
    if ($('meAiApplySuggestBtn')) {
      $('meAiApplySuggestBtn').addEventListener('click', () => {
        const item = getActiveItem();
        const analysis = meState.aiLastAnalysis;
        if (!item || item.kind !== 'table' || !analysis || !analysis.suggestions || !analysis.suggestions.length) {
          return;
        }
        const okConfirm = window.confirm(
          `ยืนยันปรับตาราง "${item.name}" ตามค่าคำนวณ AFR จำนวน ${analysis.suggestions.length} ช่อง (จำกัดไม่เกิน ±5% ต่อครั้ง)?\nสามารถกด Ctrl+Z ย้อนกลับได้ทันที`
        );
        if (!okConfirm) return;
        const res = commitMutation(`ปรับน้ำมันตาม AFR ปลอดภัย (±5%, ${analysis.suggestions.length} ช่อง)`, (bytes) =>
          Engine.applyAiFuelSuggestions(bytes, item, analysis.suggestions, meState.itemMapByUniqueId, 5)
        );
        if (res && res.ok) {
          if (meState.autotuneSession) meState.autotuneSession.cells = {};
          updateAutotuneButtonsUI();
          showToastMsg(`ปรับตารางน้ำมันตามค่า AFR สำเร็จ ${res.updatedCells} ช่อง (จำกัด ±5%)`, 'ok');
        }
      });
    }

    // Autotune AFR target controls (synced between Live Ribbon & 2D Table AFR Collector Bar)
    const toggleAfrCollection = () => {
      const item = getActiveItem();
      if (!item || item.kind !== 'table' || !meState.editBytes) {
        showToastMsg('กรุณาเปิดไฟล์ .bin/.xdf และเลือกตารางน้ำมันก่อนเริ่มเก็บ AFR', 'warn');
        return;
      }
      if (meState.autotuneSession && meState.autotuneSession.active) {
        meState.autotuneSession.active = false;
        showToastMsg('หยุดเก็บข้อมูล AFR ชั่วคราว', 'info');
      } else {
        const targetAfr = Number(
          ($('meAfrTargetBarInput') && $('meAfrTargetBarInput').value)
          || ($('meAfrTargetInput') && $('meAfrTargetInput').value)
          || 13.2
        ) || 13.2;
        const gain = Number($('meAutotuneGainSelect') ? $('meAutotuneGainSelect').value : 0.30) || 0.30;
        if (meState.autotuneSession && meState.autotuneSession.tableId === item.id) {
          meState.autotuneSession.active = true;
          meState.autotuneSession.targetAfr = targetAfr;
          meState.autotuneSession.gain = gain;
        } else {
          meState.autotuneSession = Engine.createAutotuneSession(item, targetAfr, gain);
        }
        showToastMsg(`เริ่มเก็บ AFR บนตาราง "${item.name}" (เป้า AFR ${targetAfr.toFixed(1)})`, 'ok');
      }
      updateAutotuneButtonsUI();
      if (meState.displayMode === 'afr' || meState.displayMode === 'hits') renderActiveItem();
    };

    const applyAfrCorrectionSafe = () => {
      const item = getActiveItem();
      const s = meState.autotuneSession;
      if (!item || item.kind !== 'table' || !meState.editBytes || !s) return;
      const cellCount = Object.keys(s.cells || {}).length;
      if (!cellCount) {
        showToastMsg('ยังไม่มีข้อมูล AFR ที่เก็บได้บนตารางนี้', 'warn');
        return;
      }
      const out = commitMutation(`ปรับน้ำมันตาม AFR (เป้า ${s.targetAfr})`, (bytes) =>
        Engine.applyAutotuneSuggestions(bytes, item, s, 1, meState.itemMapByUniqueId)
      );
      if (out && out.ok) {
        showToastMsg(`ปรับน้ำมันตาม AFR สำเร็จ ${out.updatedCells} ช่อง (เฉลี่ย ±${out.avgCorrectionPct}% • กด Ctrl+Z ยกเลิกได้)`, 'ok');
      } else {
        showToastMsg('ยังไม่มีช่องที่มีข้อมูล AFR เพียงพอสำหรับปรับกราฟ', 'warn');
      }
    };

    if ($('meAutotuneToggleBtn')) $('meAutotuneToggleBtn').addEventListener('click', toggleAfrCollection);

    // 5-Zone Quick-Tune Bar handlers (Idle / Decel / Low / Mid / Top WOT)
    function syncZoneChipSelectionFromState() {
      document.querySelectorAll('[data-zone-id]').forEach((btn) => {
        btn.classList.toggle('active', Boolean(meState.activeZoneIds && meState.activeZoneIds.has(btn.dataset.zoneId)));
      });
    }

    document.querySelectorAll('[data-zone-id]').forEach((chipBtn) => {
      chipBtn.addEventListener('click', (ev) => {
        const item = getActiveItem();
        const zm = meState.lastZoneMap;
        if (!item || item.kind !== 'table' || !meState.editBytes || !zm) {
          showToastMsg('กรุณาเปิดไฟล์ .bin/.xdf และเลือกตาราง 2D ก่อนเลือกโซน', 'warn');
          return;
        }
        const zid = chipBtn.dataset.zoneId;
        const cellsInZone = zm.zoneCells[zid] || [];
        if (!cellsInZone.length) {
          showToastMsg('ตารางนี้ไม่มีช่องที่อยู่ในโซนนี้', 'info');
          return;
        }
        if (ev.shiftKey) {
          if (meState.activeZoneIds.has(zid)) {
            meState.activeZoneIds.delete(zid);
          } else {
            meState.activeZoneIds.add(zid);
          }
        } else {
          if (meState.activeZoneIds.size === 1 && meState.activeZoneIds.has(zid)) {
            meState.activeZoneIds.clear();
          } else {
            meState.activeZoneIds.clear();
            meState.activeZoneIds.add(zid);
          }
        }
        meState.selectedCells.clear();
        meState.activeZoneIds.forEach((id) => {
          (zm.zoneCells[id] || []).forEach((k) => meState.selectedCells.add(k));
        });
        syncZoneChipSelectionFromState();
        const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
        const wrap = $('meTableWrap');
        if (wrap) {
          wrap.querySelectorAll('td.hm-cell').forEach((td) => {
            const k = `${td.dataset.r},${td.dataset.c}`;
            td.classList.toggle('cell-selected', meState.selectedCells.has(k));
          });
        }
        refreshSelectionStats(tblData);
        if (meState.rightDockTab === '3d' && !meState.graphCollapsed && !meState.tableExpanded) {
          render3dSurface(item, tblData);
        }
      });
    });

    document.querySelectorAll('[data-zone-pct]').forEach((nudgeBtn) => {
      nudgeBtn.addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        if (!meState.selectedCells.size) {
          showToastMsg('กรุณากดเลือกโซน (เช่น โซนต้น / โซนกลาง / โซนปลาย) ก่อนปรับค่า', 'warn');
          return;
        }
        const pctVal = Number(nudgeBtn.dataset.zonePct);
        if (!Number.isFinite(pctVal) || pctVal === 0) return;
        const zoneNames = Array.from(meState.activeZoneIds || []).map((zid) => {
          const z = Engine.ZONE_DEFS && Engine.ZONE_DEFS.find((d) => d.id === zid);
          return z ? z.shortName : zid;
        });
        const lbl = zoneNames.length ? zoneNames.join('+') : `${meState.selectedCells.size} ช่อง`;
        const sign = pctVal > 0 ? '+' : '';
        const res = commitMutation(`ปรับ${lbl} (${sign}${pctVal}%)`, (bytes) =>
          Engine.applyBatchEdit(bytes, item, meState.selectedCells, 'pct', pctVal, meState.itemMapByUniqueId)
        );
        if (res && res.ok) {
          showToastMsg(`ปรับ ${lbl} ${sign}${pctVal}% สำเร็จ (${res.count} ช่อง • กด Ctrl+Z ย้อนกลับได้)`, 'ok');
        }
      });
    });

    if ($('meZoneSmoothEdgeBtn')) {
      $('meZoneSmoothEdgeBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (!item || item.kind !== 'table' || !meState.editBytes) return;
        if (!meState.selectedCells.size) {
          showToastMsg('กรุณากดเลือกโซนที่ต้องการเกลี่ยรอยต่อก่อนครับ', 'warn');
          return;
        }
        const res = commitMutation(`เกลี่ยรอยต่อโซน (${meState.selectedCells.size} ช่อง)`, (bytes) =>
          Engine.smoothZoneBoundary(bytes, item, meState.selectedCells, meState.itemMapByUniqueId)
        );
        if (res && res.ok) {
          showToastMsg(`เกลี่ยรอยต่อโซนให้เนียนเรียบร้อย (${res.count} ช่องขอบ • กด Ctrl+Z ย้อนกลับได้)`, 'ok');
        } else {
          showToastMsg('ไม่พบรอยต่อโซนที่จะเกลี่ย (อาจเลือกเต็มทั้งตารางอยู่)', 'info');
        }
      });
    }

    if ($('meZoneOverlayChk')) {
      $('meZoneOverlayChk').addEventListener('change', (e) => {
        meState.zoneOverlayEnabled = Boolean(e.target.checked);
        renderActiveItem();
      });
    }

    if ($('meZoneConfigBtn')) {
      $('meZoneConfigBtn').addEventListener('click', () => {
        const row = $('meZoneCfgRow');
        if (row) row.classList.toggle('hidden');
      });
    }

    const applyCustomZoneCutoffs = () => {
      const item = getActiveItem();
      if (!item || item.kind !== 'table') return;
      const idleMax = Number($('meZoneIdleMaxInp') ? $('meZoneIdleMaxInp').value : 0);
      const lowMax = Number($('meZoneLowMaxInp') ? $('meZoneLowMaxInp').value : 0);
      const midMax = Number($('meZoneMidMaxInp') ? $('meZoneMidMaxInp').value : 0);
      meState.zoneCustomCutoffsByTable[item.id] = {
        idleMax: idleMax > 0 ? idleMax : undefined,
        lowMax: lowMax > 0 ? lowMax : undefined,
        midMax: midMax > 0 ? midMax : undefined
      };
      renderActiveItem();
    };
    ['meZoneIdleMaxInp', 'meZoneLowMaxInp', 'meZoneMidMaxInp'].forEach((id) => {
      if ($(id)) $(id).addEventListener('change', applyCustomZoneCutoffs);
    });
    if ($('meZoneResetCutoffsBtn')) {
      $('meZoneResetCutoffsBtn').addEventListener('click', () => {
        const item = getActiveItem();
        if (item) delete meState.zoneCustomCutoffsByTable[item.id];
        meState.activeZoneIds.clear();
        renderActiveItem();
        showToastMsg('รีเซ็ตช่วงรอบแบ่งโซนกลับเป็นค่าอัตโนมัติตามตารางแล้ว', 'info');
      });
    }
    if ($('meAfrRecBtn')) $('meAfrRecBtn').addEventListener('click', toggleAfrCollection);
    if ($('meWbQuickConnectBtn')) {
      $('meWbQuickConnectBtn').addEventListener('click', async () => {
        const st = window.__PND_WIDEBAND_STATE__ || null;
        if (st && st.connected) {
          if (typeof window.disconnectWidebandFromUi === 'function') {
            await window.disconnectWidebandFromUi();
          }
        } else if (typeof window.connectWidebandFromUi === 'function') {
          await window.connectWidebandFromUi();
        } else {
          showToastMsg('ไม่พบโมดูลเชื่อมต่อหัววัด Wideband AFR', 'warn');
        }
      });
    }
    window.addEventListener('wideband:status', (e) => syncWidebandQuickUi(e.detail));
    window.addEventListener('wideband:data', (e) => syncWidebandQuickUi(e.detail));
    syncWidebandQuickUi(window.__PND_WIDEBAND_STATE__);
    if ($('meApplyAutotuneBtn')) $('meApplyAutotuneBtn').addEventListener('click', applyAfrCorrectionSafe);
    if ($('meAfrApplyBarBtn')) $('meAfrApplyBarBtn').addEventListener('click', applyAfrCorrectionSafe);

    if ($('meAfrTargetBarInput')) {
      $('meAfrTargetBarInput').addEventListener('input', () => {
        const val = Number($('meAfrTargetBarInput').value);
        if (!Number.isFinite(val) || val < 9 || val > 20) return;
        if ($('meAfrTargetInput')) $('meAfrTargetInput').value = String(val);
        if (meState.autotuneSession) {
          meState.autotuneSession.targetAfr = val;
        }
        if (meState.displayMode === 'afr') renderActiveItem();
      });
    }

    if ($('meAfrClearBtn')) {
      $('meAfrClearBtn').addEventListener('click', () => {
        if (!meState.autotuneSession) return;
        meState.autotuneSession.cells = {};
        meState.autotuneSession.totalSamples = 0;
        updateAutotuneButtonsUI();
        if (meState.displayMode === 'afr' || meState.displayMode === 'hits') renderActiveItem();
        showToastMsg('ล้างข้อมูล AFR ที่เก็บไว้ทั้งหมดแล้ว', 'info');
      });
    }

    if ($('meAfrExportCsvBtn')) {
      $('meAfrExportCsvBtn').addEventListener('click', () => {
        const item = getActiveItem();
        const s = meState.autotuneSession;
        if (!item || item.kind !== 'table' || !meState.editBytes || !s || !Object.keys(s.cells || {}).length) {
          showToastMsg('ยังไม่มีข้อมูล AFR สำหรับส่งออก CSV', 'warn');
          return;
        }
        const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
        const lines = [];
        const xHdr = tblData.xAxis.map((x) => `"${String(x).replace(/"/g, '""')}"`).join(',');
        lines.push(`"AFR_AVG (${item.y_unit || 'Y'} \\ ${item.x_unit || 'X'})",${xHdr}`);
        for (let r = 0; r < item.rows; r++) {
          const rowVals = [];
          for (let c = 0; c < item.cols; c++) {
            const cell = s.cells[`${r},${c}`];
            rowVals.push(cell && cell.hits > 0 ? Number(cell.avgAfr).toFixed(2) : '');
          }
          lines.push(`"${tblData.yAxis[r] !== undefined ? tblData.yAxis[r] : r + 1}",${rowVals.join(',')}`);
        }
        lines.push('');
        lines.push(`"AFR_HITS",${xHdr}`);
        for (let r = 0; r < item.rows; r++) {
          const rowHits = [];
          for (let c = 0; c < item.cols; c++) {
            const cell = s.cells[`${r},${c}`];
            rowHits.push(cell && cell.hits > 0 ? String(cell.hits) : '0');
          }
          lines.push(`"${tblData.yAxis[r] !== undefined ? tblData.yAxis[r] : r + 1}",${rowHits.join(',')}`);
        }
        const csv = '\uFEFF' + lines.join('\r\n');
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `AFR_${String(item.name || 'table').replace(/[^a-zA-Z0-9ก-๙_-]+/g, '_')}.csv`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToastMsg(`ส่งออกตาราง AFR เป็นไฟล์ CSV เรียบร้อย (${Object.keys(s.cells).length} ช่อง)`, 'ok');
      });
    }

    // Top Live Ribbon Serial Quick Controls -> delegate to shared WebKlineHub
    const callHub = async (method) => {
      if (!window.WebKlineHub || typeof window.WebKlineHub[method] !== 'function') {
        showToastMsg('โมดูล Web Serial K-Line Hub ยังไม่พร้อมใช้งาน', 'warn');
        return;
      }
      await window.WebKlineHub[method]();
    };
    if ($('meSerSelectBtn')) $('meSerSelectBtn').addEventListener('click', () => callHub('selectPort'));
    if ($('meSerConnectBtn')) $('meSerConnectBtn').addEventListener('click', () => callHub('connect'));
    if ($('meSerLiveBtn')) $('meSerLiveBtn').addEventListener('click', () => callHub('toggleLive'));
    if ($('meSerReadDtcBtn')) $('meSerReadDtcBtn').addEventListener('click', () => callHub('readDtcs'));
    if ($('meSerClearDtcBtn')) $('meSerClearDtcBtn').addEventListener('click', () => callHub('clearDtcs'));
    if ($('meSerResetEcuBtn')) $('meSerResetEcuBtn').addEventListener('click', () => callHub('resetEcu'));
    if ($('meSerDiscBtn')) $('meSerDiscBtn').addEventListener('click', () => callHub('disconnect'));

    // Inline 111-Model ECM Library Drawer inside Write/Tune Tab
    async function toggleTuneLibDrawer(forceOpen) {
      const dr = $('tuneEcmLibDrawer');
      if (!dr) return;
      const willOpen = typeof forceOpen === 'boolean' ? forceOpen : dr.classList.contains('hidden');
      dr.classList.toggle('hidden', !willOpen);
      if (willOpen) {
        if ($('tuneLibUploadDrawer')) $('tuneLibUploadDrawer').classList.add('hidden');
        await refreshEcmLibraryData();
      }
    }
    if ($('meOpenLibDrawerBtn')) $('meOpenLibDrawerBtn').addEventListener('click', () => toggleTuneLibDrawer());
    if ($('meEmptyOpenLibBtn')) $('meEmptyOpenLibBtn').addEventListener('click', () => toggleTuneLibDrawer(true));
    if ($('tuneLibCloseBtn')) $('tuneLibCloseBtn').addEventListener('click', () => toggleTuneLibDrawer(false));
    if ($('tuneLibRefreshBtn')) $('tuneLibRefreshBtn').addEventListener('click', refreshEcmLibraryData);
    if ($('tuneLibSearchInput')) {
      $('tuneLibSearchInput').addEventListener('input', (e) => {
        meState.ecmLibSearch = e.target.value;
        if ($('ecmLibSearchInput')) $('ecmLibSearchInput').value = meState.ecmLibSearch;
        renderEcmLibraryModalTable();
      });
    }
    document.querySelectorAll('[data-tunelib-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        meState.ecmLibFilter = btn.dataset.tunelibFilter || 'all';
        document.querySelectorAll('[data-tunelib-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('[data-ecmlib-filter]').forEach((b) => b.classList.toggle('active', b.dataset.ecmlibFilter === meState.ecmLibFilter));
        renderEcmLibraryModalTable();
      });
    });
    if ($('tuneLibTableBody')) {
      $('tuneLibTableBody').addEventListener('click', async (e) => {
        const loadBtn = e.target.closest('[data-ecmlib-load]');
        if (loadBtn) {
          await loadEcmLibraryEntry(loadBtn.dataset.ecmlibLoad);
          return;
        }
        const upBtn = e.target.closest('[data-ecmlib-up]');
        if (upBtn) {
          const entry = (meState.ecmLibEntries || []).find((x) => x.key === upBtn.dataset.ecmlibUp);
          if (!entry) return;
          meState.ecmLibUploadTarget = entry;
          if ($('tuneLibUploadTargetTitle')) {
            $('tuneLibUploadTargetTitle').textContent = `อัปโหลดไฟล์คู่เข้าคลัง: ${entry.partNumber} (${entry.model} • ECMID ${entry.ecmidCompact})`;
          }
          if ($('tuneLibUploadBinInput')) $('tuneLibUploadBinInput').value = '';
          if ($('tuneLibUploadXdfInput')) $('tuneLibUploadXdfInput').value = '';
          if ($('tuneLibUploadDrawer')) $('tuneLibUploadDrawer').classList.remove('hidden');
          return;
        }
        const delBtn = e.target.closest('[data-ecmlib-del]');
        if (delBtn) {
          const entry = (meState.ecmLibEntries || []).find((x) => x.key === delBtn.dataset.ecmlibDel);
          if (!entry || !window.confirm(`ยืนยันลบไฟล์คลังของรุ่น ${entry.partNumber} (${entry.model})?`)) return;
          const res = await window.ecuAPI.ecmLibraryDelete({ key: entry.key, kind: 'both' });
          if (res && res.ok) {
            showToastMsg(`ลบไฟล์คลังรุ่น ${entry.partNumber} แล้ว`, 'ok');
            await refreshEcmLibraryData();
          }
        }
      });
    }
    if ($('tuneLibUploadCloseBtn')) {
      $('tuneLibUploadCloseBtn').addEventListener('click', () => {
        if ($('tuneLibUploadDrawer')) $('tuneLibUploadDrawer').classList.add('hidden');
      });
    }
    if ($('tuneLibUploadSaveBtn')) {
      $('tuneLibUploadSaveBtn').addEventListener('click', async () => {
        const entry = meState.ecmLibUploadTarget;
        if (!entry) return;
        const binFile = $('tuneLibUploadBinInput') && $('tuneLibUploadBinInput').files && $('tuneLibUploadBinInput').files[0];
        const xdfFile = $('tuneLibUploadXdfInput') && $('tuneLibUploadXdfInput').files && $('tuneLibUploadXdfInput').files[0];
        if (!binFile && !xdfFile) {
          showToastMsg('กรุณาเลือกไฟล์ .bin หรือ .xdf อย่างน้อย 1 ไฟล์', 'warn');
          return;
        }
        if ((binFile && !hasFileExt(binFile.name, '.bin')) || (xdfFile && !hasFileExt(xdfFile.name, '.xdf'))) {
          showToastMsg('อนุญาตเฉพาะไฟล์ .bin และ .xdf เท่านั้น', 'bad');
          return;
        }
        try {
          if (binFile) {
            const b64 = await readFileAsBase64(binFile);
            const r = await window.ecuAPI.ecmLibraryUpload({
              key: entry.key,
              ecmidCompact: entry.ecmidCompact,
              partCode: entry.partCode,
              kind: 'bin',
              fileName: binFile.name,
              base64Data: b64
            });
            if (!r || !r.ok) {
              showToastMsg((r && r.error) || 'อัปโหลดไฟล์ .bin ไม่สำเร็จ', 'bad');
              return;
            }
          }
          if (xdfFile) {
            const b64 = await readFileAsBase64(xdfFile);
            const r = await window.ecuAPI.ecmLibraryUpload({
              key: entry.key,
              ecmidCompact: entry.ecmidCompact,
              partCode: entry.partCode,
              kind: 'xdf',
              fileName: xdfFile.name,
              base64Data: b64
            });
            if (!r || !r.ok) {
              showToastMsg((r && r.error) || 'อัปโหลดไฟล์ .xdf ไม่สำเร็จ', 'bad');
              return;
            }
          }
          if ($('tuneLibUploadDrawer')) $('tuneLibUploadDrawer').classList.add('hidden');
          showToastMsg(`อัปโหลดไฟล์รุ่น ${entry.partNumber} เข้าคลังสำเร็จ — กด "เปิดจูนทันที" ได้เลย`, 'ok');
          await refreshEcmLibraryData();
        } catch (err) {
          showToastMsg(`อัปโหลดไม่สำเร็จ: ${err.message || err}`, 'bad');
        }
      });
    }

    // ECM Library controls inside #tab-ecui
    window.openEcmLibraryModal = openEcmLibraryModal;
    if ($('meOpenEcmLibBtn')) $('meOpenEcmLibBtn').addEventListener('click', () => openEcmLibraryModal(''));
    if ($('ecmLibCloseBtn')) $('ecmLibCloseBtn').addEventListener('click', closeEcmLibraryModal);
    if ($('ecmLibRefreshBtn')) $('ecmLibRefreshBtn').addEventListener('click', refreshEcmLibraryData);
    if ($('ecmLibSearchInput')) {
      $('ecmLibSearchInput').addEventListener('input', (e) => {
        meState.ecmLibSearch = e.target.value;
        renderEcmLibraryModalTable();
      });
    }
    document.querySelectorAll('[data-ecmlib-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        meState.ecmLibFilter = btn.dataset.ecmlibFilter || 'all';
        document.querySelectorAll('[data-ecmlib-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        renderEcmLibraryModalTable();
      });
    });

    if ($('ecmLibTableBody')) {
      $('ecmLibTableBody').addEventListener('click', async (e) => {
        const loadBtn = e.target.closest('[data-ecmlib-load]');
        if (loadBtn) {
          await loadEcmLibraryEntry(loadBtn.dataset.ecmlibLoad);
          return;
        }
        const upBtn = e.target.closest('[data-ecmlib-up]');
        if (upBtn) {
          const entry = (meState.ecmLibEntries || []).find((x) => x.key === upBtn.dataset.ecmlibUp);
          if (!entry) return;
          meState.ecmLibUploadTarget = entry;
          if ($('ecmLibUploadTargetTitle')) {
            $('ecmLibUploadTargetTitle').textContent = `อัปโหลดไฟล์เข้าคลัง: ${entry.partNumber} (${entry.model} • ECMID ${entry.ecmidCompact})`;
          }
          if ($('ecmLibUploadBinInput')) $('ecmLibUploadBinInput').value = '';
          if ($('ecmLibUploadXdfInput')) $('ecmLibUploadXdfInput').value = '';
          if ($('ecmLibUploadDrawer')) $('ecmLibUploadDrawer').classList.remove('hidden');
          return;
        }
        const delBtn = e.target.closest('[data-ecmlib-del]');
        if (delBtn) {
          const entry = (meState.ecmLibEntries || []).find((x) => x.key === delBtn.dataset.ecmlibDel);
          if (!entry || !window.confirm(`ยืนยันลบไฟล์คลังของรุ่น ${entry.partNumber} (${entry.model})?`)) return;
          const res = await window.ecuAPI.ecmLibraryDelete({ key: entry.key, kind: 'both' });
          if (res && res.ok) {
            showToastMsg(`ลบไฟล์คลังรุ่น ${entry.partNumber} แล้ว`, 'ok');
            await refreshEcmLibraryData();
          }
        }
      });
    }

    if ($('ecmLibUploadCloseBtn')) {
      $('ecmLibUploadCloseBtn').addEventListener('click', () => {
        if ($('ecmLibUploadDrawer')) $('ecmLibUploadDrawer').classList.add('hidden');
      });
    }
    if ($('ecmLibUploadSaveBtn')) {
      $('ecmLibUploadSaveBtn').addEventListener('click', async () => {
        const entry = meState.ecmLibUploadTarget;
        if (!entry) return;
        const binFile = $('ecmLibUploadBinInput') && $('ecmLibUploadBinInput').files && $('ecmLibUploadBinInput').files[0];
        const xdfFile = $('ecmLibUploadXdfInput') && $('ecmLibUploadXdfInput').files && $('ecmLibUploadXdfInput').files[0];
        if (!binFile && !xdfFile) {
          showToastMsg('กรุณาเลือกไฟล์ .bin หรือ .xdf อย่างน้อย 1 ไฟล์', 'warn');
          return;
        }
        if ((binFile && !hasFileExt(binFile.name, '.bin')) || (xdfFile && !hasFileExt(xdfFile.name, '.xdf'))) {
          showToastMsg('อนุญาตเฉพาะไฟล์ .bin และ .xdf เท่านั้น', 'bad');
          return;
        }
        try {
          if (binFile) {
            const b64 = await readFileAsBase64(binFile);
            const r = await window.ecuAPI.ecmLibraryUpload({
              key: entry.key,
              ecmidCompact: entry.ecmidCompact,
              partCode: entry.partCode,
              kind: 'bin',
              fileName: binFile.name,
              base64Data: b64
            });
            if (!r || !r.ok) throw new Error((r && r.error) || 'อัปโหลด .bin ไม่สำเร็จ');
          }
          if (xdfFile) {
            const b64 = await readFileAsBase64(xdfFile);
            const r = await window.ecuAPI.ecmLibraryUpload({
              key: entry.key,
              ecmidCompact: entry.ecmidCompact,
              partCode: entry.partCode,
              kind: 'xdf',
              fileName: xdfFile.name,
              base64Data: b64
            });
            if (!r || !r.ok) throw new Error((r && r.error) || 'อัปโหลด .xdf ไม่สำเร็จ');
          }
          if ($('ecmLibUploadDrawer')) $('ecmLibUploadDrawer').classList.add('hidden');
          showToastMsg(`อัปโหลดไฟล์เข้าคลัง ${entry.partNumber} สำเร็จ!`, 'ok');
          await refreshEcmLibraryData();
        } catch (err) {
          window.alert(err.message || 'อัปโหลดไม่สำเร็จ');
        }
      });
    }

    // Keyboard shortcuts inside Map Editor tab
    window.addEventListener('keydown', async (e) => {
      const tunePaneEl = $('tab-tune');
      if (!tunePaneEl || !tunePaneEl.classList.contains('active')) return;
      if (meState.editingCell || meState.editingHexByte) return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      const item = getActiveItem();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (meState.history && meState.editBytes && meState.history.undo(meState.editBytes).ok) {
          renderParamTree();
          renderActiveItem();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (meState.history && meState.editBytes && meState.history.redo(meState.editBytes).ok) {
          renderParamTree();
          renderActiveItem();
        }
        return;
      }

      if (!item || item.kind !== 'table' || !meState.editBytes) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        meState.selectedCells.clear();
        for (let r = 0; r < item.rows; r++) {
          for (let c = 0; c < item.cols; c++) meState.selectedCells.add(`${r},${c}`);
        }
        renderActiveItem();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
        const tsv = Engine.formatSelectionTsv(tblData, meState.selectedCells, item.decimalpl || 2);
        if (tsv && navigator.clipboard) {
          navigator.clipboard.writeText(tsv).catch(() => {});
          showToastMsg(`คัดลอก ${meState.selectedCells.size} ช่องแล้ว`, 'ok');
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v') {
        if (!navigator.clipboard || !meState.anchorCell) return;
        e.preventDefault();
        try {
          const tsv = await navigator.clipboard.readText();
          if (tsv) {
            commitMutation('วางข้อมูลตาราง (Paste)', (bytes) =>
              Engine.pasteTsvIntoTable(bytes, item, meState.anchorCell[0], meState.anchorCell[1], tsv)
            );
          }
        } catch (_) {}
        return;
      }
      if (e.key === '+' || e.key === '=' || e.key === 'PageUp' || e.key === '-' || e.key === 'PageDown') {
        if (meState.selectedCells.size > 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          const curTbl = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
          const span = Math.abs(curTbl.max - curTbl.min);
          const dec = Number.isInteger(item.decimalpl) ? item.decimalpl : 2;
          let baseStep = dec >= 2 ? 0.05 : (dec === 1 ? 0.5 : 1);
          if (span > 200) baseStep = Math.max(baseStep, 5);
          if (e.shiftKey || e.key === 'PageUp' || e.key === 'PageDown') baseStep *= 5;
          const sign = (e.key === '-' || e.key === 'PageDown') ? -1 : 1;
          const delta = sign * baseStep;
          commitMutation(`ปรับค่าด่วน (${delta >= 0 ? '+' : ''}${delta})`, (bytes) =>
            Engine.applyBatchEdit(bytes, item, meState.selectedCells, 'add', delta, meState.itemMapByUniqueId)
          );
          return;
        }
      }
      if (e.key === 'Enter' && meState.anchorCell) {
        e.preventDefault();
        startInlineCellEdit(meState.anchorCell[0], meState.anchorCell[1]);
        return;
      }
      if (/^[0-9.]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && meState.anchorCell) {
        e.preventDefault();
        startInlineCellEdit(meState.anchorCell[0], meState.anchorCell[1], e.key);
      }
    });

    // Live Telemetry for Live Ribbon + Live Trace + Autotune AFR (REAL ECU DATA ONLY)
    window.addEventListener('ecu:conn', (e) => {
      const d = e.detail || {};
      const isAdminSim = Boolean(d.isAdminSim && window.__PND_IS_ADMIN__);
      meState.liveConnected = Boolean(d.connected || isAdminSim);
      const pillCls = `st-pill ${d.connected ? 'st-ok' : (isAdminSim ? 'st-warn' : (d.dotCls === 'bad' ? 'st-bad' : (d.dotCls === 'warn' ? 'st-warn' : 'st-mute')))}`;
      const pillTxt = d.statusText || (d.connected ? 'เชื่อมต่อสายแล้ว (ใช้ร่วมทุกหน้า)' : 'ยังไม่เชื่อมต่อสาย');
      if ($('meWebSerStatusBadge')) {
        $('meWebSerStatusBadge').className = pillCls;
        $('meWebSerStatusBadge').textContent = pillTxt;
      }
      if ($('rrWebSerStatus')) {
        $('rrWebSerStatus').className = pillCls;
        $('rrWebSerStatus').textContent = d.connected ? `✅ ${pillTxt} (พร้อมใช้ทันที ไม่ต้องเลือกสายซ้ำ)` : pillTxt;
      }
      if (!meState.liveConnected) {
        meState.lastTelemetry = null;
        meState.liveTracePos = null;
        meState.liveTraceTrail = [];
        updateLiveRibbonUI(null);
        // Rule 5: Immediately wipe the 2 Wizard ECU cards on disconnect so zero stale data remains
        clearDetectedEcuCards(d.dotCls === 'bad' ? 'สายหลุดการเชื่อมต่อ' : 'ยังไม่ได้เชื่อมต่อ', d.dotCls === 'bad' ? 'error' : 'empty');
        const item = getActiveItem();
        if (item && item.kind === 'table' && meState.editBytes) {
          const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
          updateLiveTraceHighlights(item, tblData);
        }
      }
    });

    window.addEventListener('ecu:identity', (e) => {
      const d = e.detail || {};
      const dec = d.ecuIdDecoded || {};
      const lk = d.ecuLookup || { known: false };
      if (dec.valid) {
        const lastT = meState.lastTelemetry || {};
        applyDetectedEcuToReadRom(dec, lk, lastT.voltage, lastT.rpm);
      }
      if ($('meLiveEcuIdentityBadge')) {
        if (dec.valid) {
          $('meLiveEcuIdentityBadge').textContent = lk.known
            ? `${lk.partNumber || lk.ecuCode} • ${lk.model} (${dec.ecmidHex})`
            : `ECMID: ${dec.ecmidHex} (ไม่พบรุ่นในฐานข้อมูล)`;
        } else {
          $('meLiveEcuIdentityBadge').textContent = 'ECMID: —';
        }
      }
    });

    window.addEventListener('ecu:telemetry', (e) => {
      const rawSample = e.detail || null;
      if (!rawSample) return;
      // Ignore simulated samples for regular users; allow ONLY explicit Admin simulation when logged in as Admin
      if (rawSample._isRealHardware === false && !(window.__PND_IS_ADMIN__ && rawSample._isAdminSim)) return;
      const sample = Object.assign({}, rawSample);
      if (window.__PND_WIDEBAND_MANAGER__) {
        const wb = window.__PND_WIDEBAND_MANAGER__.getLiveReading(2500);
        if (wb && Number.isFinite(wb.afr)) {
          sample.afr = wb.afr;
          sample.lambda = wb.lambda;
          sample._afrSource = 'wideband';
        }
      }
      meState.liveConnected = true;
      meState.lastTelemetry = sample;
      updateLiveRibbonUI(sample);
      const tunePaneEl = $('tab-tune');
      if (!tunePaneEl) return;
      const item = getActiveItem();
      if (!item || item.kind !== 'table' || !meState.editBytes) return;
      const tblData = Cuw.readTable(meState.editBytes, item, meState.itemMapByUniqueId);
      const pos = Engine.locateLiveTraceCell(item, tblData, sample, {
        loadAxisOverride: meState.traceAxisOverride || 'auto'
      });
      if (meState.autotuneSession && meState.autotuneSession.active && meState.autotuneSession.tableId === item.id) {
        if (Number.isFinite(Number(sample.afr)) && Number(sample.afr) >= 8 && Number(sample.afr) <= 22) {
          meState.lastAfrSource = 'wideband';
        } else if (Number.isFinite(Number(sample.o2Voltage))) {
          meState.lastAfrSource = 'narrowband';
        }
        const rec = Engine.recordAutotuneSample(meState.autotuneSession, pos, sample);
        if (rec.recorded) {
          updateAutotuneButtonsUI();
          if (meState.aiPanelOpen) renderAiAssistPanel(item, tblData);
          if ((meState.displayMode === 'afr' || meState.displayMode === 'hits') && tunePaneEl.classList.contains('active')) {
            const nowTs = Date.now();
            if (!meState._lastAfrRenderTs || nowTs - meState._lastAfrRenderTs >= 350) {
              meState._lastAfrRenderTs = nowTs;
              render2dTable(item, tblData, Engine.computeTableDiff(meState.compareBytes || meState.origBytes, meState.editBytes, item, meState.itemMapByUniqueId));
            }
          }
        }
      }
      if (!tunePaneEl.classList.contains('active')) return;
      updateLiveTraceHighlights(item, tblData);
      if (!meState.graphCollapsed && meState.graphMode === '3d') {
        render3dSurface(item, tblData);
      }
    });

    window.addEventListener('webkline:status', (e) => {
      const d = e.detail || {};
      meState.liveConnected = Boolean(d.connected);
      if (!d.connected) {
        meState.lastTelemetry = null;
        meState.liveTracePos = null;
        meState.liveTraceTrail = [];
        updateLiveRibbonUI(null);
      }
      const b = $('meWebSerStatusBadge');
      if (b) {
        b.className = `st-pill ${d.connected ? 'st-ok' : (d.state === 'error' ? 'st-bad' : 'st-mute')}`;
        b.textContent = d.detail || (d.connected ? 'เชื่อมต่อ K-Line แล้ว' : 'ยังไม่เชื่อมต่อสาย');
      }
      if ($('meSerLiveBtn')) {
        $('meSerLiveBtn').textContent = d.livePolling ? 'หยุด Live' : 'เริ่ม Live';
      }
    });

    window.addEventListener('tune:loadBuffer', (e) => {
      const d = e.detail || {};
      if (d.bytes && d.bytes.length) {
        loadBinAndMetadata('', d.fileName || 'read_rom.bin', '', d.bytes);
        showToastMsg(`ส่งไฟล์ ${d.fileName || 'ROM'} เข้า Tuning Pro แล้ว`, 'ok');
      }
    });

    // Sync ROM Library from tuneStudio or initial scan
    window.addEventListener('romLibrary:loaded', (e) => {
      if (!e.detail) return;
      meState.libFolder = e.detail.folderPath || '';
      populateLibraryDropdowns(e.detail.binFiles || [], e.detail.xdfFiles || []);
    });

    window.addEventListener('tune:activated', () => {
      renderActiveItem();
    });

    function findPrimaryFuel2dTable() {
      const maps = (meState.allItems || []).filter((it) => it.kind === 'table' && it.rows > 1 && it.cols > 1);
      if (!maps.length) return null;
      const active = getActiveItem();
      if (active && active.kind === 'table' && active.rows > 1 && active.cols > 1) {
        if (/fuel|load|น้ำมัน|tps vs rpm|ve/i.test(active.name || '')) return active;
      }
      return maps.find((t) => /tps vs rpm load|fuel.*main|น้ำมัน.*หลัก|main.*fuel/i.test(t.name || ''))
        || maps.find((t) => /fuel|load|น้ำมัน|tps/i.test(t.name || ''))
        || maps[0];
    }

    function broadcastXdfFuelAxes() {
      const tbl = findPrimaryFuel2dTable();
      if (!tbl || !meState.editBytes || !meState.editBytes.length) return false;
      const tblData = Cuw.readTable(meState.editBytes, tbl, meState.itemMapByUniqueId);
      if (!tblData || !Array.isArray(tblData.yAxis) || !Array.isArray(tblData.xAxis)) return false;
      if (tblData.yAxis.length < 2 || tblData.xAxis.length < 2) return false;
      const yMax = Math.max(...tblData.yAxis.map(Number).filter(Number.isFinite));
      const xMax = Math.max(...tblData.xAxis.map(Number).filter(Number.isFinite));
      const rpmAxis = yMax >= xMax ? tblData.yAxis : tblData.xAxis;
      const tpsAxis = yMax >= xMax ? tblData.xAxis : tblData.yAxis;
      try {
        window.dispatchEvent(new CustomEvent('tune:xdfAxesChanged', {
          detail: {
            tableId: tbl.id,
            tableName: tbl.name,
            rpmAxis: rpmAxis.map(Number),
            tpsAxis: tpsAxis.map(Number)
          }
        }));
        return true;
      } catch (_) {
        return false;
      }
    }

    window.addEventListener('loggrid:requestXdfAxes', () => {
      const ok = broadcastXdfFuelAxes();
      if (!ok) {
        showToastMsg('ยังไม่ได้เปิดไฟล์ .bin + .xdf ในหน้าจูน (กำลังใช้แกนมาตรฐานมอเตอร์ไซค์ 16×12)', 'info');
      }
    });

    window.addEventListener('loggrid:applySuggestions', (ev) => {
      const d = (ev && ev.detail) || {};
      const rawSug = Array.isArray(d.suggestions) ? d.suggestions : [];
      if (!rawSug.length) {
        showToastMsg('ยังไม่มีจุดแนะนำให้ปรับจากตาราง Log 2D', 'warn');
        return;
      }
      if (!meState.editBytes || !meState.editBytes.length || !meState.allItems.length) {
        showToastMsg('กรุณาเปิดไฟล์ .bin + .xdf ในหน้าจูนก่อน จึงจะนำค่าจากตาราง Log 2D มาปรับได้', 'warn');
        return;
      }
      const fuelTbl = findPrimaryFuel2dTable();
      if (!fuelTbl) {
        showToastMsg('ไม่พบตาราง 2D ในไฟล์ .xdf ที่เปิดอยู่', 'warn');
        return;
      }
      meState.selectedItemId = fuelTbl.id;
      meState.rawHexView = false;
      meState.factoryQuickView = false;
      openItemTab(fuelTbl.id);

      const tblData = Cuw.readTable(meState.editBytes, fuelTbl, meState.itemMapByUniqueId);
      const yAxis = Array.isArray(tblData.yAxis) ? tblData.yAxis : [];
      const xAxis = Array.isArray(tblData.xAxis) ? tblData.xAxis : [];
      const nearestIdx = (axis, val) => {
        let best = 0;
        let dist = Infinity;
        for (let i = 0; i < axis.length; i++) {
          const dd = Math.abs(Number(axis[i]) - Number(val));
          if (dd < dist) { dist = dd; best = i; }
        }
        return best;
      };

      // Deduplicate by target (row, col), clamping strictly within +/-5%
      const mappedByCell = new Map();
      rawSug.forEach((s) => {
        const r = yAxis.length === fuelTbl.rows ? nearestIdx(yAxis, s.rpm) : Math.min(fuelTbl.rows - 1, Math.max(0, s.row));
        const c = xAxis.length === fuelTbl.cols ? nearestIdx(xAxis, s.tps) : Math.min(fuelTbl.cols - 1, Math.max(0, s.col));
        const key = `${r},${c}`;
        const pct = Math.max(-5, Math.min(5, Number(s.pctDelta) || 0));
        if (!mappedByCell.has(key) || Math.abs(pct) > Math.abs(mappedByCell.get(key).pctDelta)) {
          mappedByCell.set(key, { row: r, col: c, pctDelta: pct });
        }
      });

      const finalList = Array.from(mappedByCell.values());
      const okConfirm = window.confirm(
        `ยืนยันนำผลจากตาราง Log 2D (เป้า AFR ${d.targetAfr || 13.2}) มาปรับตาราง "${fuelTbl.name}" จำนวน ${finalList.length} ช่อง?\n(จำกัดปลอดภัยไม่เกิน ±5% ต่อครั้ง และกด Ctrl+Z ย้อนกลับได้ทันที)`
      );
      if (!okConfirm) return;

      const res = commitMutation(`ปรับจากตาราง Log 2D (±5%, ${finalList.length} ช่อง)`, (bytes) =>
        Engine.applyAiFuelSuggestions(bytes, fuelTbl, finalList, meState.itemMapByUniqueId, 5)
      );
      if (res && res.ok) {
        showToastMsg(`นำผลจากตาราง Log 2D ปรับตาราง "${fuelTbl.name}" สำเร็จ ${res.updatedCells} ช่อง (กด Ctrl+Z ย้อนกลับได้)`, 'ok');
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    if (IS_DESKTOP && window.ecuAPI.romLibraryScanFolder) {
      const res = await window.ecuAPI.romLibraryScanFolder().catch(() => null);
      if (res && res.ok) {
        meState.libFolder = res.folderPath || '';
        populateLibraryDropdowns(res.binFiles || [], res.xdfFiles || []);
      }
    }

    // Re-render crisp 3D canvas immediately whenever the Tuning tab becomes visible
    const tunePane = $('tab-tune');
    if (tunePane && typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => {
        const isVisible = !tunePane.classList.contains('hidden') && tunePane.offsetParent !== null;
        if (isVisible && meState.editBytes && meState.editBytes.length && meState.allItems.length) {
          requestAnimationFrame(() => renderActiveItem());
        }
      });
      obs.observe(tunePane, { attributes: true, attributeFilter: ['class', 'style'] });
    }
    window.addEventListener('tune:activated', () => {
      if (meState.editBytes && meState.editBytes.length && meState.allItems.length) {
        requestAnimationFrame(() => renderActiveItem());
      }
    });

    updateHeaderAndSaveBar();
    updateAutotuneButtonsUI();
  });
}());
