(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CarSimulator = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SCENARIO_PROFILES = {
    idle: {
      label: 'จอดเดินเบา (Idle)',
      baseRpm: 760,
      rpmAmp: 25,
      baseSpeed: 0,
      speedAmp: 0,
      baseLoad: 21,
      loadAmp: 2,
      baseCoolant: 88,
      baseTiming: 11.5,
      baseStft: 1.2,
      baseLtft: 2.3,
      baseThrottle: 12.5,
      baseIat: 36,
      baseVoltage: 14.1
    },
    city: {
      label: 'ขับในเมือง (City Driving)',
      baseRpm: 2150,
      rpmAmp: 650,
      baseSpeed: 48,
      speedAmp: 22,
      baseLoad: 42,
      loadAmp: 18,
      baseCoolant: 90,
      baseTiming: 24,
      baseStft: -1.5,
      baseLtft: 2.1,
      baseThrottle: 28,
      baseIat: 40,
      baseVoltage: 14.2
    },
    highway: {
      label: 'วิ่งทางไกล (Highway Cruise)',
      baseRpm: 2850,
      rpmAmp: 140,
      baseSpeed: 110,
      speedAmp: 6,
      baseLoad: 48,
      loadAmp: 6,
      baseCoolant: 87,
      baseTiming: 33,
      baseStft: 0.4,
      baseLtft: 1.8,
      baseThrottle: 34,
      baseIat: 33,
      baseVoltage: 14.3
    },
    wot: {
      label: 'เร่งเต็มกำลัง (WOT Pull)',
      baseRpm: 5400,
      rpmAmp: 1350,
      baseSpeed: 145,
      speedAmp: 35,
      baseLoad: 92,
      loadAmp: 7,
      baseCoolant: 94,
      baseTiming: 21,
      baseStft: -3.2,
      baseLtft: 1.5,
      baseThrottle: 96,
      baseIat: 39,
      baseVoltage: 14.0
    },
    fault: {
      label: 'จำลองเครื่องผิดปกติ (Overheat + Lean)',
      baseRpm: 1450,
      rpmAmp: 280,
      baseSpeed: 22,
      speedAmp: 10,
      baseLoad: 38,
      loadAmp: 10,
      baseCoolant: 109,
      baseTiming: 8.5,
      baseStft: 16.5,
      baseLtft: 18.2,
      baseThrottle: 22,
      baseIat: 54,
      baseVoltage: 12.3
    }
  };

  const MOTO_SCENARIO_PROFILES = {
    idle: {
      label: 'จอดเดินเบา (Idle)',
      baseRpm: 1450,
      rpmAmp: 45,
      baseSpeed: 0,
      speedAmp: 0,
      baseLoad: 18,
      loadAmp: 2,
      baseCoolant: 86,
      baseTiming: 12.0,
      baseStft: 0.8,
      baseLtft: 1.1,
      baseThrottle: 0.5,
      baseIat: 35,
      baseVoltage: 14.0
    },
    city: {
      label: 'ขับในเมือง (City)',
      baseRpm: 4800,
      rpmAmp: 1200,
      baseSpeed: 54,
      speedAmp: 20,
      baseLoad: 44,
      loadAmp: 16,
      baseCoolant: 92,
      baseTiming: 26,
      baseStft: -1.2,
      baseLtft: 1.5,
      baseThrottle: 26,
      baseIat: 38,
      baseVoltage: 14.2
    },
    highway: {
      label: 'วิ่งทางไกล (Touring)',
      baseRpm: 7200,
      rpmAmp: 450,
      baseSpeed: 112,
      speedAmp: 8,
      baseLoad: 55,
      loadAmp: 8,
      baseCoolant: 90,
      baseTiming: 34,
      baseStft: 0.5,
      baseLtft: 1.0,
      baseThrottle: 42,
      baseIat: 32,
      baseVoltage: 14.3
    },
    wot: {
      label: 'บิดเต็มคันเร่ง (WOT)',
      baseRpm: 10100,
      rpmAmp: 1400,
      baseSpeed: 158,
      speedAmp: 28,
      baseLoad: 94,
      loadAmp: 5,
      baseCoolant: 98,
      baseTiming: 31,
      baseStft: -2.8,
      baseLtft: 0.9,
      baseThrottle: 98,
      baseIat: 37,
      baseVoltage: 14.1
    },
    fault: {
      label: 'จำลองเครื่องผิดปกติ (ความร้อน+บาง)',
      baseRpm: 2300,
      rpmAmp: 420,
      baseSpeed: 28,
      speedAmp: 10,
      baseLoad: 36,
      loadAmp: 10,
      baseCoolant: 114,
      baseTiming: 9.0,
      baseStft: 17.5,
      baseLtft: 16.0,
      baseThrottle: 18,
      baseIat: 56,
      baseVoltage: 12.1
    }
  };

  class CarSimulator {
    constructor() {
      this.scenario = 'city';
      this.vehicleType = 'car';
      this.tickCount = 0;
      this.dtcs = ['P1349', 'P0171', 'P0420'];
    }

    setVehicleType(type) {
      this.vehicleType = type === 'motorcycle' ? 'motorcycle' : 'car';
      this.dtcs = this.vehicleType === 'motorcycle'
        ? ['P0122', 'P0131', 'P1600']
        : ['P1349', 'P0171', 'P0420'];
    }

    setScenario(name) {
      if (SCENARIO_PROFILES[name]) {
        this.scenario = name;
      }
    }

    getDtcs() {
      return this.dtcs.slice();
    }

    clearDtcs() {
      this.dtcs = [];
      return true;
    }

    restoreDefaultDtcs() {
      this.setVehicleType(this.vehicleType);
    }

    step() {
      this.tickCount += 1;
      const t = this.tickCount * 0.18;
      const isMoto = this.vehicleType === 'motorcycle';
      const profiles = isMoto ? MOTO_SCENARIO_PROFILES : SCENARIO_PROFILES;
      const p = profiles[this.scenario] || profiles.city;

      const wave1 = Math.sin(t);
      const wave2 = Math.cos(t * 0.63);
      const jitter = (Math.sin(t * 7.1) * 0.5 + Math.cos(t * 11.3) * 0.5);

      const maxRpm = isMoto ? 11800 : 7400;
      const minRpm = isMoto ? 1200 : 600;
      const rpm = Math.max(minRpm, Math.min(maxRpm, Math.round(p.baseRpm + wave1 * p.rpmAmp + jitter * 22)));
      const speed = Math.max(0, Math.min(230, Math.round(p.baseSpeed + wave1 * p.speedAmp + wave2 * 2)));
      const load = Math.max(10, Math.min(100, Math.round((p.baseLoad + wave1 * p.loadAmp + wave2 * 3) * 10) / 10));
      const throttle = Math.max(0, Math.min(100, Math.round((p.baseThrottle + Math.max(0, wave1) * (p.loadAmp * 0.9) + jitter * 0.4) * 10) / 10));
      const coolant = Math.round((p.baseCoolant + wave2 * 1.2) * 10) / 10;
      const timing = Math.round((p.baseTiming + (rpm / (isMoto ? 2000 : 1000)) * 1.6 - (load / 35) + jitter * 0.4) * 10) / 10;
      const stft = Math.round((p.baseStft + wave2 * 2.1 + jitter * 0.5) * 10) / 10;
      const ltft = Math.round((p.baseLtft + Math.sin(t * 0.1) * 0.3) * 10) / 10;
      const maf = Math.round(((rpm * load) / (isMoto ? 9500 : 2200) + (isMoto ? 0.6 : 1.8)) * 100) / 100;
      const map = Math.max(22, Math.min(103, Math.round(24 + load * 0.78)));
      const iat = Math.round((p.baseIat + wave2 * 1.1) * 10) / 10;
      const voltage = Math.round((p.baseVoltage + jitter * 0.08) * 100) / 100;
      const o2Voltage = Math.max(0.05, Math.min(0.95, Math.round((0.45 + Math.sin(t * 3.4) * 0.34 - (p.baseStft > 10 ? 0.25 : 0)) * 1000) / 1000));
      const injectorMs = Math.round((1.5 + (load / 100) * 7.8 + (rpm / 12000) * 2.1) * 100) / 100;
      const boost = Math.round(((map - 101.3) * 0.145038) * 10) / 10;
      const railPressure = Math.round((28 + (load / 100) * 115 + (rpm / 7000) * 25) * 10) / 10;
      const egr = load > 75 ? 0 : Math.max(0, Math.round((55 - load * 0.65) * 10) / 10);
      const eot = Math.round((coolant + 6 + wave2 * 2) * 10) / 10;
      const iacv = Math.max(8, Math.min(100, Math.round((42 - throttle * 0.55) * 10) / 10));
      const baro = Math.round((100.2 + wave2 * 0.2) * 10) / 10;
      const tpVolt = Math.round((0.48 + (throttle / 100) * 4.02) * 1000) / 1000;
      const ectVolt = Math.max(0.25, Math.min(4.6, Math.round((3.4 - ((coolant - 25) / 105) * 2.75) * 1000) / 1000));
      const iatVolt = Math.max(0.4, Math.min(4.5, Math.round((3.1 - ((iat - 20) / 85) * 1.95) * 1000) / 1000));
      const mapVolt = Math.round((0.35 + (map / 105) * 2.75) * 1000) / 1000;

      return {
        timestamp: Date.now(),
        rpm,
        speed,
        coolant,
        load,
        timing,
        stft,
        ltft,
        throttle,
        maf,
        map,
        iat,
        voltage,
        o2Voltage,
        injectorMs,
        boost,
        railPressure,
        egr,
        eot,
        iacv,
        baro,
        tpVolt,
        ectVolt,
        iatVolt,
        mapVolt
      };
    }
  }

  return {
    SCENARIO_PROFILES,
    CarSimulator
  };
}));
