const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.resolve(__dirname, '..');
const BUILD_DIR = path.join(ROOT, 'build');
const SCRATCH_DIR = path.resolve('C:/Users/UsEr/.gemini/antigravity/brain/9638785e-a20f-4ef8-a4cd-7697839240b2/scratch');
const LOGO_SVG_PATH = path.join(ROOT, 'src', 'ui', 'assets', 'logo.svg');
const PKG_PATH = path.join(ROOT, 'package.json');

/**
 * Write an uncompressed 24-bit Windows BMP (BITMAPFILEHEADER + BITMAPINFOHEADER)
 * from Electron's top-down BGRA bitmap buffer.
 */
function writeBmp24(outPath, width, height, bgraBuf) {
  const expectedBgraLen = width * height * 4;
  if (!bgraBuf || bgraBuf.length !== expectedBgraLen) {
    throw new Error(`Unexpected BGRA buffer size for ${width}x${height}: got ${bgraBuf ? bgraBuf.length : 0}, expected ${expectedBgraLen}`);
  }

  const rowStride = Math.ceil((width * 3) / 4) * 4;
  const pixelDataSize = rowStride * height;
  const fileSize = 54 + pixelDataSize;
  const bmp = Buffer.alloc(fileSize, 0);

  // BITMAPFILEHEADER (14 bytes)
  bmp.write('BM', 0, 2, 'ascii');
  bmp.writeUInt32LE(fileSize, 2);
  bmp.writeUInt16LE(0, 6);
  bmp.writeUInt16LE(0, 8);
  bmp.writeUInt32LE(54, 10);

  // BITMAPINFOHEADER (40 bytes)
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22); // positive height = bottom-up rows
  bmp.writeUInt16LE(1, 26); // planes
  bmp.writeUInt16LE(24, 28); // bits per pixel
  bmp.writeUInt32LE(0, 30); // BI_RGB uncompressed
  bmp.writeUInt32LE(pixelDataSize, 34);
  bmp.writeInt32LE(2835, 38); // ~72 DPI X
  bmp.writeInt32LE(2835, 42); // ~72 DPI Y
  bmp.writeUInt32LE(0, 46);
  bmp.writeUInt32LE(0, 50);

  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y; // flip vertically for Windows BMP bottom-up order
    const dstRowOffset = 54 + y * rowStride;
    const srcRowOffset = srcY * width * 4;
    for (let x = 0; x < width; x++) {
      const s = srcRowOffset + x * 4;
      const d = dstRowOffset + x * 3;
      bmp[d] = bgraBuf[s];       // B
      bmp[d + 1] = bgraBuf[s + 1]; // G
      bmp[d + 2] = bgraBuf[s + 2]; // R
    }
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, bmp);

  const check = fs.readFileSync(outPath);
  if (check[0] !== 0x42 || check[1] !== 0x4D || check.length !== fileSize) {
    throw new Error(`BMP header verification failed for ${outPath}`);
  }
  return { width, height, fileSize };
}

