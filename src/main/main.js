'use strict';

const {
  app, BrowserWindow, ipcMain, session, dialog, shell, Tray, Menu, nativeImage, Notification,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { ORIGIN, registerSchemePrivileges, registerProtocol } = require('./protocol');
const { VirtualCamera, isObsVirtualCamInstalled } = require('./vcam');

const APP_ROOT = path.join(__dirname, '..', '..');
const APP_URL = `${ORIGIN}/index.html`;
const ICON = path.join(APP_ROOT, 'src', 'renderer', 'assets', 'icon.png');
const TRAY_ICON = path.join(APP_ROOT, 'src', 'renderer', 'assets', 'tray.png');

// Links the UI may open in the user's browser. Nothing else can be opened.
const EXTERNAL_LINKS = {
  obs: 'https://obsproject.com/download',
  repo: 'https://github.com/maaj1307/masq',
  'camera-privacy': 'ms-settings:privacy-webcam',
};

// ---------------------------------------------------------------------------
// Process-wide hardening (must run before "ready")
// ---------------------------------------------------------------------------
app.enableSandbox();
registerSchemePrivileges();
// Keep rendering while the window is hidden or covered: a video call keeps
// reading the virtual camera even when Masq is in the background.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.setAppUserModelId('dev.masq.app');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/** @type {BrowserWindow | null} */
let win = null;
/** @type {Tray | null} */
let tray = null;
let quitting = false;
let trayHintShown = false;

const vcam = new VirtualCamera();
let lastFrame = null;
let lastFrameAt = 0;
let watchdog = null;

// ---------------------------------------------------------------------------
// Virtual camera
// ---------------------------------------------------------------------------
function vcamState(extra = {}) {
  return { installed: isObsVirtualCamInstalled(), running: vcam.running, ...extra };
}

function broadcastVcam(extra) {
  if (win && !win.isDestroyed()) win.webContents.send('vcam:changed', vcamState(extra));
  refreshTrayMenu();
}

function startVcam(width, height, fps) {
  const res = vcam.start(width, height, fps);
  if (res.ok) {
    lastFrame = null;
    // The OBS reader gives up after ~10 unchanged reads, so if the renderer
    // ever stalls (e.g. GPU hiccup) keep re-publishing the last good frame.
    const intervalMs = Math.max(10, Math.floor(1000 / fps));
    watchdog = setInterval(() => {
      if (lastFrame && Date.now() - lastFrameAt > intervalMs * 2) vcam.writeFrame(lastFrame);
    }, intervalMs);
  }
  broadcastVcam(res.ok ? {} : { reason: res.reason });
  return res;
}

function stopVcam() {
  clearInterval(watchdog);
  watchdog = null;
  lastFrame = null;
  vcam.stop();
  broadcastVcam();
}

// ---------------------------------------------------------------------------
// IPC — every handler checks that the call comes from our own page.
// ---------------------------------------------------------------------------
function trusted(event) {
  const frame = event.senderFrame;
  return !!(
    win && !win.isDestroyed() &&
    event.sender === win.webContents &&
    frame && frame.url.startsWith(`${ORIGIN}/`)
  );
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Untrusted sender');
    return fn(...args);
  });
}

