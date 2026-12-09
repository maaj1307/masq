import { Stage } from './engine/stage.js';
import { Tracker } from './engine/tracker.js';
import { HeadPose } from './engine/pose.js';
import { Source, SourceError, listCameras } from './engine/source.js';
import { loadLenses } from './engine/lens-schema.js';
import { SCENES, BACKGROUND_CHOICES } from './engine/scenes.js';
import { Backdrop, BackdropError } from './engine/backdrop.js';

const $ = (id) => document.getElementById(id);
const bridge = window.masq || null; // provided by the preload script

// ---------------------------------------------------------------------------
// Persistent preferences (local only)
// ---------------------------------------------------------------------------
const DEFAULTS = { resolution: '720p', fps: 30, smoothing: 'balanced', mirror: true, stats: true, background: 'camera' };
const store = {
  get(key, fallback) {
    try {
      const v = JSON.parse(localStorage.getItem(`masq.${key}`));
      return v === null ? fallback : v;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    localStorage.setItem(`masq.${key}`, JSON.stringify(value));
  },
};
const settings = sanitizeSettings({ ...DEFAULTS, ...store.get('settings', {}) });
const favorites = new Set((store.get('favorites', []) || []).filter((x) => typeof x === 'string'));

function sanitizeSettings(s) {
  return {
    resolution: ['720p', '1080p'].includes(s.resolution) ? s.resolution : DEFAULTS.resolution,
    fps: [30, 60].includes(Number(s.fps)) ? Number(s.fps) : DEFAULTS.fps,
    smoothing: ['low', 'balanced', 'high'].includes(s.smoothing) ? s.smoothing : DEFAULTS.smoothing,
    mirror: typeof s.mirror === 'boolean' ? s.mirror : DEFAULTS.mirror,
    stats: typeof s.stats === 'boolean' ? s.stats : DEFAULTS.stats,
    background: BACKGROUND_CHOICES.some((b) => b.id === s.background) ? s.background : DEFAULTS.background,
  };
}
const saveSettings = () => store.set('settings', settings);
const outputSize = () => (settings.resolution === '1080p' ? [1920, 1080] : [1280, 720]);

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const state = {
  lenses: [],
  lens: null,
  filter: 'all',
  query: '',
  thumbs: new Map(),
  live: false,
  liveSince: 0,
  vcamInstalled: true,
  sourceReady: false,
  trackerReady: false,
  error: null,
};

const source = new Source();
const tracker = new Tracker();
const pose = new HeadPose();
let stage = null;

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
function toast(text, kind = 'info', ms = 3800) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const icon = { good: 'i-check', warn: 'i-help', info: 'i-live' }[kind] || 'i-live';
  el.innerHTML = `<svg class="ic"><use href="#${icon}"/></svg><span></span>`;
  el.querySelector('span').textContent = text;
  $('toasts').append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 320);
  }, ms);
}

// ---------------------------------------------------------------------------
// Viewport states (loading / errors)
// ---------------------------------------------------------------------------
function showState({ title, text, icon = null, loading = false, actions = [], fatal = false }) {
  // A fatal state (no graphics, tracking failed) must never be hidden by a later camera message.
  if (state.fatal && !fatal) return;
  if (fatal) state.fatal = true;
  $('state').classList.remove('gone');
  $('stateTitle').textContent = title;
  $('stateText').textContent = text;
  $('stateLoader').hidden = !loading;
  $('stateIcon').hidden = !icon;
  if (icon) $('stateIcon').innerHTML = `<svg class="ic"><use href="#${icon}"/></svg>`;
  const box = $('stateActions');
  box.replaceChildren();
  actions.forEach((a, i) => {
    const b = document.createElement('button');
    b.className = `btn ${i === 0 ? 'primary' : 'ghost'}`;
    b.textContent = a.label;
    b.addEventListener('click', a.run);
    box.append(b);
  });
}
const hideState = () => {
  if (!state.fatal) $('state').classList.add('gone');
};

