(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HondaRom = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HONDA_ROM_SIZES = [32768, 49152, 57344, 65536, 98304, 131072, 262144, 393216, 524288, 1048576];

  function toUint8Array(input) {
    if (input instanceof Uint8Array) return input;
    if (Array.isArray(input) || ArrayBuffer.isView(input)) return new Uint8Array(input);
    return new Uint8Array(0);
  }

  function defaultChecksumOffsetForSize(len) {
    switch (Number(len)) {
      case 49152: return 0xBFF8;
      case 57344: return 0xDFF8;
      case 65536: return 0xFFF8;
      case 98304: return 0x17FF8;
      case 131072: return 0x1FFF8;
      case 262144: return 0x3FFF8;
      case 393216: return 0x5FFF8;
      case 524288: return 0x7FFF8;
      case 1048576: return 0xFFFF8;
      default: return Math.max(0, Number(len) - 8);
    }
  }

  function checksum8bitHonda(bytes) {
    const arr = toUint8Array(bytes);
    let sum = 0;
    for (let i = 0; i < arr.length; i++) {
      sum = (sum + arr[i]) & 0xFF;
    }
    return ((sum ^ 0xFF) + 1) & 0xFF;
  }

  function validateHondaChecksum(bytes) {
    const arr = toUint8Array(bytes);
    let sum = 0;
    for (let i = 0; i < arr.length; i++) {
      sum = (sum + arr[i]) & 0xFF;
    }
    return {
      sum8: sum,
      valid: arr.length > 0 && sum === 0
    };
  }

  const CRC32_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[i] = c >>> 0;
    }
    return tbl;
  })();

  /**
   * Compute standard IEEE 802.3 CRC-32 uppercase 8-char hex digest of ROM bytes.
   */
  function crc32Hex(bytes) {
    const arr = toUint8Array(bytes);
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < arr.length; i++) {
      crc = CRC32_TABLE[(crc ^ arr[i]) & 0xFF] ^ (crc >>> 8);
    }
    return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).toUpperCase().padStart(8, '0');
  }

  /**
   * Locate exact byte subsequence inside ROM bytes (e.g. 5-byte ECMID fingerprint).
   */
  function findBytesInRom(romBytes, needleBytes) {
    const hay = toUint8Array(romBytes);
    const needle = toUint8Array(needleBytes);
    if (!hay.length || needle.length < 4 || needle.length > hay.length) {
      return { found: false, offset: -1, offsetHex: null };
    }
    const first = needle[0];
    const limit = hay.length - needle.length;
    for (let i = 0; i <= limit; i++) {
      if (hay[i] !== first) continue;
      let match = true;
      for (let j = 1; j < needle.length; j++) {
        if (hay[i + j] !== needle[j]) {
          match = false;
          break;
        }
      }
      if (match) {
        return {
          found: true,
          offset: i,
          offsetHex: '0x' + i.toString(16).toUpperCase().padStart(5, '0')
        };
      }
    }
    return { found: false, offset: -1, offsetHex: null };
  }

  function inspectHondaRom(bytes, customChecksumOffset) {
    const arr = toUint8Array(bytes);
    const len = arr.length;
    const isStandardSize = HONDA_ROM_SIZES.includes(len);

    const hasRenesasSig = len >= 2 && arr[0] === 0xE0 && arr[1] === 0x02;
    const mcu = hasRenesasSig
      ? 'Renesas V850 / RH850 (Honda Keihin)'
      : 'Honda Keihin / Generic ROM Binary';

    const has5A5ATail = len >= 4
      && arr[len - 4] === 0x5A
      && arr[len - 3] === 0x5A
      && arr[len - 2] === 0x5A
      && arr[len - 1] === 0x5A;

    const checksumOffset = Number.isInteger(customChecksumOffset) && customChecksumOffset >= 0 && customChecksumOffset < len
      ? customChecksumOffset
      : defaultChecksumOffsetForSize(len);

    let sumWithoutOffset = 0;
    let countZero = 0;
    let countFF = 0;
    let nonTrivial = 0;
    for (let i = 0; i < len; i++) {
      const b = arr[i];
      if (b === 0x00) countZero += 1;
      else if (b === 0xFF) countFF += 1;
      else nonTrivial += 1;
      if (i !== checksumOffset) {
        sumWithoutOffset = (sumWithoutOffset + b) & 0xFF;
      }
    }
    const currentByte = len > checksumOffset ? arr[checksumOffset] : 0;
    const expectedByte = (0x100 - sumWithoutOffset) & 0xFF;
    const sum8 = (sumWithoutOffset + currentByte) & 0xFF;
    const isEmpty = len === 0;
    const isBlankAllZero = len > 0 && countZero === len;
    const isBlankAllFF = len > 0 && countFF === len;
    const nonTrivialByteRatio = len > 0 ? Math.round((nonTrivial / len) * 10000) / 10000 : 0;
    const isCorruptOrBlank = len < 32768 || isBlankAllZero || isBlankAllFF || nonTrivialByteRatio < 0.01;

    return {
      sizeBytes: len,
      sizeKb: Math.round((len / 1024) * 10) / 10,
      isStandardSize,
      mcu,
      hasRenesasSig,
      has5A5ATail,
      isEmpty,
      isBlankAllZero,
      isBlankAllFF,
      nonTrivialByteRatio,
      isCorruptOrBlank,
      crc32Hex: len > 0 ? crc32Hex(arr) : '00000000',
      checksumOffset,
      checksumOffsetHex: '0x' + checksumOffset.toString(16).toUpperCase(),
      sum8,
      checksumValid: len > 0 && sum8 === 0,
      currentByte,
      expectedByte
    };
  }

  function fixHondaChecksum(bytes, checksumOffset) {
    const arr = toUint8Array(bytes);
    const len = arr.length;
    if (!len) return { ok: false, error: 'ไม่มีข้อมูล ROM' };

    const offset = Number.isInteger(checksumOffset) && checksumOffset >= 0 && checksumOffset < len
      ? checksumOffset
      : defaultChecksumOffsetForSize(len);

    let sumWithoutOffset = 0;
    for (let i = 0; i < len; i++) {
      if (i !== offset) {
        sumWithoutOffset = (sumWithoutOffset + arr[i]) & 0xFF;
      }
    }
    const oldByte = arr[offset];
    const newByte = (0x100 - sumWithoutOffset) & 0xFF;
    arr[offset] = newByte;

    return {
      ok: true,
      offset,
      offsetHex: '0x' + offset.toString(16).toUpperCase(),
      oldByte,
      newByte,
      sumAfter: (sumWithoutOffset + newByte) & 0xFF
    };
  }

  function compareRawBins(baseBytes, modBytes) {
    const a = toUint8Array(baseBytes);
    const b = toUint8Array(modBytes);
    const maxLen = Math.max(a.length, b.length);
    const minLen = Math.min(a.length, b.length);
    const diffs = [];
    let totalChanged = Math.abs(a.length - b.length);

    for (let i = 0; i < minLen; i++) {
      if (a[i] !== b[i]) {
        totalChanged += 1;
        if (diffs.length < 200) {
          diffs.push({
            offset: i,
            offsetHex: '0x' + i.toString(16).toUpperCase().padStart(5, '0'),
            oldVal: a[i],
            newVal: b[i]
          });
        }
      }
    }

    return {
      baseLen: a.length,
      modLen: b.length,
      maxLen,
      totalChanged,
      diffs
    };
  }

  /**
   * Generate a non-colliding tuned filename like `<base>_tuned_01.bin` without double `_tuned_XX` suffixes.
   */
  function suggestNextTunedFileName(originalName, existingNames = []) {
    const raw = String(originalName || 'honda_rom.bin').trim() || 'honda_rom.bin';
    const dotIdx = raw.lastIndexOf('.');
    const hasExt = dotIdx > 0 && dotIdx < raw.length - 1;
    const ext = hasExt ? raw.slice(dotIdx) : '.bin';
    const stemRaw = hasExt ? raw.slice(0, dotIdx) : raw;
    const base = stemRaw.replace(/_tuned_\d+$/i, '') || 'honda_rom';

    const taken = new Set(
      (Array.isArray(existingNames) ? existingNames : [])
        .map((n) => String(n || '').trim().toLowerCase())
        .filter(Boolean)
    );
    taken.add(raw.toLowerCase());

    for (let n = 1; n <= 999; n++) {
      const candidate = `${base}_tuned_${String(n).padStart(2, '0')}${ext}`;
      if (!taken.has(candidate.toLowerCase())) {
        return candidate;
      }
    }
    return `${base}_tuned_${Date.now()}${ext}`;
  }

  /**
   * Extract normalized Honda/Keihin/Shindengen ECU code, vendor, and grouping folder from filename/relativePath.
   */
  function extractEcuCode(fileName, relativePath = '') {
    const normRel = String(relativePath || '').replace(/\\/g, '/');
    const nameStr = String(fileName || '').trim();
    const combined = normRel ? `${normRel}/${nameStr}` : nameStr;

    let ecuCode = '';
    let partPrefix = '';
    const fullMatch = combined.match(/(38770|30400)[-_]([A-Z0-9]{2,5}[-_][A-Z0-9]{2,4})(?:[-_][A-Z0-9]{2,4})*/i);
    if (fullMatch) {
      partPrefix = fullMatch[1];
      ecuCode = fullMatch[2].replace(/_/g, '-').toUpperCase();
    } else {
      const shortMatch = combined.match(/(?:^|[^A-Z0-9])(K[0-9A-Z]{2,3}[-_][0-9A-Z]{2,4})(?:$|[^A-Z0-9])/i);
      if (shortMatch) {
        ecuCode = shortMatch[1].replace(/_/g, '-').toUpperCase();
      } else {
        const genMatch = combined.match(/(?:^|[^A-Z0-9])([A-Z]{1,3}\d{2,4}[-_][A-Z0-9]{2,4})(?:$|[^A-Z0-9])/i);
        if (genMatch) {
          ecuCode = genMatch[1].replace(/_/g, '-').toUpperCase();
        }
      }
    }

    const vendor = partPrefix === '38770' ? 'Keihin' : (partPrefix === '30400' ? 'Shindengen' : '');
    const fullPartNumber = partPrefix && ecuCode ? `${partPrefix}-${ecuCode}` : ecuCode;
    const modelFamily = ecuCode ? ecuCode.split('-')[0] : '';

    let ecuGroup = ecuCode;
    if (!ecuGroup && normRel) {
      const segs = normRel.split('/').filter(Boolean);
      // Drop basename if relativePath already ends with fileName
      if (segs.length && nameStr && segs[segs.length - 1].toLowerCase() === nameStr.toLowerCase()) {
        segs.pop();
      }
      const skip = new Set([
        'bins', 'bin', 'xdfs', 'xdf', 'stock', 'orig', 'original', 'std', 'standard',
        'factory', 'modified', 'mod', 'tuned', 'tune', 'remap', 'rom', 'roms', '.'
      ]);
      for (let i = segs.length - 1; i >= 0; i--) {
        const s = segs[i].trim();
        if (s && !skip.has(s.toLowerCase())) {
          ecuGroup = s;
          break;
        }
      }
    }
    if (!ecuGroup) ecuGroup = 'ทั่วไป (ไม่ระบุรหัสกล่อง)';

    return { ecuCode, ecuGroup, partPrefix, fullPartNumber, vendor, modelFamily };
  }

  /**
   * Classify a ROM file as 'stock', 'modified', or 'unknown' from subfolder & filename conventions.
   */
  function classifyRomVariant(fileName, relativePath = '') {
    const normRel = String(relativePath || '').replace(/\\/g, '/');
    const nameStr = String(fileName || '').trim();
    const segs = normRel.split('/').filter(Boolean);
    if (segs.length && nameStr && segs[segs.length - 1].toLowerCase() === nameStr.toLowerCase()) {
      segs.pop();
    }

    for (let i = segs.length - 1; i >= 0; i--) {
      const seg = segs[i].trim();
      if (/^(stock|orig|original|std|standard|factory|เดิม)$/i.test(seg)) return 'stock';
      if (/^(modified|mod|tuned|tune|remap|stage\d*|จูน|หมก)$/i.test(seg)) return 'modified';
    }

    if (/(_tuned_\d+|modified|remap|stage\d+|e85|pop|bang|\bmod\b|\btuned\b)/i.test(nameStr)) {
      return 'modified';
    }
    if (/(\bstock\b|\borig\b|\boriginal\b|\bstd\b|\bfactory\b)/i.test(nameStr)) {
      return 'stock';
    }
    return 'unknown';
  }

  function normalizeStemForMatch(fileName) {
    return String(fileName || '')
      .replace(/\.[^.]+$/, '')
      .replace(/_tuned_\d+$/i, '')
      .replace(/^(30400|38770)[-_]?/i, '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase();
  }

  /**
   * Score and rank matching XDF definitions for a given BIN entry.
   */
  function findMatchingXdfs(binEntry, xdfEntries = []) {
    if (!binEntry || !Array.isArray(xdfEntries) || !xdfEntries.length) return [];
    const binCode = binEntry.ecuCode || extractEcuCode(binEntry.fileName, binEntry.relativePath || '').ecuCode;
    const binStem = normalizeStemForMatch(binEntry.fileName);
    const binUpper = String(binEntry.fileName || '').toUpperCase();
    const binDir = String(binEntry.relativeDir || '').replace(/\\/g, '/').toLowerCase();

    const thirdMatch = binUpper.match(/30400[-_][A-Z0-9]+[-_][A-Z0-9]+[-_]([A-Z0-9]{2,4}[-_][A-Z0-9]{1,3})/);
    const binRegionToken = thirdMatch ? thirdMatch[1].replace(/_/g, '-') : '';

    const ranked = [];
    for (const xdf of xdfEntries) {
      if (!xdf) continue;
      const xdfCode = xdf.ecuCode || extractEcuCode(xdf.fileName, xdf.relativePath || '').ecuCode;
      const xdfStem = normalizeStemForMatch(xdf.fileName);
      const xdfUpper = String(xdf.fileName || '').toUpperCase();
      const xdfDir = String(xdf.relativeDir || '').replace(/\\/g, '/').toLowerCase();
      const sameDir = Boolean(binDir && xdfDir && binDir === xdfDir);

      let score = 0;
      if (binCode && xdfCode && binCode === xdfCode) {
        score = 100;
        if (binRegionToken && xdfUpper.replace(/_/g, '-').includes(binRegionToken)) score += 20;
        if (sameDir) score += 10;
      } else if (binStem && xdfStem && Math.min(binStem.length, xdfStem.length) >= 6 &&
        (binStem === xdfStem || binStem.includes(xdfStem) || xdfStem.includes(binStem))) {
        score = 90 + (sameDir ? 10 : 0);
      } else if (sameDir) {
        score = 65;
      }

      if (score >= 60) {
        ranked.push(Object.assign({}, xdf, { matchScore: score }));
      }
    }

    ranked.sort((a, b) => (b.matchScore - a.matchScore) || String(a.fileName || '').localeCompare(String(b.fileName || '')));
    return ranked;
  }

  /**
   * Find the best matching Stock BIN for a modified/unknown BIN within the same repo.
   */
  function findMatchingStockBin(modBinEntry, allBinEntries = []) {
    if (!modBinEntry || !Array.isArray(allBinEntries) || !allBinEntries.length) return null;
    const modPath = String(modBinEntry.filePath || '').toLowerCase();
    const modCode = modBinEntry.ecuCode || extractEcuCode(modBinEntry.fileName, modBinEntry.relativePath || '').ecuCode;
    const modGroup = modBinEntry.ecuGroup || extractEcuCode(modBinEntry.fileName, modBinEntry.relativePath || '').ecuGroup;

    let best = null;
    let bestScore = 0;
    for (const b of allBinEntries) {
      if (!b || b.variant !== 'stock') continue;
      if (modPath && String(b.filePath || '').toLowerCase() === modPath) continue;
      const bCode = b.ecuCode || extractEcuCode(b.fileName, b.relativePath || '').ecuCode;
      const bGroup = b.ecuGroup || extractEcuCode(b.fileName, b.relativePath || '').ecuGroup;
      const sameSize = Boolean(modBinEntry.sizeBytes && b.sizeBytes && modBinEntry.sizeBytes === b.sizeBytes);

      let score = 0;
      if (modCode && bCode && modCode === bCode) {
        score = 100 + (sameSize ? 20 : 0);
      } else if (modGroup && bGroup && modGroup === bGroup && modGroup !== 'ทั่วไป (ไม่ระบุรหัสกล่อง)') {
        score = 80 + (sameSize ? 15 : 0);
      }
      if (score > bestScore) {
        bestScore = score;
        best = b;
      }
    }
    return best;
  }

  /**
   * If a BIN was opened from a Stock/ subfolder, route default Save-As-New target to sibling Modified/.
   */
  function resolveModifiedSaveDir(originalPath) {
    if (!originalPath) return '';
    const raw = String(originalPath);
    const sep = raw.includes('\\') && !raw.includes('/') ? '\\' : '/';
    const norm = raw.replace(/[\\/]+$/, '');
    const lastSep = Math.max(norm.lastIndexOf('/'), norm.lastIndexOf('\\'));
    if (lastSep <= 0) return '';
    const parentDir = norm.slice(0, lastSep);
    const parentLastSep = Math.max(parentDir.lastIndexOf('/'), parentDir.lastIndexOf('\\'));
    const parentName = parentLastSep >= 0 ? parentDir.slice(parentLastSep + 1) : parentDir;
    if (/^(stock|orig|original|std|standard|factory)$/i.test(parentName) && parentLastSep >= 0) {
      const grandParent = parentDir.slice(0, parentLastSep);
      return `${grandParent}${sep}Modified`;
    }
    return parentDir;
  }

  /**
   * Scan ROM binary for readable ECU part numbers, MCU banners, and ASCII strings.
   */
  function scanRomAsciiStrings(bytes, minLen = 5, maxItems = 40) {
    const arr = toUint8Array(bytes);
    if (!arr.length) return [];

    const seen = new Set();
    const hits = [];
    let start = -1;
    let buf = '';

    const flush = () => {
      if (buf.length >= minLen) {
        const trimmed = buf.trim();
        if (trimmed.length >= minLen && /[A-Za-z0-9]/.test(trimmed)) {
          const hasMeaning = /[A-Za-z]{2,}/.test(trimmed) || /\d{3,}/.test(trimmed);
          const dedupKey = trimmed.toUpperCase();
          if (hasMeaning && !seen.has(dedupKey)) {
            seen.add(dedupKey);
            const isHighlight = /(30400|KEIHIN|HONDA|PGM|RENESAS|DENSO|SH70|V850|RH850|TH-\d|\bK[0-9A-Z]{2,3}[-_])/i.test(trimmed);
            hits.push({
              offset: start,
              offsetHex: '0x' + start.toString(16).toUpperCase().padStart(5, '0'),
              text: trimmed.slice(0, 96),
              isHighlight
            });
          }
        }
      }
      start = -1;
      buf = '';
    };

    for (let i = 0; i < arr.length; i++) {
      const b = arr[i];
      if (b >= 0x20 && b <= 0x7E) {
        if (start === -1) start = i;
        if (buf.length < 120) buf += String.fromCharCode(b);
      } else {
        flush();
      }
    }
    flush();

    hits.sort((a, b) => {
      if (a.isHighlight !== b.isHighlight) return a.isHighlight ? -1 : 1;
      return a.offset - b.offset;
    });
    return hits.slice(0, maxItems);
  }

  function buildDemoHondaRomAndXdf() {
    const len = 262144; // 256 KB
    const rom = new Uint8Array(len);
    rom.fill(0xFF);

    // Renesas-like vector table header + Honda ROM footer
    rom[0] = 0xE0;
    rom[1] = 0x02;
    rom[2] = 0x4C;
    rom[3] = 0x74;
    for (let i = 0x10; i < 0x100; i += 16) {
      rom[i] = 0xE0;
      rom[i + 1] = 0x02;
    }

    // 0x5A5A5A5A trailer marker
    rom[len - 4] = 0x5A;
    rom[len - 3] = 0x5A;
    rom[len - 2] = 0x5A;
    rom[len - 1] = 0x5A;

    // Demo addresses
    const RPM_AXIS_ADDR = 0x10000; // 10 x u16le (1200 .. 11000 RPM)
    const TPS_AXIS_ADDR = 0x10020; // 10 x u8 (0 .. 100%)
    const FUEL_MAP_ADDR = 0x10100; // 10x10 u16le (X * 0.004 ms injector)
    const IGN_MAP_ADDR = 0x10200;  // 10x10 u8 (X * 0.5 - 10 deg BTDC)
    const REV_LIMIT_ADDR = 0x10400; // u16le RPM
    const IDLE_RPM_ADDR = 0x10404;  // u16le RPM
    const FLAGS_ADDR = 0x10410;     // u8 bitmask

    const rpms = [1200, 2000, 3000, 4000, 5000, 6500, 8000, 9000, 10000, 11000];
    const tpsVals = [0, 5, 12, 20, 35, 50, 65, 80, 92, 100];

    const writeU16LE = (addr, val) => {
      const v = Math.max(0, Math.min(65535, Math.round(val)));
      rom[addr] = v & 0xFF;
      rom[addr + 1] = (v >> 8) & 0xFF;
    };

    rpms.forEach((r, idx) => writeU16LE(RPM_AXIS_ADDR + idx * 2, r));
    tpsVals.forEach((t, idx) => { rom[TPS_AXIS_ADDR + idx] = t; });

    for (let r = 0; r < 10; r++) {
      for (let c = 0; c < 10; c++) {
        const rpmRatio = r / 9;
        const tpRatio = c / 9;
        const injMs = 1.65 + tpRatio * 7.8 + rpmRatio * 2.1;
        writeU16LE(FUEL_MAP_ADDR + (r * 10 + c) * 2, injMs / 0.004);

        const deg = 10 + rpmRatio * 24 - tpRatio * 6;
        rom[IGN_MAP_ADDR + (r * 10 + c)] = Math.max(0, Math.min(255, Math.round((deg + 10) / 0.5)));
      }
    }

    writeU16LE(REV_LIMIT_ADDR, 10500);
    writeU16LE(IDLE_RPM_ADDR, 1450);
    rom[FLAGS_ADDR] = 0x03; // O2 Closed Loop ON + Decel Fuel Cut ON
    // Stock bytes for Decel Pop / Backfire Patch at 0x2250
    rom[0x2250] = 0x10;
    rom[0x2251] = 0x20;
    rom[0x2252] = 0x30;
    rom[0x2253] = 0x40;

    fixHondaChecksum(rom, 0x3FFF8);

    const xdfXml = `<?xml version="1.0" encoding="utf-8"?>
<XDFFORMAT version="1.60">
  <XDFHEADER>
    <deftitle>Honda PGM-FI Keihin 256KB (Demo Template)</deftitle>
    <description>ไฟล์นิยามตารางตัวอย่างสำหรับทดลองแก้ไข .bin + .xdf (รองรับ Wave/Click/PCX/Forza รูปแบบมาตรฐาน)</description>
    <author>ProNaluedon Studio</author>
    <fileversion>1.1</fileversion>
    <BASEOFFSET offset="0" subtract="0" />
    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="1" float="0" />
    <CATEGORY index="0" name="การจ่ายน้ำมัน (Fuel)" />
    <CATEGORY index="1" name="องศาไฟจุดระเบิด (Ignition)" />
    <CATEGORY index="2" name="รอบตัด &amp; ค่าโรงงาน (Limiters &amp; Switches)" />
    <CATEGORY index="3" name="แกนรอบและคันเร่ง (RPM / TPS Axes)" />
    <CATEGORY index="4" name="ตารางหลัก (Main Maps)" />
    <CATEGORY index="5" name="รอบตัดและเดินเบา (RPM Control)" />
    <CATEGORY index="6" name="สวิตช์และแพตช์โรงงาน (Switches &amp; Patches)" />
  </XDFHEADER>
  <XDFTABLE uniqueid="0x101" flags="0x30">
    <title>Main Fuel Map (ตารางน้ำมันหลัก)</title>
    <description>ปริมาณการฉีดน้ำมันเชื้อเพลิง (ms) เทียบกับรอบเครื่องยนต์และตำแหน่งลิ้นเร่ง (TP)</description>
    <CATEGORYMEM index="0" category="1" />
    <CATEGORYMEM index="1" category="5" />
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10020" mmedelementsizebits="8" mmedcolcount="10" mmedmajorstridebits="8" />
      <units>% TP</units>
      <indexcount>10</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10000" mmedelementsizebits="16" mmedrowcount="10" mmedmajorstridebits="16" />
      <units>RPM</units>
      <indexcount>10</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10100" mmedelementsizebits="16" mmedrowcount="10" mmedcolcount="10" mmedmajorstridebits="160" />
      <units>ms</units>
      <decimalpl>2</decimalpl>
      <MATH equation="X*0.004"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <XDFTABLE uniqueid="0x102" flags="0x30">
    <title>Ignition Timing Map (ตารางองศาไฟ)</title>
    <description>องศาไฟจุดระเบิดก่อน TDC (° BTDC)</description>
    <CATEGORYMEM index="0" category="2" />
    <CATEGORYMEM index="1" category="5" />
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10020" mmedelementsizebits="8" mmedcolcount="10" mmedmajorstridebits="8" />
      <units>% TP</units>
      <indexcount>10</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10000" mmedelementsizebits="16" mmedrowcount="10" mmedmajorstridebits="16" />
      <units>RPM</units>
      <indexcount>10</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10200" mmedelementsizebits="8" mmedrowcount="10" mmedcolcount="10" mmedmajorstridebits="80" />
      <units>° BTDC</units>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.5-10"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <XDFTABLE uniqueid="0x103" flags="0x30">
    <title>RPM Axis Breakpoints (ตั้งแกนรอบ RPM)</title>
    <description>ช่วงรอบเครื่องยนต์หลักสำหรับแกน Y ของตารางน้ำมันและองศาไฟ</description>
    <CATEGORYMEM index="0" category="4" />
    <XDFAXIS id="x" uniqueid="0x0">
      <indexcount>10</indexcount>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <indexcount>1</indexcount>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10000" mmedelementsizebits="16" mmedrowcount="1" mmedcolcount="10" mmedmajorstridebits="160" />
      <units>RPM</units>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <XDFTABLE uniqueid="0x104" flags="0x30">
    <title>TPS Axis Breakpoints (ตั้งเปอร์เซ็นต์คันเร่ง TPS)</title>
    <description>ช่วงตำแหน่งลิ้นเร่ง (%) สำหรับแกน X ของตารางน้ำมันและองศาไฟ</description>
    <CATEGORYMEM index="0" category="4" />
    <XDFAXIS id="x" uniqueid="0x0">
      <indexcount>10</indexcount>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <indexcount>1</indexcount>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10020" mmedelementsizebits="8" mmedrowcount="1" mmedcolcount="10" mmedmajorstridebits="80" />
      <units>% TP</units>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>
  <XDFCONSTANT uniqueid="0x201">
    <title>Rev Limiter (รอบตัด)</title>
    <description>จำกัดรอบเครื่องยนต์สูงสุดของกล่อง (RPM)</description>
    <CATEGORYMEM index="0" category="3" />
    <CATEGORYMEM index="1" category="6" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10400" mmedelementsizebits="16" />
    <units>RPM</units>
    <decimalpl>0</decimalpl>
    <MATH equation="X"><VAR id="X" /></MATH>
  </XDFCONSTANT>
  <XDFCONSTANT uniqueid="0x202">
    <title>Idle Target RPM (รอบเดินเบาเป้าหมาย)</title>
    <description>รอบเดินเบาที่กล่อง ECU พยายามรักษาไว้</description>
    <CATEGORYMEM index="0" category="3" />
    <CATEGORYMEM index="1" category="6" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10404" mmedelementsizebits="16" />
    <units>RPM</units>
    <decimalpl>0</decimalpl>
    <MATH equation="X"><VAR id="X" /></MATH>
  </XDFCONSTANT>
  <XDFFLAG uniqueid="0x301">
    <title>O2 Closed Loop (เปิดชดเชย O2)</title>
    <description>เปิด/ปิดระบบชดเชยน้ำมันอัตโนมัติจากเซนเซอร์ O2</description>
    <CATEGORYMEM index="0" category="3" />
    <CATEGORYMEM index="1" category="7" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10410" mmedelementsizebits="8" />
    <mask>0x01</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x302">
    <title>Decel Fuel Cut (ตัดน้ำมันตอนผ่อนคันเร่ง)</title>
    <description>ตัดการจ่ายน้ำมันเมื่อปิดคันเร่งที่รอบสูง</description>
    <CATEGORYMEM index="0" category="3" />
    <CATEGORYMEM index="1" category="7" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10410" mmedelementsizebits="8" />
    <mask>0x02</mask>
  </XDFFLAG>
  <XDFPATCH uniqueid="0x401">
    <title>Decel Pop / Backfire Patch (แพตช์ยิงปังตอนยกคันเร่ง)</title>
    <description>แพตช์ตัวอย่างปรับโหมดตัดน้ำมันตอนถอนคันเร่ง (Stock 10 20 30 40 -&gt; Patch 00 00 00 00)</description>
    <CATEGORYMEM index="0" category="3" />
    <CATEGORYMEM index="1" category="7" />
    <XDFPATCHENTRY name="Decel Pop Control" address="0x2250" datasize="4" patchdata="00000000" basedata="10203040" />
  </XDFPATCH>
</XDFFORMAT>`;

    return {
      romBytes: rom,
      romFileName: 'demo_honda_keihin_256kb.bin',
      xdfXml,
      xdfFileName: 'demo_honda_keihin_256kb.xdf'
    };
  }

  /**
   * Rich 256KB Thai Honda PGM-FI Demo ROM + XDF matching classic 3-pane TunerPro tables & flags
   * (25x21 Fuel & Ignition maps, 12x10 Idle maps, Limiters, Thai Flags & Patch).
   */
  function buildThaiMotoDemoRomAndXdf() {
    const len = 262144; // 256 KB
    const rom = new Uint8Array(len);
    rom.fill(0xFF);

    rom[0] = 0xE0;
    rom[1] = 0x02;
    rom[2] = 0x4C;
    rom[3] = 0x74;
    for (let i = 0x10; i < 0x100; i += 16) {
      rom[i] = 0xE0;
      rom[i + 1] = 0x02;
    }
    rom[len - 4] = 0x5A;
    rom[len - 3] = 0x5A;
    rom[len - 2] = 0x5A;
    rom[len - 1] = 0x5A;

    const writeU16LE = (addr, val) => {
      const v = Math.max(0, Math.min(65535, Math.round(val)));
      rom[addr] = v & 0xFF;
      rom[addr + 1] = (v >> 8) & 0xFF;
    };

    // Axis breakpoints: 25 RPM rows (1000..9850), 21 TPS cols (0.0..69.9 %)
    const RPM25_ADDR = 0x10000;      // 25 x u16le = 50 B
    const TPS21_ADDR = 0x10040;      // 21 x u16le (X * 0.1) = 42 B
    const MAIN_FUEL_ADDR = 0x10100;  // 25x21 u16le (1050 B -> 0x1051A)
    const MAIN_IGN_ADDR = 0x10600;   // 25x21 u8 (525 B -> 0x1080D)

    // Fast-Idle 12x10 maps
    const IDLE_RPM12_ADDR = 0x10900; // 12 x u16le
    const IDLE_TPS10_ADDR = 0x10920; // 10 x u16le (X * 0.1)
    const IDLE_FUEL_ADDR = 0x10940;  // 12x10 u16le (240 B)
    const IDLE_IGN_ADDR = 0x10B00;   // 12x10 u8 (120 B)

    // Constants
    const REV_LIM1_ADDR = 0x10C00;   // u16le
    const REV_LIM2_ADDR = 0x10C04;   // u16le
    const IDLE_CTRL_ADDR = 0x10C08;  // u16le
    const AFR_TARGET_ADDR = 0x10C0C; // u16le (X * 0.1)

    // Flags (2 bytes bitmask)
    const FLAGS1_ADDR = 0x10C20;
    const FLAGS2_ADDR = 0x10C21;

    // Backfire Patch @ 0x2250
    rom[0x2250] = 0x10;
    rom[0x2251] = 0x20;
    rom[0x2252] = 0x30;
    rom[0x2253] = 0x40;

    const rpm25 = [
      1000, 1200, 1400, 1600, 1800, 2000, 2250, 2600, 3000, 3400,
      3750, 4000, 4250, 4500, 4750, 5000, 5250, 5500, 5750, 6000,
      6500, 7000, 7750, 8800, 9850
    ];
    const tps21Tenths = [
      0, 4, 6, 10, 15, 20, 30, 40, 50, 60,
      70, 80, 100, 120, 140, 160, 200, 250, 300, 450, 699
    ];

    rpm25.forEach((r, idx) => writeU16LE(RPM25_ADDR + idx * 2, r));
    tps21Tenths.forEach((tp, idx) => writeU16LE(TPS21_ADDR + idx * 2, tp));

    for (let r = 0; r < 25; r++) {
      const rpmRatio = r / 24;
      for (let c = 0; c < 21; c++) {
        const tpRatio = c / 20;
        const peak = Math.exp(-Math.pow((rpmRatio - 0.52) / 0.36, 2)) * 1.45;
        const fuelMs = 1.04 + tpRatio * 7.85 + peak * (0.35 + tpRatio * 0.65) + (1 - rpmRatio) * 1.2 * (1 - tpRatio * 0.5);
        writeU16LE(MAIN_FUEL_ADDR + (r * 21 + c) * 2, fuelMs / 0.004);

        const ignDeg = 10.0 + Math.sin(rpmRatio * Math.PI * 0.85) * 23.5 - tpRatio * 6.5;
        rom[MAIN_IGN_ADDR + (r * 21 + c)] = Math.max(0, Math.min(255, Math.round((ignDeg + 10) / 0.5)));
      }
    }

    const idleRpm12 = [900, 1100, 1300, 1450, 1650, 1900, 2200, 2500, 2900, 3300, 3800, 4300];
    const idleTps10 = [0, 3, 6, 10, 15, 22, 30, 40, 55, 80];
    idleRpm12.forEach((r, idx) => writeU16LE(IDLE_RPM12_ADDR + idx * 2, r));
    idleTps10.forEach((tp, idx) => writeU16LE(IDLE_TPS10_ADDR + idx * 2, tp));
    for (let r = 0; r < 12; r++) {
      for (let c = 0; c < 10; c++) {
        const fuelMs = 1.55 + (c / 9) * 2.8 + (r / 11) * 0.9;
        writeU16LE(IDLE_FUEL_ADDR + (r * 10 + c) * 2, fuelMs / 0.004);
        const deg = 11.0 + (r / 11) * 12.0 - (c / 9) * 3.0;
        rom[IDLE_IGN_ADDR + (r * 10 + c)] = Math.max(0, Math.min(255, Math.round((deg + 10) / 0.5)));
      }
    }

    writeU16LE(REV_LIM1_ADDR, 10500);
    writeU16LE(REV_LIM2_ADDR, 10800);
    writeU16LE(IDLE_CTRL_ADDR, 1450);
    writeU16LE(AFR_TARGET_ADDR, 132);
    rom[FLAGS1_ADDR] = 0x5F; // O2#1 ON, ECT ON, TP ON, IAT ON, LTFT ON, Fuel Cut ON
    rom[FLAGS2_ADDR] = 0x00; // ยกเลิกขาตั้ง/ปลดมัดสตาร์ท/ล็อคโหมด OFF initially

    fixHondaChecksum(rom, 0x3FFF8);

    const xdfXml = `<?xml version="1.0" encoding="utf-8"?>
<XDFFORMAT version="1.60">
  <XDFHEADER>
    <deftitle>Honda PGM-FI 256KB Thai Pro Template (K3MH Style)</deftitle>
    <description>ไฟล์ตัวอย่าง Honda 256KB โครงสร้างตารางและสวิตช์ภาษาไทยสำหรับปรับจูน 3 ช่อง (TPS vs RPM 25x21, ไฟหลัก, รอบตัด, O2/ขาตั้ง)</description>
    <author>ProNaluedon Studio</author>
    <fileversion>2.0</fileversion>
    <BASEOFFSET offset="0" subtract="0" />
    <DEFAULTS datasizeinbits="8" sigdigits="2" outputtype="1" signed="0" lsbfirst="1" float="0" />
    <CATEGORY index="0" name="การจ่ายน้ำมัน (Fuel)" />
    <CATEGORY index="1" name="องศาไฟจุดระเบิด (Ignition)" />
    <CATEGORY index="2" name="รอบตัดและตั้งค่าเครื่อง (Limiters)" />
    <CATEGORY index="3" name="แกนรอบและคันเร่ง (Axes)" />
    <CATEGORY index="4" name="สวิตช์และเซ็นเซอร์ (Flags)" />
  </XDFHEADER>

  <XDFTABLE uniqueid="0x101" flags="0x30">
    <title>TPS vs RPM Load - หลัก</title>
    <description>ตารางจ่ายน้ำมันหลัก (ms) เทียบกับรอบเครื่องยนต์ (RPM) และตำแหน่งลิ้นเร่ง (% TP)</description>
    <CATEGORYMEM index="0" category="1" />
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10040" mmedelementsizebits="16" mmedcolcount="21" mmedmajorstridebits="16" />
      <units>% TP</units>
      <indexcount>21</indexcount>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.1"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10000" mmedelementsizebits="16" mmedrowcount="25" mmedmajorstridebits="16" />
      <units>RPM</units>
      <indexcount>25</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10100" mmedelementsizebits="16" mmedrowcount="25" mmedcolcount="21" mmedmajorstridebits="336" />
      <units>ms</units>
      <decimalpl>3</decimalpl>
      <MATH equation="X*0.004"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <XDFTABLE uniqueid="0x102" flags="0x30">
    <title>Ignition :ไฟ-หลัก</title>
    <description>ตารางองศาไฟจุดระเบิดหลัก (° BTDC)</description>
    <CATEGORYMEM index="0" category="2" />
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10040" mmedelementsizebits="16" mmedcolcount="21" mmedmajorstridebits="16" />
      <units>% TP</units>
      <indexcount>21</indexcount>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.1"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10000" mmedelementsizebits="16" mmedrowcount="25" mmedmajorstridebits="16" />
      <units>RPM</units>
      <indexcount>25</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10600" mmedelementsizebits="8" mmedrowcount="25" mmedcolcount="21" mmedmajorstridebits="168" />
      <units>° BTDC</units>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.5-10"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <XDFTABLE uniqueid="0x103" flags="0x30">
    <title>TPS vs RPM Fast-Idle - เดินเบา</title>
    <description>ตารางชดเชยน้ำมันช่วงเดินเบาและวอร์มเครื่อง</description>
    <CATEGORYMEM index="0" category="1" />
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10920" mmedelementsizebits="16" mmedcolcount="10" mmedmajorstridebits="16" />
      <units>% TP</units>
      <indexcount>10</indexcount>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.1"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10900" mmedelementsizebits="16" mmedrowcount="12" mmedmajorstridebits="16" />
      <units>RPM</units>
      <indexcount>12</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10940" mmedelementsizebits="16" mmedrowcount="12" mmedcolcount="10" mmedmajorstridebits="160" />
      <units>ms</units>
      <decimalpl>3</decimalpl>
      <MATH equation="X*0.004"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <XDFTABLE uniqueid="0x104" flags="0x30">
    <title>Ignition :ไฟ-เดินเบา</title>
    <description>องศาไฟช่วงรอบเดินเบาและออกตัว</description>
    <CATEGORYMEM index="0" category="2" />
    <XDFAXIS id="x" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10920" mmedelementsizebits="16" mmedcolcount="10" mmedmajorstridebits="16" />
      <units>% TP</units>
      <indexcount>10</indexcount>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.1"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="y" uniqueid="0x0">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10900" mmedelementsizebits="16" mmedrowcount="12" mmedmajorstridebits="16" />
      <units>RPM</units>
      <indexcount>12</indexcount>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10B00" mmedelementsizebits="8" mmedrowcount="12" mmedcolcount="10" mmedmajorstridebits="80" />
      <units>° BTDC</units>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.5-10"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <XDFTABLE uniqueid="0x105" flags="0x30">
    <title>TPS</title>
    <description>แกนเปอร์เซ็นต์คันเร่ง (% TP) ของตารางหลัก</description>
    <CATEGORYMEM index="0" category="4" />
    <XDFAXIS id="x"><indexcount>21</indexcount></XDFAXIS>
    <XDFAXIS id="y"><indexcount>1</indexcount></XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10040" mmedelementsizebits="16" mmedrowcount="1" mmedcolcount="21" mmedmajorstridebits="336" />
      <units>% TP</units>
      <decimalpl>1</decimalpl>
      <MATH equation="X*0.1"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <XDFTABLE uniqueid="0x106" flags="0x30">
    <title>RPM</title>
    <description>แกนรอบเครื่องยนต์ (RPM) ของตารางหลัก</description>
    <CATEGORYMEM index="0" category="4" />
    <XDFAXIS id="x"><indexcount>25</indexcount></XDFAXIS>
    <XDFAXIS id="y"><indexcount>1</indexcount></XDFAXIS>
    <XDFAXIS id="z">
      <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10000" mmedelementsizebits="16" mmedrowcount="1" mmedcolcount="25" mmedmajorstridebits="400" />
      <units>RPM</units>
      <decimalpl>0</decimalpl>
      <MATH equation="X"><VAR id="X" /></MATH>
    </XDFAXIS>
  </XDFTABLE>

  <XDFCONSTANT uniqueid="0x201">
    <title>Limitter #1 (รอบตัดหลัก)</title>
    <description>รอบตัดเครื่องยนต์หลัก (RPM)</description>
    <CATEGORYMEM index="0" category="3" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10C00" mmedelementsizebits="16" />
    <units>RPM</units>
    <decimalpl>0</decimalpl>
    <MATH equation="X"><VAR id="X" /></MATH>
  </XDFCONSTANT>
  <XDFCONSTANT uniqueid="0x202">
    <title>Limitter #2 (รอบตัดสำรอง)</title>
    <description>รอบตัดเพดานที่ 2 (RPM)</description>
    <CATEGORYMEM index="0" category="3" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10C04" mmedelementsizebits="16" />
    <units>RPM</units>
    <decimalpl>0</decimalpl>
    <MATH equation="X"><VAR id="X" /></MATH>
  </XDFCONSTANT>
  <XDFCONSTANT uniqueid="0x203">
    <title>Idle Control รอบตัดเดินเบา</title>
    <description>รอบเดินเบาเป้าหมาย (RPM)</description>
    <CATEGORYMEM index="0" category="3" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10C08" mmedelementsizebits="16" />
    <units>RPM</units>
    <decimalpl>0</decimalpl>
    <MATH equation="X"><VAR id="X" /></MATH>
  </XDFCONSTANT>
  <XDFCONSTANT uniqueid="0x204">
    <title>คุมAF (Target AFR)</title>
    <description>เป้าหมายส่วนผสมอากาศ/น้ำมัน</description>
    <CATEGORYMEM index="0" category="1" />
    <EMBEDDEDDATA mmedtypeflags="0x02" mmedaddress="0x10C0C" mmedelementsizebits="16" />
    <units>AFR</units>
    <decimalpl>1</decimalpl>
    <MATH equation="X*0.1"><VAR id="X" /></MATH>
  </XDFCONSTANT>

  <XDFFLAG uniqueid="0x301">
    <title>O2 SENSOR #1</title>
    <description>เปิด/ปิดการทำงานของเซ็นเซอร์ O2 และ Closed-Loop</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C20" mmedelementsizebits="8" />
    <mask>0x01</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x302">
    <title>ECT SENSOR</title>
    <description>เปิด/ปิดการตรวจเช็กโค้ดเซ็นเซอร์อุณหภูมิเครื่อง</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C20" mmedelementsizebits="8" />
    <mask>0x02</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x303">
    <title>TP sensor</title>
    <description>เปิด/ปิดการตรวจเช็กเซ็นเซอร์เร่ง (TPS)</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C20" mmedelementsizebits="8" />
    <mask>0x04</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x304">
    <title>IAT SENSOR</title>
    <description>เปิด/ปิดการตรวจเช็กเซ็นเซอร์อุณหภูมิไอดี</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C20" mmedelementsizebits="8" />
    <mask>0x08</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x305">
    <title>LTFT</title>
    <description>เปิด/ปิดการเรียนรู้ชดเชยระยะยาว (Long Term Fuel Trim)</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C20" mmedelementsizebits="8" />
    <mask>0x10</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x306">
    <title>ยกเลิกขาตั้ง</title>
    <description>เปิดเพื่อยกเลิกสวิตช์ตัดการทำงานขาตั้งข้าง</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C21" mmedelementsizebits="8" />
    <mask>0x01</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x307">
    <title>ปลดมัดสตาร์ท #1</title>
    <description>ปิดการตรวจเช็กมัดไฟ/รีเลย์สตาร์ท</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C21" mmedelementsizebits="8" />
    <mask>0x02</mask>
  </XDFFLAG>
  <XDFFLAG uniqueid="0x308">
    <title>ล็อคโหมด#1</title>
    <description>เปิดเพื่อล็อคโหมดจ่ายน้ำมัน</description>
    <CATEGORYMEM index="0" category="5" />
    <EMBEDDEDDATA mmedtypeflags="0x00" mmedaddress="0x10C21" mmedelementsizebits="8" />
    <mask>0x04</mask>
  </XDFFLAG>
  <XDFPATCH uniqueid="0x401">
    <title>Decel Pop / Backfire Patch (แพตช์ยิงปังตอนยกคันเร่ง)</title>
    <description>แพตช์ปรับโหมดตัดน้ำมันตอนถอนคันเร่ง (Stock 10 20 30 40 -&gt; Patch 00 00 00 00)</description>
    <CATEGORYMEM index="0" category="5" />
    <XDFPATCHENTRY name="Decel Pop Control" address="0x2250" datasize="4" patchdata="00000000" basedata="10203040" />
  </XDFPATCH>
</XDFFORMAT>`;

    return {
      romBytes: rom,
      romFileName: 'demo_honda_k3mh_256kb_thai.bin',
      xdfXml,
      xdfFileName: 'demo_honda_k3mh_256kb_thai.xdf'
    };
  }

  return {
    HONDA_ROM_SIZES,
    defaultChecksumOffsetForSize,
    checksum8bitHonda,
    validateHondaChecksum,
    crc32Hex,
    findBytesInRom,
    inspectHondaRom,
    fixHondaChecksum,
    compareRawBins,
    suggestNextTunedFileName,
    extractEcuCode,
    classifyRomVariant,
    findMatchingXdfs,
    findMatchingStockBin,
    resolveModifiedSaveDir,
    scanRomAsciiStrings,
    buildDemoHondaRomAndXdf,
    buildThaiMotoDemoRomAndXdf
  };
}));
