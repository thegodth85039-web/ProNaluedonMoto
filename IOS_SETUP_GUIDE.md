# คู่มือติดตั้ง ProNaluedon Moto บน iPhone / iPad (iOS) แบบฟรี $0

แอป iOS ของ **ProNaluedon Moto** สร้างด้วย **Capacitor + CoreBluetooth BLE** ทำให้ iPhone / iPad เชื่อมต่อกับตัวเสียบรถ **ELM327 Bluetooth Low Energy (BLE 4.0 / 5.0)** ได้โดยตรงแบบ Offline 100% ไม่ต้องจ่ายค่า Apple Developer ($99/ปี)

---

## 1. ตัวเสียบ ELM327 Bluetooth ที่ใช้ได้กับ iOS (สำคัญมาก!)
Apple บังคับให้ iPhone/iPad เชื่อมต่อเฉพาะอุปกรณ์ **Bluetooth LE (BLE 4.0 / 5.0)** เท่านั้น **ไม่รองรับหัวสีฟ้าถูกๆ รุ่นเก่า (Bluetooth 2.0/3.0 Classic SPP)**

**รุ่นที่แนะนำและรองรับในแอปอัตโนมัติ:**
- **Vgate iCar Pro BLE 4.0** *(แนะนำ — หาง่าย ราคาประหยัด เสถียร)*
- **Viecar BLE 4.0**
- **OBDLink CX**
- **Konnwei KW902 / KW903 รุ่น BLE 4.0**
- สำหรับรถจักรยานยนต์ Honda:
  - **รุ่นใหม่ปลั๊กแดง Euro 5 (6-Pin)** (เช่น Giorno+ 125, PCX 160, Click 160i, ADV 160, Lead 125, Wave 110i/125i รุ่นใหม่): ใช้สายแปลง **6-Pin → OBD-II 16-Pin** เสียบ ELM327 BLE แล้วเลือกโปรโตคอล `อัตโนมัติ`
  - **รุ่นปลั๊ก 4-Pin (K-Line)** กับตัวเสียบ ELM327 ที่รองรับ KWP2000/ISO9141: เลือกโปรโตคอล `Honda 4-Pin K-Line ผ่านกล่อง ELM327 (ATSP5 / ATIB10)`

---

## 2. วิธีลงแอปบน iPhone / iPad ฟรี (เลือกทำวิธีใดวิธีหนึ่ง)

### วิธีที่ 1: มีเครื่อง Mac (ใช้ Xcode ฟรี — สะดวกที่สุด)
1. เปิด **App Store บน Mac** ติดตั้งโปรแกรม **Xcode** (ฟรี)
2. คัดลอกโฟลเดอร์โปรเจกต์ `ProNaluedon` มาที่ Mac แล้วรันใน Terminal:
   ```bash
   npm install
   npm run ios:sync
   cd ios/App && pod install
   npx cap open ios
   ```
3. ใน Xcode:
   - กดเลือก **App** ที่แถบซ้าย → แท็บ **Signing & Capabilities**
   - ตรง **Team** ให้ลงชื่อเข้าใช้ด้วย **Apple ID ปกติ (Personal Team — ฟรี)**
   - เปลี่ยน **Bundle Identifier** เป็นชื่อเฉพาะของตัวเองหากขึ้นเตือนซ้ำ (เช่น `com.yourname.pronaluedon`)
4. เสียบสาย iPhone / iPad เข้า Mac แล้วกดปุ่ม **▶ (Run)** ที่มุมซ้ายบนของ Xcode
5. บน iPhone/iPad เข้าไปที่ **การตั้งค่า (Settings) → ทั่วไป (General) → การจัดการ VPN และอุปกรณ์ (VPN & Device Management)** แล้วกด **เชื่อถือ (Trust)** Apple ID ของคุณ

---

### วิธีที่ 2: มีแต่เครื่อง Windows (ให้ GitHub Actions ฟรีช่วยสร้างไฟล์ `.ipa` แล้วลงด้วย Sideloadly / AltStore / SideStore)
1. อัปโหลดโค้ดโปรเจกต์นี้ขึ้น **GitHub Repository** ของคุณ (ตั้งเป็น Private หรือ Public ก็ได้ — แต่ **ห้ามอัปโหลดโฟลเดอร์ `private-keys/`** ซึ่งอยู่ใน `.gitignore` อยู่แล้ว)
2. บน GitHub เข้าแท็บ **Actions** → เลือก workflow **"Build iOS Unsigned IPA (Free Sideload)"** → กด **Run workflow** (ฟรีสำหรับ Repository สาธารณะ หรือได้นาทีฟรีทุกเดือนสำหรับ Private)
3. รอ ~4 นาที แล้วดาวน์โหลดไฟล์ **`ProNaluedon-Moto-iOS-Unsigned.ipa`** จากส่วน **Artifacts** ลงมาที่ Windows
4. ลงเข้า iPhone/iPad ด้วยโปรแกรมฟรี (เลือก 1 โปรแกรม):
   - **[Sideloadly](https://sideloadly.io/)** *(ง่ายสุดบน Windows)*: เสียบสาย iPhone → ลากไฟล์ `.ipa` ใส่ Sideloadly → กรอก Apple ID ปกติ → กด **Start**
   - **[SideStore](https://sidestore.io/) / [AltStore](https://altstore.io/)**: ลงครั้งแรกผ่านคอมพ์ แล้วครั้งต่อไปต่ออายุ 7 วันผ่าน Wi-Fi บน iPhone ได้เลยไม่ต้องเสียบคอมพ์
5. บน iPhone เข้า **การตั้งค่า → ทั่วไป → การจัดการ VPN และอุปกรณ์ → กด Trust** ก็เปิดแอปใช้งานได้ทันที!

---

## 3. ข้อจำกัดของบัญชี Apple ฟรี ($0) ที่ควรทราบ
- แอปที่ลงด้วย Apple ID ฟรีจะใช้งานได้ครั้งละ **7 วัน** (ครบ 7 วันให้กด Re-sign / Refresh ด้วย Sideloadly, SideStore หรือ Xcode — **ข้อมูลสมุดรถ My Garage จะไม่หาย** ถ้าลงทับด้วย Apple ID เดิม)
- บัญชีฟรี 1 Apple ID ลงแอปเสริมพร้อมกันได้สูงสุด **3 แอป** ต่อเครื่อง
- เมื่อเปิดแอปครั้งแรกและกด **"สแกนหาตัวเสียบ BLE"** ให้กด **อนุญาต (Allow Bluetooth)** ด้วยครับ
