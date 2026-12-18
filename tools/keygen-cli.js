#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const LicenseCrypto = require('../src/core/licenseCrypto');
const { PUBLIC_KEY_PEM } = require('../src/core/licensePublicKey');
const licenseManager = require('../src/main/licenseManager');

const ROOT = path.resolve(__dirname, '..');
const PRIV_PATH = path.join(ROOT, 'private-keys', 'license-private.pem');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

if (args.verify) {
  const res = LicenseCrypto.verifyLicenseKey(args.verify, args.hwid || null, {
    publicKeyPem: PUBLIC_KEY_PEM
  });
  console.log(JSON.stringify(res, null, 2));
  process.exit(res.valid ? 0 : 1);
}

const hwid = args['this-pc'] ? licenseManager.getMachineHwid().hwid : args.hwid;
if (!hwid) {
  console.error('Usage: node tools/keygen-cli.js --hwid PND-XXXX-XXXX-XXXX-XXXX [--months 3 | --lifetime] [--customer "Name"]');
  console.error('   or: node tools/keygen-cli.js --this-pc --lifetime --customer "Owner"');
  console.error('   or: node tools/keygen-cli.js --verify "PND1...."');
  process.exit(1);
}

if (!fs.existsSync(PRIV_PATH)) {
  console.error(`Private key not found: ${PRIV_PATH}`);
  process.exit(1);
}

const priv = fs.readFileSync(PRIV_PATH, 'utf8');
const plan = args.lifetime ? 'lifetime' : 'months';
const months = plan === 'lifetime' ? null : Number(args.months || 1);

const res = LicenseCrypto.signLicensePayload({
  hwid,
  customer: args.customer || 'ลูกค้า ProNaluedon',
  note: args.note || '',
  plan,
  months
}, priv);

console.log(JSON.stringify(res, null, 2));