function showSourceError(kind) {
  state.sourceReady = false;
  setSourceLabel('No camera', 'bad');
  const useFile = { label: 'Use a photo or video', run: () => $('fileInput').click() };
  const retry = { label: 'Try again', run: () => startCamera(source.deviceId) };
  if (kind === 'denied') {
    showState({
      icon: 'i-cam',
      title: 'Camera access is blocked',
      text: 'Windows is blocking camera access for desktop apps. Turn on “Let desktop apps access your camera”, then try again.',
      actions: [{ label: 'Open camera privacy settings', run: () => bridge?.open('camera-privacy') }, retry, useFile],
    });
  } else if (kind === 'busy') {
    showState({ icon: 'i-cam', title: 'Your camera is busy', text: 'Another app is using it right now. Close that app, then try again.', actions: [retry, useFile] });
  } else if (kind === 'none') {
    showState({ icon: 'i-cam', title: 'No camera found', text: 'Connect a webcam, or try Masq with a photo or video from your PC.', actions: [useFile, retry] });
  } else if (kind === 'file') {
    toast('That file could not be opened. Try a JPG, PNG, WebP, MP4 or WebM.', 'warn');
  } else {
    showState({ icon: 'i-cam', title: 'The camera did not start', text: 'Something went wrong while opening the camera. Try again or pick another camera from the menu above.', actions: [retry, useFile] });
  }
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------
function setSourceLabel(text, dot = '') {
  $('sourceLabel').textContent = text;
  $('sourceDot').className = `dot ${dot}`;
}

// Source changes run one at a time, in order, so a slow camera can never
// override a photo/video the user picked afterwards.
let sourceQueue = Promise.resolve();
const queueSource = (fn) => (sourceQueue = sourceQueue.then(fn, fn));

function startCamera(deviceId) {
  return queueSource(() => openCameraNow(deviceId));
}

function startFile(file) {
  return queueSource(() => openFileNow(file));
}

async function openCameraNow(deviceId) {
  setSourceLabel('Starting camera…', 'warn');
  try {
    const { label } = await source.openCamera(deviceId);
    onSourceReady(label);
    store.set('camera', source.deviceId);
  } catch (err) {
    showSourceError(err instanceof SourceError ? err.kind : 'failed');
  }
  renderCameraMenu();
}

async function openFileNow(file) {
  try {
    const { label } = await source.openFile(file);
    onSourceReady(label);
  } catch (err) {
    showSourceError(err instanceof SourceError ? err.kind : 'file');
    if (!source.ready) await openCameraNow(store.get('camera', null));
  }
}

function onSourceReady(label) {
  state.sourceReady = true;
  setSourceLabel(label, 'good');
  stage.setSource(source.element, source.width, source.height);
  stage.resetFocus();
  pose.found = false;
  if (state.trackerReady) hideState();
}

source.onEnded = () => {
  toast('The camera was disconnected.', 'warn');
  showSourceError('none');
};

async function renderCameraMenu() {
  const list = $('cameraList');
  list.replaceChildren();
  let cams = [];
  try {
    cams = await listCameras();
  } catch {}
  if (!cams.length) {
    const d = document.createElement('div');
    d.className = 'menu-empty';
    d.textContent = 'No cameras detected';
    list.append(d);
  }
  for (const cam of cams) {
    const b = document.createElement('button');
    const active = source.kind === 'camera' && cam.id === source.deviceId;
    b.className = `menu-item${active ? ' active' : ''}`;
    b.setAttribute('role', 'menuitem');
    b.innerHTML = '<svg class="ic"><use href="#i-cam"/></svg><span></span>';
    b.querySelector('span').textContent = cam.label;
    if (active) b.insertAdjacentHTML('beforeend', '<svg class="ic check"><use href="#i-check"/></svg>');
    b.addEventListener('click', () => {
      closeMenus();
      startCamera(cam.id);
    });
    list.append(b);
  }
}

navigator.mediaDevices.addEventListener('devicechange', () => renderCameraMenu());

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------
function closeMenus() {
  for (const id of ['sourceMenu', 'bgMenu']) $(id).hidden = true;
  $('sourceBtn').setAttribute('aria-expanded', 'false');
}
function toggleMenu(id, btn) {
  const menu = $(id);
  const open = menu.hidden;
  closeMenus();
  menu.hidden = !open;
  btn?.setAttribute('aria-expanded', String(open));
}
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.menu, #sourceBtn, #bgBtn')) closeMenus();
});

