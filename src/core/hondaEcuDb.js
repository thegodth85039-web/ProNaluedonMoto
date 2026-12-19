(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./hondaRom'),
      require('./obdProtocol'),
      require('./ecm_database.json')
    );
  } else {
    let loadedJson = root.EcmDatabaseJson || null;
    if (!loadedJson && typeof XMLHttpRequest !== 'undefined') {
      const urls = [];
      try {
        if (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) {
          urls.push(new URL('ecm_database.json', document.currentScript.src).href);
        }
      } catch (_) {}
      urls.push('../core/ecm_database.json', './core/ecm_database.json', '/src/core/ecm_database.json');
      for (const u of urls) {
        try {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', u, false);
          xhr.send(null);
          if ((xhr.status === 200 || xhr.status === 0) && xhr.responseText) {
            const parsed = JSON.parse(xhr.responseText);
            if (parsed && Array.isArray(parsed.ecus)) {
              loadedJson = parsed;
              break;
            }
          }
        } catch (_) {}
      }
    }
    root.HondaEcuDb = factory(root.HondaRom, root.ObdProtocol, loadedJson);
  }
}(typeof self !== 'undefined' ? self : this, function (HondaRom, ObdProtocol, rawEcmDatabaseJson) {
  'use strict';

  const HONDA_MODEL_FAMILIES = {
    // Scooters (Shindengen 30400)
    K0WF: { model: 'Honda ADV 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K0WL: { model: 'Honda ADV 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K0WM: { model: 'Honda ADV 160', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K0W: { model: 'Honda ADV 150 / ADV 160', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K60F: { model: 'Honda Click 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K60S: { model: 'Honda Click 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K60: { model: 'Honda Click 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    KZR: { model: 'Honda Click 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K2VH: { model: 'Honda Click 125i', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K59K: { model: 'Honda Click 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K59: { model: 'Honda Click 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K2SF: { model: 'Honda Click 160i', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K2SN: { model: 'Honda Click 160i', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K2V: { model: 'Honda Click 125i / 160i', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K3MF: { model: 'Honda Giorno+ 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K3MH: { model: 'Honda Giorno+ 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K3M: { model: 'Honda Giorno+ 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K2TA: { model: 'Honda Lead 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K2TG: { model: 'Honda Lead 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K2TK: { model: 'Honda Lead 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K2T: { model: 'Honda Lead 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K12M: { model: 'Honda Lead 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K12: { model: 'Honda Lead 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K50A: { model: 'Honda Moove 110', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    KWN: { model: 'Honda PCX 125', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 64 },
    K35: { model: 'Honda PCX 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 128 },
    K36F: { model: 'Honda PCX 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K36S: { model: 'Honda PCX 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K97F: { model: 'Honda PCX 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K36: { model: 'Honda PCX 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K97: { model: 'Honda PCX 150', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K1ZF: { model: 'Honda PCX 160', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K1ZP: { model: 'Honda PCX 160', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K1ZT: { model: 'Honda PCX 160', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K1Z: { model: 'Honda PCX 160', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 384 },
    K20J: { model: 'Honda Zoomer-X', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 256 },
    K44: { model: 'Honda Zoomer-X / Beat', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 64 },
    K81: { model: 'Honda Beat Street / Icon', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 128 },
    K1A: { model: 'Honda Moove / Scoopy', defaultVendor: 'Shindengen', defaultPrefix: '30400', defaultRomKb: 64 },

    // Underbone / Scooter / Sport (Keihin 38770)
    KVB: { model: 'Honda Click 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 48 },
    K16: { model: 'Honda Scoopy-i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 48 },
    KYT: { model: 'Honda Scoopy-i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 56 },
    K2F: { model: 'Honda Scoopy-i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    K93: { model: 'Honda Scoopy-i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    K20: { model: 'Honda Zoomer-X', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    KWW: { model: 'Honda Wave 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 48 },
    K03: { model: 'Honda Wave 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K58M: { model: 'Honda Wave 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K58: { model: 'Honda Wave 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K2J: { model: 'Honda Wave 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    KWB: { model: 'Honda Wave 110i / Dream 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    KYZ: { model: 'Honda Wave 125i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    KYL: { model: 'Honda Wave 125i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 56 },
    K73: { model: 'Honda Wave 125i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K3F: { model: 'Honda Wave 125i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    KZV: { model: 'Honda Dream 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K76: { model: 'Honda Dream 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K1M: { model: 'Honda Dream 110i', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K0G: { model: 'Honda Super Cub C125', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    K2E: { model: 'Honda CT125', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K2W: { model: 'Honda Dax 125', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    K0F: { model: 'Honda Monkey 125', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    K26: { model: 'Honda MSX 125', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K26G: { model: 'Honda MSX 125 (Grom)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    K26B: { model: 'Honda MSX 125 SF', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K56: { model: 'Honda Sonic 150R / Winner 150 / GTR 150', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    KPP: { model: 'Honda CBR150R', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 56 },
    K45: { model: 'Honda CBR 150R', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    K45G: { model: 'Honda CBR 150R (Facelift)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K45N: { model: 'Honda CBR 150R (K45N)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K45R: { model: 'Honda CBR 150R (รุ่นใหม่ USD)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    K94: { model: 'Honda CB150R', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    K15: { model: 'Honda CB150R StreetFire', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K15G: { model: 'Honda CB150R StreetFire (Gen 2)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K15M: { model: 'Honda CB150R StreetFire (K15M)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    K64: { model: 'Honda CBR250RR', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    KYJ: { model: 'Honda CBR 250 R', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 56 },
    K33: { model: 'Honda CBR300R & CB300F', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K0A: { model: 'Honda CB300R Neo Sports Cafe', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    KYK: { model: 'Honda CRF110F', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 64 },
    KZZJ: { model: 'Honda CRF 250 Rally', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    KZZ: { model: 'Honda CRF250L / M / Rally', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K1T: { model: 'Honda CRF300L & Rally', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 96 },
    K04: { model: 'Honda Forza 300', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 128 },
    K0B: { model: 'Honda Forza 300 (Gen 2)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    K1B: { model: 'Honda Forza 350', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    MGZ: { model: 'Honda CB500F / CBR500R / CB500X', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    MJW: { model: 'Honda CBR500R / CB500X (MJW)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    MKP: { model: 'Honda CB500 / CBR500 (MKP)', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 256 },
    MJE: { model: 'Honda CBR650F / CB650F', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 512 },
    MKN: { model: 'Honda CBR650R / CB650R', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 512 },
    MKJ: { model: 'Honda CB1000R', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 512 },
    MLA: { model: 'Honda X-ADV 750 / Forza 750', defaultVendor: 'Keihin', defaultPrefix: '38770', defaultRomKb: 512 }
  };

  // Single Source of Truth loaded directly from src/core/ecm_database.json (111 models)
  const ECM_DATABASE_JSON = (rawEcmDatabaseJson && Array.isArray(rawEcmDatabaseJson.ecus))
    ? rawEcmDatabaseJson
    : { note: 'ecm_database.json not loaded', count: 0, ecus: [] };

  const HONDA_ECU_CATALOG = ECM_DATABASE_JSON.ecus.map((row) => {
    const mfr = String(row.manufacturer || '').trim().toUpperCase();
    const partCode = String(row.part_code || '').trim().toUpperCase();
    const ecmId = String(row.ecm_id || '').trim().toUpperCase();
    const ecmBytes = String(row.ecm_bytes || '').trim().toUpperCase();
    return {
      model: String(row.model || '').trim(),
      part_code: partCode,
      partCode,
      ecm_id: ecmId,
      ecmid: ecmId,
      ecm_bytes: ecmBytes,
      manufacturer: mfr,
      vendor: mfr,
      rom_kb: Number(row.rom_kb) || 0,
      romKb: Number(row.rom_kb) || 0,
      years: String(row.years || '').trim(),
      signal: 'K-LINE'
    };
  });

  /**
   * Normalize Honda Part Code between short catalog form ("K3MH-T71") and full OEM form ("30400-K3MH-T71" / "38770-K3F-T01").
   * Never guesses prefixes or models; only standardizes casing, whitespace, and hyphen delimiters.
   */
  function normalizePartCode(input) {
    const clean = String(input || '').trim().toUpperCase().replace(/[_\s]+/g, '-').replace(/-+/g, '-');
    if (!clean) {
      return { valid: false, prefix: '', shortCode: '', fullPartCode: '' };
    }
    const fullM = clean.match(/^(38770|30400)-([A-Z0-9]{2,5}-[A-Z0-9]{2,4})$/);
    if (fullM) {
      return {
        valid: true,
        prefix: fullM[1],
        shortCode: fullM[2],
        fullPartCode: `${fullM[1]}-${fullM[2]}`
      };
    }
    const shortM = clean.match(/^([A-Z0-9]{2,5}-[A-Z0-9]{2,4})$/);
    if (shortM) {
      return {
        valid: true,
        prefix: '',
        shortCode: shortM[1],
        fullPartCode: shortM[1]
      };
    }
    return { valid: false, prefix: '', shortCode: '', fullPartCode: '' };
  }

  /**
   * Audit ecm_database.json (111-model Honda ECU catalog) on load:
   * - Every ecm_id MUST be strictly 10 uppercase hex chars starting with "01" (/^01[0-9A-F]{8}$/)
   * - Every ecm_bytes (if present) MUST match ecm_id spaced as "01 XX XX XX XX"
   * - Every part_code MUST be unique and normalized (UPPERCASE, hyphenated)
   * - Every manufacturer MUST be "KEIHIN" or "SHINDENGEN"
   * - Reports any anomalies AND lists all shared multi-model ecm_id entries
   */
  function validateCatalogIntegrity(catalogInput = ECM_DATABASE_JSON) {
    const rows = Array.isArray(catalogInput)
      ? catalogInput
      : (catalogInput && Array.isArray(catalogInput.ecus) ? catalogInput.ecus : []);
    const declaredCount = (catalogInput && !Array.isArray(catalogInput) && typeof catalogInput.count === 'number')
      ? catalogInput.count
      : rows.length;
    const sourceNote = (catalogInput && !Array.isArray(catalogInput) && catalogInput.note)
      ? String(catalogInput.note)
      : '';

    const errors = [];
    const seenParts = new Map();
    const byEcmid = new Map();

    if (rows.length !== declaredCount) {
      errors.push(`Declared count (${declaredCount}) does not match actual ecus length (${rows.length})`);
    }

    rows.forEach((row, idx) => {
      const rowNum = idx + 1;
      const rawId = String((row && (row.ecm_id !== undefined ? row.ecm_id : row.ecmid)) || '');
      const rawBytes = String((row && row.ecm_bytes) || '');
      const rawPart = String((row && (row.part_code !== undefined ? row.part_code : row.partCode)) || '');
      const rawModel = String((row && row.model) || '').trim();
      const rawMfr = String((row && (row.manufacturer !== undefined ? row.manufacturer : row.vendor)) || '').trim();
      const romKb = Number(row && (row.rom_kb !== undefined ? row.rom_kb : row.romKb));

      // Strict Honda K-Line rule: 10 uppercase hex chars starting with "01"
      if (!/^01[0-9A-F]{8}$/.test(rawId)) {
        errors.push(`Row #${rowNum} (${rawPart || rawModel || 'unknown'}): Invalid ecm_id "${rawId}" (must be 10 uppercase hex chars starting with 01)`);
      } else if (rawBytes) {
        const expectedSpaced = rawId.match(/.{2}/g).join(' ');
        if (rawBytes !== expectedSpaced) {
          errors.push(`Row #${rowNum} (${rawPart}): ecm_bytes "${rawBytes}" does not match ecm_id "${expectedSpaced}"`);
        }
      }

      if (!/^[A-Z0-9]{2,5}-[A-Z0-9]{2,4}$/.test(rawPart)) {
        errors.push(`Row #${rowNum}: Non-standard part_code "${rawPart}"`);
      }
      if (!rawModel) {
        errors.push(`Row #${rowNum}: Missing model name`);
      }
      if (rawMfr !== 'KEIHIN' && rawMfr !== 'SHINDENGEN') {
        errors.push(`Row #${rowNum} (${rawPart}): Unexpected manufacturer "${rawMfr}" (expected KEIHIN or SHINDENGEN)`);
      }
      if (!Number.isFinite(romKb) || romKb <= 0) {
        errors.push(`Row #${rowNum} (${rawPart}): Invalid rom_kb "${romKb}"`);
      }
      if (rawPart) {
        if (seenParts.has(rawPart)) {
          errors.push(`Row #${rowNum}: Duplicate part_code "${rawPart}" (already at Row #${seenParts.get(rawPart)})`);
        } else {
          seenParts.set(rawPart, rowNum);
        }
      }
      if (/^01[0-9A-F]{8}$/.test(rawId)) {
        if (!byEcmid.has(rawId)) byEcmid.set(rawId, []);
        byEcmid.get(rawId).push({
          rowNum,
          model: rawModel,
          part_code: rawPart,
          partCode: rawPart,
          manufacturer: rawMfr,
          vendor: rawMfr,
          rom_kb: romKb
        });
      }
    });

    const sharedEcmids = [];
    byEcmid.forEach((items, ecmid) => {
      if (items.length > 1) {
        sharedEcmids.push({ ecmid, ecm_id: ecmid, count: items.length, entries: items });
      }
    });

    return {
      ok: errors.length === 0 && rows.length > 0,
      sourceNote,
      totalRows: rows.length,
      uniqueEcmids: byEcmid.size,
      uniquePartCodes: seenParts.size,
      sharedEcmids,
      errors
    };
  }

  const CATALOG_INTEGRITY_REPORT = validateCatalogIntegrity(ECM_DATABASE_JSON);
  if (!CATALOG_INTEGRITY_REPORT.ok && typeof console !== 'undefined' && console.warn) {
    console.warn('[HondaEcuDb] ecm_database.json integrity anomalies:', CATALOG_INTEGRITY_REPORT.errors);
  }

  // Build exact-match lookup maps keyed by normalized 5-byte ECMID and normalized Part Code
  const BUILTIN_ECMID_DB = (() => {
    const db = {};
    for (const row of HONDA_ECU_CATALOG) {
      const ecmid = String(row.ecm_id || '').trim().toUpperCase();
      if (!/^01[0-9A-F]{8}$/.test(ecmid)) continue;
      const prefix = row.manufacturer === 'SHINDENGEN' ? '30400' : '38770';
      const fullPart = `${prefix}-${row.part_code}`;
      const entryObj = Object.assign({}, row, { partNumber: fullPart, partPrefix: prefix });
      if (!db[ecmid]) {
        db[ecmid] = {
          partNumber: fullPart,
          partPrefix: prefix,
          ecuCode: row.part_code,
          compatibleCodes: [row.part_code],
          fullPartNumbers: [fullPart],
          model: row.model,
          models: [row.model],
          years: row.years,
          vendor: row.manufacturer,
          vendors: [row.manufacturer],
          expectedRomKb: row.rom_kb,
          signal: 'K-LINE',
          entries: [entryObj]
        };
      } else {
        const cur = db[ecmid];
        if (!cur.compatibleCodes.includes(row.part_code)) {
          cur.compatibleCodes.push(row.part_code);
        }
        if (!cur.fullPartNumbers.includes(fullPart)) {
          cur.fullPartNumbers.push(fullPart);
          cur.partNumber = cur.fullPartNumbers.join(' / ');
        }
        if (row.model && !cur.models.includes(row.model)) {
          cur.models.push(row.model);
          cur.model = cur.models.join(' / ');
        }
        if (row.manufacturer && !cur.vendors.includes(row.manufacturer)) {
          cur.vendors.push(row.manufacturer);
          cur.vendor = cur.vendors.join(' / ');
        }
        if (row.years && !cur.years.split(' / ').includes(row.years)) {
          cur.years = `${cur.years} / ${row.years}`;
        }
        cur.entries.push(entryObj);
      }
    }
    return db;
  })();

  const BUILTIN_PART_INDEX = (() => {
    const map = {};
    for (const row of HONDA_ECU_CATALOG) {
      const prefix = row.manufacturer === 'SHINDENGEN' ? '30400' : '38770';
      const fullPart = `${prefix}-${row.part_code}`;
      const entryObj = Object.assign({}, row, { partNumber: fullPart, partPrefix: prefix });
      const shortKey = String(row.part_code || '').trim().toUpperCase();
      const fullKey = fullPart.toUpperCase();
      if (shortKey) {
        if (!map[shortKey]) map[shortKey] = [];
        map[shortKey].push(entryObj);
      }
      if (fullKey && fullKey !== shortKey) {
        if (!map[fullKey]) map[fullKey] = [];
        map[fullKey].push(entryObj);
      }
    }
    return map;
  })();

  function normalizeEcmidHex(input) {
    let bytes = [];
    if (Array.isArray(input) || ArrayBuffer.isView(input)) {
      if (input.length !== 5) {
        return { valid: false, compact: '', spaced: '', bytes: [] };
      }
      for (let i = 0; i < 5; i++) {
        const v = Number(input[i]);
        if (!Number.isInteger(v) || v < 0 || v > 255) {
          return { valid: false, compact: '', spaced: '', bytes: [] };
        }
        bytes.push(v & 0xFF);
      }
    } else {
      const clean = String(input || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
      // Honda PGM-FI K-Line ECM ID is strictly 5 bytes (10 hex characters)
      if (!clean || clean.length !== 10) {
        return { valid: false, compact: '', spaced: '', bytes: [] };
      }
      for (let i = 0; i < 10; i += 2) {
        bytes.push(parseInt(clean.slice(i, i + 2), 16));
      }
    }
    const allZero = bytes.every((b) => b === 0x00);
    const allFF = bytes.every((b) => b === 0xFF);
    if (allZero || allFF) {
      return { valid: false, compact: '', spaced: '', bytes: [] };
    }
    const compact = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    const spaced = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    return { valid: true, compact, spaced, bytes };
  }

  /**
   * Pure function: matchModel(query, customDb)
   * Performs STRICT EXACT MATCH ONLY against the 111-model database (+ optional customDb):
   * - Matches by exact 5-byte ECM ID (e.g. [0x01,0x06,0xA7,0x0D,0x01] / "01 06 A7 0D 01" / "0106A70D01")
   * - OR by exact normalized Part Code (e.g. "30400-K3MH-T71" or "K3MH-T71")
   * - NEVER guesses, NEVER picks "closest", NEVER uses fuzzy family fallback.
   * - If multiple models share the same exact ECM ID, returns ALL matching entries in `matches`
   *   with `ambiguous: true` so the caller/UI shows every matching model transparently.
   */
  function matchModel(query, customDb = {}) {
    const emptyRes = {
      matched: false,
      ambiguous: false,
      matchCount: 0,
      matchBy: null,
      source: null,
      matches: [],
      displayModel: 'ไม่พบในฐานข้อมูล',
      displayPartCode: '—',
      displayVendor: '—',
      expectedRomKb: null
    };

    if (query === null || query === undefined || query === '') return emptyRes;

    const userMap = (customDb && typeof customDb === 'object') ? customDb : {};
    const normId = normalizeEcmidHex(query);

    if (normId.valid) {
      const customEntry = userMap[normId.compact];
      const builtinGroup = BUILTIN_ECMID_DB[normId.compact];
      let matchedEntries = [];
      let source = null;

      if (customEntry) {
        source = 'user';
        const cPrefix = customEntry.partPrefix || (String(customEntry.vendor || '').toLowerCase() === 'shindengen' ? '30400' : '38770');
        const cCode = customEntry.ecuCode || '';
        const cPart = customEntry.partNumber || (cCode ? `${cPrefix}-${cCode}` : '—');
        matchedEntries = [{
          model: customEntry.model || 'ไม่พบในฐานข้อมูล',
          partCode: cCode || cPart,
          partNumber: cPart,
          partPrefix: cPrefix,
          ecmid: normId.compact,
          vendor: customEntry.vendor || '—',
          romKb: Number(customEntry.expectedRomKb) > 0 ? Number(customEntry.expectedRomKb) : null,
          years: customEntry.years || '',
          signal: customEntry.signal || 'K-LINE'
        }];
      } else if (builtinGroup && Array.isArray(builtinGroup.entries) && builtinGroup.entries.length) {
        source = 'builtin';
        matchedEntries = builtinGroup.entries.map((e) => Object.assign({}, e));
      }

      if (!matchedEntries.length) {
        return Object.assign({}, emptyRes, {
          ecmidCompact: normId.compact,
          ecmidHex: normId.spaced
        });
      }

      const uniqueModels = Array.from(new Set(matchedEntries.map((e) => e.model).filter(Boolean)));
      const uniqueShortParts = Array.from(new Set(matchedEntries.map((e) => e.part_code || e.partCode || e.partNumber).filter(Boolean)));
      const uniqueFullParts = Array.from(new Set(matchedEntries.map((e) => e.partNumber || e.part_code || e.partCode).filter(Boolean)));
      const uniqueVendors = Array.from(new Set(matchedEntries.map((e) => String(e.manufacturer || e.vendor || '').toUpperCase()).filter(Boolean)));

      return {
        matched: true,
        ambiguous: matchedEntries.length > 1,
        matchCount: matchedEntries.length,
        matchBy: 'ecmid',
        source,
        ecmidCompact: normId.compact,
        ecmidHex: normId.spaced,
        candidates: matchedEntries,
        matches: matchedEntries,
        displayModel: uniqueModels.length ? uniqueModels.join(' / ') : 'ไม่พบในฐานข้อมูล',
        displayPartCode: uniqueShortParts.length ? uniqueShortParts.join(' / ') : '—',
        displayFullPartCode: uniqueFullParts.length ? uniqueFullParts.join(' / ') : '—',
        displayVendor: uniqueVendors.length ? uniqueVendors.join(' / ') : '—',
        expectedRomKb: matchedEntries.length === 1 ? (matchedEntries[0].rom_kb || matchedEntries[0].romKb || null) : null
      };
    }

    // Try exact Part Code match (only for string inputs)
    if (typeof query === 'string') {
      const pNorm = normalizePartCode(query);
      if (pNorm.valid) {
        const key = pNorm.prefix ? pNorm.fullPartCode : pNorm.shortCode;
        const found = BUILTIN_PART_INDEX[key] || [];
        if (found.length) {
          const uniqueModels = Array.from(new Set(found.map((e) => e.model).filter(Boolean)));
          const uniqueShortParts = Array.from(new Set(found.map((e) => e.part_code || e.partCode).filter(Boolean)));
          const uniqueFullParts = Array.from(new Set(found.map((e) => e.partNumber || e.part_code || e.partCode).filter(Boolean)));
          const uniqueVendors = Array.from(new Set(found.map((e) => String(e.manufacturer || e.vendor || '').toUpperCase()).filter(Boolean)));
          const foundCopy = found.map((e) => Object.assign({}, e));
          return {
            matched: true,
            ambiguous: foundCopy.length > 1,
            matchCount: foundCopy.length,
            matchBy: 'partCode',
            source: 'builtin',
            ecmidCompact: foundCopy[0].ecmid || '',
            ecmidHex: foundCopy[0].ecmid ? normalizeEcmidHex(foundCopy[0].ecmid).spaced : '',
            candidates: foundCopy,
            matches: foundCopy,
            displayModel: uniqueModels.join(' / '),
            displayPartCode: uniqueShortParts.join(' / '),
            displayFullPartCode: uniqueFullParts.join(' / '),
            displayVendor: uniqueVendors.join(' / '),
            expectedRomKb: foundCopy.length === 1 ? (foundCopy[0].rom_kb || foundCopy[0].romKb || null) : null
          };
        }
      }
    }

    return Object.assign({}, emptyRes, { candidates: [] });
  }

  /**
   * Pure function: decodeEcmId(bytes5, customDb)
   * Validates raw 5-byte Honda K-Line ECM ID and maps it ONLY via exact lookup in ecm_database.json (111 models).
   *
   * Note on Honda K-Line 5-byte ECM ID encoding:
   *   Honda's 5-byte K-Line ECM ID (e.g. 01 06 A7 0D 01 -> K3MH-T71) is a binary calibration
   *   identifier, NOT ASCII or BCD encoded text of the Part Code. Therefore, this function NEVER
   *   attempts to fabricate ASCII/BCD strings from raw bytes; `partCode` and `boxCode` are populated
   *   strictly from an exact match in ecm_database.json (or null if not in the database).
   */
  function decodeEcmId(bytes5, customDb = {}) {
    const norm = normalizeEcmidHex(bytes5);
    if (!norm.valid) {
      return {
        valid: false,
        hex: '',
        compact: '',
        bytes: [],
        partCode: null,
        fullPartCode: null,
        boxCode: null,
        vendor: null,
        manufacturer: null,
        matched: false,
        ambiguous: false,
        matchCount: 0,
        candidates: [],
        matches: [],
        errorCode: 'invalid_ecmid_bytes',
        errorText: 'ข้อมูล ECM ID ต้องมีขนาด 5 ไบต์ (ห้ามเป็น 00 หรือ FF ทั้งหมด)'
      };
    }

    const m = matchModel(norm.bytes, customDb);
    return {
      valid: true,
      hex: norm.spaced,
      compact: norm.compact,
      bytes: norm.bytes.slice(),
      partCode: m.matched ? m.displayPartCode : null,
      fullPartCode: m.matched ? m.displayFullPartCode : null,
      boxCode: m.matched ? m.displayVendor : null,
      vendor: m.matched ? m.displayVendor : null,
      manufacturer: m.matched ? m.displayVendor : null,
      matched: m.matched,
      ambiguous: m.ambiguous,
      matchCount: m.matchCount,
      candidates: m.candidates || m.matches || [],
      matches: m.matches || [],
      errorCode: null,
      errorText: ''
    };
  }

  function resolveModelFromCode(codeOrPart) {
    const text = String(codeOrPart || '').toUpperCase().replace(/_/g, '-');
    if (!text) return null;

    // Sort family keys by length descending so K3MH matches before K3M, K20J before K20, K58M before K58
    const keys = Object.keys(HONDA_MODEL_FAMILIES).sort((a, b) => b.length - a.length);
    for (const k of keys) {
      const rx = new RegExp(`(?:^|[^A-Z0-9])${k}(?:$|[^A-Z0-9])`);
      if (rx.test(text)) {
        return Object.assign({ familyKey: k }, HONDA_MODEL_FAMILIES[k]);
      }
    }
    return null;
  }

  function parsePartNumber(input) {
    const raw = String(input || '').trim().toUpperCase().replace(/_/g, '-');
    if (!raw) {
      return {
        raw: '',
        partPrefix: '',
        vendor: '',
        ecuCode: '',
        modelFamily: '',
        fullPartNumber: '',
        model: null,
        defaultVendor: '',
        defaultRomKb: null
      };
    }

    let partPrefix = '';
    let ecuCode = '';
    const fullMatch = raw.match(/(38770|30400)-([A-Z0-9]{2,5}-[A-Z0-9]{2,4})(?:-([A-Z0-9-]+))?/);
    if (fullMatch) {
      partPrefix = fullMatch[1];
      ecuCode = fullMatch[2];
    } else {
      const shortMatch = raw.match(/\b([A-Z][0-9A-Z]{2,3}-[0-9A-Z]{2,4})\b/);
      if (shortMatch) {
        ecuCode = shortMatch[1];
      }
    }

    const modelInfo = resolveModelFromCode(raw) || (ecuCode ? resolveModelFromCode(ecuCode) : null);
    if (!partPrefix && modelInfo && modelInfo.defaultPrefix) {
      partPrefix = modelInfo.defaultPrefix;
    }

    const vendor = partPrefix === '38770'
      ? 'Keihin'
      : (partPrefix === '30400' ? 'Shindengen' : (modelInfo ? modelInfo.defaultVendor : ''));
    const modelFamily = ecuCode ? ecuCode.split('-')[0] : (modelInfo ? modelInfo.familyKey : '');
    const fullPartNumber = partPrefix && ecuCode ? `${partPrefix}-${ecuCode}` : (ecuCode || raw);

    return {
      raw,
      partPrefix,
      vendor,
      ecuCode,
      modelFamily,
      fullPartNumber,
      model: modelInfo ? modelInfo.model : null,
      defaultVendor: modelInfo ? modelInfo.defaultVendor : vendor,
      defaultRomKb: modelInfo ? modelInfo.defaultRomKb : null
    };
  }

  function decodeHondaEcuIdFrame(rxBytes) {
    if (ObdProtocol && typeof ObdProtocol.decodeHondaKlineEcuId === 'function') {
      return ObdProtocol.decodeHondaKlineEcuId(rxBytes);
    }

    // Self-contained fallback if ObdProtocol was not provided
    const arr = Array.isArray(rxBytes) || ArrayBuffer.isView(rxBytes)
      ? Array.from(rxBytes, (b) => b & 0xFF)
      : [];
    const toHex = (list) => list.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    if (arr.length < 9) {
      return { valid: false, checksumOk: false, ecmidBytes: [], ecmidCompact: '', ecmidHex: '', payloadHex: '', rawHex: toHex(arr) };
    }
    let start = -1;
    for (let i = 0; i <= arr.length - 9; i++) {
      if (arr[i] === 0x02 && arr[i + 1] >= 9 && arr[i + 2] === 0x71 && arr[i + 3] === 0x00) {
        start = i;
        break;
      }
    }
    if (start === -1) {
      return { valid: false, checksumOk: false, ecmidBytes: [], ecmidCompact: '', ecmidHex: '', payloadHex: '', rawHex: toHex(arr) };
    }
    const frameLen = arr[start + 1];
    if (start + frameLen > arr.length) {
      return { valid: false, checksumOk: false, ecmidBytes: [], ecmidCompact: '', ecmidHex: '', payloadHex: '', rawHex: toHex(arr) };
    }
    const frame = arr.slice(start, start + frameLen);
    let sum = 0;
    for (let i = 0; i < frameLen - 1; i++) sum = (sum + frame[i]) & 0xFF;
    const chk = (0x100 - sum) & 0xFF;
    if (chk !== frame[frameLen - 1]) {
      return { valid: false, checksumOk: false, ecmidBytes: [], ecmidCompact: '', ecmidHex: '', payloadHex: '', rawHex: toHex(frame) };
    }
    const payload = frame.slice(4, frameLen - 1);
    let ecmidBytes = [];
    if (payload.length >= 7 && payload[0] === 0x00 && payload[1] === 0x00 && payload[2] !== 0x00) {
      ecmidBytes = payload.slice(2, 7);
    } else if (payload.length >= 6 && payload[0] === 0x00 && payload[1] !== 0x00) {
      ecmidBytes = payload.slice(1, 6);
    } else if (payload.length >= 5 && (payload[0] !== 0x00 || payload.length === 5)) {
      ecmidBytes = payload.slice(0, 5);
    }
    const valid = ecmidBytes.length === 5 && !ecmidBytes.every((b) => b === 0) && !ecmidBytes.every((b) => b === 0xFF);
    const compact = ecmidBytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');
    return {
      valid,
      checksumOk: true,
      ecmidBytes,
      ecmidCompact: valid ? compact : '',
      ecmidHex: valid ? toHex(ecmidBytes) : '',
      payloadHex: toHex(payload),
      rawHex: toHex(frame)
    };
  }

  function lookupEcmid(ecmidInput, customDb = {}) {
    const norm = normalizeEcmidHex(ecmidInput);
    if (!norm.valid) {
      return {
        known: false,
        ambiguous: false,
        matchCount: 0,
        matches: [],
        source: null,
        ecmidCompact: '',
        ecmidHex: '',
        partNumber: '',
        partPrefix: '',
        ecuCode: '',
        compatibleCodes: [],
        model: null,
        years: '',
        vendor: '',
        expectedRomKb: null,
        signal: ''
      };
    }

    const exact = matchModel(norm.bytes, customDb);
    if (!exact.matched) {
      return {
        known: false,
        ambiguous: false,
        matchCount: 0,
        matches: [],
        source: null,
        ecmidCompact: norm.compact,
        ecmidHex: norm.spaced,
        ecmidBytes: norm.bytes,
        partNumber: '',
        partPrefix: '',
        ecuCode: '',
        compatibleCodes: [],
        model: null,
        years: '',
        vendor: '',
        expectedRomKb: null,
        signal: ''
      };
    }

    const first = exact.matches[0];
    const compatibleCodes = Array.from(new Set(exact.matches.map((e) => e.partCode).filter(Boolean)));
    const yearsList = Array.from(new Set(exact.matches.map((e) => e.years).filter(Boolean)));

    return {
      known: true,
      ambiguous: exact.ambiguous,
      matchCount: exact.matchCount,
      candidates: exact.candidates || exact.matches,
      matches: exact.matches,
      source: exact.source,
      ecmidCompact: norm.compact,
      ecmidHex: norm.spaced,
      ecmidBytes: norm.bytes,
      partCode: exact.displayPartCode,
      partNumber: exact.displayFullPartCode || exact.displayPartCode,
      partPrefix: first.partPrefix || '',
      ecuCode: exact.ambiguous ? '' : (first.part_code || first.partCode || ''),
      compatibleCodes,
      model: exact.displayModel,
      years: yearsList.join(' / '),
      vendor: exact.displayVendor,
      manufacturer: exact.displayVendor,
      expectedRomKb: exact.expectedRomKb || (first.rom_kb || first.romKb || null),
      signal: first.signal || 'K-LINE',
      entries: exact.matches,
      note: (customDb && customDb[norm.compact] && customDb[norm.compact].note) || ''
    };
  }

  function identifyRomFile(romBytes, fileName = '', filePath = '', customChecksumOffset) {
    const arr = romBytes instanceof Uint8Array
      ? romBytes
      : (Array.isArray(romBytes) || ArrayBuffer.isView(romBytes) ? new Uint8Array(romBytes) : new Uint8Array(0));

    const inspect = HondaRom && typeof HondaRom.inspectHondaRom === 'function'
      ? HondaRom.inspectHondaRom(arr, customChecksumOffset)
      : {
          sizeBytes: arr.length,
          sizeKb: Math.round((arr.length / 1024) * 10) / 10,
          isStandardSize: [32768, 49152, 57344, 65536, 98304, 131072, 262144, 393216, 524288, 1048576].includes(arr.length),
          mcu: 'Honda ROM',
          isCorruptOrBlank: arr.length < 32768,
          crc32Hex: '00000000',
          checksumOffsetHex: '0x3FFF8',
          checksumValid: false,
          sum8: 0
        };

    const codeInfo = HondaRom && typeof HondaRom.extractEcuCode === 'function'
      ? HondaRom.extractEcuCode(fileName, filePath)
      : { ecuCode: '', ecuGroup: '', partPrefix: '', fullPartNumber: '', vendor: '', modelFamily: '' };

    const asciiStrings = HondaRom && typeof HondaRom.scanRomAsciiStrings === 'function'
      ? HondaRom.scanRomAsciiStrings(arr, 5, 20)
      : [];

    let asciiEcuCode = '';
    let asciiPrefix = '';
    for (const s of asciiStrings) {
      const m = String(s.text || '').match(/(38770|30400)[-_]([A-Z0-9]{2,5}[-_][A-Z0-9]{2,4})/i);
      if (m) {
        asciiPrefix = m[1];
        asciiEcuCode = m[2].replace(/_/g, '-').toUpperCase();
        break;
      }
    }

    const ecuCode = codeInfo.ecuCode || asciiEcuCode || '';
    const partPrefix = codeInfo.partPrefix || asciiPrefix || '';
    const modelInfo = resolveModelFromCode(ecuCode) || resolveModelFromCode(fileName);
    const effectivePrefix = partPrefix || (modelInfo ? modelInfo.defaultPrefix : '');
    const vendor = codeInfo.vendor || (effectivePrefix === '38770' ? 'Keihin' : (effectivePrefix === '30400' ? 'Shindengen' : (modelInfo ? modelInfo.defaultVendor : '')));
    const partNumber = codeInfo.fullPartNumber || (effectivePrefix && ecuCode ? `${effectivePrefix}-${ecuCode}` : ecuCode);

    return {
      fileName: String(fileName || ''),
      filePath: String(filePath || ''),
      inspect,
      sizeBytes: inspect.sizeBytes,
      sizeKb: inspect.sizeKb,
      crc32Hex: inspect.crc32Hex,
      ecuCode,
      ecuGroup: codeInfo.ecuGroup || ecuCode,
      partPrefix: effectivePrefix,
      partNumber,
      vendor,
      model: modelInfo ? modelInfo.model : null,
      modelFamily: codeInfo.modelFamily || (modelInfo ? modelInfo.familyKey : ''),
      isCorruptOrBlank: Boolean(inspect.isCorruptOrBlank),
      asciiHints: asciiStrings.filter((h) => h.isHighlight).slice(0, 5)
    };
  }

  function makeCheck(id, title, status, blocking, detail) {
    return { id, title, status, blocking: Boolean(blocking), detail: String(detail || '') };
  }

  /**
   * Pure 7-layer Pre-Flight safety verdict engine for Honda ECU flashing.
   */
  function evaluatePreFlashSafety({ liveProbe = null, romAnalysis = null, romBytes = null, customDb = {}, options = {} } = {}) {
    const minVoltage = Number(options.minVoltage) > 0 ? Number(options.minVoltage) : 12.2;
    const maxVoltage = Number(options.maxVoltage) > 0 ? Number(options.maxVoltage) : 15.0;
    const fixChecksum = Boolean(options.fixChecksum);

    const checks = [];
    const fileSummary = romAnalysis ? {
      fileName: romAnalysis.fileName,
      partNumber: romAnalysis.partNumber || '-',
      ecuCode: romAnalysis.ecuCode || '-',
      partPrefix: romAnalysis.partPrefix || '',
      vendor: romAnalysis.vendor || 'ไม่ทราบค่าย',
      model: romAnalysis.model || 'ไม่ระบุรุ่นในชื่อไฟล์',
      sizeBytes: romAnalysis.sizeBytes,
      sizeKb: romAnalysis.sizeKb,
      crc32Hex: romAnalysis.crc32Hex || '-',
      checksumOffsetHex: romAnalysis.inspect.checksumOffsetHex,
      checksumValid: romAnalysis.inspect.checksumValid,
      sum8: romAnalysis.inspect.sum8,
      isCorruptOrBlank: romAnalysis.isCorruptOrBlank
    } : null;

    // 1. File integrity check (always evaluated if romAnalysis exists)
    if (!romAnalysis) {
      checks.push(makeCheck('file_integrity', '1. ความสมบูรณ์ของไฟล์ .bin', 'pending', true, 'ยังไม่ได้เลือกไฟล์ .bin ที่จะอัดลงกล่อง'));
    } else if (romAnalysis.isCorruptOrBlank || !romAnalysis.inspect.isStandardSize) {
      const reason = romAnalysis.inspect.isEmpty
        ? 'ไฟล์ว่างเปล่า (0 bytes)'
        : romAnalysis.inspect.isBlankAllZero
          ? 'ไฟล์มีแต่ 0x00 ทั้งไฟล์ (ข้อมูลเสียหาย/ว่างเปล่า)'
          : romAnalysis.inspect.isBlankAllFF
            ? 'ไฟล์มีแต่ 0xFF ทั้งไฟล์ (ข้อมูลเสียหาย/ว่างเปล่า)'
            : !romAnalysis.inspect.isStandardSize
              ? `ขนาดไฟล์ ${(romAnalysis.sizeBytes / 1024).toFixed(2)} KB (${romAnalysis.sizeBytes.toLocaleString()} bytes) ไม่ตรงขนาดมาตรฐาน Honda`
              : 'ไฟล์ผิดปกติหรือถูกตัดตอน (ไบต์ข้อมูลจริงต่ำกว่า 1%)';
      checks.push(makeCheck('file_integrity', '1. ความสมบูรณ์ของไฟล์ .bin', 'fail', true, reason));
    } else {
      checks.push(makeCheck(
        'file_integrity',
        '1. ความสมบูรณ์ของไฟล์ .bin',
        'pass',
        true,
        `ไฟล์สมบูรณ์ (${romAnalysis.sizeKb} KB • CRC32: ${romAnalysis.crc32Hex})`
      ));
    }

    // Without live probe, return PENDING (or BLOCKED if file itself is already corrupt)
    if (!liveProbe) {
      checks.push(makeCheck('ecu_comms', '2. การสื่อสาร K-Line (3/3)', 'pending', true, 'รอการทดสอบปลุกกล่องและอ่าน ECMID จากรถจริง'));
      checks.push(makeCheck('ecu_id_match', '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin', 'pending', true, 'ต้องอ่าน ECMID จริงจากกล่องก่อนจึงจะปลดล็อกได้'));
      checks.push(makeCheck('rom_size_match', '4. ขนาด ROM ตรงกับรุ่นกล่อง', 'pending', true, 'รอตรวจเทียบขนาด Flash กับรุ่นกล่อง'));
      checks.push(makeCheck('engine_stopped', '5. เครื่องยนต์ดับสนิท (RPM = 0)', 'pending', true, 'รออ่านรอบเครื่องจากกล่องจริง'));
      checks.push(makeCheck('battery_voltage', '6. แรงดันแบตเตอรี่ (12.2V–15.0V)', 'pending', true, 'รออ่านแรงดันแบตจากกล่องจริง'));
      if (romAnalysis) {
        const chkSt = (fixChecksum || romAnalysis.inspect.checksumValid) ? 'pass' : 'warn';
        checks.push(makeCheck(
          'checksum_status',
          '7. ผลรวม Checksum 8-bit',
          chkSt,
          false,
          fixChecksum
            ? 'เปิดแก้ Checksum 8-bit อัตโนมัติตอนอัด'
            : (romAnalysis.inspect.checksumValid
              ? `Checksum ถูกต้อง (0x00 ที่ ${romAnalysis.inspect.checksumOffsetHex})`
              : `Sum=0x${romAnalysis.inspect.sum8.toString(16).toUpperCase().padStart(2, '0')} (แจ้งเตือนเท่านั้น — กล่อง Shindengen/RH850 รุ่นใหม่ใช้ Checksum เฉพาะช่วง)`)
        ));
      } else {
        checks.push(makeCheck('checksum_status', '7. ผลรวม Checksum 8-bit', 'pending', false, 'รอเลือกไฟล์ .bin'));
      }

      const fileBroken = checks.some((c) => c.blocking && c.status === 'fail');
      const blockingReasons = checks.filter((c) => c.blocking && c.status === 'fail').map((c) => c.detail);
      return {
        verdict: fileBroken ? 'BLOCKED' : 'PENDING',
        canFlash: false,
        matchStatus: 'PENDING',
        needsRegistration: false,
        blockingReasons,
        checks,
        liveSummary: null,
        fileSummary,
        evaluatedAt: Date.now()
      };
    }

    // Decode live ECU ID
    const pingOkCount = Number(liveProbe.pingOkCount) || 0;
    const pingTotal = Number(liveProbe.pingTotal) || 3;
    const ecmidConsistent = liveProbe.ecmidConsistent !== false;
    const ecuIdDecoded = liveProbe.ecuIdDecoded && typeof liveProbe.ecuIdDecoded === 'object'
      ? liveProbe.ecuIdDecoded
      : decodeHondaEcuIdFrame(liveProbe.ecuIdRaw || []);

    const ecmidCompact = ecuIdDecoded.valid ? ecuIdDecoded.ecmidCompact : '';
    const lookup = ecmidCompact ? lookupEcmid(ecmidCompact, customDb) : { known: false };

    // 2. K-Line comms stability check
    const commsPass = Boolean(liveProbe.ecuResponded)
      && ecuIdDecoded.valid
      && pingOkCount >= 3
      && ecmidConsistent;
    let commsDetail = '';
    if (!liveProbe.ecuResponded) {
      commsDetail = 'กล่อง ECU ไม่ตอบกลับคำสั่ง K-Line (เช็คกุญแจ ON / ปลั๊กสายจูน / ไฟ 12V)';
    } else if (!ecuIdDecoded.valid) {
      commsDetail = 'ไม่สามารถถอดรหัส ECMID 5 ไบต์จากเฟรม K-Line ได้ (CheckSum/Header ไม่ถูกต้อง)';
    } else if (!ecmidConsistent) {
      commsDetail = 'ค่า ECMID ที่อ่านซ้ำไม่นิ่งตรงกัน — สัญญาณสายหลวมหรือมีสัญญาณรบกวน';
    } else if (pingOkCount < 3) {
      commsDetail = `ความเสถียรสาย K-Line ไม่ครบ (${pingOkCount}/${pingTotal}) — ต้องอ่านนิ่งครบ 3/3 รอบ`;
    } else {
      commsDetail = `สื่อสารเสถียร ${pingOkCount}/${pingTotal} รอบ • ECMID: ${ecuIdDecoded.ecmidHex}`;
    }
    checks.push(makeCheck('ecu_comms', '2. การสื่อสาร K-Line (3/3)', commsPass ? 'pass' : 'fail', true, commsDetail));

    // 3. ECU ID <-> ROM File match check (THE ZERO-BRICK CORE GATE)
    let matchStatus = 'MISMATCH';
    let needsRegistration = false;
    let binarySearch = { found: false, offsetHex: null };

    if (!ecuIdDecoded.valid) {
      matchStatus = 'NO_ECUID';
      checks.push(makeCheck(
        'ecu_id_match',
        '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
        'fail',
        true,
        'อ่าน ECMID จริงจากกล่องไม่สำเร็จ — ล็อกห้ามอัดเด็ดขาดเพื่อกันกล่องดับ'
      ));
    } else if (!lookup.known) {
      matchStatus = 'UNKNOWN_ECU';
      needsRegistration = true;
      checks.push(makeCheck(
        'ecu_id_match',
        '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
        'fail',
        true,
        `พบกล่อง ECMID ${ecuIdDecoded.ecmidHex} แต่ยังไม่มีในฐานข้อมูล — กรุณากด "ลงทะเบียนรหัสกล่องนี้ (Bind ECMID)" ก่อนจึงจะเทียบและปลดล็อกได้`
      ));
    } else if (!romAnalysis) {
      matchStatus = 'NO_FILE';
      checks.push(makeCheck(
        'ecu_id_match',
        '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
        'fail',
        true,
        `กล่องจริงคือ ${lookup.partNumber || lookup.ecuCode} (${lookup.model || 'Honda'}) แต่ยังไม่ได้เลือกไฟล์ .bin`
      ));
    } else {
      if (romBytes && ecuIdDecoded.ecmidBytes && ecuIdDecoded.ecmidBytes.length >= 4 &&
          HondaRom && typeof HondaRom.findBytesInRom === 'function') {
        binarySearch = HondaRom.findBytesInRom(romBytes, ecuIdDecoded.ecmidBytes);
      }

      const allowedCodes = Array.from(new Set(
        [lookup.ecuCode, ...(Array.isArray(lookup.compatibleCodes) ? lookup.compatibleCodes : [])]
          .map((c) => String(c || '').trim().toUpperCase())
          .filter(Boolean)
      ));
      const fileCode = String(romAnalysis.ecuCode || '').toUpperCase();
      const livePrefix = String(lookup.partPrefix || '').trim();
      const filePrefix = String(romAnalysis.partPrefix || '').trim();
      const codeMatched = Boolean(fileCode && allowedCodes.includes(fileCode));

      if (livePrefix && filePrefix && livePrefix !== filePrefix) {
        matchStatus = 'MISMATCH';
        checks.push(makeCheck(
          'ecu_id_match',
          '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
          'fail',
          true,
          `ห้ามอัด! ค่ายกล่องไม่ตรงกัน — กล่องจริงคือ ${lookup.vendor || livePrefix} (${lookup.partNumber}) แต่ไฟล์คือ ${romAnalysis.vendor || filePrefix} (${romAnalysis.partNumber})`
        ));
      } else if (allowedCodes.length && fileCode && !codeMatched) {
        matchStatus = 'MISMATCH';
        checks.push(makeCheck(
          'ecu_id_match',
          '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
          'fail',
          true,
          `ห้ามอัด! รหัสกล่องไม่ตรงกัน — กล่องจริงคือ ${lookup.partNumber} (${lookup.model || ''}) แต่ไฟล์ที่เลือกคือ ${romAnalysis.partNumber || fileCode}`
        ));
      } else if (!fileCode && !binarySearch.found) {
        matchStatus = 'MISMATCH';
        checks.push(makeCheck(
          'ecu_id_match',
          '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
          'fail',
          true,
          `ห้ามอัด! ไฟล์ "${romAnalysis.fileName}" ไม่มีรหัสกล่องในชื่อไฟล์และไม่พบ ECMID (${ecuIdDecoded.ecmidHex}) ในเนื้อไฟล์ — ยืนยันไม่ได้ว่าตรงกับกล่อง ${lookup.partNumber}`
        ));
      } else {
        matchStatus = 'MATCHED';
        const viaNote = [
          codeMatched ? `รหัสพาร์ทตรงกัน (${filePrefix ? `${filePrefix}-` : ''}${fileCode})` : '',
          binarySearch.found ? `พบไบต์ ECMID ใน ROM ที่ ${binarySearch.offsetHex}` : ''
        ].filter(Boolean).join(' + ');
        checks.push(makeCheck(
          'ecu_id_match',
          '3. เทียบรหัสกล่อง ECMID กับไฟล์ .bin',
          'pass',
          true,
          `ตรงกัน 100%: ${viaNote} — ${lookup.model || 'Honda ECU'}`
        ));
      }
    }

    // 4. Expected ROM size vs file size check
    if (!romAnalysis) {
      checks.push(makeCheck('rom_size_match', '4. ขนาด ROM ตรงกับรุ่นกล่อง', 'fail', true, 'ไม่มีไฟล์ .bin'));
    } else if (!romAnalysis.inspect.isStandardSize) {
      checks.push(makeCheck('rom_size_match', '4. ขนาด ROM ตรงกับรุ่นกล่อง', 'fail', true, `ขนาดไฟล์ ${romAnalysis.sizeKb} KB ไม่ตรงขนาดมาตรฐาน Honda`));
    } else {
      const actualKb = Math.round(romAnalysis.sizeBytes / 1024);
      const expectedKb = lookup.known && lookup.expectedRomKb ? Number(lookup.expectedRomKb) : null;
      if (expectedKb && actualKb !== expectedKb) {
        checks.push(makeCheck(
          'rom_size_match',
          '4. ขนาด ROM ตรงกับรุ่นกล่อง',
          'fail',
          true,
          `ห้ามอัด! กล่อง ${lookup.partNumber || lookup.ecuCode} ใช้ขนาด ${expectedKb} KB แต่ไฟล์นี้มีขนาด ${actualKb} KB`
        ));
      } else {
        checks.push(makeCheck(
          'rom_size_match',
          '4. ขนาด ROM ตรงกับรุ่นกล่อง',
          'pass',
          true,
          expectedKb ? `ขนาด ROM ตรงรุ่น (${actualKb} KB)` : `ขนาดมาตรฐาน ${actualKb} KB`
        ));
      }
    }

    // 5. Engine OFF check (RPM === 0 and Speed === 0)
    const rpmVal = liveProbe.rpm;
    const speedVal = liveProbe.speed;
    if (rpmVal === null || rpmVal === undefined || !Number.isFinite(Number(rpmVal))) {
      checks.push(makeCheck('engine_stopped', '5. เครื่องยนต์ดับสนิท (RPM = 0)', 'fail', true, 'อ่านค่ารอบเครื่องจากกล่องไม่สำเร็จ (ต้องยืนยันได้ว่าเครื่องดับอยู่)'));
    } else if (Number(rpmVal) > 0) {
      checks.push(makeCheck('engine_stopped', '5. เครื่องยนต์ดับสนิท (RPM = 0)', 'fail', true, `ห้ามอัดขณะเครื่องติดอยู่! ตรวจพบรอบเครื่อง ${rpmVal} RPM (กรุณาดับเครื่องและบิดกุญแจ ON เท่านั้น)`));
    } else if (speedVal !== null && speedVal !== undefined && Number(speedVal) > 0) {
      checks.push(makeCheck('engine_stopped', '5. เครื่องยนต์ดับสนิท (RPM = 0)', 'fail', true, `ตรวจพบความเร็วล้อ ${speedVal} km/h — รถต้องจอดนิ่งสนิท`));
    } else {
      checks.push(makeCheck('engine_stopped', '5. เครื่องยนต์ดับสนิท (RPM = 0)', 'pass', true, 'เครื่องยนต์ดับสนิท (0 RPM • 0 km/h)'));
    }

    // 6. Battery voltage check (12.2V .. 15.0V)
    const voltVal = liveProbe.voltage;
    if (voltVal === null || voltVal === undefined || !Number.isFinite(Number(voltVal))) {
      checks.push(makeCheck('battery_voltage', '6. แรงดันแบตเตอรี่ (12.2V–15.0V)', 'fail', true, 'อ่านค่าแรงดันแบตจากกล่องไม่สำเร็จ — ห้ามอัดเพื่อกันไฟตกกลางคัน'));
    } else if (Number(voltVal) < minVoltage) {
      checks.push(makeCheck('battery_voltage', '6. แรงดันแบตเตอรี่ (12.2V–15.0V)', 'fail', true, `ไฟแบตต่ำเกินไป (${voltVal} V < ${minVoltage} V) — กรุณาพ่วงแบต/ชาร์จแบตก่อนอัด!`));
    } else if (Number(voltVal) > maxVoltage) {
      checks.push(makeCheck('battery_voltage', '6. แรงดันแบตเตอรี่ (12.2V–15.0V)', 'fail', true, `แรงดันไฟสูงผิดปกติ (${voltVal} V > ${maxVoltage} V) — ตรวจสอบตัวชาร์จก่อนอัด!`));
    } else {
      checks.push(makeCheck('battery_voltage', '6. แรงดันแบตเตอรี่ (12.2V–15.0V)', 'pass', true, `แรงดันแบตเตอรี่ปลอดภัย (${voltVal} V)`));
    }

    // 7. 8-bit checksum status
    const liveVendorStr = lookup.known ? String(lookup.vendor || '') : '';
    const isShindengenEcu = liveVendorStr.toLowerCase() === 'shindengen';
    const enforceVendorSupport = Boolean(options.enforceVendorSupport);
    const hasTableErrors = Boolean(options.hasTableErrors);
    const requireChecksum = Boolean(options.requireChecksum);

    if (romAnalysis) {
      const chkOk = fixChecksum || romAnalysis.inspect.checksumValid;
      checks.push(makeCheck(
        'checksum_status',
        '7. ผลรวม Checksum 8-bit',
        chkOk ? 'pass' : (requireChecksum && !isShindengenEcu ? 'fail' : 'warn'),
        Boolean(requireChecksum && !isShindengenEcu),
        fixChecksum
          ? 'เปิดปรับ Checksum 8-bit อัตโนมัติตอนเขียน'
          : (romAnalysis.inspect.checksumValid
            ? `Checksum 8-bit ถูกต้อง (0x00 ที่ ${romAnalysis.inspect.checksumOffsetHex})`
            : `Sum=0x${romAnalysis.inspect.sum8.toString(16).toUpperCase().padStart(2, '0')} ที่ ${romAnalysis.inspect.checksumOffsetHex}${isShindengenEcu ? ' (แจ้งเตือนเท่านั้น — กล่อง Shindengen/RH850 ใช้ Checksum เฉพาะช่วง)' : ' (ต้องเปิดแก้ Checksum อัตโนมัติก่อนอัด)'}`)
      ));
    } else {
      checks.push(makeCheck('checksum_status', '7. ผลรวม Checksum 8-bit', 'fail', Boolean(requireChecksum), 'ยังไม่ได้เลือกไฟล์ .bin'));
    }

    if (hasTableErrors) {
      checks.push(makeCheck(
        'table_integrity',
        '8. ความถูกต้องของตารางใน .xdf/.bin',
        'fail',
        true,
        'พบช่อง ERR ในตาราง (ที่อยู่เกินไฟล์หรือสูตรคำนวณผิด) — ห้ามอัดลงกล่องจนกว่าจะแก้ไข'
      ));
    }

    if (enforceVendorSupport && isShindengenEcu) {
      checks.push(makeCheck(
        'vendor_support',
        'ค่ายกล่องที่รองรับการดูด/อัด',
        'fail',
        true,
        'กล่อง Shindengen รุ่นนี้ยังไม่รองรับการดูด/อัด (รองรับเฉพาะแก้ไฟล์ .bin/.xdf และดูค่าสด)'
      ));
    }

    const vendorSupport = {
      vendor: liveVendorStr || null,
      isShindengen: isShindengenEcu,
      readSupported: Boolean(lookup.known && !isShindengenEcu),
      writeSupported: Boolean(lookup.known && !isShindengenEcu),
      lockReason: isShindengenEcu
        ? 'กล่อง Shindengen รุ่นนี้ยังไม่รองรับการดูด/อัด (รองรับเฉพาะแก้ไฟล์ .bin/.xdf และดูค่าสด)'
        : null
    };

    const blockingReasons = checks.filter((c) => c.blocking && c.status !== 'pass').map((c) => c.detail);
    const canFlash = blockingReasons.length === 0;
    const verdict = canFlash ? 'READY' : 'BLOCKED';

    const liveSummary = {
      ecuResponded: Boolean(liveProbe.ecuResponded),
      ecmidHex: ecuIdDecoded.valid ? ecuIdDecoded.ecmidHex : '-',
      ecmidCompact: ecmidCompact || '',
      known: Boolean(lookup.known),
      source: lookup.source || null,
      partNumber: lookup.known ? (lookup.partNumber || lookup.ecuCode) : (ecuIdDecoded.valid ? 'ไม่พบรุ่นในฐานข้อมูล' : 'ไม่อ่านค่าได้'),
      ecuCode: lookup.known ? lookup.ecuCode : '',
      compatibleCodes: lookup.known && Array.isArray(lookup.compatibleCodes) ? lookup.compatibleCodes : [],
      partPrefix: lookup.known ? lookup.partPrefix : '',
      vendor: lookup.known ? (lookup.vendor || 'Honda ECU') : '-',
      model: lookup.known ? (lookup.model || 'ไม่พบรุ่นในฐานข้อมูล') : (ecuIdDecoded.valid ? 'ไม่พบรุ่นในฐานข้อมูล' : 'ไม่พบกล่อง ECU'),
      years: lookup.known ? (lookup.years || '') : '',
      expectedRomKb: lookup.known ? lookup.expectedRomKb : null,
      voltage: liveProbe.voltage != null ? liveProbe.voltage : null,
      rpm: liveProbe.rpm != null ? liveProbe.rpm : null,
      speed: liveProbe.speed != null ? liveProbe.speed : null,
      pingOkCount,
      pingTotal
    };

    return {
      verdict,
      canFlash,
      matchStatus,
      needsRegistration,
      vendorSupport,
      binaryEcmidFound: binarySearch.found,
      binaryEcmidOffsetHex: binarySearch.offsetHex,
      blockingReasons,
      checks,
      liveSummary,
      fileSummary,
      evaluatedAt: Date.now()
    };
  }

  return {
    ECM_DATABASE_JSON,
    HONDA_MODEL_FAMILIES,
    HONDA_ECU_CATALOG,
    BUILTIN_ECMID_DB,
    BUILTIN_PART_INDEX,
    CATALOG_INTEGRITY_REPORT,
    validateCatalogIntegrity,
    normalizePartCode,
    normalizeEcmidHex,
    decodeEcmId,
    matchModel,
    resolveModelFromCode,
    parsePartNumber,
    decodeHondaEcuIdFrame,
    lookupEcmid,
    identifyRomFile,
    evaluatePreFlashSafety
  };
}));
