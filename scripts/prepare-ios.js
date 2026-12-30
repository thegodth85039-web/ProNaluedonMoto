'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PLIST_PATH = path.join(ROOT, 'ios', 'App', 'App', 'Info.plist');
const ICON_SRC = path.join(ROOT, 'src', 'ui', 'assets', 'icon.png');
const ICON_DST = path.join(ROOT, 'ios', 'App', 'App', 'Assets.xcassets', 'AppIcon.appiconset', 'AppIcon-512@2x.png');

function upsertPlistEntry(xml, key, valueTag) {
  const keyRx = new RegExp(
    `([ \\t]*<key>${key}</key>\\s*\\r?\\n[ \\t]*)(?:<true\\s*/>|<false\\s*/>|<string>[^<]*</string>|<integer>[^<]*</integer>|<real>[^<]*</real>)`,
    'm'
  );
  if (keyRx.test(xml)) {
    return xml.replace(keyRx, `$1${valueTag}`);
  }
  const idx = xml.lastIndexOf('</dict>');
  if (idx === -1) throw new Error('Invalid Info.plist: missing </dict>');
  const block = `\t<key>${key}</key>\n\t${valueTag}\n`;
  return xml.slice(0, idx) + block + xml.slice(idx);
}

function validatePlistStructure(xml) {
  if (!xml.includes('</dict>') || !xml.includes('</plist>')) {
    throw new Error('Invalid Info.plist: missing </dict> or </plist>');
  }
  const openDicts = (xml.match(/<dict>/g) || []).length;
  const closeDicts = (xml.match(/<\/dict>/g) || []).length;
  if (openDicts !== closeDicts) {
    throw new Error(`Invalid Info.plist: mismatched <dict> (${openDicts}) and </dict> (${closeDicts})`);
  }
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
  plist = upsertPlistEntry(
    plist,
    'NSLocalNetworkUsageDescription',
    '<string>ProNaluedon Moto ต้องใช้เครือข่าย Wi-Fi ท้องถิ่นเพื่อเชื่อมต่อตัวเสียบ ELM327 Wi-Fi อ่านค่าสดจากกล่อง ECU รถจักรยานยนต์</string>'
  );
  if (!plist.includes('<key>NSAppTransportSecurity</key>')) {
    const atsBlock = `\t<key>NSAppTransportSecurity</key>\n\t<dict>\n\t\t<key>NSAllowsLocalNetworking</key>\n\t\t<true/>\n\t</dict>\n`;
    const idx = plist.lastIndexOf('</dict>');
    if (idx === -1) throw new Error('Invalid Info.plist: missing </dict>');
    plist = plist.slice(0, idx) + atsBlock + plist.slice(idx);
  }
  plist = upsertPlistEntry(plist, 'UIRequiresFullScreen', '<false/>');
  validatePlistStructure(plist);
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