$('sourceBtn').addEventListener('click', () => {
  renderCameraMenu();
  toggleMenu('sourceMenu', $('sourceBtn'));
});
$('useFile').addEventListener('click', () => {
  closeMenus();
  $('fileInput').click();
});
$('refreshCams').addEventListener('click', () => renderCameraMenu());
$('fileInput').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (f) startFile(f);
});

// Background picker
const backdrop = new Backdrop();
let backdropThumb = null; // small data: URL of the user's background, for the menu

function menuButton(label, swatchBg, active, onClick) {
  const item = document.createElement('button');
  item.className = `menu-item${active ? ' active' : ''}`;
  item.setAttribute('role', 'menuitem');
  const sw = document.createElement('span');
  sw.className = 'swatch';
  if (swatchBg) sw.style.setProperty('background', swatchBg);
  const text = document.createElement('span');
  text.textContent = label;
  item.append(sw, text);
  if (active) item.insertAdjacentHTML('beforeend', '<svg class="ic check"><use href="#i-check"/></svg>');
  item.addEventListener('click', onClick);
  return item;
}
function menuAction(icon, label, onClick) {
  const item = document.createElement('button');
  item.className = 'menu-item';
  item.setAttribute('role', 'menuitem');
  item.innerHTML = `<svg class="ic"><use href="#${icon}"/></svg>`;
  item.append(label);
  item.addEventListener('click', () => {
    closeMenus();
    onClick();
  });
  return item;
}

function renderBgMenu() {
  const menu = $('bgMenu');
  menu.replaceChildren();
  for (const b of BACKGROUND_CHOICES) {
    const sc = SCENES[b.id];
    let swatch = '#2a272e';
    if (sc) swatch = `linear-gradient(135deg, ${sc.colors[0]}, ${sc.colors[1]})`;
    else if (b.id === 'blur') swatch = 'radial-gradient(circle, #6b6672, #2a272e)';
    else if (b.id === 'green') swatch = '#00B140';
    else if (b.id === 'custom') swatch = backdropThumb ? `center / cover no-repeat url("${backdropThumb}")` : 'repeating-linear-gradient(45deg, #3a3640 0 4px, #2a272e 4px 8px)';
    if (b.id === 'custom') menu.appendChild(document.createElement('div')).className = 'menu-sep';
    menu.append(
      menuButton(b.id === 'custom' && !backdrop.ready ? 'Your photo or video…' : b.label, swatch, settings.background === b.id, () => {
        closeMenus();
        if (b.id === 'custom' && !backdrop.ready) $('bgFileInput').click();
        else setBackground(b.id);
      }),
    );
  }
  if (backdrop.ready) {
    menu.appendChild(document.createElement('div')).className = 'menu-sep';
    menu.append(menuAction('i-file', 'Change photo or video…', () => $('bgFileInput').click()));
    menu.append(menuAction('i-x', 'Forget my background', forgetBackdrop));
  }
}
function setBackground(id) {
  if (id === 'custom' && !backdrop.ready) id = 'camera';
  settings.background = id;
  saveSettings();
  stage?.setBackground(id);
  updateBgButton();
  if (id !== 'camera') tracker.ensureSegmenter().catch(() => toast('Background effects are unavailable on this PC.', 'warn'));
}