function buildSidebarHtml(logoDataUri, version) {
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 164px;
    height: 314px;
    overflow: hidden;
    font-family: "Noto Sans Thai", "Segoe UI", Tahoma, sans-serif;
    background: linear-gradient(160deg, #0B1120 0%, #111827 52%, #1E1B2E 100%);
    color: #F8FAFC;
    position: relative;
  }
  .grid-bg {
    position: absolute;
    inset: 0;
    background-image:
      radial-gradient(circle at 82px 92px, rgba(225, 29, 72, 0.28) 0%, rgba(225, 29, 72, 0) 64%),
      linear-gradient(135deg, rgba(255,255,255,0.03) 25%, transparent 25%),
      linear-gradient(225deg, rgba(255,255,255,0.025) 25%, transparent 25%);
    background-size: 100% 100%, 24px 24px, 24px 24px;
  }
  .accent-strip {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: 4px;
    background: linear-gradient(180deg, #E11D48 0%, #FB7185 50%, #DC2626 100%);
  }
  .right-edge {
    position: absolute;
    top: 0;
    right: 0;
    bottom: 0;
    width: 1px;
    background: rgba(255, 255, 255, 0.12);
  }
  .wrap {
    position: relative;
    z-index: 2;
    height: 100%;
    padding: 20px 12px 16px 14px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
  }
  .top-pill {
    font-size: 8.5px;
    font-weight: 700;
    letter-spacing: 0.7px;
    color: #FDA4AF;
    background: rgba(225, 29, 72, 0.16);
    border: 1px solid rgba(251, 113, 133, 0.35);
    padding: 3px 8px;
    border-radius: 99px;
  }
  .logo-box {
    width: 92px;
    height: 92px;
    display: flex;
    align-items: center;
    justify-content: center;
    filter: drop-shadow(0 8px 18px rgba(225, 29, 72, 0.42));
    margin: 4px 0;
  }
  .logo-box img {
    width: 88px;
    height: 88px;
    display: block;
  }
  .brand-name {
    font-size: 16px;
    font-weight: 800;
    letter-spacing: -0.2px;
    color: #FFFFFF;
    line-height: 1.15;
  }
  .moto-pill {
    display: inline-block;
    margin-top: 5px;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: 1.4px;
    color: #FFFFFF;
    background: linear-gradient(90deg, #DC2626, #E11D48);
    padding: 2px 10px;
    border-radius: 99px;
  }
  .sub-th {
    margin-top: 8px;
    font-size: 10.5px;
    line-height: 1.45;
    color: #CBD5E1;
  }
  .redline-bar {
    width: 100%;
    padding-top: 10px;
    border-top: 1px solid rgba(148, 163, 184, 0.22);
  }
  .tach-mini {
    width: 100%;
    height: 5px;
    border-radius: 99px;
    background: linear-gradient(90deg, #10B981 0%, #22D3EE 48%, #F59E0B 72%, #EF4444 100%);
    margin-bottom: 7px;
  }
  .ver-txt {
    font-size: 9.5px;
    font-weight: 600;
    color: #94A3B8;
    letter-spacing: 0.3px;
  }
</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="accent-strip"></div>
  <div class="right-edge"></div>
  <div class="wrap">
    <div class="top-pill">HONDA PGM-FI / OBD-II</div>
    <div>
      <div class="logo-box"><img src="${logoDataUri}" alt="" /></div>
      <div class="brand-name">ProNaluedon</div>
      <div class="moto-pill">MOTO</div>
      <div class="sub-th">ดูค่าสดมอเตอร์ไซค์<br />&amp; อัดไฟล์ FTDI D2XX</div>
    </div>
    <div class="redline-bar">
      <div class="tach-mini"></div>
      <div class="ver-txt">v${version} • Windows 64-bit</div>
    </div>
  </div>
</body>
</html>`;
}

function buildHeaderHtml(logoDataUri) {
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: 150px;
    height: 57px;
    overflow: hidden;
    background: #FFFFFF;
    font-family: "Segoe UI", "Noto Sans Thai", sans-serif;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 5px 8px 5px 4px;
  }
  .pill-card {
    width: 140px;
    height: 45px;
    border-radius: 10px;
    background: linear-gradient(135deg, #0B1120 0%, #17152B 100%);
    border: 1px solid #DC2626;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0 8px 0 7px;
    position: relative;
    overflow: hidden;
  }
  .pill-card::before {
    content: "";
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 3px;
    background: linear-gradient(180deg, #E11D48, #FB7185);
  }
  .logo {
    width: 32px;
    height: 32px;
    flex-shrink: 0;
    filter: drop-shadow(0 2px 6px rgba(225, 29, 72, 0.45));
  }
  .txt {
    display: flex;
    flex-direction: column;
    justify-content: center;
    min-width: 0;
    line-height: 1.1;
  }
  .title {
    font-size: 11px;
    font-weight: 800;
    color: #F8FAFC;
    letter-spacing: -0.2px;
    white-space: nowrap;
  }
  .badge {
    margin-top: 2px;
    font-size: 8.5px;
    font-weight: 800;
    color: #FDA4AF;
    letter-spacing: 1px;
  }
</style>
</head>
<body>
  <div class="pill-card">
    <img class="logo" src="${logoDataUri}" alt="" />
    <div class="txt">
      <span class="title">ProNaluedon</span>
      <span class="badge">MOTO ECU</span>
    </div>
  </div>
</body>
</html>`;
}

async function renderArtAsset({ width, height, html, bmpOutPath, pngPreviewPath }) {
  const tmpHtml = path.join(SCRATCH_DIR, `_art_${width}x${height}.html`);
  fs.writeFileSync(tmpHtml, html, 'utf-8');

  const winW = Math.max(width, 640);
  const winH = Math.max(height, 420);
  const win = new BrowserWindow({
    width: winW,
    height: winH,
    useContentSize: true,
    show: false,
    frame: false,
    resizable: false,
    backgroundColor: '#FFFFFF',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  try {
    await win.loadFile(tmpHtml);
    await new Promise((r) => setTimeout(r, 250));
    const captured = await win.webContents.capturePage({ x: 0, y: 0, width, height });
    const sized = (captured.getSize().width === width && captured.getSize().height === height)
      ? captured
      : captured.resize({ width, height, quality: 'best' });

    const bgra = sized.toBitmap();
    const bmpInfo = writeBmp24(bmpOutPath, width, height, bgra);
    if (pngPreviewPath) {
      fs.writeFileSync(pngPreviewPath, sized.toPNG());
    }
    return bmpInfo;
  } finally {
    try { win.destroy(); } catch (_) {}
    try { fs.unlinkSync(tmpHtml); } catch (_) {}
  }
}

app.on('window-all-closed', (e) => {
  e.preventDefault();
});

app.whenReady().then(async () => {
  try {
    fs.mkdirSync(BUILD_DIR, { recursive: true });
    fs.mkdirSync(SCRATCH_DIR, { recursive: true });

    const svgRaw = fs.readFileSync(LOGO_SVG_PATH, 'utf-8');
    const logoDataUri = 'data:image/svg+xml;base64,' + Buffer.from(svgRaw, 'utf-8').toString('base64');
    const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf-8'));
    const version = pkg.version || '1.1.0';

    const sidebarInfo = await renderArtAsset({
      width: 164,
      height: 314,
      html: buildSidebarHtml(logoDataUri, version),
      bmpOutPath: path.join(BUILD_DIR, 'installerSidebar.bmp'),
      pngPreviewPath: path.join(SCRATCH_DIR, 'preview_installerSidebar.png')
    });

    const headerInfo = await renderArtAsset({
      width: 150,
      height: 57,
      html: buildHeaderHtml(logoDataUri),
      bmpOutPath: path.join(BUILD_DIR, 'installerHeader.bmp'),
      pngPreviewPath: path.join(SCRATCH_DIR, 'preview_installerHeader.png')
    });

    console.log('INSTALLER_ART_OK', JSON.stringify({ sidebarInfo, headerInfo }));
    app.quit();
  } catch (err) {
    console.error('INSTALLER_ART_ERR', err);
    app.exit(1);
  }
});
