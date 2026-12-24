@echo off
chcp 65001 >nul
title ProNaluedon Moto - Online Link (Cloudflare Tunnel)
cd /d "%~dp0"

echo ========================================================
echo   ProNaluedon Moto - สร้างลิงก์ออนไลน์ (Cloudflare Tunnel)
echo ========================================================
echo.

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -UseBasicParsing http://127.0.0.1:3000/api/health -TimeoutSec 2; if ($r.StatusCode -eq 200) { exit 0 } else { exit 1 } } catch { exit 1 }"
if not %errorlevel%==0 (
    echo [1/2] ยังไม่ได้เปิดเซิร์ฟเวอร์ — กำลังเปิดเซิร์ฟเวอร์ให้อัตโนมัติ...
    start "ProNaluedon Moto - Web Server" cmd /k "cd /d ""%~dp0"" && chcp 65001 >nul && node server.js"
    timeout /t 3 /nobreak >nul
) else (
    echo [1/2] เซิร์ฟเวอร์พอร์ต 3000 กำลังทำงานอยู่แล้ว
)

echo [2/2] กำลังสร้างลิงก์ออนไลน์ Cloudflare Tunnel...
echo ให้ก๊อปปี้ลิงก์ https://xxxx.trycloudflare.com ที่ขึ้นด้านล่างส่งให้เพื่อนได้เลย
echo (อย่าปิดหน้าต่างนี้ระหว่างใช้งาน)
echo.
npx -y cloudflared tunnel --url http://127.0.0.1:3000
pause
