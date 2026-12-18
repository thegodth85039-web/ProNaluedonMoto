'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const LicenseCrypto = require('../core/licenseCrypto');
const { PUBLIC_KEY_PEM } = require('../core/licensePublicKey');

let cachedMachineInfo = null;
let licenseStorePath = '';

function queryWindowsRegValue(keyPath, valueName) {
  if (process.platform !== 'win32') return '';
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', keyPath, '/v', valueName],
      { encoding: 'utf8', timeout: 2500, windowsHide: true }
    );
    const rx = new RegExp(`^\\s*${valueName}\\s+REG_[A-Z0-9_]+\\s+(.*)$`, 'im');
    const m = out.match(rx);
    return m && m[1] ? m[1].trim() : '';
  } catch (_) {
    return '';
  }
}

function getMachineHwid() {
  if (cachedMachineInfo) return cachedMachineInfo;

  const machineGuid = queryWindowsRegValue('HKLM\\SOFTWARE\\Microsoft\\Cryptography', 'MachineGuid');
  const boardProduct = queryWindowsRegValue('HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS', 'BaseBoardProduct');
  const sysProduct = queryWindowsRegValue('HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS', 'SystemProductName');
  const cpus = os.cpus() || [];
  const cpuModel = (cpus[0] && cpus[0].model) ? String(cpus[0].model).trim() : '';
  const arch = os.arch();
  const fallbackHost = os.hostname();

  const hwid = LicenseCrypto.computeHwidFromParts({
    machineGuid,
    boardProduct,
    cpuModel,
    arch,
    fallbackHost
  });

  const labelParts = [boardProduct || sysProduct, cpuModel].filter(Boolean);
  cachedMachineInfo = {
    hwid,
    machineLabel: labelParts.join(' • ') || `${os.platform()} (${arch})`
  };
  return cachedMachineInfo;
}

function initLicenseManager(userDataDir) {
  if (userDataDir) {
    licenseStorePath = path.join(userDataDir, 'license.json');
  }
  return getLicenseStatus();
}

function readStoredLicense() {
  if (!licenseStorePath || !fs.existsSync(licenseStorePath)) {
    return { hwidVersion: LicenseCrypto.HWID_VERSION, licenseKey: '', maxSeenTimeMs: 0, activatedAt: null };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(licenseStorePath, 'utf8'));
    const storedVer = Number((parsed && parsed.hwidVersion) || 1);
    const rawKey = String((parsed && parsed.licenseKey) || '');
    const maxSeen = Number((parsed && parsed.maxSeenTimeMs) || 0) || 0;

    // Force automatic logout when upgrading across HWID reset boundary (e.g. V1 -> V2)
    if (storedVer !== LicenseCrypto.HWID_VERSION || (rawKey && !rawKey.startsWith(`${LicenseCrypto.KEY_PREFIX}.`))) {
      const resetRecord = {
        hwidVersion: LicenseCrypto.HWID_VERSION,
        licenseKey: '',
        maxSeenTimeMs: maxSeen,
        activatedAt: null,
        resetAt: Date.now()
      };
      writeStoredLicense(resetRecord);
      return resetRecord;
    }

    return {
      hwidVersion: storedVer,
      licenseKey: rawKey,
      maxSeenTimeMs: maxSeen,
      activatedAt: parsed && parsed.activatedAt ? Number(parsed.activatedAt) : null
    };
  } catch (_) {
    return { hwidVersion: LicenseCrypto.HWID_VERSION, licenseKey: '', maxSeenTimeMs: 0, activatedAt: null };
  }
}

function writeStoredLicense(data) {
  if (!licenseStorePath) return false;
  try {
    fs.mkdirSync(path.dirname(licenseStorePath), { recursive: true });
    fs.writeFileSync(licenseStorePath, JSON.stringify(data || {}, null, 2), 'utf8');
    return true;
  } catch (_) {
    return false;
  }
}

