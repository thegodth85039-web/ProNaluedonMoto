(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.TunerXdf = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const NON_XML_ERROR_TH = 'ไฟล์ XDF นี้ไม่ใช่ XML ปกติ โปรแกรมเปิดไม่ได้';

  const KNOWN_TOP_TAGS = new Set([
    'XDFHEADER', 'XDFTABLE', 'XDFCONSTANT', 'XDFFLAG', 'XDFFUNCTION', 'XDFPATCH', 'XDFCHECKSUM'
  ]);
  const KNOWN_HEADER_TAGS = new Set([
    'FLAGS', 'FILEVERSION', 'DEFTITLE', 'DESCRIPTION', 'AUTHOR', 'BASEOFFSET', 'DEFAULTS', 'REGION', 'CATEGORY'
  ]);

  function unescapeXml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function decodeXdfBytes(input) {
    if (typeof input === 'string') {
      return { text: input.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
    }
    const u8 = input instanceof Uint8Array ? input : new Uint8Array(input || []);
    if (!u8.length) return { text: '', encoding: 'utf-8' };

    // Fast binary / encrypted XDF detection (e.g. TunerPro 05 22 97 header)
    if (u8.length >= 3 && u8[0] === 0x05 && u8[1] === 0x22 && u8[2] === 0x97) {
      return { text: null, encoding: 'binary' };
    }
    // Check UTF-16 BOM before rejecting NULs
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE && typeof TextDecoder !== 'undefined') {
      return { text: new TextDecoder('utf-16le').decode(u8.slice(2)).replace(/^\uFEFF/, ''), encoding: 'utf-16le' };
    }
    if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF && typeof TextDecoder !== 'undefined') {
      try {
        return { text: new TextDecoder('utf-16be').decode(u8.slice(2)).replace(/^\uFEFF/, ''), encoding: 'utf-16be' };
      } catch (_) {}
    }

    let nulCount = 0;
    const probeLen = Math.min(u8.length, 512);
    for (let i = 0; i < probeLen; i++) {
      if (u8[i] === 0x00) nulCount += 1;
    }
    if (nulCount > 4) return { text: null, encoding: 'binary' };

    const hasUtf8Bom = u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF;
    const cleanArr = hasUtf8Bom ? u8.slice(3) : u8;

    // 1) Try strict UTF-8 first
    if (typeof TextDecoder !== 'undefined') {
      try {
        return { text: new TextDecoder('utf-8', { fatal: true }).decode(cleanArr), encoding: hasUtf8Bom ? 'utf-8-bom' : 'utf-8' };
      } catch (_) {
        // 2) Fallback to Windows-874 (Thai legacy TunerPro / WinOLS encoding)
        try {
          return { text: new TextDecoder('windows-874').decode(cleanArr), encoding: 'windows-874' };
        } catch (_w) {
          // 3) Last-resort Latin-1
          return { text: new TextDecoder('latin1').decode(cleanArr), encoding: 'latin1' };
        }
      }
    }
    if (typeof Buffer !== 'undefined') {
      return { text: Buffer.from(cleanArr).toString('utf8'), encoding: 'utf-8' };
    }
    return { text: '', encoding: 'utf-8' };
  }

  function decodeUtf8Bytes(input) {
    return decodeXdfBytes(input).text;
  }

  function parseIntAuto(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const s = String(val).trim();
    if (/^-?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseAddressAuto(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const s = String(val).trim();
    if (/^-?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
    if (/^-?[0-9a-f]+$/i.test(s) && /[a-f]/i.test(s)) return parseInt(s, 16);
    const n = parseInt(s, 10);
    return Number.isFinite(n) ? n : fallback;
  }

  function parseNumAuto(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const n = Number(String(val).trim());
    return Number.isFinite(n) ? n : fallback;
  }

  // Lightweight standards-compliant XML tree builder for Node (when DOMParser is unavailable)
  // Browser ALWAYS uses native window.DOMParser('application/xml').
  function parseXmlFallbackNode(xmlText) {
    const clean = String(xmlText || '')
      .replace(/^\uFEFF/, '')
      .replace(/<\?xml[\s\S]*?\?>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trim();

    if (!clean.startsWith('<')) return null;

    const rootNode = { tagName: '#document', attrs: {}, children: [], textContent: '' };
    const stack = [rootNode];
    const tagRe = /<(\/)?([A-Za-z_][A-Za-z0-9_:-]*)([^>]*?)(\/)?>/g;
    let lastIdx = 0;
    let match;

    while ((match = tagRe.exec(clean)) !== null) {
      const between = clean.slice(lastIdx, match.index);
      if (between && stack.length > 1) {
        stack[stack.length - 1].textContent += unescapeXml(between);
      }
      lastIdx = tagRe.lastIndex;

      const isClose = Boolean(match[1]);
      const tagName = match[2];
      const rawAttrs = match[3] || '';
      const isSelfClose = Boolean(match[4]);

      if (isClose) {
        if (stack.length <= 1) return null; // unbalanced close
        const top = stack[stack.length - 1];
        if (top.tagName.toUpperCase() !== tagName.toUpperCase()) return null; // mismatched tags
        stack.pop();
      } else {
        const attrs = {};
        const attrRe = /([A-Za-z_][A-Za-z0-9_:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
        let am;
        while ((am = attrRe.exec(rawAttrs)) !== null) {
          attrs[am[1].toLowerCase()] = unescapeXml(am[2] !== undefined ? am[2] : am[3]);
        }
        const el = { tagName, attrs, children: [], textContent: '' };
        stack[stack.length - 1].children.push(el);
        if (!isSelfClose) {
          stack.push(el);
        }
      }
    }

    if (stack.length !== 1) return null; // unclosed tag
    if (rootNode.children.length !== 1) return null;
    return rootNode.children[0];
  }

  function domToNode(domEl) {
    const attrs = {};
    if (domEl.attributes) {
      for (let i = 0; i < domEl.attributes.length; i++) {
        const a = domEl.attributes[i];
        attrs[String(a.name || '').toLowerCase()] = a.value;
      }
    }
    const children = [];
    let directText = '';
    for (let i = 0; i < domEl.childNodes.length; i++) {
      const ch = domEl.childNodes[i];
      if (ch.nodeType === 1) {
        children.push(domToNode(ch));
      } else if (ch.nodeType === 3 || ch.nodeType === 4) {
        directText += ch.nodeValue || '';
      }
    }
    return {
      tagName: domEl.tagName,
      attrs,
      children,
      textContent: directText
    };
  }

  function parseXmlToTree(xmlText) {
    if (!xmlText || typeof xmlText !== 'string') return null;
    const trimmed = xmlText.trim();
    if (!trimmed.startsWith('<')) return null;

    if (typeof DOMParser !== 'undefined') {
      try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(trimmed, 'application/xml');
        if (!doc || !doc.documentElement) return null;
        const errEl = doc.getElementsByTagName('parsererror')[0];
        if (errEl) return null;
        return domToNode(doc.documentElement);
      } catch (_) {
        return null;
      }
    }
    return parseXmlFallbackNode(trimmed);
  }

  function findChild(node, tagName) {
    const target = String(tagName || '').toUpperCase();
    return (node.children || []).find((c) => c.tagName.toUpperCase() === target) || null;
  }

  function findChildren(node, tagName) {
    const target = String(tagName || '').toUpperCase();
    return (node.children || []).filter((c) => c.tagName.toUpperCase() === target);
  }

  function repairThaiMojibake(str) {
    if (!str || typeof str !== 'string') return str;
    if (/[\u0E00-\u0E7F]/.test(str)) return str;
    return str.replace(/[\u00A1-\u00DA\u00DF-\u00FB]{2,}/g, (run) => {
      let hasConsonant = false;
      let out = '';
      for (let i = 0; i < run.length; i++) {
        const b = run.charCodeAt(i);
        if (b >= 0xA1 && b <= 0xCE) hasConsonant = true;
        out += String.fromCharCode(b + 0x0D60);
      }
      return hasConsonant ? out : run;
    });
  }

  function childText(node, tagName, fallback = '') {
    const c = findChild(node, tagName);
    return c ? repairThaiMojibake(String(c.textContent || '').trim()) : fallback;
  }

  function parseEmbeddedData(embNode, defaults) {
    if (!embNode) return null;
    const a = embNode.attrs || {};
    const typeFlags = parseIntAuto(a.mmedtypeflags, null);

    // TunerPro mmedtypeflags bit meanings:
    // bit 0 (0x01) = signed
    // bit 1 (0x02) = lsbfirst (little-endian)
    // bit 2 (0x04) = column-major order (majororder=col)
    // bit 16 (0x10000) or float attr = IEEE float
    const signed = typeFlags !== null ? Boolean(typeFlags & 0x01) : Boolean(defaults.signed);
    const lsbFirst = typeFlags !== null ? Boolean(typeFlags & 0x02) : Boolean(defaults.lsbFirst);
    const colMajor = typeFlags !== null ? Boolean(typeFlags & 0x04) : false;
    const isFloat = typeFlags !== null ? Boolean(typeFlags & 0x10000) : Boolean(defaults.float);

    const address = a.mmedaddress !== undefined ? parseAddressAuto(a.mmedaddress, null) : null;
    const elementSizeBits = parseIntAuto(a.mmedelementsizebits, defaults.dataSizeInBits || 8);
    const rowCount = parseIntAuto(a.mmedrowcount, 1);
    const colCount = parseIntAuto(a.mmedcolcount, 1);
    const majorStrideBits = parseIntAuto(a.mmedmajorstridebits, 0);
    const minorStrideBits = parseIntAuto(a.mmedminorstridebits, 0);

    return {
      address,
      elementSizeBits,
      rowCount: Math.max(1, rowCount),
      colCount: Math.max(1, colCount),
      majorStrideBits,
      minorStrideBits,
      typeFlags: typeFlags !== null ? typeFlags : 0,
      signed,
      lsbFirst,
      majorOrder: colMajor ? 'col' : 'row',
      isFloat,
      rawAttrs: a
    };
  }

  function parseMath(parentNode) {
    const mathNode = findChild(parentNode, 'MATH');
    if (!mathNode) {
      return { equation: 'X', vars: [] };
    }
    const equation = String((mathNode.attrs && mathNode.attrs.equation) || 'X').trim() || 'X';
    const vars = findChildren(mathNode, 'VAR').map((v) => ({
      id: String((v.attrs && v.attrs.id) || 'X').trim(),
      type: String((v.attrs && v.attrs.type) || '').trim(),
      address: v.attrs && v.attrs.address !== undefined ? parseAddressAuto(v.attrs.address, null) : null,
      linkId: String((v.attrs && v.attrs.linkid) || '').trim(),
      sizeInBits: parseIntAuto(v.attrs && v.attrs.sizeinbits, null),
      flags: parseIntAuto(v.attrs && v.attrs.flags, null)
    }));
    return { equation, vars };
  }

  function parseAxis(axisNode, defaults) {
    const id = String((axisNode.attrs && axisNode.attrs.id) || '').toLowerCase();
    const uniqueId = String((axisNode.attrs && axisNode.attrs.uniqueid) || '').trim();
    const embNode = findChild(axisNode, 'EMBEDDEDDATA');
    const embedded = parseEmbeddedData(embNode, defaults);
    const embedInfoNode = findChild(axisNode, 'EMBEDINFO');
    const embedInfo = embedInfoNode ? {
      type: parseIntAuto(embedInfoNode.attrs && embedInfoNode.attrs.type, 1),
      linkObjId: String((embedInfoNode.attrs && embedInfoNode.attrs.linkobjid) || '').trim()
    } : null;

    const indexCount = parseIntAuto(childText(axisNode, 'indexcount', ''), null);
    const units = childText(axisNode, 'units', '');
    const decimalPl = parseIntAuto(childText(axisNode, 'decimalpl', ''), defaults.sigDigits != null ? defaults.sigDigits : 2);
    const outputType = parseIntAuto(childText(axisNode, 'outputtype', ''), defaults.outputType || 1);
    const min = parseNumAuto(childText(axisNode, 'min', ''), null);
    const max = parseNumAuto(childText(axisNode, 'max', ''), null);
    const math = parseMath(axisNode);

    const labels = [];
    findChildren(axisNode, 'LABEL').forEach((ln) => {
      const idx = parseIntAuto(ln.attrs && ln.attrs.index, labels.length);
      const val = ln.attrs && ln.attrs.value !== undefined ? repairThaiMojibake(String(ln.attrs.value)) : '';
      labels[idx] = val;
    });

    return {
      id,
      uniqueId,
      embedded,
      embedInfo,
      indexCount: indexCount !== null ? Math.max(1, indexCount) : (labels.length || 1),
      units,
      decimalPl: Math.max(0, Math.min(6, decimalPl)),
      outputType,
      min,
      max,
      math,
      labels
    };
  }

  function parseCategoriesOf(itemNode, categoryMap) {
    const ids = [];
    const names = [];
    findChildren(itemNode, 'CATEGORYMEM').forEach((cm) => {
      const catIdx = parseIntAuto(cm.attrs && cm.attrs.category, null);
      if (catIdx !== null) {
        ids.push(catIdx);
        if (categoryMap.has(catIdx)) names.push(categoryMap.get(catIdx));
      }
    });
    return { categoryIds: ids, categories: names };
  }

  function parseXdf(input, fileName = 'definition.xdf') {
    const text = decodeUtf8Bytes(input);
    if (!text) {
      return {
        ok: false,
        encrypted: true,
        error: NON_XML_ERROR_TH
      };
    }

    const rootNode = parseXmlToTree(text);
    if (!rootNode || rootNode.tagName.toUpperCase() !== 'XDFFORMAT') {
      return {
        ok: false,
        encrypted: true,
        error: NON_XML_ERROR_TH
      };
    }

    const warnings = [];
    const tagsFound = new Set(['XDFFORMAT']);
    const unknownTags = new Set();

    function collectTags(node) {
      tagsFound.add(node.tagName.toUpperCase());
      (node.children || []).forEach(collectTags);
    }
    collectTags(rootNode);

    const headerNode = findChild(rootNode, 'XDFHEADER');
    const baseOffsetNode = headerNode ? findChild(headerNode, 'BASEOFFSET') : null;
    const baseOffset = {
      offset: baseOffsetNode ? parseAddressAuto(baseOffsetNode.attrs && baseOffsetNode.attrs.offset, 0) : 0,
      subtract: baseOffsetNode ? String((baseOffsetNode.attrs && baseOffsetNode.attrs.subtract) || '0') === '1' : false
    };

    const defNode = headerNode ? findChild(headerNode, 'DEFAULTS') : null;
    const defaults = {
      dataSizeInBits: defNode ? parseIntAuto(defNode.attrs && defNode.attrs.datasizeinbits, 8) : 8,
      sigDigits: defNode ? parseIntAuto(defNode.attrs && defNode.attrs.sigdigits, 2) : 2,
      outputType: defNode ? parseIntAuto(defNode.attrs && defNode.attrs.outputtype, 1) : 1,
      signed: defNode ? String((defNode.attrs && defNode.attrs.signed) || '0') === '1' : false,
      lsbFirst: defNode ? String((defNode.attrs && defNode.attrs.lsbfirst) || '0') === '1' : false,
      float: defNode ? String((defNode.attrs && defNode.attrs.float) || '0') === '1' : false
    };

    const categories = [];
    const categoryMap = new Map();
    if (headerNode) {
      (headerNode.children || []).forEach((ch) => {
        const u = ch.tagName.toUpperCase();
        if (!KNOWN_HEADER_TAGS.has(u)) {
          unknownTags.add(u);
        }
      });
      findChildren(headerNode, 'CATEGORY').forEach((cat) => {
        const idx = parseAddressAuto(cat.attrs && cat.attrs.index, categories.length);
        const name = repairThaiMojibake(String((cat.attrs && cat.attrs.name) || `Category ${idx}`).trim());
        // TunerPro CATEGORYMEM uses (categoryIndex + 1) when index is 0-based
        categories.push({ index: idx, memId: idx + 1, name });
        categoryMap.set(idx + 1, name);
        categoryMap.set(idx, name);
      });
    }

    const header = {
      version: String((rootNode.attrs && rootNode.attrs.version) || ''),
      title: headerNode ? childText(headerNode, 'DEFTITLE', fileName) : fileName,
      description: headerNode ? childText(headerNode, 'DESCRIPTION', '') : '',
      author: headerNode ? childText(headerNode, 'AUTHOR', '') : '',
      fileVersion: headerNode ? childText(headerNode, 'FILEVERSION', '') : '',
      baseOffset,
      defaults,
      categories
    };

    const tables = [];
    const flags = [];
    const constants = [];
    const functions = [];
    const patches = [];
    const checksumHints = [];

    let seq = 0;
    (rootNode.children || []).forEach((ch) => {
      const tag = ch.tagName.toUpperCase();
      if (!KNOWN_TOP_TAGS.has(tag)) {
        unknownTags.add(tag);
        warnings.push(`ข้ามแท็กที่ยังไม่รองรับ: <${ch.tagName}>`);
        return;
      }

      if (tag === 'XDFHEADER') return;

      const uniqueId = String((ch.attrs && ch.attrs.uniqueid) || `item_${++seq}`).trim();
      const title = childText(ch, 'TITLE', `${tag} #${seq}`);
      const description = childText(ch, 'DESCRIPTION', '');
      const catInfo = parseCategoriesOf(ch, categoryMap);

      if (/checksum|crc|sum/i.test(`${title} ${description}`)) {
        checksumHints.push({ kind: tag, title, description });
      }

      if (tag === 'XDFTABLE') {
        const axes = {};
        findChildren(ch, 'XDFAXIS').forEach((ax) => {
          const parsedAx = parseAxis(ax, defaults);
          if (parsedAx.id) axes[parsedAx.id] = parsedAx;
        });
        const zAxis = axes.z || null;
        const xAxis = axes.x || null;
        const yAxis = axes.y || null;
        const rows = (zAxis && zAxis.embedded && zAxis.embedded.rowCount > 1)
          ? zAxis.embedded.rowCount
          : (yAxis ? yAxis.indexCount : 1);
        const cols = (zAxis && zAxis.embedded && zAxis.embedded.colCount > 1)
          ? zAxis.embedded.colCount
          : (xAxis ? xAxis.indexCount : 1);

        tables.push({
          id: `tbl_${uniqueId}`,
          uniqueId,
          kind: 'table',
          title,
          description,
          categoryIds: catInfo.categoryIds,
          categories: catInfo.categories,
          rows: Math.max(1, rows),
          cols: Math.max(1, cols),
          isScalarLike: rows <= 1 && cols <= 1,
          xAxis,
          yAxis,
          zAxis
        });
      } else if (tag === 'XDFFLAG') {
        const emb = parseEmbeddedData(findChild(ch, 'EMBEDDEDDATA'), defaults);
        const maskText = childText(ch, 'MASK', '0x01');
        const mask = parseAddressAuto(maskText, 1);
        flags.push({
          id: `flg_${uniqueId}`,
          uniqueId,
          kind: 'flag',
          title,
          description,
          categoryIds: catInfo.categoryIds,
          categories: catInfo.categories,
          embedded: emb,
          mask
        });
      } else if (tag === 'XDFCONSTANT') {
        const emb = parseEmbeddedData(findChild(ch, 'EMBEDDEDDATA'), defaults);
        const math = parseMath(ch);
        const units = childText(ch, 'UNITS', '');
        const decimalPl = parseIntAuto(childText(ch, 'DECIMALPL', ''), defaults.sigDigits != null ? defaults.sigDigits : 2);
        const outputType = parseIntAuto(childText(ch, 'OUTPUTTYPE', ''), defaults.outputType || 1);
        const min = parseNumAuto(childText(ch, 'RANGEHIGH', '') ? childText(ch, 'RANGELOW', '') : childText(ch, 'MIN', ''), null);
        const max = parseNumAuto(childText(ch, 'RANGEHIGH', '') || childText(ch, 'MAX', ''), null);
        constants.push({
          id: `cst_${uniqueId}`,
          uniqueId,
          kind: 'constant',
          title,
          description,
          categoryIds: catInfo.categoryIds,
          categories: catInfo.categories,
          embedded: emb,
          math,
          units,
          decimalPl: Math.max(0, Math.min(6, decimalPl)),
          outputType,
          min,
          max
        });
      } else if (tag === 'XDFFUNCTION') {
        const axes = {};
        findChildren(ch, 'XDFAXIS').forEach((ax) => {
          const parsedAx = parseAxis(ax, defaults);
          if (parsedAx.id) axes[parsedAx.id] = parsedAx;
        });
        functions.push({
          id: `fnc_${uniqueId}`,
          uniqueId,
          kind: 'function',
          title,
          description,
          categoryIds: catInfo.categoryIds,
          categories: catInfo.categories,
          xAxis: axes.x || null,
          yAxis: axes.y || null
        });
      } else if (tag === 'XDFPATCH') {
        const entries = findChildren(ch, 'XDFPATCHENTRY').map((pe) => ({
          name: repairThaiMojibake(String((pe.attrs && pe.attrs.name) || '')),
          address: parseAddressAuto(pe.attrs && pe.attrs.address, 0),
          dataSize: parseAddressAuto(pe.attrs && pe.attrs.datasize, 0),
          patchData: String((pe.attrs && pe.attrs.patchdata) || ''),
          baseData: String((pe.attrs && pe.attrs.basedata) || '')
        }));
        patches.push({
          id: `ptc_${uniqueId}`,
          uniqueId,
          kind: 'patch',
          title,
          description,
          categoryIds: catInfo.categoryIds,
          categories: catInfo.categories,
          entries
        });
      } else if (tag === 'XDFCHECKSUM') {
        checksumHints.push({ kind: 'XDFCHECKSUM', title, description });
        warnings.push(`พบแท็ก <XDFCHECKSUM> ("${title}") — โปรแกรมจะไม่คำนวณ Checksum อัตโนมัติตามข้อกำหนดความปลอดภัย`);
      }
    });

    if (unknownTags.size > 0) {
      warnings.push(`พบแท็กที่อยู่นอกสเปกหลักและข้ามไว้อย่างปลอดภัย: ${Array.from(unknownTags).join(', ')}`);
    }

    const byUniqueId = new Map();
    [...tables, ...flags, ...constants, ...functions, ...patches].forEach((it) => {
      if (it.uniqueId) byUniqueId.set(it.uniqueId, it);
    });

    return {
      ok: true,
      encrypted: false,
      fileName,
      header,
      tables,
      flags,
      constants,
      functions,
      patches,
      byUniqueId,
      checksumHints,
      warnings,
      report: {
        tagsFound: Array.from(tagsFound).sort(),
        unknownTags: Array.from(unknownTags).sort(),
        counts: {
          XDFTABLE: tables.length,
          XDFFLAG: flags.length,
          XDFCONSTANT: constants.length,
          XDFFUNCTION: functions.length,
          XDFPATCH: patches.length
        },
        baseOffset,
        defaults,
        categoryCount: categories.length,
        checksumHintCount: checksumHints.length
      }
    };
  }

  return {
    NON_XML_ERROR_TH,
    repairThaiMojibake,
    parseXdf,
    parseIntAuto,
    parseAddressAuto
  };
}));
