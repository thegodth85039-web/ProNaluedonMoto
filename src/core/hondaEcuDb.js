(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./hondaRom'),
      require('./obdProtocol')
    );
  } else {
    root.HondaEcuDb = factory(root.HondaRom, root.ObdProtocol);
  }
}(typeof self !== 'undefined' ? self : this, function (HondaRom, ObdProtocol) {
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

  // Official Thailand K-Line ECU Catalog (111 models / part codes across 104 unique 5-byte ECMIDs)
  const HONDA_ECU_CATALOG = [
    // Honda ADV 150
    { model: 'Honda ADV 150', partCode: 'K0WF-T01', ecmid: '01037C0D01', vendor: 'Shindengen', romKb: 384, years: '2019-2020', signal: 'K-LINE' },
    { model: 'Honda ADV 150', partCode: 'K0WL-T01', ecmid: '01048D0D01', vendor: 'Shindengen', romKb: 384, years: '2019-2021', signal: 'K-LINE' },
    // Honda ADV 160
    { model: 'Honda ADV 160', partCode: 'K0WM-TA1', ecmid: '01048E0D01', vendor: 'Shindengen', romKb: 384, years: '2022-2024', signal: 'K-LINE' },
    // Honda CB150R
    { model: 'Honda CB150R', partCode: 'K94-T02', ecmid: '0102A00D01', vendor: 'Keihin', romKb: 96, years: '2018-2019', signal: 'K-LINE' },
    // Honda CBR 150R
    { model: 'Honda CBR 150R', partCode: 'K45-NA1', ecmid: '0103420D01', vendor: 'Keihin', romKb: 64, years: '2018-2020', signal: 'K-LINE' },
    { model: 'Honda CBR 150R', partCode: 'K45-TA1', ecmid: '0103250D01', vendor: 'Keihin', romKb: 64, years: '2019+', signal: 'K-LINE' },
    // Honda CBR 250 R
    { model: 'Honda CBR 250 R', partCode: 'KYJ-901', ecmid: '0100B80D01', vendor: 'Keihin', romKb: 56, years: '2011-2014', signal: 'K-LINE' },
    // Honda CBR150R
    { model: 'Honda CBR150R', partCode: 'KPP-602', ecmid: '0145F60D02', vendor: 'Keihin', romKb: 56, years: '2010-2012', signal: 'K-LINE' },
    { model: 'Honda CBR150R', partCode: 'KPP-T03', ecmid: '0100C50D02', vendor: 'Keihin', romKb: 56, years: '2011-2017', signal: 'K-LINE' },
    // Honda CBR300F & R / CBR300R / CBR300R & CB300F
    { model: 'Honda CBR300F & R', partCode: 'K33-951', ecmid: '01019E0D01', vendor: 'Keihin', romKb: 128, years: '2014-2016', signal: 'K-LINE' },
    { model: 'Honda CBR300R', partCode: 'K33-N02', ecmid: '0102620D01', vendor: 'Keihin', romKb: 64, years: '2014-2016', signal: 'K-LINE' },
    { model: 'Honda CBR300R & CB300F', partCode: 'K33-T53', ecmid: '0101740D02', vendor: 'Keihin', romKb: 128, years: '2014-2016', signal: 'K-LINE' },
    // Honda Click 110i
    { model: 'Honda Click 110i', partCode: 'KVB-S53', ecmid: '0100DF0D02', vendor: 'Keihin', romKb: 48, years: '2010-2012', signal: 'K-LINE' },
    // Honda Click 125
    { model: 'Honda Click 125', partCode: 'K60F-T01', ecmid: '0101D00D01', vendor: 'Shindengen', romKb: 384, years: '2017-2019', signal: 'K-LINE' },
    { model: 'Honda Click 125', partCode: 'K60S-T71', ecmid: '01030A0D01', vendor: 'Shindengen', romKb: 384, years: '2017-2019', signal: 'K-LINE' },
    { model: 'Honda Click 125', partCode: 'KZR-701', ecmid: '0100FD0D01', vendor: 'Shindengen', romKb: 384, years: '2012+', signal: 'K-LINE' },
    { model: 'Honda Click 125', partCode: 'KZR-702', ecmid: '0100FE0D02', vendor: 'Shindengen', romKb: 384, years: '2012+', signal: 'K-LINE' },
    // Honda Click 125i
    { model: 'Honda Click 125i', partCode: 'K2VH-T11', ecmid: '0104DC0D01', vendor: 'Shindengen', romKb: 256, years: '2023-2025', signal: 'K-LINE' },
    // Honda Click 150
    { model: 'Honda Click 150', partCode: 'K59K-T11', ecmid: '0103070D01', vendor: 'Shindengen', romKb: 384, years: '2018-2019', signal: 'K-LINE' },
    // Honda Click 160i
    { model: 'Honda Click 160i', partCode: 'K2SF-T01', ecmid: '01046D0D01', vendor: 'Shindengen', romKb: 256, years: '2022+', signal: 'K-LINE' },
    { model: 'Honda Click 160i', partCode: 'K2SN-T51', ecmid: '01065F0D11', vendor: 'Shindengen', romKb: 256, years: '2026+', signal: 'K-LINE' },
    // Honda CRF
    { model: 'Honda CRF 250 Rally', partCode: 'KZZJ-L41', ecmid: '0102360F11', vendor: 'Keihin', romKb: 96, years: '2017-2019', signal: 'K-LINE' },
    { model: 'Honda CRF110F', partCode: 'KYK-D12', ecmid: '0102D10D01', vendor: 'Keihin', romKb: 64, years: '2019+', signal: 'K-LINE' },
    { model: 'Honda CRF250L', partCode: 'KZZ-903', ecmid: '01011A0D02', vendor: 'Keihin', romKb: 128, years: '2017-2019', signal: 'K-LINE' },
    { model: 'Honda CRF250L & LD & Rally', partCode: 'KZZJ-J01', ecmid: '0102360F11', vendor: 'Keihin', romKb: 96, years: '2017-2020', signal: 'K-LINE' },
    { model: 'Honda CRF250L & M', partCode: 'KZZ-902', ecmid: '01011A0D01', vendor: 'Keihin', romKb: 128, years: '2012-2013', signal: 'K-LINE' },
    { model: 'Honda CRF250L & Rally', partCode: 'KZZ-J01', ecmid: '0102360D01', vendor: 'Keihin', romKb: 96, years: '2017-2019', signal: 'K-LINE' },
    { model: 'Honda CRF250M', partCode: 'KZZ-A22', ecmid: '01015B0D01', vendor: 'Keihin', romKb: 128, years: '2013-2016', signal: 'K-LINE' },
    { model: 'Honda CRF300L & Rally', partCode: 'K1T-T01', ecmid: '0104070D01', vendor: 'Keihin', romKb: 96, years: '2021-2022', signal: 'K-LINE' },
    { model: 'Honda CRF300L & Rally', partCode: 'K1T-TA1', ecmid: '0104C60D01', vendor: 'Keihin', romKb: 96, years: '2023-2024', signal: 'K-LINE' },
    // Honda CT125
    { model: 'Honda CT125', partCode: 'K2E-T11', ecmid: '01047E0D01', vendor: 'Keihin', romKb: 64, years: '2023+', signal: 'K-LINE' },
    { model: 'Honda CT125', partCode: 'K2E-T31', ecmid: '0105EB0D01', vendor: 'Keihin', romKb: 64, years: '2025+', signal: 'K-LINE' },
    { model: 'Honda CT125', partCode: 'K2E-T32', ecmid: '0105EB0D02', vendor: 'Keihin', romKb: 64, years: '2025+', signal: 'K-LINE' },
    { model: 'Honda CT125', partCode: 'K2E-T01', ecmid: '0103B00D01', vendor: 'Keihin', romKb: 96, years: '2020-2023', signal: 'K-LINE' },
    { model: 'Honda CT125', partCode: 'K2E-T02', ecmid: '0103F90D01', vendor: 'Keihin', romKb: 96, years: '2020-2022', signal: 'K-LINE' },
    // Honda Dax 125
    { model: 'Honda Dax 125', partCode: 'K2W-T01', ecmid: '0104540D01', vendor: 'Keihin', romKb: 96, years: '2022-2026', signal: 'K-LINE' },
    // Honda Dream 110i
    { model: 'Honda Dream 110i', partCode: 'KZV-T03', ecmid: '01010E0D01', vendor: 'Keihin', romKb: 48, years: '2013-2014', signal: 'K-LINE' },
    { model: 'Honda Dream 110i', partCode: 'KZV-A61', ecmid: '0101BA0D01', vendor: 'Keihin', romKb: 64, years: '2014-2017', signal: 'K-LINE' },
    { model: 'Honda Dream 110i', partCode: 'K76-T62', ecmid: '0102B50D01', vendor: 'Keihin', romKb: 64, years: '2018-2019', signal: 'K-LINE' },
    { model: 'Honda Dream 110i', partCode: 'K76-T61', ecmid: '0101880D01', vendor: 'Keihin', romKb: 64, years: '2018-2019', signal: 'K-LINE' },
    { model: 'Honda Dream 110i', partCode: 'K1M-T01', ecmid: '0103FA0D01', vendor: 'Keihin', romKb: 64, years: '2021-2022', signal: 'K-LINE' },
    // Honda Forza 300
    { model: 'Honda Forza 300', partCode: 'K04-701', ecmid: '0101290D01', vendor: 'Keihin', romKb: 128, years: '2013-2017', signal: 'K-LINE' },
    // Honda Giorno+ 125
    { model: 'Honda Giorno+ 125', partCode: 'K3MF-T01', ecmid: '01052A0D01', vendor: 'Shindengen', romKb: 256, years: '2023-2025', signal: 'K-LINE' },
    { model: 'Honda Giorno+ 125', partCode: 'K3MH-T71', ecmid: '0106A70D01', vendor: 'Shindengen', romKb: 256, years: '2026+', signal: 'K-LINE' },
    // Honda Lead 125
    { model: 'Honda Lead 125', partCode: 'K2TA-T02', ecmid: '0104780D01', vendor: 'Shindengen', romKb: 256, years: '2022-2024', signal: 'K-LINE' },
    { model: 'Honda Lead 125', partCode: 'K2TG-T21', ecmid: '0105950D01', vendor: 'Shindengen', romKb: 256, years: '2024-2025', signal: 'K-LINE' },
    { model: 'Honda Lead 125', partCode: 'K2TK-T51', ecmid: '0106900D11', vendor: 'Shindengen', romKb: 256, years: '2026+', signal: 'K-LINE' },
    { model: 'Honda Lead 125', partCode: 'K12M-J61', ecmid: '0103960601', vendor: 'Shindengen', romKb: 384, years: '2016-2019', signal: 'K-LINE' },
    // Honda Monkey 125
    { model: 'Honda Monkey 125', partCode: 'K0F-T01', ecmid: '0102CA0D01', vendor: 'Keihin', romKb: 96, years: '2018+', signal: 'K-LINE' },
    { model: 'Honda Monkey 125', partCode: 'K0F-A01', ecmid: '0102CA0501', vendor: 'Keihin', romKb: 96, years: '2019-2021', signal: 'K-LINE' },
    { model: 'Honda Monkey 125', partCode: 'K0F-T61', ecmid: '01041F0D01', vendor: 'Keihin', romKb: 96, years: '2021+', signal: 'K-LINE' },
    { model: 'Honda Monkey 125', partCode: 'K0F-TE1', ecmid: '0105660D01', vendor: 'Keihin', romKb: 96, years: '2024-2025', signal: 'K-LINE' },
    // Honda Moove 110
    { model: 'Honda Moove 110', partCode: 'K50A-T02', ecmid: '0101D60D02', vendor: 'Shindengen', romKb: 256, years: '2015-2017', signal: 'K-LINE' },
    // Honda MSX 125 / Grom / SF
    { model: 'Honda MSX 125', partCode: 'K26-911', ecmid: '0101350D01', vendor: 'Keihin', romKb: 48, years: '2014-2015', signal: 'K-LINE' },
    { model: 'Honda MSX 125', partCode: 'K26-901', ecmid: '0101350D01', vendor: 'Keihin', romKb: 48, years: '2012-2015', signal: 'K-LINE' },
    { model: 'Honda MSX 125 (Grom)', partCode: 'K26-G01', ecmid: '0103EB0D01', vendor: 'Keihin', romKb: 96, years: '2021+', signal: 'K-LINE' },
    { model: 'Honda MSX 125 SF', partCode: 'K26-B13', ecmid: '0102130501', vendor: 'Keihin', romKb: 64, years: '2016-2020', signal: 'K-LINE' },
    { model: 'Honda MSX 125 SF', partCode: 'K26-B02', ecmid: '0102130D01', vendor: 'Keihin', romKb: 64, years: '2016-2020', signal: 'K-LINE' },
    { model: 'Honda MSX125', partCode: 'K26-C01', ecmid: '0102570601', vendor: 'Keihin', romKb: 96, years: '2017+', signal: 'K-LINE' },
    // Honda PCX 150
    { model: 'Honda PCX 150', partCode: 'K36F-T01', ecmid: '0101990D01', vendor: 'Shindengen', romKb: 384, years: '2015+', signal: 'K-LINE' },
    { model: 'Honda PCX 150', partCode: 'K36S-T31', ecmid: '0102180D01', vendor: 'Shindengen', romKb: 384, years: '2016-2017', signal: 'K-LINE' },
    { model: 'Honda PCX 150', partCode: 'K97F-T01', ecmid: '0102990D01', vendor: 'Shindengen', romKb: 384, years: '2018-2020', signal: 'K-LINE' },
    // Honda PCX 160
    { model: 'Honda PCX 160', partCode: 'K1ZF-T01', ecmid: '0103D00D01', vendor: 'Shindengen', romKb: 384, years: '2020-2021', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZF-T11', ecmid: '0103CF0D01', vendor: 'Shindengen', romKb: 384, years: '2020-2021', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZP-T51', ecmid: '0105050D01', vendor: 'Shindengen', romKb: 384, years: '2023+', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZP-T71', ecmid: '0105040D01', vendor: 'Shindengen', romKb: 384, years: '2023+', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZT-TC1', ecmid: '0105B30D01', vendor: 'Shindengen', romKb: 384, years: '2024-2025', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZT-TC2', ecmid: '0105B30D02', vendor: 'Shindengen', romKb: 384, years: '2024-2025', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZT-TF1', ecmid: '0105B40D01', vendor: 'Shindengen', romKb: 384, years: '2025-2026', signal: 'K-LINE' },
    { model: 'Honda PCX 160', partCode: 'K1ZT-TF2', ecmid: '0105B40D02', vendor: 'Shindengen', romKb: 384, years: '2025-2026', signal: 'K-LINE' },
    // Honda Scoopy-i
    { model: 'Honda Scoopy-i', partCode: 'K16-B01', ecmid: '0101850D01', vendor: 'Keihin', romKb: 48, years: '2013-2016', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K16-901', ecmid: '0101180D01', vendor: 'Keihin', romKb: 48, years: '2012-2014', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'KYT-901', ecmid: '0100890D01', vendor: 'Keihin', romKb: 56, years: '2009-2011', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K16-B61', ecmid: '0101B00D01', vendor: 'Keihin', romKb: 64, years: '2013-2016', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-T02', ecmid: '0103F90D01', vendor: 'Keihin', romKb: 96, years: '2021-2023', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-T01', ecmid: '0104090D01', vendor: 'Keihin', romKb: 256, years: '2021+', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-T21', ecmid: '0104140D01', vendor: 'Keihin', romKb: 256, years: '2021-2024', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-T81', ecmid: '0104F30D01', vendor: 'Keihin', romKb: 256, years: '2023-2024', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-T91', ecmid: '0104F20D01', vendor: 'Keihin', romKb: 256, years: '2023-2024', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-TB1', ecmid: '0104F50D01', vendor: 'Keihin', romKb: 256, years: '2024+', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-TD1', ecmid: '0105AB0D02', vendor: 'Keihin', romKb: 256, years: '2025+', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K2F-TF1', ecmid: '0105AA0D02', vendor: 'Keihin', romKb: 256, years: '2025+', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K93-T21', ecmid: '0102800D01', vendor: 'Keihin', romKb: 256, years: '2021-2022', signal: 'K-LINE' },
    { model: 'Honda Scoopy-i', partCode: 'K93-T01', ecmid: '0102810D01', vendor: 'Keihin', romKb: 256, years: '2021-2022', signal: 'K-LINE' },
    // Honda Super Cub C125
    { model: 'Honda Super Cub C125', partCode: 'K0G-T22', ecmid: '0104220D01', vendor: 'Keihin', romKb: 96, years: '2021-2024', signal: 'K-LINE' },
    { model: 'Honda Super Cub C125', partCode: 'K0G-902', ecmid: '01030E0D01', vendor: 'Keihin', romKb: 96, years: '2018-2019', signal: 'K-LINE' },
    // Honda Wave 110i
    { model: 'Honda Wave 110i', partCode: 'KWW-642', ecmid: '0100CE0D01', vendor: 'Keihin', romKb: 48, years: '2011-2013', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'KWW-643', ecmid: '0100CE0D02', vendor: 'Keihin', romKb: 48, years: '2011-2013', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K03-T61', ecmid: '0101610D01', vendor: 'Keihin', romKb: 48, years: '2014-2017', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'KWW-601', ecmid: '0101B20D01', vendor: 'Keihin', romKb: 56, years: '2009-2012', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K58-TC2', ecmid: '01034C0D01', vendor: 'Keihin', romKb: 64, years: '2019-2020', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K58-TC0', ecmid: '0102B90D01', vendor: 'Keihin', romKb: 64, years: '2019-2020', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K58-T81', ecmid: '0102B90D01', vendor: 'Keihin', romKb: 64, years: '2017-2018', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K03-H01', ecmid: '0101880D01', vendor: 'Keihin', romKb: 64, years: '2013-2017', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K2J-T01', ecmid: '01040F0D01', vendor: 'Keihin', romKb: 64, years: '2021-2022', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K58M-TC1', ecmid: '01034C0D11', vendor: 'Keihin', romKb: 64, years: '2019-2020', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K2J-TH1', ecmid: '0105550D01', vendor: 'Keihin', romKb: 64, years: '2024-2025', signal: 'K-LINE' },
    { model: 'Honda Wave 110i', partCode: 'K2J-TQ1', ecmid: '01062C0D01', vendor: 'Keihin', romKb: 64, years: '2025-2026', signal: 'K-LINE' },
    // Honda Wave 125i
    { model: 'Honda Wave 125i', partCode: 'KYZ-T03', ecmid: '01010E0D01', vendor: 'Keihin', romKb: 48, years: '2012-2013', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'KYL-T01', ecmid: '0100DB0D01', vendor: 'Keihin', romKb: 56, years: '2005-2010', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K73-TC2', ecmid: '01034F1801', vendor: 'Keihin', romKb: 64, years: '2018-2022', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'KYZ-T41', ecmid: '0101B30D01', vendor: 'Keihin', romKb: 64, years: '2012-2014', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K73-T61', ecmid: '01033E0D01', vendor: 'Keihin', romKb: 64, years: '2019-2020', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K73-T32', ecmid: '0102580D01', vendor: 'Keihin', romKb: 64, years: '2016-2019', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K73-M62', ecmid: '01034F1801', vendor: 'Keihin', romKb: 64, years: '2018-2020', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K3F-T01', ecmid: '01047B0D01', vendor: 'Keihin', romKb: 64, years: '2023-2025', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K3F-T41', ecmid: '0106270D01', vendor: 'Keihin', romKb: 64, years: '2025-2026', signal: 'K-LINE' },
    { model: 'Honda Wave 125i', partCode: 'K3F-T61', ecmid: '0106280D01', vendor: 'Keihin', romKb: 96, years: '2026+', signal: 'K-LINE' },
    // Honda Zoomer-X
    { model: 'Honda Zoomer-X', partCode: 'K20-901', ecmid: '0101270D01', vendor: 'Keihin', romKb: 48, years: '2012-2017', signal: 'K-LINE' },
    { model: 'Honda Zoomer-X', partCode: 'K20-T01', ecmid: '0101C60D01', vendor: 'Keihin', romKb: 64, years: '2014-2017', signal: 'K-LINE' },
    { model: 'Honda Zoomer-X', partCode: 'K20J-T21', ecmid: '0101FF0D01', vendor: 'Shindengen', romKb: 256, years: '2015-2019', signal: 'K-LINE' }
  ];

  // Build lookup map keyed by 5-byte compact hex ECMID (supports shared ECMID across compatible codes)
  const BUILTIN_ECMID_DB = (() => {
    const db = {};
    for (const row of HONDA_ECU_CATALOG) {
      const ecmid = String(row.ecmid || '').trim().toUpperCase();
      if (!ecmid) continue;
      const prefix = row.vendor === 'Shindengen' ? '30400' : '38770';
      const fullPart = `${prefix}-${row.partCode}`;
      if (!db[ecmid]) {
        db[ecmid] = {
          partNumber: fullPart,
          partPrefix: prefix,
          ecuCode: row.partCode,
          compatibleCodes: [row.partCode],
          model: row.model,
          years: row.years,
          vendor: row.vendor,
          expectedRomKb: row.romKb,
          signal: row.signal || 'K-LINE',
          entries: [Object.assign({}, row, { partNumber: fullPart, partPrefix: prefix })]
        };
      } else {
        const cur = db[ecmid];
        if (!cur.compatibleCodes.includes(row.partCode)) {
          cur.compatibleCodes.push(row.partCode);
          cur.partNumber = `${cur.partPrefix}-${cur.compatibleCodes.join(' / ')}`;
        }
        if (row.model && !cur.model.split(' / ').includes(row.model)) {
          cur.model = `${cur.model} / ${row.model}`;
        }
        if (row.years && !cur.years.split(' / ').includes(row.years)) {
          cur.years = `${cur.years} / ${row.years}`;
        }
        cur.entries.push(Object.assign({}, row, { partNumber: fullPart, partPrefix: prefix }));
      }
    }
    return db;
  })();

  function normalizeEcmidHex(input) {
    const clean = String(input || '').replace(/[^0-9A-Fa-f]/g, '').toUpperCase();
    if (!clean || clean.length < 8 || clean.length > 16 || clean.length % 2 !== 0) {
      return { valid: false, compact: '', spaced: '', bytes: [] };
    }
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    const allZero = bytes.every((b) => b === 0x00);
    const allFF = bytes.every((b) => b === 0xFF);
    if (allZero || allFF) {
      return { valid: false, compact: '', spaced: '', bytes: [] };
    }
    const spaced = bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
    return { valid: true, compact: clean, spaced, bytes };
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
    const ecmidBytes = payload.length >= 7 ? payload.slice(2, 7) : payload.slice(Math.max(0, payload.length - 5));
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

    const userMap = customDb && typeof customDb === 'object' ? customDb : {};
    const customEntry = userMap[norm.compact];
    const builtinEntry = BUILTIN_ECMID_DB[norm.compact];
    const rawEntry = customEntry || builtinEntry || null;
    const source = customEntry ? 'user' : (builtinEntry ? 'builtin' : null);

    if (!rawEntry) {
      return {
        known: false,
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

    const parsedPart = parsePartNumber(rawEntry.partNumber || rawEntry.ecuCode || '');
    const resolvedModel = rawEntry.model || parsedPart.model || null;
    const resolvedVendor = rawEntry.vendor || parsedPart.vendor || '';
    const resolvedPrefix = rawEntry.partPrefix || parsedPart.partPrefix || '';
    const resolvedCode = rawEntry.ecuCode || parsedPart.ecuCode || '';
    const fullPart = rawEntry.partNumber || parsedPart.fullPartNumber || resolvedCode;
    const expectedRomKb = Number(rawEntry.expectedRomKb) > 0 ? Number(rawEntry.expectedRomKb) : null;
    const compatibleCodes = Array.isArray(rawEntry.compatibleCodes) && rawEntry.compatibleCodes.length
      ? rawEntry.compatibleCodes.slice()
      : (resolvedCode ? [resolvedCode] : []);

    return {
      known: true,
      source,
      ecmidCompact: norm.compact,
      ecmidHex: norm.spaced,
      ecmidBytes: norm.bytes,
      partNumber: fullPart,
      partPrefix: resolvedPrefix,
      ecuCode: resolvedCode,
      compatibleCodes,
      model: resolvedModel,
      years: rawEntry.years || '',
      vendor: resolvedVendor,
      expectedRomKb,
      signal: rawEntry.signal || 'K-LINE',
      entries: Array.isArray(rawEntry.entries) ? rawEntry.entries : null,
      note: rawEntry.note || ''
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
    HONDA_MODEL_FAMILIES,
    HONDA_ECU_CATALOG,
    BUILTIN_ECMID_DB,
    normalizeEcmidHex,
    resolveModelFromCode,
    parsePartNumber,
    decodeHondaEcuIdFrame,
    lookupEcmid,
    identifyRomFile,
    evaluatePreFlashSafety
  };
}));