function buildStatusResponse(verRes, machineInfo, stored) {
  const payload = (verRes && verRes.payload) || null;
  const hasKey = Boolean(stored && stored.licenseKey);
  if (verRes && verRes.valid && payload) {
    return {
      activated: true,
      status: verRes.status, // 'active' | 'expiring_soon'
      hwid: machineInfo.hwid,
      machineLabel: machineInfo.machineLabel,
      licenseId: payload.id || '-',
      customer: payload.cust || '-',
      note: payload.note || '',
      plan: payload.plan,
      months: payload.months || null,
      isLifetime: Boolean(verRes.isLifetime),
      issuedAt: payload.iat || null,
      expiresAt: payload.exp || null,
      daysRemaining: verRes.daysRemaining,
      expiringSoon: Boolean(verRes.expiringSoon),
      activatedAt: stored.activatedAt || null,
      reasonCode: null,
      error: null
    };
  }

  return {
    activated: false,
    status: hasKey ? ((verRes && verRes.reasonCode) || 'invalid') : 'unlicensed',
    hwid: machineInfo.hwid,
    machineLabel: machineInfo.machineLabel,
    licenseId: payload ? payload.id : null,
    customer: payload ? payload.cust : null,
    note: payload ? (payload.note || '') : '',
    plan: payload ? payload.plan : null,
    months: payload ? payload.months : null,
    isLifetime: Boolean(payload && (payload.plan === 'lifetime' || payload.exp === null)),
    issuedAt: payload ? payload.iat : null,
    expiresAt: payload ? payload.exp : null,
    daysRemaining: verRes && typeof verRes.daysRemaining === 'number' ? verRes.daysRemaining : null,
    expiringSoon: false,
    activatedAt: stored ? stored.activatedAt : null,
    reasonCode: hasKey ? ((verRes && verRes.reasonCode) || 'invalid') : 'unlicensed',
    error: hasKey ? ((verRes && verRes.error) || 'License Key ไม่ถูกต้อง') : null
  };
}

function getLicenseStatus() {
  const machineInfo = getMachineHwid();
  const stored = readStoredLicense();
  const nowMs = Date.now();

  // Record monotonic timestamp to detect clock rollbacks while allowing normal forward progression
  if (nowMs > stored.maxSeenTimeMs && licenseStorePath) {
    stored.maxSeenTimeMs = nowMs;
    writeStoredLicense(stored);
  }

  if (!stored.licenseKey) {
    return buildStatusResponse({ valid: false, reasonCode: 'unlicensed' }, machineInfo, stored);
  }

  const verRes = LicenseCrypto.verifyLicenseKey(stored.licenseKey, machineInfo.hwid, {
    publicKeyPem: PUBLIC_KEY_PEM,
    nowMs,
    maxSeenTimeMs: stored.maxSeenTimeMs
  });

  return buildStatusResponse(verRes, machineInfo, stored);
}

function activateLicenseKey(keyString) {
  const machineInfo = getMachineHwid();
  const stored = readStoredLicense();
  const nowMs = Date.now();
  const cleanKey = String(keyString || '').replace(/[\r\n\s]+/g, '').trim();

  const verRes = LicenseCrypto.verifyLicenseKey(cleanKey, machineInfo.hwid, {
    publicKeyPem: PUBLIC_KEY_PEM,
    nowMs,
    maxSeenTimeMs: stored.maxSeenTimeMs
  });

  if (!verRes.valid) {
    return {
      ok: false,
      error: verRes.error || 'License Key ไม่ถูกต้อง',
      reasonCode: verRes.reasonCode,
      status: getLicenseStatus()
    };
  }

  const nextStored = {
    hwidVersion: LicenseCrypto.HWID_VERSION,
    licenseKey: cleanKey,
    maxSeenTimeMs: Math.max(stored.maxSeenTimeMs || 0, nowMs),
    activatedAt: nowMs
  };
  writeStoredLicense(nextStored);

  return {
    ok: true,
    status: getLicenseStatus()
  };
}

function deactivateLicense() {
  const stored = readStoredLicense();
  writeStoredLicense({
    hwidVersion: LicenseCrypto.HWID_VERSION,
    licenseKey: '',
    maxSeenTimeMs: Math.max(stored.maxSeenTimeMs || 0, Date.now()),
    activatedAt: null
  });
  return { ok: true, status: getLicenseStatus() };
}

function isActivated() {
  return getLicenseStatus().activated === true;
}

module.exports = {
  getMachineHwid,
  initLicenseManager,
  getLicenseStatus,
  activateLicenseKey,
  deactivateLicense,
  isActivated
};
