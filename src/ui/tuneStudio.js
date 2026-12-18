(function () {
  'use strict';

  // Run on BOTH Desktop and Web! Keep Windows-only FTDI D2XX & HondaECU CLI gated to IS_DESKTOP.
  if (!window.ecuAPI) return;
  const IS_DESKTOP = Boolean(window.ecuAPI.isDesktop);
  if (IS_DESKTOP) document.body.classList.add('is-desktop');

  const Rom = window.HondaRom;
  const EcuDb = window.HondaEcuDb;
  const PREFLIGHT_TTL_MS = 120000; // 2 minutes validity for an approved Pre-Flight check

  const fState = {
    libraryFolder: '',
    libraryBins: [],
    extraBins: [],
    flashSearch: '',
    flashVariantFilter: 'all',
    flashRomPath: '',
    flashRomName: '',
    flashRomInfo: null,
    flashRomBytes: null,
    flashRomAnalysis: null,
    flashEngine: 'ftdi', // 'ftdi' | 'hondaecu'
    ftdiDevices: [],
    customDb: {},
    lastLiveProbe: null,
    preFlight: null,
    preFlightAt: 0,
    preFlightForPath: '',
    preFlightForDevice: -1,
    invalidationNote: '',
    flashBusy: false,
    flashLogs: [],
    readRomAbortCtrl: null,
    readRomLastBytes: null,
    readRomLastName: ''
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

  function samePath(a, b) {
    return Boolean(a && b) && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  }

  function appendFlashLog(msg, level = 'info') {
    const stamp = new Date().toLocaleTimeString('th-TH', { hour12: false });
    fState.flashLogs.push(`[${stamp}]${level === 'warn' ? ' [WARN]' : level === 'err' ? ' [ERR]' : ''} ${msg}`);
    if (fState.flashLogs.length > 200) fState.flashLogs.shift();
    const box = $('flashLogBox');
    if (box) {
      box.textContent = fState.flashLogs.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  }

  function getFlashCustomOffset() {
    const inp = $('ftdiChecksumOffsetInput');
    if (!inp) return undefined;
    const raw = inp.value.trim();
    if (!raw || raw.toLowerCase() === 'auto') return undefined;
    const n = /^0x/i.test(raw) ? parseInt(raw, 16) : parseInt(raw, 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }

  function getAllSelectableBins() {
    const out = [];
    const seen = new Set();
    const pushUnique = (item) => {
      if (!item || !item.filePath) return;
      const key = item.filePath.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(item);
    };
    fState.libraryBins.forEach(pushUnique);
    fState.extraBins.forEach(pushUnique);
    return out;
  }

  function upsertExtraBin(meta) {
    if (!meta || !meta.filePath) return;
    const key = meta.filePath.toLowerCase();
    if (fState.libraryBins.some((b) => b.filePath.toLowerCase() === key)) return;
    const idx = fState.extraBins.findIndex((b) => b.filePath.toLowerCase() === key);
    if (idx >= 0) fState.extraBins[idx] = meta;
    else fState.extraBins.unshift(meta);
  }

  function filterBinList(bins, queryText, variantFilter, pinnedPath = '') {
    const q = String(queryText || '').trim().toLowerCase();
    return bins.filter((b) => {
      if (pinnedPath && samePath(b.filePath, pinnedPath)) return true;
      if (variantFilter && variantFilter !== 'all' && b.variant !== variantFilter) return false;
      if (!q) return true;
      const hay = `${b.fileName || ''} ${b.ecuCode || ''} ${b.ecuGroup || ''} ${b.relativePath || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function buildMetaFromBytes(filePath, fileName, dirPath, bytes) {
    const info = Rom.inspectHondaRom(bytes, getFlashCustomOffset());
    const codeInfo = Rom.extractEcuCode(fileName, filePath);
    const variant = Rom.classifyRomVariant(fileName, filePath);
    const analysis = EcuDb ? EcuDb.identifyRomFile(bytes, fileName, filePath, getFlashCustomOffset()) : null;
    return {
      filePath,
      fileName,
      dirPath,
      relativePath: fileName,
      relativeDir: '',
      ecuCode: (analysis && analysis.ecuCode) || codeInfo.ecuCode,
      ecuGroup: (analysis && analysis.ecuGroup) || codeInfo.ecuGroup,
      variant,
      sizeBytes: info.sizeBytes,
      sizeKb: info.sizeKb,
      mcu: info.mcu,
      isStandardSize: info.isStandardSize,
      has5A5ATail: info.has5A5ATail,
      checksumOffsetHex: info.checksumOffsetHex,
      checksumValid: info.checksumValid,
      sum8: info.sum8,
      info,
      analysis
    };
  }

  function getSelectedDeviceIndex() {
    const raw = $('ftdiDeviceSelect') ? $('ftdiDeviceSelect').value : '';
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }

  function loadFlashBufferIntoState(fileName, bytesArrayLike) {
    const bytes = bytesArrayLike instanceof Uint8Array ? bytesArrayLike : new Uint8Array(bytesArrayLike || []);
    if (!bytes.length) return false;
    const meta = buildMetaFromBytes('', fileName || 'tuned_rom.bin', '', bytes);
    fState.flashRomPath = `__memory__:${meta.fileName}`;
    fState.flashRomName = meta.fileName;
    fState.flashRomInfo = meta.info;
    fState.flashRomBytes = bytes;
    fState.flashRomAnalysis = meta.analysis;
    invalidatePreFlight('โหลดไฟล์เข้าสู่หน่วยความจำ — กรุณากดตรวจสอบความพร้อมก่อนอัด');
    updateFlashStatusUI();
    updateHubCardsUI();
    appendFlashLog(`โหลดไฟล์ .bin สำเร็จ: ${meta.fileName} (${meta.sizeKb} KB${meta.ecuCode ? ` • รหัส ${meta.ecuCode}` : ''})`);
    return true;
  }

  function updateHubCardsUI() {
    const fSum = fState.flashRomAnalysis;
    if ($('hubCardFileName')) {
      $('hubCardFileName').textContent = fSum ? `${fState.flashRomName}` : 'ยังไม่ได้เลือกไฟล์ .bin';
    }
    if ($('hubCardFileSize')) {
      $('hubCardFileSize').textContent = fSum ? `${fSum.sizeKb} KB` : '-';
    }
    if ($('hubCardChkOffset')) {
      $('hubCardChkOffset').textContent = fSum ? fSum.inspect.checksumOffsetHex : '-';
    }
    if ($('hubCardCrc32')) {
      $('hubCardCrc32').textContent = fSum ? fSum.crc32Hex : '-';
    }
    if ($('hubCardChkStatus')) {
      $('hubCardChkStatus').textContent = fSum
        ? (fSum.inspect.checksumValid ? 'ถูกต้อง (0x00)' : `Sum=0x${fSum.inspect.sum8.toString(16).toUpperCase().padStart(2, '0')}`)
        : '-';
    }
    const live = (fState.preFlight && fState.preFlight.liveSummary) || null;
    const lp = fState.lastLiveProbe;
    if (live) {
      if ($('hubCardEcmid')) $('hubCardEcmid').textContent = live.ecmidHex || '-';
      if ($('hubCardModel')) $('hubCardModel').textContent = live.model || '-';
      if ($('hubCardPart')) $('hubCardPart').textContent = live.partNumber || '-';
      if ($('hubCardVoltRpm')) $('hubCardVoltRpm').textContent = `${live.voltage != null ? `${live.voltage}V` : '-'} / ${live.rpm != null ? `${live.rpm} RPM` : '-'}`;
    } else if (lp) {
      const dec = lp.ecuIdDecoded || {};
      const lk = dec.valid && EcuDb ? EcuDb.lookupEcmid(dec.ecmidCompact, fState.customDb) : { known: false };
      if ($('hubCardEcmid')) $('hubCardEcmid').textContent = dec.valid ? dec.ecmidHex : '-';
      if ($('hubCardModel')) $('hubCardModel').textContent = lk.known ? lk.model : (dec.valid ? 'ยังไม่รู้จักรุ่น' : '-');
      if ($('hubCardPart')) $('hubCardPart').textContent = lk.known ? lk.partNumber : '-';
      if ($('hubCardVoltRpm')) $('hubCardVoltRpm').textContent = `${lp.voltage != null ? `${lp.voltage}V` : '-'} / ${lp.rpm != null ? `${lp.rpm} RPM` : '-'}`;
    }
  }

  function isFixChecksumEnabled() {
    if (fState.flashEngine === 'hondaecu') {
      return Boolean($('hondaEcuFixChkCheckbox') && $('hondaEcuFixChkCheckbox').checked);
    }
    return Boolean($('ftdiFixChkCheckbox') && $('ftdiFixChkCheckbox').checked);
  }

  function isPreFlightFreshAndReady() {
    if (!fState.preFlight || !fState.preFlight.canFlash) return false;
    if (!fState.flashRomPath || !samePath(fState.preFlightForPath, fState.flashRomPath)) return false;
    if (Number(fState.preFlightForDevice) !== getSelectedDeviceIndex()) return false;
    if (!fState.preFlightAt || Date.now() - fState.preFlightAt >= PREFLIGHT_TTL_MS) return false;
    return true;
  }

  function invalidatePreFlight(reason = '') {
    fState.preFlightAt = 0;
    fState.preFlightForPath = '';
    fState.preFlightForDevice = -1;
    fState.invalidationNote = reason || '';
    if (EcuDb) {
      fState.preFlight = EcuDb.evaluatePreFlashSafety({
        liveProbe: null,
        romAnalysis: fState.flashRomAnalysis,
        romBytes: fState.flashRomBytes,
        customDb: fState.customDb,
        options: { fixChecksum: isFixChecksumEnabled() }
      });
    } else {
      fState.preFlight = null;
    }
    renderPreFlightDashboard();
    updateFlashButtonLock();
    updateHubCardsUI();
  }

  function formatMmSs(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function updateFlashButtonLock() {
    const dryRun = $('ftdiDryRunCheckbox') ? $('ftdiDryRunCheckbox').checked : true;
    const ready = isPreFlightFreshAndReady();
    const verdict = fState.preFlight ? fState.preFlight.verdict : 'PENDING';
    const hasFile = Boolean(fState.flashRomPath);
    const hasDevice = fState.ftdiDevices.length > 0;

    const flashBtn = $('flashFtdiBtn');
    if (flashBtn) {
      if (fState.flashBusy) {
        flashBtn.disabled = true;
      } else if (dryRun) {
        flashBtn.disabled = !hasFile;
        flashBtn.textContent = hasFile ? 'ทดลองจำลองก่อนอัด (Dry-Run)' : 'เลือกไฟล์ .bin ก่อนทดสอบ Dry-Run';
      } else if (ready) {
        flashBtn.disabled = false;
        flashBtn.textContent = 'เริ่มอัดไฟล์จริงเข้ากล่อง (Flash)';
      } else {
        flashBtn.disabled = true;
        flashBtn.textContent = verdict === 'BLOCKED'
          ? 'ห้ามอัด — รหัสกล่อง/เงื่อนไขไม่ผ่าน!'
          : (!hasFile
            ? 'ล็อก — กรุณาเลือกไฟล์ .bin ก่อน'
            : (!hasDevice
              ? 'ล็อก — ไม่พบสาย FTDI'
              : 'ล็อก — กดตรวจสอบความพร้อมก่อนอัด'));
      }
    }

    const cliBtn = $('runHondaEcuBtn');
    if (cliBtn) {
      const action = $('hondaEcuActionSelect') ? $('hondaEcuActionSelect').value : 'validate_checksum';
      const hasTool = Boolean($('hondaEcuPathInput') && $('hondaEcuPathInput').value.trim());
      if (fState.flashBusy) {
        cliBtn.disabled = true;
      } else if (action === 'write') {
        if (ready && hasTool) {
          cliBtn.disabled = false;
          cliBtn.textContent = 'สั่งอัดไฟล์ผ่าน HondaECU (write)';
        } else {
          cliBtn.disabled = true;
          cliBtn.textContent = !hasTool
            ? 'ล็อก — เลือกไฟล์ HondaECU ก่อน'
            : (verdict === 'BLOCKED'
              ? 'ห้ามอัด — รหัสกล่อง/เงื่อนไขไม่ผ่าน!'
              : 'ล็อก HondaECU write — ต้องผ่าน Pre-Flight ก่อน');
        }
      } else if (action === 'read') {
        cliBtn.disabled = !hasTool;
        cliBtn.textContent = 'ดูดไฟล์สำรองจากกล่อง (read)';
      } else {
        cliBtn.disabled = !hasTool || !hasFile;
        cliBtn.textContent = action === 'recover' ? 'กู้กล่องหลับ (recover)' : 'สั่งทำงานผ่าน HondaECU';
      }
    }
  }

  function renderRegisteredEcmids() {
    const listEl = $('registeredEcmidList');
    const countEl = $('registeredEcmidCount');
    const entries = Object.values(fState.customDb || {});
    if (countEl) countEl.textContent = String(entries.length);
    if (!listEl) return;

    if (!entries.length) {
      listEl.innerHTML = '<div class="muted" style="font-size:12px;">ยังไม่มีกล่องที่ลงทะเบียนเพิ่มเอง</div>';
      return;
    }

    listEl.innerHTML = entries.map((e) => (
      `<div class="pf-registered-item">` +
        `<div>` +
          `<strong class="mono">${escapeHtml(e.ecmidHex || e.ecmidCompact)}</strong> → ` +
          `<b>${escapeHtml(e.partNumber || e.ecuCode)}</b> ` +
          `<span class="muted">(${escapeHtml(e.model || '-')}${e.expectedRomKb ? ` • ${e.expectedRomKb} KB` : ''})</span>` +
        `</div>` +
        `<button type="button" class="btn sm danger" data-remove-ecmid="${escapeHtml(e.ecmidCompact)}">ลบ</button>` +
      `</div>`
    )).join('');

    listEl.querySelectorAll('[data-remove-ecmid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.removeEcmid;
        if (!key) return;
        const res = await window.ecuAPI.ecuDbRemove(key);
        if (res && res.ok) {
          fState.customDb = res.customDb || {};
          renderRegisteredEcmids();
          invalidatePreFlight('ลบรายการลงทะเบียนกล่อง — กรุณาตรวจสอบความพร้อมใหม่');
          try { window.dispatchEvent(new CustomEvent('ecuDb:updated')); } catch (_) {}
        }
      });
    });
  }

  function renderPreFlightDashboard() {
    const banner = $('preFlightBanner');
    const badgeEl = $('preFlightVerdictBadge');
    const titleEl = $('preFlightVerdictTitle');
    const descEl = $('preFlightVerdictDesc');
    const expiryEl = $('preFlightExpiry');
    const matchEl = $('pfMatchBadge');
    const bindBox = $('bindEcmidBox');
    const list = $('flashSafetyChecklist');

    const evalObj = fState.preFlight || (EcuDb ? EcuDb.evaluatePreFlashSafety({
      liveProbe: null,
      romAnalysis: fState.flashRomAnalysis,
      romBytes: fState.flashRomBytes,
      customDb: fState.customDb,
      options: { fixChecksum: isFixChecksumEnabled() }
    }) : null);

    const freshReady = isPreFlightFreshAndReady();
    const verdict = freshReady ? 'READY' : (evalObj && evalObj.verdict === 'BLOCKED' ? 'BLOCKED' : 'PENDING');

    if (banner) {
      banner.classList.remove('verdict-ready', 'verdict-blocked', 'verdict-pending');
      banner.classList.add(verdict === 'READY' ? 'verdict-ready' : (verdict === 'BLOCKED' ? 'verdict-blocked' : 'verdict-pending'));
    }

    if (badgeEl && titleEl && descEl) {
      if (verdict === 'READY') {
        badgeEl.textContent = 'พร้อมอัด 100%';
        titleEl.textContent = `ยืนยันกล่องตรงรุ่น: ${evalObj.liveSummary.model} (${evalObj.liveSummary.partNumber})`;
        descEl.textContent = 'ผ่านเกณฑ์ความปลอดภัยครบทั้ง 7 ข้อ — ปลดล็อกปุ่มอัดไฟล์จริงแล้ว';
      } else if (verdict === 'BLOCKED') {
        badgeEl.textContent = 'ห้ามอัดเด็ดขาด!';
        titleEl.textContent = (evalObj && evalObj.matchStatus === 'MISMATCH')
          ? 'รหัสกล่องไม่ตรงกับไฟล์ .bin — ระบบล็อกป้องกันกล่องดับ!'
          : (evalObj && evalObj.needsRegistration
            ? 'พบกล่องรุ่นใหม่ที่ยังไม่ได้ลงทะเบียน ECMID'
            : 'ตรวจพบเงื่อนไขไม่ปลอดภัย — ล็อกการอัดไฟล์!');
        descEl.textContent = (evalObj && evalObj.blockingReasons.length)
          ? evalObj.blockingReasons.join(' • ')
          : 'กรุณาแก้ไขจุดที่ติดแดงแล้วกดตรวจสอบความพร้อมใหม่';
      } else {
        badgeEl.textContent = 'รอตรวจสอบ';
        titleEl.textContent = 'กรุณากดตรวจสอบความพร้อมก่อนอัดไฟล์ (Pre-Flight Check)';
        descEl.textContent = fState.invalidationNote || 'ระบบจะตรวจ ECMID จริงจากกล่อง, รหัสพาร์ท, รุ่นรถ, ขนาด Flash, แบต >= 12.2V และเครื่องยนต์ดับสนิท (RPM = 0) ก่อนปลดล็อก';
      }
    }

    if (expiryEl) {
      if (freshReady) {
        const left = PREFLIGHT_TTL_MS - (Date.now() - fState.preFlightAt);
        expiryEl.textContent = `อนุมัติเหลือ ${formatMmSs(left)}`;
        expiryEl.classList.remove('hidden');
      } else {
        expiryEl.classList.add('hidden');
      }
    }

    // Live ECU side (use evalObj.liveSummary or fallback to lastLiveProbe summary)
    let live = evalObj && evalObj.liveSummary;
    if (!live && fState.lastLiveProbe && EcuDb) {
      const p = fState.lastLiveProbe;
      const dec = p.ecuIdDecoded || {};
      const lk = dec.valid ? EcuDb.lookupEcmid(dec.ecmidCompact, fState.customDb) : { known: false };
      live = {
        ecuResponded: p.ecuResponded,
        ecmidHex: dec.valid ? dec.ecmidHex : '-',
        partNumber: lk.known ? (lk.partNumber || lk.ecuCode) : (dec.valid ? 'ยังไม่ลงทะเบียน' : '-'),
        vendor: lk.known ? (lk.vendor || '-') : '-',
        model: lk.known ? (lk.model || '-') : (dec.valid ? 'ยังไม่รู้จักรุ่นรถ (กดลงทะเบียนด้านล่าง)' : 'รอตรวจสอบ'),
        voltage: p.voltage,
        rpm: p.rpm,
        pingOkCount: p.pingOkCount,
        pingTotal: p.pingTotal
      };
    }

    if (live) {
      if ($('pfLiveModel')) $('pfLiveModel').textContent = live.model || '-';
      if ($('pfLivePart')) $('pfLivePart').textContent = live.partNumber || '-';
      if ($('pfLiveVendor')) $('pfLiveVendor').textContent = live.vendor || '-';
      if ($('pfLiveEcmid')) $('pfLiveEcmid').textContent = live.ecmidHex || '-';
      if ($('pfLiveTelemetry')) {
        const vTxt = live.voltage != null ? `${live.voltage}V` : '-';
        const rTxt = live.rpm != null ? `${live.rpm} RPM` : '-';
        $('pfLiveTelemetry').textContent = `แบต: ${vTxt} • รอบ: ${rTxt} • Ping: ${live.pingOkCount || 0}/${live.pingTotal || 3}`;
      }
    } else {
      if ($('pfLiveModel')) $('pfLiveModel').textContent = 'รอตรวจสอบกล่องจากสาย FTDI...';
      if ($('pfLivePart')) $('pfLivePart').textContent = '-';
      if ($('pfLiveVendor')) $('pfLiveVendor').textContent = '-';
      if ($('pfLiveEcmid')) $('pfLiveEcmid').textContent = '-';
      if ($('pfLiveTelemetry')) $('pfLiveTelemetry').textContent = 'แบต: - • รอบ: - • Ping: -/3';
    }

    // Target BIN file side
    const fSum = (evalObj && evalObj.fileSummary) || (fState.flashRomAnalysis ? {
      model: fState.flashRomAnalysis.model || 'ไม่ระบุรุ่นในชื่อไฟล์',
      partNumber: fState.flashRomAnalysis.partNumber || '-',
      vendor: fState.flashRomAnalysis.vendor || 'ไม่ทราบค่าย',
      sizeKb: fState.flashRomAnalysis.sizeKb,
      crc32Hex: fState.flashRomAnalysis.crc32Hex,
      checksumOffsetHex: fState.flashRomAnalysis.inspect.checksumOffsetHex,
      checksumValid: fState.flashRomAnalysis.inspect.checksumValid,
      sum8: fState.flashRomAnalysis.inspect.sum8
    } : null);

    if (fSum) {
      if ($('pfFileModel')) $('pfFileModel').textContent = fSum.model || 'ไม่ระบุรุ่นในชื่อไฟล์';
      if ($('pfFilePart')) $('pfFilePart').textContent = fSum.partNumber || '-';
      if ($('pfFileVendor')) $('pfFileVendor').textContent = fSum.vendor || '-';
      if ($('pfFileSize')) $('pfFileSize').textContent = `${fSum.sizeKb} KB • CRC32 ${fSum.crc32Hex}`;
      if ($('pfFileChk')) {
        $('pfFileChk').textContent = fSum.checksumValid
          ? `Checksum 8-bit 0x00 (${fSum.checksumOffsetHex})`
          : `8-bit Sum 0x${(fSum.sum8 || 0).toString(16).toUpperCase().padStart(2, '0')} (${fSum.checksumOffsetHex})`;
      }
    } else {
      if ($('pfFileModel')) $('pfFileModel').textContent = 'ยังไม่ได้เลือกไฟล์ .bin';
      if ($('pfFilePart')) $('pfFilePart').textContent = '-';
      if ($('pfFileVendor')) $('pfFileVendor').textContent = '-';
      if ($('pfFileSize')) $('pfFileSize').textContent = '-';
      if ($('pfFileChk')) $('pfFileChk').textContent = 'Checksum: -';
    }

    // Center Match Badge
    if (matchEl) {
      matchEl.classList.remove('status-matched', 'status-blocked', 'status-unknown');
      const ms = evalObj ? evalObj.matchStatus : 'PENDING';
      if (freshReady && ms === 'MATCHED') {
        matchEl.textContent = 'ตรงกัน 100%';
        matchEl.classList.add('status-matched');
      } else if (ms === 'UNKNOWN_ECU') {
        matchEl.textContent = 'ยังไม่รู้จัก ECMID';
        matchEl.classList.add('status-unknown');
      } else if (verdict === 'BLOCKED' || ms === 'MISMATCH' || ms === 'NO_ECUID') {
        matchEl.textContent = ms === 'MISMATCH' ? 'ไม่ตรงกัน — ห้ามอัด!' : 'ไม่ผ่านเกณฑ์ — ห้ามอัด!';
        matchEl.classList.add('status-blocked');
      } else {
        matchEl.textContent = 'รอเทียบ';
      }
    }

    // Unknown ECMID Registration Drawer
    if (bindBox) {
      const unknownEcmid = evalObj && evalObj.needsRegistration && evalObj.liveSummary && evalObj.liveSummary.ecmidHex !== '-'
        ? evalObj.liveSummary.ecmidHex
        : '';
      if (unknownEcmid) {
        bindBox.classList.remove('hidden');
        if ($('bindEcmidValue')) $('bindEcmidValue').textContent = unknownEcmid;
      } else {
        bindBox.classList.add('hidden');
      }
    }

    // 7-Point Safety Checklist Grid
    if (list && evalObj && Array.isArray(evalObj.checks)) {
      list.innerHTML = evalObj.checks.map((c) => {
        const cls = c.status === 'pass'
          ? 'ok'
          : (c.status === 'fail' ? 'bad' : (c.status === 'warn' ? 'warn' : 'mute-st'));
        const badgeText = c.status === 'pass'
          ? 'ผ่าน'
          : (c.status === 'fail' ? 'ห้ามอัด' : (c.status === 'warn' ? 'เตือน' : 'รอตรวจ'));
        return `<div class="chip" title="${escapeHtml(c.detail)}"><span><b>${escapeHtml(c.title)}</b><br><small class="muted">${escapeHtml(c.detail)}</small></span><b class="${cls}">${badgeText}</b></div>`;
      }).join('');
    }
  }

  function updateSafetyChecklist() {
    renderPreFlightDashboard();
    updateFlashButtonLock();
    updateHubCardsUI();
  }

  function updateFlashStatusUI() {
    const flashRomEl = $('flashRomStatus');
    const sel = $('flashFileSelect');
    const chkInp = $('ftdiChecksumOffsetInput');

    if (sel) {
      const allBins = getAllSelectableBins();
      const filteredBins = filterBinList(allBins, fState.flashSearch, fState.flashVariantFilter, fState.flashRomPath);
      const cur = fState.flashRomPath || '';
      const grouped = new Map();
      filteredBins.forEach((b) => {
        const g = b.ecuGroup || 'ทั่วไป (ไม่ระบุรหัสกล่อง)';
        if (!grouped.has(g)) grouped.set(g, []);
        grouped.get(g).push(b);
      });

      const opts = ['<option value="">-- เลือกไฟล์ .bin ที่จะอัดลงกล่อง --</option>'];
      grouped.forEach((items, groupName) => {
        opts.push(`<optgroup label="รหัสกล่อง: ${escapeHtml(groupName)}">`);
        items.forEach((b) => {
          const chkText = b.checksumValid ? 'Checksum OK' : `Sum 0x${(b.sum8 || 0).toString(16).toUpperCase().padStart(2, '0')}`;
          const varTag = b.variant === 'stock' ? '[Stock]' : (b.variant === 'modified' ? '[Modified]' : '[ROM]');
          const selectedAttr = samePath(b.filePath, cur) ? ' selected' : '';
          opts.push(`<option value="${escapeHtml(b.filePath)}"${selectedAttr}>${varTag} ${escapeHtml(b.fileName)} (${b.sizeKb} KB • ${chkText})</option>`);
        });
        opts.push('</optgroup>');
      });
      sel.innerHTML = opts.join('');
    }

    if (!fState.flashRomPath || !fState.flashRomInfo) {
      if (flashRomEl) {
        flashRomEl.textContent = 'ยังไม่ได้เลือกไฟล์ .bin ที่จะอัดลงกล่อง — เลือกจากรายการด้านล่างหรือเปิดจากเครื่อง';
      }
      updateSafetyChecklist();
      return;
    }

    const info = fState.flashRomInfo;
    if (chkInp && (!chkInp.value.trim() || chkInp.dataset.auto === '1')) {
      chkInp.value = info.checksumOffsetHex;
      chkInp.dataset.auto = '1';
    }

    const chkBadge = info.checksumValid
      ? `<span class="ok">Checksum ถูกต้อง (0x00)</span>`
      : `<span class="wn">Checksum 0x${info.sum8.toString(16).toUpperCase().padStart(2, '0')} (ส่งตรงตามไฟล์เดิม เว้นแต่ติ๊กแก้)</span>`;

    if (flashRomEl) {
      flashRomEl.innerHTML =
        `ไฟล์พร้อมอัด: <b>${escapeHtml(fState.flashRomName)}</b> (${info.sizeKb} KB • ${escapeHtml(info.mcu)}) • Offset ${info.checksumOffsetHex} • ${chkBadge}<br>` +
        `<span style="font-size:11.5px;">ที่อยู่ไฟล์จริง: ${escapeHtml(fState.flashRomPath)}</span>`;
    }

    if ($('hondaEcuChkOffsetInput')) $('hondaEcuChkOffsetInput').value = info.checksumOffsetHex;
    if ($('hondaEcuRomKbInput')) $('hondaEcuRomKbInput').value = String(Math.round(info.sizeBytes / 1024));
    updateSafetyChecklist();
  }

  async function selectFlashFileByPath(filePath) {
    if (!filePath) {
      fState.flashRomPath = '';
      fState.flashRomName = '';
      fState.flashRomInfo = null;
      fState.flashRomBytes = null;
      fState.flashRomAnalysis = null;
      invalidatePreFlight('');
      updateFlashStatusUI();
      return false;
    }
    const res = await window.ecuAPI.romLibraryReadFile({ filePath });
    if (!res || !res.ok) {
      appendFlashLog((res && res.error) || 'ไม่พบไฟล์ .bin ที่เลือกบนดิสก์', 'err');
      updateFlashStatusUI();
      return false;
    }
    const bytes = new Uint8Array(res.bytes || []);
    if ($('ftdiChecksumOffsetInput')) $('ftdiChecksumOffsetInput').dataset.auto = '1';
    const meta = buildMetaFromBytes(res.filePath, res.fileName, res.dirPath, bytes);
    fState.flashRomPath = res.filePath;
    fState.flashRomName = res.fileName;
    fState.flashRomInfo = meta.info;
    fState.flashRomBytes = bytes;
    fState.flashRomAnalysis = meta.analysis;
    upsertExtraBin(meta);
    invalidatePreFlight('เปลี่ยนไฟล์ .bin ใหม่ — กรุณากดตรวจสอบความพร้อมก่อนอัด');
    updateFlashStatusUI();
    appendFlashLog(`เลือกไฟล์สำหรับอัดลงกล่อง: ${res.fileName} (${meta.sizeKb} KB${meta.ecuCode ? ` • รหัส ${meta.ecuCode}` : ''})`);
    return true;
  }

  async function scanRomLibrary(folderPath) {
    const res = await window.ecuAPI.romLibraryScanFolder(folderPath || undefined);
    if (!res || !res.ok) {
      if (res && res.error) appendFlashLog(res.error, 'warn');
      return res;
    }
    fState.libraryFolder = res.folderPath || '';
    fState.libraryBins = Array.isArray(res.binFiles) ? res.binFiles : [];
    if (fState.libraryFolder) {
      const libKeys = new Set(fState.libraryBins.map((b) => b.filePath.toLowerCase()));
      fState.extraBins = fState.extraBins.filter((b) => !libKeys.has(b.filePath.toLowerCase()));
    }
    updateFlashStatusUI();
    try {
      window.dispatchEvent(new CustomEvent('romLibrary:loaded', {
        detail: {
          folderPath: res.folderPath,
          binFiles: res.binFiles || [],
          xdfFiles: res.xdfFiles || []
        }
      }));
    } catch (_) {}
    return res;
  }

  async function pickRomFolder() {
    const res = await window.ecuAPI.romLibraryPickFolder();
    if (!res || res.canceled) return;
    if (!res.ok) {
      window.alert(res.error || 'เปิดโฟลเดอร์คลังไฟล์ไม่สำเร็จ');
      return;
    }
    fState.libraryFolder = res.folderPath || '';
    fState.libraryBins = Array.isArray(res.binFiles) ? res.binFiles : [];
    const libKeys = new Set(fState.libraryBins.map((b) => b.filePath.toLowerCase()));
    fState.extraBins = fState.extraBins.filter((b) => !libKeys.has(b.filePath.toLowerCase()));
    updateFlashStatusUI();
    try {
      window.dispatchEvent(new CustomEvent('romLibrary:loaded', {
        detail: {
          folderPath: res.folderPath,
          binFiles: res.binFiles || [],
          xdfFiles: res.xdfFiles || []
        }
      }));
    } catch (_) {}
    appendFlashLog(`โหลดคลังไฟล์ .bin: ${fState.libraryFolder} (พบ ${fState.libraryBins.length} ไฟล์)`);
  }

  async function browseFlashBinDialog() {
    const res = await window.ecuAPI.openFile({
      title: 'เลือกไฟล์ .bin ที่จะอัดลงกล่อง',
      filters: [{ name: 'ECU Binary (.bin)', extensions: ['bin', 'rom', '*'] }]
    });
    if (!res || res.canceled) return;
    const bytes = new Uint8Array(res.bytes || []);
    if ($('ftdiChecksumOffsetInput')) $('ftdiChecksumOffsetInput').dataset.auto = '1';
    const meta = buildMetaFromBytes(res.filePath, res.fileName, res.dirPath, bytes);
    fState.flashRomPath = res.filePath;
    fState.flashRomName = res.fileName;
    fState.flashRomInfo = meta.info;
    fState.flashRomBytes = bytes;
    fState.flashRomAnalysis = meta.analysis;
    upsertExtraBin(meta);
    invalidatePreFlight('เปลี่ยนไฟล์ .bin ใหม่ — กรุณากดตรวจสอบความพร้อมก่อนอัด');
    updateFlashStatusUI();
    appendFlashLog(`เลือกไฟล์สำหรับอัดลงกล่อง: ${res.fileName} (${meta.sizeKb} KB${meta.ecuCode ? ` • รหัส ${meta.ecuCode}` : ''})`);
  }

  // ---------- FTDI D2XX & HondaECU Flasher ----------
  function setFlashEngine(eng) {
    fState.flashEngine = eng === 'hondaecu' ? 'hondaecu' : 'ftdi';
    if ($('flashEngineFtdi')) $('flashEngineFtdi').classList.toggle('active', fState.flashEngine === 'ftdi');
    if ($('flashEngineCli')) $('flashEngineCli').classList.toggle('active', fState.flashEngine === 'hondaecu');
    if ($('ftdiPanel')) $('ftdiPanel').classList.toggle('hidden', fState.flashEngine !== 'ftdi');
    if ($('hondaEcuPanel')) $('hondaEcuPanel').classList.toggle('hidden', fState.flashEngine !== 'hondaecu');
    updateSafetyChecklist();
  }

  function setProgress(pct, msg) {
    if (typeof pct === 'number' && $('flashProgressFill')) {
      const clamped = Math.max(0, Math.min(100, pct));
      $('flashProgressFill').style.width = `${clamped}%`;
      if ($('flashProgressPct')) $('flashProgressPct').textContent = `${clamped}%`;
    }
    if (msg && $('flashProgressText')) $('flashProgressText').textContent = msg;
  }

  async function scanFtdi() {
    const sel = $('ftdiDeviceSelect');
    const infoEl = $('ftdiDriverStatus');
    if (infoEl) infoEl.textContent = 'กำลังสแกน ftd2xx.dll...';
    const res = await window.ecuAPI.ftdiDiscover();
    fState.ftdiDevices = res.devices || [];

    if (!res.dllLoaded) {
      if (infoEl) infoEl.textContent = res.error || 'ไม่พบ ftd2xx.dll';
      if (sel) sel.innerHTML = '<option value="">ไม่พบไดรเวอร์ FTDI D2XX (ftd2xx.dll)</option>';
    } else if (!fState.ftdiDevices.length) {
      if (infoEl) infoEl.textContent = 'โหลด ftd2xx.dll สำเร็จ — เสียบสาย FTDI แล้วกดสแกนใหม่';
      if (sel) sel.innerHTML = '<option value="0">ไม่พบอุปกรณ์ FTDI เสียบอยู่</option>';
    } else {
      if (infoEl) infoEl.textContent = `พบสาย FTDI D2XX ${fState.ftdiDevices.length} ชิ้นพร้อมใช้งาน`;
      if (sel) {
        sel.innerHTML = fState.ftdiDevices.map((d) => (
          `<option value="${d.index}">[${d.index}] ${escapeHtml(d.description)} (S/N: ${escapeHtml(d.serialNumber)})</option>`
        )).join('');
      }
      appendFlashLog(`สแกนพบสาย FTDI: ${fState.ftdiDevices.map((d) => d.description).join(', ')}`);
    }
    updateSafetyChecklist();
  }

  async function probeFtdi() {
    if (fState.flashBusy) return;
    fState.flashBusy = true;
    updateFlashButtonLock();
    const idx = getSelectedDeviceIndex();
    setProgress(15, 'กำลังปลุกสาย FTDI และอ่านค่าจากกล่อง (Read-Only)...');
    appendFlashLog(`เริ่มเช็กสาย FTDI Device #${idx}...`);
    try {
      const res = await window.ecuAPI.ftdiProbe({ deviceIndex: idx });
      if (res && res.liveProbe) {
        fState.lastLiveProbe = res.liveProbe;
      }
      setProgress(res.ok ? 100 : 0, res.message || res.error || 'เสร็จสิ้น');
      appendFlashLog(res.message || res.error || 'จบการทดสอบ', res.ok ? 'info' : 'warn');
      renderPreFlightDashboard();
    } finally {
      fState.flashBusy = false;
      updateFlashButtonLock();
    }
  }

  async function runPreFlightCheck() {
    if (fState.flashBusy) return;
    if (!fState.flashRomPath) {
      appendFlashLog('กรุณาเลือกไฟล์ .bin ที่จะอัดก่อนกดตรวจสอบความพร้อม (Pre-Flight Check)', 'warn');
      renderPreFlightDashboard();
      updateFlashButtonLock();
      return;
    }

    fState.flashBusy = true;
    updateFlashButtonLock();
    const idx = getSelectedDeviceIndex();
    const fixChecksum = isFixChecksumEnabled();
    setProgress(10, 'กำลังรัน Pre-Flight Check ตรวจ ECMID จริงจากกล่อง + แบตเตอรี่ + รอบเครื่อง...');
    appendFlashLog(`เริ่ม Pre-Flight Check (Device #${idx} • ไฟล์ ${fState.flashRomName})...`);

    try {
      const res = await window.ecuAPI.ftdiPreFlight({
        deviceIndex: idx,
        romPath: fState.flashRomPath,
        romName: fState.flashRomName,
        checksumOffset: getFlashCustomOffset(),
        fixChecksum
      });

      if (res && res.liveProbe) {
        fState.lastLiveProbe = res.liveProbe;
      }
      if (res && res.evaluation) {
        fState.preFlight = res.evaluation;
        fState.invalidationNote = '';
        if (res.evaluation.canFlash) {
          fState.preFlightAt = Date.now();
          fState.preFlightForPath = fState.flashRomPath;
          fState.preFlightForDevice = idx;
          setProgress(100, `Pre-Flight ผ่าน 100% — พร้อมอัดเข้า ${res.evaluation.liveSummary.model}`);
          appendFlashLog(`Pre-Flight PASS 100%: ปลดล็อกปุ่มอัดไฟล์จริงแล้ว (มีผล 2 นาที)`, 'info');
        } else {
          fState.preFlightAt = 0;
          fState.preFlightForPath = '';
          fState.preFlightForDevice = -1;
          setProgress(0, res.error || 'Pre-Flight ไม่ผ่าน — ล็อกปุ่มอัดไฟล์');
          appendFlashLog(`Pre-Flight BLOCKED: ${res.error || 'ไม่ผ่านเกณฑ์ความปลอดภัย'}`, 'err');
        }
      } else {
        fState.preFlightAt = 0;
        setProgress(0, (res && res.error) || 'ตรวจสอบไม่สำเร็จ');
        appendFlashLog((res && res.error) || 'ตรวจสอบ Pre-Flight ไม่สำเร็จ', 'err');
      }
    } finally {
      fState.flashBusy = false;
      renderPreFlightDashboard();
      updateFlashButtonLock();
    }
  }

  async function saveBindEcmid() {
    const ecmidText = $('bindEcmidValue') ? $('bindEcmidValue').textContent.trim() : '';
    const partNumber = $('bindPartNumberInput') ? $('bindPartNumberInput').value.trim() : '';
    const model = $('bindModelInput') ? $('bindModelInput').value.trim() : '';
    const romKbRaw = $('bindRomKbSelect') ? $('bindRomKbSelect').value : '';
    const expectedRomKb = romKbRaw ? Number(romKbRaw) : null;

    const res = await window.ecuAPI.ecuDbRegister({
      ecmidHex: ecmidText,
      partNumber,
      model,
      expectedRomKb
    });

    if (!res || !res.ok) {
      window.alert((res && res.error) || 'ลงทะเบียนกล่องไม่สำเร็จ');
      return;
    }

    fState.customDb = res.customDb || {};
    renderRegisteredEcmids();
    try { window.dispatchEvent(new CustomEvent('ecuDb:updated')); } catch (_) {}
    appendFlashLog(`ลงทะเบียนกล่องสำเร็จ: ECMID ${res.entry.ecmidHex} -> ${res.entry.partNumber} (${res.entry.model})`);

    // Refresh preview against lastLiveProbe and prompt user to click Pre-Flight to unlock cleanly
    if (EcuDb && fState.lastLiveProbe) {
      fState.preFlight = EcuDb.evaluatePreFlashSafety({
        liveProbe: fState.lastLiveProbe,
        romAnalysis: fState.flashRomAnalysis,
        romBytes: fState.flashRomBytes,
        customDb: fState.customDb,
        options: { fixChecksum: isFixChecksumEnabled() }
      });
    }
    fState.preFlightAt = 0;
    fState.invalidationNote = 'ลงทะเบียนกล่องใหม่แล้ว — กด "ตรวจสอบความพร้อมก่อนอัด" อีกครั้งเพื่อยืนยันปลดล็อก';
    renderPreFlightDashboard();
    updateFlashButtonLock();
    updateHubCardsUI();
  }

  async function startFtdiFlash() {
    if (fState.flashBusy) return;
    if (!fState.flashRomPath) {
      appendFlashLog('ยังไม่ได้เลือกไฟล์ .bin บนดิสก์ — กรุณาเลือกไฟล์จากรายการด้านบนหรือเปิดจากเครื่องก่อน', 'warn');
      return;
    }
    const dryRun = $('ftdiDryRunCheckbox') ? $('ftdiDryRunCheckbox').checked : true;
    const fixChecksum = Boolean($('ftdiFixChkCheckbox') && $('ftdiFixChkCheckbox').checked);

    if (!dryRun) {
      if (!isPreFlightFreshAndReady()) {
        appendFlashLog('กรุณากด "ตรวจสอบความพร้อมก่อนอัด (Pre-Flight Check)" ให้ผ่านสีเขียวก่อนอัดไฟล์จริง!', 'err');
        updateFlashButtonLock();
        return;
      }
      const live = fState.preFlight.liveSummary || {};
      const fSum = fState.preFlight.fileSummary || {};
      const ok = window.confirm(
        `ยืนยันอัดไฟล์เข้ากล่อง ECU จริง (Anti-Brick Verified 100%)\n\n` +
        `• รถที่ต่ออยู่: ${live.model || '-'} (${live.partNumber || '-'})\n` +
        `• ECMID กล่องจริง: ${live.ecmidHex || '-'}\n` +
        `• แบตเตอรี่ / รอบ: ${live.voltage || '-'}V / ${live.rpm != null ? live.rpm : '-'} RPM\n` +
        `• ไฟล์ .bin: ${fState.flashRomName} (${fSum.sizeKb || '-'} KB • CRC32: ${fSum.crc32Hex || '-'})\n` +
        `• Checksum: ${fixChecksum ? 'ปรับแก้ 8-bit อัตโนมัติ' : 'ส่งตรงตามไฟล์บนดิสก์ 100%'}\n\n` +
        `ห้ามปิดสวิตช์กุญแจหรือดึงสาย USB ระหว่างเขียน! ต้องการเริ่มอัดไฟล์ตอนนี้หรือไม่?`
      );
      if (!ok) return;
    }

    fState.flashBusy = true;
    updateFlashButtonLock();
    setProgress(5, dryRun ? 'กำลังจำลองตรวจสอบ (Dry-Run)...' : 'กำลังเตรียมอัดไฟล์จริงผ่าน FTDI...');
    try {
      const res = await window.ecuAPI.ftdiFlash({
        deviceIndex: getSelectedDeviceIndex(),
        romPath: fState.flashRomPath,
        romName: fState.flashRomName,
        securityKeyHex: $('ftdiSecurityKeyInput') ? $('ftdiSecurityKeyInput').value.trim() : '',
        blockSize: Number($('ftdiBlockSizeSelect') ? $('ftdiBlockSizeSelect').value : 128) || 128,
        dryRun,
        checksumOffset: getFlashCustomOffset(),
        fixChecksum
      });
      if (res && res.evaluation) {
        fState.preFlight = res.evaluation;
        if (!res.evaluation.canFlash) fState.preFlightAt = 0;
        renderPreFlightDashboard();
      }
      setProgress(res.ok ? 100 : 0, res.ok ? res.message : res.error);
      appendFlashLog(res.ok ? res.message : res.error, res.ok ? 'info' : 'err');
    } finally {
      fState.flashBusy = false;
      updateFlashStatusUI();
      updateFlashButtonLock();
    }
  }

  async function detectHondaEcu() {
    const res = await window.ecuAPI.hondaEcuDetect();
    if ($('hondaEcuPathInput') && res.recommendedPath && !$('hondaEcuPathInput').value.trim()) {
      $('hondaEcuPathInput').value = res.recommendedPath;
    }
    const status = res.found
      ? `พบ HondaECU ที่: ${res.recommendedPath}`
      : `ยังไม่พบ HondaECU ใน PATH/Downloads — กดปุ่ม "เลือกไฟล์..." เพื่อชี้ไปยัง HondaECU.exe หรือ HondaECU.py`;
    appendFlashLog(status, res.found ? 'info' : 'warn');
    updateSafetyChecklist();
  }

  async function browseHondaEcu() {
    const res = await window.ecuAPI.openFile({
      title: 'เลือกโปรแกรม HondaECU.exe หรือ HondaECU.py',
      filters: [{ name: 'HondaECU Executable / Script', extensions: ['exe', 'py'] }]
    });
    if (res && !res.canceled && $('hondaEcuPathInput')) {
      $('hondaEcuPathInput').value = res.filePath;
      updateSafetyChecklist();
    }
  }

  async function runHondaEcu() {
    if (fState.flashBusy) return;
    const toolPath = $('hondaEcuPathInput') ? $('hondaEcuPathInput').value.trim() : '';
    const action = $('hondaEcuActionSelect') ? $('hondaEcuActionSelect').value : 'validate_checksum';
    const checksumHex = $('hondaEcuChkOffsetInput') ? $('hondaEcuChkOffsetInput').value.trim() : '0x3fff8';
    const romSizeKb = Number($('hondaEcuRomKbInput') ? $('hondaEcuRomKbInput').value : 256) || 256;
    const fixChecksum = Boolean($('hondaEcuFixChkCheckbox') && $('hondaEcuFixChkCheckbox').checked);

    let romPath = '';
    let outputPath = '';

    if (action === 'read') {
      const saveRes = await window.ecuAPI.saveFile({
        title: 'เลือกที่บันทึกไฟล์ Backup จากกล่อง ECU (.bin)',
        defaultPath: `ecu_backup_${Date.now()}.bin`,
        filters: [{ name: 'ECU Binary (.bin)', extensions: ['bin'] }],
        bytes: []
      });
      if (!saveRes || saveRes.canceled) return;
      outputPath = saveRes.filePath;
    } else {
      if (!fState.flashRomPath) {
        appendFlashLog('ยังไม่ได้เลือกไฟล์ .bin บนดิสก์ กรุณาเลือกไฟล์ที่จะทำงานก่อน', 'warn');
        return;
      }
      if (action === 'write') {
        if (!isPreFlightFreshAndReady()) {
          appendFlashLog('กรุณากด "ตรวจสอบความพร้อมก่อนอัด (Pre-Flight Check)" ให้ผ่านสีเขียวก่อนสั่ง HondaECU write!', 'err');
          updateFlashButtonLock();
          return;
        }
        const live = fState.preFlight.liveSummary || {};
        const ok = window.confirm(
          `ยืนยันสั่ง HondaECU (write) หลังผ่าน Pre-Flight Check 100%\n\n` +
          `• รถที่ต่ออยู่: ${live.model || '-'} (${live.partNumber || '-'})\n` +
          `• ECMID กล่องจริง: ${live.ecmidHex || '-'}\n` +
          `• แบตเตอรี่ / รอบ: ${live.voltage || '-'}V / ${live.rpm != null ? live.rpm : '-'} RPM\n` +
          `• ไฟล์ .bin: ${fState.flashRomName}\n\nต้องการส่งไม้ต่อให้ HondaECU อัดไฟล์ตอนนี้หรือไม่?`
        );
        if (!ok) return;
      } else if (action === 'recover') {
        const ok = window.confirm(
          `คำเตือนโหมดกู้กล่องหลับ (recover)\n\n` +
          `โหมดนี้จะข้ามการอ่าน ECMID สดจากกล่อง (ใช้เฉพาะกล่องที่ดับ/หลับไปแล้วเท่านั้น)\n` +
          `ไฟล์ที่เลือก: "${fState.flashRomName}"\n` +
          `คุณแน่ใจ 100% หรือไม่ว่าไฟล์นี้ตรงกับรหัสกล่องที่กำลังกู้?`
        );
        if (!ok) return;
      }
      romPath = fState.flashRomPath;
    }

    fState.flashBusy = true;
    updateFlashButtonLock();
    setProgress(8, `กำลังเรียก HondaECU (${action})...`);
    try {
      const res = await window.ecuAPI.hondaEcuRun({
        toolPath,
        action,
        romPath,
        outputPath,
        checksumHex,
        romSizeKb,
        fixChecksum,
        deviceIndex: getSelectedDeviceIndex()
      });
      if (res && res.evaluation) {
        fState.preFlight = res.evaluation;
        if (!res.evaluation.canFlash) fState.preFlightAt = 0;
        renderPreFlightDashboard();
      }
      setProgress(res.ok ? 100 : 0, res.ok ? `HondaECU (${action}) เสร็จสมบูรณ์` : res.error);
      if (res.output) appendFlashLog(res.output, res.ok ? 'info' : 'warn');
      if (!res.ok && res.error) appendFlashLog(res.error, 'err');
    } finally {
      fState.flashBusy = false;
      updateFlashButtonLock();
    }
  }

  function bindFlashEvents() {
    window.ecuAPI.onFlashProgress((p) => {
      if (!p) return;
      if (p.message) appendFlashLog(p.message, p.level || 'info');
      if (typeof p.pct === 'number') setProgress(p.pct, p.message);
    });

    if ($('flashSearchInput')) {
      $('flashSearchInput').addEventListener('input', (e) => {
        fState.flashSearch = e.target.value || '';
        updateFlashStatusUI();
      });
    }
    document.querySelectorAll('[data-flash-variant]').forEach((btn) => {
      btn.addEventListener('click', () => {
        fState.flashVariantFilter = btn.dataset.flashVariant || 'all';
        document.querySelectorAll('[data-flash-variant]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        updateFlashStatusUI();
      });
    });

    if ($('flashFileSelect')) {
      $('flashFileSelect').addEventListener('change', (e) => {
        selectFlashFileByPath(e.target.value);
      });
    }
    if ($('flashBrowseBinBtn')) $('flashBrowseBinBtn').addEventListener('click', browseFlashBinDialog);
    if ($('flashPickFolderBtn')) $('flashPickFolderBtn').addEventListener('click', pickRomFolder);
    if ($('flashRefreshLibBtn')) $('flashRefreshLibBtn').addEventListener('click', () => scanRomLibrary(fState.libraryFolder));

    if ($('ftdiChecksumOffsetInput')) {
      $('ftdiChecksumOffsetInput').addEventListener('change', (e) => {
        e.target.dataset.auto = '0';
        invalidatePreFlight('เปลี่ยน Checksum Offset — กรุณาตรวจสอบความพร้อมใหม่');
      });
    }

    if ($('ftdiDeviceSelect')) {
      $('ftdiDeviceSelect').addEventListener('change', () => {
        invalidatePreFlight('เปลี่ยนสาย FTDI — กรุณากดตรวจสอบความพร้อมก่อนอัด');
      });
    }

    if ($('runPreFlightBtn')) $('runPreFlightBtn').addEventListener('click', runPreFlightCheck);
    if ($('saveBindEcmidBtn')) $('saveBindEcmidBtn').addEventListener('click', saveBindEcmid);
    if ($('bindPartNumberInput')) {
      $('bindPartNumberInput').addEventListener('input', (e) => {
        if (!EcuDb) return;
        const parsed = EcuDb.parsePartNumber(e.target.value);
        if (parsed.model && $('bindModelInput')) $('bindModelInput').value = parsed.model;
        if (parsed.defaultRomKb && $('bindRomKbSelect')) $('bindRomKbSelect').value = String(parsed.defaultRomKb);
      });
    }

    const flashPane = $('tab-flash');
    if (flashPane) {
      flashPane.addEventListener('dragover', (e) => {
        e.preventDefault();
        flashPane.classList.add('tp-drop-active');
      });
      flashPane.addEventListener('dragleave', (e) => {
        if (e.target === flashPane) flashPane.classList.remove('tp-drop-active');
      });
      flashPane.addEventListener('drop', async (e) => {
        e.preventDefault();
        flashPane.classList.remove('tp-drop-active');
        const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
        for (const f of files) {
          const lower = f.name.toLowerCase();
          if (lower.endsWith('.bin') || lower.endsWith('.rom')) {
            const fp = window.ecuAPI.getPathForFile(f);
            if (fp) await selectFlashFileByPath(fp);
            break;
          }
        }
      });
    }

    if ($('flashEngineFtdi')) $('flashEngineFtdi').addEventListener('click', () => setFlashEngine('ftdi'));
    if ($('flashEngineCli')) $('flashEngineCli').addEventListener('click', () => setFlashEngine('hondaecu'));
    if ($('scanFtdiBtn')) $('scanFtdiBtn').addEventListener('click', scanFtdi);
    if ($('probeFtdiBtn')) $('probeFtdiBtn').addEventListener('click', probeFtdi);
    if ($('flashFtdiBtn')) $('flashFtdiBtn').addEventListener('click', startFtdiFlash);
    if ($('ftdiDryRunCheckbox')) $('ftdiDryRunCheckbox').addEventListener('change', updateFlashButtonLock);
    if ($('ftdiFixChkCheckbox')) {
      $('ftdiFixChkCheckbox').addEventListener('change', () => {
        invalidatePreFlight('เปลี่ยนตัวเลือก Checksum — กรุณาตรวจสอบความพร้อมใหม่');
      });
    }

    if ($('detectHondaEcuBtn')) $('detectHondaEcuBtn').addEventListener('click', detectHondaEcu);
    if ($('browseHondaEcuBtn')) $('browseHondaEcuBtn').addEventListener('click', browseHondaEcu);
    if ($('runHondaEcuBtn')) $('runHondaEcuBtn').addEventListener('click', runHondaEcu);
    if ($('hondaEcuPathInput')) $('hondaEcuPathInput').addEventListener('change', updateSafetyChecklist);
    if ($('hondaEcuActionSelect')) $('hondaEcuActionSelect').addEventListener('change', updateFlashButtonLock);
    if ($('hondaEcuFixChkCheckbox')) {
      $('hondaEcuFixChkCheckbox').addEventListener('change', () => {
        invalidatePreFlight('เปลี่ยนตัวเลือก Checksum — กรุณาตรวจสอบความพร้อมใหม่');
      });
    }

    // 1-second timer to update 2-minute Pre-Flight countdown and auto-lock on expiry
    setInterval(() => {
      if (!fState.preFlightAt) return;
      if (Date.now() - fState.preFlightAt >= PREFLIGHT_TTL_MS) {
        invalidatePreFlight('ผลตรวจสอบความพร้อมหมดอายุ (เกิน 2 นาที) — กรุณากดตรวจสอบใหม่ก่อนอัด');
      } else {
        const expEl = $('preFlightExpiry');
        if (expEl) {
          expEl.textContent = `อนุมัติเหลือ ${formatMmSs(PREFLIGHT_TTL_MS - (Date.now() - fState.preFlightAt))}`;
        }
      }
    }, 1000);

    if ($('clearFlashLogBtn')) {
      $('clearFlashLogBtn').addEventListener('click', () => {
        fState.flashLogs = [];
        if ($('flashLogBox')) $('flashLogBox').textContent = 'ล้างประวัติแล้ว';
      });
    }

    window.addEventListener('flash:loadFile', async (e) => {
      if (e && e.detail && e.detail.filePath) {
        await selectFlashFileByPath(e.detail.filePath);
      }
    });

    window.addEventListener('flash:loadBuffer', (e) => {
      const d = e && e.detail;
      if (d && d.bytes) {
        loadFlashBufferIntoState(d.fileName || 'tuned_ecu.bin', d.bytes);
      }
    });

    // Shared Web Serial K-Line Session (Chrome/Edge on Web AND Desktop)
    const webKline = (window.WebKlineFlasher && typeof window.WebKlineFlasher.createWebKlineSession === 'function')
      ? window.WebKlineFlasher.createWebKlineSession({
          serialApi: typeof navigator !== 'undefined' ? navigator.serial : null,
          customDb: fState.customDb,
          onLog: (ev) => { if (ev && ev.msg) appendFlashLog(ev.msg, ev.level || 'info'); },
          onTelemetry: (sample) => {
            if (!sample) return;
            try {
              window.dispatchEvent(new CustomEvent('ecu:telemetry', { detail: sample }));
            } catch (_) {}
          },
          onStatus: (st) => {
            const b = $('webSerStatusBadge');
            if (b) {
              b.className = `st-pill ${st.connected ? 'st-ok' : (st.state === 'error' ? 'st-bad' : 'st-mute')}`;
              b.textContent = st.detail || (st.connected ? 'เชื่อมต่อ K-Line แล้ว' : 'ยังไม่เชื่อมต่อสาย Serial');
            }
            if ($('hubLiveDataBtn')) {
              const strongEl = $('hubLiveDataBtn').querySelector('strong');
              if (strongEl) strongEl.textContent = st.livePolling ? 'หยุดอ่าน Live Data' : 'ข้อมูลสด Live Data';
            }
            try {
              window.dispatchEvent(new CustomEvent('webkline:status', { detail: st }));
            } catch (_) {}
          }
        })
      : null;

    const setQuickResult = (msg) => {
      if ($('hubQuickResult')) $('hubQuickResult').textContent = msg;
    };

    const runWebReadEcmId = async () => {
      if (!webKline) return;
      const res = await webKline.readEcmId();
      if (!res || !res.ok) {
        setQuickResult((res && res.error) || 'อ่าน ECM ID ไม่สำเร็จ');
        return res;
      }
      fState.lastLiveProbe = res.liveProbe;
      if (EcuDb) {
        fState.preFlight = EcuDb.evaluatePreFlashSafety({
          liveProbe: res.liveProbe,
          romAnalysis: fState.flashRomAnalysis,
          romBytes: fState.flashRomBytes,
          customDb: fState.customDb,
          options: { fixChecksum: Boolean($('webSerFixChkCheckbox') && $('webSerFixChkCheckbox').checked) }
        });
      }
      renderPreFlightDashboard();
      updateHubCardsUI();
      setQuickResult(res.message);
      return res;
    };

    const runWebReadDtcs = async () => {
      if (!webKline) return;
      const res = await webKline.readDtcs();
      if (!res || !res.ok) {
        setQuickResult((res && res.error) || 'อ่าน DTC ไม่สำเร็จ');
        return res;
      }
      const txt = res.codes && res.codes.length ? `พบโค้ด DTC: ${res.codes.join(', ')}` : 'ไม่พบโค้ดปัญหา DTC ในกล่อง';
      setQuickResult(txt);
      return res;
    };

    const runWebClearDtcs = async () => {
      if (!webKline) return;
      const res = await webKline.clearDtcs();
      setQuickResult(res && res.ok ? 'ส่งคำสั่งล้างโค้ด DTC เรียบร้อยแล้ว' : ((res && res.error) || 'ล้าง DTC ไม่สำเร็จ'));
      return res;
    };

    const runWebResetEcu = async () => {
      if (!webKline) return;
      if (!window.confirm('ต้องการสั่งรีเซ็ตกล่อง ECU ใช่หรือไม่?')) return;
      const res = await webKline.resetEcu();
      setQuickResult(res && res.ok ? 'ส่งคำสั่งรีเซ็ตกล่อง ECU เรียบร้อยแล้ว' : ((res && res.error) || 'รีเซ็ต ECU ไม่สำเร็จ'));
      return res;
    };

    const runWebToggleLive = async () => {
      if (!webKline) return;
      if (webKline.isLivePolling()) {
        webKline.stopLivePolling();
        setQuickResult('หยุดอ่านค่าสด K-Line แล้ว');
      } else {
        const res = await webKline.startLivePolling(150);
        setQuickResult(res && res.ok ? 'กำลังอ่านค่าสดจาก Honda K-Line Real-Time' : ((res && res.error) || 'เปิด Live ไม่สำเร็จ'));
      }
    };

    window.WebKlineHub = {
      selectPort: () => (webKline ? webKline.selectPort() : Promise.resolve({ ok: false })),
      connect: () => (webKline ? webKline.connect() : Promise.resolve({ ok: false })),
      disconnect: () => (webKline ? webKline.disconnect() : Promise.resolve({ ok: true })),
      toggleLive: runWebToggleLive,
      readEcmId: runWebReadEcmId,
      readDtcs: runWebReadDtcs,
      clearDtcs: runWebClearDtcs,
      resetEcu: runWebResetEcu
    };

    if ($('webSerSelectBtn')) $('webSerSelectBtn').addEventListener('click', () => webKline && webKline.selectPort());
    if ($('webSerConnectBtn')) $('webSerConnectBtn').addEventListener('click', () => webKline && webKline.connect());
    if ($('webSerDisconnectBtn')) $('webSerDisconnectBtn').addEventListener('click', () => webKline && webKline.disconnect());
    if ($('hubReadEcmIdBtn')) $('hubReadEcmIdBtn').addEventListener('click', runWebReadEcmId);
    if ($('hubReadDtcBtn')) $('hubReadDtcBtn').addEventListener('click', runWebReadDtcs);
    if ($('hubLiveDataBtn')) $('hubLiveDataBtn').addEventListener('click', runWebToggleLive);
    if ($('hubClearDtcBtn')) $('hubClearDtcBtn').addEventListener('click', runWebClearDtcs);
    if ($('hubResetEcuBtn')) $('hubResetEcuBtn').addEventListener('click', runWebResetEcu);

    if ($('hubToggleReadRomBtn')) {
      $('hubToggleReadRomBtn').addEventListener('click', () => {
        const card = $('readRomCard');
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    if ($('hubPickLocalBinBtn')) {
      $('hubPickLocalBinBtn').addEventListener('click', async () => {
        const res = await window.ecuAPI.openFile({
          title: 'เลือกไฟล์ .bin / .rom สำหรับอัดลงกล่อง',
          filters: [{ name: 'ECU Binary (.bin, .rom)', extensions: ['bin', 'rom', '*'] }]
        });
        if (!res || res.canceled) return;
        if (res.filePath) await selectFlashFileByPath(res.filePath);
        else loadFlashBufferIntoState(res.fileName, res.bytes);
      });
    }

    if ($('hubOpenEcmLibBtn')) {
      $('hubOpenEcmLibBtn').addEventListener('click', () => {
        if (typeof window.openEcmLibraryModal === 'function') window.openEcmLibraryModal();
      });
    }

    if ($('hubGoTuningBtn')) {
      $('hubGoTuningBtn').addEventListener('click', () => {
        if (fState.flashRomBytes && fState.flashRomBytes.length) {
          window.dispatchEvent(new CustomEvent('tune:loadBuffer', {
            detail: { fileName: fState.flashRomName || 'rom.bin', bytes: fState.flashRomBytes }
          }));
        }
        window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'tune' } }));
      });
    }

    const runWebSerPreFlight = async () => {
      if (!webKline) return null;
      if (!fState.flashRomBytes || !fState.flashRomBytes.length) {
        setQuickResult('กรุณาเลือกไฟล์ .bin ก่อนตรวจสอบความพร้อม');
        return null;
      }
      const fixChecksum = Boolean($('webSerFixChkCheckbox') && $('webSerFixChkCheckbox').checked);
      const res = await webKline.runPreFlightCheck(fState.flashRomBytes, fState.flashRomName, { fixChecksum });
      if (res && res.evaluation) {
        fState.preFlight = res.evaluation;
        fState.lastLiveProbe = res.liveProbe || null;
        fState.preFlightAt = res.ok ? Date.now() : 0;
        fState.preFlightForPath = fState.flashRomPath;
        fState.preFlightForDevice = getSelectedDeviceIndex();
        renderPreFlightDashboard();
        updateHubCardsUI();
        updateFlashButtonLock();
      }
      setQuickResult(res && res.ok ? 'Pre-Flight PASS 100% — พร้อมแฟลช!' : ((res && res.error) || 'Pre-Flight ไม่ผ่าน'));
      return res;
    };

    const runWebSerFlash = async () => {
      if (!webKline) return;
      if (!fState.flashRomBytes || !fState.flashRomBytes.length) {
        window.alert('กรุณาเลือกไฟล์ .bin หรือโหลดจากคลัง ECM Library ก่อนอัดไฟล์');
        return;
      }
      const dryRun = $('webSerDryRunCheckbox') ? $('webSerDryRunCheckbox').checked : true;
      const fixChecksum = Boolean($('webSerFixChkCheckbox') && $('webSerFixChkCheckbox').checked);
      const romType = $('webSerRomTypeSelect') ? $('webSerRomTypeSelect').value : 'keihin';
      const securityKey = $('webSerSecKeyInput') ? $('webSerSecKeyInput').value.trim() : 'HelloHowAreYou';

      if (!dryRun) {
        const pf = await runWebSerPreFlight();
        if (!pf || !pf.ok) {
          window.alert((pf && pf.error) || 'ไม่ผ่านเกณฑ์ความปลอดภัย Pre-Flight — ยกเลิกการแฟลชเพื่อป้องกันกล่องดับ');
          return;
        }
        const okGo = window.confirm(
          `ยืนยันแฟลช ECU ผ่าน Web Serial จริง!\n\n` +
          `• ไฟล์: ${fState.flashRomName}\n` +
          `• ตระกูลกล่อง: ${romType}\n` +
          `• Checksum: ${fixChecksum ? 'ปรับ Honda 8-bit อัตโนมัติ' : 'ส่งตรงตามไฟล์'}\n\n` +
          `ห้ามปิดหน้าเว็บหรือดึงสาย USB จนกว่าจะเสร็จ 100%!`
        );
        if (!okGo) return;
      }

      setProgress(5, dryRun ? 'กำลังจำลอง Web Serial Dry-Run...' : 'กำลังเริ่มแฟลชผ่าน Web Serial...');
      const res = await webKline.flashRom({
        romBytes: fState.flashRomBytes,
        romName: fState.flashRomName,
        romType,
        securityKey,
        dryRun,
        fixChecksum,
        onProgress: (p) => {
          if (typeof p.pct === 'number') setProgress(p.pct, p.message || '');
          if (p.message) appendFlashLog(p.message);
        }
      });
      if (res && res.evaluation) {
        fState.preFlight = res.evaluation;
        renderPreFlightDashboard();
        updateHubCardsUI();
      }
      setProgress(res && res.ok ? 100 : 0, res && res.ok ? res.message : (res && res.error) || 'ล้มเหลว');
      setQuickResult(res && res.ok ? res.message : (res && res.error) || 'ล้มเหลว');
    };

    if ($('webSerPreFlightBtn')) $('webSerPreFlightBtn').addEventListener('click', runWebSerPreFlight);
    if ($('webSerFlashStartBtn')) $('webSerFlashStartBtn').addEventListener('click', runWebSerFlash);
    if ($('hubQuickFlashBtn')) {
      $('hubQuickFlashBtn').addEventListener('click', () => {
        if (IS_DESKTOP && isPreFlightFreshAndReady()) startFtdiFlash();
        else runWebSerFlash();
      });
    }

    // Read ROM Panel handlers
    if ($('readRomStartBtn')) {
      $('readRomStartBtn').addEventListener('click', async () => {
        if (!webKline) return;
        fState.readRomAbortCtrl = new AbortController();
        $('readRomStartBtn').disabled = true;
        $('readRomCancelBtn').disabled = false;
        $('readRomDownloadBtn').disabled = true;
        $('readRomSendTuneBtn').disabled = true;
        if ($('readRomStateTag')) $('readRomStateTag').textContent = 'READING...';

        const romType = $('readRomTypeSelect') ? $('readRomTypeSelect').value : 'keihin';
        const romSizeKb = Number($('readRomSizeSelect') ? $('readRomSizeSelect').value : 64) || 64;
        const startOffset = $('readRomOffsetInput') ? $('readRomOffsetInput').value.trim() : '00000000';
        const securityKey = $('readRomKeyInput') ? $('readRomKeyInput').value.trim() : 'HelloHowAreYou';

        const res = await webKline.readRom({
          romType,
          romSizeKb,
          startOffset,
          securityKey,
          signal: fState.readRomAbortCtrl.signal,
          onProgress: (p) => {
            if ($('readRomProgressFill')) $('readRomProgressFill').style.width = `${Math.min(100, p.pct || 0)}%`;
            if ($('readRomProgressPct')) $('readRomProgressPct').textContent = `${(p.pct || 0).toFixed(1)}%`;
            if ($('readRomSpeedText')) {
              const kbRead = ((p.readBytes || 0) / 1024).toFixed(1);
              const kbTot = ((p.totalBytes || 0) / 1024).toFixed(1);
              $('readRomSpeedText').textContent = `${kbRead} / ${kbTot} KB • ${p.kbps || 0} KB/s • ETA ${p.etaSec || 0}s`;
            }
          }
        });

        fState.readRomAbortCtrl = null;
        $('readRomStartBtn').disabled = false;
        $('readRomCancelBtn').disabled = true;

        if (res && res.ok && res.bytes) {
          fState.readRomLastBytes = res.bytes;
          fState.readRomLastName = res.fileName || `read_${romType}_${romSizeKb}kb.bin`;
          $('readRomDownloadBtn').disabled = false;
          $('readRomSendTuneBtn').disabled = false;
          if ($('readRomStateTag')) $('readRomStateTag').textContent = 'DONE 100%';
          if ($('readRomSpeedText')) $('readRomSpeedText').textContent = `อ่าน ROM สำเร็จ (${romSizeKb} KB)`;
          appendFlashLog(`ดูดรอมสำเร็จ: ${fState.readRomLastName} (${res.bytes.length} bytes)`);
        } else {
          if ($('readRomStateTag')) $('readRomStateTag').textContent = 'FAILED';
          if ($('readRomSpeedText')) $('readRomSpeedText').textContent = (res && res.error) || 'อ่าน ROM ไม่สำเร็จ';
          appendFlashLog((res && res.error) || 'อ่าน ROM ไม่สำเร็จ', 'err');
        }
      });
    }

    if ($('readRomCancelBtn')) {
      $('readRomCancelBtn').addEventListener('click', () => {
        if (fState.readRomAbortCtrl) fState.readRomAbortCtrl.abort();
      });
    }
    if ($('readRomDownloadBtn')) {
      $('readRomDownloadBtn').addEventListener('click', async () => {
        if (!fState.readRomLastBytes) return;
        await window.ecuAPI.saveFile({
          title: 'บันทึกไฟล์ ROM ที่ดูดจากกล่อง',
          defaultPath: fState.readRomLastName || 'read_rom.bin',
          filters: [{ name: 'ECU Binary (.bin)', extensions: ['bin'] }],
          bytes: Array.from(fState.readRomLastBytes)
        });
      });
    }
    if ($('readRomSendTuneBtn')) {
      $('readRomSendTuneBtn').addEventListener('click', () => {
        if (!fState.readRomLastBytes) return;
        loadFlashBufferIntoState(fState.readRomLastName, fState.readRomLastBytes);
        window.dispatchEvent(new CustomEvent('tune:loadBuffer', {
          detail: { fileName: fState.readRomLastName, bytes: fState.readRomLastBytes }
        }));
        window.dispatchEvent(new CustomEvent('app:switchTab', { detail: { tabId: 'tune' } }));
      });
    }

    window.addEventListener('ecuDb:updated', async () => {
      if (window.ecuAPI.ecuDbList) {
        const dbRes = await window.ecuAPI.ecuDbList().catch(() => null);
        if (dbRes && dbRes.ok) {
          fState.customDb = dbRes.customDb || {};
          renderRegisteredEcmids();
        }
      }
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    bindFlashEvents();
    if (IS_DESKTOP && window.ecuAPI.ecuDbList) {
      const dbRes = await window.ecuAPI.ecuDbList();
      if (dbRes && dbRes.ok) {
        fState.customDb = dbRes.customDb || {};
      }
    }
    renderRegisteredEcmids();
    updateFlashStatusUI();
    updateFlashButtonLock();
    updateHubCardsUI();
    setFlashEngine('ftdi');
    if (IS_DESKTOP) {
      scanRomLibrary();
      scanFtdi();
      detectHondaEcu();
    }
  });
}());
