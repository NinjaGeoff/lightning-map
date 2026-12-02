// Regenerates the PNG icons from icons/icon.svg using the Playwright Chromium.
// Usage: node tools/make-icons.js   (optional; the PNGs are committed)
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'icons');
const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');
const jobs = [
  ['icon-192.png', 192, 1],
  ['icon-512.png', 512, 1],
  ['apple-touch-icon.png', 180, 1],
  ['icon-maskable-512.png', 512, 0.72], // bolt shrunk into the maskable safe zone
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, size, scale] of jobs) {
    const inner = svg.replace('<path ', `<path transform="translate(256 256) scale(${scale}) translate(-256 -256)" `);
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<style>html,body{margin:0;background:#0b0d12}svg{display:block;width:${size}px;height:${size}px}</style>${inner}`);
    await page.screenshot({ path: path.join(dir, name), omitBackground: false });
    console.log('wrote', name);
  }
  await browser.close();
})();
