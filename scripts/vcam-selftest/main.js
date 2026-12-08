'use strict';
// Development self-test: writes known colours into the OBS Virtual Camera queue
// and reads them back through a real camera consumer (Chromium getUserMedia).
const { app, BrowserWindow, session } = require('electron');
const path = require('node:path');
const { VirtualCamera, isObsVirtualCamInstalled } = require('../../src/main/vcam.js');

const W = 640, H = 360;
function frame(y, u, v) {
  const buf = new Uint8Array(W * H * 1.5);
  buf.fill(y, 0, W * H);
  for (let i = W * H; i < buf.length; i += 2) { buf[i] = u; buf[i + 1] = v; }
  return buf;
}

app.whenReady().then(async () => {
  console.log('OBS virtual camera installed:', isObsVirtualCamInstalled());
  const cam = new VirtualCamera();
  const res = cam.start(W, H, 30);
  console.log('start:', JSON.stringify(res));
  if (!res.ok) return app.exit(1);
  let colour = frame(81, 90, 240); // BT.601 limited red-ish
  const timer = setInterval(() => cam.writeFrame(colour), 33);

  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(perm === 'media'));
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  await win.loadFile(path.join(__dirname, 'blank.html'));
  const probe = `(async () => {
    const devs = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    let labels = devs.filter(d => d.kind === 'videoinput').map(d => d.label || d.deviceId);
    let s = await navigator.mediaDevices.getUserMedia({ video: true }).catch(e => null);
    if (s) { s.getTracks().forEach(t => t.stop()); }
    const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    labels = all.map(d => d.label);
    const obs = all.find(d => /OBS/i.test(d.label));
    if (!obs) return { labels, error: 'no OBS device' };
    const stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: obs.deviceId }, width: 640, height: 360 } });
    const v = document.createElement('video'); v.muted = true; v.srcObject = stream; await v.play();
    const sample = async () => {
      await new Promise(r => setTimeout(r, 700));
      const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
      const g = c.getContext('2d'); g.drawImage(v, 0, 0);
      const d = g.getImageData(c.width/2, c.height/2, 1, 1).data;
      return [d[0], d[1], d[2], c.width, c.height];
    };
    const a = await sample();
    window.__next = true; await new Promise(r => setTimeout(r, 100));
    return { labels, first: a, sampleAgain: null, track: stream.getVideoTracks()[0].getSettings() };
  })()`;
  try {
    const r1 = await win.webContents.executeJavaScript(probe);
    console.log('probe 1:', JSON.stringify(r1));
    colour = frame(145, 54, 34); // green-ish
    const r2 = await win.webContents.executeJavaScript(`(async () => {
      const v = document.querySelector('video') || null; return 'ok'; })()`);
    const r3 = await win.webContents.executeJavaScript(probe);
    console.log('probe 2 (expect green):', JSON.stringify(r3.first));
  } catch (e) {
    console.log('probe error', e);
  }
  clearInterval(timer);
  cam.stop();
  app.quit();
});
