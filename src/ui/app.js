(function () {
  'use strict';

  const { PID_INFO, lookupDtc } = window.ThaiDictionary;
  const Obd = window.ObdProtocol;
  const { CarSimulator } = window.CarSimulator;
  const Diag = window.DiagnosticsEngine;
  const Charts = window.ChartsUI;

  const HERO_KEYS = ['rpm', 'speed'];
  const ALL_DASH_PIDS = [
    'throttle', 'map', 'iat', 'coolant', 'eot', 'iacv',
    'injectorMs', 'injectorDuty', 'timing', 'voltage', 'o2Voltage', 'afr', 'baro',
    'load', 'stft', 'ltft',
    'tpVolt', 'ectVolt', 'iatVolt', 'mapVolt'
  ];
  const ALL_SWITCH_KEYS = ['side', 'kill', 'bank', 'neut', 'clu', 'fuel'];
  const ALL_OUTPUT_KEYS = ['pump', 'cut', 'stp', 'pair', 'egcv', 'fan'];
  const ALL_EXTRA_OFF = ['ABS', 'HSTC', 'DCT'];

  const TILE_GROUPS = [
    { title: 'อากาศและลิ้นเร่ง', cols: 4, keys: ['throttle', 'map', 'iacv', 'baro'] },
    { title: 'อุณหภูมิและระบบไฟ', cols: 4, keys: ['coolant', 'eot', 'iat', 'voltage'] },
    { title: 'การจ่ายน้ำมัน ไฟจุดระเบิด และภาระเครื่อง', cols: 4, keys: ['injectorMs', 'injectorDuty', 'afr', 'o2Voltage', 'timing', 'stft', 'ltft', 'load'] },
    { title: 'แรงดันเซนเซอร์ดิบ (0–5V เช็กสายขาด/ช็อต)', cols: 4, keys: ['tpVolt', 'ectVolt', 'iatVolt', 'mapVolt'] }
  ];
  const TILE_SHORT_LABELS = {
    throttle: 'ตำแหน่งลิ้นเร่ง (TP)',
    map: 'แรงดันท่อไอดี (MAP)',
    iacv: 'วาล์วเดินเบา (IACV)',
    baro: 'ความดันบรรยากาศ (BARO)',
    coolant: 'น้ำหล่อเย็น (ECT)',
    eot: 'น้ำมันเครื่อง (EOT)',
    iat: 'อากาศไอดี (IAT)',
    voltage: 'แบตเตอรี่ / แผ่นชาร์จ',
    injectorMs: 'เวลาฉีดหัวฉีด',
    injectorDuty: 'โหลดหัวฉีด (Duty)',
    timing: 'องศาไฟจุดระเบิด',
    o2Voltage: 'เซนเซอร์ O2 (ไอเสีย)',
    afr: 'Wideband AFR จริง',
    stft: 'ชดเชยน้ำมันสั้น (STFT)',
    ltft: 'ชดเชยน้ำมันยาว (LTFT)',
    load: 'ภาระเครื่องยนต์',
    tpVolt: 'แรงดันเซนเซอร์ TP',
    ectVolt: 'แรงดันเซนเซอร์ ECT',
    iatVolt: 'แรงดันเซนเซอร์ IAT',
    mapVolt: 'แรงดันเซนเซอร์ MAP'
  };

  const MOTO_PROFILES = {
    all: {
      label: 'แสดงค่าทั้งหมด (ทุกเซนเซอร์)',
      lim: 11500,
      gears: 6,
      pids: ALL_DASH_PIDS,
      sw: ALL_SWITCH_KEYS,
      out: ALL_OUTPUT_KEYS,
      extraOff: ALL_EXTRA_OFF
    },
    scooter: {
      label: 'สกู๊ตเตอร์ 125 (CVT)',
      lim: 8500,
      gears: 0,
      pids: ALL_DASH_PIDS,
      sw: ALL_SWITCH_KEYS,
      out: ALL_OUTPUT_KEYS,
      extraOff: ALL_EXTRA_OFF
    },
    geared: {
      label: 'รถเกียร์ 125–150 cc',
      lim: 9500,
      gears: 5,
      pids: ALL_DASH_PIDS,
      sw: ALL_SWITCH_KEYS,
      out: ALL_OUTPUT_KEYS,
      extraOff: ALL_EXTRA_OFF
    },
    big: {
      label: 'บิ๊กไบค์ระบายน้ำ',
      lim: 11500,
      gears: 6,
      pids: ALL_DASH_PIDS,
      sw: ALL_SWITCH_KEYS,
      out: ALL_OUTPUT_KEYS,
      extraOff: ALL_EXTRA_OFF
    }
  };
  const SWITCH_DEFS = {
    side: { label: 'ขาตั้งข้าง', evalDemo: (c) => (c.speed < 1 && c.sideStand ? ['กางอยู่', 'bad'] : ['เก็บแล้ว', 'ok']) },
    kill: { label: 'สวิตช์ดับเครื่อง', evalDemo: () => ['RUN', 'ok'] },
    bank: { label: 'เซนเซอร์เอียงตัวรถ', evalDemo: () => ['ปกติ', 'ok'] },
    neut: { label: 'เกียร์ว่าง', evalDemo: (c) => (c.gear === 'N' ? ['ว่าง', 'on'] : ['ไม่ว่าง', 'ok']) },
    clu: { label: 'คลัตช์', evalDemo: (c) => (c.clutch ? ['บีบ', 'on'] : ['ปล่อย', 'ok']) },
    fuel: { label: 'ระดับน้ำมัน', evalDemo: () => ['ปกติ', 'ok'] }
  };
  const OUTPUT_DEFS = {
    pump: 'ปั๊มน้ำมันเชื้อเพลิง',
    cut: 'รีเลย์ตัดน้ำมัน',
    stp: 'รีเลย์ดับเครื่อง',
    pair: 'วาล์ว PAIR (อากาศเสริมไอเสีย)',
    egcv: 'เซอร์โว EGCV',
    fan: 'พัดลมหม้อน้ำ'
  };
  const ALL_PID_KEYS = [
    'rpm', 'speed', 'coolant', 'eot', 'throttle', 'voltage',
    'map', 'afr', 'o2Voltage', 'injectorMs', 'injectorDuty', 'iacv', 'timing', 'iat', 'baro', 'stft', 'ltft', 'load',
    'tpVolt', 'ectVolt', 'iatVolt', 'mapVolt'
  ];
  const SPARK_HISTORY_LEN = 40;
  const TAB_META = {
    dashboard: {
      title: 'ProNaluedon Moto – ค่าสดมอเตอร์ไซค์',
      sub: 'อ่านค่าจากกล่อง PGM-FI / OBD-II Euro 5 ไม่มีการแต่งค่าเพิ่ม'
    },
    logger: {
      title: 'กราฟและบันทึก Log',
      sub: 'ติดตามกราฟย้อนหลังและบันทึกข้อมูลเป็นไฟล์ CSV'
    },
    dtc: {
      title: 'โค้ดปัญหา (DTC)',
      sub: 'อ่าน ลบ และค้นหาคำอธิบายโค้ดปัญหาจากกล่อง ECU เป็นภาษาไทย'
    },
    health: {
      title: 'ตรวจสุขภาพและวัดอัตราเร่ง',
      sub: 'ประเมินสุขภาพเครื่องยนต์และจับเวลาอัตราเร่ง 0–60 / 0–100 km/h'
    },
    garage: {
      title: 'สมุดรถ My Garage',
      sub: 'บันทึกโปรไฟล์รถจักรยานยนต์ ค่า Shift Light และประวัติการตรวจเช็ก'
    },
    settings: {
      title: 'เชื่อมต่อและแจ้งเตือน',
      sub: 'เลือกโปรโตคอลสายจูน ELM327 / Honda 4-Pin / J2534 และตั้งค่าเกณฑ์เตือน'
    },
    download: {
      title: 'ดาวน์โหลดตัวติดตั้ง ProNaluedon Moto (.exe)',
      sub: 'ส่งลิงก์นี้ให้เพื่อนดาวน์โหลดติดตั้งบน Windows 64-bit พร้อมอัปเดตเวอร์ชันใหม่ในโปรแกรมได้ทันที'
    },
    tune: {
      title: 'เขียน / จูนไฟล์กล่อง ECU (.bin + .xdf)',
      sub: 'เปิดไฟล์ .bin และ .xdf เพื่อปรับจูนตาราง 2D/3D (ปิดไฟล์แยกได้เหมือน TunerPro)'
    },
    ecui: {
      title: 'ดูด / อัดไฟล์กล่อง ECU & คลัง ECM Library',
      sub: 'แยกหน้าเฉพาะสำหรับดูดไฟล์ .bin, อัดไฟล์พร้อมเช็กลิสต์กันกล่องหลับ 7 ข้อ และคลัง ECM 111 รุ่น'
    }
  };
  const PID_COLORS = {
    rpm: '#ff6a5e',
    speed: '#4adba6',
    coolant: '#ef4444',
    eot: '#fb923c',
    iacv: '#38bdf8',
    baro: '#818cf8',
    timing: '#f59e0b',
    load: '#a855f7',
    stft: '#14b8a6',
    ltft: '#f472b6',
    throttle: '#eab308',
    map: '#ec4899',
    iat: '#fb7185',
    o2Voltage: '#22d3ee',
    afr: '#10b981',
    injectorMs: '#c084fc',
    injectorDuty: '#fb7185',
    voltage: '#4ade80',
    tpVolt: '#facc15',
    ectVolt: '#f87171',
    iatVolt: '#fb7185',
    mapVolt: '#f472b6'
  };

  function getActiveProfile() {
    return MOTO_PROFILES[state.motoProfile] || MOTO_PROFILES.all;
  }

  function getActiveTileKeys() {
    return [...HERO_KEYS, ...getActiveProfile().pids];
  }

  function getGaugeBounds(key) {
    if (key === 'rpm') {
      const lim = getActiveProfile().lim;
      return { min: 0, max: lim, redline: Math.round(lim * 0.92) };
    }
    const base = PID_INFO[key];
    return { min: base.min, max: base.max, redline: base.redline };
  }

  function getNormalRange(key) {
    const t = state.thresholds;
    const lim = getActiveProfile().lim;
    switch (key) {
      case 'rpm': return [0, Math.min(t.rpmHigh, Math.round(lim * 0.93))];
      case 'speed': return [0, 180];
      case 'coolant': return [0, t.coolantHigh];
      case 'eot': return [0, 130];
      case 'throttle': return [0, 100];
      case 'iacv': return [0, 100];
      case 'voltage': return [t.voltageLow, 15.0];
      case 'map': return [15, 115];
      case 'o2Voltage': return [0.05, 0.95];
      case 'injectorMs': return [0.5, 16.0];
      case 'injectorDuty': return [0, 80];
      case 'timing': return [-5, 45];
      case 'iat': return [-10, t.iatHigh];
      case 'baro': return [70, 105];
      case 'load': return [0, 100];
      case 'stft': return [-10, 10];
      case 'ltft': return [-10, 10];
      case 'tpVolt': return [0.30, 4.85];
      case 'ectVolt': return [0.20, 4.70];
      case 'iatVolt': return [0.25, 4.70];
      case 'mapVolt': return [0.50, 4.50];
      default: {
        const b = getGaugeBounds(key);
        return [b.min, b.max];
      }
    }
  }

  const state = {
    activeTab: 'dashboard',
    motoProfile: 'all', // 'all' | 'scooter' | 'geared' | 'big'
    obdProtocol: 'obd2-auto', // 'obd2-auto' | 'honda-kline'
    connMode: 'disconnected', // 'disconnected' | 'ftdi-live' | 'elm-serial' | 'elm-wifi' | 'j2534' | 'demo'
    liveRunning: true,
    selectedPid: 'rpm',
    telemetry: {},
    tileMinMax: {},
    tileHistory: {},
    history: [],
    recording: false,
    recordedRows: [],
    chartActivePids: new Set(['rpm', 'speed', 'coolant', 'throttle', 'o2Voltage', 'injectorMs']),
    chartMode: 'overlay', // 'overlay' | 'split'
    chartWindow: 120,
    chartHoverX: null,
    liveDtcs: [],
    liveDtcsDetailed: { active: [], stored: [] },
    supportedFields: null, // null when disconnected/demo; Set of real transmitted field keys on hardware
    onlySupportedFields: true,
    klineTableSnapshots: {},
    klineSwitches: null,
    klineOutputs: null,
    tpsSweep: Diag.createTpsSweepSession(),
    ftdiLiveMeta: null,
    bleDevices: [],
    customEcuDb: {},

    // Real Vehicle & ECU Identity (never fabricated)
    vehicleId: {
      makeSummary: 'รอเชื่อมต่อสายจูน...',
      vin: '-',
      calId: '-',
      cvn: '-',
      ecuName: '-',
      protocol: 'ยังไม่เชื่อมต่อ',
      rawLog: 'ยังไม่มีข้อมูลตอบกลับจากสายจูน'
    },

    // Hardware transport state
    serialPort: null,
    serialReader: null,
    serialWriter: null,
    serialPumpRunning: false,
    serialRxBuf: '',
    serialRxBytes: [],
    serialRxWaiter: null,
    serialMode: null, // 'elm' | 'honda-kline-raw'
    serialBaud: null,
    serialLogLines: [],
    hondaActiveTable: 'TABLE_11',
    pollLogBudget: 0,
    j2534Info: null,
    pollingBusy: false,
    elmSpeedMode: 'turbo', // 'turbo' | 'race' | 'standard'
    elmSupportedPids: null,
    elmIsCan: false,
    elmMultiPidOk: false,
    elmPollRound: 0,
    elmSlowCursor: 0,
    elmEmptyRounds: 0,
    elmNoEcuWarned: false,

    // Alerts (Motorcycle defaults)
    alertsEnabledSound: true,
    thresholds: {
      coolantHigh: 112,
      rpmHigh: 10500,
      voltageLow: 12.4,
      fuelTrimAbs: 15,
      iatHigh: 55
    },
    activeAlerts: [],
    alertHistory: [],
    lastBeepAt: 0,
    audioCtx: null,

    // Health Check, Performance & My Garage
    lastHealthReport: null,
    garage: { activeVehicleId: null, vehicles: [] },

    // Screen Wake Lock (keeps iPad / mobile display awake while viewing live telemetry)
    wakeLockSentinel: null,
    wakeLockManual: null, // null = auto when live hardware or Sport HUD is open, true/false = manual override

    // Dual-mode Sport HUD
    hudMode: 'track', // 'track' | 'tuner'
    hudTheme: 'racing', // 'racing' | 'cyber' | 'day'
    hudPeakHoldSeg: -1
  };

  const simulator = new CarSimulator();
  const perfTracker = new Diag.PerformanceTracker();

  function $(id) { return document.getElementById(id); }

  function showToast(msg, level) {
    const box = $('toastBox');
    box.textContent = msg;
    box.className = 'toast show' + (level ? ` ${level}` : '');
    clearTimeout(box._timer);
    box._timer = setTimeout(() => {
      box.classList.remove('show');
    }, 3600);
  }

  function formatVal(val, key) {
    if (val === undefined || val === null || Number.isNaN(Number(val))) return '-';
    if (key === 'voltage' || key === 'maf' || key === 'injectorMs' || key === 'afr') return Number(val).toFixed(2);
    if (key === 'o2Voltage' || key === 'tpVolt' || key === 'ectVolt' || key === 'iatVolt' || key === 'mapVolt') return Number(val).toFixed(3);
    if (['boost', 'railPressure', 'egr', 'load', 'stft', 'ltft', 'throttle', 'timing', 'coolant', 'iat', 'injectorDuty'].includes(key)) {
      return Number(val).toFixed(1);
    }
    return String(Math.round(Number(val)));
  }

  function playAlertBeep() {
    if (!state.alertsEnabledSound) return;
    const now = Date.now();
    if (now - state.lastBeepAt < 3000) return;
    state.lastBeepAt = now;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!state.audioCtx) state.audioCtx = new Ctx();
      const osc = state.audioCtx.createOscillator();
      const gain = state.audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(state.audioCtx.destination);
      osc.start();
      osc.stop(state.audioCtx.currentTime + 0.16);
    } catch (_) {}
  }

  // ---------- Navigation ----------
  function switchTab(tabId) {
    if (tabId === 'download' && window.ecuAPI && window.ecuAPI.isDesktop) {
      tabId = 'dashboard';
    }
    state.activeTab = tabId;
    document.querySelectorAll('.nv[data-tab]').forEach((btn) => {
      const isOn = btn.dataset.tab === tabId;
      btn.classList.toggle('on', isOn);
      if (isOn) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    });
    document.querySelectorAll('.tab-pane').forEach((pane) => {
      pane.classList.toggle('active', pane.id === `tab-${tabId}`);
    });
    document.body.classList.toggle('tune-full-width', tabId === 'tune' || tabId === 'ecui');
    document.body.classList.toggle('ecui-full-screen', tabId === 'ecui');
    const meta = TAB_META[tabId];
    if (meta) {
      if ($('pageTitle')) $('pageTitle').textContent = meta.title;
      if ($('pageSub')) $('pageSub').textContent = meta.sub;
    }
    if (tabId === 'logger') {
      renderLiveChart();
      if (typeof renderLogGridUI === 'function') renderLogGridUI();
    }
    if (tabId === 'tune') {
      try { window.dispatchEvent(new CustomEvent('tune:activated')); } catch (_) {}
    }
    if (tabId === 'ecui') {
      try { window.dispatchEvent(new CustomEvent('ecui:activated')); } catch (_) {}
    }
    if (tabId === 'health' && Object.keys(state.telemetry).length > 0) runHealthCheck();
    if (tabId === 'settings' && window.ecuAPI && window.ecuAPI.isDesktop && typeof scanLiveFtdiDevices === 'function') {
      scanLiveFtdiDevices();
    }
    if (typeof sendClientPresenceNow === 'function') sendClientPresenceNow();
  }

  // ---------- Vehicle Identity Rendering ----------
  function renderVehicleIdentity() {
    const v = state.vehicleId;
    $('idMakeSummary').textContent = v.makeSummary;
    $('idVin').textContent = v.vin;
    $('idCalId').textContent = v.calId;
    $('idCvn').textContent = v.cvn;
    $('idEcuName').textContent = v.ecuName;
    $('idProtocol').textContent = v.protocol;
    $('rawIdLog').textContent = v.rawLog;

    const isRealHardware = state.connMode === 'ftdi-live' || state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'j2534';
    $('readVehicleInfoBtn').disabled = !isRealHardware;
  }

  function resetVehicleIdentity(statusMsg) {
    state.vehicleId = {
      makeSummary: statusMsg || 'รอเชื่อมต่อสายจูน...',
      vin: '-',
      calId: '-',
      cvn: '-',
      ecuName: '-',
      protocol: statusMsg || 'ยังไม่เชื่อมต่อ',
      rawLog: 'ยังไม่มีข้อมูลตอบกลับจากสายจูน'
    };
    state.ftdiLiveMeta = null;
    state.klineTableSnapshots = {};
    state.klineSwitches = null;
    state.klineOutputs = null;
    renderVehicleIdentity();
    renderConnectedEcuBanner();
    renderKlineTableInspector();
  }

  function renderConnectedEcuBanner() {
    const banner = $('ecuLiveBanner');
    const bindBox = $('dashBindEcmidBox');
    if (!banner) return;

    const isReal = state.connMode === 'ftdi-live' || state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'elm-ble' || state.connMode === 'j2534';
    if (!isReal) {
      banner.classList.add('hidden');
      if (bindBox) bindBox.classList.add('hidden');
      return;
    }

    banner.classList.remove('hidden');
    const meta = state.ftdiLiveMeta;
    if (meta && meta.ecuIdDecoded) {
      const dec = meta.ecuIdDecoded;
      const lkp = meta.ecuLookup || { known: false };
      const isKnown = Boolean(lkp.known);
      banner.classList.toggle('is-unknown', !isKnown);

      $('liveBannerModel').textContent = isKnown
        ? (lkp.model || 'ไม่พบรุ่นในฐานข้อมูล')
        : (dec.valid ? 'ไม่พบรุ่นในฐานข้อมูล' : '—');
      $('liveBannerPart').textContent = isKnown
        ? `${lkp.partNumber || lkp.ecuCode}${lkp.vendor ? ` • ${lkp.vendor}` : ''}`
        : (dec.valid ? 'ไม่พบรุ่นในฐานข้อมูล' : '—');
      $('liveBannerEcmid').textContent = dec.valid ? `ECMID: ${dec.ecmidHex}` : 'ECMID: —';

      const tblList = (meta.supportedTables && meta.supportedTables.length) ? meta.supportedTables.join(', ') : '-';
      const st = meta.stats || {};
      const statStr = st.rxOkCount
        ? ` • อ่านสำเร็จ ${st.rxOkCount} เฟรม${st.hz ? ` (${st.hz} Hz)` : ''}${st.badChecksumCount ? ` • Checksum พลาด ${st.badChecksumCount}` : ' • Checksum OK 100%'}`
        : '';
      $('liveBannerStats').textContent = `ตารางที่กล่องส่งจริง: ${tblList}${statStr}`;

      const bindBtn = $('dashOpenBindBtn');
      if (bindBtn) {
        bindBtn.classList.toggle('hidden', !(dec.valid && !isKnown && window.ecuAPI && window.ecuAPI.isDesktop));
      }
      if ($('dashBindEcmidValue') && dec.valid) {
        $('dashBindEcmidValue').textContent = dec.ecmidHex;
      }
    } else {
      banner.classList.remove('is-unknown');
      $('liveBannerModel').textContent = state.vehicleId.makeSummary || 'กำลังอ่านข้อมูลรถ...';
      $('liveBannerPart').textContent = state.vehicleId.calId || '-';
      $('liveBannerEcmid').textContent = state.vehicleId.cvn ? `CVN/ID: ${state.vehicleId.cvn}` : '-';
      $('liveBannerStats').textContent = state.vehicleId.protocol || '-';
      if ($('dashOpenBindBtn')) $('dashOpenBindBtn').classList.add('hidden');
    }
  }

  function renderKlineTableInspector() {
    const wrap = $('klineInspectorTable');
    if (!wrap) return;
    const snaps = state.klineTableSnapshots || {};
    const keys = Object.keys(snaps);
    if (!keys.length) {
      wrap.innerHTML = '<div style="padding:10px 12px;" class="muted">เชื่อมต่อสายจูน Honda K-Line / FTDI เพื่อดู Hex ดิบของแต่ละตาราง (0x00, 0x11, 0x17, 0x20, 0xD1, DTC)</div>';
      return;
    }

    const order = ['ECU_ID', 'TABLE_11', 'TABLE_17', 'TABLE_10', 'TABLE_13', 'TABLE_20', 'TABLE_21', 'TABLE_D1', 'TABLE_D0', 'READ_DTC', 'READ_STORED_DTC', 'CLEAR_DTC'];
    keys.sort((a, b) => {
      const ia = order.indexOf(a);
      const ib = order.indexOf(b);
      if (ia === -1 && ib === -1) return a.localeCompare(b);
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });

    const rows = keys.map((k) => {
      const s = snaps[k];
      const stCls = s.status === 'ok' ? 'st-ok' : (s.status === 'bad_checksum' || s.status === 'nrc' ? 'st-bad' : 'st-mute');
      const stLbl = s.status === 'ok'
        ? 'ตอบกลับปกติ (CHK OK)'
        : (s.status === 'bad_checksum' ? 'Checksum ผิด' : (s.status === 'nrc' ? 'กล่องปฏิเสธ (7F)' : 'ไม่ตอบกลับ'));
      return `
        <tr>
          <td class="mono"><strong>${escapeHtmlSafe(s.table || k)}</strong></td>
          <td><span class="st-pill ${stCls}">${stLbl}</span></td>
          <td class="mono">${s.length || 0} B</td>
          <td class="mono" style="word-break:break-all; min-width:260px;">${escapeHtmlSafe(s.rawHex || 'EMPTY')}${s.note ? `<div class="muted" style="font-size:11px;">${escapeHtmlSafe(s.note)}</div>` : ''}</td>
        </tr>
      `;
    }).join('');

    wrap.innerHTML = `
      <table class="kline-inspector-table">
        <thead>
          <tr><th>ตาราง</th><th>สถานะ</th><th>ขนาด</th><th>Raw Hex Response</th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }

  function applySupportedFieldsVisibility() {
    const profile = getActiveProfile();
    const isRealHardware = state.connMode !== 'disconnected' && state.connMode !== 'demo';
    const hasCapabilities = isRealHardware && state.supportedFields instanceof Set && state.supportedFields.size > 0;

    const swWrap = $('onlySupportedWrap');
    const pill = $('supportedCountPill');
    if (swWrap) swWrap.classList.toggle('hidden', !isRealHardware);
    if (pill) {
      if (hasCapabilities) {
        pill.classList.remove('hidden');
        pill.textContent = `${state.supportedFields.size} ค่าจริงจากกล่อง`;
      } else {
        pill.classList.add('hidden');
      }
    }

    for (const k of profile.pids) {
      const card = $(`card-${k}`);
      if (!card) continue;
      if (!hasCapabilities) {
        card.classList.remove('unsupported', 'hidden-unsupported');
        continue;
      }
      const isSupported = state.supportedFields.has(k);
      card.classList.toggle('unsupported', !isSupported);
      card.classList.toggle('hidden-unsupported', !isSupported && state.onlySupportedFields);
      if (!isSupported) {
        const stEl = $(`s-${k}`);
        if (stEl) stEl.innerHTML = '<span class="mute-st">รุ่นนี้ไม่ส่งค่า</span>';
      }
    }

    document.querySelectorAll('#telemetryTilesGrid .tile-group').forEach((grp) => {
      const total = grp.querySelectorAll('.tile').length;
      const hidden = grp.querySelectorAll('.tile.hidden-unsupported').length;
      const visible = total - hidden;
      grp.style.display = (hasCapabilities && state.onlySupportedFields && visible === 0) ? 'none' : '';
      const countSpan = grp.querySelector('.tile-group-head span:last-child');
      if (countSpan) {
        countSpan.textContent = hasCapabilities ? `${visible}/${total} ค่าจริง` : `${total} ค่า`;
      }
    });
  }

  function applyHondaEcuIdentity(ecuIdDecoded, ecuLookup, { protocolLabel = '', supportedTables = [], rawHexLog = '' } = {}) {
    const dec = ecuIdDecoded || { valid: false, ecmidHex: '', ecmidCompact: '' };
    const lkp = ecuLookup || { known: false };
    const tablesText = supportedTables.length ? supportedTables.join(', ') : (state.hondaActiveTable || 'K-Line');

    let makeSummary = '—';
    let calId = dec.valid ? 'ไม่พบรุ่นในฐานข้อมูล' : '—';
    let ecuName = dec.valid ? `ECMID ${dec.ecmidHex}` : '—';

    if (lkp.known) {
      makeSummary = lkp.model || 'ไม่พบรุ่นในฐานข้อมูล';
      calId = `${lkp.partNumber || lkp.ecuCode}${lkp.vendor ? ` (${lkp.vendor})` : ''}`;
      ecuName = `${lkp.vendor || 'Honda'} • ${lkp.partNumber || lkp.ecuCode}`;
    } else if (dec.valid) {
      makeSummary = 'ไม่พบรุ่นในฐานข้อมูล';
    }

    state.vehicleId = {
      makeSummary,
      vin: '— (K-Line 4-Pin ใช้ ECMID 5 ไบต์แทน)',
      calId,
      cvn: dec.valid ? dec.ecmidHex : '—',
      ecuName,
      protocol: protocolLabel || `Honda PGM-FI K-Line (${tablesText})`,
      rawLog: rawHexLog || state.serialLogLines.slice(-15).join('\n') || '—'
    };

    state.ftdiLiveMeta = Object.assign({}, state.ftdiLiveMeta || {}, {
      ecuIdDecoded: dec,
      ecuLookup: lkp,
      supportedTables
    });

    try {
      window.dispatchEvent(new CustomEvent('ecu:identity', {
        detail: { ecuIdDecoded: dec, ecuLookup: lkp }
      }));
    } catch (_) {}

    renderVehicleIdentity();
    renderConnectedEcuBanner();
    renderKlineTableInspector();
    renderSportHud();
    if (typeof refreshTopbarIdentityLabel === 'function') refreshTopbarIdentityLabel();
  }

  function clearTelemetryDisplay() {
    state.telemetry = {};
    state.tileMinMax = {};
    state.tileHistory = {};

    const arcEl = $('g-rpma');
    const dotEl = $('g-rpmdot');
    const valEl = $('g-rpmv');
    const stEl = $('g-rpmst');
    if (arcEl) {
      arcEl.setAttribute('stroke-dasharray', '0 100');
    }
    if (dotEl) dotEl.setAttribute('opacity', '0');
    if (valEl) valEl.textContent = '–';
    if (stEl) {
      stEl.textContent = 'รอสัญญาณ';
      stEl.setAttribute('fill', 'var(--mute)');
    }
    const segWrap = $('rpmShiftSegs');
    if (segWrap) {
      segWrap.classList.remove('flash');
      segWrap.querySelectorAll('.seg').forEach((s) => { s.className = 'seg'; });
    }
    if ($('heroSpeedVal')) $('heroSpeedVal').textContent = '–';
    if ($('heroGearVal')) $('heroGearVal').textContent = '–';

    const profile = getActiveProfile();
    for (const k of profile.pids) {
      const el = $(`v-${k}`);
      const minEl = $(`mn-${k}`);
      const maxEl = $(`mx-${k}`);
      const stEl = $(`s-${k}`);
      const lineEl = $(`l-${k}`);
      const areaEl = $(`fa-${k}`);
      const ptEl = $(`pt-${k}`);
      if (el) el.textContent = '–';
      if (minEl) minEl.textContent = '–';
      if (maxEl) maxEl.textContent = '–';
      if (stEl) stEl.innerHTML = '<span class="mute-st">รอสัญญาณ</span>';
      if (lineEl) lineEl.setAttribute('d', '');
      if (areaEl) areaEl.setAttribute('d', '');
      if (ptEl) ptEl.setAttribute('opacity', '0');
    }
    for (const k of ALL_PID_KEYS) {
      const chipVal = $(`chip-val-${k}`);
      if (chipVal) chipVal.textContent = '-';
    }
    renderFtdiDiagnosticsPanel({});
    renderTpsSweepUI();
    $('globalAlertBanner').classList.remove('show');
    $('alertBellBtn').classList.remove('has-alerts');
  }

  function arcPathD(r, cx, cy) {
    const a = Math.SQRT1_2 * r;
    return `M${(cx - a).toFixed(2)} ${(cy + a).toFixed(2)}A${r} ${r} 0 1 1 ${(cx + a).toFixed(2)} ${(cy + a).toFixed(2)}`;
  }

  function arcPoint(r, cx, cy, norm) {
    const rad = ((135 + Math.max(0, Math.min(1, norm)) * 270) * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function arcSegmentD(r, cx, cy, norm0, norm1) {
    const p0 = arcPoint(r, cx, cy, norm0);
    const p1 = arcPoint(r, cx, cy, norm1);
    const largeArc = (norm1 - norm0) * 270 > 180 ? 1 : 0;
    return `M${p0.x.toFixed(2)} ${p0.y.toFixed(2)}A${r} ${r} 0 ${largeArc} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  }

  function initHeroArcs() {
    const svg = $('g-rpm');
    const lim = getActiveProfile().lim;
    if (svg) {
      const r = 84;
      const cx = 120;
      const cy = 100;
      const d = arcPathD(r, cx, cy);
      const redD = arcSegmentD(r, cx, cy, 0.85, 1);

      let ticksHtml = '';
      const stepCount = 24;
      for (let i = 0; i <= stepCount; i++) {
        const f = i / stepCount;
        const major = i % 4 === 0;
        const pOut = arcPoint(r + 12, cx, cy, f);
        const pIn = arcPoint(r + (major ? 6 : 9), cx, cy, f);
        const isRed = f >= 0.85;
        ticksHtml += `<line x1="${pIn.x.toFixed(1)}" y1="${pIn.y.toFixed(1)}" x2="${pOut.x.toFixed(1)}" y2="${pOut.y.toFixed(1)}" stroke="${isRed ? 'var(--bad)' : 'var(--mute)'}" stroke-opacity="${major ? 0.65 : 0.25}" stroke-width="${major ? 1.8 : 1}" stroke-linecap="round"/>`;
        if (major) {
          const pLbl = arcPoint(r + 20, cx, cy, f);
          const lblNum = Math.round((lim * f) / 1000);
          ticksHtml += `<text x="${pLbl.x.toFixed(1)}" y="${(pLbl.y + 3).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${isRed ? 'var(--bad)' : 'var(--mute)'}">${lblNum}</text>`;
        }
      }

      svg.innerHTML =
        `<defs>` +
          `<linearGradient id="rpmGrad" x1="0%" y1="100%" x2="100%" y2="0%">` +
            `<stop offset="0%" stop-color="#10B981"/>` +
            `<stop offset="55%" stop-color="#F59E0B"/>` +
            `<stop offset="100%" stop-color="#EF4444"/>` +
          `</linearGradient>` +
        `</defs>` +
        ticksHtml +
        `<path d="${d}" pathLength="100" fill="none" stroke="var(--line)" stroke-width="11" stroke-linecap="round"/>` +
        `<path d="${redD}" fill="none" stroke="var(--bad)" stroke-opacity="0.22" stroke-width="11" stroke-linecap="round"/>` +
        `<path id="g-rpma" d="${d}" pathLength="100" fill="none" stroke="url(#rpmGrad)" stroke-width="11" stroke-linecap="round" stroke-dasharray="0 100"/>` +
        `<circle id="g-rpmdot" cx="${cx}" cy="${cy}" r="6" fill="var(--panel)" stroke="var(--acc)" stroke-width="3" opacity="0"/>` +
        `<text id="g-rpmv" x="${cx}" y="${cy + 6}" text-anchor="middle" class="num" font-size="42" font-weight="600" fill="var(--ink)">–</text>` +
        `<text x="${cx}" y="${cy + 27}" text-anchor="middle" font-size="12" fill="var(--mute)">รอบ/นาที (x1,000)</text>` +
        `<text id="g-rpmst" x="${cx}" y="${cy + 47}" text-anchor="middle" font-size="12" font-weight="600" fill="var(--mute)">รอสัญญาณ</text>`;
    }
    const segWrap = $('rpmShiftSegs');
    if (segWrap) {
      segWrap.innerHTML = Array.from({ length: 10 }, () => '<span class="seg"></span>').join('');
    }
  }

  function updateHeroDisplay(sample) {
    const profile = getActiveProfile();
    const lim = profile.lim;

    if (Number.isFinite(Number(sample.rpm))) {
      const rpm = Number(sample.rpm);
      const arcEl = $('g-rpma');
      const dotEl = $('g-rpmdot');
      const valEl = $('g-rpmv');
      const stEl = $('g-rpmst');
      if (arcEl && valEl) {
        const norm = Math.max(0, Math.min(1, rpm / lim));
        const isHot = rpm > lim * 0.85;
        arcEl.setAttribute('stroke-dasharray', `${(norm * 100).toFixed(1)} 100`);
        valEl.textContent = formatVal(rpm, 'rpm');
        if (dotEl) {
          const tip = arcPoint(84, 120, 100, norm);
          dotEl.setAttribute('cx', tip.x.toFixed(1));
          dotEl.setAttribute('cy', tip.y.toFixed(1));
          dotEl.setAttribute('stroke', isHot ? '#EF4444' : (norm > 0.5 ? '#F59E0B' : '#10B981'));
          dotEl.setAttribute('opacity', rpm > 0 ? '1' : '0');
        }
        if (stEl) {
          if (rpm > lim * 0.92) {
            stEl.textContent = 'ใกล้รอบตัด!';
            stEl.setAttribute('fill', 'var(--bad)');
          } else if (rpm <= 1850) {
            stEl.textContent = 'เดินเบา';
            stEl.setAttribute('fill', 'var(--ok)');
          } else {
            stEl.textContent = 'กำลังเร่งปกติ';
            stEl.setAttribute('fill', 'var(--on)');
          }
        }
      }
      const segWrap = $('rpmShiftSegs');
      if (segWrap) {
        const litCount = Math.round(Math.max(0, (rpm / lim - 0.55) / 0.45) * 10);
        segWrap.querySelectorAll('.seg').forEach((segEl, idx) => {
          if (idx >= litCount) {
            segEl.className = 'seg';
          } else if (idx < 4) {
            segEl.className = 'seg on-g';
          } else if (idx < 7) {
            segEl.className = 'seg on-y';
          } else {
            segEl.className = 'seg hot';
          }
        });
        segWrap.classList.toggle('flash', rpm > lim * 0.95);
      }
    }

    if (Number.isFinite(Number(sample.speed))) {
      const spd = Math.round(Number(sample.speed));
      if ($('heroSpeedVal')) $('heroSpeedVal').textContent = String(spd);
      if (profile.gears > 0 && $('heroGearVal')) {
        if (state.connMode === 'demo') {
          const stepW = profile.gears === 6 ? 19 : 22;
          const gear = spd < 3 ? 'N' : String(Math.min(profile.gears, 1 + Math.floor(spd / stepW)));
          $('heroGearVal').textContent = gear;
        } else if (state.klineSwitches && state.klineSwitches.neutral === true) {
          $('heroGearVal').textContent = 'N';
        } else {
          $('heroGearVal').textContent = '–';
        }
      }
    } else if (profile.gears > 0 && $('heroGearVal') && state.klineSwitches && state.klineSwitches.neutral === true) {
      $('heroGearVal').textContent = 'N';
    }
  }

  function updateSparkTile(key, num) {
    const vEl = $(`v-${key}`);
    const mnEl = $(`mn-${key}`);
    const mxEl = $(`mx-${key}`);
    const stEl = $(`s-${key}`);
    const lineEl = $(`l-${key}`);
    const areaEl = $(`fa-${key}`);
    const ptEl = $(`pt-${key}`);
    const stopTop = $(`sg-top-${key}`);
    const stopBot = $(`sg-bot-${key}`);
    if (!vEl || !Number.isFinite(num)) return;

    const hist = state.tileHistory[key] || [];
    hist.push(num);
    if (hist.length > SPARK_HISTORY_LEN) hist.shift();
    state.tileHistory[key] = hist;

    vEl.textContent = formatVal(num, key);
    if (mnEl && state.tileMinMax[key]) mnEl.textContent = formatVal(state.tileMinMax[key].min, key);
    if (mxEl && state.tileMinMax[key]) mxEl.textContent = formatVal(state.tileMinMax[key].max, key);

    const [nMin, nMax] = getNormalRange(key);
    const isBad = num < nMin || num > nMax;
    let strokeCol = isBad ? '#ef4444' : (PID_COLORS[key] || 'var(--acc)');

    if (key === 'o2Voltage' && typeof Obd.classifyO2Mixture === 'function') {
      const mix = Obd.classifyO2Mixture(num);
      if (!isBad && mix) {
        strokeCol = mix.color;
        if (stEl) stEl.innerHTML = `<span class="${mix.cssClass}">● ${mix.shortTh}</span>`;
      } else if (stEl) {
        stEl.innerHTML = isBad ? '<span class="wn">● ผิดปกติ</span>' : '<span class="ok">● ปกติ</span>';
      }
    } else if (key === 'injectorDuty') {
      if (stEl) {
        stEl.innerHTML = num >= 80 ? '<span class="wn">● หนัก &gt;80%</span>' : '<span class="ok">● ปกติ</span>';
      }
    } else if (stEl) {
      stEl.innerHTML = isBad ? '<span class="wn">● ผิดปกติ</span>' : '<span class="ok">● ปกติ</span>';
    }
    if (stopTop) stopTop.setAttribute('stop-color', strokeCol);
    if (stopBot) stopBot.setAttribute('stop-color', strokeCol);

    if (lineEl) {
      const b = getGaugeBounds(key);
      const span = Math.max(1e-6, b.max - b.min);
      const pts = hist.map((pt, i) => {
        const x = hist.length === 1 ? 96 : 2 + (i / (SPARK_HISTORY_LEN - 1)) * 94;
        const norm = Math.max(0, Math.min(1, (pt - b.min) / span));
        const y = 30 - norm * 25;
        return { x, y };
      });
      const smooth = Charts.buildSmoothSvgPath(pts);
      lineEl.setAttribute('d', smooth.line);
      lineEl.setAttribute('stroke', strokeCol);
      if (areaEl) areaEl.setAttribute('d', smooth.area);
      if (ptEl && pts.length) {
        const last = pts[pts.length - 1];
        ptEl.setAttribute('cx', last.x.toFixed(1));
        ptEl.setAttribute('cy', last.y.toFixed(1));
        ptEl.setAttribute('fill', strokeCol);
        ptEl.setAttribute('opacity', '1');
      }
    }
  }

  function renderTpsSweepUI() {
    const sess = state.tpsSweep || Diag.createTpsSweepSession();
    const sum = typeof Diag.summarizeTpsSweep === 'function'
      ? Diag.summarizeTpsSweep(sess)
      : { active: sess.active, minPct: sess.minPct, maxPct: sess.maxPct, minVolt: sess.minVolt, maxVolt: sess.maxVolt, coveragePct: 0, glitchCount: 0, verdictLevel: 'idle', verdictText: '' };

    const toggleBtn = $('tpsSweepToggleBtn');
    if (toggleBtn) {
      toggleBtn.textContent = sum.active ? 'หยุดทดสอบ TPS' : 'เริ่มเช็กลิ้นเร่ง';
      toggleBtn.className = sum.active ? 'btn danger sm' : 'btn p sm';
    }

    if ($('tpsSweepMin')) {
      $('tpsSweepMin').textContent = sum.minPct !== null
        ? `${sum.minPct.toFixed(1)}%${sum.minVolt !== null ? ` / ${sum.minVolt.toFixed(2)}V` : ''}`
        : '–';
    }
    if ($('tpsSweepMax')) {
      $('tpsSweepMax').textContent = sum.maxPct !== null
        ? `${sum.maxPct.toFixed(1)}%${sum.maxVolt !== null ? ` / ${sum.maxVolt.toFixed(2)}V` : ''}`
        : '–';
    }
    if ($('tpsSweepCov')) $('tpsSweepCov').textContent = `${sum.coveragePct}%`;
    if ($('tpsSweepGlitch')) {
      $('tpsSweepGlitch').textContent = `${sum.glitchCount} จุด`;
      $('tpsSweepGlitch').style.color = sum.glitchCount > 0 ? 'var(--bad)' : '';
    }

    const svgEl = $('tpsSweepSvg');
    if (svgEl) {
      const pts = sess.points || [];
      const gridLines = [
        '<line x1="4" y1="8" x2="396" y2="8" stroke="var(--line)" stroke-dasharray="3 3" stroke-width="1"/>',
        '<line x1="4" y1="49" x2="396" y2="49" stroke="var(--line)" stroke-dasharray="3 3" stroke-width="1"/>',
        '<line x1="4" y1="90" x2="396" y2="90" stroke="var(--line)" stroke-width="1"/>'
      ].join('');

      let traceSvg = '';
      if (pts.length >= 2) {
        const polyPts = pts.map((p) => {
          const x = 4 + (Math.max(0, Math.min(100, p.pct)) / 100) * 392;
          const y = 90 - (Math.max(0, Math.min(5, p.volt)) / 5) * 82;
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        const strokeCol = sum.glitchCount > 0 ? 'var(--bad)' : 'var(--ok)';
        traceSvg += `<polyline fill="none" stroke="${strokeCol}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${polyPts}"/>`;
      } else if (pts.length === 1) {
        const p = pts[0];
        const x = 4 + (Math.max(0, Math.min(100, p.pct)) / 100) * 392;
        const y = 90 - (Math.max(0, Math.min(5, p.volt)) / 5) * 82;
        traceSvg += `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="var(--ok)"/>`;
      } else {
        traceSvg += '<text x="200" y="53" text-anchor="middle" font-size="11" fill="var(--mute)">ยังไม่มีเส้นกราฟ — กดเริ่มแล้วบิดคันเร่ง 0→100%</text>';
      }

      const glitches = sess.glitches || [];
      const glitchDots = glitches.slice(0, 20).map((g) => {
        const x = 4 + (Math.max(0, Math.min(100, g.pct)) / 100) * 392;
        const y = 90 - (Math.max(0, Math.min(5, g.volt)) / 5) * 82;
        return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="var(--bad)" stroke="#fff" stroke-width="1"/>`;
      }).join('');

      svgEl.innerHTML = `${gridLines}${traceSvg}${glitchDots}`;
    }

    const bucketsEl = $('tpsSweepBuckets');
    if (bucketsEl) {
      const buckets = sess.buckets || new Array(20).fill(false);
      bucketsEl.innerHTML = buckets.map((hit, idx) => (
        `<span class="tps-bucket-seg${hit ? ' hit' : ''}" title="${idx * 5}–${(idx + 1) * 5}%"></span>`
      )).join('');
    }

    const verdictEl = $('tpsSweepVerdict');
    if (verdictEl) {
      verdictEl.className = `tps-verdict is-${sum.verdictLevel}`;
      verdictEl.textContent = sum.verdictText;
    }
  }

  function renderFtdiDiagnosticsPanel(sample) {
    const s = sample || {};
    const engGrid = $('engStateGrid');
    if (engGrid && typeof Diag.evaluateEngineOperatingState === 'function') {
      const st = Diag.evaluateEngineOperatingState(s);
      const cards = [
        { title: 'สถานะเครื่องยนต์', item: st.engineMode },
        { title: 'ระบบไฟชาร์จ / แบตเตอรี่', item: st.chargingState },
        { title: 'ส่วนผสม O2', item: st.o2State },
        { title: 'อุณหภูมิเครื่องยนต์', item: st.thermalState }
      ];
      engGrid.innerHTML = cards.map((c) => (
        `<div class="eng-state-tile st-${escapeHtmlSafe(c.item.level)}">` +
          `<span class="eng-state-title">${escapeHtmlSafe(c.title)}</span>` +
          `<strong class="eng-state-val">${escapeHtmlSafe(c.item.label)}</strong>` +
          `<span class="eng-state-sub">${escapeHtmlSafe(c.item.detail)}</span>` +
        `</div>`
      )).join('');
    }

    const voltGrid = $('sensorVoltGrid');
    if (voltGrid && typeof Diag.evaluateSensorVoltages === 'function') {
      const rails = Diag.evaluateSensorVoltages(s);
      voltGrid.innerHTML = rails.map((r) => {
        const valText = r.value !== null ? `${r.value.toFixed(r.decimals)} ${r.unit}` : '–';
        const pillCls = r.level === 'bad' ? 'st-bad' : r.level === 'warn' ? 'st-warn' : r.level === 'ok' ? 'st-ok' : 'st-mute';
        return (
          `<div class="sv-card st-${escapeHtmlSafe(r.level)}">` +
            `<div class="sv-head">` +
              `<strong>${escapeHtmlSafe(r.title)}</strong>` +
              `<span class="st-pill ${pillCls}">${escapeHtmlSafe(r.statusText)}</span>` +
            `</div>` +
            `<div class="sv-val-row">` +
              `<span class="sv-val mono">${escapeHtmlSafe(valText)}</span>` +
              `<span class="muted" style="font-size:11px;">สเกล 0–${r.maxScale} ${r.unit}</span>` +
            `</div>` +
            `<div class="sv-bar-track"><div class="sv-bar-fill" style="width:${r.pctScale}%;"></div></div>` +
          `</div>`
        );
      }).join('');
    }

    if (state.tpsSweep && state.tpsSweep.active && (s.throttle !== undefined || s.tpVolt !== undefined)) {
      Diag.recordTpsSweepPoint(state.tpsSweep, s);
      renderTpsSweepUI();
    }

    const d1Bar = $('klineD1CompactBar');
    const d1Pills = $('klineD1Pills');
    if (d1Bar && d1Pills) {
      const hasSw = Boolean(state.klineSwitches && (state.klineSwitches.neutral !== undefined || state.klineSwitches.sideStandDown !== undefined));
      const hasPump = Boolean(state.klineOutputs && state.klineOutputs.fuelPumpOn !== undefined);
      if (hasSw || hasPump) {
        const pills = [];
        if (hasSw && state.klineSwitches.neutral !== undefined) {
          pills.push(`<span class="st-pill ${state.klineSwitches.neutral ? 'st-ok' : 'st-mute'}">เกียร์ว่าง: ${state.klineSwitches.neutral ? 'ว่าง (N)' : 'เข้าเกียร์อยู่'}</span>`);
        }
        if (hasSw && state.klineSwitches.sideStandDown !== undefined) {
          pills.push(`<span class="st-pill ${state.klineSwitches.sideStandDown ? 'st-bad' : 'st-ok'}">ขาตั้งข้าง: ${state.klineSwitches.sideStandDown ? 'กางอยู่' : 'เก็บแล้ว'}</span>`);
        }
        if (hasPump) {
          pills.push(`<span class="st-pill ${state.klineOutputs.fuelPumpOn ? 'st-ok' : 'st-mute'}">ปั๊มติ๊ก: ${state.klineOutputs.fuelPumpOn ? 'ทำงาน' : 'หยุด'}</span>`);
        }
        d1Pills.innerHTML = pills.join('');
        d1Bar.classList.remove('hidden');
      } else {
        d1Pills.innerHTML = '';
        d1Bar.classList.add('hidden');
      }
    }
  }

  // ---------- Dashboard & Telemetry ----------
  function renderProfileLayout() {
    const profile = getActiveProfile();
    if (!profile.pids.includes(state.selectedPid) && !HERO_KEYS.includes(state.selectedPid)) {
      state.selectedPid = profile.pids[0];
    }

    initHeroArcs();

    const gearWrap = $('heroGearWrap');
    const spdCard = $('heroSpdCard');
    if (gearWrap) gearWrap.style.display = profile.gears ? '' : 'none';
    if (spdCard) spdCard.style.gridTemplateColumns = profile.gears ? '1fr 1fr' : '1fr';

    const tilesGrid = $('telemetryTilesGrid');
    tilesGrid.className = 'tile-groups';
    const pidSet = new Set(profile.pids);

    const renderTileBtn = (k) => {
      const info = PID_INFO[k];
      const baseCol = PID_COLORS[k] || 'var(--acc)';
      const title = TILE_SHORT_LABELS[k] || info.nameTh;
      return `
        <button type="button" class="tile" data-pid="${k}" id="card-${k}" aria-pressed="false">
          <div class="h">
            <span>${title}</span>
            <span class="st" id="s-${k}"><span class="mute-st">รอสัญญาณ</span></span>
          </div>
          <div class="v"><span id="v-${k}">–</span><small>${info.unit}</small></div>
          <svg viewBox="0 0 100 34" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <linearGradient id="sg-${k}" x1="0%" y1="0%" x2="0%" y2="100%">
                <stop id="sg-top-${k}" offset="0%" stop-color="${baseCol}" stop-opacity="0.28"/>
                <stop id="sg-bot-${k}" offset="100%" stop-color="${baseCol}" stop-opacity="0"/>
              </linearGradient>
            </defs>
            <path id="fa-${k}" fill="url(#sg-${k})" stroke="none"/>
            <path id="l-${k}" fill="none" stroke="${baseCol}" stroke-width="1.9" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
            <circle id="pt-${k}" cx="96" cy="18" r="2.4" fill="${baseCol}" opacity="0"/>
          </svg>
          <div class="m">
            <span>ต่ำสุด <b id="mn-${k}">–</b></span>
            <span>สูงสุด <b id="mx-${k}">–</b></span>
          </div>
        </button>
      `;
    };

    const groupedKeysSeen = new Set();
    let groupsHtml = TILE_GROUPS.map((grp) => {
      const keys = grp.keys.filter((k) => pidSet.has(k));
      if (!keys.length) return '';
      keys.forEach((k) => groupedKeysSeen.add(k));
      return `
        <div class="tile-group">
          <div class="tile-group-head">
            <span>${grp.title}</span>
            <span>${keys.length} ค่า</span>
          </div>
          <div class="grid-${grp.cols}">
            ${keys.map(renderTileBtn).join('')}
          </div>
        </div>
      `;
    }).join('');

    const leftover = profile.pids.filter((k) => !groupedKeysSeen.has(k));
    if (leftover.length) {
      groupsHtml += `<div class="grid-4">${leftover.map(renderTileBtn).join('')}</div>`;
    }
    tilesGrid.innerHTML = groupsHtml;

    tilesGrid.querySelectorAll('[data-pid]').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedPid = el.dataset.pid;
        renderPidGuide();
      });
    });

    renderPidGuide();
    if (state.connMode !== 'disconnected' && state.telemetry && Object.keys(state.telemetry).length) {
      applyTelemetrySample(state.telemetry);
    } else {
      clearTelemetryDisplay();
    }
  }

  function initDashboardUI() {
    document.querySelectorAll('[data-hero-pid]').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedPid = el.dataset.heroPid;
        renderPidGuide();
      });
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          state.selectedPid = el.dataset.heroPid;
          renderPidGuide();
        }
      });
    });

    const checksWrap = $('chartPidChecks');
    checksWrap.innerHTML = ALL_PID_KEYS.map((k) => {
      const info = PID_INFO[k];
      const checked = state.chartActivePids.has(k) ? 'checked' : '';
      return `
        <label class="pid-chip">
          <input type="checkbox" value="${k}" ${checked}>
          <span class="pid-swatch" style="background:${PID_COLORS[k]};"></span>
          <span>${info.nameTh}</span>
          <span class="pid-chip-val" id="chip-val-${k}">-</span>
        </label>
      `;
    }).join('');

    checksWrap.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener('change', () => {
        if (cb.checked) state.chartActivePids.add(cb.value);
        else state.chartActivePids.delete(cb.value);
        renderLiveChart();
      });
    });

    renderProfileLayout();
    renderVehicleIdentity();
  }

  function renderPidGuide() {
    const info = PID_INFO[state.selectedPid] || PID_INFO.rpm;
    document.querySelectorAll('[data-hero-pid]').forEach((el) => {
      el.classList.toggle('selected', el.dataset.heroPid === info.id);
    });
    document.querySelectorAll('#telemetryTilesGrid .tile').forEach((el) => {
      const isSel = el.dataset.pid === info.id;
      el.classList.toggle('selected', isSel);
      el.setAttribute('aria-pressed', String(isSel));
    });
    $('pidGuideTitle').textContent = `คำอธิบายค่า: ${info.nameTh} (${info.nameEn})`;
    $('pidGuideBadge').textContent = `PID ${info.pid} · ${info.unit}`;
    $('pidGuideBody').textContent = `${info.summary} — ${info.beginnerTip}`;
    $('pidGuideNorm').textContent = `ช่วงค่าปกติ: ${info.normalRange}`;
  }

  function evaluateAlerts(sample) {
    const triggered = [];
    const t = state.thresholds;
    if (Number.isFinite(sample.coolant) && sample.coolant >= t.coolantHigh) {
      triggered.push({ pid: 'coolant', msg: `อุณหภูมิน้ำสูง ${sample.coolant}°C (เกิน ${t.coolantHigh}°C)` });
    }
    if (Number.isFinite(sample.rpm) && sample.rpm >= t.rpmHigh) {
      triggered.push({ pid: 'rpm', msg: `รอบเครื่องสูง ${sample.rpm} RPM (เกิน ${t.rpmHigh} RPM)` });
    }
    if (Number.isFinite(sample.voltage) && sample.voltage > 0 && sample.voltage <= t.voltageLow) {
      triggered.push({ pid: 'voltage', msg: `ไฟแบต/ไดชาร์จต่ำ ${sample.voltage}V (ต่ำกว่า ${t.voltageLow}V)` });
    }
    if ((Number.isFinite(sample.stft) && Math.abs(sample.stft) >= t.fuelTrimAbs)
      || (Number.isFinite(sample.ltft) && Math.abs(sample.ltft) >= t.fuelTrimAbs)) {
      triggered.push({ pid: 'stft', msg: `Fuel Trim เบี่ยงเบนสูง (STFT ${sample.stft ?? '-'}%, LTFT ${sample.ltft ?? '-'}%)` });
    }
    if (Number.isFinite(sample.iat) && sample.iat >= t.iatHigh) {
      triggered.push({ pid: 'iat', msg: `อากาศไอดีร้อน ${sample.iat}°C (เกิน ${t.iatHigh}°C)` });
    }
    if (Number.isFinite(sample.injectorDuty) && sample.injectorDuty >= 80) {
      triggered.push({ pid: 'injectorDuty', msg: `โหลดหัวฉีดสูง ${sample.injectorDuty.toFixed(1)}% (เกิน 80% เสี่ยงส่วนผสมบาง)` });
    }

    state.activeAlerts = triggered;
    const alertPidSet = new Set(triggered.map((a) => a.pid));
    ALL_PID_KEYS.forEach((k) => {
      const card = $(`card-${k}`);
      if (card) card.classList.toggle('alerting', alertPidSet.has(k));
    });

    const banner = $('globalAlertBanner');
    const bell = $('alertBellBtn');
    if (triggered.length > 0) {
      banner.classList.add('show');
      $('globalAlertText').textContent = triggered.map((a) => a.msg).join(' | ');
      bell.classList.add('has-alerts');
      playAlertBeep();

      const stamp = new Date().toLocaleTimeString('th-TH');
      const newest = triggered[0].msg;
      if (!state.alertHistory.length || state.alertHistory[0].msg !== newest) {
        state.alertHistory.unshift({ time: stamp, msg: newest });
        if (state.alertHistory.length > 40) state.alertHistory.pop();
        renderAlertHistory();
      }
    } else {
      banner.classList.remove('show');
      bell.classList.remove('has-alerts');
    }
    $('alertCountBadge').textContent = String(state.alertHistory.length + (state.adminAnnouncements ? state.adminAnnouncements.length : 0));
  }

  function applyTelemetrySample(sample) {
    if (sample && window.__PND_WIDEBAND_MANAGER__) {
      const wb = window.__PND_WIDEBAND_MANAGER__.getLiveReading(2500);
      if (wb && Number.isFinite(wb.afr)) {
        sample.afr = wb.afr;
        sample.lambda = wb.lambda;
        sample._afrSource = 'wideband';
      }
    }
    if (sample && sample.injectorDuty === undefined
      && Number.isFinite(Number(sample.injectorMs))
      && Number.isFinite(Number(sample.rpm))
      && typeof Obd.computeInjectorDutyCycle === 'function') {
      const duty = Obd.computeInjectorDutyCycle(Number(sample.injectorMs), Number(sample.rpm));
      if (duty !== null) sample.injectorDuty = duty;
    }
    state.telemetry = sample;
    state.history.push(sample);
    if (state.history.length > 300) state.history.shift();

    if (state.connMode !== 'disconnected' && state.connMode !== 'demo') {
      const nowSample = Date.now();
      if (!Array.isArray(state.sampleTimestamps)) state.sampleTimestamps = [];
      state.sampleTimestamps.push(nowSample);
      if (state.sampleTimestamps.length > 60) state.sampleTimestamps.shift();
      if (typeof updateSignalRateBadge === 'function') updateSignalRateBadge();
    }

    if (state.recording) {
      state.recordedRows.push(sample);
      $('logRowCount').textContent = String(state.recordedRows.length);
    }

    updateHeroDisplay(sample);

    const profile = getActiveProfile();
    const isRealHardware = state.connMode !== 'disconnected' && state.connMode !== 'demo';
    if (isRealHardware) {
      if (!(state.supportedFields instanceof Set)) state.supportedFields = new Set();
      for (const k of ALL_PID_KEYS) {
        const v = sample[k];
        if (v !== undefined && v !== null && Number.isFinite(Number(v))) {
          state.supportedFields.add(k);
        }
      }
    }

    for (const k of [...HERO_KEYS, ...profile.pids]) {
      const rawVal = sample[k];
      if (rawVal !== undefined && rawVal !== null && Number.isFinite(Number(rawVal))) {
        const num = Number(rawVal);
        if (!state.tileMinMax[k]) {
          state.tileMinMax[k] = { min: num, max: num };
        } else {
          if (num < state.tileMinMax[k].min) state.tileMinMax[k].min = num;
          if (num > state.tileMinMax[k].max) state.tileMinMax[k].max = num;
        }
        if (k !== 'rpm' && k !== 'speed') {
          updateSparkTile(k, num);
        }
      }
    }
    applySupportedFieldsVisibility();
    renderFtdiDiagnosticsPanel(sample);

    for (const k of ALL_PID_KEYS) {
      const chipVal = $(`chip-val-${k}`);
      if (chipVal) chipVal.textContent = sample[k] !== undefined ? `${formatVal(sample[k], k)} ${PID_INFO[k].unit}` : '-';
    }

    evaluateAlerts(sample);
    perfTracker.update(sample);
    renderPerformanceUI();
    renderSportHud();

    if (typeof feedSampleToLogGrid === 'function') {
      feedSampleToLogGrid(sample);
    }

    if (state.activeTab === 'logger') {
      renderLiveChart();
    }

    try {
      const isReal = state.connMode !== 'disconnected' && state.connMode !== 'demo';
      const isAdminSim = state.connMode === 'demo' && Boolean(window.__PND_IS_ADMIN__) && Boolean(sample && sample._isAdminSim);
      if (isReal || isAdminSim) {
        window.dispatchEvent(new CustomEvent('ecu:telemetry', {
          detail: Object.assign({}, sample, { _isRealHardware: isReal, _isAdminSim: isAdminSim })
        }));
      }
    } catch (_) {}
  }

  // ---------- Health Check, Performance, My Garage & Sport HUD ----------
  function getActiveGarageVehicle() {
    if (!state.garage.vehicles.length) return null;
    return state.garage.vehicles.find((v) => v.id === state.garage.activeVehicleId) || null;
  }

  function getActiveShiftRpm() {
    const v = getActiveGarageVehicle();
    if (v && Number.isFinite(Number(v.shiftRpm))) return Number(v.shiftRpm);
    return 9500;
  }

  async function loadGarageData() {
    const loaded = await window.ecuAPI.garageLoad();
    state.garage = loaded || { activeVehicleId: null, vehicles: [] };
    renderGarageUI();
  }

  async function saveGarageData() {
    await window.ecuAPI.garageSave(state.garage);
    renderGarageUI();
  }

  function renderGarageUI() {
    const active = getActiveGarageVehicle();
    $('activeGarageName').textContent = active ? `${active.name}${active.plate ? ` (${active.plate})` : ''}` : 'ยังไม่เลือกโปรไฟล์รถ';

    const listEl = $('garageVehicleList');
    if (!state.garage.vehicles.length) {
      listEl.innerHTML = '<div style="color:var(--muted);">ยังไม่มีรถที่บันทึกไว้ — กรอกข้อมูลด้านบนเพื่อเพิ่มรถคันแรก</div>';
      $('garageHistoryTitle').textContent = 'ประวัติการตรวจสุขภาพรถย้อนหลัง';
      $('garageHistoryList').innerHTML = 'เลือกหรือเพิ่มรถทางซ้ายเพื่อดูประวัติ';
      return;
    }

    listEl.innerHTML = state.garage.vehicles.map((v) => {
      const isAct = v.id === state.garage.activeVehicleId;
      return `
        <div class="garage-item${isAct ? ' active' : ''}">
          <div>
            <div><strong>${v.name}</strong> ${v.plate ? `<span class="pill" style="padding:2px 8px; font-size:11px;">${v.plate}</span>` : ''}</div>
            <div class="mono" style="font-size:11.5px; color:var(--muted); margin-top:3px;">
              VIN: ${v.vin || '-'} • Shift: ${v.shiftRpm || 9500} RPM • ประวัติ: ${(v.history || []).length} ครั้ง
            </div>
          </div>
          <div style="display:flex; gap:6px;">
            <button class="btn btn-sm ${isAct ? 'btn-primary' : ''}" data-garage-select="${v.id}">${isAct ? 'ใช้งานอยู่' : 'เลือก'}</button>
            <button class="btn btn-sm btn-danger" data-garage-del="${v.id}">ลบ</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-garage-select]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.garage.activeVehicleId = btn.dataset.garageSelect;
        await saveGarageData();
        renderSportHud();
      });
    });

    listEl.querySelectorAll('[data-garage-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.garageDel;
        state.garage.vehicles = state.garage.vehicles.filter((v) => v.id !== id);
        if (state.garage.activeVehicleId === id) {
          state.garage.activeVehicleId = state.garage.vehicles[0] ? state.garage.vehicles[0].id : null;
        }
        await saveGarageData();
        showToast('ลบโปรไฟล์รถออกจาก My Garage แล้ว');
      });
    });

    const target = active || state.garage.vehicles[0];
    $('garageHistoryTitle').textContent = `ประวัติการตรวจสุขภาพ: ${target.name}`;
    const hist = target.history || [];
    if (!hist.length) {
      $('garageHistoryList').innerHTML = '<div style="color:var(--muted);">ยังไม่มีประวัติตรวจสุขภาพของรถคันนี้ — กด "บันทึกลงประวัติ My Garage" ในหน้าตรวจสุขภาพ</div>';
      return;
    }
    $('garageHistoryList').innerHTML = hist.map((h, idx) => `
      <div class="health-check-item ${h.overallLevel || 'ok'}">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong>คะแนน ${h.score}/100 — ${h.overall}</strong>
          <button class="btn btn-sm" data-hist-del="${idx}">ลบ</button>
        </div>
        <div class="mono" style="font-size:11.5px; color:var(--muted); margin-top:4px;">
          ${new Date(h.timestamp).toLocaleString('th-TH')} • DTC: ${h.dtcCount} โค้ด
        </div>
      </div>
    `).join('');

    $('garageHistoryList').querySelectorAll('[data-hist-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const i = Number(btn.dataset.histDel);
        target.history.splice(i, 1);
        await saveGarageData();
      });
    });
  }

  function runHealthCheck() {
    const report = Diag.evaluateHealthReport(state.telemetry, state.liveDtcs);
    state.lastHealthReport = report;
    const pill = $('healthScorePill');
    const listEl = $('healthChecksList');

    if (!report.ready) {
      pill.className = 'health-score-pill';
      pill.textContent = 'รอข้อมูล';
      listEl.innerHTML = '<div style="color:var(--muted);">ยังไม่มีข้อมูลค่าสดจากรถ — กรุณาเชื่อมต่อสายจูนหรือเปิดโหมดจำลองทดสอบก่อนครับ</div>';
      return;
    }

    pill.className = `health-score-pill ${report.overallLevel}`;
    pill.textContent = `${report.score} / 100 • ${report.overall}`;

    listEl.innerHTML = report.checks.map((c) => {
      const lbl = c.status === 'ok' ? 'ปกติ' : c.status === 'warn' ? 'เฝ้าระวัง' : 'ผิดปกติ';
      return `
        <div class="health-check-item ${c.status}">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <strong>${c.title}</strong>
            <span class="mono" style="font-size:12px;">${lbl} (${c.valueText})</span>
          </div>
          <div style="font-size:12.5px; color:var(--ink-dim); margin-top:5px;">${c.advice}</div>
        </div>
      `;
    }).join('');
  }

  function renderPerformanceUI() {
    const perf = perfTracker.getState();
    const t = perf.timer;
    const p = perf.peaks;

    const statusMap = {
      waiting: 'รอรถหยุดนิ่ง (0 km/h)',
      armed: 'พร้อมจับเวลา! ออกตัวได้เลย',
      running: 'กำลังจับเวลา...',
      done: 'จับเวลาครบ 0-100 แล้ว (หยุดรถเพื่อเริ่มใหม่)'
    };
    $('perfTimerStatusBadge').textContent = statusMap[t.status] || t.status;
    $('perf060Val').textContent = `${t.time0_60 !== null ? t.time0_60.toFixed(2) + 's' : '-'} / ${t.best0_60 !== null ? t.best0_60.toFixed(2) + 's' : '-'}`;
    $('perf0100Val').textContent = `${t.time0_100 !== null ? t.time0_100.toFixed(2) + 's' : '-'} / ${t.best0_100 !== null ? t.best0_100.toFixed(2) + 's' : '-'}`;
    $('perfElapsedLive').textContent = `${(t.elapsedMs / 1000).toFixed(2)} s`;

    $('peakRpm').textContent = p.maxRpm !== null ? `${Math.round(p.maxRpm)} RPM` : '-';
    $('peakSpeed').textContent = p.maxSpeed !== null ? `${Math.round(p.maxSpeed)} km/h` : '-';
    $('peakCoolant').textContent = p.maxCoolant !== null ? `${p.maxCoolant.toFixed(1)} °C` : '-';
    $('peakLoad').textContent = p.maxLoad !== null ? `${p.maxLoad.toFixed(1)} %` : '-';
    $('peakMaf').textContent = p.maxMaf !== null ? `${p.maxMaf.toFixed(2)} g/s` : '-';
    $('peakVoltage').textContent = p.minVoltage !== null ? `${p.minVoltage.toFixed(2)} V` : '-';
  }

  const HUD_TUNER_KEYS = [
    'rpm', 'speed', 'throttle', 'map', 'coolant', 'eot', 'iat', 'iacv',
    'injectorMs', 'injectorDuty', 'o2Voltage', 'timing', 'stft', 'ltft', 'voltage', 'load'
  ];

  function buildHudTachometerSvg(maxRpm) {
    const svg = $('hudTachSvg');
    if (!svg) return;
    const segCount = 40;
    const cx = 178;
    const cy = 112;
    const rx = 138;
    const ry = 76;
    const barEndX = 1286;
    const arcCount = 10;

    const ptAndNormal = (i) => {
      if (i < arcCount) {
        const f = i / (arcCount - 1);
        const th = Math.PI * (0.94 - 0.44 * f);
        const x = cx + rx * Math.cos(th);
        const y = cy - ry * Math.sin(th);
        const tx = rx * Math.sin(th);
        const ty = ry * Math.cos(th);
        const len = Math.hypot(tx, ty) || 1;
        return { x, y, tx: tx / len, ty: ty / len, nx: -ty / len, ny: tx / len };
      }
      const f = (i - arcCount + 1) / (segCount - arcCount);
      const x = cx + f * (barEndX - cx);
      const y = cy - ry;
      return { x, y, tx: 1, ty: 0, nx: 0, ny: 1 };
    };

    const segs = [];
    for (let i = 0; i < segCount; i++) {
      const p = ptAndNormal(i);
      const halfW = i < arcCount ? 8.2 : 11.5;
      const halfH = 12 + (i / (segCount - 1)) * 4;
      const skew = 3.2;
      const pts = [
        [p.x - p.tx * (halfW - skew) - p.nx * halfH, p.y - p.ty * (halfW - skew) - p.ny * halfH],
        [p.x + p.tx * (halfW + skew) - p.nx * halfH, p.y + p.ty * (halfW + skew) - p.ny * halfH],
        [p.x + p.tx * (halfW - skew) + p.nx * halfH, p.y + p.ty * (halfW - skew) + p.ny * halfH],
        [p.x - p.tx * (halfW + skew) + p.nx * halfH, p.y - p.ty * (halfW + skew) + p.ny * halfH]
      ];
      const polyPts = pts.map((xy) => `${xy[0].toFixed(1)},${xy[1].toFixed(1)}`).join(' ');
      segs.push(`<polygon id="hudTachSeg_${i}" points="${polyPts}" fill="var(--hud-card2)" stroke="var(--hud-line)" stroke-width="1"/>`);
    }

    const scaleKMax = Math.max(8, Math.round(maxRpm / 1000));
    const labels = [];
    for (let k = 0; k <= scaleKMax; k += 2) {
      const idx = Math.min(segCount - 1, Math.round((k / scaleKMax) * (segCount - 1)));
      const p = ptAndNormal(idx);
      const lx = p.x + p.nx * 30;
      const ly = p.y + p.ny * 30 + 4;
      const isRed = k >= scaleKMax - 2;
      labels.push(`<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" font-size="14" font-weight="600" fill="${isRed ? 'var(--hud-bad)' : 'var(--hud-mute)'}">${k}</text>`);
    }

    svg.innerHTML = segs.join('') + labels.join('');
    svg.dataset.maxRpm = String(maxRpm);
  }

  function applyHudModeAndThemeClasses() {
    const overlay = $('sportHudOverlay');
    if (!overlay) return;
    overlay.classList.remove('hud-mode-track', 'hud-mode-tuner', 'hud-theme-racing', 'hud-theme-cyber', 'hud-theme-day');
    overlay.classList.add(state.hudMode === 'tuner' ? 'hud-mode-tuner' : 'hud-mode-track');
    overlay.classList.add(`hud-theme-${state.hudTheme || 'racing'}`);

    if ($('hudModeTrackBtn')) $('hudModeTrackBtn').classList.toggle('active', state.hudMode !== 'tuner');
    if ($('hudModeTunerBtn')) $('hudModeTunerBtn').classList.toggle('active', state.hudMode === 'tuner');
    document.querySelectorAll('[data-hud-theme]').forEach((b) => {
      b.classList.toggle('active', b.dataset.hudTheme === state.hudTheme);
    });
  }

  function initSportHudLeds() {
    const bar = $('hudShiftLeds');
    if (bar) {
      bar.innerHTML = Array.from({ length: 16 }, (_, i) => `<div class="hud-led" data-led="${i}"></div>`).join('');
    }
    buildHudTachometerSvg(Math.max(10000, Math.ceil((getActiveShiftRpm() * 1.15) / 2000) * 2000));

    const tunerGrid = $('hudTunerGrid');
    if (tunerGrid) {
      tunerGrid.innerHTML = HUD_TUNER_KEYS.map((k) => {
        const info = PID_INFO[k] || { nameTh: k, unit: '' };
        const label = TILE_SHORT_LABELS[k] || info.nameTh;
        return `
          <div class="hud-tuner-tile" id="ht-card-${k}">
            <div class="hud-tuner-head">
              <span>${label}</span>
              <b id="ht-st-${k}" class="mono">–</b>
            </div>
            <div class="hud-tuner-val mono"><span id="ht-val-${k}">–</span><small>${info.unit || ''}</small></div>
            <div class="hud-meter-track"><div class="hud-meter-fill" id="ht-bar-${k}"></div></div>
            <div class="hud-tuner-minmax mono">
              <span>ต่ำ <b id="ht-mn-${k}">–</b></span>
              <span>สูง <b id="ht-mx-${k}">–</b></span>
            </div>
          </div>
        `;
      }).join('');
    }
    applyHudModeAndThemeClasses();
  }

  function setMeterBar(elId, val, min, max, customColor) {
    const el = $(elId);
    if (!el) return;
    if (!Number.isFinite(Number(val))) {
      el.style.width = '0%';
      return;
    }
    const pct = Math.max(0, Math.min(100, ((Number(val) - min) / Math.max(1e-6, max - min)) * 100));
    el.style.width = `${pct.toFixed(1)}%`;
    if (customColor) el.style.background = customColor;
  }

  function renderSportHud() {
    const overlay = $('sportHudOverlay');
    if (!overlay || !overlay.classList.contains('open')) return;

    applyHudModeAndThemeClasses();
    const active = getActiveGarageVehicle();
    const profile = getActiveProfile();
    const shiftRpm = getActiveShiftRpm();
    const tachMaxRpm = Math.max(8000, Math.ceil((Math.max(shiftRpm, profile.lim) * 1.1) / 2000) * 2000);
    const svg = $('hudTachSvg');
    if (svg && Number(svg.dataset.maxRpm) !== tachMaxRpm) {
      buildHudTachometerSvg(tachMaxRpm);
    }

    let hudTitle = active ? active.name : 'ProNaluedon Sport HUD';
    if (state.ftdiLiveMeta && state.ftdiLiveMeta.ecuLookup && state.ftdiLiveMeta.ecuLookup.known) {
      const lkp = state.ftdiLiveMeta.ecuLookup;
      hudTitle = `${lkp.model || active?.name || 'Honda'} • ${lkp.partNumber || lkp.ecuCode}`;
    } else if (state.ftdiLiveMeta && state.ftdiLiveMeta.ecuIdDecoded && state.ftdiLiveMeta.ecuIdDecoded.valid) {
      hudTitle = `Honda ECU • ECMID ${state.ftdiLiveMeta.ecuIdDecoded.ecmidHex}`;
    }
    $('hudVehicleTitle').textContent = hudTitle;
    $('hudShiftTargetLabel').textContent = `Shift: ${shiftRpm.toLocaleString()} RPM`;
    $('hudConnBadge').textContent = $('connStatusText').textContent;

    const s = state.telemetry || {};
    const rpm = Number(s.rpm);
    const hasRpm = Number.isFinite(rpm);
    const spd = Number(s.speed);
    const hasSpd = Number.isFinite(spd);
    const perf = perfTracker.getState();

    let gearStr = '–';
    if (state.klineSwitches && state.klineSwitches.neutral === true) {
      gearStr = 'N';
    } else if (profile.gears === 0) {
      gearStr = hasSpd && spd > 2 ? 'CVT' : (hasRpm ? 'IDLE' : '–');
    } else if (hasSpd) {
      if (state.connMode === 'demo') {
        const stepW = profile.gears === 6 ? 19 : 22;
        gearStr = spd < 3 ? 'N' : String(Math.min(profile.gears, 1 + Math.floor(spd / stepW)));
      } else {
        gearStr = '–';
      }
    }

    // 16-LED Shift Light + 40-segment Curved Hockey-Stick Tachometer
    const startRpm = shiftRpm * 0.65;
    const ratio = hasRpm ? Math.max(0, (rpm - startRpm) / Math.max(1, shiftRpm - startRpm)) : 0;
    const litCount = hasRpm && rpm >= startRpm ? Math.min(16, Math.ceil(ratio * 16)) : 0;
    const isRedline = hasRpm && rpm >= shiftRpm;

    document.querySelectorAll('#hudShiftLeds .hud-led').forEach((led, idx) => {
      led.className = 'hud-led';
      if (isRedline || idx < litCount) {
        if (idx < 6) led.classList.add('on-green');
        else if (idx < 11) led.classList.add('on-amber');
        else led.classList.add('on-red');
        if (isRedline) led.classList.add('flash');
      }
    });

    const activeSegs = hasRpm ? Math.max(0, Math.min(40, Math.round((rpm / tachMaxRpm) * 40))) : 0;
    if (perf.peaks.maxRpm !== null) {
      state.hudPeakHoldSeg = Math.max(0, Math.min(39, Math.round((perf.peaks.maxRpm / tachMaxRpm) * 40) - 1));
    } else {
      state.hudPeakHoldSeg = -1;
    }

    const accentFill = state.hudTheme === 'cyber' ? '#38BDF8' : '#10B981';
    for (let i = 0; i < 40; i++) {
      const seg = $(`hudTachSeg_${i}`);
      if (!seg) continue;
      const frac = i / 39;
      if (i < activeSegs) {
        const col = frac >= 0.80 ? '#EF4444' : (frac >= 0.60 ? '#F59E0B' : accentFill);
        seg.setAttribute('fill', col);
        seg.setAttribute('stroke', col);
      } else if (i === state.hudPeakHoldSeg && state.hudPeakHoldSeg >= 0) {
        seg.setAttribute('fill', '#FBBF24');
        seg.setAttribute('stroke', '#FFFFFF');
      } else {
        seg.setAttribute('fill', 'var(--hud-card2)');
        seg.setAttribute('stroke', 'var(--hud-line)');
      }
    }

    // Top Throttle Position bar
    const tpVal = Number(s.throttle);
    setMeterBar('hudTpTopFill', tpVal, 0, 100);
    if ($('hudTpTopVal')) $('hudTpTopVal').textContent = Number.isFinite(tpVal) ? `${tpVal.toFixed(0)} %` : '- %';

    // Dynamic cockpit alert pills
    const pills = [];
    if (isRedline) pills.push('ใกล้รอบตัด!');
    if (Number.isFinite(s.coolant) && s.coolant >= state.thresholds.coolantHigh) pills.push(`หม้อน้ำ ${s.coolant.toFixed(0)}°C`);
    if (Number.isFinite(s.eot) && s.eot >= 130) pills.push(`น้ำมันเครื่อง ${s.eot.toFixed(0)}°C`);
    if (Number.isFinite(s.voltage) && s.voltage > 0 && s.voltage <= state.thresholds.voltageLow) pills.push(`แบตต่ำ ${s.voltage.toFixed(1)}V`);
    if (Number.isFinite(s.injectorDuty) && s.injectorDuty >= 80) pills.push(`Duty ${s.injectorDuty.toFixed(0)}%`);
    if (state.liveDtcs && state.liveDtcs.length > 0) pills.push(`MIL (${state.liveDtcs.length} โค้ด)`);
    if ($('hudAlertPills')) {
      $('hudAlertPills').innerHTML = pills.map((txt) => `<span class="hud-alert-pill">${txt}</span>`).join('');
    }

    // Track TFT Mode Center Hero & Side Columns
    if ($('hudSpeedNum')) $('hudSpeedNum').textContent = hasSpd ? String(Math.round(spd)) : '-';
    if ($('hudGearNum')) $('hudGearNum').textContent = gearStr;
    if ($('hudRpmNum')) $('hudRpmNum').textContent = hasRpm ? Math.round(rpm).toLocaleString() : '-';
    if ($('hudRpmZoneLabel')) {
      const z = $('hudRpmZoneLabel');
      if (!hasRpm) {
        z.textContent = 'รอสัญญาณ';
        z.style.color = 'var(--hud-mute)';
      } else if (isRedline) {
        z.textContent = 'REDLINE!';
        z.style.color = '#EF4444';
      } else if (rpm <= 1850) {
        z.textContent = 'เดินเบา';
        z.style.color = '#10B981';
      } else {
        z.textContent = 'กำลังเร่งปกติ';
        z.style.color = 'var(--hud-acc)';
      }
    }

    if ($('hudPeakRpm')) $('hudPeakRpm').textContent = perf.peaks.maxRpm !== null ? `${Math.round(perf.peaks.maxRpm)}` : '-';
    if ($('hudPeakSpeed')) $('hudPeakSpeed').textContent = perf.peaks.maxSpeed !== null ? `${Math.round(perf.peaks.maxSpeed)} km/h` : '-';
    if ($('hudTimer060')) $('hudTimer060').textContent = perf.timer.time0_60 !== null ? `${perf.timer.time0_60.toFixed(2)}s` : '-';
    if ($('hudTimer100')) $('hudTimer100').textContent = perf.timer.time0_100 !== null ? `${perf.timer.time0_100.toFixed(2)}s` : '-';

    // Track TFT Left Column
    if ($('hudTrackTp')) $('hudTrackTp').textContent = Number.isFinite(tpVal) ? `${tpVal.toFixed(1)} %` : '- %';
    setMeterBar('hudTrackTpBar', tpVal, 0, 100);

    const mapVal = Number(s.map);
    if ($('hudTrackMap')) $('hudTrackMap').textContent = Number.isFinite(mapVal) ? `${Math.round(mapVal)} kPa` : '- kPa';
    setMeterBar('hudTrackMapBar', mapVal, 15, 110);

    const ectRaw = Number.isFinite(Number(s.coolant)) ? Number(s.coolant) : NaN;
    const ectHot = Number.isFinite(ectRaw) && ectRaw >= state.thresholds.coolantHigh;
    if ($('hudTrackCoolant')) $('hudTrackCoolant').textContent = Number.isFinite(ectRaw) ? `${ectRaw.toFixed(1)} °C` : '- °C';
    setMeterBar('hudTrackCoolantBar', ectRaw, 30, 125, ectHot ? '#EF4444' : (ectRaw >= 98 ? '#F59E0B' : '#10B981'));
    if ($('hudCardCoolant')) $('hudCardCoolant').classList.toggle('hud-card-alert', ectHot);

    const eotRaw = Number.isFinite(Number(s.eot)) ? Number(s.eot) : NaN;
    if ($('hudTrackEot')) $('hudTrackEot').textContent = Number.isFinite(eotRaw) ? `${eotRaw.toFixed(0)} °C` : '- °C';
    if ($('hudTrackIat')) $('hudTrackIat').textContent = Number.isFinite(Number(s.iat)) ? `${Number(s.iat).toFixed(1)} °C` : '- °C';
    if ($('hudCardOilAir')) $('hudCardOilAir').classList.toggle('hud-card-alert', Number.isFinite(eotRaw) && eotRaw >= 130);
    if ($('hudTrackIacv')) $('hudTrackIacv').textContent = Number.isFinite(Number(s.iacv)) ? `${Number(s.iacv).toFixed(0)} %` : '- %';
    if ($('hudTrackBaro')) $('hudTrackBaro').textContent = Number.isFinite(Number(s.baro)) ? `${Math.round(s.baro)} kPa` : '- kPa';

    // Track TFT Right Column
    const o2Val = Number(s.o2Voltage);
    const o2Mix = Number.isFinite(o2Val) && typeof Obd.classifyO2Mixture === 'function' ? Obd.classifyO2Mixture(o2Val) : null;
    if ($('hudO2Volt')) $('hudO2Volt').textContent = Number.isFinite(o2Val) ? `${o2Val.toFixed(3)} V` : '- V';
    if ($('hudO2Mix')) {
      const mixEl = $('hudO2Mix');
      mixEl.className = 'hud-mix-pill' + (o2Mix ? ` ${o2Mix.cssClass}` : '');
      mixEl.textContent = o2Mix ? o2Mix.shortTh : '-';
    }
    if ($('hudO2Needle')) {
      const posPct = Number.isFinite(o2Val) ? Math.max(4, Math.min(96, o2Val * 100)) : 50;
      $('hudO2Needle').style.left = `${posPct.toFixed(1)}%`;
    }

    const dutyVal = Number(s.injectorDuty);
    const dutyHigh = Number.isFinite(dutyVal) && dutyVal >= 80;
    if ($('hudInjDuty')) $('hudInjDuty').textContent = Number.isFinite(dutyVal) ? `${dutyVal.toFixed(1)} %` : '- %';
    if ($('hudInjMs')) $('hudInjMs').textContent = Number.isFinite(Number(s.injectorMs)) ? `${Number(s.injectorMs).toFixed(2)} ms` : '- ms';
    setMeterBar('hudInjDutyBar', dutyVal, 0, 100, dutyHigh ? '#EF4444' : '#34D399');
    if ($('hudCardDuty')) $('hudCardDuty').classList.toggle('hud-card-alert', dutyHigh);

    if ($('hudTiming')) $('hudTiming').textContent = Number.isFinite(Number(s.timing)) ? `${Number(s.timing).toFixed(1)}°` : '-°';
    if ($('hudLoad')) $('hudLoad').textContent = Number.isFinite(Number(s.load)) ? `${Number(s.load).toFixed(0)} %` : '- %';
    setMeterBar('hudLoadBar', Number(s.load), 0, 100);

    if ($('hudStft')) $('hudStft').textContent = Number.isFinite(Number(s.stft)) ? `${Number(s.stft).toFixed(1)} %` : '- %';
    if ($('hudLtft')) $('hudLtft').textContent = Number.isFinite(Number(s.ltft)) ? `${Number(s.ltft).toFixed(1)} %` : '- %';

    const voltVal = Number(s.voltage);
    const voltLow = Number.isFinite(voltVal) && voltVal > 0 && voltVal <= state.thresholds.voltageLow;
    const voltHigh = Number.isFinite(voltVal) && voltVal > 15.0;
    if ($('hudVoltage')) $('hudVoltage').textContent = Number.isFinite(voltVal) ? `${voltVal.toFixed(2)} V` : '- V';
    if ($('hudVoltState')) {
      const vs = $('hudVoltState');
      if (!Number.isFinite(voltVal)) {
        vs.className = 'hud-mix-pill';
        vs.textContent = '-';
      } else if (voltLow || voltHigh) {
        vs.className = 'hud-mix-pill is-bad';
        vs.textContent = voltLow ? 'ไฟต่ำ!' : 'ไฟเกิน!';
      } else {
        vs.className = 'hud-mix-pill mix-stoich';
        vs.textContent = 'ปกติ';
      }
    }
    if ($('hudCardVolt')) $('hudCardVolt').classList.toggle('hud-card-alert', voltLow || voltHigh);

    // Tuner Pro Mode (Full 16 Sensors + Live Waveform)
    if (state.hudMode === 'tuner') {
      if ($('hudTunerRpm')) $('hudTunerRpm').textContent = hasRpm ? Math.round(rpm).toLocaleString() : '-';
      if ($('hudTunerSpeed')) $('hudTunerSpeed').textContent = hasSpd ? `${Math.round(spd)} km/h` : '-';
      if ($('hudTunerGear')) $('hudTunerGear').textContent = gearStr;
      if ($('hudTunerO2')) $('hudTunerO2').textContent = Number.isFinite(o2Val) ? `${o2Val.toFixed(2)}V (${o2Mix ? o2Mix.shortTh : '-'})` : '-';
      if ($('hudTunerDuty')) $('hudTunerDuty').textContent = Number.isFinite(dutyVal) ? `${dutyVal.toFixed(1)}%` : '-';
      if ($('hudTunerPeakRpm')) $('hudTunerPeakRpm').textContent = perf.peaks.maxRpm !== null ? `${Math.round(perf.peaks.maxRpm)}` : '-';

      const isRealHud = state.connMode !== 'disconnected' && state.connMode !== 'demo' && state.supportedFields instanceof Set;
      for (const k of HUD_TUNER_KEYS) {
        const raw = s[k];
        const num = (raw !== undefined && raw !== null) ? Number(raw) : NaN;
        const valEl = $(`ht-val-${k}`);
        const stEl = $(`ht-st-${k}`);
        const mnEl = $(`ht-mn-${k}`);
        const mxEl = $(`ht-mx-${k}`);
        const cardEl = $(`ht-card-${k}`);
        const bounds = getGaugeBounds(k);
        const [nMin, nMax] = getNormalRange(k);
        const isUnsupportedHud = isRealHud && !state.supportedFields.has(k) && !Number.isFinite(num);

        if (valEl) valEl.textContent = Number.isFinite(num) ? formatVal(num, k) : '–';
        if (mnEl && state.tileMinMax[k]) mnEl.textContent = formatVal(state.tileMinMax[k].min, k);
        if (mxEl && state.tileMinMax[k]) mxEl.textContent = formatVal(state.tileMinMax[k].max, k);

        const isBad = Number.isFinite(num) && (num < nMin || num > nMax);
        if (cardEl) {
          cardEl.classList.toggle('hud-card-alert', isBad);
          cardEl.classList.toggle('hud-unsupported', isUnsupportedHud);
        }

        let barCol = PID_COLORS[k] || 'var(--hud-acc)';
        if (isBad) barCol = '#EF4444';
        if (k === 'o2Voltage' && !isBad && o2Mix) {
          barCol = o2Mix.color;
          if (stEl) {
            stEl.textContent = o2Mix.shortTh;
            stEl.style.color = o2Mix.color;
          }
        } else if (stEl) {
          stEl.textContent = Number.isFinite(num) ? (isBad ? 'เตือน' : 'ปกติ') : (isUnsupportedHud ? 'ไม่มีค่า' : '–');
          stEl.style.color = Number.isFinite(num) ? (isBad ? '#EF4444' : '#10B981') : 'var(--hud-mute)';
        }
        setMeterBar(`ht-bar-${k}`, num, bounds.min, bounds.max, barCol);
      }

      const rpmCol = state.hudTheme === 'cyber' ? '#38BDF8' : '#EF4444';
      if ($('hudWaveRpmDot')) $('hudWaveRpmDot').style.background = rpmCol;
      if (typeof Charts.drawHudWaveform === 'function') {
        Charts.drawHudWaveform($('hudWaveCanvas'), state.history, {
          maxRpm: tachMaxRpm,
          isDayTheme: state.hudTheme === 'day',
          rpmColor: rpmCol
        });
      }
    }
  }

  function renderChartStatsBar() {
    const bar = $('chartStatsBar');
    if (!bar) return;
    const active = Array.from(state.chartActivePids);
    const slice = state.history.slice(-state.chartWindow);
    if (!active.length || !slice.length) {
      bar.innerHTML = '';
      return;
    }
    bar.innerHTML = active.slice(0, 8).map((pid) => {
      const info = PID_INFO[pid];
      if (!info) return '';
      const vals = slice.map((r) => Number(r[pid])).filter((n) => Number.isFinite(n));
      if (!vals.length) return '';
      const cur = vals[vals.length - 1];
      const min = Math.min(...vals);
      const max = Math.max(...vals);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const col = PID_COLORS[pid] || 'var(--acc)';
      return `
        <div class="chart-stat-pill">
          <div class="chart-stat-head">
            <span class="pid-swatch" style="background:${col};"></span>
            <span>${info.nameTh}</span>
          </div>
          <div class="chart-stat-val">${formatVal(cur, pid)} <small class="muted">${info.unit}</small></div>
          <div class="chart-stat-sub">
            <span>ต่ำ ${formatVal(min, pid)}</span>
            <span>เฉลี่ย ${formatVal(avg, pid)}</span>
            <span>สูง ${formatVal(max, pid)}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderLiveChart() {
    const wrap = $('liveChartWrap');
    if (wrap) {
      const activeCount = Math.max(1, state.chartActivePids.size);
      wrap.style.height = state.chartMode === 'split'
        ? `${Math.min(620, Math.max(360, activeCount * 96))}px`
        : '420px';
    }
    Charts.drawLiveLineChart(
      $('liveLineCanvas'),
      state.history,
      Array.from(state.chartActivePids),
      PID_COLORS,
      PID_INFO,
      {
        mode: state.chartMode,
        windowSize: state.chartWindow,
        hoverX: state.chartHoverX,
        boundsMap: { rpm: getGaugeBounds('rpm') }
      }
    );
    renderChartStatsBar();
  }

  // ---------- DTC Management ----------
  function renderLiveDtcList() {
    const listEl = $('liveDtcList');
    const dashListEl = $('dashDtcList');
    const dashMilEl = $('dashMilStatus');

    if (state.connMode === 'disconnected') {
      $('liveDtcCount').textContent = '-';
      listEl.innerHTML = '<div style="color:var(--muted); padding:8px 0;">ยังไม่ได้เชื่อมต่อสายจูน — กรุณาเชื่อมต่อสาย FTDI, ELM327 หรือ J2534 ก่อนอ่านโค้ดปัญหาจริง</div>';
      if (dashMilEl) {
        dashMilEl.textContent = '–';
        dashMilEl.style.color = 'var(--mute)';
      }
      if (dashListEl) {
        dashListEl.innerHTML = '<div class="muted">รอเชื่อมต่อสายวินิจฉัย หรือเปิด “ข้อมูลจำลอง” เพื่อดูตัวอย่าง</div>';
      }
      return;
    }

    const activeSet = new Set((state.liveDtcsDetailed && state.liveDtcsDetailed.active) || []);
    const storedSet = new Set((state.liveDtcsDetailed && state.liveDtcsDetailed.stored) || []);
    const dtcs = state.liveDtcs;
    $('liveDtcCount').textContent = `${dtcs.length} โค้ด`;

    if (dashMilEl) {
      dashMilEl.textContent = dtcs.length > 0 ? 'ติด' : 'ดับ';
      dashMilEl.style.color = dtcs.length > 0 ? 'var(--bad)' : 'var(--ok)';
    }

    if (dtcs.length === 0) {
      listEl.innerHTML = '<div style="color:var(--green); padding:8px 0;">ไม่พบโค้ดปัญหา (No DTCs Stored)</div>';
      if (dashListEl) dashListEl.innerHTML = '<div class="ok">ไม่พบรหัสปัญหา</div>';
      return;
    }

    const renderKindBadge = (code) => {
      const badges = [];
      if (activeSet.has(code)) badges.push('<span class="dtc-kind-badge active">ปัจจุบัน (Active)</span>');
      if (storedSet.has(code)) badges.push('<span class="dtc-kind-badge stored">ประวัติค้างกล่อง (Stored)</span>');
      return badges.join('');
    };

    listEl.innerHTML = dtcs.map((code) => {
      const info = lookupDtc(code);
      return `
        <div style="padding:11px 0; border-bottom:1px solid var(--border);">
          <div>${renderKindBadge(info.code)}<strong class="mono" style="color:var(--amber); font-size:15px;">${escapeHtmlSafe(info.code)}</strong> — <strong>${escapeHtmlSafe(info.title)}</strong></div>
          <div style="font-size:12.5px; color:var(--muted); margin-top:4px;">สาเหตุที่เป็นไปได้: ${escapeHtmlSafe(info.cause)}</div>
          <div style="font-size:12.5px; color:var(--cyan); margin-top:3px;">คำแนะนำเบื้องต้น: ${escapeHtmlSafe(info.advice)}</div>
        </div>
      `;
    }).join('');

    if (dashListEl) {
      dashListEl.innerHTML = dtcs.map((code) => {
        const info = lookupDtc(code);
        return `
          <div class="dtc-box">
            ${renderKindBadge(info.code)}<b>${escapeHtmlSafe(info.code)}</b> — ${escapeHtmlSafe(info.title)}<br>
            <span style="color:var(--mute)">สาเหตุ: ${escapeHtmlSafe(info.cause)} | แนะนำ: ${escapeHtmlSafe(info.advice)}</span>
          </div>
        `;
      }).join('');
    }
  }

  // ---------- Hardware Transports & Real Mode 09 Query ----------
  const SAVED_SERIAL_KEY = 'pnd_saved_serial_port_v1';
  let autoReconnectTimer = null;

  function getSavedSerialMeta() {
    try {
      const parsed = JSON.parse(localStorage.getItem(SAVED_SERIAL_KEY) || 'null');
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function saveSerialMeta(port) {
    try {
      const info = (port && typeof port.getInfo === 'function') ? port.getInfo() : {};
      localStorage.setItem(SAVED_SERIAL_KEY, JSON.stringify({
        usbVendorId: info.usbVendorId || 0,
        usbProductId: info.usbProductId || 0,
        obdProtocol: state.obdProtocol || 'obd2-auto',
        serialMode: state.serialMode || '',
        savedAt: Date.now()
      }));
    } catch (_) {}
  }

  function getSignalRateHz() {
    const arr = Array.isArray(state.sampleTimestamps) ? state.sampleTimestamps : [];
    const cutoff = Date.now() - 3000;
    while (arr.length && arr[0] < cutoff) arr.shift();
    if (!arr.length) return 0;
    return Math.round((arr.length / 3) * 10) / 10;
  }

  function updateSignalRateBadge() {
    const rateEl = $('connRateBadge');
    if (!rateEl) return;
    const isReal = state.connMode !== 'disconnected' && state.connMode !== 'demo';
    if (!isReal) {
      rateEl.textContent = '';
      rateEl.classList.add('hidden');
      return;
    }
    const hz = getSignalRateHz();
    if (hz > 0) {
      rateEl.textContent = `${hz.toFixed(1)} Hz`;
      rateEl.classList.remove('hidden');
    } else {
      rateEl.textContent = '0 Hz';
      rateEl.classList.remove('hidden');
    }
  }

  function refreshTopbarIdentityLabel() {
    if (state.connMode === 'disconnected' || state.connMode === 'demo') return;
    const meta = state.ftdiLiveMeta || {};
    const dec = meta.ecuIdDecoded || {};
    const lkp = meta.ecuLookup || {};
    if (lkp.known) {
      const code = lkp.partNumber || lkp.ecuCode || '';
      const shortModel = String(lkp.model || '').replace(/^Honda\s+/i, '');
      const lbl = shortModel && code ? `${shortModel} • ${code}` : (shortModel || code);
      if (lbl && $('connStatusText')) $('connStatusText').textContent = lbl;
    } else if (dec.valid && dec.ecmidHex) {
      if ($('connStatusText')) $('connStatusText').textContent = `ECMID ${dec.ecmidHex}`;
    }
  }

  function setConnStatus(mode, text, dotCls) {
    state.connMode = mode;
    $('connStatusText').textContent = text;
    const isActive = dotCls === 'live' || dotCls === 'sim';
    const dotClass = isActive ? ' live' : (dotCls === 'warn' ? ' warn' : (dotCls === 'bad' ? ' bad' : ''));
    $('connStatusDot').className = 'd' + dotClass;
    const pill = $('connStatusPill');
    if (pill) {
      pill.classList.toggle('is-live', isActive);
      pill.classList.toggle('is-warn', dotCls === 'warn');
      pill.classList.toggle('is-bad', dotCls === 'bad');
    }
    const qBtn = $('quickConnectBtn');
    if (qBtn) {
      const isReal = mode !== 'disconnected' && mode !== 'demo';
      if (isReal) {
        qBtn.textContent = 'ตัดการเชื่อมต่อ';
        qBtn.classList.remove('p');
        qBtn.title = 'ตัดการเชื่อมต่อสายจูนทั้งหมด';
      } else if (state.autoReconnectWanted) {
        qBtn.textContent = 'ยกเลิกต่ออัตโนมัติ';
        qBtn.classList.remove('p');
        qBtn.title = 'หยุดรอการต่อสายอัตโนมัติ';
      } else {
        qBtn.textContent = 'เชื่อมต่อสาย';
        qBtn.classList.add('p');
        qBtn.title = 'เชื่อมสายทีเดียวใช้ได้ทั้งเว็บ (ค่าสด • DTC • Live Trace • ดูดไฟล์)';
      }
    }
    if (mode === 'disconnected') {
      state.sampleTimestamps = [];
    }
    updateSignalRateBadge();
    $('scenarioPills').classList.toggle('hidden', mode !== 'demo');
    if ($('disconnectedHintBanner')) {
      $('disconnectedHintBanner').classList.toggle('hidden', mode !== 'disconnected');
    }
    if ($('quickSimCheckbox')) {
      $('quickSimCheckbox').checked = mode === 'demo';
    }
    $('toggleLiveStreamBtn').disabled = mode === 'disconnected';
    renderVehicleIdentity();
    if (typeof syncWakeLock === 'function') syncWakeLock();
    try {
      const isReal = mode !== 'disconnected' && mode !== 'demo';
      window.dispatchEvent(new CustomEvent('ecu:conn', {
        detail: {
          connected: isReal,
          isAdminSim: mode === 'demo' && Boolean(window.__PND_IS_ADMIN__),
          mode,
          serialMode: state.serialMode || null,
          statusText: text,
          dotCls: dotCls || ''
        }
      }));
    } catch (_) {}
    updateAdminSimLiveButtonsUI();
    if (typeof sendClientPresenceNow === 'function') sendClientPresenceNow();
  }

  function updateAdminSimLiveButtonsUI() {
    const isDemo = state.connMode === 'demo' && Boolean(window.__PND_IS_ADMIN__);
    const topBtn = $('topbarAdminSimLiveBtn');
    const setBtn = $('useDemoModeBtn');
    const meBtn = $('meAdminSimLiveBtn');
    if (topBtn) {
      topBtn.classList.toggle('is-active', isDemo);
      topBtn.textContent = isDemo ? '⏹ หยุดจำลองค่าสด' : '🧪 จำลองค่าสด';
    }
    if (setBtn) {
      setBtn.classList.toggle('is-active', isDemo);
      setBtn.textContent = isDemo ? '⏹ หยุดโหมดจำลองค่าสด (Admin)' : '🧪 เปิดโหมดจำลองค่าสด (Admin)';
    }
    if (meBtn) {
      meBtn.classList.toggle('is-active', isDemo);
      meBtn.textContent = isDemo ? '⏹ หยุดจำลองค่าสด' : '🧪 จำลองค่าสด';
    }
  }

  async function enableDemoMode() {
    if (!window.__PND_IS_ADMIN__) {
      showToast('โหมดจำลองเปิดใช้งานได้เฉพาะผู้ดูแลระบบ (Admin) เท่านั้น');
      return;
    }
    if (state.connMode === 'demo') {
      await disconnectHardware(true);
      updateAdminSimLiveButtonsUI();
      showToast('ปิดโหมดจำลองค่าสด (Admin) แล้ว');
      return;
    }
    await disconnectHardware(false);
    simulator.setVehicleType('motorcycle');
    state.connMode = 'demo';
    state.liveRunning = true;
    state.supportedFields = null;
    setConnStatus('demo', '🧪 จำลองค่าสด (Admin Test)', 'warn');
    const step0 = Object.assign(simulator.step(), { _isRealHardware: false, _isAdminSim: true });
    applyTelemetrySample(step0);
    updateAdminSimLiveButtonsUI();
    showToast('เปิดโหมดจำลองค่าสด (Admin Test) แล้ว — แสดงเฉพาะผู้ดูแลระบบ');
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function bytesToHex(arr) {
    return Array.from(arr || [], (b) => (b & 0xFF).toString(16).toUpperCase().padStart(2, '0')).join(' ');
  }

  function appendSerialLog(line) {
    const stamp = new Date().toLocaleTimeString('th-TH', { hour12: false });
    state.serialLogLines.push(`[${stamp}] ${line}`);
    if (state.serialLogLines.length > 80) state.serialLogLines.shift();
    const box = $('serialDiagLog');
    if (box) {
      box.textContent = state.serialLogLines.join('\n');
      box.scrollTop = box.scrollHeight;
    }
  }

  function waitForRxCondition(predicate, timeoutMs) {
    return new Promise((resolve) => {
      if (predicate()) return resolve(true);
      let done = false;
      const finish = (matched) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (state.serialRxWaiter === check) state.serialRxWaiter = null;
        resolve(matched);
      };
      const check = () => {
        if (predicate()) finish(true);
      };
      const timer = setTimeout(() => finish(Boolean(predicate())), timeoutMs);
      state.serialRxWaiter = check;
    });
  }

  async function releaseSerialLocksKeepPortOpen() {
    state.serialPumpRunning = false;
    if (state.serialRxWaiter) {
      try { state.serialRxWaiter(); } catch (_) {}
      state.serialRxWaiter = null;
    }
    if (state.serialReader) {
      try { await state.serialReader.cancel(); } catch (_) {}
      try { state.serialReader.releaseLock(); } catch (_) {}
      state.serialReader = null;
    }
    if (state.serialWriter) {
      try { state.serialWriter.releaseLock(); } catch (_) {}
      state.serialWriter = null;
    }
  }

  async function closeSerialPortOnly() {
    await releaseSerialLocksKeepPortOpen();
    if (state.serialPort) {
      try { await state.serialPort.close(); } catch (_) {}
      state.serialPort = null;
    }
  }

  function startSerialReadPump(port) {
    state.serialPort = port;
    state.serialReader = port.readable.getReader();
    state.serialWriter = port.writable.getWriter();
    state.serialPumpRunning = true;
    const dec = new TextDecoder('latin1');

    (async () => {
      try {
        while (state.serialPumpRunning && state.serialReader) {
          const { value, done } = await state.serialReader.read();
          if (done) break;
          if (value && value.length) {
            for (let i = 0; i < value.length; i++) {
              state.serialRxBytes.push(value[i]);
            }
            state.serialRxBuf += dec.decode(value);
            if (state.serialRxWaiter) state.serialRxWaiter();
          }
        }
      } catch (err) {
        if (state.serialPumpRunning) {
          appendSerialLog(`ERR ReadPump: ${err.message}`);
        }
      } finally {
        state.serialPumpRunning = false;
      }
    })();
  }

  async function sendElmSerialCommand(cmd, timeoutMs = 2000, logTxRx = false) {
    if (!state.serialWriter || !state.serialReader) throw new Error('ไม่ได้เชื่อมต่อพอร์ต Serial');
    state.serialRxBuf = '';
    state.serialRxBytes = [];
    const enc = new TextEncoder();
    const cleanCmd = String(cmd).trim();
    await state.serialWriter.write(enc.encode(cleanCmd + '\r'));

    await waitForRxCondition(() => state.serialRxBuf.includes('>'), timeoutMs);
    const out = state.serialRxBuf;
    if (logTxRx || /ERROR|UNABLE|NO DATA|\?/i.test(out) || !out.trim()) {
      const compactRx = out.replace(/[\r\n]+/g, ' ').trim() || '(ไม่มีข้อมูลตอบกลับ)';
      appendSerialLog(`TX "${cleanCmd}" -> RX "${compactRx}"`);
    }
    return out;
  }

  async function sendRawBytesAndRead(txBytes, waitMs = 260, label = 'RAW', logTxRx = true) {
    if (!state.serialWriter || !state.serialReader) throw new Error('ไม่ได้เชื่อมต่อพอร์ต Serial');
    state.serialRxBytes = [];
    state.serialRxBuf = '';
    await state.serialWriter.write(new Uint8Array(txBytes));

    const minAfterEcho = txBytes.length + 5;
    await waitForRxCondition(() => {
      const rx = state.serialRxBytes;
      if (rx.length >= minAfterEcho) {
        for (let i = 0; i < rx.length - 1; i++) {
          if (rx[i] === 0x02 && rx[i + 1] >= 4 && rx.length >= i + rx[i + 1]) {
            return true;
          }
        }
      }
      return false;
    }, waitMs);

    const copy = state.serialRxBytes.slice();
    if (logTxRx) {
      appendSerialLog(`${label} TX [${bytesToHex(txBytes)}] -> RX [${copy.length ? bytesToHex(copy) : 'EMPTY'}]`);
    }
    return copy;
  }

  async function sendRealObdCommand(cmd, timeoutMs = 1000) {
    if (state.connMode === 'elm-serial') {
      return sendElmSerialCommand(cmd, timeoutMs);
    }
    if (state.connMode === 'elm-wifi') {
      const r = await window.ecuAPI.elmWifiCommand(cmd, timeoutMs);
      return r.ok ? r.response : `ERROR: ${r.error || 'NO RESPONSE'}`;
    }
    if (state.connMode === 'elm-ble' && elmBleInstance) {
      return elmBleInstance.sendCommand(cmd, timeoutMs);
    }
    if (state.connMode === 'j2534') {
      const r = await window.ecuAPI.j2534ObdRequest(cmd);
      return r.ok ? r.response : (r.error || 'NO DATA');
    }
    return '';
  }

  function setElmWifiDiagNote(text, tone = '') {
    const el = $('elmWifiDiagNote');
    if (!el) return;
    el.textContent = text;
    el.style.color = tone === 'ok' ? 'var(--ok)' : (tone === 'warn' ? 'var(--amber)' : (tone === 'err' ? 'var(--bad)' : ''));
  }

  let wifiLogLines = [];
  function appendWifiLog(msg, reset = false) {
    if (reset) wifiLogLines = [];
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
    wifiLogLines.push(`[${ts}] ${msg}`);
    if (wifiLogLines.length > 40) wifiLogLines.shift();
    const el = $('wifiDiagLog');
    if (el) {
      el.textContent = wifiLogLines.join('\n');
      el.scrollTop = el.scrollHeight;
    }
  }

  const WIFI_PROFILE_LS_KEY = 'pronaluedon_wifi_profile_v1';
  let wifiAutoReconnectTimer = null;
  let wifiReconnectAttempts = 0;

  function loadSavedWifiProfile() {
    try {
      const raw = localStorage.getItem(WIFI_PROFILE_LS_KEY);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : null;
    } catch (_) {
      return null;
    }
  }

  function saveWifiProfile(patch) {
    try {
      const prev = loadSavedWifiProfile() || {};
      localStorage.setItem(WIFI_PROFILE_LS_KEY, JSON.stringify(Object.assign({}, prev, patch, { updatedAt: Date.now() })));
    } catch (_) {}
  }

  function updateWifiRttBadge(rttMs, label, tone) {
    const el = $('elmWifiRttBadge');
    if (!el) return;
    const msVal = Number(rttMs);
    let cls = 'st-mute';
    if (tone === 'ok') cls = 'st-ok';
    else if (tone === 'warn') cls = 'st-warn';
    else if (tone === 'bad') cls = 'st-bad';
    else if (Number.isFinite(msVal) && msVal > 0) {
      cls = msVal <= 45 ? 'st-ok' : (msVal <= 120 ? 'st-warn' : 'st-bad');
    }
    el.className = `st-pill ${cls} mono`;
    if (label) {
      el.textContent = label;
    } else if (Number.isFinite(msVal) && msVal > 0) {
      el.textContent = `⚡ ${Math.round(msVal)} ms`;
    } else {
      el.textContent = 'Wi-Fi • รอเชื่อมต่อ';
    }
  }

  function cancelWifiAutoReconnect() {
    if (wifiAutoReconnectTimer) {
      clearTimeout(wifiAutoReconnectTimer);
      wifiAutoReconnectTimer = null;
    }
    wifiReconnectAttempts = 0;
  }

  function scheduleWifiAutoReconnect(reasonText) {
    if (!state.wifiAutoReconnectWanted) return;
    if (wifiAutoReconnectTimer) return;
    if (wifiReconnectAttempts >= 5) {
      state.wifiAutoReconnectWanted = false;
      updateWifiRttBadge(0, 'Wi-Fi หลุด', 'bad');
      setElmWifiDiagNote(`❌ Wi-Fi หลุดการเชื่อมต่อ (ลองต่อใหม่ครบ 5 ครั้งแล้ว) — กด "เชื่อมต่อ Wi-Fi" เมื่อพร้อม`, 'err');
      return;
    }
    wifiReconnectAttempts += 1;
    const delayMs = Math.min(6000, 1200 + wifiReconnectAttempts * 900);
    updateWifiRttBadge(0, `ต่อใหม่ #${wifiReconnectAttempts}/5...`, 'warn');
    setElmWifiDiagNote(`🔄 ${reasonText || 'สัญญาณ Wi-Fi สะดุด'} — กำลังต่อใหม่อัตโนมัติครั้งที่ ${wifiReconnectAttempts}/5...`, 'warn');
    appendWifiLog(`AUTO-RECONNECT #${wifiReconnectAttempts}/5 in ${delayMs}ms (${reasonText || 'drop'})`);
    wifiAutoReconnectTimer = setTimeout(async () => {
      wifiAutoReconnectTimer = null;
      if (!state.wifiAutoReconnectWanted) return;
      await connectElmWifi({ isAutoReconnect: true });
    }, delayMs);
  }

  async function probeElmAdapterCapabilities({ isHondaKline = false, savedProtoCmd = '' } = {}) {
    state.elmSupportedPids = null;
    state.elmIsCan = false;
    state.elmMultiPidOk = false;
    state.elmFast1Ok = false;
    state.elmPollRound = 0;
    state.elmSlowCursor = 0;
    state.elmEmptyRounds = 0;
    state.elmNoEcuWarned = false;
    state.wifiConsecErrors = 0;

    const cleanRx = (s) => String(s || '').replace(/[\r\n>]+/g, ' ').trim() || 'EMPTY';
    const ati = cleanRx(await sendRealObdCommand('ATI', 1200));
    const atrv = cleanRx(await sendRealObdCommand('ATRV', 800));
    appendWifiLog(`ATI -> ${ati} | ATRV -> ${atrv}`);

    async function probeHondaKlineOverElm() {
      const kInit = Obd.HONDA_KLINE_INIT_COMMANDS || ['ATSP5', 'ATIB10', 'ATKW0'];
      for (const kc of kInit) {
        if (kc === 'ATZ') continue;
        await sendRealObdCommand(kc, 600);
      }
      const wakeCmds = Obd.HONDA_KLINE_ELM_WAKEUP_COMMANDS || ['FE 04 72 8C', '72 05 00 F0 99'];
      for (const wk of wakeCmds) {
        const wr = cleanRx(await sendRealObdCommand(wk, 900));
        appendWifiLog(`K-LINE TX [${wk}] -> RX [${wr}]`);
      }
      const probeK = await sendRealObdCommand(Obd.HONDA_KLINE_POLL_CMD, 1000);
      appendWifiLog(`K-LINE TX [${Obd.HONDA_KLINE_POLL_CMD}] -> RX [${cleanRx(probeK)}]`);
      return { raw: probeK, parsed: Obd.decodeHondaKlineTable11(probeK) };
    }

    if (isHondaKline) {
      const kRes = await probeHondaKlineOverElm();
      if (kRes.parsed) {
        saveWifiProfile({ lockedProtoCmd: 'honda-kline', obdProtocol: 'honda-kline' });
        setElmWifiDiagNote(`✅ ${ati} • Honda K-Line ตอบกลับปกติ (โหมด Turbo Continuous)`, 'ok');
      } else {
        const msg = `⚠️ ${ati} ไม่สามารถอ่าน Honda K-Line ได้ (RX: ${cleanRx(kRes.raw)}) — หัว ELM327 ทั่วไปไม่สามารถสร้าง Checksum แบบ Honda K-Line ได้ สำหรับรถ Honda K-Line (เช่น PCX 160 โฉมไทย) ต้องใช้สายจูนตรง FTDI/KKL ครับ`;
        setElmWifiDiagNote(msg, 'warn');
        showToast(msg, 'err');
      }
      return;
    }

    // Step 1: Fast-Lock using last known good protocol (< 1s reconnect!) before full hunt
    let sup = null;
    let matchedProtoCmd = '';
    let matchedProtoLabel = '';
    setElmWifiDiagNote(`กำลังค้นหาโปรโตคอล ECU (${ati})...`);

    if (savedProtoCmd && /^ATSP[0-9A-C]$/i.test(savedProtoCmd)) {
      await sendRealObdCommand(savedProtoCmd, 600);
      const fastRaw = await sendRealObdCommand('0100', 1800);
      appendWifiLog(`FAST-LOCK ${savedProtoCmd} -> TX [0100] -> RX [${cleanRx(fastRaw)}]`);
      const fastSup = Obd.parseSupportedPidBitmap(fastRaw, 0x00);
      if (fastSup && fastSup.size > 0) {
        sup = fastSup;
        matchedProtoCmd = savedProtoCmd;
        matchedProtoLabel = `${savedProtoCmd} (Fast-Lock)`;
      }
    }

    // Step 2: Probe 0100 on ATSP0 with generous timeout BEFORE enabling ATST10!
    if (!sup) {
      if (savedProtoCmd) await sendRealObdCommand('ATSP0', 600);
      const raw00 = await sendRealObdCommand('0100', 2400);
      appendWifiLog(`ATSP0 -> TX [0100] -> RX [${cleanRx(raw00)}]`);
      const sup0 = Obd.parseSupportedPidBitmap(raw00, 0x00);
      if (sup0 && sup0.size > 0) {
        sup = sup0;
        matchedProtoCmd = 'ATSP0';
      }
    }

    // Step 3: If ATSP0 failed, actively hunt Euro 5 CAN 11-bit/29-bit & KWP2000/ISO9141 protocols
    if (!sup) {
      const huntList = Obd.ELM_PROTOCOL_HUNT_LIST || [
        { cmd: 'ATSP6', label: 'CAN 11-bit 500k' },
        { cmd: 'ATSP7', label: 'CAN 29-bit 500k' },
        { cmd: 'ATSP5', label: 'KWP Fast Init' },
        { cmd: 'ATSP4', label: 'KWP 5-Baud' },
        { cmd: 'ATSP3', label: 'ISO 9141-2' }
      ];
      for (const h of huntList) {
        if (h.cmd === savedProtoCmd) continue;
        await sendRealObdCommand(h.cmd, 650);
        const hRaw = await sendRealObdCommand('0100', 2000);
        appendWifiLog(`${h.cmd} (${h.label}) -> TX [0100] -> RX [${cleanRx(hRaw)}]`);
        const hSup = Obd.parseSupportedPidBitmap(hRaw, 0x00);
        if (hSup && hSup.size > 0) {
          sup = hSup;
          matchedProtoCmd = h.cmd;
          matchedProtoLabel = h.label;
          break;
        }
      }
    }

    if (sup && sup.size > 0) {
      const atdpNow = cleanRx(await sendRealObdCommand('ATDP', 750));
      state.elmIsCan = /CAN|15765/i.test(atdpNow) || /CAN/i.test(matchedProtoLabel);

      // Apply protocol-appropriate timing boost (CAN = ATST10 / 64ms, KWP/ISO9141 = ATST19 / 100ms)
      const boostSeq = state.elmIsCan
        ? (Obd.ELM_TURBO_BOOST_COMMANDS || ['ATAT2', 'ATST10'])
        : (Obd.ELM_TURBO_BOOST_KLINE_COMMANDS || ['ATAT2', 'ATST19']);
      for (const bc of boostSeq) {
        await sendRealObdCommand(bc, 500);
      }

      if (sup.has('0120')) {
        const raw20 = await sendRealObdCommand('0120', 900);
        const sup20 = Obd.parseSupportedPidBitmap(raw20, 0x20);
        if (sup20) sup20.forEach((p) => sup.add(p));
      }
      state.elmSupportedPids = sup;

      // Self-test Fast-1 suffix (e.g. "010C1") ONCE so cheap blue ELM327 v1.5 clones never break!
      const testPid = sup.has('010C') ? '010C' : (sup.has('0105') ? '0105' : null);
      if (testPid) {
        const f1Cmd = Obd.formatFastElmCmd(testPid, true);
        const f1Raw = await sendRealObdCommand(f1Cmd, 650);
        const f1Dec = Obd.decodePidResponse(testPid, f1Raw);
        state.elmFast1Ok = Boolean(f1Dec);
        appendWifiLog(`FAST-1 TEST [${f1Cmd}] -> ${state.elmFast1Ok ? 'OK (เปิดโหมดตอบไว 1 เฟรม)' : `SKIP (${cleanRx(f1Raw)})`}`);
      }

      appendWifiLog(`LOCKED: ${atdpNow} | PIDs=${sup.size} | CAN=${state.elmIsCan} | Fast1=${state.elmFast1Ok}`);

      // Test CAN Multi-PID batching once (up to 4 fast PIDs in a single CAN frame!)
      const fastPool = (Obd.MOTO_RACE_PIDS || Obd.MOTO_FAST_PIDS || [])
        .map((p) => p.cmd)
        .filter((c) => sup.has(c));
      if (state.elmIsCan && fastPool.length >= 2) {
        const batchCmd = Obd.buildMultiPidCmd(fastPool.slice(0, 4), state.elmFast1Ok);
        const batchRaw = await sendRealObdCommand(batchCmd, 700);
        appendWifiLog(`MULTI-PID TEST [${batchCmd}] -> RX [${cleanRx(batchRaw)}]`);
        const batchDec = Obd.decodeMultiPidResponse(batchRaw, fastPool.slice(0, 4));
        if (batchDec && batchDec.count >= 2) {
          state.elmMultiPidOk = true;
        }
      }

      if (matchedProtoCmd) {
        saveWifiProfile({
          lockedProtoCmd: matchedProtoCmd,
          fast1Ok: state.elmFast1Ok,
          multiPidOk: state.elmMultiPidOk
        });
      }

      const modeTag = state.elmMultiPidOk
        ? 'CAN Multi-PID (เร็วสูงสุด)'
        : (state.elmFast1Ok ? 'Native Batch + Fast-1' : 'Native Batch (v1.5 Compatible)');
      setElmWifiDiagNote(`✅ ${ati} • ${matchedProtoLabel || atdpNow} • รองรับ ${sup.size} PIDs • ${modeTag}`, 'ok');
    } else {
      // Step 4: Auto-probe Honda 4-pin/6-pin K-Line over ELM327 before giving up!
      appendWifiLog('OBD-II Mode 01 ไม่ตอบ — กำลังลองปลุก Honda K-Line 4/6 พินอัตโนมัติ...');
      const kRes = await probeHondaKlineOverElm();
      if (kRes.parsed) {
        state.obdProtocol = 'honda-kline';
        saveWifiProfile({ lockedProtoCmd: 'honda-kline', obdProtocol: 'honda-kline' });
        setElmWifiDiagNote(`✅ ${ati} • ตรวจพบและปลุก Honda K-Line สำเร็จอัตโนมัติ!`, 'ok');
        return;
      }
      appendWifiLog('RESULT: กล่องรถไม่ตอบทั้ง OBD-II (ATSP0/6/7/5/4/3) และ Honda K-Line');
      setElmWifiDiagNote(
        `⚠️ ${ati} ลองครบทั้ง CAN 11/29-bit, KWP และ Honda K-Line แล้วแต่กล่องไม่ตอบ — ตรวจสวิตช์กุญแจ ON / ปลั๊ก 6 พิน Euro 5 (หรือใช้สาย FTDI K-Line สำหรับรถ Honda K-Line ไทย)`,
        'warn'
      );
    }
  }

  async function readRealVehicleIdentity() {
    if (state.connMode === 'disconnected' || state.connMode === 'demo') return;

    const rawLogs = [];
    let adapterStr = '';
    let protoStr = '';

    if (state.connMode === 'ftdi-live') {
      if (window.ecuAPI && typeof window.ecuAPI.ftdiLiveRescan === 'function') {
        const res = await window.ecuAPI.ftdiLiveRescan();
        if (res && res.ok) {
          state.klineTableSnapshots = res.rawTableSnapshots || {};
          state.klineSwitches = res.switches || null;
          state.klineOutputs = res.outputs || null;
          if (Array.isArray(res.supportedFields)) {
            state.supportedFields = new Set(res.supportedFields);
          }
          if (res.dtcs) {
            state.liveDtcs = res.dtcs.combined || [];
            state.liveDtcsDetailed = { active: res.dtcs.active || [], stored: res.dtcs.stored || [] };
            renderLiveDtcList();
          }
          applyHondaEcuIdentity(res.ecuIdDecoded, res.ecuLookup, {
            protocolLabel: `FTDI D2XX (${res.primaryTable || 'K-Line'})`,
            supportedTables: res.supportedTables || [],
            rawHexLog: (res.scanLog || []).join('\n')
          });
          if (res.initialSample) applyTelemetrySample(res.initialSample);
        }
      }
      return;
    }

    if (state.connMode === 'elm-serial' && state.serialMode === 'honda-kline-raw') {
      adapterStr = `Honda K-Line Direct (${state.serialBaud || 10400} baud)`;
      protoStr = `Honda PGM-FI 4-Pin K-Line (${state.hondaActiveTable})`;
      const ecuIdBytes = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES.ECU_ID, 250, 'ECU_ID', true);
      const decodedId = window.HondaEcuDb
        ? window.HondaEcuDb.decodeHondaEcuIdFrame(ecuIdBytes)
        : Obd.decodeHondaKlineEcuId(ecuIdBytes);
      let lkp = { known: false };
      if (decodedId.valid && window.HondaEcuDb) {
        if (window.ecuAPI && typeof window.ecuAPI.ecuDbList === 'function') {
          try {
            const dbRes = await window.ecuAPI.ecuDbList();
            if (dbRes && dbRes.ok) state.customEcuDb = dbRes.customDb || {};
          } catch (_) {}
        }
        lkp = window.HondaEcuDb.lookupEcmid(decodedId.ecmidCompact, state.customEcuDb || {});
      }
      state.klineTableSnapshots.ECU_ID = {
        table: 'ECU_ID',
        status: decodedId.valid ? 'ok' : (decodedId.checksumOk === false ? 'bad_checksum' : 'no_data'),
        checksumOk: Boolean(decodedId.checksumOk),
        length: ecuIdBytes.length,
        rawHex: bytesToHex(ecuIdBytes),
        note: decodedId.valid ? `ECMID ${decodedId.ecmidHex}` : ''
      };
      rawLogs.push(`[K-Line ${state.hondaActiveTable}]`, `[ECU_ID RX] ${bytesToHex(ecuIdBytes) || 'EMPTY'}`);
      if (state.serialLogLines.length) {
        rawLogs.push(...state.serialLogLines.slice(-12));
      }
      applyHondaEcuIdentity(decodedId, lkp, {
        protocolLabel: `${adapterStr} — ${protoStr}`,
        supportedTables: [state.hondaActiveTable, ...(decodedId.valid ? ['ECU_ID'] : [])],
        rawHexLog: rawLogs.join('\n')
      });
      return;
    }

    if (state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'elm-ble') {
      const ati = (await sendRealObdCommand('ATI')).replace(/[\r\n>]/g, ' ').trim();
      const atdp = (await sendRealObdCommand('ATDP')).replace(/[\r\n>]/g, ' ').trim();
      adapterStr = ati || 'ELM327';
      protoStr = atdp || 'OBD-II Auto';
      rawLogs.push(`[ATI] ${ati || '-'}`, `[ATDP] ${atdp || '-'}`);
    } else if (state.connMode === 'j2534' && state.j2534Info) {
      adapterStr = state.j2534Info.driverName || 'J2534';
      const fw = state.j2534Info.firmwareVersion ? `FW ${state.j2534Info.firmwareVersion}` : '';
      protoStr = [state.j2534Info.protocol, fw].filter(Boolean).join(' • ');
      rawLogs.push(`[J2534] ${adapterStr} | ${protoStr} | DLL ${state.j2534Info.dllVersion || '-'}`);
    }

    const rawVin = await sendRealObdCommand('0902');
    const rawCal = await sendRealObdCommand('0904');
    const rawCvn = await sendRealObdCommand('0906');
    const rawName = await sendRealObdCommand('090A');

    rawLogs.push(
      `[0902 VIN] ${String(rawVin || '').replace(/[\r\n>]+/g, ' ').trim() || 'NO DATA'}`,
      `[0904 CAL ID] ${String(rawCal || '').replace(/[\r\n>]+/g, ' ').trim() || 'NO DATA'}`,
      `[0906 CVN] ${String(rawCvn || '').replace(/[\r\n>]+/g, ' ').trim() || 'NO DATA'}`,
      `[090A ECU NAME] ${String(rawName || '').replace(/[\r\n>]+/g, ' ').trim() || 'NO DATA'}`
    );

    const vin = Obd.decodeVinResponse(rawVin);
    const vinInfo = vin ? Obd.decodeVinInfo(vin) : { valid: false };
    const calIds = Obd.decodeCalIdResponse(rawCal);
    const cvns = Obd.decodeCvnResponse(rawCvn);
    const ecuName = Obd.decodeEcuNameResponse(rawName);

    let makeSummary = 'กล่อง ECU ไม่ส่งเลข VIN (Mode 09 02)';
    if (vinInfo.valid) {
      const parts = [
        vinInfo.make || `ไม่ทราบรหัสผู้ผลิต (WMI: ${vinInfo.wmi})`,
        vinInfo.modelYear ? `ปี ${vinInfo.modelYear}` : null,
        vinInfo.country ? `ผลิต: ${vinInfo.country}` : null
      ].filter(Boolean);
      makeSummary = parts.join(' • ');
    }

    state.vehicleId = {
      makeSummary,
      vin: vin || 'ECU ไม่ส่งค่า (NO DATA)',
      calId: calIds.length ? calIds.join(' / ') : 'ECU ไม่ส่งค่า (NO DATA)',
      cvn: cvns.length ? cvns.join(' / ') : 'ECU ไม่ส่งค่า (NO DATA)',
      ecuName: ecuName || 'ECU ไม่ส่งค่า (NO DATA)',
      protocol: `${adapterStr} — ${protoStr}`,
      rawLog: rawLogs.join('\n')
    };
    renderVehicleIdentity();

    if (vinInfo.valid && state.garage.vehicles.length) {
      const matched = state.garage.vehicles.find((v) => v.vin && v.vin.toUpperCase() === vinInfo.vin);
      if (matched && state.garage.activeVehicleId !== matched.id) {
        state.garage.activeVehicleId = matched.id;
        await saveGarageData();
        showToast(`เลือกโปรไฟล์รถ "${matched.name}" จาก My Garage อัตโนมัติตามเลข VIN`);
      }
    }
  }

  async function disconnectHardware(resetToDisconnected = false, { keepAutoReconnect = false } = {}) {
    if (!keepAutoReconnect) {
      state.autoReconnectWanted = false;
      state.wifiAutoReconnectWanted = false;
      cancelWifiAutoReconnect();
      updateWifiRttBadge(0);
      if (autoReconnectTimer) {
        clearTimeout(autoReconnectTimer);
        autoReconnectTimer = null;
      }
    }
    stopHardwarePollLoop();
    state.elmSupportedPids = null;
    state.elmIsCan = false;
    state.elmMultiPidOk = false;
    state.elmFast1Ok = false;
    state.elmPollRound = 0;
    state.elmSlowCursor = 0;
    state.elmEmptyRounds = 0;
    state.elmNoEcuWarned = false;
    if (window.ecuAPI && typeof window.ecuAPI.ftdiLiveStop === 'function') {
      try { await window.ecuAPI.ftdiLiveStop(); } catch (_) {}
    }
    await closeSerialPortOnly();
    state.serialMode = null;
    state.serialBaud = null;
    state.j2534Info = null;
    state.supportedFields = null;
    state.klineSwitches = null;
    state.klineOutputs = null;
    state.klineTableSnapshots = {};
    state.ftdiLiveMeta = null;
    state.liveDtcsDetailed = { active: [], stored: [] };
    updateFtdiLiveButtonsUI(false);
    updateBleButtonsUI(false);
    if (elmBleInstance) {
      try { await elmBleInstance.disconnect(); } catch (_) {}
    }
    try { await window.ecuAPI.elmWifiDisconnect(); } catch (_) {}
    try { await window.ecuAPI.j2534Disconnect(); } catch (_) {}

    if (resetToDisconnected) {
      setConnStatus('disconnected', 'ยังไม่เชื่อมต่อสายจูน', '');
      clearTelemetryDisplay();
      resetVehicleIdentity('ยังไม่เชื่อมต่อ');
      renderLiveDtcList();
      applySupportedFieldsVisibility();
      renderSportHud();
    }
  }

  function updateFtdiLiveButtonsUI(isConnected, statusMeta) {
    const connBtn = $('connectFtdiLiveBtn');
    const discBtn = $('disconnectFtdiLiveBtn');
    const badge = $('liveFtdiModeBadge');
    const meta = $('liveFtdiStatusMeta');
    if (connBtn) connBtn.classList.toggle('hidden', isConnected);
    if (discBtn) discBtn.classList.toggle('hidden', !isConnected);
    if (badge) badge.textContent = isConnected ? 'LIVE D2XX' : 'READY';
    if (meta && statusMeta) meta.textContent = statusMeta;
  }

  async function scanLiveFtdiDevices() {
    const sel = $('liveFtdiDeviceSelect');
    const meta = $('liveFtdiStatusMeta');
    if (!sel || !window.ecuAPI || typeof window.ecuAPI.ftdiDiscover !== 'function') return;
    const res = await window.ecuAPI.ftdiDiscover();
    if (!res || !res.dllLoaded) {
      sel.innerHTML = '<option value="0">ไม่พบไดรเวอร์ ftd2xx.dll บนเครื่อง</option>';
      if (meta && res && res.error) meta.textContent = res.error;
      return;
    }
    const devs = res.devices || [];
    if (!devs.length) {
      sel.innerHTML = '<option value="0">ไม่พบสาย FTDI USB เสียบอยู่ — เสียบสายแล้วกด สแกนหาสาย FTDI</option>';
      return;
    }
    sel.innerHTML = devs.map((d) => (
      `<option value="${d.index}">[Index ${d.index}] ${escapeHtmlSafe(d.description)} • S/N: ${escapeHtmlSafe(d.serialNumber)}${d.inUse ? ' (กำลังใช้งาน)' : ''}</option>`
    )).join('');
  }

  async function connectFtdiLive() {
    if (!window.ecuAPI || !window.ecuAPI.isDesktop || typeof window.ecuAPI.ftdiLiveStart !== 'function') {
      showToast('การต่อสาย FTDI D2XX โดยตรงใช้งานได้ในโปรแกรม Desktop (.exe)', 'warn');
      return;
    }
    const btn = $('connectFtdiLiveBtn');
    const sel = $('liveFtdiDeviceSelect');
    const deviceIndex = sel ? (Number(sel.value) || 0) : 0;
    if (btn) btn.disabled = true;

    try {
      await disconnectHardware(false);
      updateFtdiLiveButtonsUI(false, 'กำลังปลุกกล่อง Fast-Init และสแกนตาราง K-Line อัตโนมัติ...');
      const res = await window.ecuAPI.ftdiLiveStart({ deviceIndex });
      if (!res || !res.ok) {
        updateFtdiLiveButtonsUI(false, (res && res.error) || 'เชื่อมต่อสาย FTDI ไม่สำเร็จ');
        if (res && res.rawTableSnapshots) {
          state.klineTableSnapshots = res.rawTableSnapshots;
          renderKlineTableInspector();
        }
        showToast((res && res.error) || 'เชื่อมต่อสาย FTDI ไม่สำเร็จ', 'err');
        return;
      }

      state.klineTableSnapshots = res.rawTableSnapshots || {};
      state.klineSwitches = res.switches || null;
      state.klineOutputs = res.outputs || null;
      state.supportedFields = new Set(res.supportedFields || []);

      if (res.dtcs) {
        state.liveDtcs = res.dtcs.combined || [];
        state.liveDtcsDetailed = { active: res.dtcs.active || [], stored: res.dtcs.stored || [] };
        renderLiveDtcList();
      }

      const lkp = res.ecuLookup || { known: false };
      const dec = res.ecuIdDecoded || { valid: false };
      const badgeLabel = lkp.known
        ? `FTDI • ${lkp.ecuCode || lkp.partNumber} (${res.primaryTable || 'K-Line'})`
        : (dec.valid ? `FTDI • ${dec.ecmidHex}` : `FTDI (${res.primaryTable || 'K-Line'})`);

      setConnStatus('ftdi-live', badgeLabel, 'live');
      state.ftdiLiveMeta = {
        ecuIdDecoded: dec,
        ecuLookup: lkp,
        supportedTables: res.supportedTables || [],
        stats: { rxOkCount: res.initialSample ? 1 : 0, badChecksumCount: 0, hz: 0 }
      };

      applyHondaEcuIdentity(dec, lkp, {
        protocolLabel: `FTDI D2XX (${res.deviceName}) — ${res.primaryTable || 'K-Line'}`,
        supportedTables: res.supportedTables || [],
        rawHexLog: (res.scanLog || []).join('\n')
      });

      if (res.initialSample) {
        applyTelemetrySample(res.initialSample);
      } else {
        applySupportedFieldsVisibility();
      }

      updateFtdiLiveButtonsUI(
        true,
        `เชื่อมต่อ ${res.deviceName} สำเร็จ • ตารางหลัก: ${res.primaryTable || '-'} • รองรับ ${(res.supportedTables || []).join(', ')}`
      );
      showToast(
        lkp.known
          ? `เชื่อมต่อ FTDI สำเร็จ: ${lkp.model} (${lkp.partNumber})`
          : `เชื่อมต่อ FTDI สำเร็จ (${(res.supportedTables || []).join(', ')})`,
        lkp.known ? 'info' : 'warn'
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function probeElmBaud(port, bauds) {
    for (const baud of bauds) {
      await closeSerialPortOnly();
      appendSerialLog(`กำลังทดสอบ ELM327 ที่ ${baud} baud...`);
      try {
        await port.open({ baudRate: baud, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
        startSerialReadPump(port);
        await sleep(100);
        let resp = await sendElmSerialCommand('ATI', 650, true);
        if (!resp.trim() || !/ELM|STN|OBD|VGATE|>|\?|OK/i.test(resp)) {
          resp = await sendElmSerialCommand('ATZ', 1200, true);
        }
        if (/ELM|STN|OBD|VGATE|>|\?|OK/i.test(resp)) {
          appendSerialLog(`พบหัว ELM327/OBD2 ที่ ${baud} baud!`);
          return { ok: true, baud, ati: resp.replace(/[\r\n>]/g, ' ').trim() };
        }
      } catch (err) {
        appendSerialLog(`เปิดพอร์ต ${baud} baud ไม่สำเร็จ: ${err.message}`);
      }
      await closeSerialPortOnly();
    }
    return { ok: false };
  }

  async function tryInitHondaKlineRaw(port) {
    await closeSerialPortOnly();
    appendSerialLog('กำลังทดสอบสายจูนตรง Honda 4-Pin K-Line (10400 baud)...');
    try {
      await port.open({ baudRate: 10400, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
      startSerialReadPump(port);
      try {
        await port.setSignals({ break: true });
        await sleep(70);
        await port.setSignals({ break: false });
        await sleep(120);
        appendSerialLog('ส่งสัญญาณ Fast-Init (70ms LOW / 120ms HIGH) แล้ว');
      } catch (sigErr) {
        appendSerialLog(`หมายเหตุ Break Signal: ${sigErr.message} (ข้ามไปส่ง Wakeup Hex)`);
        await sleep(150);
      }

      const wakeRx = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES.WAKEUP, 180, 'WAKEUP', true);
      const initRx = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES.INIT, 280, 'INIT', true);

      const tables = ['TABLE_11', 'TABLE_17', 'TABLE_10'];
      for (const tbl of tables) {
        const rx = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES[tbl], 320, tbl, true);
        const decoded = Obd.decodeHondaKlineTable11(rx);
        if (decoded) {
          state.hondaActiveTable = tbl;
          state.serialMode = 'honda-kline-raw';
          state.serialBaud = 10400;
          appendSerialLog(`อ่านตารางข้อมูล ${tbl} จากกล่อง Honda สำเร็จ! RPM=${decoded.rpm}, TPS=${decoded.throttle}%`);
          return { ok: true, table: tbl, firstSample: Object.assign({ timestamp: Date.now() }, decoded) };
        }
      }
      const anyBytes = wakeRx.length > Obd.HONDA_KLINE_FRAMES.WAKEUP.length || initRx.length > Obd.HONDA_KLINE_FRAMES.INIT.length;
      return { ok: false, anyBytes };
    } catch (err) {
      appendSerialLog(`Honda K-Line Error: ${err.message}`);
      return { ok: false, anyBytes: false, error: err.message };
    }
  }

  async function connectElmSerial({ preselectedPort = null, silent = false } = {}) {
    if (state.pollingBusy || state.exclusiveSerialBusy) return false;
    state.pollingBusy = true;
    try {
      if (!('serial' in navigator)) {
        if (!silent) showToast('เบราว์เซอร์นี้ไม่รองรับการเชื่อมต่อสาย USB (กรุณาเปิดด้วย Google Chrome หรือ Microsoft Edge)', 'warn');
        return false;
      }
      await disconnectHardware(false, { keepAutoReconnect: true });
      const savedMeta = getSavedSerialMeta();
      state.obdProtocol = $('obdProtocolSelect') ? $('obdProtocolSelect').value : ((savedMeta && savedMeta.obdProtocol) || 'obd2-auto');
      const baudPref = $('serialBaudSelect') ? $('serialBaudSelect').value : 'auto';
      const chosenCom = $('comPortSelect') ? $('comPortSelect').value : '';
      if (window.ecuAPI && typeof window.ecuAPI.setPreferredSerialPort === 'function') {
        await window.ecuAPI.setPreferredSerialPort(chosenCom || null);
      }

      setConnStatus('disconnected', 'กำลังเชื่อมต่อสายจูน...', 'warn');
      const port = preselectedPort || await navigator.serial.requestPort();
      const info = typeof port.getInfo === 'function' ? port.getInfo() : {};
      appendSerialLog(`เลือกพอร์ตแล้ว (VID=${info.usbVendorId ? '0x' + info.usbVendorId.toString(16) : '-'}, PID=${info.usbProductId ? '0x' + info.usbProductId.toString(16) : '-'})`);

      if (state.obdProtocol === 'honda-kline-raw') {
        const res = await tryInitHondaKlineRaw(port);
        saveSerialMeta(port);
        state.autoReconnectWanted = true;
        if (!res.ok) {
          setConnStatus('elm-serial', 'จับคู่สาย K-Line แล้ว (รอ ECU)', 'warn');
          state.serialMode = 'honda-kline-raw';
          state.serialBaud = 10400;
          state.vehicleId.protocol = 'Honda K-Line Direct 10400 baud (ยังไม่ได้รับข้อมูลจาก ECU)';
          state.vehicleId.rawLog = state.serialLogLines.slice(-15).join('\n');
          renderVehicleIdentity();
          if (!silent) {
            if ($('ecuDetails')) $('ecuDetails').open = true;
            if ($('rawIdLog')) $('rawIdLog').classList.remove('hidden');
            showToast('เปิดสาย K-Line แล้วแต่กล่อง ECU ยังไม่ตอบกลับ — เช็กเปิดสวิตช์กุญแจ ON / ไฟเลี้ยง 12V', 'warn');
          }
          return true;
        }
        state.pollLogBudget = 2;
        setConnStatus('elm-serial', `Honda K-Line ตรง (10400 • ${res.table})`, 'live');
        await readRealVehicleIdentity();
        applyTelemetrySample(res.firstSample);
        showToast(silent ? 'ต่อสาย Honda K-Line อัตโนมัติสำเร็จ!' : `เชื่อมต่อ Honda K-Line (${res.table}) สำเร็จ — ใช้ได้ครบทุกหน้า!`);
        return true;
      }

      const isElmHonda = state.obdProtocol === 'honda-kline';
      // FTDI USB-UART cables (VID 0x0403) on Honda motorcycles: try Honda K-Line 10400 FIRST for instant <1s connect!
      if (!isElmHonda && baudPref === 'auto' && info && Number(info.usbVendorId) === 0x0403) {
        appendSerialLog('ตรวจพบสาย FTDI (VID=0x0403) — ลองปลุกสายจูนตรง Honda K-Line (10400 baud) ก่อนเพื่อเชื่อมต่อไว...');
        const fastKlineRes = await tryInitHondaKlineRaw(port);
        if (fastKlineRes.ok) {
          state.obdProtocol = 'honda-kline-raw';
          if ($('obdProtocolSelect')) $('obdProtocolSelect').value = 'honda-kline-raw';
          saveSerialMeta(port);
          state.autoReconnectWanted = true;
          state.pollLogBudget = 2;
          setConnStatus('elm-serial', `Honda K-Line ตรง (10400 • ${fastKlineRes.table})`, 'live');
          await readRealVehicleIdentity();
          applyTelemetrySample(fastKlineRes.firstSample);
          showToast(silent ? 'ต่อสาย Honda K-Line อัตโนมัติสำเร็จ!' : `เชื่อมต่อ FTDI Honda K-Line (${fastKlineRes.table}) สำเร็จใน 1 วินาที!`);
          return true;
        }
        appendSerialLog('ไม่ได้รับสัญญาณ Honda K-Line 10400 — สลับไปทดสอบหัวอ่าน ELM327...');
      }

      const baudList = baudPref === 'auto' ? [38400, 115200, 9600, 500000] : [Number(baudPref) || 38400];
      const probe = await probeElmBaud(port, baudList);

      if (!probe.ok) {
        if (baudPref === 'auto' || baudPref === '10400') {
          appendSerialLog('ไม่พบคำตอบ ELM327 — กำลังลองปลุกสายจูนตรง Honda K-Line (10400 baud)...');
          const rawRes = await tryInitHondaKlineRaw(port);
          if (rawRes.ok) {
            state.obdProtocol = 'honda-kline-raw';
            if ($('obdProtocolSelect')) $('obdProtocolSelect').value = 'honda-kline-raw';
            saveSerialMeta(port);
            state.autoReconnectWanted = true;
            state.pollLogBudget = 2;
            setConnStatus('elm-serial', `Honda K-Line ตรง (10400 • ${rawRes.table})`, 'live');
            await readRealVehicleIdentity();
            applyTelemetrySample(rawRes.firstSample);
            showToast(silent ? 'ต่อสาย Honda K-Line อัตโนมัติสำเร็จ!' : `ตรวจพบสายตรง Honda K-Line (${rawRes.table}) — ใช้ได้ครบทุกหน้า!`);
            return true;
          }
        }
        await closeSerialPortOnly();
        state.vehicleId.protocol = 'เปิดพอร์ตได้ แต่ไม่ได้รับคำตอบจากหัวอ่าน/กล่อง ECU';
        state.vehicleId.rawLog = state.serialLogLines.slice(-15).join('\n');
        renderVehicleIdentity();
        if (!silent) {
          if ($('ecuDetails')) $('ecuDetails').open = true;
          if ($('rawIdLog')) $('rawIdLog').classList.remove('hidden');
          showToast('จับคู่สายได้แล้ว แต่ไม่ได้รับสัญญาณตอบกลับจากสาย/ECU — กรุณาเปิดสวิตช์กุญแจ ON', 'warn');
        }
        setConnStatus('disconnected', 'ไม่ได้รับสัญญาณจากสายจูน', 'bad');
        return false;
      }

      state.serialMode = 'elm';
      state.serialBaud = probe.baud;
      saveSerialMeta(port);
      state.autoReconnectWanted = true;
      const initSeq = isElmHonda ? Obd.HONDA_KLINE_INIT_COMMANDS : Obd.ELM_INIT_COMMANDS;
      for (const initCmd of initSeq) {
        await sendElmSerialCommand(initCmd, 1800, true);
      }

      const label = isElmHonda ? 'ELM327 Honda K-Line' : 'ELM327 Euro 5';
      state.pollLogBudget = 2;
      setConnStatus('elm-serial', `${label} (${probe.baud} baud)`, 'live');
      await readRealVehicleIdentity();

      // Immediate test poll so user sees real live result or exact ECU error right away
      let gotSample = false;
      if (isElmHonda) {
        const rawK = await sendElmSerialCommand(Obd.HONDA_KLINE_POLL_CMD, 1500, true);
        const kData = Obd.decodeHondaKlineTable11(rawK);
        if (kData) {
          applyTelemetrySample(Object.assign({ timestamp: Date.now() }, kData));
          gotSample = true;
        }
      } else {
        const testRpm = await sendElmSerialCommand('010C', 1500, true);
        const testVolt = await sendElmSerialCommand('ATRV', 1200, true);
        const rpmD = Obd.decodePidResponse('010C', testRpm);
        const voltD = Obd.decodePidResponse('ATRV', testVolt);
        const initSample = { timestamp: Date.now() };
        if (rpmD) { initSample.rpm = rpmD.value; gotSample = true; }
        if (voltD) { initSample.voltage = voltD.value; gotSample = true; }
        if (gotSample) applyTelemetrySample(initSample);
      }

      if (!gotSample) {
        setConnStatus('elm-serial', `${label} (รอ ECU ตอบ)`, 'warn');
        if (!silent) {
          if ($('ecuDetails')) $('ecuDetails').open = true;
          if ($('rawIdLog')) $('rawIdLog').classList.remove('hidden');
          showToast('เชื่อมต่อหัวอ่านได้แล้ว แต่กล่อง ECU รถยังเงียบ — เช็กบิดกุญแจ ON', 'warn');
        }
      } else {
        showToast(silent ? `ต่อสาย ${label} อัตโนมัติสำเร็จ!` : `เชื่อมต่อ ${label} (${probe.baud} baud) สำเร็จ — ใช้ได้ครบทุกหน้า!`);
      }
      return true;
    } catch (err) {
      if (/NotFoundError|AbortError/i.test(String(err && err.name))) {
        setConnStatus('disconnected', 'ยังไม่เชื่อมต่อสายจูน', '');
        return false;
      }
      appendSerialLog(`ERR Connect: ${err.message}`);
      if (!silent) showToast(`เชื่อมต่อสายไม่สำเร็จ: ${err.message}`, 'err');
      await disconnectHardware(true, { keepAutoReconnect: Boolean(silent) });
      return false;
    } finally {
      state.pollingBusy = false;
    }
  }

  let elmBleInstance = null;

  function initElmBleUI() {
    const BleMod = window.ElmBleTransport;
    if (BleMod && typeof BleMod.ElmBleTransport === 'function' && !elmBleInstance) {
      elmBleInstance = new BleMod.ElmBleTransport({
        onDisconnect: () => {
          if (state.connMode === 'elm-ble') {
            disconnectHardware(true);
            showToast('อุปกรณ์ Bluetooth ELM327 ตัดการเชื่อมต่อแล้ว', 'warn');
          }
        }
      });
    }
    const badge = $('bleModeBadge');
    const metaEl = $('bleStatusMeta');
    const sel = $('bleDeviceSelect');
    const backend = elmBleInstance ? elmBleInstance.getBackendType() : 'none';
    const isSecure = typeof window === 'undefined' || window.isSecureContext !== false;
    const isIosSafari = typeof navigator !== 'undefined'
      && /iPhone|iPad|iPod/i.test(navigator.userAgent || '')
      && backend === 'none';

    if (badge) {
      if (backend === 'capacitor') badge.textContent = 'iOS Native BLE';
      else if (backend === 'web-bluetooth') badge.textContent = isSecure ? 'Web Bluetooth พร้อมใช้' : 'ต้องใช้ HTTPS';
      else if (isIosSafari) badge.textContent = 'ใช้แอป Bluefy / iOS';
      else badge.textContent = 'รองรับ Chrome / Bluefy';
    }
    if (metaEl) {
      if (!isSecure && backend === 'web-bluetooth') {
        metaEl.textContent = 'Web Bluetooth ต้องเปิดผ่านลิงก์ HTTPS (Cloudflare) หรือ http://localhost:3000 จึงจะเชื่อมต่อ Bluetooth ได้';
      } else if (isIosSafari) {
        metaEl.textContent = 'Safari บน iPhone/iPad ไม่รองรับ Web Bluetooth — กรุณาเปิดลิงก์เว็บ HTTPS ผ่านแอปฟรี "Bluefy" หรือลงแอป ProNaluedon Moto iOS ครับ';
      }
    }
    if (sel && backend === 'web-bluetooth' && (!state.bleDevices || !state.bleDevices.length)) {
      sel.innerHTML = '<option value="">กด "เชื่อมต่อ Bluetooth" เพื่อเปิดหน้าต่างเลือกตัวเสียบ ELM327 BLE</option>';
    }
    if (backend === 'web-bluetooth' && $('scanElmBleBtn')) {
      $('scanElmBleBtn').title = 'เปิดหน้าต่างสแกนเลือกตัวเสียบ Bluetooth ELM327 บนเบราว์เซอร์';
    }
  }

  function updateBleButtonsUI(isConnected, statusMeta) {
    const connBtn = $('connectElmBleBtn');
    const discBtn = $('disconnectElmBleBtn');
    const metaEl = $('bleStatusMeta');
    if (connBtn) connBtn.classList.toggle('hidden', isConnected);
    if (discBtn) discBtn.classList.toggle('hidden', !isConnected);
    if (metaEl && statusMeta) metaEl.textContent = statusMeta;
  }

  async function scanElmBleDevices() {
    initElmBleUI();
    if (!elmBleInstance) {
      showToast('ไม่พบโมดูล ELM327 BLE', 'err');
      return;
    }
    const backend = elmBleInstance.getBackendType();
    if (backend === 'web-bluetooth') {
      await connectElmBle();
      return;
    }
    if (backend !== 'capacitor') {
      const msg = (window.isSecureContext === false)
        ? 'Web Bluetooth ต้องเปิดผ่าน HTTPS (ลิงก์ Cloudflare) หรือ http://localhost:3000 เท่านั้น'
        : 'เบราว์เซอร์นี้ไม่รองรับ Web Bluetooth — บน Windows/Mac/Android ใช้ Chrome หรือ Edge ส่วน iPhone/iPad เปิดผ่านแอป Bluefy หรือแอป ProNaluedon Moto iOS';
      showToast(msg, 'warn');
      return;
    }

    const scanBtn = $('scanElmBleBtn');
    const sel = $('bleDeviceSelect');
    if (scanBtn) {
      scanBtn.disabled = true;
      scanBtn.textContent = 'กำลังสแกน (4 วิ)...';
    }
    try {
      const list = await elmBleInstance.scan(4000);
      state.bleDevices = list;
      if (sel) {
        if (!list.length) {
          sel.innerHTML = '<option value="">ไม่พบอุปกรณ์ BLE (เช็กเปิดสวิตช์รถ/เสียบตัว ELM327 BLE)</option>';
        } else {
          sel.innerHTML = list.map((d) => (
            `<option value="${escapeHtmlSafe(d.deviceId)}">${escapeHtmlSafe(d.name)} (${d.rssi} dBm)</option>`
          )).join('');
        }
      }
      showToast(list.length ? `พบอุปกรณ์ Bluetooth BLE ${list.length} รายการ` : 'ไม่พบอุปกรณ์ BLE ใกล้เคียง', list.length ? 'info' : 'warn');
    } catch (err) {
      showToast(`สแกน BLE ไม่สำเร็จ: ${err.message}`, 'err');
    } finally {
      if (scanBtn) {
        scanBtn.disabled = false;
        scanBtn.textContent = 'สแกนหาตัวเสียบ BLE';
      }
    }
  }

  async function connectElmBle() {
    initElmBleUI();
    if (!elmBleInstance || !elmBleInstance.isSupported()) {
      showToast('เบราว์เซอร์นี้ไม่รองรับ Bluetooth BLE — กรุณาใช้ผ่านแอป iOS (Capacitor) หรือเปิดผ่าน Bluefy / Chrome', 'warn');
      return;
    }
    await disconnectHardware(false);
    state.obdProtocol = $('obdProtocolSelect') ? $('obdProtocolSelect').value : 'obd2-auto';
    const isHondaKline = state.obdProtocol === 'honda-kline';

    const sel = $('bleDeviceSelect');
    const selectedId = sel && sel.value ? sel.value : '';
    const pickedDev = (state.bleDevices || []).find((d) => d.deviceId === selectedId);
    const btn = $('connectElmBleBtn');
    if (btn) btn.disabled = true;

    try {
      const res = await elmBleInstance.connect({
        deviceId: selectedId,
        name: pickedDev ? pickedDev.name : ''
      });
      if ($('elmSpeedModeSelect')) {
        state.elmSpeedMode = $('elmSpeedModeSelect').value || 'turbo';
      }
      const initSeq = isHondaKline
        ? (Obd.HONDA_KLINE_TURBO_INIT_COMMANDS || Obd.HONDA_KLINE_INIT_COMMANDS)
        : Obd.ELM_INIT_COMMANDS;
      appendWifiLog(`เชื่อมต่อ BLE (${res.deviceName}) — เริ่ม Init...`, true);
      for (const initCmd of initSeq) {
        await elmBleInstance.sendCommand(initCmd, initCmd === 'ATZ' ? 2200 : 900);
      }
      const label = isHondaKline ? 'Honda K-Line BLE' : 'ELM327 BLE';
      setConnStatus('elm-ble', `${label} (${res.deviceName})`, 'live');
      updateBleButtonsUI(true, `เชื่อมต่ออยู่: ${res.deviceName} • โปรไฟล์ ${res.profileName || 'BLE UART'}`);
      showToast(`เชื่อมต่อ ${res.deviceName} สำเร็จ — กำลังสแกน PID และเปิดโหมด Turbo...`);
      await probeElmAdapterCapabilities({ isHondaKline });
      await readRealVehicleIdentity();
      kickHardwarePollLoop();
    } catch (err) {
      showToast(`เชื่อมต่อ ELM327 BLE ไม่สำเร็จ: ${err.message}`, 'err');
      await disconnectHardware(true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function autoScanElmWifi() {
    const host = $('wifiHostInput') ? $('wifiHostInput').value.trim() : '192.168.0.10';
    const port = Number($('wifiPortInput') ? $('wifiPortInput').value : 35000) || 35000;
    updateWifiRttBadge(0, 'กำลังสแกน IP...', 'warn');
    setElmWifiDiagNote('🔍 กำลังสแกนหาตัวเสียบ ELM327 Wi-Fi (192.168.0.10 / 0.1 / 4.1)...');
    appendWifiLog('AUTO-SCAN: กำลังค้นหา IP/Port ตัวเสียบ ELM327 Wi-Fi...', true);
    if (!window.ecuAPI || typeof window.ecuAPI.elmWifiAutoScan !== 'function') {
      updateWifiRttBadge(0, 'Wi-Fi • รอเชื่อมต่อ', 'mute');
      showToast('กรุณากรอก IP เช่น 192.168.0.10 พอร์ต 35000 แล้วกด เชื่อมต่อ Wi-Fi', 'info');
      return;
    }
    const res = await window.ecuAPI.elmWifiAutoScan({ host, port });
    if (res && res.ok) {
      if ($('wifiHostInput') && res.host) $('wifiHostInput').value = res.host;
      if ($('wifiPortInput') && res.port) $('wifiPortInput').value = String(res.port);
      saveWifiProfile({ host: res.host, port: res.port });
      updateWifiRttBadge(res.rttMs, `พบ ${res.host}:${res.port} (${res.rttMs} ms)`, 'ok');
      setElmWifiDiagNote(`✅ ${res.message} — กด "เชื่อมต่อ Wi-Fi" ได้เลย`, 'ok');
      appendWifiLog(`AUTO-SCAN FOUND: ${res.host}:${res.port} (${res.rttMs} ms)`);
      showToast(res.message, 'ok');
    } else {
      updateWifiRttBadge(0, 'ไม่พบ ELM327', 'bad');
      const errMsg = (res && res.error) || 'ไม่พบตัวเสียบ ELM327 Wi-Fi';
      setElmWifiDiagNote(`❌ ${errMsg}`, 'err');
      appendWifiLog(`AUTO-SCAN FAIL: ${errMsg}`);
      showToast(errMsg, 'err');
    }
  }

  async function connectElmWifi({ isAutoReconnect = false } = {}) {
    await disconnectHardware(false, { keepAutoReconnect: isAutoReconnect });
    state.obdProtocol = $('obdProtocolSelect') ? $('obdProtocolSelect').value : 'obd2-auto';
    if ($('elmSpeedModeSelect')) {
      state.elmSpeedMode = $('elmSpeedModeSelect').value || 'turbo';
    }
    const isHondaKline = state.obdProtocol === 'honda-kline';
    const host = $('wifiHostInput').value.trim() || '192.168.0.10';
    const port = Number($('wifiPortInput').value) || 35000;
    const savedProf = loadSavedWifiProfile();
    updateWifiRttBadge(0, isAutoReconnect ? 'กำลังต่อใหม่...' : 'กำลังเชื่อมต่อ...', 'warn');
    setElmWifiDiagNote(`กำลังเชื่อมต่อ ELM327 Wi-Fi (${host}:${port})...`);
    appendWifiLog(`เชื่อมต่อ TCP ${host}:${port}${isAutoReconnect ? ' (Auto-Reconnect)' : ' (Auto-Scan ON)'}...`, !isAutoReconnect);
    const res = await window.ecuAPI.elmWifiConnect({ host, port, autoScan: !isAutoReconnect, keepAwake: true });
    if (!res.ok) {
      updateWifiRttBadge(0, 'เชื่อมต่อไม่ติด', 'bad');
      setElmWifiDiagNote(`❌ ${res.error}`, 'err');
      appendWifiLog(`CONNECT FAIL: ${res.error}`);
      if (isAutoReconnect) {
        scheduleWifiAutoReconnect(res.error);
      } else {
        showToast(res.error, 'err');
        await disconnectHardware(true);
      }
      return;
    }
    const finalHost = res.host || host;
    const finalPort = res.port || port;
    if ($('wifiHostInput')) $('wifiHostInput').value = finalHost;
    if ($('wifiPortInput')) $('wifiPortInput').value = String(finalPort);
    saveWifiProfile({ host: finalHost, port: finalPort });
    cancelWifiAutoReconnect();
    state.wifiAutoReconnectWanted = true;
    updateWifiRttBadge(res.rttMs || 25);
    appendWifiLog(`CONNECT OK (${finalHost}:${finalPort}${res.rttMs ? ` • ${res.rttMs}ms` : ''}) — เริ่มตั้งค่า ELM327...`);
    const initSeq = isHondaKline
      ? (Obd.HONDA_KLINE_TURBO_INIT_COMMANDS || Obd.HONDA_KLINE_INIT_COMMANDS)
      : Obd.ELM_INIT_COMMANDS;
    for (const initCmd of initSeq) {
      const ir = await window.ecuAPI.elmWifiCommand(initCmd, initCmd === 'ATZ' ? 2200 : 900);
      appendWifiLog(`INIT [${initCmd}] -> [${ir && ir.ok ? String(ir.response || '').replace(/[\r\n>]+/g, ' ').trim() : (ir && ir.error) || 'ERR'}]`);
    }
    const label = isHondaKline ? 'Honda K-Line Wi-Fi' : 'ELM327 Euro 5 Wi-Fi';
    setConnStatus('elm-wifi', `${label} (${finalHost}:${finalPort})`, 'live');
    if (!isAutoReconnect) showToast(`${res.message} — กำลังสแกน PID และเปิดโหมด Turbo...`);
    const savedProtoCmd = (savedProf && savedProf.host === finalHost && savedProf.lockedProtoCmd) ? savedProf.lockedProtoCmd : '';
    await probeElmAdapterCapabilities({ isHondaKline, savedProtoCmd });
    await readRealVehicleIdentity();
    kickHardwarePollLoop();
  }

  async function refreshComPorts() {
    const ports = await window.ecuAPI.listSerialPorts();
    const sel = $('comPortSelect');
    const wbSel = $('wbComPortSelect');
    if (!ports.length) {
      if (sel) {
        sel.innerHTML = ('serial' in navigator)
          ? '<option value="">กดปุ่ม "เชื่อมต่อ COM" เพื่อเปิดหน้าต่างเลือกสาย USB/Bluetooth (Mac / Chrome / Edge)</option>'
          : '<option value="">เบราว์เซอร์นี้ไม่รองรับ Web Serial (บน Mac กรุณาใช้ Chrome หรือ Edge)</option>';
      }
      if (wbSel) {
        wbSel.innerHTML = ('serial' in navigator)
          ? '<option value="">เลือกพอร์ต Wideband ผ่านหน้าต่างเบราว์เซอร์</option>'
          : '<option value="">เบราว์เซอร์นี้ไม่รองรับ Web Serial</option>';
      }
      return;
    }
    const optsHtml = ports.map((p) => `<option value="${p.comPort}">${p.description}</option>`).join('');
    if (sel) sel.innerHTML = optsHtml;
    if (wbSel) {
      const prev = wbSel.value;
      wbSel.innerHTML = `<option value="">-- เลือกพอร์ต Wideband (แยกจากสาย ECU) --</option>${optsHtml}`;
      if (prev && ports.some((p) => p.comPort === prev)) wbSel.value = prev;
    }
  }

  async function scanJ2534Drivers() {
    const listEl = $('j2534DriverList');
    listEl.textContent = 'กำลังสแกน Registry Windows...';
    const drivers = await window.ecuAPI.j2534Discover();
    if (!drivers.length) {
      listEl.innerHTML = '<span style="color:var(--amber);">ไม่พบไดรเวอร์ J2534 (PassThruSupport.04.04) ในเครื่องนี้</span>';
      return;
    }
    listEl.innerHTML = drivers.map((d, i) => `
      <div style="padding:9px; margin-bottom:6px; border:1px solid var(--border); border-radius:10px; background:var(--well);">
        <div><strong>${d.name}</strong> <span class="mono" style="color:var(--cyan);">[${d.arch}]</span></div>
        <div style="color:var(--muted); font-size:11.5px; word-break:break-all;">${d.functionLibrary}</div>
        <div style="color:var(--muted); font-size:11.5px;">รองรับ: ${d.protocols.join(', ') || '-'}</div>
        <button class="btn btn-sm btn-primary" style="margin-top:6px;" data-j2534-idx="${i}">เชื่อมต่อสายนี้</button>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-j2534-idx]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const drv = drivers[Number(btn.dataset.j2534Idx)];
        await disconnectHardware(false);
        const res = await window.ecuAPI.j2534Connect({ dllPath: drv.functionLibrary, driverName: drv.name });
        if (!res.ok) {
          showToast(res.error, 'warn');
          await disconnectHardware(true);
          return;
        }
        state.j2534Info = res;
        setConnStatus('j2534', `J2534: ${drv.name}`, 'live');
        showToast(`${res.message} — กำลังอ่านข้อมูลรถและรหัสกล่อง ECU...`);
        await readRealVehicleIdentity();
      });
    });
  }

  // ---------- Alert Settings ----------
  function renderAlertSettings() {
    const fields = [
      { key: 'coolantHigh', label: 'เตือนความร้อนน้ำหล่อเย็นเกิน (°C)' },
      { key: 'rpmHigh', label: 'เตือนรอบเครื่องเกิน (RPM)' },
      { key: 'voltageLow', label: 'เตือนแรงดันไฟต่ำกว่า (V)' },
      { key: 'fuelTrimAbs', label: 'เตือน Fuel Trim เกิน (±%)' },
      { key: 'iatHigh', label: 'เตือนอากาศไอดีร้อนเกิน (°C)' }
    ];
    $('alertThresholdForm').innerHTML = fields.map((f) => `
      <div>
        <label style="display:block; font-size:12px; color:var(--muted); margin-bottom:5px;">${f.label}</label>
        <input type="number" step="any" data-thresh="${f.key}" value="${state.thresholds[f.key]}" style="width:100%;">
      </div>
    `).join('');

    $('alertThresholdForm').querySelectorAll('[data-thresh]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const v = parseFloat(inp.value);
        if (Number.isFinite(v)) state.thresholds[inp.dataset.thresh] = v;
      });
    });
  }

  function renderAlertHistory() {
    const el = $('alertHistoryList');
    if (!state.alertHistory.length) {
      el.innerHTML = 'ยังไม่มีการแจ้งเตือน';
      return;
    }
    el.innerHTML = state.alertHistory.map((item) => `
      <div style="padding:7px 0; border-bottom:1px solid var(--border);">
        <span class="mono" style="color:var(--muted);">[${item.time}]</span>
        <span style="color:var(--bad);">${item.msg}</span>
      </div>
    `).join('');
  }

  // ---------- Real Polling Loop (Continuous Turbo Loop — No 4Hz Cap, No Fake Fallback) ----------
  let hwPollTimer = null;

  function stopHardwarePollLoop() {
    if (hwPollTimer) {
      clearTimeout(hwPollTimer);
      hwPollTimer = null;
    }
  }

  function kickHardwarePollLoop() {
    stopHardwarePollLoop();
    if (state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'elm-ble' || state.connMode === 'j2534') {
      hwPollTimer = setTimeout(runHardwarePollLoop, 4);
    }
  }

  async function runHardwarePollLoop() {
    hwPollTimer = null;
    if (state.connMode !== 'elm-serial' && state.connMode !== 'elm-wifi' && state.connMode !== 'elm-ble' && state.connMode !== 'j2534') {
      return;
    }
    if (state.liveRunning && !state.exclusiveSerialBusy) {
      await pollHardwareOnce();
    }
    if (state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'elm-ble' || state.connMode === 'j2534') {
      const gapMs = state.liveRunning && !state.exclusiveSerialBusy ? 4 : 150;
      hwPollTimer = setTimeout(runHardwarePollLoop, gapMs);
    }
  }

  async function pollHardwareOnce() {
    if (state.pollingBusy || !state.liveRunning || state.exclusiveSerialBusy) return;
    if (state.connMode !== 'elm-serial' && state.connMode !== 'elm-wifi' && state.connMode !== 'elm-ble' && state.connMode !== 'j2534') return;

    state.pollingBusy = true;
    const logRound = state.pollLogBudget > 0;
    if (logRound) state.pollLogBudget -= 1;
    try {
      const sample = Object.assign({ timestamp: Date.now() }, state.telemetry);
      let ecuDecodedCount = 0;
      let adapterOnlyVoltage = null;

      if (state.connMode === 'elm-serial' && state.serialMode === 'honda-kline-raw') {
        const tblKey = state.hondaActiveTable || 'TABLE_11';
        const rxBytes = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES[tblKey], 260, tblKey, logRound);
        const klineData = Obd.decodeHondaKlineTable11(rxBytes);
        if (klineData) {
          Object.assign(sample, klineData);
          ecuDecodedCount += Object.keys(klineData).length;
        }
      } else if ((state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'elm-ble') && state.obdProtocol === 'honda-kline') {
        const rawK = state.connMode === 'elm-serial'
          ? await sendElmSerialCommand(Obd.HONDA_KLINE_POLL_CMD, 900, logRound)
          : await sendRealObdCommand(Obd.HONDA_KLINE_POLL_CMD, 600);
        const klineData = Obd.decodeHondaKlineTable11(rawK);
        if (klineData) {
          Object.assign(sample, klineData);
          ecuDecodedCount += Object.keys(klineData).length;
        }
      } else {
        const isElm = state.connMode === 'elm-wifi' || state.connMode === 'elm-serial' || state.connMode === 'elm-ble';
        const speedMode = isElm ? (state.elmSpeedMode || 'turbo') : 'standard';
        const sup = state.elmSupportedPids;
        const filterSup = (list) => {
          if (!sup || !sup.size) return list;
          const filtered = list.filter((p) => p.cmd === 'ATRV' || sup.has(p.cmd));
          return filtered.length ? filtered : list;
        };

        const fastBase = speedMode === 'race'
          ? (Obd.MOTO_RACE_PIDS || Obd.MOTO_FAST_PIDS || Obd.MOTORCYCLE_POLL_PIDS)
          : (speedMode === 'turbo' ? (Obd.MOTO_FAST_PIDS || Obd.MOTORCYCLE_POLL_PIDS) : Obd.MOTORCYCLE_POLL_PIDS);
        const fastList = filterSup(fastBase);

        const round = state.elmPollRound++;
        let usedMultiPid = false;

        // Fast path: CAN Multi-PID batch (up to 4 fast PIDs in 1 request!)
        if (isElm && speedMode !== 'standard' && state.elmMultiPidOk && fastList.length >= 2) {
          const fastCmds = fastList.filter((p) => p.cmd !== 'ATRV').map((p) => p.cmd);
          for (let i = 0; i < fastCmds.length; i += 4) {
            const chunk = fastCmds.slice(i, i + 4);
            const batchCmd = Obd.buildMultiPidCmd(chunk, true);
            const rawBatch = state.connMode === 'elm-serial'
              ? await sendElmSerialCommand(batchCmd, 550, logRound)
              : await sendRealObdCommand(batchCmd, 450);
            const decBatch = Obd.decodeMultiPidResponse(rawBatch, chunk);
            if (decBatch && decBatch.count > 0) {
              Object.assign(sample, decBatch.data);
              ecuDecodedCount += decBatch.count;
              usedMultiPid = true;
            } else {
              // Adapter/ECU stopped accepting multi-PID -> fall back cleanly to single fast PIDs
              state.elmMultiPidOk = false;
              usedMultiPid = false;
              break;
            }
          }
        }

        if (!usedMultiPid) {
          const useFast1 = Boolean(isElm && speedMode !== 'standard' && state.elmFast1Ok);
          if (state.connMode === 'elm-wifi' && window.ecuAPI && typeof window.ecuAPI.elmWifiCommandBatch === 'function') {
            // Native Swift iOS Batch: send entire PID cycle on native DispatchQueue (zero JS bridge hops!)
            const batchMeta = fastList.map((p) => {
              const baseCmd = p.cmd;
              const txCmd = useFast1 ? Obd.formatFastElmCmd(baseCmd, true) : baseCmd;
              return { baseCmd, txCmd };
            });
            const batchRes = await window.ecuAPI.elmWifiCommandBatch(batchMeta.map((m) => m.txCmd), 450);
            if (batchRes && batchRes.ok && Array.isArray(batchRes.results)) {
              state.wifiConsecErrors = 0;
              if (Number(batchRes.avgRttMs) > 0) updateWifiRttBadge(batchRes.avgRttMs);
              for (let i = 0; i < batchMeta.length; i++) {
                const itemRes = batchRes.results[i];
                if (!itemRes || !itemRes.ok) continue;
                const decoded = Obd.decodePidResponse(batchMeta[i].baseCmd, itemRes.response);
                if (decoded) {
                  if (batchMeta[i].baseCmd === 'ATRV') {
                    adapterOnlyVoltage = decoded.value;
                  } else {
                    sample[decoded.key] = decoded.value;
                    ecuDecodedCount += 1;
                  }
                }
              }
            } else {
              state.wifiConsecErrors = (state.wifiConsecErrors || 0) + 1;
              if (state.wifiConsecErrors >= 4 && state.wifiAutoReconnectWanted) {
                stopHardwarePollLoop();
                scheduleWifiAutoReconnect((batchRes && batchRes.error) || 'Wi-Fi ไม่ตอบสนอง');
                return;
              }
            }
          } else {
            for (const p of fastList) {
              const baseCmd = (state.connMode === 'j2534' && p.cmd === 'ATRV') ? '0142' : p.cmd;
              const txCmd = useFast1 ? Obd.formatFastElmCmd(baseCmd, true) : baseCmd;
              const raw = state.connMode === 'elm-serial'
                ? await sendElmSerialCommand(txCmd, 550, logRound)
                : await sendRealObdCommand(txCmd, 450);
              const decoded = Obd.decodePidResponse(baseCmd, raw);
              if (decoded) {
                if (baseCmd === 'ATRV') {
                  adapterOnlyVoltage = decoded.value;
                } else {
                  sample[decoded.key] = decoded.value;
                  ecuDecodedCount += 1;
                }
              }
            }
          }
        }

        // Slow sensors: poll 1 slow PID every 8 fast cycles in Turbo (or battery voltage every 20 cycles in Race)
        if (isElm && speedMode === 'turbo' && (round === 0 || round % 8 === 0)) {
          const slowList = filterSup(Obd.MOTO_SLOW_PIDS || []);
          if (slowList.length) {
            const sp = slowList[state.elmSlowCursor % slowList.length];
            state.elmSlowCursor += 1;
            const txSlow = state.elmFast1Ok ? Obd.formatFastElmCmd(sp.cmd, true) : sp.cmd;
            const rawSlow = state.connMode === 'elm-serial'
              ? await sendElmSerialCommand(txSlow, 550, logRound)
              : await sendRealObdCommand(txSlow, 450);
            const decSlow = Obd.decodePidResponse(sp.cmd, rawSlow);
            if (decSlow) {
              if (sp.cmd === 'ATRV') {
                adapterOnlyVoltage = decSlow.value;
              } else {
                sample[decSlow.key] = decSlow.value;
                ecuDecodedCount += 1;
              }
            }
          }
        } else if (isElm && speedMode === 'race' && (round === 0 || round % 20 === 0)) {
          const rawV = await sendRealObdCommand('ATRV', 350);
          const decV = Obd.decodePidResponse('ATRV', rawV);
          if (decV) adapterOnlyVoltage = decV.value;
        }
      }

      if (adapterOnlyVoltage !== null) {
        sample.voltage = adapterOnlyVoltage;
      }

      if (ecuDecodedCount > 0) {
        state.elmEmptyRounds = 0;
        applyTelemetrySample(sample);
      } else {
        // Never fake live ECU Hz when only ATRV (adapter battery voltage) answered!
        if (adapterOnlyVoltage !== null) {
          state.telemetry.voltage = adapterOnlyVoltage;
          if (typeof updateSparkTile === 'function') updateSparkTile('voltage', adapterOnlyVoltage);
        }
        state.elmEmptyRounds += 1;
        if (state.elmEmptyRounds === 5 && !state.elmNoEcuWarned) {
          state.elmNoEcuWarned = true;
          const warnMsg = 'กล่อง ECU ไม่ส่งข้อมูล (0 Hz — ได้เฉพาะไฟแบตจากตัว ELM327) กรุณาตรวจสวิตช์กุญแจ ON หรือเช็กโปรโตคอล 4 พิน / 6 พิน';
          setElmWifiDiagNote(`⚠️ ${warnMsg}`, 'warn');
          showToast(warnMsg, 'err');
        }
      }
    } catch (err) {
      appendSerialLog(`ERR Poll: ${err.message}`);
      if (state.connMode === 'elm-serial' && /lost|disconnect|closed|framing|break|device/i.test(String(err.message || ''))) {
        handleUnexpectedSerialDrop(err.message);
      } else {
        showToast(`การอ่านค่าจากสายจูนขัดข้อง: ${err.message}`, 'err');
      }
    } finally {
      state.pollingBusy = false;
    }
  }

  async function telemetryTick() {
    if (!state.liveRunning || state.connMode === 'disconnected' || state.exclusiveSerialBusy) return;

    if (state.connMode === 'demo') {
      if (!window.__PND_IS_ADMIN__) {
        await disconnectHardware(true);
        return;
      }
      const simSample = Object.assign(simulator.step(), { _isRealHardware: false, _isAdminSim: true });
      applyTelemetrySample(simSample);
      return;
    }

    // Ensure continuous hardware poll loop is running whenever a real transport is connected
    if ((state.connMode === 'elm-serial' || state.connMode === 'elm-wifi' || state.connMode === 'elm-ble' || state.connMode === 'j2534') && !hwPollTimer && !state.pollingBusy) {
      kickHardwarePollLoop();
    }
  }

  // ---------- Events ----------
  function bindEvents() {
    if ($('obdProtocolSelect')) {
      $('obdProtocolSelect').addEventListener('change', (e) => {
        state.obdProtocol = e.target.value;
      });
    }

    if ($('elmSpeedModeSelect')) {
      try {
        const savedSpeed = localStorage.getItem('pronaluedon_elm_speed_mode');
        if (savedSpeed && ['turbo', 'race', 'standard'].includes(savedSpeed)) {
          state.elmSpeedMode = savedSpeed;
          $('elmSpeedModeSelect').value = savedSpeed;
        }
      } catch (_) {}
      $('elmSpeedModeSelect').addEventListener('change', (e) => {
        state.elmSpeedMode = e.target.value || 'turbo';
        state.elmPollRound = 0;
        try { localStorage.setItem('pronaluedon_elm_speed_mode', state.elmSpeedMode); } catch (_) {}
        const lbl = state.elmSpeedMode === 'race'
          ? 'โหมดเร็วสุด (เฉพาะ RPM/TPS/ไฟ/O2)'
          : (state.elmSpeedMode === 'turbo' ? 'โหมด Turbo อัตโนมัติ' : 'โหมดมาตรฐานครบทุกค่า');
        showToast(`เปลี่ยนโหมด ELM327 เป็น: ${lbl}`);
      });
    }

    if ($('clearSerialLogBtn')) {
      $('clearSerialLogBtn').addEventListener('click', () => {
        state.serialLogLines = [];
        if ($('serialDiagLog')) $('serialDiagLog').textContent = 'ล้างประวัติแล้ว — กด "เชื่อมต่อ COM" เพื่อดูสัญญาณสายจูนใหม่';
      });
    }

    if ($('motoProfileSelect')) {
      $('motoProfileSelect').addEventListener('change', (e) => {
        const nextProf = MOTO_PROFILES[e.target.value] ? e.target.value : 'scooter';
        state.motoProfile = nextProf;
        try { localStorage.setItem('pronaluedon_moto_profile', nextProf); } catch (_) {}
        renderProfileLayout();
        showToast(`สลับโปรไฟล์รถ: ${MOTO_PROFILES[nextProf].label}`);
      });
    }

    if ($('dashReadDtcBtn')) {
      $('dashReadDtcBtn').addEventListener('click', () => {
        if ($('readDtcBtn')) $('readDtcBtn').click();
      });
    }
    if ($('dashOpenDtcBtn')) {
      $('dashOpenDtcBtn').addEventListener('click', () => switchTab('dtc'));
    }

    document.querySelectorAll('.nv[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    if ($('themeToggleBtn')) {
      $('themeToggleBtn').addEventListener('click', () => {
        const root = document.documentElement;
        const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
        root.dataset.theme = next;
        updateThemeButtonLabel();
        if (state.activeTab === 'logger') renderLiveChart();
        try { localStorage.setItem('pronaluedon_theme_v2', next); } catch (_) {}
      });
    }

    if ($('hintConnectBtn')) {
      $('hintConnectBtn').addEventListener('click', () => {
        if (window.UnifiedCableHub) window.UnifiedCableHub.connectOneClick();
        else switchTab('settings');
      });
    }
    if ($('hintDemoBtn')) {
      $('hintDemoBtn').addEventListener('click', enableDemoMode);
    }

    if ($('quickSimCheckbox')) {
      $('quickSimCheckbox').addEventListener('change', async (e) => {
        if (e.target.checked) {
          await enableDemoMode();
        } else {
          await disconnectHardware(true);
          showToast('ปิดโหมดจำลองแล้ว (กลับสู่สถานะรอเชื่อมต่อสายจริง)');
        }
      });
    }

    $('alertBellBtn').addEventListener('click', () => switchTab('settings'));
    $('quickConnectBtn').addEventListener('click', () => {
      if (window.UnifiedCableHub) window.UnifiedCableHub.toggleQuickConnect();
      else switchTab('settings');
    });
    if ($('connStatusPill')) {
      $('connStatusPill').addEventListener('click', () => switchTab('settings'));
    }
    $('ackAlertBtn').addEventListener('click', () => $('globalAlertBanner').classList.remove('show'));

    $('resetMinMaxBtn').addEventListener('click', () => {
      state.tileMinMax = {};
      state.tileHistory = {};
      if (state.telemetry && Object.keys(state.telemetry).length && state.connMode !== 'disconnected') {
        applyTelemetrySample(state.telemetry);
      } else {
        clearTelemetryDisplay();
      }
      showToast('รีเซ็ตค่าต่ำสุดและสูงสุดแล้ว');
    });

    $('toggleRawLogBtn').addEventListener('click', () => {
      const box = $('rawIdLog');
      const isHidden = box.classList.toggle('hidden');
      $('toggleRawLogBtn').textContent = isHidden ? 'แสดง Raw Response' : 'ซ่อนข้อมูลดิบ';
    });

    $('readVehicleInfoBtn').addEventListener('click', async () => {
      if (state.pollingBusy) {
        showToast('กำลังสื่อสารกับสายจูนอยู่ รอสักครู่แล้วกดใหม่ครับ', 'warn');
        return;
      }
      state.pollingBusy = true;
      try {
        showToast('กำลังส่งคำสั่ง Mode 09 อ่านข้อมูลรถและรหัสกล่อง...');
        await readRealVehicleIdentity();
        showToast('อัปเดตข้อมูลรถและกล่อง ECU จากสายจูนแล้ว');
      } finally {
        state.pollingBusy = false;
      }
    });

    document.querySelectorAll('#scenarioPills [data-scenario]').forEach((pill) => {
      pill.addEventListener('click', () => {
        const sc = pill.dataset.scenario;
        simulator.setScenario(sc);
        document.querySelectorAll('#scenarioPills [data-scenario]').forEach((p) => {
          p.classList.toggle('active', p.dataset.scenario === sc);
        });
        showToast(`สลับโหมดจำลอง: ${pill.textContent}`);
      });
    });

    $('toggleLiveStreamBtn').addEventListener('click', () => {
      state.liveRunning = !state.liveRunning;
      $('toggleLiveStreamBtn').textContent = state.liveRunning ? 'หยุดชั่วคราว' : 'เล่นต่อ';
    });

    // Logger
    const canvasEl = $('liveLineCanvas');
    if (canvasEl && Charts.attachChartInteraction) {
      Charts.attachChartInteraction(canvasEl, (hx) => {
        state.chartHoverX = hx;
        if (state.activeTab === 'logger') renderLiveChart();
      });
    }

    if ($('chartModeOverlay') && $('chartModeSplit')) {
      $('chartModeOverlay').addEventListener('click', () => {
        state.chartMode = 'overlay';
        $('chartModeOverlay').classList.add('active');
        $('chartModeSplit').classList.remove('active');
        renderLiveChart();
      });
      $('chartModeSplit').addEventListener('click', () => {
        state.chartMode = 'split';
        $('chartModeSplit').classList.add('active');
        $('chartModeOverlay').classList.remove('active');
        renderLiveChart();
      });
    }

    document.querySelectorAll('[data-chart-win]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.chartWindow = Number(btn.dataset.chartWin) || 120;
        document.querySelectorAll('[data-chart-win]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderLiveChart();
      });
    });

    $('toggleRecordBtn').addEventListener('click', () => {
      state.recording = !state.recording;
      $('toggleRecordBtn').textContent = state.recording ? 'หยุดบันทึก' : 'เริ่มบันทึก Log';
      $('toggleRecordBtn').className = state.recording ? 'btn danger' : 'btn p';
    });

    $('clearLogBtn').addEventListener('click', () => {
      state.recordedRows = [];
      $('logRowCount').textContent = '0';
      if (typeof clearLogGridData === 'function') clearLogGridData(true);
      showToast('ล้างข้อมูล Log และตาราง 2D ที่บันทึกไว้แล้ว');
    });

    $('exportCsvBtn').addEventListener('click', async () => {
      const rows = state.recordedRows.length ? state.recordedRows : state.history;
      if (!rows.length) {
        showToast('ยังไม่มีข้อมูลสำหรับส่งออก CSV', 'warn');
        return;
      }
      const headers = ['timestamp_iso', ...ALL_PID_KEYS];
      const csvLines = [headers.join(',')];
      for (const r of rows) {
        const line = [new Date(r.timestamp || Date.now()).toISOString(), ...ALL_PID_KEYS.map((k) => r[k] ?? '')];
        csvLines.push(line.join(','));
      }
      const res = await window.ecuAPI.saveFile({
        title: 'ส่งออกข้อมูล Data Log (.csv)',
        defaultPath: `car_log_${Date.now()}.csv`,
        filters: [{ name: 'CSV Files', extensions: ['csv'] }],
        isText: true,
        text: csvLines.join('\n')
      });
      if (!res.canceled) showToast(`บันทึกไฟล์ CSV แล้ว: ${res.fileName}`);
    });

    // DTC
    $('readDtcBtn').addEventListener('click', async () => {
      if (state.connMode === 'disconnected') {
        showToast('กรุณาเชื่อมต่อสายจูนก่อนอ่านโค้ดปัญหาจริง', 'warn');
        return;
      }
      if (state.connMode === 'demo') {
        state.liveDtcs = simulator.getDtcs();
        renderLiveDtcList();
        showToast(`อ่านโค้ดปัญหาได้ ${state.liveDtcs.length} โค้ด (จากโหมดจำลอง)`);
        return;
      }
      if (state.connMode === 'ftdi-live') {
        if (window.ecuAPI && typeof window.ecuAPI.ftdiLiveReadDtcs === 'function') {
          const res = await window.ecuAPI.ftdiLiveReadDtcs();
          if (res && res.ok && res.dtcs) {
            state.liveDtcs = res.dtcs.combined || [];
            state.liveDtcsDetailed = { active: res.dtcs.active || [], stored: res.dtcs.stored || [] };
            if (res.rawTableSnapshots) {
              Object.assign(state.klineTableSnapshots, res.rawTableSnapshots);
              renderKlineTableInspector();
            }
            renderLiveDtcList();
            showToast(`อ่านโค้ด FTDI สำเร็จ: ปัจจุบัน ${state.liveDtcsDetailed.active.length} / ประวัติ ${state.liveDtcsDetailed.stored.length} โค้ด`);
          } else {
            showToast((res && res.error) || 'อ่านโค้ด FTDI ไม่สำเร็จ', 'err');
          }
        }
        return;
      }
      if (state.connMode === 'elm-serial' && state.serialMode === 'honda-kline-raw') {
        const rxAct = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES.READ_DTC, 320, 'READ_DTC', true);
        const rxSto = await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES.READ_STORED_DTC, 320, 'READ_STORED_DTC', true);
        const actCodes = Obd.decodeHondaKlineDtcBytes(rxAct, { requireChecksum: true });
        const stoCodes = Obd.decodeHondaKlineDtcBytes(rxSto, { requireChecksum: true });
        state.liveDtcsDetailed = { active: actCodes, stored: stoCodes };
        state.liveDtcs = Array.from(new Set([...actCodes, ...stoCodes]));
        renderLiveDtcList();
        showToast(`อ่านโค้ด Honda K-Line ได้ ${state.liveDtcs.length} โค้ด (ปัจจุบัน ${actCodes.length} / ประวัติ ${stoCodes.length})`);
        return;
      }
      const raw = await sendRealObdCommand('03');
      state.liveDtcs = Obd.decodeDtcResponse(raw);
      renderLiveDtcList();
      showToast(`อ่านโค้ดปัญหาจากรถได้ ${state.liveDtcs.length} โค้ด`);
    });

    $('clearDtcBtn').addEventListener('click', async () => {
      if (state.connMode === 'disconnected') {
        showToast('กรุณาเชื่อมต่อสายจูนก่อนลบโค้ดปัญหา', 'warn');
        return;
      }
      if (state.connMode === 'demo') {
        simulator.clearDtcs();
        state.liveDtcs = [];
        renderLiveDtcList();
        showToast('ลบโค้ดปัญหาในโหมดจำลองเรียบร้อย');
        return;
      }
      if (state.connMode === 'ftdi-live') {
        if (window.ecuAPI && typeof window.ecuAPI.ftdiLiveClearDtcs === 'function') {
          const res = await window.ecuAPI.ftdiLiveClearDtcs();
          if (res && res.ok) {
            state.liveDtcs = (res.dtcs && res.dtcs.combined) || [];
            state.liveDtcsDetailed = res.dtcs ? { active: res.dtcs.active || [], stored: res.dtcs.stored || [] } : { active: [], stored: [] };
            if (res.rawTableSnapshots) {
              Object.assign(state.klineTableSnapshots, res.rawTableSnapshots);
              renderKlineTableInspector();
            }
            renderLiveDtcList();
            showToast('ส่งคำสั่งลบโค้ด Honda K-Line ผ่าน FTDI แล้ว');
          } else {
            showToast((res && res.error) || 'ลบโค้ดไม่สำเร็จ', 'err');
          }
        }
        return;
      }
      if (state.connMode === 'elm-serial' && state.serialMode === 'honda-kline-raw') {
        await sendRawBytesAndRead(Obd.HONDA_KLINE_FRAMES.CLEAR_DTC, 350, 'CLEAR_DTC', true);
        state.liveDtcs = [];
        state.liveDtcsDetailed = { active: [], stored: [] };
        renderLiveDtcList();
        showToast('ส่งคำสั่งลบโค้ด Honda K-Line ไปยัง ECU แล้ว');
        return;
      }
      await sendRealObdCommand('04');
      state.liveDtcs = [];
      renderLiveDtcList();
      showToast('ส่งคำสั่งลบโค้ดปัญหา (Mode 04) ไปยัง ECU แล้ว');
    });

    $('dtcSearchBtn').addEventListener('click', () => {
      const code = $('dtcSearchInput').value.trim();
      if (!code) return;
      const info = lookupDtc(code);
      $('dtcSearchResult').innerHTML = `
        <div><strong class="mono" style="color:var(--amber);">${info.code}</strong> — <strong>${info.title}</strong></div>
        <div style="margin-top:6px; color:var(--muted);">สาเหตุ: ${info.cause}</div>
        <div style="margin-top:4px; color:var(--cyan);">แนวทางตรวจเช็ก: ${info.advice}</div>
      `;
    });
    $('dtcSearchInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('dtcSearchBtn').click();
      }
    });
    window.addEventListener('resize', () => {
      if (state.activeTab === 'logger') renderLiveChart();
    });

    // Connections & Alerts
    $('disconnectAllBtn').addEventListener('click', async () => {
      await disconnectHardware(true);
      showToast('ตัดการเชื่อมต่อสายทั้งหมดแล้ว');
    });

    $('useDemoModeBtn').addEventListener('click', enableDemoMode);
    if ($('topbarAdminSimLiveBtn')) $('topbarAdminSimLiveBtn').addEventListener('click', enableDemoMode);
    if ($('meAdminSimLiveBtn')) $('meAdminSimLiveBtn').addEventListener('click', enableDemoMode);

    $('refreshPortsBtn').addEventListener('click', refreshComPorts);
    $('connectElmSerialBtn').addEventListener('click', connectElmSerial);
    $('connectElmWifiBtn').addEventListener('click', () => connectElmWifi({ isAutoReconnect: false }));
    if ($('autoScanWifiBtn')) $('autoScanWifiBtn').addEventListener('click', autoScanElmWifi);
    const savedWifi = loadSavedWifiProfile();
    if (savedWifi) {
      if ($('wifiHostInput') && savedWifi.host) $('wifiHostInput').value = savedWifi.host;
      if ($('wifiPortInput') && savedWifi.port) $('wifiPortInput').value = String(savedWifi.port);
    }
    if (window.ecuAPI && typeof window.ecuAPI.onElmWifiDisconnected === 'function') {
      window.ecuAPI.onElmWifiDisconnected((ev) => {
        if (state.connMode === 'elm-wifi' && state.wifiAutoReconnectWanted) {
          stopHardwarePollLoop();
          scheduleWifiAutoReconnect((ev && ev.reason) || 'iOS Wi-Fi ตัดการเชื่อมต่อ');
        }
      });
    }
    $('scanJ2534Btn').addEventListener('click', scanJ2534Drivers);
    if ($('scanElmBleBtn')) $('scanElmBleBtn').addEventListener('click', scanElmBleDevices);
    if ($('connectElmBleBtn')) $('connectElmBleBtn').addEventListener('click', connectElmBle);
    if ($('disconnectElmBleBtn')) {
      $('disconnectElmBleBtn').addEventListener('click', async () => {
        await disconnectHardware(true);
        showToast('ตัดการเชื่อมต่อ Bluetooth ELM327 แล้ว');
      });
    }

    if ($('liveFtdiScanBtn')) $('liveFtdiScanBtn').addEventListener('click', scanLiveFtdiDevices);
    if ($('connectFtdiLiveBtn')) $('connectFtdiLiveBtn').addEventListener('click', connectFtdiLive);
    if ($('disconnectFtdiLiveBtn')) {
      $('disconnectFtdiLiveBtn').addEventListener('click', async () => {
        await disconnectHardware(true);
        showToast('ตัดการเชื่อมต่อสาย FTDI แล้ว');
      });
    }

    if ($('onlySupportedToggle')) {
      $('onlySupportedToggle').addEventListener('change', (e) => {
        state.onlySupportedFields = Boolean(e.target.checked);
        try { localStorage.setItem('pronaluedon_only_supported', state.onlySupportedFields ? '1' : '0'); } catch (_) {}
        applySupportedFieldsVisibility();
      });
    }

    if ($('tpsSweepToggleBtn')) {
      $('tpsSweepToggleBtn').addEventListener('click', () => {
        if (!state.tpsSweep) state.tpsSweep = Diag.createTpsSweepSession();
        if (state.tpsSweep.active) {
          state.tpsSweep.active = false;
          renderTpsSweepUI();
          showToast('หยุดการทดสอบลิ้นเร่ง TPS แล้ว');
        } else {
          state.tpsSweep = Diag.createTpsSweepSession();
          state.tpsSweep.active = true;
          renderTpsSweepUI();
          showToast('เริ่มเก็บค่า TPS Sweep — กรุณาบิดคันเร่งช้าๆ 0→100% (แนะนำทำตอนดับเครื่อง)', 'info');
        }
      });
    }
    if ($('tpsSweepResetBtn')) {
      $('tpsSweepResetBtn').addEventListener('click', () => {
        state.tpsSweep = Diag.createTpsSweepSession();
        renderTpsSweepUI();
        showToast('รีเซ็ตผลทดสอบลิ้นเร่ง TPS แล้ว');
      });
    }

    if ($('dashInspectTablesBtn')) {
      $('dashInspectTablesBtn').addEventListener('click', () => {
        if ($('ecuDetails')) {
          $('ecuDetails').open = true;
          $('ecuDetails').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }

    if ($('rescanKlineTablesBtn')) {
      $('rescanKlineTablesBtn').addEventListener('click', async () => {
        if (state.connMode !== 'ftdi-live' || !window.ecuAPI || typeof window.ecuAPI.ftdiLiveRescan !== 'function') {
          showToast('ปุ่มสแกนตารางทั้งหมดใช้งานเมื่อต่อสาย FTDI D2XX', 'warn');
          return;
        }
        const res = await window.ecuAPI.ftdiLiveRescan();
        if (res && res.ok) {
          state.klineTableSnapshots = res.rawTableSnapshots || {};
          state.klineSwitches = res.switches || null;
          state.klineOutputs = res.outputs || null;
          if (Array.isArray(res.supportedFields)) state.supportedFields = new Set(res.supportedFields);
          applyHondaEcuIdentity(res.ecuIdDecoded, res.ecuLookup, {
            protocolLabel: `FTDI D2XX (${res.primaryTable || 'K-Line'})`,
            supportedTables: res.supportedTables || [],
            rawHexLog: (res.scanLog || []).join('\n')
          });
          applySupportedFieldsVisibility();
          showToast(`สแกนตาราง K-Line ใหม่สำเร็จ (${(res.supportedTables || []).join(', ')})`);
        } else {
          showToast((res && res.error) || 'สแกนตารางไม่สำเร็จ', 'err');
        }
      });
    }

    if ($('copyKlineHexBtn')) {
      $('copyKlineHexBtn').addEventListener('click', async () => {
        const snaps = state.klineTableSnapshots || {};
        const lines = Object.keys(snaps).map((k) => `${k} [${snaps[k].status}]: ${snaps[k].rawHex || 'EMPTY'}`);
        if (!lines.length) {
          showToast('ยังไม่มีข้อมูล Hex ให้คัดลอก', 'warn');
          return;
        }
        try {
          await navigator.clipboard.writeText(lines.join('\n'));
          showToast('คัดลอก Raw K-Line Hex ทั้งหมดลงคลิปบอร์ดแล้ว');
        } catch (_) {
          showToast('ไม่สามารถคัดลอกลงคลิปบอร์ดอัตโนมัติได้', 'warn');
        }
      });
    }

    // Inline Bind ECMID Drawer on Dashboard
    if ($('dashOpenBindBtn') && $('dashBindEcmidBox')) {
      $('dashOpenBindBtn').addEventListener('click', () => {
        $('dashBindEcmidBox').classList.toggle('hidden');
      });
    }
    if ($('dashBindCancelBtn') && $('dashBindEcmidBox')) {
      $('dashBindCancelBtn').addEventListener('click', () => {
        $('dashBindEcmidBox').classList.add('hidden');
      });
    }
    if ($('dashBindPartInput')) {
      $('dashBindPartInput').addEventListener('input', () => {
        if (!window.HondaEcuDb) return;
        const parsed = window.HondaEcuDb.parsePartNumber($('dashBindPartInput').value);
        if (parsed.model && $('dashBindModelInput') && !$('dashBindModelInput').value.trim()) {
          $('dashBindModelInput').value = parsed.model;
        }
        if (parsed.defaultRomKb && $('dashBindRomKbSelect')) {
          $('dashBindRomKbSelect').value = String(parsed.defaultRomKb);
        }
      });
    }
    if ($('dashBindSaveBtn')) {
      $('dashBindSaveBtn').addEventListener('click', async () => {
        if (!window.ecuAPI || typeof window.ecuAPI.ecuDbRegister !== 'function') return;
        const ecmidHex = ($('dashBindEcmidValue') && $('dashBindEcmidValue').textContent.trim()) || '';
        const partNumber = ($('dashBindPartInput') && $('dashBindPartInput').value.trim()) || '';
        const model = ($('dashBindModelInput') && $('dashBindModelInput').value.trim()) || '';
        const expectedRomKb = $('dashBindRomKbSelect') && $('dashBindRomKbSelect').value ? Number($('dashBindRomKbSelect').value) : null;
        const res = await window.ecuAPI.ecuDbRegister({ ecmidHex, partNumber, model, expectedRomKb });
        if (!res || !res.ok) {
          showToast((res && res.error) || 'ลงทะเบียนรหัสกล่องไม่สำเร็จ', 'err');
          return;
        }
        state.customEcuDb = res.customDb || {};
        if ($('dashBindEcmidBox')) $('dashBindEcmidBox').classList.add('hidden');
        try { window.dispatchEvent(new CustomEvent('ecuDb:updated')); } catch (_) {}
        if (state.connMode === 'elm-serial' && state.serialMode === 'honda-kline-raw' && state.ftdiLiveMeta && state.ftdiLiveMeta.ecuIdDecoded && window.HondaEcuDb) {
          const dec = state.ftdiLiveMeta.ecuIdDecoded;
          const lkp = window.HondaEcuDb.lookupEcmid(dec.ecmidCompact, state.customEcuDb);
          applyHondaEcuIdentity(dec, lkp, {
            protocolLabel: state.vehicleId.protocol,
            supportedTables: state.ftdiLiveMeta.supportedTables || [],
            rawHexLog: state.vehicleId.rawLog
          });
        }
        showToast(`ลงทะเบียนกล่อง ${res.entry.partNumber} (${res.entry.model}) สำเร็จ!`);
      });
    }

    $('alertSoundToggle').addEventListener('change', (e) => {
      state.alertsEnabledSound = e.target.checked;
    });
    $('clearAlertHistoryBtn').addEventListener('click', () => {
      state.alertHistory = [];
      renderAlertHistory();
      updateCombinedAlertBadge();
    });

    // Health Check & Performance Timer
    $('runHealthCheckBtn').addEventListener('click', () => {
      runHealthCheck();
      if (state.lastHealthReport && state.lastHealthReport.ready) {
        showToast(`ตรวจสุขภาพเสร็จสิ้น — คะแนน ${state.lastHealthReport.score}/100`);
      }
    });

    $('saveHealthToGarageBtn').addEventListener('click', async () => {
      if (!state.lastHealthReport || !state.lastHealthReport.ready) runHealthCheck();
      if (!state.lastHealthReport || !state.lastHealthReport.ready) {
        showToast('ยังไม่มีข้อมูลค่าสดสำหรับบันทึกประวัติ', 'warn');
        return;
      }
      const target = getActiveGarageVehicle() || state.garage.vehicles[0];
      if (!target) {
        showToast('กรุณาเพิ่มรถในหน้า "สมุดรถ My Garage" ก่อนบันทึกประวัติ', 'warn');
        switchTab('garage');
        return;
      }
      target.history = target.history || [];
      target.history.unshift({
        timestamp: state.lastHealthReport.timestamp,
        score: state.lastHealthReport.score,
        overall: state.lastHealthReport.overall,
        overallLevel: state.lastHealthReport.overallLevel,
        dtcCount: state.liveDtcs.length
      });
      await saveGarageData();
      showToast(`บันทึกผลตรวจสุขภาพลงประวัติรถ "${target.name}" แล้ว`);
    });

    $('exportHealthReportBtn').addEventListener('click', async () => {
      if (!state.lastHealthReport || !state.lastHealthReport.ready) runHealthCheck();
      if (!state.lastHealthReport || !state.lastHealthReport.ready) {
        showToast('ยังไม่มีข้อมูลสำหรับส่งออกรายงาน', 'warn');
        return;
      }
      const html = Diag.generateHealthReportHtml(state.lastHealthReport, state.vehicleId, state.liveDtcs, lookupDtc);
      const res = await window.ecuAPI.saveFile({
        title: 'บันทึกรายงานตรวจสุขภาพรถ (.html)',
        defaultPath: `health_report_${Date.now()}.html`,
        filters: [{ name: 'HTML Report (.html)', extensions: ['html'] }],
        isText: true,
        text: html
      });
      if (!res.canceled) showToast(`บันทึกรายงานสุขภาพรถแล้ว: ${res.fileName}`);
    });

    $('resetTimerBtn').addEventListener('click', () => {
      perfTracker.resetTimer();
      renderPerformanceUI();
      showToast('รีเซ็ตตัวจับเวลา 0-100 km/h แล้ว');
    });

    $('resetPeaksBtn').addEventListener('click', () => {
      perfTracker.resetPeaks();
      renderPerformanceUI();
      showToast('ล้างค่าสูงสุด (Peak Recall) แล้ว');
    });

    // My Garage
    $('fillVinFromCableBtn').addEventListener('click', () => {
      const vin = state.vehicleId && state.vehicleId.vin;
      if (!vin || vin.length !== 17) {
        showToast('ยังไม่มีเลข VIN 17 หลักจากการเชื่อมต่อสายจูน', 'warn');
        return;
      }
      $('garageVinInput').value = vin;
    });

    $('addGarageVehicleBtn').addEventListener('click', async () => {
      const name = $('garageNameInput').value.trim();
      if (!name) {
        showToast('กรุณาใส่ชื่อรถหรือรุ่นรถ', 'warn');
        return;
      }
      const plate = $('garagePlateInput').value.trim();
      const vin = $('garageVinInput').value.trim().toUpperCase();
      const shiftRpm = Math.max(2000, Math.min(15000, Number($('garageShiftRpmInput').value) || 9500));
      const newVehicle = {
        id: `veh_${Date.now()}`,
        name,
        vehicleType: 'motorcycle',
        plate,
        vin,
        shiftRpm,
        history: []
      };
      state.garage.vehicles.unshift(newVehicle);
      state.garage.activeVehicleId = newVehicle.id;
      $('garageNameInput').value = '';
      $('garagePlateInput').value = '';
      $('garageVinInput').value = '';
      await saveGarageData();
      showToast(`เพิ่มรถ "${name}" ลงใน My Garage แล้ว`);
    });

    // Fullscreen Sport HUD & Quick Controls
    $('openHudBtn').addEventListener('click', () => {
      $('sportHudOverlay').classList.add('open');
      renderSportHud();
      syncWakeLock();
    });
    const closeHudClean = () => {
      $('sportHudOverlay').classList.remove('open');
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
      syncWakeLock();
    };
    $('closeHudBtn').addEventListener('click', closeHudClean);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if ($('updateCenterModal') && !$('updateCenterModal').classList.contains('hidden')) {
        closeUpdateCenterModal();
        return;
      }
      if ($('licenseInfoModal') && !$('licenseInfoModal').classList.contains('hidden')) {
        closeLicenseInfoModal();
        return;
      }
      if ($('sportHudOverlay').classList.contains('open')) {
        closeHudClean();
      }
    });

    if ($('hudModeTrackBtn')) {
      $('hudModeTrackBtn').addEventListener('click', () => {
        state.hudMode = 'track';
        try { localStorage.setItem('pronaluedon_hud_mode', 'track'); } catch (_) {}
        renderSportHud();
      });
    }
    if ($('hudModeTunerBtn')) {
      $('hudModeTunerBtn').addEventListener('click', () => {
        state.hudMode = 'tuner';
        try { localStorage.setItem('pronaluedon_hud_mode', 'tuner'); } catch (_) {}
        renderSportHud();
      });
    }
    document.querySelectorAll('[data-hud-theme]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const th = btn.dataset.hudTheme;
        if (!['racing', 'cyber', 'day'].includes(th)) return;
        state.hudTheme = th;
        try { localStorage.setItem('pronaluedon_hud_theme', th); } catch (_) {}
        renderSportHud();
      });
    });
    if ($('hudFullscreenBtn')) {
      $('hudFullscreenBtn').addEventListener('click', async () => {
        try {
          if (document.fullscreenElement) {
            await document.exitFullscreen();
          } else if ($('sportHudOverlay') && $('sportHudOverlay').requestFullscreen) {
            await $('sportHudOverlay').requestFullscreen();
          } else if (document.documentElement.requestFullscreen) {
            await document.documentElement.requestFullscreen();
          } else {
            showToast('อุปกรณ์นี้ไม่รองรับการขยายเต็มจออัตโนมัติ (แนะนำเพิ่มลงหน้าจอโฮมบน iPad)', 'warn');
          }
        } catch (_) {
          showToast('ไม่สามารถเปิดโหมดเต็มจอบนอุปกรณ์นี้ได้', 'warn');
        }
      });
    }
    if ($('hudResetPeaksBtn')) {
      $('hudResetPeaksBtn').addEventListener('click', () => {
        perfTracker.resetPeaks();
        perfTracker.resetTimer();
        state.tileMinMax = {};
        state.hudPeakHoldSeg = -1;
        renderPerformanceUI();
        renderSportHud();
        showToast('รีเซ็ตค่าสูงสุด (Peak) และตัวจับเวลา 0–100 แล้ว');
      });
    }

    if ($('wakeLockBtn')) {
      $('wakeLockBtn').addEventListener('click', async () => {
        if (!('wakeLock' in navigator)) {
          showToast('เบราว์เซอร์นี้ไม่รองรับการล็อกหน้าจออัตโนมัติ (รองรับบน Chrome / Edge / Safari iPadOS 16.4+)', 'warn');
          return;
        }
        const curOn = shouldKeepScreenAwake();
        state.wakeLockManual = !curOn;
        await syncWakeLock();
        showToast(state.wakeLockManual ? 'เปิดกันหน้าจอดับแล้ว' : 'ปิดกันหน้าจอดับแล้ว');
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        syncWakeLock();
      }
    });
  }

  function shouldKeepScreenAwake() {
    if (state.wakeLockManual === true) return true;
    if (state.wakeLockManual === false) return false;
    const isRealLive = state.connMode !== 'disconnected' && state.connMode !== 'demo';
    const hudOpen = Boolean($('sportHudOverlay') && $('sportHudOverlay').classList.contains('open'));
    return isRealLive || hudOpen;
  }

  function updateWakeLockButtonUI() {
    const btn = $('wakeLockBtn');
    if (!btn) return;
    const active = Boolean(state.wakeLockSentinel) || shouldKeepScreenAwake();
    btn.classList.toggle('wake-on', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.textContent = active ? 'กันจอดับ: เปิด' : 'กันจอดับ: ปิด';
  }

  async function syncWakeLock() {
    const want = shouldKeepScreenAwake();
    if (!want || document.visibilityState !== 'visible') {
      if (state.wakeLockSentinel) {
        try { await state.wakeLockSentinel.release(); } catch (_) {}
        state.wakeLockSentinel = null;
      }
      updateWakeLockButtonUI();
      return;
    }

    if ('wakeLock' in navigator && !state.wakeLockSentinel) {
      try {
        const sentinel = await navigator.wakeLock.request('screen');
        state.wakeLockSentinel = sentinel;
        sentinel.addEventListener('release', () => {
          if (state.wakeLockSentinel === sentinel) {
            state.wakeLockSentinel = null;
            updateWakeLockButtonUI();
          }
        });
      } catch (_) {
        state.wakeLockSentinel = null;
      }
    }
    updateWakeLockButtonUI();
  }

  function updateThemeButtonLabel() {
    const btn = $('themeToggleBtn');
    if (!btn) return;
    btn.textContent = document.documentElement.dataset.theme === 'dark' ? 'โหมดสว่าง' : 'โหมดมืด';
    if (typeof syncWelcomeThemeButtons === 'function') syncWelcomeThemeButtons();
  }

  const WELCOME_SEEN_KEY = 'pronaluedon_welcome_seen_v1';

  function syncWelcomeThemeButtons() {
    const isDark = document.documentElement.dataset.theme === 'dark';
    if ($('frThemeLightBtn')) $('frThemeLightBtn').classList.toggle('p', !isDark);
    if ($('frThemeDarkBtn')) $('frThemeDarkBtn').classList.toggle('p', isDark);
  }

  async function checkFirstRunFtdiStatus() {
    const card = $('frFtdiCard');
    const badge = $('frFtdiBadge');
    const msg = $('frFtdiMsg');
    const dlBtn = $('frDownloadDriverBtn');
    const rcBtn = $('frRecheckFtdiBtn');
    if (!badge || !msg) return;

    if (!window.ecuAPI || typeof window.ecuAPI.ftdiDiscover !== 'function') {
      if (card) card.className = 'welcome-ftdi-box';
      badge.className = 'st-pill st-mute';
      badge.textContent = 'Web Mode';
      msg.textContent = 'บนเว็บสามารถใช้งานโหมดจำลอง (Demo) หรือสาย ELM327 COM ได้ทันที';
      if (dlBtn) dlBtn.classList.add('hidden');
      return;
    }

    if (rcBtn) rcBtn.disabled = true;
    badge.className = 'st-pill st-mute';
    badge.textContent = 'กำลังตรวจเช็ก...';
    try {
      const res = await window.ecuAPI.ftdiDiscover();
      if (res && res.dllLoaded) {
        const devs = res.devices || [];
        if (card) card.className = 'welcome-ftdi-box is-ok';
        badge.className = 'st-pill st-ok';
        badge.textContent = devs.length ? `พร้อมใช้งาน (${devs.length} สาย)` : 'ไดรเวอร์พร้อม';
        msg.textContent = devs.length
          ? `ตรวจพบ ftd2xx.dll และสาย FTDI พร้อมใช้งาน (${devs.map((d) => d.description).join(', ')})`
          : 'ตรวจพบไดรเวอร์ FTDI D2XX (ftd2xx.dll) ในเครื่องเรียบร้อย — เสียบสายแล้วกดเชื่อมต่อได้เลย';
        if (dlBtn) dlBtn.classList.add('hidden');
      } else {
        if (card) card.className = 'welcome-ftdi-box is-warn';
        badge.className = 'st-pill st-bad';
        badge.textContent = 'ยังไม่มีไดรเวอร์';
        msg.textContent = 'ยังไม่พบไดรเวอร์ ftd2xx.dll บน Windows — แนะนำติดตั้งไดรเวอร์ FTDI D2XX เพื่ออ่านค่าสดและอัดไฟล์ได้อย่างเสถียรที่สุด';
        if (dlBtn) dlBtn.classList.remove('hidden');
      }
    } catch (_) {
      if (card) card.className = 'welcome-ftdi-box is-warn';
      badge.className = 'st-pill st-bad';
      badge.textContent = 'ตรวจสอบไม่ได้';
      if (dlBtn) dlBtn.classList.remove('hidden');
    } finally {
      if (rcBtn) rcBtn.disabled = false;
    }
  }

  function openFirstRunWelcome() {
    const modal = $('firstRunModal');
    if (!modal) return;
    const rc = window.ReleaseConfig;
    if (rc && $('frVersionBadge')) $('frVersionBadge').textContent = `v${rc.APP_VERSION || '1.1.0'}`;
    syncWelcomeThemeButtons();
    modal.classList.remove('hidden');
    checkFirstRunFtdiStatus();
  }

  function closeFirstRunWelcome() {
    const modal = $('firstRunModal');
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    const dontShow = $('frDontShowAgain') ? $('frDontShowAgain').checked : true;
    try {
      localStorage.setItem(WELCOME_SEEN_KEY, dontShow ? '1' : '0');
    } catch (_) {}
  }

  function bindWelcomeModalEvents() {
    if ($('frRecheckFtdiBtn')) {
      $('frRecheckFtdiBtn').addEventListener('click', checkFirstRunFtdiStatus);
    }
    const setWelcomeTheme = (th) => {
      document.documentElement.dataset.theme = th === 'dark' ? 'dark' : 'light';
      updateThemeButtonLabel();
      if (state.activeTab === 'logger') renderLiveChart();
      try { localStorage.setItem('pronaluedon_theme_v2', th === 'dark' ? 'dark' : 'light'); } catch (_) {}
    };
    if ($('frThemeLightBtn')) $('frThemeLightBtn').addEventListener('click', () => setWelcomeTheme('light'));
    if ($('frThemeDarkBtn')) $('frThemeDarkBtn').addEventListener('click', () => setWelcomeTheme('dark'));

    if ($('frStartDemoBtn')) {
      $('frStartDemoBtn').addEventListener('click', async () => {
        closeFirstRunWelcome();
        await enableDemoMode();
      });
    }
    if ($('frGoConnectBtn')) {
      $('frGoConnectBtn').addEventListener('click', () => {
        closeFirstRunWelcome();
        switchTab('settings');
        if (window.ecuAPI && window.ecuAPI.isDesktop) scanLiveFtdiDevices();
      });
    }
    if ($('frCloseStartBtn')) {
      $('frCloseStartBtn').addEventListener('click', closeFirstRunWelcome);
    }
    if ($('firstRunModal')) {
      $('firstRunModal').addEventListener('click', (e) => {
        if (e.target === $('firstRunModal')) closeFirstRunWelcome();
      });
    }
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && $('firstRunModal') && !$('firstRunModal').classList.contains('hidden')) {
        closeFirstRunWelcome();
      }
    });
    if ($('reopenWelcomeModalBtn')) {
      $('reopenWelcomeModalBtn').addEventListener('click', openFirstRunWelcome);
    }
  }

  function escapeHtmlSafe(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function initDownloadCenter() {
    if (window.ecuAPI && window.ecuAPI.isDesktop) return;
    const rc = window.ReleaseConfig;
    const verBadge = $('dlVersionBadge');
    const sourceMeta = $('dlSourceMeta');
    const statusHint = $('dlStatusHint');
    const primaryBtn = $('dlPrimaryExeBtn');
    const ghLink = $('dlGithubReleasesLink');
    const changelogList = $('dlChangelogList');

    if (rc && changelogList && Array.isArray(rc.CHANGELOGS)) {
      changelogList.innerHTML = rc.CHANGELOGS.map((entry) => (
        `<div class="dl-changelog-item">` +
          `<div class="row" style="justify-content:space-between; flex-wrap:wrap; gap:8px;">` +
            `<strong>v${escapeHtmlSafe(entry.version)} — ${escapeHtmlSafe(entry.title)}</strong>` +
            `<span class="muted mono">${escapeHtmlSafe(entry.date)}</span>` +
          `</div>` +
          `<ul>${(entry.items || []).map((it) => `<li>${escapeHtmlSafe(it)}</li>`).join('')}</ul>` +
        `</div>`
      )).join('');
    }

    if (!primaryBtn || !sourceMeta) return;

    const enableDownload = (href, label, metaText, hintText) => {
      primaryBtn.href = href;
      primaryBtn.setAttribute('download', '');
      primaryBtn.setAttribute('aria-disabled', 'false');
      primaryBtn.textContent = label;
      sourceMeta.textContent = metaText;
      if (statusHint && hintText) statusHint.textContent = hintText;
    };

    try {
      const res = await fetch('/api/release-info', { cache: 'no-store' });
      if (res.ok) {
        const info = await res.json();
        if (verBadge && info.appVersion) {
          verBadge.textContent = `v${(info.local && info.local.version) || info.appVersion}`;
        }
        if (ghLink && info.githubConfigured && info.githubReleasesUrl) {
          ghLink.href = info.githubReleasesUrl;
          ghLink.classList.remove('hidden');
        }
        if (info.local && info.local.available && info.local.downloadUrl) {
          enableDownload(
            info.local.downloadUrl,
            `ดาวน์โหลดตัวติดตั้ง (.exe) • ${info.local.sizeMb} MB`,
            `พร้อมดาวน์โหลดทันทีจากเครื่องโฮสต์: ${info.local.fileName} (v${info.local.version} • ${info.local.sizeMb} MB)`,
            'คลิกปุ่มด้านขวาเพื่อดาวน์โหลดไฟล์ .exe ไปติดตั้งบน Windows 64-bit ได้เลยครับ'
          );
          return;
        }
      }
    } catch (_) {}

    if (rc && rc.isGithubConfigured()) {
      const releasesPage = rc.getGithubReleasesPageUrl();
      if (ghLink) {
        ghLink.href = releasesPage;
        ghLink.classList.remove('hidden');
      }
      try {
        const ghRes = await fetch(rc.getGithubLatestApiUrl());
        if (ghRes.ok) {
          const rel = await ghRes.json();
          const exeAsset = Array.isArray(rel.assets)
            ? rel.assets.find((a) => /\.exe$/i.test(a.name || '') && !/blockmap/i.test(a.name || ''))
            : null;
          if (exeAsset && exeAsset.browser_download_url) {
            const ver = String(rel.tag_name || rc.APP_VERSION).replace(/^v/i, '');
            const mb = Math.round((Number(exeAsset.size || 0) / (1024 * 1024)) * 10) / 10;
            if (verBadge) verBadge.textContent = `v${ver}`;
            enableDownload(
              exeAsset.browser_download_url,
              `ดาวน์โหลดจาก GitHub (.exe) • ${mb > 0 ? `${mb} MB` : 'v' + ver}`,
              `พร้อมดาวน์โหลดจาก GitHub Releases: ${exeAsset.name} (v${ver})`,
              'ดาวน์โหลดตรงจาก GitHub Releases 24 ชม. พร้อมอัปเดตอัตโนมัติในโปรแกรม'
            );
            return;
          }
        }
      } catch (_) {}
      enableDownload(
        releasesPage,
        'ไปยังหน้าดาวน์โหลด GitHub Releases',
        `เปิดหน้า Releases บน GitHub (${rc.GITHUB_OWNER}/${rc.GITHUB_REPO}) เพื่อโหลดเวอร์ชันล่าสุด`,
        'สามารถดาวน์โหลดไฟล์ .exe ได้จากหน้า GitHub Releases โดยตรง'
      );
      return;
    }

    if (verBadge && rc) verBadge.textContent = `v${rc.APP_VERSION}`;
    primaryBtn.href = '#tab-download';
    primaryBtn.setAttribute('aria-disabled', 'true');
    sourceMeta.textContent = 'ยังไม่ได้บิลด์ไฟล์ .exe ในเครื่อง หรือยังไม่ได้ตั้งค่า GitHub Releases';
    if (statusHint) {
      statusHint.textContent = 'รันคำสั่ง "npm run dist:win" เพื่อสร้างไฟล์ .exe ในโฟลเดอร์ release/ หรือตั้งค่า GitHub Repo ตามไฟล์ RELEASE_GUIDE.md';
    }
  }

  function formatThaiDate(ms) {
    if (!ms) return 'ถาวร (ไม่มีวันหมดอายุ)';
    try {
      return new Date(Number(ms)).toLocaleDateString('th-TH', { year: 'numeric', month: 'short', day: 'numeric' });
    } catch (_) {
      return '-';
    }
  }

  let latestLicenseStatus = null;
  let licenseExpiryDismissed = false;

  function showLockError(msg) {
    const box = $('lockErrorMsg');
    if (!box) return;
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function maybeOpenFirstRunIfUnseen() {
    if (!window.ecuAPI || !window.ecuAPI.isDesktop) return;
    let seen = false;
    try { seen = localStorage.getItem(WELCOME_SEEN_KEY) === '1'; } catch (_) {}
    if (!seen) {
      setTimeout(() => openFirstRunWelcome(), 180);
    }
  }

  function applyLicenseStatus(st) {
    if (!st) return;
    latestLicenseStatus = st;
    if (!window.ecuAPI || !window.ecuAPI.isDesktop) return;

    const lockEl = $('hwidLockScreen');
    const licBtn = $('topbarLicenseBtn');
    const expBanner = $('licenseExpiryBanner');
    const rc = window.ReleaseConfig;

    if ($('lockVersionBadge') && rc) $('lockVersionBadge').textContent = `v${rc.APP_VERSION || '1.2.0'}`;
    if ($('lockHwidValue')) $('lockHwidValue').textContent = st.hwid || '-';
    if ($('lockMachineLabel')) $('lockMachineLabel').textContent = st.machineLabel || '-';

    if ($('licModalHwid')) $('licModalHwid').textContent = st.hwid || '-';
    if ($('licModalCustomer')) $('licModalCustomer').textContent = st.customer || '-';
    if ($('licModalId')) $('licModalId').textContent = st.licenseId || '-';
    if ($('licModalPlan')) {
      $('licModalPlan').textContent = st.isLifetime
        ? 'ถาวร (Lifetime)'
        : (st.months ? `${st.months} เดือน` : '-');
    }
    if ($('licModalExpiry')) {
      $('licModalExpiry').textContent = st.isLifetime
        ? 'ถาวร (ไม่มีวันหมดอายุ)'
        : `${formatThaiDate(st.expiresAt)} (เหลือ ${st.daysRemaining != null ? st.daysRemaining : 0} วัน)`;
    }
    if ($('licModalStatusPill')) {
      const pill = $('licModalStatusPill');
      if (st.activated) {
        pill.className = st.expiringSoon ? 'st-pill st-bad' : 'st-pill st-ok';
        pill.textContent = st.expiringSoon ? `ใกล้หมดอายุ (${st.daysRemaining} วัน)` : 'ใช้งานปกติ';
      } else {
        pill.className = 'st-pill st-bad';
        pill.textContent = 'ยังไม่ได้เปิดใช้งาน';
      }
    }

    if (st.activated) {
      if (lockEl) lockEl.classList.add('hidden');
      showLockError('');
      if (licBtn) {
        licBtn.classList.remove('hidden');
        licBtn.classList.toggle('is-expiring', Boolean(st.expiringSoon));
        licBtn.textContent = st.isLifetime
          ? '★ ถาวร'
          : `เหลือ ${st.daysRemaining != null ? st.daysRemaining : 0} วัน`;
      }
      if (expBanner && $('licenseExpiryBannerText')) {
        const showExp = Boolean(st.expiringSoon) && !licenseExpiryDismissed;
        expBanner.classList.toggle('hidden', !showExp);
        if (showExp) {
          $('licenseExpiryBannerText').textContent = `License Key ของคุณเหลืออีก ${st.daysRemaining} วัน (หมดอายุ ${formatThaiDate(st.expiresAt)}) — แนะนำต่ออายุก่อนหมดเวลา`;
        }
      }
    } else {
      if (lockEl) lockEl.classList.remove('hidden');
      if ($('firstRunModal')) $('firstRunModal').classList.add('hidden');
      if (licBtn) licBtn.classList.add('hidden');
      if (expBanner) expBanner.classList.add('hidden');
      if (st.error) {
        showLockError(st.error);
      } else {
        showLockError('');
      }
    }
  }

  function openLicenseInfoModal() {
    if ($('licenseInfoModal')) {
      if (latestLicenseStatus) applyLicenseStatus(latestLicenseStatus);
      $('licenseInfoModal').classList.remove('hidden');
    }
  }

  function closeLicenseInfoModal() {
    if ($('licenseInfoModal')) $('licenseInfoModal').classList.add('hidden');
  }

  async function initLicenseGate() {
    if (!window.ecuAPI || !window.ecuAPI.isDesktop || typeof window.ecuAPI.licenseGetStatus !== 'function') return;

    const refreshStatus = async () => {
      try {
        const st = await window.ecuAPI.licenseGetStatus();
        applyLicenseStatus(st);
        return st;
      } catch (_) {
        return null;
      }
    };

    const st = await refreshStatus();
    if (st && st.activated) {
      maybeOpenFirstRunIfUnseen();
    }

    if ($('lockCopyHwidBtn')) {
      $('lockCopyHwidBtn').addEventListener('click', async () => {
        const val = ($('lockHwidValue') && $('lockHwidValue').textContent.trim()) || '';
        if (!val || val === '-') return;
        try {
          await navigator.clipboard.writeText(val);
          $('lockCopyHwidBtn').textContent = 'คัดลอก HWID แล้ว!';
          setTimeout(() => { $('lockCopyHwidBtn').textContent = 'คัดลอกรหัส HWID ส่งแอดมิน'; }, 1500);
          showToast(`คัดลอก HWID (${val}) แล้ว — ส่งให้แอดมินออกคีย์ได้เลย`);
        } catch (_) {}
      });
    }

    if ($('lockActivateBtn')) {
      $('lockActivateBtn').addEventListener('click', async () => {
        const key = ($('lockKeyInput') && $('lockKeyInput').value.trim()) || '';
        if (!key) {
          showLockError('กรุณาวางรหัส License Key (ขึ้นต้นด้วย PND2.) ก่อนครับ');
          return;
        }
        $('lockActivateBtn').disabled = true;
        try {
          const res = await window.ecuAPI.licenseActivate(key);
          if (!res || !res.ok) {
            showLockError((res && res.error) || 'รหัส License Key ไม่ถูกต้อง');
            if (res && res.status) applyLicenseStatus(res.status);
            return;
          }
          if ($('lockKeyInput')) $('lockKeyInput').value = '';
          applyLicenseStatus(res.status);
          const s = res.status || {};
          const planLbl = s.isLifetime ? 'ถาวร (Lifetime)' : `${s.months || ''} เดือน (เหลือ ${s.daysRemaining} วัน)`;
          showToast(`เข้าสู่ระบบสำเร็จ! ยินดีต้อนรับ ${s.customer || ''} • สิทธิ์ ${planLbl}`);
          maybeOpenFirstRunIfUnseen();
        } finally {
          $('lockActivateBtn').disabled = false;
        }
      });
    }

    if ($('lockOpenUpdateBtn')) {
      $('lockOpenUpdateBtn').addEventListener('click', () => {
        if (typeof openUpdateCenterModal === 'function') openUpdateCenterModal();
      });
    }

    if ($('topbarLicenseBtn')) $('topbarLicenseBtn').addEventListener('click', openLicenseInfoModal);
    if ($('licModalCloseBtn')) $('licModalCloseBtn').addEventListener('click', closeLicenseInfoModal);
    if ($('expiryRenewOpenBtn')) {
      $('expiryRenewOpenBtn').addEventListener('click', openLicenseInfoModal);
    }
    if ($('expiryBannerDismissBtn') && $('licenseExpiryBanner')) {
      $('expiryBannerDismissBtn').addEventListener('click', () => {
        licenseExpiryDismissed = true;
        $('licenseExpiryBanner').classList.add('hidden');
      });
    }

    if ($('licModalCopyHwidBtn')) {
      $('licModalCopyHwidBtn').addEventListener('click', async () => {
        const val = ($('licModalHwid') && $('licModalHwid').textContent.trim()) || '';
        if (!val || val === '-') return;
        try {
          await navigator.clipboard.writeText(val);
          showToast(`คัดลอก HWID (${val}) แล้ว`);
        } catch (_) {}
      });
    }

    if ($('licRenewBtn')) {
      $('licRenewBtn').addEventListener('click', async () => {
        const key = ($('licRenewInput') && $('licRenewInput').value.trim()) || '';
        if (!key) {
          showToast('กรุณาวางคีย์ใหม่ก่อนกดยืนยัน', 'warn');
          return;
        }
        const res = await window.ecuAPI.licenseActivate(key);
        if (!res || !res.ok) {
          showToast((res && res.error) || 'คีย์ไม่ถูกต้อง', 'err');
          return;
        }
        if ($('licRenewInput')) $('licRenewInput').value = '';
        licenseExpiryDismissed = false;
        applyLicenseStatus(res.status);
        const s = res.status;
        showToast(s.isLifetime ? 'อัปเดตสิทธิ์เป็น ★ ถาวร เรียบร้อย!' : `ต่ออายุสำเร็จ! เหลือ ${s.daysRemaining} วัน`);
      });
    }

    if ($('licDeactivateBtn')) {
      $('licDeactivateBtn').addEventListener('click', async () => {
        const ok = window.confirm('ต้องการออกจากระบบและถอด License Key ออกจากเครื่องนี้หรือไม่?\n(ต้องกรอกคีย์ใหม่อีกครั้งเพื่อเข้าใช้งาน)');
        if (!ok) return;
        await disconnectHardware(true);
        const res = await window.ecuAPI.licenseDeactivate();
        closeLicenseInfoModal();
        if (res && res.status) applyLicenseStatus(res.status);
      });
    }

    if ($('licenseInfoModal')) {
      $('licenseInfoModal').addEventListener('click', (e) => {
        if (e.target === $('licenseInfoModal')) closeLicenseInfoModal();
      });
    }

    setInterval(refreshStatus, 10 * 60 * 1000);
  }

  function openUpdateCenterModal() {
    if ($('updateCenterModal')) {
      $('updateCenterModal').classList.remove('hidden');
    }
  }

  function closeUpdateCenterModal() {
    if ($('updateCenterModal')) {
      $('updateCenterModal').classList.add('hidden');
    }
  }

  function initDesktopUpdaterUI() {
    const isDesktop = Boolean(window.ecuAPI && window.ecuAPI.isDesktop);
    const hasUpdater = Boolean(window.ecuAPI && typeof window.ecuAPI.updaterGetState === 'function');

    const banner = $('appUpdateBanner');
    const bannerText = $('updateBannerText');
    const bannerBarWrap = $('updateBannerBarWrap');
    const bannerBarFill = $('updateBannerBarFill');
    const bannerDlBtn = $('updateBannerDownloadBtn');
    const bannerInstallBtn = $('updateBannerInstallBtn');
    const bannerDismissBtn = $('updateBannerDismissBtn');

    const verLabel = $('appCurrentVersionLabel');
    const statusText = $('appUpdateStatusText');
    const progWrap = $('settingsUpdateProgressWrap');
    const progFill = $('settingsUpdateProgressFill');
    const progPct = $('settingsUpdateProgressPct');
    const checkBtn = $('checkUpdateBtn');
    const dlBtn = $('downloadUpdateBtn');
    const installBtn = $('installUpdateBtn');
    const relBtn = $('openReleasesBtn');

    let dismissedVersion = '';
    const rc = window.ReleaseConfig;

    const renderChangelogIntoModal = (changelogs) => {
      const listEl = $('updChangelogList');
      if (!listEl) return;
      const items = Array.isArray(changelogs) && changelogs.length
        ? changelogs
        : ((rc && rc.CHANGELOGS) || []);
      listEl.innerHTML = items.map((entry) => (
        `<div class="dl-changelog-item">` +
          `<div class="row" style="justify-content:space-between; gap:8px;">` +
            `<strong>v${escapeHtmlSafe(entry.version)} — ${escapeHtmlSafe(entry.title)}</strong>` +
            `<span class="muted mono">${escapeHtmlSafe(entry.date)}</span>` +
          `</div>` +
          `<ul>${(entry.items || []).map((it) => `<li>${escapeHtmlSafe(it)}</li>`).join('')}</ul>` +
        `</div>`
      )).join('');
    };

    const applyUpdaterState = (st) => {
      if (!st) return;
      const curVer = st.currentVersion || (rc && rc.APP_VERSION) || '1.2.0';
      if (verLabel) verLabel.textContent = `v${curVer}`;
      if (statusText) statusText.textContent = st.message || 'พร้อมตรวจสอบการอัปเดต';

      const pct = Math.max(0, Math.min(100, Number(st.percent) || 0));
      const isAvailable = st.phase === 'available';
      const isDownloading = st.phase === 'downloading';
      const isDownloaded = st.phase === 'downloaded';
      const hasCustomDl = Boolean(st.customDownloadUrl && isAvailable);
      const hasNew = isAvailable || isDownloading || isDownloaded;

      if ($('topbarUpdateLabel')) {
        $('topbarUpdateLabel').textContent = hasNew
          ? `v${curVer} • มีอัปเดต v${st.availableVersion || ''}!`
          : `v${curVer} • อัปเดต`;
      }
      if ($('topbarUpdateBtn')) $('topbarUpdateBtn').classList.toggle('has-update', hasNew);
      if ($('topbarUpdateDot')) $('topbarUpdateDot').classList.toggle('hidden', !hasNew);

      if ($('updModalCurVer')) $('updModalCurVer').textContent = `v${curVer}`;
      if ($('updModalLatestVer')) {
        $('updModalLatestVer').textContent = st.availableVersion
          ? `v${st.availableVersion}`
          : (st.phase === 'not-available' ? `v${curVer} (ล่าสุดแล้ว)` : 'ยังไม่ได้ตรวจสอบ');
      }
      if ($('updModalStatusPill')) {
        $('updModalStatusPill').textContent = hasNew ? `แนะนำอัปเดต v${st.availableVersion || ''}` : `v${curVer}`;
      }

      const recCard = $('updRecommendCard');
      if (recCard && $('updRecommendTitle') && $('updRecommendMsg')) {
        recCard.classList.remove('is-recommend', 'is-latest');
        if (hasNew) {
          recCard.classList.add('is-recommend');
          $('updRecommendTitle').textContent = `แนะนำให้อัปเดตเป็น v${st.availableVersion || 'ใหม่'}!`;
          $('updRecommendMsg').textContent = st.message || 'พบเวอร์ชันใหม่ที่มีการปรับปรุงความเสถียรและฟีเจอร์เพิ่มเติม';
        } else if (st.phase === 'not-available') {
          recCard.classList.add('is-latest');
          $('updRecommendTitle').textContent = 'คุณกำลังใช้งานเวอร์ชันล่าสุดแล้ว';
          $('updRecommendMsg').textContent = `เวอร์ชัน v${curVer} เป็นเวอร์ชันล่าสุดในขณะนี้`;
        } else {
          $('updRecommendTitle').textContent = `เวอร์ชันปัจจุบัน: ProNaluedon Moto v${curVer}`;
          $('updRecommendMsg').textContent = st.message || 'กดปุ่ม "ตรวจหาอัปเดตตอนนี้" เพื่อตรวจสอบเวอร์ชันล่าสุด';
        }
      }

      if ($('updCustomUrlInput') && st.customServerUrl && !$('updCustomUrlInput').value) {
        $('updCustomUrlInput').value = st.customServerUrl;
      }
      if ($('updModalProgWrap') && $('updModalProgFill') && $('updModalProgPct')) {
        $('updModalProgWrap').classList.toggle('hidden', !isDownloading);
        $('updModalProgFill').style.width = `${pct}%`;
        $('updModalProgPct').textContent = `${pct}%`;
      }
      if ($('updModalCheckBtn')) $('updModalCheckBtn').disabled = st.phase === 'checking' || isDownloading;
      if ($('updModalDownloadBtn')) $('updModalDownloadBtn').classList.toggle('hidden', !(isAvailable && st.githubConfigured && st.isPackaged));
      if ($('updModalCustomDlBtn')) $('updModalCustomDlBtn').classList.toggle('hidden', !hasCustomDl);
      if ($('updModalInstallBtn')) $('updModalInstallBtn').classList.toggle('hidden', !isDownloaded);

      renderChangelogIntoModal(st.changelogs);

      if (progWrap && progFill && progPct) {
        progWrap.classList.toggle('hidden', !isDownloading);
        progFill.style.width = `${pct}%`;
        progPct.textContent = `${pct}%`;
      }
      if (checkBtn) checkBtn.disabled = st.phase === 'checking' || isDownloading;
      if (dlBtn) dlBtn.classList.toggle('hidden', !(isAvailable && st.githubConfigured && st.isPackaged));
      if (installBtn) installBtn.classList.toggle('hidden', !isDownloaded);

      if (isDesktop && banner && bannerText) {
        const shouldShow = (isAvailable || isDownloading || isDownloaded)
          && (!dismissedVersion || dismissedVersion !== st.availableVersion || isDownloaded || isDownloading);
        banner.classList.toggle('hidden', !shouldShow);
        if (shouldShow) {
          bannerText.textContent = isDownloaded
            ? `ดาวน์โหลด ProNaluedon Moto v${st.availableVersion} เสร็จแล้ว! พร้อมรีสตาร์ตเพื่อติดตั้ง`
            : isDownloading
              ? `กำลังดาวน์โหลดอัปเดต v${st.availableVersion} (${pct}%)...`
              : `แนะนำให้อัปเดต: พบ ProNaluedon Moto v${st.availableVersion} (คุณใช้ v${curVer})`;
        }
        if (bannerBarWrap && bannerBarFill) {
          bannerBarWrap.classList.toggle('hidden', !isDownloading);
          bannerBarFill.style.width = `${pct}%`;
        }
        if (bannerDlBtn) bannerDlBtn.classList.toggle('hidden', !(isAvailable && st.githubConfigured && st.isPackaged));
        if (bannerInstallBtn) bannerInstallBtn.classList.toggle('hidden', !isDownloaded);
      }
    };

    if ($('topbarUpdateBtn')) $('topbarUpdateBtn').addEventListener('click', openUpdateCenterModal);
    if ($('updModalCloseBtn')) $('updModalCloseBtn').addEventListener('click', closeUpdateCenterModal);
    if ($('updateCenterModal')) {
      $('updateCenterModal').addEventListener('click', (e) => {
        if (e.target === $('updateCenterModal')) closeUpdateCenterModal();
      });
    }

    if (!hasUpdater) {
      applyUpdaterState({
        currentVersion: (rc && rc.APP_VERSION) || '1.2.0',
        phase: 'web',
        message: 'บนเว็บโหลดเวอร์ชันล่าสุดอัตโนมัติเสมอ หรือโหลด .exe สำหรับ Windows ในแท็บ "ดาวน์โหลด .exe"'
      });
      return;
    }

    window.ecuAPI.onUpdaterStatus(applyUpdaterState);
    window.ecuAPI.updaterGetState().then(applyUpdaterState).catch(() => {});

    const triggerCheck = async () => {
      dismissedVersion = '';
      if (!isDesktop) {
        try {
          const r = await fetch('/api/release-info', { cache: 'no-store' });
          if (r.ok) {
            const info = await r.json();
            applyUpdaterState({
              currentVersion: (rc && rc.APP_VERSION) || '1.2.0',
              availableVersion: (info.local && info.local.version) || info.appVersion,
              phase: 'not-available',
              message: `เซิร์ฟเวอร์ล่าสุด: v${(info.local && info.local.version) || info.appVersion}`
            });
            showToast('ตรวจสอบเวอร์ชันล่าสุดแล้ว');
          }
        } catch (_) {}
        return;
      }
      const res = await window.ecuAPI.updaterCheck();
      if (res && res.state) applyUpdaterState(res.state);
      if (res && res.message) showToast(res.message, res.ok ? 'info' : 'warn');
    };
    const triggerDownload = async () => {
      const res = await window.ecuAPI.updaterDownload();
      if (res && res.state) applyUpdaterState(res.state);
    };
    const triggerInstall = async () => {
      await window.ecuAPI.updaterInstall();
    };

    if (checkBtn) checkBtn.addEventListener('click', triggerCheck);
    if ($('updModalCheckBtn')) $('updModalCheckBtn').addEventListener('click', triggerCheck);
    if (dlBtn) dlBtn.addEventListener('click', triggerDownload);
    if ($('updModalDownloadBtn')) $('updModalDownloadBtn').addEventListener('click', triggerDownload);
    if (installBtn) installBtn.addEventListener('click', triggerInstall);
    if ($('updModalInstallBtn')) $('updModalInstallBtn').addEventListener('click', triggerInstall);
    if (bannerDlBtn) bannerDlBtn.addEventListener('click', triggerDownload);
    if (bannerInstallBtn) bannerInstallBtn.addEventListener('click', triggerInstall);
    if ($('updModalCustomDlBtn')) {
      $('updModalCustomDlBtn').addEventListener('click', async () => {
        if (typeof window.ecuAPI.updaterOpenCustomDownload === 'function') {
          await window.ecuAPI.updaterOpenCustomDownload();
        }
      });
    }
    if ($('updSaveUrlBtn') && typeof window.ecuAPI.updaterSetServerUrl === 'function') {
      $('updSaveUrlBtn').addEventListener('click', async () => {
        const val = ($('updCustomUrlInput') && $('updCustomUrlInput').value.trim()) || '';
        const res = await window.ecuAPI.updaterSetServerUrl(val);
        if (!res || !res.ok) {
          showToast((res && res.error) || 'URL ไม่ถูกต้อง', 'err');
          return;
        }
        applyUpdaterState(res.state);
        showToast(val ? `บันทึก URL เซิร์ฟเวอร์อัปเดตและแจ้งเตือนแล้ว` : 'ล้าง URL เซิร์ฟเวอร์กำหนดเองแล้ว');
        if (typeof pollAdminAnnouncements === 'function') pollAdminAnnouncements();
        if (val) await triggerCheck();
      });
    }
    if (bannerDismissBtn) {
      bannerDismissBtn.addEventListener('click', async () => {
        const cur = await window.ecuAPI.updaterGetState().catch(() => null);
        dismissedVersion = (cur && cur.availableVersion) || 'dismissed';
        if (banner) banner.classList.add('hidden');
      });
    }
    const openGh = async () => {
      const res = await window.ecuAPI.updaterOpenReleases();
      if (res && !res.ok && res.error) showToast(res.error, 'warn');
    };
    if (relBtn) relBtn.addEventListener('click', openGh);
    if ($('updModalGhBtn')) $('updModalGhBtn').addEventListener('click', openGh);
  }

  // ---------- Unified Single-Cable Hub & Auto-Reconnect ----------
  async function findAuthorizedSavedPort() {
    if (!('serial' in navigator) || typeof navigator.serial.getPorts !== 'function') return null;
    try {
      const ports = await navigator.serial.getPorts();
      if (!Array.isArray(ports) || !ports.length) return null;
      const saved = getSavedSerialMeta();
      if (saved && (saved.usbVendorId || saved.usbProductId)) {
        const match = ports.find((p) => {
          const info = typeof p.getInfo === 'function' ? p.getInfo() : {};
          return Number(info.usbVendorId || 0) === Number(saved.usbVendorId || 0)
            && Number(info.usbProductId || 0) === Number(saved.usbProductId || 0);
        });
        if (match) return match;
      }
      return ports.length === 1 ? ports[0] : null;
    } catch (_) {
      return null;
    }
  }

  function scheduleSerialAutoReconnect(delayMs = 2500) {
    if (!state.autoReconnectWanted) return;
    if (autoReconnectTimer) clearTimeout(autoReconnectTimer);
    autoReconnectTimer = setTimeout(async () => {
      autoReconnectTimer = null;
      if (!state.autoReconnectWanted || state.connMode !== 'disconnected' || state.exclusiveSerialBusy) return;
      const port = await findAuthorizedSavedPort();
      if (port) {
        appendSerialLog('ตรวจพบสายที่บันทึกไว้ — กำลังต่อสายใหม่อัตโนมัติ...');
        const ok = await connectElmSerial({ preselectedPort: port, silent: true });
        if (!ok && state.autoReconnectWanted) scheduleSerialAutoReconnect(3500);
      } else if (state.autoReconnectWanted) {
        scheduleSerialAutoReconnect(3500);
      }
    }, delayMs);
  }

  async function handleUnexpectedSerialDrop(reason = '') {
    if (state.connMode !== 'elm-serial' || state.exclusiveSerialBusy) return;
    appendSerialLog(`สาย Serial หลุดการเชื่อมต่อ${reason ? ` (${reason})` : ''} — เปิดโหมดต่อสายใหม่อัตโนมัติ`);
    state.autoReconnectWanted = true;
    await disconnectHardware(false, { keepAutoReconnect: true });
    setConnStatus('disconnected', 'สายหลุด — รอเสียบสายต่อใหม่อัตโนมัติ', 'bad');
    showToast('สายจูนหลุด! เสียบสายกลับเข้าไป ระบบจะเชื่อมต่อให้อัตโนมัติ', 'warn');
    scheduleSerialAutoReconnect(2000);
  }

  async function tryAutoConnectRememberedSerial() {
    if (window.ecuAPI && window.ecuAPI.isDesktop) return false;
    if (state.connMode !== 'disconnected' || state.pollingBusy) return false;
    const saved = getSavedSerialMeta();
    if (!saved) return false;
    const port = await findAuthorizedSavedPort();
    if (!port) return false;
    appendSerialLog('พบสายที่เคยเชื่อมต่อไว้ — กำลังเชื่อมต่อให้อัตโนมัติ...');
    return connectElmSerial({ preselectedPort: port, silent: true });
  }

  function initUnifiedCableHub() {
    if ('serial' in navigator && typeof navigator.serial.addEventListener === 'function') {
      navigator.serial.addEventListener('disconnect', (ev) => {
        if (state.serialPort && (!ev.target || ev.target === state.serialPort)) {
          handleUnexpectedSerialDrop('USB unplugged');
        }
      });
      navigator.serial.addEventListener('connect', async (ev) => {
        if (state.autoReconnectWanted && state.connMode === 'disconnected' && !state.exclusiveSerialBusy) {
          const targetPort = ev.target || await findAuthorizedSavedPort();
          if (targetPort) {
            appendSerialLog('ตรวจพบสาย USB เสียบกลับเข้ามา — กำลังต่อสายอัตโนมัติ...');
            setConnStatus('disconnected', 'พบสายแล้ว — กำลังต่อใหม่อัตโนมัติ...', 'warn');
            const ok = await connectElmSerial({ preselectedPort: targetPort, silent: true });
            if (!ok && state.autoReconnectWanted) scheduleSerialAutoReconnect(3000);
          }
        }
      });
    }

    window.UnifiedCableHub = {
      isConnected: () => state.connMode !== 'disconnected' && state.connMode !== 'demo',
      getMode: () => state.connMode,
      getSerialMode: () => state.serialMode || null,
      getActivePort: () => state.serialPort || null,
      getSignalHz: () => getSignalRateHz(),
      getIdentity: () => ({
        vehicleId: state.vehicleId,
        ecuIdDecoded: (state.ftdiLiveMeta && state.ftdiLiveMeta.ecuIdDecoded) || null,
        ecuLookup: (state.ftdiLiveMeta && state.ftdiLiveMeta.ecuLookup) || null
      }),
      connectOneClick: async ({ forcePicker = false } = {}) => {
        if (window.ecuAPI && window.ecuAPI.isDesktop && typeof window.ecuAPI.ftdiDiscover === 'function') {
          const det = await window.ecuAPI.ftdiDiscover().catch(() => null);
          if (det && det.dllLoaded && Array.isArray(det.devices) && det.devices.length > 0) {
            await connectFtdiLive();
            return state.connMode === 'ftdi-live';
          }
        }
        if ('serial' in navigator && typeof navigator.serial.requestPort === 'function') {
          if (!forcePicker) {
            const remembered = await findAuthorizedSavedPort();
            if (remembered) {
              const ok = await connectElmSerial({ preselectedPort: remembered, silent: false });
              if (ok) return true;
            }
          }
          return connectElmSerial({ preselectedPort: null, silent: false });
        }
        switchTab('settings');
        showToast('อุปกรณ์นี้ไม่รองรับสาย USB Web Serial — เลือกเชื่อมต่อผ่าน Bluetooth ELM327 หรือ Wi-Fi ในหน้านี้แทน', 'warn');
        return false;
      },
      disconnect: async () => {
        await disconnectHardware(true, { keepAutoReconnect: false });
        showToast('ตัดการเชื่อมต่อสายจูนแล้ว');
        return true;
      },
      toggleQuickConnect: async () => {
        if (state.connMode !== 'disconnected' && state.connMode !== 'demo') {
          await window.UnifiedCableHub.disconnect();
          return;
        }
        if (state.autoReconnectWanted) {
          state.autoReconnectWanted = false;
          if (autoReconnectTimer) { clearTimeout(autoReconnectTimer); autoReconnectTimer = null; }
          setConnStatus('disconnected', 'ยังไม่เชื่อมต่อสายจูน', '');
          showToast('ยกเลิกการรอต่อสายอัตโนมัติแล้ว');
          return;
        }
        await window.UnifiedCableHub.connectOneClick();
      },
      withExclusiveSerialPort: async (fn) => {
        if (typeof fn !== 'function') return null;
        // Wait briefly if a live poll cycle is finishing
        let wait = 0;
        while (state.pollingBusy && wait < 25) {
          await sleep(60);
          wait += 1;
        }
        const hadOpenPort = Boolean(state.serialPort && state.serialPort.readable && state.serialPort.writable);
        const portRef = state.serialPort;
        state.exclusiveSerialBusy = true;
        try {
          if (hadOpenPort) {
            await releaseSerialLocksKeepPortOpen();
          }
          return await fn(hadOpenPort ? portRef : null);
        } finally {
          if (hadOpenPort && portRef && portRef.readable && portRef.writable && state.serialPort === portRef) {
            try {
              startSerialReadPump(portRef);
            } catch (_) {}
          }
          state.exclusiveSerialBusy = false;
        }
      },
      adoptLiveIdentity: (ecuIdDecoded, ecuLookup) => {
        if (ecuIdDecoded || ecuLookup) {
          applyHondaEcuIdentity(ecuIdDecoded, ecuLookup, {
            protocolLabel: state.vehicleId.protocol || 'Honda PGM-FI K-Line (Web Serial 10400)'
          });
        }
      }
    };

    // Update live Hz indicator every 1s
    setInterval(updateSignalRateBadge, 1000);
    // Attempt silent auto-connect to remembered Web Serial cable after load
    setTimeout(() => { tryAutoConnectRememberedSerial(); }, 1200);
  }

  // ---------- Admin Broadcast Announcements Receiver (Desktop & Web) ----------
  const ANN_DISMISSED_KEY = 'pnd_dismissed_ann_v1';
  const ANN_SEEN_URGENT_KEY = 'pnd_seen_urgent_v1';
  let activeBannerAnn = null;
  let activeUrgentAnn = null;
  let adminAnnPollTimer = null;

  function readStoredIdSet(storageKey) {
    try {
      const parsed = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch (_) {
      return new Set();
    }
  }

  function addStoredId(storageKey, id) {
    if (!id) return;
    const set = readStoredIdSet(storageKey);
    set.add(String(id));
    const arr = Array.from(set).slice(-80);
    try { localStorage.setItem(storageKey, JSON.stringify(arr)); } catch (_) {}
  }

  function openAnnouncementLink(url) {
    const clean = String(url || '').trim();
    if (!/^https?:\/\//i.test(clean)) return;
    if (window.ecuAPI && typeof window.ecuAPI.openExternalUrl === 'function') {
      window.ecuAPI.openExternalUrl(clean);
    } else {
      try { window.open(clean, '_blank', 'noopener,noreferrer'); } catch (_) {}
    }
  }

  function updateCombinedAlertBadge() {
    const badge = $('alertCountBadge');
    const bell = $('alertBellBtn');
    const annCount = Array.isArray(state.adminAnnouncements) ? state.adminAnnouncements.length : 0;
    const total = (state.alertHistory ? state.alertHistory.length : 0) + annCount;
    if (badge) badge.textContent = String(total);
    if (bell && annCount > 0) bell.classList.add('has-alerts');
  }

  function renderAdminAnnouncementsUI() {
    const list = Array.isArray(state.adminAnnouncements) ? state.adminAnnouncements : [];
    const dismissed = readStoredIdSet(ANN_DISMISSED_KEY);
    const seenUrgent = readStoredIdSet(ANN_SEEN_URGENT_KEY);
    const levelRank = { urgent: 3, important: 2, info: 1 };
    const levelLabels = { urgent: 'ประกาศด่วน', important: 'แจ้งเตือนสำคัญ', info: 'ข่าวสาร' };

    const sorted = list.slice().sort((a, b) => {
      const rDiff = (levelRank[b.level] || 1) - (levelRank[a.level] || 1);
      if (rDiff !== 0) return rDiff;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    // 1. Top Broadcast Banner
    const banner = $('adminNoticeBanner');
    const topBannerAnn = sorted.find((a) => !dismissed.has(a.id)) || null;
    activeBannerAnn = topBannerAnn;
    if (banner) {
      if (topBannerAnn) {
        banner.classList.remove('hidden', 'is-info', 'is-important', 'is-urgent');
        banner.classList.add(`is-${topBannerAnn.level || 'info'}`);
        if ($('adminNoticeLevelBadge')) $('adminNoticeLevelBadge').textContent = levelLabels[topBannerAnn.level] || 'ประกาศ';
        if ($('adminNoticeTitle')) $('adminNoticeTitle').textContent = topBannerAnn.title || 'แจ้งเตือนจากแอดมิน';
        if ($('adminNoticeMsg')) $('adminNoticeMsg').textContent = topBannerAnn.message || '';
        const linkBtn = $('adminNoticeLinkBtn');
        if (linkBtn) linkBtn.classList.toggle('hidden', !topBannerAnn.linkUrl);
      } else {
        banner.classList.add('hidden');
      }
    }

    // 2. Urgent Popup Modal (shows once per urgent announcement ID)
    const urgentModal = $('adminUrgentModal');
    const unseenUrgent = sorted.find((a) => a.level === 'urgent' && !seenUrgent.has(a.id)) || null;
    if (urgentModal && unseenUrgent && (!activeUrgentAnn || activeUrgentAnn.id !== unseenUrgent.id)) {
      activeUrgentAnn = unseenUrgent;
      if ($('adminUrgentTitle')) $('adminUrgentTitle').textContent = unseenUrgent.title || 'ประกาศด่วนจากแอดมิน';
      if ($('adminUrgentMessage')) $('adminUrgentMessage').textContent = unseenUrgent.message || '';
      if ($('adminUrgentMeta')) {
        const dt = unseenUrgent.createdAt ? new Date(unseenUrgent.createdAt).toLocaleString('th-TH') : '';
        $('adminUrgentMeta').textContent = dt ? `ส่งเมื่อ ${dt}` : '';
      }
      if ($('adminUrgentLinkBtn')) $('adminUrgentLinkBtn').classList.toggle('hidden', !unseenUrgent.linkUrl);
      urgentModal.classList.remove('hidden');
    }

    // 3. Settings / Alert Center List
    const listEl = $('adminAnnList');
    if (listEl) {
      if (!sorted.length) {
        listEl.innerHTML = '<span class="muted" style="font-size:12.5px;">ไม่มีประกาศแจ้งเตือนจากแอดมินในขณะนี้</span>';
      } else {
        const escHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        listEl.innerHTML = sorted.map((a) => {
          const dt = a.createdAt ? new Date(a.createdAt).toLocaleString('th-TH') : '';
          const lv = levelLabels[a.level] || 'ประกาศ';
          return `
            <div class="admin-ann-item is-${escHtml(a.level || 'info')}">
              <div class="row" style="justify-content:space-between; align-items:center; gap:6px;">
                <strong style="font-size:13px;">[${escHtml(lv)}] ${escHtml(a.title)}</strong>
                <span class="muted" style="font-size:11px;">${escHtml(dt)}</span>
              </div>
              <div style="font-size:12.5px; white-space:pre-wrap;">${escHtml(a.message)}</div>
              ${a.linkUrl ? `<div><button type="button" class="btn sm" data-ann-open-link="${escHtml(a.linkUrl)}">เปิดลิงก์ ↗</button></div>` : ''}
            </div>
          `;
        }).join('');
      }
    }

    updateCombinedAlertBadge();
  }

  async function pollAdminAnnouncements(manual = false) {
    if (!window.ecuAPI || typeof window.ecuAPI.fetchAnnouncements !== 'function') return;
    try {
      const res = await window.ecuAPI.fetchAnnouncements();
      if (res && res.ok && Array.isArray(res.announcements)) {
        state.adminAnnouncements = res.announcements;
        renderAdminAnnouncementsUI();
        if (manual) {
          showToast(res.announcements.length ? `พบประกาศจากแอดมิน ${res.announcements.length} รายการ` : 'เช็กแล้ว — ไม่มีประกาศใหม่จากแอดมิน');
        }
      } else if (manual) {
        showToast('ไม่สามารถติดต่อเซิร์ฟเวอร์แจ้งเตือนได้ (ตั้งค่า URL ได้ในศูนย์อัปเดต)', 'warn');
      }
    } catch (_) {}
  }

  function initAdminAnnouncements() {
    state.adminAnnouncements = [];

    if ($('adminNoticeDismissBtn')) {
      $('adminNoticeDismissBtn').addEventListener('click', () => {
        if (activeBannerAnn) addStoredId(ANN_DISMISSED_KEY, activeBannerAnn.id);
        renderAdminAnnouncementsUI();
      });
    }
    if ($('adminNoticeLinkBtn')) {
      $('adminNoticeLinkBtn').addEventListener('click', () => {
        if (activeBannerAnn && activeBannerAnn.linkUrl) openAnnouncementLink(activeBannerAnn.linkUrl);
      });
    }
    if ($('adminUrgentAckBtn')) {
      $('adminUrgentAckBtn').addEventListener('click', () => {
        if (activeUrgentAnn) {
          addStoredId(ANN_SEEN_URGENT_KEY, activeUrgentAnn.id);
          activeUrgentAnn = null;
        }
        if ($('adminUrgentModal')) $('adminUrgentModal').classList.add('hidden');
        renderAdminAnnouncementsUI();
      });
    }
    if ($('adminUrgentLinkBtn')) {
      $('adminUrgentLinkBtn').addEventListener('click', () => {
        if (activeUrgentAnn && activeUrgentAnn.linkUrl) openAnnouncementLink(activeUrgentAnn.linkUrl);
      });
    }
    if ($('refreshAdminAnnBtn')) {
      $('refreshAdminAnnBtn').addEventListener('click', () => pollAdminAnnouncements(true));
    }
    if ($('adminAnnList')) {
      $('adminAnnList').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ann-open-link]');
        if (btn) openAnnouncementLink(btn.dataset.annOpenLink);
      });
    }

    setTimeout(() => pollAdminAnnouncements(false), 1200);
    if (adminAnnPollTimer) clearInterval(adminAnnPollTimer);
    adminAnnPollTimer = setInterval(() => pollAdminAnnouncements(false), 30000);
  }

  function initWebAuthUI() {
    if (window.ecuAPI && window.ecuAPI.isDesktop) return;
    if (window.Capacitor && ((typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) || window.Capacitor.isNative)) {
      return;
    }
    if (!window.location || !String(window.location.protocol || '').startsWith('http')) return;

    const pillEl = $('webUserPill');
    const adminBtn = $('webAdminLinkBtn');
    const logoutBtn = $('webLogoutBtn');

    const syncMe = async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
        if (res.status === 401) {
          const d = await res.json().catch(() => ({}));
          const reason = encodeURIComponent((d && d.reason) || 'kicked');
          window.location.replace(`/login?reason=${reason}`);
          return;
        }
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!data || !data.authenticated || !data.user) return;
        const u = data.user;
        if (pillEl) {
          const planLbl = u.isLifetime ? 'ถาวร' : `เหลือ ${u.daysRemaining != null ? u.daysRemaining : 0} วัน`;
          const rolePrefix = u.role === 'admin' ? '★ ' : '';
          pillEl.textContent = `${rolePrefix}${u.displayName || u.username} • ${planLbl}`;
          pillEl.classList.remove('hidden');
        }
        const isAdmin = u.role === 'admin';
        window.__PND_IS_ADMIN__ = isAdmin;
        document.body.classList.toggle('is-admin', isAdmin);
        updateAdminSimLiveButtonsUI();
        try {
          window.dispatchEvent(new CustomEvent('auth:role', { detail: { isAdmin, user: u } }));
        } catch (_) {}
        if (adminBtn) {
          adminBtn.classList.toggle('hidden', !isAdmin);
        }
        if (logoutBtn) {
          logoutBtn.classList.remove('hidden');
        }
      } catch (_) {}
    };

    if (logoutBtn) {
      logoutBtn.addEventListener('click', async () => {
        try {
          await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
        } catch (_) {}
        window.location.replace('/login?reason=logged_out');
      });
    }

    syncMe();
    setInterval(syncMe, 60000);
  }

  // ---------- Pro 2D Log Heatmap Table (TunerPro-Style in Graph Log Tab) ----------
  let logGridSession = null;
  let logGridMode = 'suggest'; // 'suggest' | 'afr' | 'inj' | 'ign' | 'hits'
  let logGridSelectedCell = null; // { row, col }
  let logGridLastRenderMs = 0;

  function logGridCellColor(mode, s, maxHits, targetAfr) {
    if (!s || !s.hits) return { bg: '', fg: '' };
    if (mode === 'suggest') {
      if (s.suggestPct === null) return { bg: 'rgba(51, 65, 85, 0.55)', fg: '#cbd5e1' };
      const p = s.suggestPct;
      if (p >= 2.2) {
        const t = Math.min(1, p / 5);
        return { bg: `rgba(14, 165, 233, ${(0.28 + t * 0.48).toFixed(2)})`, fg: '#e0f2fe' };
      }
      if (p <= -2.2) {
        const t = Math.min(1, Math.abs(p) / 5);
        return { bg: `rgba(249, 115, 22, ${(0.28 + t * 0.50).toFixed(2)})`, fg: '#ffedd5' };
      }
      return { bg: 'rgba(16, 185, 129, 0.34)', fg: '#d1fae5' };
    }
    if (mode === 'afr') {
      if (s.avgAfr === null) return { bg: 'rgba(51, 65, 85, 0.55)', fg: '#cbd5e1' };
      const diff = s.avgAfr - targetAfr;
      if (diff >= 0.4) {
        const t = Math.min(1, diff / 2.2);
        return { bg: `rgba(14, 165, 233, ${(0.28 + t * 0.48).toFixed(2)})`, fg: '#e0f2fe' };
      }
      if (diff <= -0.4) {
        const t = Math.min(1, Math.abs(diff) / 2.2);
        return { bg: `rgba(249, 115, 22, ${(0.28 + t * 0.50).toFixed(2)})`, fg: '#ffedd5' };
      }
      return { bg: 'rgba(16, 185, 129, 0.36)', fg: '#d1fae5' };
    }
    if (mode === 'inj') {
      if (s.avgInj === null) return { bg: 'rgba(51, 65, 85, 0.55)', fg: '#cbd5e1' };
      const t = Math.max(0, Math.min(1, s.avgInj / 12));
      const hue = Math.round(185 - t * 155);
      return { bg: `hsla(${hue}, 78%, 42%, 0.46)`, fg: '#f8fafc' };
    }
    if (mode === 'ign') {
      if (s.avgIgn === null) return { bg: 'rgba(51, 65, 85, 0.55)', fg: '#cbd5e1' };
      if (s.avgIgn >= 42) return { bg: 'rgba(239, 68, 68, 0.62)', fg: '#fee2e2' };
      const t = Math.max(0, Math.min(1, (s.avgIgn - 5) / 35));
      const hue = Math.round(215 - t * 165);
      return { bg: `hsla(${hue}, 75%, 44%, 0.45)`, fg: '#f8fafc' };
    }
    // hits
    const ratio = maxHits > 0 ? Math.min(1, s.hits / Math.max(5, maxHits)) : 0;
    return { bg: `rgba(16, 185, 129, ${(0.18 + ratio * 0.60).toFixed(2)})`, fg: '#ecfdf5' };
  }

  function formatLogGridCellValue(mode, s) {
    if (!s || !s.hits) return '·';
    if (mode === 'suggest') {
      if (s.suggestPct === null) return '—';
      return `${s.suggestPct > 0 ? '+' : ''}${s.suggestPct.toFixed(1)}%`;
    }
    if (mode === 'afr') {
      if (s.avgAfr !== null) return s.avgAfr.toFixed(1);
      if (s.avgO2 !== null) return `${s.avgO2.toFixed(2)}V`;
      return '—';
    }
    if (mode === 'inj') return s.avgInj !== null ? s.avgInj.toFixed(2) : '—';
    if (mode === 'ign') return s.avgIgn !== null ? `${s.avgIgn.toFixed(1)}°` : '—';
    return String(s.hits);
  }

  function renderLogGridCellDetail(r, c) {
    const el = $('logGridCellDetail');
    if (!el || !logGridSession) return;
    const s = logGridSession.getCellSummary(r, c);
    if (!s.hits) {
      el.textContent = `ช่อง ${Math.round(s.rpm).toLocaleString()} RPM × ${Number(s.tps).toFixed(1)}% TPS — ยังไม่เคยวิ่งผ่านจุดนี้`;
      return;
    }
    const parts = [
      `📍 ${Math.round(s.rpm).toLocaleString()} RPM × ${Number(s.tps).toFixed(1)}% TPS`,
      `เก็บได้ ${s.hits} ครั้ง`,
      s.avgAfr !== null ? `AFR เฉลี่ย ${s.avgAfr.toFixed(2)}` : null,
      s.avgO2 !== null ? `O2 ${s.avgO2.toFixed(3)}V` : null,
      s.avgInj !== null ? `หัวฉีด ${s.avgInj.toFixed(2)} ms` : null,
      s.avgDuty !== null ? `Duty ${s.avgDuty.toFixed(1)}%` : null,
      s.avgIgn !== null ? `ไฟ ${s.avgIgn.toFixed(1)}°` : null,
      s.avgEct !== null ? `หม้อน้ำ ${s.avgEct.toFixed(0)}°C` : null
    ].filter(Boolean);
    el.innerHTML = `<strong>${escapeHtmlSafe(s.verdictTh)}</strong> <span class="muted mono" style="margin-left:8px;">${escapeHtmlSafe(parts.join(' • '))}</span>`;
  }

  function renderLogGridUI() {
    if (!logGridSession) return;
    const wrap = $('logGridTableWrap');
    if (!wrap) return;

    const stats = logGridSession.getStats();
    const targetAfr = logGridSession.getTargetAfr();
    const livePos = logGridSession.getLastPos();

    if ($('logGridAxisBadge')) $('logGridAxisBadge').textContent = stats.sourceLabel;
    if ($('logGridSensorBadge')) $('logGridSensorBadge').textContent = stats.sensorNote;
    if ($('lgKpiCov')) $('lgKpiCov').textContent = `${stats.coveragePct.toFixed(1)}% (${stats.coveredCells}/${stats.totalCells})`;
    if ($('lgKpiSamples')) $('lgKpiSamples').textContent = stats.totalSamples.toLocaleString();
    if ($('lgKpiLean')) $('lgKpiLean').textContent = `${stats.leanCells} ช่อง`;
    if ($('lgKpiOk')) $('lgKpiOk').textContent = `${stats.okCells} ช่อง`;
    if ($('lgKpiRich')) $('lgKpiRich').textContent = `${stats.richCells} ช่อง`;

    const theadCols = logGridSession.tpsAxis.map((t) => `<th>${Number(t).toFixed(t % 1 === 0 ? 0 : 1)}%</th>`).join('');
    let tbodyHtml = '';
    for (let r = 0; r < logGridSession.rpmAxis.length; r++) {
      const rpmLbl = Math.round(logGridSession.rpmAxis[r]).toLocaleString();
      let rowCells = '';
      for (let c = 0; c < logGridSession.tpsAxis.length; c++) {
        const s = logGridSession.getCellSummary(r, c);
        const col = logGridCellColor(logGridMode, s, stats.maxHits, targetAfr);
        const valStr = formatLogGridCellValue(logGridMode, s);
        const isLive = Boolean(livePos && livePos.row === r && livePos.col === c);
        const isSel = Boolean(logGridSelectedCell && logGridSelectedCell.row === r && logGridSelectedCell.col === c);
        const cls = [
          'lg-cell',
          !s.hits ? 'is-empty' : '',
          s.status === 'low_hits' ? 'is-low' : '',
          isLive ? 'is-live-cursor' : '',
          isSel ? 'is-selected' : ''
        ].filter(Boolean).join(' ');
        const styleAttr = col.bg ? ` style="background:${col.bg};color:${col.fg};"` : '';
        const hitTag = (s.hits > 0 && logGridMode !== 'hits') ? `<span class="lg-hit-tag">${s.hits}</span>` : '';
        const tip = s.hits
          ? `${rpmLbl} RPM × ${Number(logGridSession.tpsAxis[c]).toFixed(1)}% TPS | ${s.verdictTh} (${s.hits} ครั้ง)`
          : `${rpmLbl} RPM × ${Number(logGridSession.tpsAxis[c]).toFixed(1)}% TPS | ยังไม่มีข้อมูล`;
        rowCells += `<td class="${cls}" data-lg-r="${r}" data-lg-c="${c}" title="${escapeHtmlSafe(tip)}"${styleAttr}>${escapeHtmlSafe(valStr)}${hitTag}</td>`;
      }
      tbodyHtml += `<tr><th class="lg-row-hdr">${rpmLbl}</th>${rowCells}</tr>`;
    }

    wrap.innerHTML = `<table class="lg-table"><thead><tr><th class="lg-corner">RPM \\ TPS</th>${theadCols}</tr></thead><tbody>${tbodyHtml}</tbody></table>`;

    if (logGridSelectedCell) {
      renderLogGridCellDetail(logGridSelectedCell.row, logGridSelectedCell.col);
    } else if (livePos) {
      renderLogGridCellDetail(livePos.row, livePos.col);
    }

    // Top Issues Side Panel
    const issues = logGridSession.getTopTuningIssues(12);
    const sugCount = logGridSession.buildTuningSuggestions().length;
    if ($('logGridIssueCount')) $('logGridIssueCount').textContent = `${issues.length} จุด`;
    if ($('logGridSendTuneBtn')) {
      $('logGridSendTuneBtn').disabled = sugCount === 0;
      $('logGridSendTuneBtn').textContent = sugCount > 0
        ? `📤 ส่งจุดแก้ ${sugCount} ช่องไปหน้าจูน (Tuning Pro)`
        : '📤 ส่งจุดแก้ไปหน้าจูน (Tuning Pro)';
    }
    const listEl = $('logGridIssuesList');
    if (listEl) {
      if (!issues.length) {
        listEl.innerHTML = '<div class="muted" style="font-size:12px; padding:12px; text-align:center;">ยังไม่มีจุดที่เพี้ยนเกินเกณฑ์ (ระบบจะชี้จุดอัตโนมัติเมื่อเก็บอย่างน้อย 3 ครั้ง/ช่อง)</div>';
      } else {
        listEl.innerHTML = issues.map((it) => {
          const kCls = it.kind === 'rich' ? 'is-rich' : (it.kind === 'ign_warn' ? 'is-ign' : 'is-lean');
          return `
            <button type="button" class="lg-issue-item ${kCls}" data-lg-jump-r="${it.row}" data-lg-jump-c="${it.col}">
              <div class="lg-issue-head">
                <strong class="mono">${escapeHtmlSafe(it.title)}</strong>
                <span class="lg-issue-badge ${kCls}">${escapeHtmlSafe(it.actionTh)}</span>
              </div>
              <div class="lg-issue-meta">${escapeHtmlSafe(it.detailTh)} • เก็บ ${it.hits} ครั้ง</div>
            </button>
          `;
        }).join('');
      }
    }
  }

  function feedSampleToLogGrid(sample) {
    if (!logGridSession || !sample) return;
    const autoFeed = $('logGridAutoFeedChk') ? $('logGridAutoFeedChk').checked : true;
    if (!autoFeed && !state.recording) return;
    const isReal = state.connMode !== 'disconnected' && state.connMode !== 'demo';
    const isAdminSim = state.connMode === 'demo' && Boolean(window.__PND_IS_ADMIN__) && Boolean(sample._isAdminSim);
    if (!isReal && !isAdminSim) return;

    const rec = logGridSession.recordSample(sample);
    if (rec && rec.recorded && state.activeTab === 'logger') {
      const now = Date.now();
      if (now - logGridLastRenderMs >= 220) {
        logGridLastRenderMs = now;
        renderLogGridUI();
      }
    }
  }

  function clearLogGridData(silent = false) {
    if (!logGridSession) return;
    logGridSession.clear();
    logGridSelectedCell = null;
    if ($('logGridCellDetail')) {
      $('logGridCellDetail').textContent = 'ล้างตาราง Log 2D แล้ว — บิดคันเร่งหรือเปิดจำลองค่าสดเพื่อเริ่มเก็บข้อมูลใหม่';
    }
    renderLogGridUI();
    if (!silent) showToast('ล้างข้อมูลตาราง Log 2D แล้ว');
  }

  function initLogGridHeatmap() {
    if (!window.LogGridEngine) return;
    logGridSession = window.LogGridEngine.createLogGridSession({ targetAfr: 13.2 });
    renderLogGridUI();

    document.querySelectorAll('[data-logger-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.loggerView || 'both';
        document.querySelectorAll('[data-logger-view]').forEach((b) => b.classList.toggle('active', b === btn));
        if ($('logLineChartCard')) $('logLineChartCard').classList.toggle('hidden', v === 'grid');
        if ($('logGridCard')) $('logGridCard').classList.toggle('hidden', v === 'chart');
        if (v !== 'grid') renderLiveChart();
        if (v !== 'chart') renderLogGridUI();
      });
    });

    document.querySelectorAll('[data-lg-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        logGridMode = btn.dataset.lgMode || 'suggest';
        document.querySelectorAll('[data-lg-mode]').forEach((b) => b.classList.toggle('active', b === btn));
        renderLogGridUI();
      });
    });

    if ($('logGridTargetAfr')) {
      $('logGridTargetAfr').addEventListener('change', (e) => {
        const v = logGridSession.setTargetAfr(e.target.value);
        e.target.value = v.toFixed(1);
        renderLogGridUI();
      });
    }

    if ($('logGridClearBtn')) {
      $('logGridClearBtn').addEventListener('click', () => clearLogGridData(false));
    }

    if ($('logGridSyncXdfBtn')) {
      $('logGridSyncXdfBtn').addEventListener('click', () => {
        window.dispatchEvent(new CustomEvent('loggrid:requestXdfAxes'));
      });
    }

    window.addEventListener('tune:xdfAxesChanged', (ev) => {
      const d = (ev && ev.detail) || {};
      if (!Array.isArray(d.rpmAxis) || !Array.isArray(d.tpsAxis)) return;
      const curTarget = logGridSession ? logGridSession.getTargetAfr() : 13.2;
      logGridSession = window.LogGridEngine.createLogGridSession({
        rpmAxis: d.rpmAxis,
        tpsAxis: d.tpsAxis,
        targetAfr: curTarget,
        linkedTableId: d.tableId || null,
        sourceLabel: `แกนจาก .xdf: ${d.tableName || 'Fuel Map'} (${d.rpmAxis.length}×${d.tpsAxis.length})`
      });
      logGridSelectedCell = null;
      renderLogGridUI();
      showToast(`ซิงก์แกนตาราง Log 2D ให้ตรงกับ "${d.tableName}" (${d.rpmAxis.length}×${d.tpsAxis.length}) แล้ว`);
    });

    if ($('logGridTableWrap')) {
      $('logGridTableWrap').addEventListener('click', (e) => {
        const td = e.target.closest('td[data-lg-r][data-lg-c]');
        if (!td) return;
        const r = Number(td.dataset.lgR);
        const c = Number(td.dataset.lgC);
        if (!Number.isInteger(r) || !Number.isInteger(c)) return;
        logGridSelectedCell = { row: r, col: c };
        renderLogGridUI();
      });
    }

    if ($('logGridIssuesList')) {
      $('logGridIssuesList').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-lg-jump-r][data-lg-jump-c]');
        if (!btn) return;
        const r = Number(btn.dataset.lgJumpR);
        const c = Number(btn.dataset.lgJumpC);
        logGridSelectedCell = { row: r, col: c };
        renderLogGridUI();
        const td = $('logGridTableWrap') && $('logGridTableWrap').querySelector(`td[data-lg-r="${r}"][data-lg-c="${c}"]`);
        if (td && typeof td.scrollIntoView === 'function') {
          td.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        }
      });
    }

    if ($('logGridExportCsvBtn')) {
      $('logGridExportCsvBtn').addEventListener('click', async () => {
        if (!logGridSession) return;
        const csv = logGridSession.exportGridCsv(logGridMode);
        const fileName = `pronaluedon_log_grid_${logGridMode}_${Date.now()}.csv`;
        if (window.ecuAPI && typeof window.ecuAPI.saveFile === 'function') {
          await window.ecuAPI.saveFile({ defaultPath: fileName, isText: true, text: csv });
          showToast(`ส่งออกตาราง 2D เป็น ${fileName} เรียบร้อย`);
        }
      });
    }

    if ($('logGridSendTuneBtn')) {
      $('logGridSendTuneBtn').addEventListener('click', () => {
        if (!logGridSession) return;
        const suggestions = logGridSession.buildTuningSuggestions();
        if (!suggestions.length) {
          showToast('ยังไม่มีช่องที่เก็บครบเกณฑ์ (อย่างน้อย 3 ครั้ง/ช่อง)', 'warn');
          return;
        }
        switchTab('tune');
        setTimeout(() => {
          window.dispatchEvent(new CustomEvent('loggrid:applySuggestions', {
            detail: {
              suggestions,
              targetAfr: logGridSession.getTargetAfr(),
              sourceLabel: logGridSession.sourceLabel
            }
          }));
        }, 120);
      });
    }
  }

  // ---------- Live Presence Heartbeat Reporter (Web + Desktop .exe) ----------
  let presenceTimer = null;
  let lastPresenceSentAt = 0;

  function buildPresencePayload() {
    const isReal = state.connMode !== 'disconnected' && state.connMode !== 'demo';
    const isSim = state.connMode === 'demo' && Boolean(window.__PND_IS_ADMIN__);
    const lk = (state.ftdiLiveMeta && state.ftdiLiveMeta.ecuLookup) || null;
    const ecuModel = isReal
      ? ((lk && lk.known && lk.model) || (state.vehicleId && state.vehicleId.makeSummary && !/รอเชื่อมต่อ|ยังไม่เชื่อม/.test(state.vehicleId.makeSummary) ? state.vehicleId.makeSummary : ''))
      : '';
    const ecuPartCode = isReal
      ? ((lk && lk.known && (lk.partCode || lk.ecuCode || lk.partNumber)) || (state.vehicleId && state.vehicleId.calId && state.vehicleId.calId !== '—' ? state.vehicleId.calId : ''))
      : '';
    return {
      activeTab: state.activeTab || 'dashboard',
      ecuStatus: isReal ? 'connected' : (isSim ? 'sim' : 'idle'),
      ecuModel: String(ecuModel || '').slice(0, 80),
      ecuPartCode: String(ecuPartCode || '').slice(0, 40),
      appVersion: (window.ReleaseConfig && window.ReleaseConfig.APP_VERSION) || '1.6.3'
    };
  }

  function sendClientPresenceNow(force = false) {
    if (!window.ecuAPI || typeof window.ecuAPI.sendPresenceHeartbeat !== 'function') return;
    const now = Date.now();
    if (!force && now - lastPresenceSentAt < 2500) return;
    lastPresenceSentAt = now;
    window.ecuAPI.sendPresenceHeartbeat(buildPresencePayload()).catch(() => {});
  }

  function initPresenceReporter() {
    if (!window.ecuAPI || typeof window.ecuAPI.sendPresenceHeartbeat !== 'function') return;
    setTimeout(() => sendClientPresenceNow(true), 700);
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = setInterval(() => {
      if (document.visibilityState !== 'hidden') sendClientPresenceNow(true);
    }, 12000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sendClientPresenceNow(true);
    });
    window.addEventListener('pagehide', () => {
      if (!window.ecuAPI.isDesktop && navigator.sendBeacon) {
        try { navigator.sendBeacon('/api/presence/leave', '{}'); } catch (_) {}
      }
    });
  }

  function bootstrap() {
    initWebAuthUI();
    try {
      const savedTheme = localStorage.getItem('pronaluedon_theme_v2');
      document.documentElement.dataset.theme = savedTheme === 'light' ? 'light' : 'dark';
      updateThemeButtonLabel();
      const savedProf = localStorage.getItem('pronaluedon_moto_profile');
      if (savedProf && MOTO_PROFILES[savedProf]) {
        state.motoProfile = savedProf;
      } else {
        state.motoProfile = 'all';
      }
      if ($('motoProfileSelect')) $('motoProfileSelect').value = state.motoProfile;
      const savedHudMode = localStorage.getItem('pronaluedon_hud_mode');
      if (savedHudMode === 'track' || savedHudMode === 'tuner') state.hudMode = savedHudMode;
      const savedHudTheme = localStorage.getItem('pronaluedon_hud_theme');
      if (['racing', 'cyber', 'day'].includes(savedHudTheme)) state.hudTheme = savedHudTheme;
    } catch (_) {}

    try {
      const savedOnlySup = localStorage.getItem('pronaluedon_only_supported');
      if (savedOnlySup === '0') state.onlySupportedFields = false;
      if ($('onlySupportedToggle')) $('onlySupportedToggle').checked = state.onlySupportedFields;
    } catch (_) {}

    if (window.ecuAPI && typeof window.ecuAPI.onFtdiLiveEvent === 'function') {
      window.ecuAPI.onFtdiLiveEvent((ev) => {
        if (!ev) return;
        if (ev.type === 'telemetry' && state.connMode === 'ftdi-live') {
          if (ev.rawTableSnapshots) {
            state.klineTableSnapshots = ev.rawTableSnapshots;
            renderKlineTableInspector();
          }
          if (ev.switches !== undefined) state.klineSwitches = ev.switches;
          if (ev.outputs !== undefined) state.klineOutputs = ev.outputs;
          if (Array.isArray(ev.supportedFields)) {
            state.supportedFields = new Set(ev.supportedFields);
          }
          if (state.ftdiLiveMeta) {
            if (Array.isArray(ev.supportedTables)) state.ftdiLiveMeta.supportedTables = ev.supportedTables;
            if (ev.stats) state.ftdiLiveMeta.stats = ev.stats;
            renderConnectedEcuBanner();
          }
          if (ev.sample) {
            applyTelemetrySample(ev.sample);
          }
        } else if (ev.type === 'identity' && state.connMode === 'ftdi-live') {
          applyHondaEcuIdentity(ev.ecuIdDecoded, ev.ecuLookup, {
            protocolLabel: state.vehicleId.protocol,
            supportedTables: ev.supportedTables || [],
            rawHexLog: state.vehicleId.rawLog
          });
        } else if (ev.type === 'status' && state.connMode === 'ftdi-live') {
          if (ev.status === 'reconnecting') {
            setConnStatus('ftdi-live', 'FTDI: กำลังปลุก K-Line ใหม่...', 'warn');
          }
        } else if (ev.type === 'stopped' && state.connMode === 'ftdi-live') {
          setConnStatus('disconnected', 'ยังไม่เชื่อมต่อสายจูน', '');
          updateFtdiLiveButtonsUI(false, 'พักสายเพื่อส่งมอบให้หน้าอัดไฟล์เรียบร้อย');
          clearTelemetryDisplay();
          resetVehicleIdentity('ยังไม่เชื่อมต่อ');
          renderLiveDtcList();
          applySupportedFieldsVisibility();
          renderSportHud();
          if (ev.reason === 'released_for_flasher') {
            showToast('พักการอ่านค่าสด FTDI อัตโนมัติเพื่อส่งมอบสายให้หน้าอัดไฟล์', 'info');
          }
        }
      });
    }

    if (window.ecuAPI && window.ecuAPI.isDesktop) {
      document.body.classList.add('is-desktop');
    }

    if (window.ecuAPI && window.ecuAPI.isDesktop && typeof window.ecuAPI.ftdiDiscover === 'function') {
      scanLiveFtdiDevices();
    }

    simulator.setVehicleType('motorcycle');
    initElmBleUI();
    initDashboardUI();
    initSportHudLeds();
    renderAlertSettings();
    renderPerformanceUI();
    bindEvents();
    bindWelcomeModalEvents();
    window.addEventListener('app:switchTab', (e) => {
      if (e && e.detail && e.detail.tabId) switchTab(e.detail.tabId);
    });
    initDownloadCenter();
    initDesktopUpdaterUI();
    initLicenseGate();
    initAdminAnnouncements();
    initUnifiedCableHub();
    initWidebandAfrUI();
    initLogGridHeatmap();
    initPresenceReporter();
    loadGarageData();

    // Start cleanly disconnected with NO fabricated data
    setConnStatus('disconnected', 'ยังไม่เชื่อมต่อสายจูน', '');
    renderLiveDtcList();
    refreshComPorts();
    setInterval(telemetryTick, 250);
  }

  function initWidebandAfrUI() {
    if (!window.WidebandAfr || typeof window.WidebandAfr.createWidebandManager !== 'function') return;
    const wbMgr = window.WidebandAfr.createWidebandManager();
    window.__PND_WIDEBAND_MANAGER__ = wbMgr;

    const protoSel = $('wbProtocolSelect');
    const baudSel = $('wbBaudSelect');
    const fuelSel = $('wbFuelSelect');
    const comSel = $('wbComPortSelect');
    const connBtn = $('connectWidebandBtn');
    const discBtn = $('disconnectWidebandBtn');
    const refBtn = $('wbRefreshPortsBtn');
    const hintEl = $('wbProtocolHint');
    const badgeEl = $('wbStatusBadge');
    const hzEl = $('wbHzBadge');
    const afrEl = $('wbLiveAfrVal');
    const lamEl = $('wbLiveLambdaVal');
    const rawEl = $('wbRawPreview');

    function syncProtocolHintAndBaud() {
      const pid = protoSel ? protoSel.value : 'aem';
      const prof = window.WidebandAfr.PROTOCOL_PROFILES[pid] || window.WidebandAfr.PROTOCOL_PROFILES.aem;
      if (baudSel && prof && prof.defaultBaud) {
        baudSel.value = String(prof.defaultBaud);
      }
      if (hintEl && prof && prof.hint) {
        hintEl.textContent = prof.hint;
      }
    }

    function renderWidebandState(st) {
      if (!st) return;
      if (connBtn) connBtn.classList.toggle('hidden', Boolean(st.connected));
      if (discBtn) discBtn.classList.toggle('hidden', !st.connected);
      if (badgeEl) {
        let cls = 'st-mute';
        if (st.status === 'ready') cls = 'st-ok';
        else if (st.status === 'warmup' || st.status === 'calibrating' || st.status === 'waiting' || st.status === 'connecting') cls = 'st-warn';
        else if (st.status === 'error' || st.status === 'free_air') cls = 'st-bad';
        badgeEl.className = `st-pill ${cls} mono`;
        badgeEl.textContent = st.statusText || (st.connected ? 'เชื่อมต่อแล้ว' : 'ยังไม่เชื่อมต่อ');
      }
      if (hzEl) {
        hzEl.textContent = `${Number(st.hz || 0).toFixed(1)} Hz • ${st.packetCount || 0} แพ็กเก็ต`;
      }
      if (afrEl) {
        if (st.status === 'ready' && Number.isFinite(st.afr)) {
          afrEl.textContent = st.afr.toFixed(2);
          const diff = st.afr - (st.stoich || 14.7);
          afrEl.className = `wb-afr-num mono ${diff > 0.4 ? 'is-lean' : (diff < -0.5 ? 'is-rich' : 'is-ok')}`;
        } else {
          afrEl.textContent = '—';
          afrEl.className = 'wb-afr-num mono';
        }
      }
      if (lamEl) {
        lamEl.textContent = (st.status === 'ready' && Number.isFinite(st.lambda))
          ? `λ ${st.lambda.toFixed(3)} (Stoich ${Number(st.stoich || 14.7).toFixed(1)})`
          : `λ — (Stoich ${Number(st.stoich || 14.7).toFixed(1)})`;
      }
      if (rawEl) {
        rawEl.textContent = st.lastRaw ? `RX: ${st.lastRaw}` : 'RX: —';
      }
    }

    async function connectWidebandFromUi(overrideOpts) {
      const opts = Object.assign({
        protocol: protoSel ? protoSel.value : 'aem',
        baudRate: baudSel ? Number(baudSel.value) : 9600,
        fuelType: fuelSel ? fuelSel.value : 'gasoline',
        comPort: comSel ? comSel.value : ''
      }, overrideOpts || {});
      const res = await wbMgr.connect(opts);
      if (!res.ok) {
        showToast(res.error || 'เชื่อมต่อหัววัด Wideband ไม่สำเร็จ', 'warn');
        return res;
      }
      showToast(`เชื่อมต่อหัววัด Wideband (${opts.protocol.toUpperCase()} @ ${opts.baudRate} baud) แล้ว — กำลังรับค่า AFR แท้`, 'ok');
      return res;
    }

    async function disconnectWidebandFromUi() {
      await wbMgr.disconnect('ตัดการเชื่อมต่อหัววัด Wideband แล้ว');
      showToast('ตัดการเชื่อมต่อหัววัด Wideband แล้ว', 'info');
    }

    window.connectWidebandFromUi = connectWidebandFromUi;
    window.disconnectWidebandFromUi = disconnectWidebandFromUi;

    if (protoSel) protoSel.addEventListener('change', syncProtocolHintAndBaud);
    if (fuelSel) {
      fuelSel.addEventListener('change', () => {
        wbMgr.setFuelType(fuelSel.value);
      });
    }
    if (connBtn) connBtn.addEventListener('click', () => connectWidebandFromUi());
    if (discBtn) discBtn.addEventListener('click', () => disconnectWidebandFromUi());
    if (refBtn) refBtn.addEventListener('click', () => refreshComPorts());

    window.addEventListener('wideband:status', (e) => {
      renderWidebandState(e.detail || wbMgr.getState());
    });
    window.addEventListener('wideband:data', (e) => {
      const st = e.detail || wbMgr.getState();
      renderWidebandState(st);
      if (st.status === 'ready' && Number.isFinite(st.afr)) {
        if (!(state.supportedFields instanceof Set)) state.supportedFields = new Set();
        state.supportedFields.add('afr');
        applySupportedFieldsVisibility();
        updateSparkTile('afr', st.afr);
      }
    });

    syncProtocolHintAndBaud();
    renderWidebandState(wbMgr.getState());
  }

  document.addEventListener('DOMContentLoaded', bootstrap);
}());
