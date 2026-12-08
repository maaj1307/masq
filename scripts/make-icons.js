'use strict';
// Renders the Masq logo into the PNG/ICO files Windows needs.
// Run with: npx electron scripts/make-icons.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const mark = fs.readFileSync(path.join(root, 'src/renderer/assets/mark.svg'), 'utf8');

function appIconSvg() {
  // Rounded tile with a soft glow behind the mark.
  const inner = mark.replace(/<svg[^>]*>/, '').replace('</svg>', '');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="64" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#211E26"/><stop offset="1" stop-color="#0E0D11"/>
      </linearGradient>
      <radialGradient id="glow" cx="32" cy="34" r="26" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#FF7A59" stop-opacity=".35"/><stop offset="1" stop-color="#FF7A59" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect x="2" y="2" width="60" height="60" rx="15" fill="url(#bg)"/>
    <rect x="2.5" y="2.5" width="59" height="59" rx="14.5" fill="none" stroke="#fff" stroke-opacity=".08"/>
    <circle cx="32" cy="34" r="26" fill="url(#glow)"/>
    <g transform="translate(6.4 7.4) scale(0.8)">${inner}</g>
  </svg>`;
}

async function render(win, svg, size) {
  const html = `<html><body style="margin:0;background:transparent">
    <img id="i" width="${size}" height="${size}" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`;
  await win.loadURL(`data:text/html;base64,${Buffer.from(html).toString('base64')}`);
  const data = await win.webContents.executeJavaScript(`new Promise(r => { const i = document.getElementById('i');
    const go = () => { const c = document.createElement('canvas'); c.width = c.height = ${size};
      c.getContext('2d').drawImage(i, 0, 0, ${size}, ${size}); r(c.toDataURL('image/png')); };
    i.complete ? go() : i.onload = go; })`);
  return Buffer.from(data.split(',')[1], 'base64');
}

function ico(pngs) {
  // ICO container with embedded PNG images (supported since Windows Vista).
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, buf }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1);
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);
    dir.writeUInt16LE(32, o + 6);
    dir.writeUInt32LE(buf.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += buf.length;
  });
  return Buffer.concat([header, dir, ...pngs.map((p) => p.buf)]);
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 600, height: 600, webPreferences: { offscreen: true } });
  const tile = appIconSvg();
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = [];
  for (const s of sizes) pngs.push({ size: s, buf: await render(win, tile, s) });
  fs.writeFileSync(path.join(root, 'build/icon.ico'), ico(pngs));
  fs.writeFileSync(path.join(root, 'build/icon.png'), await render(win, tile, 512));
  fs.writeFileSync(path.join(root, 'src/renderer/assets/icon.png'), await render(win, tile, 256));
  fs.writeFileSync(path.join(root, 'src/renderer/assets/tray.png'), await render(win, mark, 32));
  console.log('Icons written.');
  app.quit();
});
