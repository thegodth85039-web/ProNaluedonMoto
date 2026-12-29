const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const UI_DIR = path.join(ROOT, 'src', 'ui');
const CORE_DIR = path.join(ROOT, 'src', 'core');
const OUT_DIR = path.join(ROOT, 'dist-web');
const OUT_CORE_DIR = path.join(OUT_DIR, 'core');

const UI_FILES = ['index.html', 'styles.css', 'app.js', 'charts.js', 'webBridge.js', 'mapEditor.js'];
const CORE_FILES = [
  'thaiDictionary.js', 'obdProtocol.js', 'elmBleTransport.js', 'simulator.js', 'diagnosticsEngine.js',
  'xdfParser.js', 'cuwParser.js', 'hondaRom.js', 'ecm_database.json', 'hondaEcuDb.js', 'releaseConfig.js', 'tuneEditorEngine.js', 'logGridEngine.js', 'binMapScanner.js', 'webKlineFlasher.js', 'widebandAfr.js'
];

const ASSET_FILES = ['logo.svg', 'icon.png', 'icon.ico'];
const OUT_ASSETS_DIR = path.join(OUT_DIR, 'assets');

fs.rmSync(OUT_DIR, { recursive: true, force: true });
fs.mkdirSync(OUT_CORE_DIR, { recursive: true });
fs.mkdirSync(OUT_ASSETS_DIR, { recursive: true });

let count = 0;

for (const file of ASSET_FILES) {
  const src = path.join(UI_DIR, 'assets', file);
  const dst = path.join(OUT_ASSETS_DIR, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dst);
    count += 1;
  }
}

for (const file of UI_FILES) {
  const src = path.join(UI_DIR, file);
  const dst = path.join(OUT_DIR, file);
  if (file === 'index.html') {
    const html = fs.readFileSync(src, 'utf-8').replace(/src="\.\.\/core\//g, 'src="./core/');
    fs.writeFileSync(dst, html, 'utf-8');
  } else {
    fs.copyFileSync(src, dst);
  }
  count += 1;
}

for (const file of CORE_FILES) {
  const src = path.join(CORE_DIR, file);
  const dst = path.join(OUT_CORE_DIR, file);
  fs.copyFileSync(src, dst);
  count += 1;
}

console.log(`WEB_BUILD_OK dist-web (${count} files)`);