function registerIpc() {
  handle('vcam:status', () => vcamState());

  handle('vcam:start', (opts) => {
    const width = Number(opts && opts.width);
    const height = Number(opts && opts.height);
    const fps = Number(opts && opts.fps);
    const allowed = (width === 1280 && height === 720) || (width === 1920 && height === 1080);
    if (!allowed || ![24, 30, 60].includes(fps)) return { ok: false, reason: 'error' };
    return startVcam(width, height, fps);
  });

  handle('vcam:stop', () => {
    stopVcam();
    return { ok: true };
  });

  ipcMain.on('vcam:frame', (event, frame) => {
    if (!trusted(event) || !vcam.running) return;
    if (!(frame instanceof Uint8Array) || frame.byteLength !== vcam.frameSize) return;
    if (vcam.writeFrame(frame)) {
      lastFrame = frame;
      lastFrameAt = Date.now();
    }
  });

  handle('snapshot:save', async (png) => {
    if (!(png instanceof Uint8Array) || png.byteLength < 8 || png.byteLength > 64 * 1024 * 1024) {
      return { saved: false };
    }
    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (!sig.every((b, i) => png[i] === b)) return { saved: false };
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      title: 'Save snapshot',
      defaultPath: path.join(app.getPath('pictures'), `Masq-${stamp}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }],
    });
    if (canceled || !filePath) return { saved: false };
    const target = filePath.toLowerCase().endsWith('.png') ? filePath : `${filePath}.png`;
    await fs.writeFile(target, png);
    return { saved: true, name: path.basename(target) };
  });

  handle('app:info', () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
  }));

  handle('app:open', (key) => {
    const url = Object.prototype.hasOwnProperty.call(EXTERNAL_LINKS, key) ? EXTERNAL_LINKS[key] : null;
    if (url) shell.openExternal(url);
    return !!url;
  });
}

// ---------------------------------------------------------------------------
// Window & tray
// ---------------------------------------------------------------------------
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    backgroundColor: '#0c0b0e',
    title: 'Masq',
    icon: ICON,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0c0b0e', symbolColor: '#a39ea9', height: 48 },
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      enableWebSQL: false,
      spellcheck: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
      devTools: !app.isPackaged,
    },
  });

  win.once('ready-to-show', () => win.show());

  win.on('close', (e) => {
    // While the virtual camera is live, closing hides to the tray so an
    // ongoing call keeps its video. Quit from the tray menu.
    if (!quitting && vcam.running) {
      e.preventDefault();
      win.hide();
      if (!trayHintShown && Notification.isSupported()) {
        trayHintShown = true;
        new Notification({
          title: 'Masq is still live',
          body: 'Your virtual camera keeps running. Use the tray icon to open Masq or quit.',
          icon: ICON,
          silent: true,
        }).show();
      }
    }
  });

  win.on('closed', () => {
    win = null;
  });

  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('Renderer gone:', details.reason);
    if (vcam.running) stopVcam();
    if (win && !win.isDestroyed() && details.reason !== 'clean-exit') win.reload();
  });

  if (!app.isPackaged) attachDevTools(win);
  win.loadURL(APP_URL);
}

// Development only: mirror renderer logs to the terminal and optionally save a
// screenshot (`npm start -- --capture=out.png`). Never active in packaged builds.
function attachDevTools(w) {
  w.webContents.on('console-message', (e) => {
    const level = e.level ?? '';
    if (level === 'error' || level === 'warning' || level === 2 || level === 3) console.log(`[renderer:${level}] ${e.message}`);
  });
  // `--test-image=face.jpg --test-lens=spud`: feed a local test image (from
  // src/renderer/test, which is git-ignored and never packaged) and pick a lens.
  const opt = (name) => (process.argv.find((a) => a.startsWith(`--${name}=`)) || '').split('=')[1];
  const testImage = opt('test-image');
  const testLens = opt('test-lens');
  // `--test-backdrop=bg.jpg` sets it as "Your photo or video"; `--test-bg=green` picks a background.
  const testBackdrop = opt('test-backdrop');
  const testBg = opt('test-bg');
  if (testBackdrop || testBg) {
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // Read in the main process: the app protocol serves no video types.
        const bytes = testBackdrop ? (await fs.readFile(path.join(__dirname, '..', 'renderer', 'test', path.basename(testBackdrop)))).toString('base64') : '';
        const type = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' }[path.extname(testBackdrop || '').toLowerCase()] || '';
        w.webContents.executeJavaScript(`(async () => {
          const file = ${JSON.stringify(testBackdrop || '')};
          if (file) {
            const blob = new Blob([Uint8Array.from(atob('${bytes}'), (c) => c.charCodeAt(0))]);
            const dt = new DataTransfer();
            dt.items.add(new File([blob], file, { type: ${JSON.stringify(type)} }));
            const input = document.getElementById('bgFileInput');
            input.files = dt.files;
            input.dispatchEvent(new Event('change'));
          }
          const bg = ${JSON.stringify(testBg || '')};
          if (bg) setTimeout(() => {
            document.getElementById('bgBtn').click();
            const label = { green: 'Green screen', custom: 'Your photo or video', camera: 'Camera', blur: 'Blur' }[bg] || bg;
            [...document.querySelectorAll('#bgMenu .menu-item')].find((b) => b.textContent.trim().startsWith(label))?.click();
          }, 1500);
        })()`).catch((err) => console.error('test hook failed', err));
      }, 3000);
    });
  }
  if (testImage || testLens) {
    w.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        w.webContents.executeJavaScript(`(async () => {
          const img = ${JSON.stringify(testImage || '')};
          if (img) {
            const blob = await (await fetch('./test/' + img)).blob();
            const dt = new DataTransfer();
            dt.items.add(new File([blob], img, { type: blob.type || 'image/jpeg' }));
            const input = document.getElementById('fileInput');
            input.files = dt.files;
            input.dispatchEvent(new Event('change'));
          }
          const lens = ${JSON.stringify(testLens || '')};
          if (lens) setTimeout(() => document.querySelector('.card[data-id="' + lens + '"]')?.click(), 800);
          if (${JSON.stringify(!!opt('test-live'))}) setTimeout(() => document.getElementById('liveBtn').click(), 2500);
        })()`).catch((err) => console.error('test hook failed', err));
      }, 2500);
    });
  }
  // `--capture-all=<dir>`: after loading, capture one screenshot per lens.
  const all = opt('capture-all');
  if (all) {
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const ids = await w.webContents.executeJavaScript(
          "[...document.querySelectorAll('.card')].map((c) => c.dataset.id)",
        );
        for (const id of ids) {
          await w.webContents.executeJavaScript(
            `document.querySelector('.card[data-id="${id}"]')?.click()`,
          );
          await new Promise((r) => setTimeout(r, 2200));
          const img = await w.webContents.capturePage();
          await fs.writeFile(path.join(all, `lens-${id || 'none'}.png`), img.toPNG());
        }
        console.log('Captured all lenses');
        quitting = true;
        app.quit();
      }, 9000);
    });
  }
  // `--test-security`: prove at runtime that the lockdown actually holds.
  if (process.argv.includes('--test-security')) {
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const r = await w.webContents.executeJavaScript(`(async () => {
          const out = {};
          try { await fetch('https://example.com/'); out.remoteFetch = 'ALLOWED'; } catch { out.remoteFetch = 'blocked'; } /* check:allow-remote-probe: dev-only, must be blocked */
          const probe = (u) => fetch(u).then(async (x) => x.status + ':' + (await x.text()).slice(0, 60).replace(/\s+/g, ' ')).catch(() => 'blocked');
          out.traversal = await probe('masq://app/../../package.json');
          out.encodedTraversal = await probe('masq://app/%2e%2e/%2e%2e/package.json');
          out.doubleEncoded = await probe('masq://app/%252e%252e/%252e%252e/package.json');
          out.backslash = await probe('masq://app/..%5c..%5cpackage.json');
          out.mainSource = await probe('masq://app/../main/main.js');
          out.otherHost = await probe('masq://evil/index.html');
          window.__inline = 'blocked';
          await new Promise((res) => {
            document.addEventListener('securitypolicyviolation', () => res(), { once: true });
            const s = document.createElement('script'); s.textContent = 'window.__inline = "ALLOWED"'; document.head.append(s);
            setTimeout(res, 500);
          });
          out.inlineScript = window.__inline;
          out.nodeRequire = typeof require === 'undefined' ? 'unavailable' : 'AVAILABLE';
          out.processObject = typeof process === 'undefined' ? 'unavailable' : 'AVAILABLE';
          out.bridgeKeys = Object.keys(window.masq || {}).join(',');
          out.popup = window.open('https://example.com') === null ? 'blocked' : 'ALLOWED';
          const mic = await navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'ALLOWED').catch((e) => 'blocked');
          out.microphone = mic;
          return out;
        })()`);
        console.log('SECURITY', JSON.stringify(r, null, 1));
        quitting = true;
        app.quit();
      }, 4000);
    });
  }
  // `--test-hide=<ms>`: hide the window after a delay (checks background streaming).
  const hideAfter = Number(opt('test-hide') || 0);
  if (hideAfter) setTimeout(() => w.hide(), hideAfter);
  const arg = process.argv.find((a) => a.startsWith('--capture='));
  if (arg) {
    const out = path.resolve(arg.slice('--capture='.length));
    const delay = Number((process.argv.find((a) => a.startsWith('--capture-delay=')) || '=6000').split('=')[1]);
    w.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const img = await w.webContents.capturePage();
        await fs.writeFile(out, img.toPNG());
        console.log(`Captured ${out}`);
        quitting = true;
        app.quit();
      }, delay);
    });
  }
}

function showWindow() {
  if (!win) createWindow();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setToolTip(vcam.running ? 'Masq — live' : 'Masq');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Masq', click: showWindow },
      { type: 'separator' },
      {
        label: vcam.running ? 'Stop virtual camera' : 'Virtual camera is off',
        enabled: vcam.running,
        click: () => stopVcam(),
      },
      { type: 'separator' },
      { label: 'Quit Masq', click: () => { quitting = true; app.quit(); } },
    ]),
  );
}

function createTray() {
  const img = nativeImage.createFromPath(TRAY_ICON);
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img);
  tray.on('click', showWindow);
  refreshTrayMenu();
}

// ---------------------------------------------------------------------------
// Session lockdown
// ---------------------------------------------------------------------------
function lockDownSession(ses) {
  const fromApp = (url) => typeof url === 'string' && url.startsWith(`${ORIGIN}/`);

  // Camera (video only) for our own page; every other permission is denied.
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const ok =
      permission === 'media' &&
      fromApp(details.requestingUrl) &&
      Array.isArray(details.mediaTypes) &&
      details.mediaTypes.length > 0 &&
      details.mediaTypes.every((t) => t === 'video');
    callback(ok);
  });
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    if (permission !== 'media') return false;
    const origin = requestingOrigin || (details && details.requestingUrl) || '';
    return origin.startsWith(ORIGIN) && (!details.mediaType || details.mediaType === 'video');
  });
  ses.setDevicePermissionHandler(() => false);
  if (typeof ses.setDisplayMediaRequestHandler === 'function') {
    ses.setDisplayMediaRequestHandler((_req, cb) => cb({}));
  }

  // Offline by design: anything that is not our own scheme is cancelled.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const u = details.url;
    const ok =
      u.startsWith(`${ORIGIN}/`) ||
      u.startsWith('blob:') ||
      u.startsWith('data:') ||
      (!app.isPackaged && u.startsWith('devtools://'));
    callback({ cancel: !ok });
  });

  ses.on('will-download', (e) => e.preventDefault());
  ses.setSpellCheckerEnabled(false);
}

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e, url) => {
    if (url !== APP_URL) e.preventDefault();
  });
  contents.on('will-redirect', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
});

app.on('second-instance', showWindow);

app.whenReady().then(() => {
  lockDownSession(session.defaultSession);
  registerProtocol(session.defaultSession, APP_ROOT);
  registerIpc();
  Menu.setApplicationMenu(null);
  createWindow();
  createTray();
});

app.on('before-quit', () => {
  quitting = true;
  stopVcam();
});

app.on('window-all-closed', () => {
  if (!vcam.running) app.quit();
});