function makeBackdropThumb() {
  const c = document.createElement('canvas');
  c.width = 48;
  c.height = 48;
  const { el, width, height } = backdrop;
  const s = Math.max(48 / width, 48 / height);
  try {
    c.getContext('2d').drawImage(el, (48 - width * s) / 2, (48 - height * s) / 2, width * s, height * s);
    backdropThumb = c.toDataURL('image/jpeg', 0.8);
  } catch {
    backdropThumb = null;
  }
}
function useBackdrop() {
  stage?.setBackdrop(backdrop.el, backdrop.width, backdrop.height);
  makeBackdropThumb();
}
async function chooseBackdrop(file) {
  try {
    const { remembered } = await backdrop.choose(file);
    useBackdrop();
    setBackground('custom');
    if (!remembered) toast('Background set. There was no room to keep it for next time.', 'warn');
  } catch (err) {
    const kind = err instanceof BackdropError ? err.kind : 'decode';
    toast(
      kind === 'size'
        ? 'That file is too large. Use a photo under 64 MB or a video under 150 MB.'
        : 'That file could not be used. Try a JPG, PNG, WebP, MP4 or WebM.',
      'warn',
    );
  }
}
async function forgetBackdrop() {
  await backdrop.forget();
  stage?.setBackdrop(null);
  backdropThumb = null;
  if (settings.background === 'custom') setBackground('camera');
  toast('Your background was removed from this PC.', 'good');
}
$('bgFileInput').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (f) chooseBackdrop(f);
});
function updateBgButton() {
  const isChar = state.lens?.kind === 'character';
  $('bgBtn').disabled = isChar;
  $('bgBtn').style.setProperty('opacity', isChar ? '0.45' : '1');
  $('bgLabel').textContent = isChar
    ? SCENES[state.lens.scene].label
    : settings.background === 'custom'
      ? backdrop.kind === 'video' ? 'Your video' : 'Your photo'
      : BACKGROUND_CHOICES.find((b) => b.id === settings.background).label;
}
$('bgBtn').addEventListener('click', () => {
  if ($('bgBtn').disabled) return;
  renderBgMenu();
  toggleMenu('bgMenu');
});

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------
function visibleLenses() {
  const q = state.query.trim().toLowerCase();
  return state.lenses.filter((l) => {
    if (state.filter === 'favorites' && !favorites.has(l.id)) return false;
    if (state.filter !== 'all' && state.filter !== 'favorites' && l.category !== state.filter) return false;
    if (!q) return true;
    return [l.name, l.description, ...l.tags].some((s) => s.toLowerCase().includes(q));
  });
}

function renderGrid() {
  const grid = $('grid');
  grid.replaceChildren();
  const list = visibleLenses();
  const showNone = state.filter === 'all' && !state.query;
  if (showNone) grid.append(noneCard());
  list.forEach((lens, i) => grid.append(lensCard(lens, i + (showNone ? 1 : 0))));
  $('emptyState').hidden = list.length > 0 || showNone;
  if (state.filter === 'favorites' && !list.length) $('emptyState').querySelector('p').textContent = 'Tap the star on a lens to save it here.';
  else $('emptyState').querySelector('p').textContent = 'No lenses match your search.';
  $('lensCount').textContent = `${state.lenses.length}`;
}

function noneCard() {
  const card = document.createElement('button');
  card.className = `card${state.lens ? '' : ' active'}`;
  card.dataset.id = '';
  card.innerHTML = `
    <div class="thumb none-thumb"><svg class="ic"><use href="#i-none"/></svg></div>
    <div class="card-meta"><div class="card-name">Original</div><div class="card-kind">No lens</div></div>`;
  card.addEventListener('click', () => applyLens(null));
  return card;
}

