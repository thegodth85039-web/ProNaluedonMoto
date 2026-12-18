# คู่มือการสร้างไฟล์ติดตั้ง Windows (`.exe`) และปล่อยอัปเดตในโปรแกรม (GitHub Releases)

โปรแกรม **ProNaluedon Moto** รองรับการสร้างไฟล์ติดตั้งตัวเดียวจบ (`ProNaluedon-Moto-Setup-x.y.z.exe`) และการอัปเดตอัตโนมัติภายในโปรแกรมผ่าน **GitHub Releases** (ฟรี 100%)

---

## 1. ผูกชื่อ GitHub Repository (ทำครั้งเดียว)

1. สร้าง Repository แบบ **Public** บน GitHub (เช่นชื่อ `ProNaluedon-Moto`)
2. แก้ชื่อผู้ใช้ GitHub ของคุณแทนคำว่า `YOUR_GITHUB_USERNAME` ให้ตรงกัน **2 จุด**:
   - [package.json](package.json) ตรงหัวข้อ `"build" -> "publish" -> "owner"` และ `"repo"`
   - [releaseConfig.js](src/core/releaseConfig.js) ตรง `GITHUB_OWNER` และ `GITHUB_REPO`

---

## 2. สร้างไฟล์ `.exe` ให้เพื่อนโหลด (Build Windows Installer)

รันคำสั่งนี้ในโฟลเดอร์โปรเจกต์:

```powershell
npm run dist:win
```

ไฟล์ที่ได้จะอยู่ในโฟลเดอร์ `release/`:
- **`ProNaluedon-Moto-Setup-1.0.0.exe`** — ไฟล์ติดตั้งหลักสำหรับส่งให้เพื่อนโหลดไปติดตั้ง
- **`ProNaluedon-Moto-Setup-1.0.0.exe.blockmap`** — ใช้สำหรับ Differential Update (โหลดเฉพาะส่วนที่เปลี่ยน)
- **`latest.yml`** — ไฟล์บอกเลขเวอร์ชันล่าสุดให้ตัว Auto-Update ในโปรแกรมอ่าน

> เพื่อนสามารถโหลดไฟล์ `.exe` ได้ทั้งจาก **หน้าเว็บแท็บ `ดาวน์โหลด .exe`** (เมื่อเปิด `node server.js` อยู่) หรือจากหน้า **GitHub Releases**

---

## 3. วิธีปล่อยเวอร์ชันอัปเดตใหม่ (ให้โปรแกรมเพื่อนเด้งอัปเดตเอง 3 ขั้นตอน)

1. **เพิ่มเลขเวอร์ชัน** (เช่น `1.0.0` → `1.0.1`) ใน 2 ไฟล์นี้:
   - `"version"` ใน [package.json](package.json)
   - `APP_VERSION` และเพิ่มรายการใน `CHANGELOGS` ที่ [releaseConfig.js](src/core/releaseConfig.js)
2. **สร้างไฟล์ติดตั้งเวอร์ชันใหม่**:
   ```powershell
   npm run build:web
   npm run dist:win
   ```
3. **อัปโหลดขึ้น GitHub Release**:
   - เปิด Repository บน GitHub → **Releases → Draft a new release**
   - ตั้ง Tag เป็น `v1.0.1` แล้วแนบไฟล์ทั้ง **3 ไฟล์** จากโฟลเดอร์ `release/`:
     - `ProNaluedon-Moto-Setup-1.0.1.exe`
     - `ProNaluedon-Moto-Setup-1.0.1.exe.blockmap`
     - `latest.yml`
   - กด **Publish release** (หรือตั้งค่าตัวแปร `GH_TOKEN` แล้วรัน `npm run release:win` เพื่อให้อัปโหลดให้อัตโนมัติ)

พอเพื่อนเปิดโปรแกรม **ProNaluedon Moto** ที่ติดตั้งไว้บนเครื่อง ระบบจะตรวจเจอ `v1.0.1` ให้กด **ดาวน์โหลดอัปเดต → รีสตาร์ตเพื่อติดตั้ง** ได้ทันทีโดยข้อมูลสมุดรถ (`My Garage`) และกล่องที่ลงทะเบียนไว้ (`custom-ecu-db.json`) จะยังอยู่ครบครับ

---

## หมายเหตุ Windows SmartScreen (เวลาเพื่อนติดตั้งครั้งแรก)

เนื่องจากยังไม่ได้ซื้อใบรับรอง Code Signing Certificate แบบรายปี ตอนเพื่อนเปิดไฟล์ `.exe` ครั้งแรกอาจเจอหน้าต่างสีฟ้า **"Windows protected your PC"**:
- ให้เพื่อนกด **`More info`** (ข้อมูลเพิ่มเติม) → กด **`Run anyway`** (เรียกใช้งานต่อไป) เพียงครั้งเดียวครับ
