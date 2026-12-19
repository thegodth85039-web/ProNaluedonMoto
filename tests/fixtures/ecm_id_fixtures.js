'use strict';

/**
 * TEST-ONLY FIXTURES for Honda K-Line ECM ID decoding & 111-model exact matching.
 * STRICTLY ISOLATED under tests/fixtures/ — NEVER imported or bundled in production code (src/).
 */

const Obd = require('../../src/core/obdProtocol');

function buildValidKlineEcuIdFrame(ecmidBytes5, { includeTxEcho = true } = {}) {
  const frameBody = [0x02, 0x0C, 0x71, 0x00, 0x00, 0x00, ...ecmidBytes5];
  const chk = Obd.hondaChecksum(frameBody);
  const fullResp = [...frameBody, chk];
  return includeTxEcho ? [...Obd.HONDA_KLINE_FRAMES.ECU_ID, ...fullResp] : fullResp;
}

const VALID_SINGLE_CASES = [
  {
    name: 'Giorno+ 125 (K3MH-T71)',
    ecm_id: '0106A70D01',
    bytes5: [0x01, 0x06, 0xA7, 0x0D, 0x01],
    expectedHex: '01 06 A7 0D 01',
    expectedPartCode: 'K3MH-T71',
    expectedModel: 'Honda Giorno+ 125',
    expectedManufacturer: 'SHINDENGEN'
  },
  {
    name: 'Giorno+ 125 (K3MF-T01)',
    ecm_id: '01052A0D01',
    bytes5: [0x01, 0x05, 0x2A, 0x0D, 0x01],
    expectedHex: '01 05 2A 0D 01',
    expectedPartCode: 'K3MF-T01',
    expectedModel: 'Honda Giorno+ 125',
    expectedManufacturer: 'SHINDENGEN'
  },
  {
    name: 'PCX 160 (K1ZT-TC2)',
    ecm_id: '0105B30D02',
    bytes5: [0x01, 0x05, 0xB3, 0x0D, 0x02],
    expectedHex: '01 05 B3 0D 02',
    expectedPartCode: 'K1ZT-TC2',
    expectedModel: 'Honda PCX 160',
    expectedManufacturer: 'SHINDENGEN'
  }
];

const SHARED_MULTI_CASES = [
  {
    name: 'Wave 110i shared same-model (K58-TC0 & K58-T81)',
    ecm_id: '0102B90D01',
    bytes5: [0x01, 0x02, 0xB9, 0x0D, 0x01],
    expectedHex: '01 02 B9 0D 01',
    expectedCount: 2,
    expectedPartCodes: ['K58-TC0', 'K58-T81'],
    expectedModels: ['Honda Wave 110i']
  },
  {
    name: 'Cross-model shared (Dream 110i K76-T61 & Wave 110i K03-H01)',
    ecm_id: '0101880D01',
    bytes5: [0x01, 0x01, 0x88, 0x0D, 0x01],
    expectedHex: '01 01 88 0D 01',
    expectedCount: 2,
    expectedPartCodes: ['K76-T61', 'K03-H01'],
    expectedModels: ['Honda Dream 110i', 'Honda Wave 110i']
  }
];

const NOT_IN_DB_CASES = {
  // Wave 110i 2019-2020 K58-888 is NOT in ecm_database.json — must NEVER guess K58-TC2!
  missingPartCode: 'K58-888',
  missingFullPartCode: '38770-K58-888',
  unknownEcmBytes5: [0x01, 0x99, 0x88, 0x77, 0x66],
  unknownEcmHex: '01 99 88 77 66'
};

const ERROR_FRAMES = {
  empty: [],
  truncated: buildValidKlineEcuIdFrame([0x01, 0x06, 0xA7, 0x0D, 0x01], { includeTxEcho: false }).slice(0, 8),
  badChecksum: (() => {
    const f = buildValidKlineEcuIdFrame([0x01, 0x06, 0xA7, 0x0D, 0x01], { includeTxEcho: false });
    f[f.length - 1] ^= 0xFF;
    return f;
  })(),
  negativeResponse: [0x02, 0x06, 0x7F, 0x71, 0x12, 0xFC]
};

// VERIFIED REAL HARDWARE CAPTURE (Honda PCX 160 2023+ K1ZP-T71 SHINDENGEN via FTDI VID=0x0403 PID=0x6001)
const REAL_PCX160_K1ZP_T71_CAPTURE = {
  txWithRxEcho: [0x72, 0x05, 0x71, 0x00, 0x18, 0x02, 0x0F, 0x71, 0x00, 0x01, 0x05, 0x04, 0x0D, 0x01, 0xEE, 0x00, 0x00, 0x00, 0x00, 0x78],
  rxOnly: [0x02, 0x0F, 0x71, 0x00, 0x01, 0x05, 0x04, 0x0D, 0x01, 0xEE, 0x00, 0x00, 0x00, 0x00, 0x78],
  expectedChecksum: 0x78,
  expectedOffsetStart: 4,
  expectedOffsetEnd: 8,
  expectedHex: '01 05 04 0D 01',
  expectedCompact: '0105040D01',
  expectedPartCode: 'K1ZP-T71',
  expectedModel: 'Honda PCX 160',
  expectedManufacturer: 'SHINDENGEN',
  expectedRomKb: 384
};

module.exports = {
  buildValidKlineEcuIdFrame,
  VALID_SINGLE_CASES,
  SHARED_MULTI_CASES,
  NOT_IN_DB_CASES,
  ERROR_FRAMES,
  REAL_PCX160_K1ZP_T71_CAPTURE
};