function lensCard(lens, index) {
  const card = document.createElement('button');
  card.className = `card${state.lens?.id === lens.id ? ' active' : ''}`;
  card.dataset.id = lens.id;
  card.style.setProperty('animation-delay', `${Math.min(index, 12) * 35}ms`);
  card.innerHTML = `
    <div class="thumb"><div class="ph"></div><img alt=""></div>
    <div class="card-meta"><div class="card-name"></div><div class="card-kind"></div></div>
    <span class="fav" role="button" aria-label="Save lens"><svg class="ic sm"><use href="#i-star"/></svg></span>`;
  const thumb = card.querySelector('.thumb');
  thumb.style.setProperty('--c1', lens.swatch[0]);
  thumb.style.setProperty('--c2', lens.swatch[1]);
  card.querySelector('.card-name').textContent = lens.name;
  card.querySelector('.card-kind').textContent = lens.kind === 'character' ? 'Character' : 'Costume';
  card.title = lens.description;
  const img = card.querySelector('img');
  const src = state.thumbs.get(lens.id);
  if (src) setThumb(img, src);
  const fav = card.querySelector('.fav');
  fav.classList.toggle('on', favorites.has(lens.id));
  fav.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleFavorite(lens.id);
  });
  card.addEventListener('click', () => applyLens(lens));
  return card;
}

function setThumb(img, src) {
  img.onload = () => {
    img.classList.add('ready');
    img.parentElement.querySelector('.ph')?.remove();
  };
  img.src = src;
}

function toggleFavorite(id) {
  if (favorites.has(id)) favorites.delete(id);
  else favorites.add(id);
  store.set('favorites', [...favorites]);
  if (state.filter === 'favorites') renderGrid();
  else document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"] .fav`).forEach((f) => f.classList.toggle('on', favorites.has(id)));
}

async function renderThumbnails() {
  for (const lens of state.lenses) {
    if (state.thumbs.has(lens.id)) continue;
    await new Promise((r) => setTimeout(r, 16));
    try {
      const url = stage.renderThumbnail(lens);
      state.thumbs.set(lens.id, url);
      const img = document.querySelector(`.card[data-id="${CSS.escape(lens.id)}"] img`);
      if (img) setThumb(img, url);
    } catch (err) {
      console.error('Thumbnail failed for', lens.id, err);
    }
  }
}

$('search').addEventListener('input', (e) => {
  state.query = e.target.value;
  renderGrid();
});
$('filters').addEventListener('click', (e) => {
  const b = e.target.closest('.filter');
  if (!b) return;
  state.filter = b.dataset.filter;
  document.querySelectorAll('.filter').forEach((f) => f.classList.toggle('active', f === b));
  renderGrid();
});

