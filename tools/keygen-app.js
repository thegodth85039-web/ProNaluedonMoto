const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const LicenseCrypto = require('../src/core/licenseCrypto');
const { PUBLIC_KEY_PEM } = require('../src/core/licensePublicKey');
const licenseManager = require('../src/main/licenseManager');
const ReleaseConfig = require('../src/core/releaseConfig');

const ROOT = path.resolve(__dirname, '..');
const PRIV_KEY_PATH = path.join(ROOT, 'private-keys', 'license-private.pem');
const LEDGER_PATH = path.join(ROOT, 'private-keys', 'issued-keys.json');

let win = null;

function readPrivateKey() {
  if (!fs.existsSync(PRIV_KEY_PATH)) return '';
  try {
    return fs.readFileSync(PRIV_KEY_PATH, 'utf8');
  } catch (_) {
    return '';
  }
}

function loadLedger() {
  if (!fs.existsSync(LEDGER_PATH)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function saveLedger(items) {
  try {
    fs.mkdirSync(path.dirname(LEDGER_PATH), { recursive: true });
    fs.writeFileSync(LEDGER_PATH, JSON.stringify(items || [], null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function createWindow() {
  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 960,
    minHeight: 660,
    backgroundColor: '#0B1120',
    icon: path.join(ROOT, 'src', 'ui', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    title: 'ProNaluedon Moto — Admin KeyGen (เฉพาะเจ้าของโปรแกรม)',
    webPreferences: {
      preload: path.join(__dirname, 'keygen-preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'keygen.html'));
}

app.whenReady().then(() => {
  ipcMain.handle('kg:init', () => {
    const machine = licenseManager.getMachineHwid();
    return {
      hasPrivateKey: Boolean(readPrivateKey()),
      privateKeyPath: PRIV_KEY_PATH,
      ownerHwid: machine.hwid,
      machineLabel: machine.machineLabel,
      issuedKeys: loadLedger(),
      appVersion: ReleaseConfig.APP_VERSION
    };
  });

  ipcMain.handle('kg:generate', (_event, opts = {}) => {
    const priv = readPrivateKey();
    if (!priv) {
      return { ok: false, error: `ไม่พบ Private Key ที่ ${PRIV_KEY_PATH} — กรุณารัน node scripts/generate-license-keys.js ก่อน` };
    }
    try {
      const plan = opts.plan === 'lifetime' ? 'lifetime' : 'months';
      const months = plan === 'lifetime' ? null : Number(opts.months || 1);
      const signed = LicenseCrypto.signLicensePayload({
        hwid: opts.hwid,
        customer: opts.customer,
        note: opts.note,
        plan,
        months
      }, priv);

      const entry = {
        id: signed.payload.id,
        hwid: signed.payload.hwid,
        customer: signed.payload.cust,
        note: signed.payload.note,
        plan: signed.payload.plan,
        months: signed.payload.months,
        issuedAt: signed.payload.iat,
        expiresAt: signed.payload.exp,
        key: signed.key
      };

      const ledger = loadLedger();
      ledger.unshift(entry);
      saveLedger(ledger);
      return { ok: true, key: signed.key, payload: signed.payload, entry, issuedKeys: ledger };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('kg:verify', (_event, { key = '', hwid = '' } = {}) => {
    const res = LicenseCrypto.verifyLicenseKey(key, hwid ? hwid.trim() : null, {
      publicKeyPem: PUBLIC_KEY_PEM
    });
    return res;
  });

  ipcMain.handle('kg:deleteRecord', (_event, id) => {
    const ledger = loadLedger().filter((x) => x.id !== id);
    saveLedger(ledger);
    return { ok: true, issuedKeys: ledger };
  });

  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
