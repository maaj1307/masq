// The user's own background: a photo or a short looping video.
//
// It is kept on this PC only, in the app's private storage (IndexedDB), so it
// is still there after a restart. Photos are redrawn and re-encoded first,
// which shrinks them and drops hidden metadata such as GPS location. Nothing
// here touches the network or the file system directly.

const DB_NAME = 'masq';
const STORE = 'backdrop';
const KEY = 'current';
const MAX_IMAGE_INPUT = 64 * 1024 * 1024;
const MAX_VIDEO = 150 * 1024 * 1024;
const MAX_SIDE = 1920;
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/webm'];

export class BackdropError extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind; // 'type' | 'size' | 'decode'
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Draws an image file to a canvas no larger than MAX_SIDE. */
async function imageToCanvas(blob) {
  const bmp = await createImageBitmap(blob).catch(() => null);
  if (!bmp) throw new BackdropError('decode');
  const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bmp.width * s));
  canvas.height = Math.max(1, Math.round(bmp.height * s));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return canvas;
}

export class Backdrop {
  constructor() {
    /** @type {HTMLCanvasElement|HTMLVideoElement|null} */
    this.el = null;
    this.width = 0;
    this.height = 0;
    this.kind = null;
    this.url = null;
  }

  get ready() {
    return this.el !== null;
  }

  /**
   * Loads a file the user picked and tries to keep it for next time.
   * @returns {Promise<{ remembered: boolean }>}
   */
  async choose(file) {
    if (!(file instanceof File)) throw new BackdropError('type');
    let record;
    if (IMAGE_TYPES.includes(file.type)) {
      if (file.size > MAX_IMAGE_INPUT) throw new BackdropError('size');
      const canvas = await imageToCanvas(file);
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.92));
      if (!blob) throw new BackdropError('decode');
      this._useCanvas(canvas);
      record = { kind: 'image', blob };
    } else if (VIDEO_TYPES.includes(file.type)) {
      if (file.size > MAX_VIDEO) throw new BackdropError('size');
      await this._useVideo(file);
      record = { kind: 'video', blob: new Blob([file], { type: file.type }) };
    } else {
      throw new BackdropError('type');
    }
    try {
      await withStore('readwrite', (s) => s.put(record, KEY));
      return { remembered: true };
    } catch {
      return { remembered: false };
    }
  }

  /** Loads the saved background, if there is one. Returns false otherwise. */
  async restore() {
    let record;
    try {
      record = await withStore('readonly', (s) => s.get(KEY));
    } catch {
      return false;
    }
    if (!record || !(record.blob instanceof Blob)) return false;
    try {
      if (record.kind === 'image' && record.blob.type === 'image/jpeg') this._useCanvas(await imageToCanvas(record.blob));
      else if (record.kind === 'video' && VIDEO_TYPES.includes(record.blob.type)) await this._useVideo(record.blob);
      else return false;
      return true;
    } catch {
      this.release();
      return false;
    }
  }

  /** Removes the saved background from this PC. */
  async forget() {
    this.release();
    try {
      await withStore('readwrite', (s) => s.delete(KEY));
    } catch {
      /* nothing saved */
    }
  }

  release() {
    if (this.el instanceof HTMLVideoElement) {
      this.el.pause();
      this.el.removeAttribute('src');
      this.el.load();
    }
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.el = null;
    this.kind = null;
    this.width = this.height = 0;
  }

  _useCanvas(canvas) {
    this.release();
    this.el = canvas;
    this.kind = 'image';
    this.width = canvas.width;
    this.height = canvas.height;
  }

  async _useVideo(blob) {
    const video = document.createElement('video');
    video.muted = true;
    video.loop = true;
    video.playsInline = true;
    const url = URL.createObjectURL(blob);
    video.src = url;
    try {
      await video.play();
      await new Promise((resolve, reject) => {
        const start = performance.now();
        const check = () => {
          if (video.videoWidth > 0) return resolve();
          if (performance.now() - start > 8000) return reject(new BackdropError('decode'));
          requestAnimationFrame(check);
        };
        check();
      });
    } catch {
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
      throw new BackdropError('decode');
    }
    this.release();
    this.el = video;
    this.url = url;
    this.kind = 'video';
    this.width = video.videoWidth;
    this.height = video.videoHeight;
  }
}