// ---------------------------------------------------------------------------
// Applying a lens
// ---------------------------------------------------------------------------
function applyLens(lens) {
  state.lens = lens;
  store.set('lens', lens ? lens.id : null);
  try {
    stage.setLens(lens);
  } catch (err) {
    console.error(err);
    toast('That lens could not be loaded.', 'warn');
    stage.setLens(null);
    state.lens = null;
  }
  document.querySelectorAll('.card').forEach((c) => c.classList.toggle('active', (c.dataset.id || null) === (state.lens?.id || null)));
  const cap = $('caption');
  cap.classList.remove('swap');
  void cap.offsetWidth;
  cap.classList.add('swap');
  $('captionKicker').textContent = lens ? (lens.kind === 'character' ? 'Character' : 'Costume') : 'Original';
  $('captionTitle').textContent = lens ? lens.name : 'No lens';
  $('captionDesc').textContent = lens ? lens.description : 'Pick a lens from the library to begin.';
  const root = document.documentElement.style;
  root.setProperty('--glow-1', lens ? lens.swatch[0] : '#ff7a59');
  root.setProperty('--glow-2', lens ? lens.swatch[1] : '#8c6cff');
  updateBgButton();
  document.querySelector('.card.active')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function stepLens(dir) {
  const list = [null, ...visibleLenses()];
  const i = list.findIndex((l) => (l?.id || null) === (state.lens?.id || null));
  const next = list[(i + dir + list.length) % list.length];
  applyLens(next);
}

// ---------------------------------------------------------------------------
// Virtual camera
// ---------------------------------------------------------------------------
async function refreshVcamStatus() {
  if (!bridge) {
    state.vcamInstalled = false;
  } else {
    const s = await bridge.vcam.status();
    state.vcamInstalled = s.installed;
    setLive(s.running);
  }
  const badge = $('vcamBadge');
  badge.className = `badge ${state.vcamInstalled ? 'good' : 'warn'}`;
  badge.textContent = state.vcamInstalled ? 'Ready' : 'Needs OBS';
  $('vcamDetail').textContent = state.vcamInstalled
    ? 'Appears in apps as “OBS Virtual Camera”'
    : 'Install OBS Studio to enable the virtual camera';
  $('getObs').hidden = state.vcamInstalled;
}

function setLive(on) {
  state.live = on;
  if (on && !state.liveSince) state.liveSince = performance.now();
  if (!on) state.liveSince = 0;
  $('liveBtn').classList.toggle('on', on);
  $('liveText').textContent = on ? 'Live' : 'Go live';
  $('liveTime').textContent = '';
  $('airChip').classList.toggle('live', on);
  $('airText').textContent = on ? 'On air' : 'Preview';
}

async function toggleLive() {
  if (!bridge) return;
  if (state.live) {
    await bridge.vcam.stop();
    setLive(false);
    toast('Virtual camera stopped.');
    return;
  }
  if (!state.vcamInstalled) {
    openHelp();
    toast('Masq needs the OBS Virtual Camera driver. It comes free with OBS Studio.', 'warn', 5000);
    return;
  }
  const [w, h] = outputSize();
  const res = await bridge.vcam.start(w, h, settings.fps);
  if (res.ok) {
    setLive(true);
    toast('You’re live. Choose “OBS Virtual Camera” in your video app.', 'good', 5000);
    if (!store.get('seenHelp', false)) {
      store.set('seenHelp', true);
      openHelp();
    }
  } else if (res.reason === 'in-use') {
    toast('OBS Virtual Camera is already in use. Turn off “Start Virtual Camera” in OBS, then try again.', 'warn', 6500);
  } else if (res.reason === 'obs-missing') {
    state.vcamInstalled = false;
    refreshVcamStatus();
    openHelp();
  } else {
    toast('The virtual camera could not start.', 'warn');
  }
}

bridge?.vcam.onChange((s) => {
  state.vcamInstalled = s.installed;
  if (s.running !== state.live) {
    setLive(s.running);
    if (!s.running) toast('Virtual camera stopped.');
  }
});

$('liveBtn').addEventListener('click', toggleLive);

// ---------------------------------------------------------------------------
// Dock controls
// ---------------------------------------------------------------------------
function applyMirror() {
  $('viewport').classList.toggle('mirror', settings.mirror);
  $('mirrorBtn').setAttribute('aria-pressed', String(settings.mirror));
  document.querySelector('[data-toggle="mirror"]').setAttribute('aria-checked', String(settings.mirror));
}
$('mirrorBtn').addEventListener('click', () => {
  settings.mirror = !settings.mirror;
  saveSettings();
  applyMirror();
});

const compareBtn = $('compareBtn');
const setCompare = (on) => {
  if (stage) stage.compare = on;
  compareBtn.classList.toggle('holding', on);
};
compareBtn.addEventListener('pointerdown', (e) => {
  compareBtn.setPointerCapture(e.pointerId);
  setCompare(true);
});
for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) compareBtn.addEventListener(ev, () => setCompare(false));

async function takeSnapshot() {
  if (!stage || !bridge) return;
  const flash = document.createElement('div');
  flash.className = 'flash';
  $('viewport').append(flash);
  setTimeout(() => flash.remove(), 600);
  const png = await stage.snapshot();
  const res = await bridge.saveSnapshot(png);
  if (res.saved) toast(`Saved ${res.name}`, 'good');
}
$('shotBtn').addEventListener('click', takeSnapshot);

