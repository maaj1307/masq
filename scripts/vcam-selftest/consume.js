'use strict';
// Development check: opens "OBS Virtual Camera" like a video-call app would and
// saves one received frame as PNG. Usage: npx electron scripts/vcam-selftest/consume.js out.png
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const out = process.argv[process.argv.length - 1];

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(path.join(__dirname, 'blank.html'));
  const res = await win.webContents.executeJavaScript(`(async () => {
    const s0 = await navigator.mediaDevices.getUserMedia({ video: true }).catch(() => null);
    s0 && s0.getTracks().forEach((t) => t.stop());
    const dev = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'videoinput' && /OBS/.test(d.label));
    if (!dev) return { error: 'no OBS device' };
    const stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: dev.deviceId }, width: 1280, height: 720 } });
    const v = document.createElement('video'); v.muted = true; v.srcObject = stream; await v.play();
    await new Promise((r) => setTimeout(r, 1500));
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    const g = c.getContext('2d');
    g.drawImage(v, 0, 0);
    const a = g.getImageData(0, 0, c.width, c.height).data;
    await new Promise((r) => setTimeout(r, 1000));
    g.drawImage(v, 0, 0);
    const b = g.getImageData(0, 0, c.width, c.height).data;
    let diff = 0; for (let i = 0; i < a.length; i += 4) diff += Math.abs(a[i] - b[i]);
    const changing = diff / (a.length / 4);
    const s = stream.getVideoTracks()[0].getSettings();
    return { png: c.toDataURL('image/png'), w: c.width, h: c.height, fps: s.frameRate, changing };
  })()`);
  if (res.error) console.log(res.error);
  else {
    fs.writeFileSync(out, Buffer.from(res.png.split(',')[1], 'base64'));
    console.log(`received ${res.w}x${res.h} @ ${Math.round(res.fps)}fps, frame-to-frame change ${res.changing.toFixed(3)} -> ${out}`);
  }
  app.quit();
});
