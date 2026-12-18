const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const LicenseCrypto = require('../src/core/licenseCrypto');

const ROOT = path.resolve(__dirname, '..');
const PRIV_DIR = path.join(ROOT, 'private-keys');
const PRIV_PATH = path.join(PRIV_DIR, 'license-private.pem');
const PUB_JS_PATH = path.join(ROOT, 'src', 'core', 'licensePublicKey.js');

const force = process.argv.includes('--force');

fs.mkdirSync(PRIV_DIR, { recursive: true });

let privateKeyPem = '';
let publicKeyPem = '';
let generatedNew = false;

if (!force && fs.existsSync(PRIV_PATH)) {
  privateKeyPem = fs.readFileSync(PRIV_PATH, 'utf8');
  const pubObj = crypto.createPublicKey(privateKeyPem);
  publicKeyPem = pubObj.export({ type: 'spki', format: 'pem' }).toString();
} else {
  const pair = LicenseCrypto.generateKeyPairPem();
  privateKeyPem = pair.privateKeyPem;
  publicKeyPem = pair.publicKeyPem;
  fs.writeFileSync(PRIV_PATH, privateKeyPem, 'utf8');
  generatedNew = true;
}

const jsContent = [
  "'use strict';",
  '',
  '// Auto-generated Ed25519 Public Key for offline HWID license verification.',
  '// Safe to bundle in customer installers; private key stays strictly outside src/.',
  `const PUBLIC_KEY_PEM = ${JSON.stringify(publicKeyPem)};`,
  '',
  'module.exports = {',
  '  PUBLIC_KEY_PEM',
  '};',
  ''
].join('\n');

fs.writeFileSync(PUB_JS_PATH, jsContent, 'utf8');

console.log(
  `LICENSE_KEYS_READY generatedNew=${generatedNew} privateKey=${PRIV_PATH} publicModule=${PUB_JS_PATH}`
);
