(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ReleaseConfig = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const APP_VERSION = '1.5.0';
  const PRODUCT_NAME = 'ProNaluedon Moto';
  const GITHUB_OWNER = 'thegodth85039-web';
  const GITHUB_REPO = 'ProNaluedonMoto';
  const INSTALLER_PREFIX = 'ProNaluedon-Moto-Setup-';
  const FTDI_DRIVER_URL = 'https://ftdichip.com/drivers/d2xx-drivers/';
  const DEFAULT_NOTIFY_SERVER_URL = 'http://127.0.0.1:3000';

  function isGithubConfigured(owner = GITHUB_OWNER, repo = GITHUB_REPO) {
    const o = String(owner || '').trim();
    const r = String(repo || '').trim();
    return Boolean(o && r && !/YOUR_GITHUB_USERNAME|REPLACE_ME/i.test(o) && !/YOUR_REPO/i.test(r));
  }

  function getGithubReleasesPageUrl(owner = GITHUB_OWNER, repo = GITHUB_REPO) {
    const o = String(owner || GITHUB_OWNER).trim();
    const r = String(repo || GITHUB_REPO).trim();
    return `https://github.com/${o}/${r}/releases`;
  }

  function getGithubLatestApiUrl(owner = GITHUB_OWNER, repo = GITHUB_REPO) {
    const o = String(owner || GITHUB_OWNER).trim();
    const r = String(repo || GITHUB_REPO).trim();
    return `https://api.github.com/repos/${o}/${r}/releases/latest`;
  }

  function getExpectedInstallerName(version = APP_VERSION) {
    const v = String(version || APP_VERSION).trim();
    return `${INSTALLER_PREFIX}${v}.exe`;
  }

  const CHANGELOGS = [
    {
      version: '1.5.0',
      date: '2026-12-19',
      title: 'จับคู่ ECM ID 111 รุ่นแม่นยำ 100% + ตารางกราฟ Log 2D แบบ TunerPro + ดูด ROM จริง & VR + มอนิเตอร์ผู้ใช้งานออนไลน์สด',
      items: [
        'แก้การถอดรหัส ECM ID 5 ไบต์ (Offset 4..8) และเชื่อมฐานข้อมูล Honda 111 รุ่นแบบ Exact Match 100% แสดงทุกรุ่นที่รหัสตรงกัน ไม่มีค่าเดาหรือค่าสุ่ม พร้อมแผง Debug ตรวจ TX/RX + Checksum',
        'เพิ่มการเชื่อมต่อสายจูน FTDI ครั้งเดียวใช้งานได้ทั่วทั้งโปรแกรม/เว็บ พร้อมระบบดูด ROM จริงผ่าน Honda K-Line (Keihin), โหมด Virtual Read (VR) จากคลัง ECM Library, ระบบอัปโหลดเข้าคลังอัตโนมัติ และตัวสแกนโปรโตคอล K-Line แบบ Read-Only',
        'เพิ่มตาราง Log 2D Heatmap (RPM × TPS) สไตล์ TunerPro ในหน้า "กราฟ Log" แสดงคำแนะนำจุดที่ควรเพิ่ม/ลดน้ำมัน, ค่า AFR, เวลาฉีด, องศาไฟ, จำนวน Hit พร้อมส่งคำแนะนำไปปรับในหน้า Tuning Pro ในคลิกเดียว (จำกัด ±5%) และส่งออก CSV',
        'เพิ่มระบบแสดงสถานะผู้ใช้งานออนไลน์สด (Live Online Presence) ทั้งหน้าเว็บและโปรแกรม Desktop .exe ในหน้าผู้ดูแลระบบ (/admin) พร้อมหน้าที่กำลังเปิด, รุ่นรถที่ต่อสายอยู่ และปุ่มเตะออก (Kick)',
        'แยกโหมดจำลองค่าสดและดูดจำลองไว้สำหรับผู้ดูแลระบบ (Admin) เท่านั้น เพื่อไม่ให้ปะปนกับข้อมูลรถจริงของผู้ใช้งานทั่วไป'
      ]
    },
    {
      version: '1.4.0',
      date: '2026-12-19',
      title: 'ระบบรีเซ็ต HWID v2 ใหม่ทั้งหมด + แจ้งเตือนจากแอดมินแบบเรียลไทม์ + ซ่อนหน้าโหลด .exe ในโปรแกรม',
      items: [
        'อัปเกรดระบบผูกเครื่องเป็น HWID v2 (PND2) พร้อมเปลี่ยนชุดกุญแจ Ed25519 ใหม่ทั้งหมด — บังคับออกจากระบบทุกเครื่องเพื่อรับรหัส HWID ใหม่และคีย์ชุดใหม่จากแอดมิน',
        'เพิ่มระบบรับประกาศแจ้งเตือนจากแอดมินทั้งในแอป Desktop และเว็บ (แถบประกาศด้านบน, Popup ประกาศด่วน และประวัติในหน้าแจ้งเตือน) พร้อมรองรับการแจ้งเตือนเจาะจงรายเครื่อง HWID',
        'เพิ่มแท็บ "สร้าง Key HWID (Ed25519)" และ "แจ้งเตือนผู้ใช้งาน" ในหน้าเว็บแอดมิน (/admin) พร้อมประวัติคีย์และปุ่มคัดลอกข้อความส่งลูกค้า',
        'ซ่อนแท็บ "ดาวน์โหลด .exe" ภายในโปรแกรม Desktop ให้แสดงเฉพาะบนหน้าเว็บเท่านั้น เพื่อหน้าตาโปรแกรมที่สะอาดและไม่ซ้ำซ้อน'
      ]
    },
    {
      version: '1.3.0',
      date: '2026-12-19',
      title: 'ตัวแก้ตาราง .bin/.xdf เต็มจอแบบ TunerPro + Wizard ดูด/อัด 4 ขั้น + AI ช่วยจูนออฟไลน์',
      items: [
        'หน้าจูนเต็มความกว้างหน้าจอ (100% Full-Width) พร้อมตาราง 25×21, ปุ่มพับแผงซ้าย/เต็มจอตาราง, แถบเลื่อนลื่นชัด และเส้นลากปรับขนาดแผงโครงสร้างพารามิเตอร์',
        'ล็อกรับเฉพาะไฟล์ .BIN และ .XDF ทั้งในโปรแกรมและเว็บ พร้อมแสดงช่อง ERR สีแดงและบล็อกการอัดทันทีหากที่อยู่เกินไฟล์หรือสูตรคำนวณผิด',
        'หน้าต่างดูด/อัดไฟล์กล่อง ECU แบบ Wizard 4 ขั้น โทนมืดเขียวมรกต ใช้ HondaECU ดูด/อัด Keihin ผ่าน FTDI, จับคู่ .xdf อัตโนมัติจากคลัง ECM Library 111 รุ่น และล็อกกล่อง Shindengen เพื่อความปลอดภัย',
        'เช็กลิสต์กันกล่องหลับ 7 ข้อ (บังคับผ่านครบทุกข้อ + พิมพ์คำว่า "ยืนยัน" + กันคอมหลับ + เช็กสายชาร์จโน๊ตบุ๊ก + สำรองไฟล์เดิม + อ่าน ECM ID ซ้ำหลังอัด)',
        'แถบค่าสดจริง 7 ช่อง (RPM, TPS, AFR/O2, IGN, INJ, BATT, ECT) + Live Trace พร้อมรอยทางและตัวเลือกแกน TPS/MAP และปิดโหมดจำลองในโหมดใช้งานจริง',
        'แผงขวา "🤖 AI ช่วยจูน" (ทำงานในเครื่อง ไม่ต้องใช้เน็ต) ครบ 3 โหมด: เลือกอาการ/สเปกรถ 6 อาการพร้อมพรีวิวบนตาราง, สแกนจุดอันตรายอัตโนมัติ และเสนอปรับน้ำมันจาก AFR/O2 จริงไม่เกิน ±5%'
      ]
    },
    {
      version: '1.2.1',
      date: '2026-12-18',
      title: 'แผงตรวจเช็กเซนเซอร์ 0–5V, สถานะเครื่องยนต์จริง และทดสอบลิ้นเร่ง TPS Sweep',
      items: [
        'แทนที่กล่องสวิตช์เดิมที่ส่วนใหญ่เป็นขีด (-) ด้วยแผงตรวจเช็กเซนเซอร์ 0–5V จริงที่รองรับสาย FTDI 100% (TP V / ECT V / IAT V / MAP V / O2 / แบต) พร้อมเตือนสายขาดหรือช็อตลงกราวด์',
        'วิเคราะห์สถานะเครื่องยนต์แบบเรียลไทม์ (ดับเครื่อง / เดินเบา / กำลังเร่ง / ถอนคันเร่งตัดน้ำมัน Decel Cut / บิดสุด WOT) และระบบชาร์จแบตเตอรี่/แผ่นชาร์จ',
        'เพิ่มโหมดทดสอบลิ้นเร่ง TPS Sweep (0→100%) วาดกราฟแรงดันจับจุดสะดุดหรือไฟตกอัตโนมัติ และแสดงแถบสวิตช์ 0xD1 เฉพาะเมื่อกล่องตอบกลับจริง'
      ]
    },
    {
      version: '1.2.0',
      date: '2026-12-18',
      title: 'ศูนย์อัปเดต & เช็กเวอร์ชันในโปรแกรม + ระบบล็อกอินผูกเครื่อง (HWID License Key)',
      items: [
        'เพิ่มปุ่มอัปเดต & แสดงเวอร์ชันตลอดเวลาบนแถบด้านบน + หน้าศูนย์อัปเดตแสดงจุดเด่นแนะนำให้อัปเดตและรองรับเซิร์ฟเวอร์อัปเดตกำหนดเอง',
        'ระบบล็อกอิน HWID Key เข้ารหัส Ed25519 (ใช้งาน Offline ไม่ต้องต่อเน็ต) รองรับคีย์รายเดือน (กำหนดกี่เดือนก็ได้) และคีย์ถาวร (Lifetime)',
        'แสดงป้ายสถานะคีย์ (ถาวร / เหลือ X วัน) บนแถบบนสุด พร้อมระบบแจ้งเตือนต่ออายุล่วงหน้าเมื่อเหลือ <= 7 วัน และป้องกันการหมุนเวลาย้อนหลัง'
      ]
    },
    {
      version: '1.1.0',
      date: '2026-12-17',
      title: 'เชื่อมต่อสาย FTDI D2XX อ่านค่าสดครบทุกตาราง + กันแสดงมั่ว 100% + Dual-Mode Sport HUD',
      items: [
        'อ่านค่าสดผ่านไดรเวอร์ FTDI D2XX (ftd2xx.dll) โดยตรงในแอป Desktop — Fast-Init แม่นยำพร้อมสแกนตาราง K-Line อัตโนมัติ (0x10 / 0x11 / 0x13 / 0x17 / 0x20 / 0xD1)',
        'กรอง Checksum K-Line เข้มงวด + ตัดค่า 0xFF/0xFFFF ที่ไม่มีเซนเซอร์ + สวิตช์ "เฉพาะค่าที่กล่องนี้ส่งจริง" ไม่แสดงมั่วและไม่สลับค่าข้ามช่อง',
        'เพิ่มชุดข้อมูลวินิจฉัยจริง: แรงดันเซนเซอร์ 0–5V (TP V / ECT V / IAT V / MAP V), สวิตช์/ปั๊มติ๊กจาก Table 0xD1, โค้ด Honda ปัจจุบัน+ประวัติแปลไทย และ Raw K-Line Table Inspector',
        'ระบุรุ่นรถ + รหัสกล่อง (38770/30400) + ECMID อัตโนมัติทั้งหน้าหลักและ Sport HUD พร้อมปุ่มลงทะเบียนกล่องใหม่ทันที',
        'อัปเกรด Sport HUD สองโหมด (Track TFT / Tuner Pro 16 ค่า + กราฟ), 3 ธีม (Racing / Cyber / Day), โหลดหัวฉีด (Duty %), สถานะ O2 บาง/พอดี/หนา และปุ่มกันจอดับ (Wake Lock)'
      ]
    },
    {
      version: '1.0.0',
      date: '2026-12-17',
      title: 'เปิดตัวตัวติดตั้ง Windows (.exe) + ระบบป้องกันกล่องดับ 7 ชั้น + อัปเดตในแอป',
      items: [
        'ระบบ Anti-Brick Pre-Flight 7 ชั้น: ตรวจ ECMID จริงจากกล่องเทียบไฟล์ .bin (ห้ามอัดเด็ดขาดถ้าไม่ตรงรุ่น/ค่าย), บังคับเครื่องดับสนิท RPM = 0 และแบตเตอรี่ >= 12.2V',
        'รองรับการลงทะเบียนรหัสกล่องรุ่นใหม่ (Bind ECMID) เก็บไว้ในเครื่องและตรวจสอบไฟล์ทั้งค่าย Keihin (38770) และ Shindengen (30400)',
        'รองรับอัดไฟล์ผ่านสาย FTDI D2XX โดยตรงและโปรแกรม HondaECU ภายนอก พร้อมหน้าจอแสดงสถานะพร้อมอัด',
        'ดูค่าสดมอเตอร์ไซค์ PGM-FI / OBD-II Euro 5, กราฟ Log, โค้ด DTC ภาษาไทย, ตรวจสุขภาพ + จับเวลา 0–100 km/h และ Sport HUD เต็มจอ',
        'ติดตั้งระบบ Auto-Update ในโปรแกรม (เช็กเวอร์ชันใหม่อัตโนมัติ, ดาวน์โหลดและรีสตาร์ตติดตั้งทันทีไม่ต้องโหลดใหม่)'
      ]
    }
  ];

  return {
    APP_VERSION,
    PRODUCT_NAME,
    GITHUB_OWNER,
    GITHUB_REPO,
    INSTALLER_PREFIX,
    FTDI_DRIVER_URL,
    DEFAULT_NOTIFY_SERVER_URL,
    CHANGELOGS,
    isGithubConfigured,
    getGithubReleasesPageUrl,
    getGithubLatestApiUrl,
    getExpectedInstallerName
  };
}));
