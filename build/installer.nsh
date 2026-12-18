; ProNaluedon Moto - Custom Branded 100% Thai NSIS Installer & Uninstaller

!ifndef BUILD_UNINSTALLER
  !define MUI_WELCOMEPAGE_TITLE_3LINES
  !define MUI_WELCOMEPAGE_TITLE "ยินดีต้อนรับสู่การติดตั้ง$\r$\nProNaluedon Moto"
  !define MUI_WELCOMEPAGE_TEXT "ตัวช่วยติดตั้งโปรแกรม ProNaluedon Moto v${VERSION} สำหรับดูค่าสดและดูแลกล่อง ECU รถจักรยานยนต์$\r$\n$\r$\n• เชื่อมต่อสาย FTDI D2XX อ่านค่าสดครบทุกตาราง ไม่แสดงมั่ว$\r$\n• ดูแรงดันเซนเซอร์ 0-5V, สวิตช์ Table 0xD1 และโค้ด Honda แปลไทย$\r$\n• ระบบอัดไฟล์กันกล่องดับ 7 ชั้น พร้อมอัปเดตเวอร์ชันใหม่อัตโนมัติ$\r$\n$\r$\nกดปุ่ม [ต่อไป] เพื่อเลือกโฟลเดอร์ติดตั้ง"

  !define MUI_DIRECTORYPAGE_TEXT_TOP "เลือกโฟลเดอร์ที่ต้องการติดตั้งโปรแกรม ProNaluedon Moto หรือกด [ติดตั้ง] เพื่อใช้ตำแหน่งแนะนำได้ทันที"
  !define MUI_DIRECTORYPAGE_TEXT_DESTINATION "โฟลเดอร์ปลายทางสำหรับติดตั้งโปรแกรม"

  !define MUI_INSTFILESPAGE_FINISHHEADER_TEXT "ติดตั้งโปรแกรมเสร็จสมบูรณ์"
  !define MUI_INSTFILESPAGE_FINISHHEADER_SUBTEXT "ติดตั้ง ProNaluedon Moto ลงในเครื่องเรียบร้อยแล้ว"

  !define MUI_FINISHPAGE_TITLE_3LINES
  !define MUI_FINISHPAGE_TITLE "ติดตั้ง ProNaluedon Moto$\r$\nเสร็จสมบูรณ์!"
  !define MUI_FINISHPAGE_TEXT "สร้างไอคอน ProNaluedon Moto บนหน้าจอ (Desktop) และ Start Menu เรียบร้อยแล้ว$\r$\n$\r$\nเมื่อเปิดโปรแกรมครั้งแรกจะมีหน้าต้อนรับช่วยตรวจเช็กไดรเวอร์สายจูน FTDI D2XX และแนะนำวิธีเชื่อมต่อสายให้ทันที"
  !define MUI_FINISHPAGE_RUN_TEXT "เปิดใช้งาน ProNaluedon Moto ทันที"

  !define MUI_ABORTWARNING
  !define MUI_ABORTWARNING_TEXT "คุณต้องการยกเลิกการติดตั้ง ProNaluedon Moto หรือไม่?"
!else
  !define MUI_UNWELCOMEPAGE_TITLE_3LINES
  !define MUI_UNWELCOMEPAGE_TITLE "ถอนการติดตั้ง$\r$\nProNaluedon Moto"
  !define MUI_UNWELCOMEPAGE_TEXT "ตัวช่วยนี้จะถอนการติดตั้งโปรแกรม ProNaluedon Moto ออกจากเครื่องของคุณ (ข้อมูลสมุดรถและรายการลงทะเบียนกล่อง ECU จะยังคงเก็บไว้อย่างปลอดภัย)$\r$\n$\r$\nกดปุ่ม [ต่อไป] เพื่อดำเนินการ"

  !define MUI_UNFINISHPAGE_TITLE_3LINES
  !define MUI_UNFINISHPAGE_TITLE "ถอนการติดตั้งเสร็จสมบูรณ์"
  !define MUI_UNFINISHPAGE_TEXT "นำโปรแกรม ProNaluedon Moto ออกจากเครื่องคอมพิวเตอร์เรียบร้อยแล้ว"
!endif

!macro customWelcomePage
  !insertmacro skipPageIfUpdated
  !insertmacro MUI_PAGE_WELCOME
!macroend

!macro customInstallMode
  ; Skip the English "Choose Installation Options" dialog and install cleanly per-user
  StrCpy $isForceCurrentInstall "1"
!macroend
