(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.DiagnosticsEngine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function evaluateHealthReport(telemetry, dtcs) {
    if (!telemetry || !Number.isFinite(Number(telemetry.rpm))) {
      return {
        ready: false,
        score: null,
        overall: 'รอข้อมูลค่าสดจากรถ',
        overallLevel: 'muted',
        checks: []
      };
    }

    const checks = [];
    let score = 100;
    const dtcArr = Array.isArray(dtcs) ? dtcs : [];

    // 1. Coolant Temperature
    const ect = Number(telemetry.coolant);
    if (!Number.isFinite(ect)) {
      checks.push({
        id: 'coolant',
        title: 'ระบบระบายความร้อน (Coolant)',
        status: 'warn',
        valueText: 'ไม่มีข้อมูล',
        advice: 'กล่อง ECU ไม่ได้ส่งค่าอุณหภูมิน้ำหล่อเย็น'
      });
    } else if (ect >= 104) {
      score -= 30;
      checks.push({
        id: 'coolant',
        title: 'ระบบระบายความร้อน (Coolant)',
        status: 'fail',
        valueText: `${ect.toFixed(1)} °C`,
        advice: 'ความร้อนสูงผิดปกติ! ควรจอดตรวจเช็กพัดลมหม้อน้ำ น้ำยาหล่อเย็น และวาล์วน้ำทันที'
      });
    } else if (ect < 72 || ect >= 99) {
      score -= 10;
      checks.push({
        id: 'coolant',
        title: 'ระบบระบายความร้อน (Coolant)',
        status: 'warn',
        valueText: `${ect.toFixed(1)} °C`,
        advice: ect < 72
          ? 'เครื่องยังไม่ถึงอุณหภูมิทำงาน (หากขับทางไกลแล้วยังต่ำกว่า 75°C อาจเกิดจากวาล์วน้ำค้างเปิด)'
          : 'อุณหภูมิเริ่มสูง ควรเฝ้าระวังเมื่อรถติดหรือขึ้นทางชัน'
      });
    } else {
      checks.push({
        id: 'coolant',
        title: 'ระบบระบายความร้อน (Coolant)',
        status: 'ok',
        valueText: `${ect.toFixed(1)} °C`,
        advice: 'อุณหภูมิน้ำหล่อเย็นอยู่ในช่วงทำงานปกติ (80 - 98 °C)'
      });
    }

    // 2. Battery / Charging System
    const volt = Number(telemetry.voltage);
    if (!Number.isFinite(volt) || volt <= 0) {
      checks.push({
        id: 'voltage',
        title: 'ระบบไฟแบตเตอรี่ / ไดชาร์จ',
        status: 'warn',
        valueText: 'ไม่มีข้อมูล',
        advice: 'ไม่พบค่าแรงดันไฟฟ้าจากสายจูน'
      });
    } else if (volt < 12.2 || volt > 15.0) {
      score -= 25;
      checks.push({
        id: 'voltage',
        title: 'ระบบไฟแบตเตอรี่ / ไดชาร์จ',
        status: 'fail',
        valueText: `${volt.toFixed(2)} V`,
        advice: volt < 12.2
          ? 'แรงดันไฟต่ำมาก! ไดชาร์จอาจไม่ชาร์จหรือแบตเตอรี่เสื่อม'
          : 'แรงดันไฟสูงเกินไป คัทเอาท์ไดชาร์จอาจมีปัญหา'
      });
    } else if (volt < 13.3) {
      score -= 10;
      checks.push({
        id: 'voltage',
        title: 'ระบบไฟแบตเตอรี่ / ไดชาร์จ',
        status: 'warn',
        valueText: `${volt.toFixed(2)} V`,
        advice: 'หากเครื่องยนต์กำลังติดอยู่ แรงดันไฟควรอยู่ราว 13.5 - 14.5V (เช็กมัดไฟ / แผ่นชาร์จ / แบตเตอรี่)'
      });
    } else {
      checks.push({
        id: 'voltage',
        title: 'ระบบไฟแบตเตอรี่ / ไดชาร์จ',
        status: 'ok',
        valueText: `${volt.toFixed(2)} V`,
        advice: 'ไดชาร์จจ่ายไฟเลี้ยงระบบสมบูรณ์ (13.3 - 14.8V)'
      });
    }

    // 3. Fuel Trim (STFT & LTFT)
    const stft = Number(telemetry.stft);
    const ltft = Number(telemetry.ltft);
    if (!Number.isFinite(stft) && !Number.isFinite(ltft)) {
      checks.push({
        id: 'fuelTrim',
        title: 'ส่วนผสมน้ำมันเชื้อเพลิง (Fuel Trim)',
        status: 'warn',
        valueText: 'ไม่มีข้อมูล',
        advice: 'กล่อง ECU ไม่ได้ส่งค่า STFT/LTFT'
      });
    } else {
      const maxAbs = Math.max(Number.isFinite(stft) ? Math.abs(stft) : 0, Number.isFinite(ltft) ? Math.abs(ltft) : 0);
      const valStr = `STFT ${Number.isFinite(stft) ? stft.toFixed(1) : '-'}% | LTFT ${Number.isFinite(ltft) ? ltft.toFixed(1) : '-'}%`;
      if (maxAbs >= 15) {
        score -= 22;
        checks.push({
          id: 'fuelTrim',
          title: 'ส่วนผสมน้ำมันเชื้อเพลิง (Fuel Trim)',
          status: 'fail',
          valueText: valStr,
          advice: 'ECU ชดเชยน้ำมันมากผิดปกติ (±15% ขึ้นไป) — ตรวจเช็กท่ออากาศรั่ว แอร์โฟลว์ หัวฉีด หรือแรงดันปั๊มติ๊ก'
        });
      } else if (maxAbs >= 9) {
        score -= 10;
        checks.push({
          id: 'fuelTrim',
          title: 'ส่วนผสมน้ำมันเชื้อเพลิง (Fuel Trim)',
          status: 'warn',
          valueText: valStr,
          advice: 'ค่าชดเชยน้ำมันเริ่มเบี่ยงเบนเล็กน้อย ควรสังเกตอาการสะดุดหรือกินน้ำมัน'
        });
      } else {
        checks.push({
          id: 'fuelTrim',
          title: 'ส่วนผสมน้ำมันเชื้อเพลิง (Fuel Trim)',
          status: 'ok',
          valueText: valStr,
          advice: 'อัตราส่วนผสมอากาศ-น้ำมันสมบูรณ์ (ใกล้เคียง 0%)'
        });
      }
    }

    // 4. Intake Air Temp & Idle Stability
    const iat = Number(telemetry.iat);
    const rpm = Number(telemetry.rpm);
    const speed = Number(telemetry.speed);
    if (Number.isFinite(iat) && iat >= 55) {
      score -= 8;
      checks.push({
        id: 'intakeAndIdle',
        title: 'อุณหภูมิไอดี & รอบเดินเบา',
        status: 'warn',
        valueText: `IAT ${iat.toFixed(1)} °C | ${Math.round(rpm)} RPM`,
        advice: 'อากาศไอดีร้อนจัด ทำให้กำลังเครื่องลดลงและ ECU อาจดึงองศาไฟลง'
      });
    } else if (Number.isFinite(speed) && speed === 0 && (rpm < 550 || rpm > 1200)) {
      score -= 8;
      checks.push({
        id: 'intakeAndIdle',
        title: 'อุณหภูมิไอดี & รอบเดินเบา',
        status: 'warn',
        valueText: `เดินเบา ${Math.round(rpm)} RPM`,
        advice: 'รอบเดินเบาไม่อยู่ในช่วง 600 - 1,000 RPM (อาจเพิ่งสตาร์ทเย็นหรือลิ้นปีกผีเสื้อสกปรก)'
      });
    } else {
      checks.push({
        id: 'intakeAndIdle',
        title: 'อุณหภูมิไอดี & รอบเดินเบา',
        status: 'ok',
        valueText: `IAT ${Number.isFinite(iat) ? iat.toFixed(1) + ' °C' : '-'} | ${Math.round(rpm)} RPM`,
        advice: 'อุณหภูมิอากาศไอดีและรอบเครื่องทำงานปกติ'
      });
    }

    // 5. Stored DTCs
    if (dtcArr.length >= 3) {
      score -= 25;
      checks.push({
        id: 'dtc',
        title: 'โค้ดปัญหาเครื่องยนต์ (DTC)',
        status: 'fail',
        valueText: `พบ ${dtcArr.length} โค้ด (${dtcArr.join(', ')})`,
        advice: 'พบโค้ดปัญหาหลายรายการ ควรเปิดแท็บ "โค้ดปัญหา (DTC)" เพื่อดูสาเหตุและแก้ไข'
      });
    } else if (dtcArr.length > 0) {
      score -= 12;
      checks.push({
        id: 'dtc',
        title: 'โค้ดปัญหาเครื่องยนต์ (DTC)',
        status: 'warn',
        valueText: `พบ ${dtcArr.length} โค้ด (${dtcArr.join(', ')})`,
        advice: 'พบโค้ดปัญหาค้างในกล่อง ECU แนะนำตรวจสอบคำอธิบายในแท็บ DTC'
      });
    } else {
      checks.push({
        id: 'dtc',
        title: 'โค้ดปัญหาเครื่องยนต์ (DTC)',
        status: 'ok',
        valueText: 'ไม่พบโค้ดปัญหา (0 โค้ด)',
        advice: 'ระบบไม่พบข้อผิดพลาดบันทึกในกล่อง ECU'
      });
    }

    score = Math.max(0, Math.min(100, score));
    let overall = 'สภาพดีเยี่ยม พร้อมใช้งาน';
    let overallLevel = 'ok';
    if (score < 60) {
      overall = 'พบจุดผิดปกติสำคัญ ควรตรวจเช็ก';
      overallLevel = 'fail';
    } else if (score < 85) {
      overall = 'สภาพพอใช้ มีจุดที่ควรเฝ้าระวัง';
      overallLevel = 'warn';
    }

    return {
      ready: true,
      timestamp: new Date().toISOString(),
      score,
      overall,
      overallLevel,
      checks
    };
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function generateHealthReportHtml(report, vehicleId, dtcs, lookupDtcFn) {
    const v = vehicleId || {};
    const dtcList = Array.isArray(dtcs) ? dtcs : [];
    const when = new Date().toLocaleString('th-TH');
    const statusBadge = (st) => st === 'ok' ? 'ปกติ' : st === 'warn' ? 'เฝ้าระวัง' : 'ผิดปกติ';
    const statusColor = (st) => st === 'ok' ? '#10b981' : st === 'warn' ? '#f59e0b' : '#ef4444';

    const rowsHtml = (report.checks || []).map((c) => `
      <tr>
        <td><strong>${escapeHtml(c.title)}</strong></td>
        <td style="color:${statusColor(c.status)}; font-weight:bold;">${statusBadge(c.status)}</td>
        <td><code>${escapeHtml(c.valueText)}</code></td>
        <td>${escapeHtml(c.advice)}</td>
      </tr>
    `).join('');

    const dtcHtml = dtcList.length
      ? dtcList.map((code) => {
          const info = typeof lookupDtcFn === 'function' ? lookupDtcFn(code) : { code, title: code, advice: '' };
          return `<li><strong>${escapeHtml(info.code)}</strong>: ${escapeHtml(info.title)} — ${escapeHtml(info.advice)}</li>`;
        }).join('')
      : '<li>ไม่พบโค้ดปัญหา (0 โค้ด)</li>';

    return `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<title>รายงานตรวจสุขภาพรถยนต์ - ProNaluedon Car Monitor</title>
<style>
  body { font-family: 'Noto Sans Thai', 'Segoe UI', sans-serif; margin: 32px; color: #0f172a; background: #f8fafc; }
  .box { background: #fff; border: 1px solid #cbd5e1; border-radius: 12px; padding: 24px; max-width: 920px; margin: 0 auto; }
  h1 { margin: 0 0 6px 0; font-size: 22px; }
  .sub { color: #64748b; font-size: 13px; margin-bottom: 18px; }
  .score { display: inline-block; padding: 8px 16px; border-radius: 8px; font-weight: 700; font-size: 18px; background: #ecfeff; color: #0e7490; border: 1px solid #a5f3fc; margin-bottom: 16px; }
  .meta { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; background: #f1f5f9; padding: 12px 16px; border-radius: 8px; font-size: 13px; margin-bottom: 18px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; font-size: 13.5px; }
  th, td { border-bottom: 1px solid #e2e8f0; padding: 10px 8px; text-align: left; }
  th { background: #f8fafc; color: #475569; }
</style>
</head>
<body>
  <div class="box">
    <h1>รายงานตรวจสุขภาพรถยนต์ (ProNaluedon Car Monitor)</h1>
    <div class="sub">วันที่ออกรายงาน: ${escapeHtml(when)}</div>
    <div class="score">คะแนนสุขภาพรวม: ${report.score ?? '-'} / 100 (${escapeHtml(report.overall)})</div>
    <div class="meta">
      <div><strong>รุ่นรถ / VIN Info:</strong> ${escapeHtml(v.makeSummary || '-')}</div>
      <div><strong>เลขตัวถัง (VIN):</strong> ${escapeHtml(v.vin || '-')}</div>
      <div><strong>รหัสกล่อง (CAL ID):</strong> ${escapeHtml(v.calId || '-')}</div>
      <div><strong>โปรโตคอล / สาย:</strong> ${escapeHtml(v.protocol || '-')}</div>
    </div>
    <h3>ผลการวิเคราะห์ระบบย่อย</h3>
    <table>
      <thead><tr><th>ระบบ</th><th>สถานะ</th><th>ค่าที่วัดได้</th><th>คำแนะนำ</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <h3>รายการโค้ดปัญหา (DTC)</h3>
    <ul>${dtcHtml}</ul>
  </div>
</body>
</html>`;
  }

  class PerformanceTracker {
    constructor() {
      this.resetAll();
    }

    resetPeaks() {
      this.peaks = {
        maxRpm: null,
        maxSpeed: null,
        maxCoolant: null,
        maxLoad: null,
        maxMaf: null,
        minVoltage: null
      };
    }

    resetTimer() {
      this.timer = {
        status: 'waiting', // 'waiting' | 'armed' | 'running' | 'done'
        startTime: null,
        elapsedMs: 0,
        time0_60: null,
        time0_100: null,
        best0_60: this.timer ? this.timer.best0_60 : null,
        best0_100: this.timer ? this.timer.best0_100 : null
      };
    }

    resetAll() {
      this.resetPeaks();
      this.timer = {
        status: 'waiting',
        startTime: null,
        elapsedMs: 0,
        time0_60: null,
        time0_100: null,
        best0_60: null,
        best0_100: null
      };
    }

    update(sample) {
      if (!sample) return this.getState();
      const now = Number.isFinite(Number(sample.timestamp)) ? Number(sample.timestamp) : Date.now();

      // Update Peaks
      if (Number.isFinite(sample.rpm)) {
        this.peaks.maxRpm = this.peaks.maxRpm === null ? sample.rpm : Math.max(this.peaks.maxRpm, sample.rpm);
      }
      if (Number.isFinite(sample.speed)) {
        this.peaks.maxSpeed = this.peaks.maxSpeed === null ? sample.speed : Math.max(this.peaks.maxSpeed, sample.speed);
      }
      if (Number.isFinite(sample.coolant)) {
        this.peaks.maxCoolant = this.peaks.maxCoolant === null ? sample.coolant : Math.max(this.peaks.maxCoolant, sample.coolant);
      }
      if (Number.isFinite(sample.load)) {
        this.peaks.maxLoad = this.peaks.maxLoad === null ? sample.load : Math.max(this.peaks.maxLoad, sample.load);
      }
      if (Number.isFinite(sample.maf)) {
        this.peaks.maxMaf = this.peaks.maxMaf === null ? sample.maf : Math.max(this.peaks.maxMaf, sample.maf);
      }
      if (Number.isFinite(sample.voltage) && sample.voltage > 0) {
        this.peaks.minVoltage = this.peaks.minVoltage === null ? sample.voltage : Math.min(this.peaks.minVoltage, sample.voltage);
      }

      // Update 0-60 / 0-100 Acceleration Timer
      if (Number.isFinite(sample.speed)) {
        const spd = sample.speed;
        const t = this.timer;

        if (spd <= 1) {
          if (t.status === 'waiting' || t.status === 'done') {
            t.status = 'armed';
            t.startTime = null;
            t.elapsedMs = 0;
          } else if (t.status === 'running') {
            // Aborted run back to standstill -> re-arm
            t.status = 'armed';
            t.startTime = null;
            t.elapsedMs = 0;
          }
        } else if (t.status === 'armed' && spd >= 2) {
          t.status = 'running';
          t.startTime = now;
          t.elapsedMs = 0;
          t.time0_60 = null;
          t.time0_100 = null;
        }

        if (t.status === 'running' && t.startTime !== null) {
          t.elapsedMs = Math.max(0, now - t.startTime);
          if (t.time0_60 === null && spd >= 60) {
            t.time0_60 = Math.round((t.elapsedMs / 1000) * 100) / 100;
            if (t.best0_60 === null || t.time0_60 < t.best0_60) t.best0_60 = t.time0_60;
          }
          if (t.time0_100 === null && spd >= 100) {
            t.time0_100 = Math.round((t.elapsedMs / 1000) * 100) / 100;
            if (t.best0_100 === null || t.time0_100 < t.best0_100) t.best0_100 = t.time0_100;
            t.status = 'done';
          }
        }
      }

      return this.getState();
    }

    getState() {
      return {
        peaks: Object.assign({}, this.peaks),
        timer: Object.assign({}, this.timer)
      };
    }
  }

  /**
   * Evaluate live motorcycle engine, charging, O2, and thermal operating states strictly from real telemetry.
   * Returns 'mute' states whenever fields are missing (zero fabrication).
   */
  function evaluateEngineOperatingState(sample) {
    const s = sample || {};
    const numOrNull = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) ? Number(v) : null;
    const rpm = numOrNull(s.rpm);
    const throttle = numOrNull(s.throttle);
    const injector = numOrNull(s.injectorMs);
    const voltage = numOrNull(s.voltage);
    const o2 = numOrNull(s.o2Voltage);
    const stft = numOrNull(s.stft);
    const temp = numOrNull(s.coolant ?? s.eot);

    let engineMode;
    if (rpm === null) {
      engineMode = { label: 'รอสัญญาณ', detail: 'ยังไม่พบสัญญาณรอบเครื่อง', level: 'mute' };
    } else if (rpm === 0) {
      engineMode = { label: 'ดับเครื่อง (เปิดสวิตช์)', detail: 'พร้อมเช็กเซนเซอร์ 0–5V / ทดสอบลิ้นเร่ง TPS', level: 'info' };
    } else if (rpm >= 2000 && throttle !== null && throttle <= 2 && injector !== null && injector <= 0.1) {
      engineMode = { label: 'ถอนคันเร่งตัดน้ำมัน (Decel Cut)', detail: 'กล่องตัดการฉีดน้ำมันขณะยกคันเร่ง', level: 'info' };
    } else if (throttle !== null && throttle >= 85) {
      engineMode = { label: 'บิดสุด (WOT)', detail: 'เปิดลิ้นเร่งเต็มที่', level: 'warn' };
    } else if (rpm > 0 && rpm <= 2200 && (throttle === null || throttle <= 3)) {
      engineMode = { label: 'เดินเบา (Idle)', detail: `${Math.round(rpm)} RPM`, level: 'ok' };
    } else {
      engineMode = { label: 'กำลังเร่ง (Part Throttle)', detail: `${Math.round(rpm)} RPM`, level: 'ok' };
    }

    let chargingState;
    if (voltage === null) {
      chargingState = { label: 'รอสัญญาณ', detail: 'ไม่มีค่าแรงดันแบต', level: 'mute' };
    } else if (voltage > 15.0) {
      chargingState = { label: 'ไฟเกิน! (>15.0V)', detail: 'ระวังแผ่นชาร์จเสีย/โอเวอร์ชาร์จ', level: 'bad' };
    } else if (rpm !== null && rpm > 0 && voltage >= 13.2) {
      chargingState = { label: 'กำลังชาร์จปกติ', detail: `${voltage.toFixed(2)} V (แผ่นชาร์จทำงานดี)`, level: 'ok' };
    } else if (rpm !== null && rpm > 0 && voltage < 13.2) {
      chargingState = { label: 'ชาร์จไม่เข้า (<13.2V)', detail: `${voltage.toFixed(2)} V — เช็กมัดไฟ/แผ่นชาร์จ`, level: 'warn' };
    } else if (voltage >= 12.3) {
      chargingState = { label: 'แบตพร้อมสตาร์ต', detail: `${voltage.toFixed(2)} V (ดับเครื่อง)`, level: 'ok' };
    } else {
      chargingState = { label: 'แบตอ่อน (<12.3V)', detail: `${voltage.toFixed(2)} V — ควรชาร์จหรือเปลี่ยนแบต`, level: 'bad' };
    }

    let o2State;
    if (o2 === null) {
      o2State = { label: 'ไม่มีค่า O2', detail: 'รุ่นนี้ไม่ส่งหรือยังรอสัญญาณ', level: 'mute' };
    } else {
      const stftHint = stft !== null ? ` • STFT ${stft >= 0 ? '+' : ''}${stft.toFixed(1)}%` : '';
      if (o2 < 0.35) {
        o2State = { label: 'บาง (Lean)', detail: `${o2.toFixed(3)} V${stftHint}`, level: 'warn' };
      } else if (o2 > 0.60) {
        o2State = { label: 'หนา (Rich)', detail: `${o2.toFixed(3)} V${stftHint}`, level: 'warn' };
      } else {
        o2State = { label: 'พอดี (~14.7)', detail: `${o2.toFixed(3)} V${stftHint}`, level: 'ok' };
      }
    }

    let thermalState;
    if (temp === null) {
      thermalState = { label: 'รอสัญญาณ', detail: 'ไม่มีค่าอุณหภูมิเครื่อง', level: 'mute' };
    } else if (temp >= 112) {
      thermalState = { label: 'ร้อนจัด!', detail: `${Math.round(temp)} °C`, level: 'bad' };
    } else if (temp >= 98) {
      thermalState = { label: 'เริ่มร้อนสูง', detail: `${Math.round(temp)} °C`, level: 'warn' };
    } else if (temp < 55) {
      thermalState = { label: 'เครื่องเย็น (Warm-up)', detail: `${Math.round(temp)} °C`, level: 'info' };
    } else {
      thermalState = { label: 'อุณหภูมิปกติ', detail: `${Math.round(temp)} °C`, level: 'ok' };
    }

    return { engineMode, chargingState, o2State, thermalState };
  }

  /**
   * Evaluate raw 0-5V sensor rails, O2 sensor, and battery voltage for open/short-circuit detection.
   */
  function evaluateSensorVoltages(sample) {
    const s = sample || {};
    const numOrNull = (v) => (v !== undefined && v !== null && v !== '' && Number.isFinite(Number(v))) ? Number(v) : null;
    const throttle = numOrNull(s.throttle);

    const railSpecs = [
      { key: 'tpVolt', title: 'ลิ้นเร่ง (TP V)', maxScale: 5.0, unit: 'V', decimals: 2, is5V: true },
      { key: 'ectVolt', title: 'อุณหภูมิเครื่อง (ECT/EOT V)', maxScale: 5.0, unit: 'V', decimals: 2, is5V: true },
      { key: 'iatVolt', title: 'อุณหภูมิอากาศ (IAT V)', maxScale: 5.0, unit: 'V', decimals: 2, is5V: true },
      { key: 'mapVolt', title: 'แรงดันไอดี (MAP V)', maxScale: 5.0, unit: 'V', decimals: 2, is5V: true },
      { key: 'o2Voltage', title: 'เซนเซอร์ O2 (V)', maxScale: 1.25, unit: 'V', decimals: 3, isO2: true },
      { key: 'voltage', title: 'แบตเตอรี่ / ชาร์จ (V)', maxScale: 16.0, unit: 'V', decimals: 2, isBatt: true }
    ];

    return railSpecs.map((spec) => {
      const val = numOrNull(s[spec.key]);
      if (val === null) {
        return {
          key: spec.key,
          title: spec.title,
          value: null,
          maxScale: spec.maxScale,
          pctScale: 0,
          unit: spec.unit,
          decimals: spec.decimals,
          level: 'mute',
          statusText: spec.isBatt ? 'รอสัญญาณ' : 'รุ่นนี้ไม่ส่งค่า'
        };
      }

      const pctScale = Math.max(0, Math.min(100, (val / spec.maxScale) * 100));
      let level = 'ok';
      let statusText = 'ปกติ';

      if (spec.is5V) {
        if (val < 0.12) {
          level = 'bad';
          statusText = 'ช็อตลงกราวด์ (<0.12V)';
        } else if (val > 4.88) {
          level = 'bad';
          statusText = 'สายขาด / 5V ลอย (>4.88V)';
        } else if (spec.key === 'tpVolt' && throttle !== null) {
          statusText = `ปกติ (${throttle.toFixed(1)}%)`;
        } else {
          statusText = 'ปกติ (0–5V)';
        }
      } else if (spec.isO2) {
        if (val < 0.02 || val > 1.25) {
          level = 'warn';
          statusText = 'อยู่นอกช่วงปกติ';
        } else {
          statusText = 'ปกติ (0.1–0.9V)';
        }
      } else if (spec.isBatt) {
        if (val > 15.0) {
          level = 'bad';
          statusText = 'ไฟเกิน (>15V)';
        } else if (val < 11.8) {
          level = 'bad';
          statusText = 'ไฟต่ำ (<11.8V)';
        } else if (val < 12.3) {
          level = 'warn';
          statusText = 'แบตอ่อน';
        } else {
          statusText = 'ปกติ';
        }
      }

      return {
        key: spec.key,
        title: spec.title,
        value: val,
        maxScale: spec.maxScale,
        pctScale: Math.round(pctScale * 10) / 10,
        unit: spec.unit,
        decimals: spec.decimals,
        level,
        statusText
      };
    });
  }

  function createTpsSweepSession() {
    return {
      active: false,
      sampleCount: 0,
      minPct: null,
      maxPct: null,
      minVolt: null,
      maxVolt: null,
      buckets: new Array(20).fill(false),
      points: [],
      glitches: [],
      lastPct: null,
      lastVolt: null
    };
  }

  function _summarizeTpsSweep(session) {
    const filled = session.buckets.filter(Boolean).length;
    const coveragePct = Math.round((filled / 20) * 100);
    let verdictLevel = 'idle';
    let verdictText = 'กด "เริ่มเช็กลิ้นเร่ง" แล้วบิดคันเร่งช้าๆ 0→100% (แนะนำทำตอนดับเครื่อง)';

    if (session.glitches.length > 0) {
      verdictLevel = 'bad';
      verdictText = `พบความผิดปกติ ${session.glitches.length} จุด (${session.glitches[0].reason}) — เช็กสายไฟ/เปลี่ยน TPS`;
    } else if (session.active && coveragePct < 80) {
      verdictLevel = 'testing';
      verdictText = `กำลังเก็บค่า (${coveragePct}%) — บิดคันเร่งให้สุดช้าๆ แล้วผ่อนกลับ 0%`;
    } else if (coveragePct >= 80) {
      verdictLevel = 'ok';
      verdictText = `เซนเซอร์ TPS เนียนดี ไม่พบจุดสะดุดหรือไฟตก (ครอบคลุม ${coveragePct}%)`;
    } else if (!session.active && session.sampleCount > 0) {
      verdictLevel = 'warn';
      verdictText = `เก็บค่าได้ยังไม่ครบช่วง (${coveragePct}%) — ลองบิดช้าๆ ให้ครบ 0→100%`;
    }

    return {
      active: session.active,
      sampleCount: session.sampleCount,
      minPct: session.minPct,
      maxPct: session.maxPct,
      minVolt: session.minVolt,
      maxVolt: session.maxVolt,
      coveragePct,
      filledBuckets: filled,
      totalBuckets: 20,
      glitchCount: session.glitches.length,
      verdictLevel,
      verdictText
    };
  }

  function recordTpsSweepPoint(session, sample) {
    if (!session) return _summarizeTpsSweep(createTpsSweepSession());
    const s = sample || {};
    const hasPct = s.throttle !== undefined && s.throttle !== null && Number.isFinite(Number(s.throttle));
    const hasVolt = s.tpVolt !== undefined && s.tpVolt !== null && Number.isFinite(Number(s.tpVolt));
    if (!hasPct && !hasVolt) return _summarizeTpsSweep(session);

    const volt = hasVolt ? Number(s.tpVolt) : null;
    const pctRaw = hasPct ? Number(s.throttle) : Math.max(0, Math.min(100, ((volt - 0.5) / 4.0) * 100));
    const pct = Math.max(0, Math.min(100, Math.round(pctRaw * 10) / 10));

    session.sampleCount += 1;
    if (session.minPct === null || pct < session.minPct) session.minPct = pct;
    if (session.maxPct === null || pct > session.maxPct) session.maxPct = pct;
    if (volt !== null) {
      if (session.minVolt === null || volt < session.minVolt) session.minVolt = volt;
      if (session.maxVolt === null || volt > session.maxVolt) session.maxVolt = volt;
    }

    const bucketIdx = Math.min(19, Math.max(0, Math.floor(pct / 5)));
    session.buckets[bucketIdx] = true;

    const plotVolt = volt !== null ? Math.round(volt * 1000) / 1000 : Math.round((pct * 0.05) * 1000) / 1000;
    const lastPt = session.points.length ? session.points[session.points.length - 1] : null;
    if (!lastPt || Math.abs(lastPt.pct - pct) >= 0.4 || Math.abs(lastPt.volt - plotVolt) >= 0.02) {
      session.points.push({ pct, volt: plotVolt, hasRealVolt: volt !== null });
      if (session.points.length > 240) session.points.shift();
    }

    if (volt !== null) {
      if (volt < 0.10 || volt > 4.90) {
        session.glitches.push({ pct, volt, reason: 'แรงดัน TPS หลุดช่วง 0.1–4.9V' });
      } else if (session.lastPct !== null && session.lastVolt !== null && pct > session.lastPct + 3 && volt < session.lastVolt - 0.30) {
        session.glitches.push({ pct, volt, reason: 'แรงดันตกสวนทางขณะบิดคันเร่ง' });
      }
      session.lastVolt = volt;
    }
    session.lastPct = pct;

    return _summarizeTpsSweep(session);
  }

  return {
    evaluateHealthReport,
    generateHealthReportHtml,
    PerformanceTracker,
    evaluateEngineOperatingState,
    evaluateSensorVoltages,
    createTpsSweepSession,
    recordTpsSweepPoint,
    summarizeTpsSweep: _summarizeTpsSweep
  };
}));
