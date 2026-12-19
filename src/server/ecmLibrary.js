'use strict';

const fs = require('fs');
const path = require('path');
const HondaRom = require('../core/hondaRom');
const HondaEcuDb = require('../core/hondaEcuDb');
const XdfParser = require('../core/xdfParser');

const ALLOWED_EXTS = new Set(['.bin', '.xdf']);
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB max per ECU .bin/.xdf

function sanitizeFileName(rawName) {
  const base = path.basename(String(rawName || '').trim());
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.+/g, '.');
  return cleaned || `file_${Date.now()}.bin`;
}

function normalizeEcmidCompact(ecmidInput) {
  return String(ecmidInput || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
}

function formatSpacedEcmid(compact) {
  if (!compact) return '-';
  const pairs = compact.match(/.{1,2}/g);
  return pairs ? pairs.join(' ') : compact;
}

function buildPartNumber(cat) {
  const v = String((cat && cat.vendor) || '').toLowerCase();
  const prefix = v === 'keihin' ? '38770' : (v === 'shindengen' ? '30400' : '');
  return prefix ? `${prefix}-${cat.partCode}` : cat.partCode;
}

/**
 * Shared 111-model Honda ECM Library manager for both Web Server and Electron Desktop.
 */
function createEcmLibrary({ libraryDir }) {
  const dir = path.resolve(libraryDir);
  const indexPath = path.join(dir, 'index.json');

  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
  }

  function loadIndex() {
    try {
      if (!fs.existsSync(indexPath)) return {};
      const parsed = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function saveIndex(idxObj) {
    ensureDir();
    fs.writeFileSync(indexPath, JSON.stringify(idxObj || {}, null, 2), 'utf8');
  }

  function scanLooseFiles() {
    const files = [];
    try {
      if (!fs.existsSync(dir)) return files;
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!ent.isFile()) continue;
        const ext = path.extname(ent.name).toLowerCase();
        if (!ALLOWED_EXTS.has(ext)) continue;
        files.push({
          fileName: ent.name,
          ext,
          kind: ext === '.xdf' ? 'xdf' : 'bin',
          upperName: ent.name.toUpperCase()
        });
      }
    } catch (_) {}
    return files;
  }

  function isSafeStoredFile(fileName) {
    if (!fileName || typeof fileName !== 'string') return false;
    if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\')) return false;
    if (path.basename(fileName) !== fileName) return false;
    const ext = path.extname(fileName).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) return false;
    const full = path.resolve(dir, fileName);
    if (!full.startsWith(dir + path.sep)) return false;
    return fs.existsSync(full) && fs.statSync(full).isFile();
  }

  function buildKeyForCatalogItem(cat, allCatalog) {
    const compact = normalizeEcmidCompact(cat.ecmid);
    // Keep unique key per entry if multiple partCodes share an ECMID
    const duplicates = allCatalog.filter((c) => normalizeEcmidCompact(c.ecmid) === compact).length;
    if (duplicates > 1) {
      return `${compact}__${String(cat.partCode || '').toUpperCase()}`;
    }
    return compact;
  }

  function listCatalog() {
    const idx = loadIndex();
    const looseFiles = scanLooseFiles();
    const catalog = HondaEcuDb.HONDA_ECU_CATALOG || [];

    const entries = catalog.map((cat) => {
      const ecmidCompact = normalizeEcmidCompact(cat.ecmid);
      const uniqueKey = buildKeyForCatalogItem(cat, catalog);
      const rec = idx[uniqueKey] || idx[ecmidCompact] || {};

      let binFile = rec.binFile && isSafeStoredFile(rec.binFile) ? rec.binFile : '';
      let xdfFile = rec.xdfFile && isSafeStoredFile(rec.xdfFile) ? rec.xdfFile : '';

      // Auto-discover files placed directly into data/ecm-library/
      if (!binFile || !xdfFile) {
        const partUpper = String(cat.partCode || '').toUpperCase();
        const codeNoDash = partUpper.replace(/[^A-Z0-9]/g, '');
        for (const f of looseFiles) {
          const compactMatch = ecmidCompact && f.upperName.includes(ecmidCompact);
          const partMatch = partUpper && (f.upperName.includes(partUpper) || f.upperName.replace(/[^A-Z0-9]/g, '').includes(codeNoDash));
          if (!compactMatch && !partMatch) continue;
          if (f.kind === 'bin' && !binFile) binFile = f.fileName;
          if (f.kind === 'xdf' && !xdfFile) xdfFile = f.fileName;
        }
      }

      const hasBin = Boolean(binFile);
      const hasXdf = Boolean(xdfFile);
      return {
        key: uniqueKey,
        ecmidCompact,
        ecmidHex: formatSpacedEcmid(ecmidCompact),
        partCode: cat.partCode,
        partNumber: buildPartNumber(cat),
        model: cat.model,
        vendor: cat.vendor,
        sizeKb: cat.romKb,
        year: cat.years,
        signal: cat.signal || 'K-LINE',
        binFile,
        xdfFile,
        hasBin,
        hasXdf,
        ready: hasBin || hasXdf,
        notes: rec.notes || '',
        updatedAt: rec.updatedAt || null
      };
    });

    const readyCount = entries.filter((e) => e.ready).length;
    return {
      ok: true,
      totalModels: entries.length,
      readyCount,
      entries
    };
  }

  function readLibraryFile(fileName, options = {}) {
    if (!fileName || typeof fileName !== 'string') {
      return { ok: false, error: 'ไม่ได้ระบุชื่อไฟล์' };
    }
    if (fileName.includes('..') || fileName.includes('/') || fileName.includes('\\') || path.basename(fileName) !== fileName) {
      return { ok: false, error: 'ชื่อไฟล์ไม่ถูกต้อง (ปฏิเสธ Path Traversal)' };
    }
    const ext = path.extname(fileName).toLowerCase();
    if (!ALLOWED_EXTS.has(ext)) {
      return { ok: false, error: 'อนุญาตเฉพาะไฟล์ .bin และ .xdf เท่านั้น' };
    }
    const full = path.resolve(dir, fileName);
    if (!full.startsWith(dir + path.sep) || !fs.existsSync(full)) {
      return { ok: false, error: 'ไม่พบไฟล์ในคลัง ECM Library' };
    }
    const stat = fs.statSync(full);
    if (!stat.isFile()) {
      return { ok: false, error: 'เส้นทางไม่ใช่ไฟล์' };
    }

    const buf = fs.readFileSync(full);
    if (options.asText) {
      return {
        ok: true,
        fileName,
        text: XdfParser.decodeXdfBytes(buf)
      };
    }
    return {
      ok: true,
      fileName,
      sizeBytes: buf.length,
      bytes: Array.from(buf)
    };
  }

  function uploadLibraryFile({ key = '', ecmidCompact = '', partCode = '', kind = '', fileName = '', base64Data = '', bytes = null, notes = '', enforceExpectedSize = false } = {}) {
    const normKind = String(kind || '').toLowerCase();
    if (normKind !== 'bin' && normKind !== 'xdf') {
      return { ok: false, error: 'kind ต้องเป็น "bin" หรือ "xdf"' };
    }
    const normEcmid = normalizeEcmidCompact(ecmidCompact);
    const catalog = HondaEcuDb.HONDA_ECU_CATALOG || [];
    const targetCat = catalog.find((c) => {
      if (key && buildKeyForCatalogItem(c, catalog) === key) return true;
      if (partCode && c.partCode.toUpperCase() === String(partCode).toUpperCase()) return true;
      return normEcmid && normalizeEcmidCompact(c.ecmid) === normEcmid;
    });
    if (!targetCat) {
      return { ok: false, error: 'ไม่พบรุ่นกล่อง ECU ที่เลือกในฐานข้อมูล 111 รุ่น' };
    }

    let rawBuf;
    if (base64Data) {
      const cleanB64 = String(base64Data).replace(/^data:[^;]+;base64,/, '');
      rawBuf = Buffer.from(cleanB64, 'base64');
    } else if (Array.isArray(bytes) || ArrayBuffer.isView(bytes)) {
      rawBuf = Buffer.from(bytes);
    } else {
      return { ok: false, error: 'ไม่มีข้อมูลไฟล์ที่อัปโหลด' };
    }

    if (!rawBuf.length) {
      return { ok: false, error: 'ไฟล์ที่อัปโหลดว่างเปล่า (0 bytes)' };
    }
    if (rawBuf.length > MAX_UPLOAD_BYTES) {
      return { ok: false, error: `ขนาดไฟล์เกินขีดจำกัด ${(MAX_UPLOAD_BYTES / (1024 * 1024)).toFixed(0)} MB` };
    }

    if (enforceExpectedSize && normKind === 'bin') {
      const expKb = Number(targetCat.romKb || 0);
      const expBytes = expKb * 1024;
      if (expBytes > 0 && rawBuf.length !== expBytes) {
        return {
          ok: false,
          sizeMismatch: true,
          expectedBytes: expBytes,
          actualBytes: rawBuf.length,
          error: `ขนาดไฟล์ .bin ไม่ตรงกับรุ่น ${targetCat.model} (${targetCat.partCode}): ไฟล์ที่เลือกมีขนาด ${(rawBuf.length / 1024).toFixed(1)} KB แต่กล่องรุ่นนี้ต้องเป็น ${expKb} KB (${expBytes.toLocaleString()} bytes) เท่านั้น`
        };
      }
      const insp = HondaRom.inspectHondaRom(new Uint8Array(rawBuf));
      if (insp && insp.isCorruptOrBlank) {
        return { ok: false, error: 'ไฟล์ .bin ที่เลือกว่างเปล่าทั้งหมด (0xFF/0x00) — ปฏิเสธการบันทึกเข้าคลัง' };
      }
    }

    const sanitized = sanitizeFileName(fileName || `${targetCat.partCode}.${normKind}`);
    const ext = path.extname(sanitized).toLowerCase();
    const expectedExt = normKind === 'xdf' ? '.xdf' : '.bin';
    if (ext && ext !== expectedExt) {
      return { ok: false, error: `อนุญาตเฉพาะไฟล์ ${expectedExt} เท่านั้น` };
    }
    const finalBase = ext === expectedExt ? sanitized : `${sanitized}${expectedExt}`;

    const catEcmid = normalizeEcmidCompact(targetCat.ecmid);
    const prefix = `${catEcmid}_${targetCat.partCode}_`;
    const storedName = finalBase.toUpperCase().startsWith(catEcmid)
      ? finalBase
      : sanitizeFileName(`${prefix}${finalBase}`);

    const targetPath = path.resolve(dir, storedName);
    if (!targetPath.startsWith(dir + path.sep)) {
      return { ok: false, error: 'ชื่อไฟล์ไม่ปลอดภัย' };
    }

    // Validate XDF XML if kind === 'xdf' (also detects encrypted XDF cleanly)
    if (normKind === 'xdf') {
      const xdfText = XdfParser.decodeXdfBytes(rawBuf);
      XdfParser.parseXdf(xdfText);
    }

    ensureDir();
    fs.writeFileSync(targetPath, rawBuf);

    const idx = loadIndex();
    const storeKey = buildKeyForCatalogItem(targetCat, catalog);
    const existing = idx[storeKey] || {};
    const prevFile = normKind === 'bin' ? existing.binFile : existing.xdfFile;
    if (normKind === 'bin') existing.binFile = storedName;
    else existing.xdfFile = storedName;
    if (notes) existing.notes = String(notes).trim();
    existing.updatedAt = Date.now();
    idx[storeKey] = existing;
    saveIndex(idx);

    // Clean up replaced old file if no other catalog entry references it
    if (prevFile && prevFile !== storedName && isSafeStoredFile(prevFile)) {
      const stillUsed = Object.values(idx).some((r) => r && (r.binFile === prevFile || r.xdfFile === prevFile));
      if (!stillUsed) {
        try { fs.unlinkSync(path.resolve(dir, prevFile)); } catch (_) {}
      }
    }

    const catalogAfter = listCatalog();
    const updatedEntry = catalogAfter.entries.find((e) => e.key === storeKey) || null;
    return {
      ok: true,
      fileName: storedName,
      entry: updatedEntry
    };
  }

  function deleteLibraryFile({ key = '', ecmidCompact = '', partCode = '', kind = 'both' } = {}) {
    const normEcmid = normalizeEcmidCompact(ecmidCompact);
    const catalog = HondaEcuDb.HONDA_ECU_CATALOG || [];
    const targetCat = catalog.find((c) => {
      if (key && buildKeyForCatalogItem(c, catalog) === key) return true;
      if (partCode && c.partCode.toUpperCase() === String(partCode).toUpperCase()) return true;
      return normEcmid && normalizeEcmidCompact(c.ecmid) === normEcmid;
    });
    if (!targetCat) {
      return { ok: false, error: 'ไม่พบรุ่นกล่อง ECU ในคลัง' };
    }

    const storeKey = buildKeyForCatalogItem(targetCat, catalog);
    const idx = loadIndex();
    const rec = idx[storeKey];
    if (!rec) return { ok: true, deletedFiles: [] };

    const candidates = [];
    if ((kind === 'bin' || kind === 'both') && rec.binFile) {
      candidates.push(rec.binFile);
      delete rec.binFile;
    }
    if ((kind === 'xdf' || kind === 'both') && rec.xdfFile) {
      candidates.push(rec.xdfFile);
      delete rec.xdfFile;
    }

    if (!rec.binFile && !rec.xdfFile) {
      delete idx[storeKey];
    } else {
      rec.updatedAt = Date.now();
      idx[storeKey] = rec;
    }
    saveIndex(idx);

    const deletedFiles = [];
    for (const fname of candidates) {
      if (!isSafeStoredFile(fname)) continue;
      const stillReferenced = Object.values(idx).some((r) => r && (r.binFile === fname || r.xdfFile === fname));
      if (!stillReferenced) {
        try {
          fs.unlinkSync(path.resolve(dir, fname));
          deletedFiles.push(fname);
        } catch (_) {}
      }
    }

    return { ok: true, deletedFiles };
  }

  return {
    libraryDir: dir,
    listCatalog,
    readLibraryFile,
    uploadLibraryFile,
    deleteLibraryFile
  };
}

module.exports = {
  createEcmLibrary,
  sanitizeFileName
};