// ---------------------------------------------------------------------------
// Settings drawer & help
// ---------------------------------------------------------------------------
function openDrawer() {
  $('scrim').hidden = false;
  $('drawer').classList.add('open');
  $('drawer').setAttribute('aria-hidden', 'false');
}
function closeDrawer() {
  $('scrim').hidden = true;
  $('drawer').classList.remove('open');
  $('drawer').setAttribute('aria-hidden', 'true');
}
$('settingsBtn').addEventListener('click', openDrawer);
$('closeDrawer').addEventListener('click', closeDrawer);
$('scrim').addEventListener('click', closeDrawer);

function syncSettingsUI() {
  document.querySelectorAll('.seg').forEach((seg) => {
    const key = seg.dataset.setting;
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', String(settings[key]) === b.dataset.value));
  });
  document.querySelectorAll('.switch').forEach((sw) => sw.setAttribute('aria-checked', String(settings[sw.dataset.toggle])));
  $('statChip').hidden = !settings.stats;
}

document.querySelectorAll('.seg').forEach((seg) => {
  seg.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const key = seg.dataset.setting;
    const value = key === 'fps' ? Number(b.dataset.value) : b.dataset.value;
    if (settings[key] === value) return;
    settings[key] = value;
    saveSettings();
    syncSettingsUI();
    if (key === 'smoothing') pose.setSmoothing(value);
    if (key === 'resolution' || key === 'fps') await applyOutputChange();
  });
});
document.querySelectorAll('.switch').forEach((sw) => {
  sw.addEventListener('click', () => {
    const key = sw.dataset.toggle;
    settings[key] = !settings[key];
    saveSettings();
    syncSettingsUI();
    if (key === 'mirror') applyMirror();
  });
});

async function applyOutputChange() {
  const [w, h] = outputSize();
  stage.setSize(w, h);
  if (state.live && bridge) {
    await bridge.vcam.stop();
    const res = await bridge.vcam.start(w, h, settings.fps);
    setLive(res.ok);
    toast(res.ok ? `Now sending ${settings.resolution} at ${settings.fps} fps.` : 'The virtual camera could not restart.', res.ok ? 'good' : 'warn');
  }
}

function openHelp() {
  $('helpModal').hidden = false;
}
const closeHelp = () => ($('helpModal').hidden = true);
$('helpBtn').addEventListener('click', openHelp);
$('closeHelp').addEventListener('click', closeHelp);
$('helpDone').addEventListener('click', closeHelp);
$('getObs').addEventListener('click', () => bridge?.open('obs'));
$('helpModal').addEventListener('click', (e) => {
  if (e.target === $('helpModal')) closeHelp();
});

// ---------------------------------------------------------------------------
// Keyboard
// ---------------------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement;
  if (e.key === 'Escape') {
    if (!$('helpModal').hidden) return closeHelp();
    if ($('drawer').classList.contains('open')) return closeDrawer();
    if (!$('sourceMenu').hidden || !$('bgMenu').hidden) return closeMenus();
    if (typing) return e.target.blur();
    return applyLens(null);
  }
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!$('helpModal').hidden || $('drawer').classList.contains('open')) return;
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
    e.preventDefault();
    stepLens(1);
  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
    e.preventDefault();
    stepLens(-1);
  } else if (e.key === ' ') {
    e.preventDefault();
    takeSnapshot();
  } else if (e.key.toLowerCase() === 'l') {
    toggleLive();
  } else if (e.key.toLowerCase() === 'f' && state.lens) {
    toggleFavorite(state.lens.id);
    toast(favorites.has(state.lens.id) ? `Saved ${state.lens.name}` : `Removed ${state.lens.name}`);
  } else if (e.key === '/') {
    e.preventDefault();
    $('search').focus();
  }
});

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
let lastTime = performance.now();
let lastVideoTime = -1;
let lastSend = 0;
let sending = false;
let frames = 0;
let statAt = performance.now();
let segFrame = 0;
let noFaceSince = 0;

function schedule() {
  // rAF pauses in hidden windows; a timer keeps the virtual camera flowing.
  if (document.hidden) setTimeout(tick, 1000 / settings.fps);
  else requestAnimationFrame(tick);
}

