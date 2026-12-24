@echo off
chcp 65001 >nul
title ProNaluedon Moto - Web Server
cd /d "%~dp0"

echo ========================================================
echo   ProNaluedon Moto - Web Server Launcher
echo ========================================================
echo.

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/api/health -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if %errorlevel%==0 (
    echo [OK] เซิร์ฟเวอร์กำลังทำงานอยู่แล้วบนพอร์ต 3000
    echo กำลังเปิดหน้าเว็บ http://localhost:3000 ...
    start "" "http://localhost:3000"
    echo.
    echo   หน้าหลักเว็บ : http://localhost:3000
    echo   หน้าแอดมิน   : http://localhost:3000/admin
    timeout /t 4 >nul
    exit /b 0
)

echo กำลังเปิดเซิร์ฟเวอร์ ProNaluedon Moto ...
echo (อย่าปิดหน้าต่างนี้ระหว่างใช้งานเว็บ)
echo.
echo   หน้าหลักเว็บ : http://localhost:3000
echo   หน้าแอดมิน   : http://localhost:3000/admin
echo ========================================================
echo.

start "" /b powershell -NoProfile -Command "Start-Sleep -Seconds 2; Start-Process 'http://localhost:3000'"
node server.js
if errorlevel 1 (
    echo.
    echo [ERROR] เซิร์ฟเวอร์หยุดทำงาน กรุณาตรวจสอบข้อความด้านบน
    pause
)
