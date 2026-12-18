'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PLIST_PATH = path.join(ROOT, 'ios', 'App', 'App', 'Info.plist');
const ICON_SRC = path.join(ROOT, 'src', 'ui', 'assets', 'icon.png');
const ICON_DST = path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png');

function upsertPlistEntry(xml, key, valueTag) {
  const keyRx = new RegExp(`(\\t?<key>${key}</key>\\s*\\r?\\n\\s*)(<[^>]+>[^<]*</[^>]+>|<true/>|<false/>)`, 'm');
  if (keyRx.test(xml)) {
    return xml.replace(keyRx, `$1${valueTag}`);
  }
  const idx = xml.lastIndexOf('</dict>');
  if (idx === -1) throw new Error('Invalid Info.plist: missing </dict>');
  const indent = '\t';
  const block = `${indent}<key>${key}</key>\n${indent}${valueTag}\n`;
  return xml.slice(0, idx) + block + xml.slice(idx);
}

function main() {
  if (!fs.existsSync(PLIST_PATH)) {
    throw new Error(`Missing iOS Info.plist at ${PLIST_PATH} (run "npx cap add ios" first)`);
  }

  let plist = fs.readFileSync(PLIST_PATH, 'utf8');
  plist = upsertPlistEntry(
    plist,
    'NSBluetoothAlwaysUsageDescription',
    '<string>ProNaluedon Moto ต้องใช้ Bluetooth (BLE) เพื่อเชื่อมต่อตัวเสียบ ELM327 อ่านค่าสดจากกล่อง ECU รถจักรยานยนต์</string>'
  );
  plist = upsertPlistEntry(
    plist,
    'NSBluetoothPeripheralUsageDescription',
    '<string>ProNaluedon Moto ต้องใช้ Bluetooth (BLE) เพื่อเชื่อมต่อตัวเสียบ ELM327 อ่านค่าสดและรหัสปัญหาจากรถ</string>'
  );
  plist = upsertPlistEntry(plist, 'UIRequiresFullScreen', '<false/>');
  fs.writeFileSync(PLIST_PATH, plist, 'utf8');

  if (!fs.existsSync(ICON_DST) && fs.existsSync(ICON_SRC)) {
    fs.mkdirSync(path.dirname(ICON_DST), { recursive: true });
    fs.copyFileSync(ICON_SRC, ICON_DST);
  }

  let iconDims = 'missing';
  if (fs.existsSync(ICON_DST)) {
    const buf = fs.readFileSync(ICON_DST);
    if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504E47) {
      iconDims = `${buf.readUInt32BE(16)}x${buf.readUInt32BE(20)}`;
    }
  }

  console.log('IOS_PREPARE_OK', JSON.stringify({ plistUpdated: true, iconDims }));
}

main();