function tick() {
  schedule();
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastTime) / 1000);
  lastTime = now;
  if (!stage) return;

  try {
    if (state.sourceReady && source.ready && state.trackerReady) {
      const el = source.element;
      const fresh = source.kind === 'image' || source.video.currentTime !== lastVideoTime;
      if (fresh) {
        lastVideoTime = source.video.currentTime;
        if (source.kind === 'image') stage.touchSource();
        const res = tracker.detect(el, now);
        pose.update(res?.landmarks || null, stage.toWorld, res?.blendshapes || null, now / 1000, dt);
        // Photos and videos can't be re-framed by the user, so keep the face in view.
        if (source.kind !== 'camera' && res?.landmarks) {
          const nose = res.landmarks[1];
          stage.setFocus(nose.x, 1 - nose.y - 0.04);
        }
        if (stage.needsMask() && tracker.segmenter && segFrame++ % 2 === 0) stage.setMask(tracker.segment(el, now));
      }
    }
  } catch (err) {
    console.error('Tracking error', err);
  }

  stage.render(pose, dt);
  frames++;

  if (state.live && bridge && !sending && now - lastSend >= 1000 / settings.fps - 2) {
    sending = true;
    lastSend = now;
    stage
      .readNV12()
      .then((buf) => bridge.vcam.sendFrame(buf))
      .catch((err) => console.error('Frame send failed', err))
      .finally(() => (sending = false));
  }

  // Face hint
  if (state.sourceReady && state.trackerReady && !pose.found) {
    if (!noFaceSince) noFaceSince = now;
  } else noFaceSince = 0;
  $('faceHint').hidden = !(noFaceSince && now - noFaceSince > 1200 && state.lens);

  if (now - statAt > 500) {
    const fps = Math.round((frames * 1000) / (now - statAt));
    frames = 0;
    statAt = now;
    $('statText').textContent = `${fps} fps · ${pose.found ? 'Tracking' : 'No face'}`;
    $('faceDot').className = `dot ${pose.found ? 'good' : 'warn'}`;
    if (state.live && state.liveSince) {
      const s = Math.floor((now - state.liveSince) / 1000);
      $('liveTime').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }
  }
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
async function boot() {
  applyMirror();
  syncSettingsUI();
  pose.setSmoothing(settings.smoothing);
  showState({ title: 'Warming up', text: 'Loading face tracking. Everything runs offline, on this PC.', loading: true });

  const [w, h] = outputSize();
  try {
    stage = new Stage($('view'), { width: w, height: h });
  } catch (err) {
    console.error(err);
    showState({ icon: 'i-help', title: 'Graphics are unavailable', text: 'Masq needs WebGL 2. Update your graphics driver and restart Masq.', fatal: true });
    return;
  }
  if (await backdrop.restore()) useBackdrop();
  else if (settings.background === 'custom') settings.background = DEFAULTS.background;
  stage.setBackground(settings.background);
  updateBgButton();
  schedule();

  bridge?.info().then((i) => ($('version').textContent = `v${i.version}`));
  refreshVcamStatus();

  try {
    state.lenses = await loadLenses();
  } catch (err) {
    console.error(err);
    toast('Lenses could not be loaded.', 'warn');
  }
  renderGrid();
  const last = store.get('lens', null);
  applyLens(state.lenses.find((l) => l.id === last) || null);

  const camPromise = startCamera(store.get('camera', null));
  try {
    await tracker.init();
    state.trackerReady = true;
  } catch (err) {
    console.error(err);
    showState({
      icon: 'i-help',
      fatal: true,
      title: 'Face tracking could not start',
      text: 'Your graphics driver may be out of date. Update it and restart Masq.',
      actions: [{ label: 'Try again', run: () => location.reload() }],
    });
    return;
  }
  await camPromise;
  if (state.sourceReady) hideState();
  if (settings.background !== 'camera') tracker.ensureSegmenter().catch(() => {});
  renderThumbnails();
}

boot();
