// Camera / file input. Never offers our own output device as an input, which
// would create a feedback loop.

const OWN_OUTPUT = /OBS Virtual Camera|Masq/i;

export class SourceError extends Error {
  constructor(kind, message) {
    super(message || kind);
    this.kind = kind; // 'denied' | 'none' | 'busy' | 'failed' | 'file'
  }
}

export async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === 'videoinput' && !OWN_OUTPUT.test(d.label))
    .map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` }));
}

export class Source {
  constructor() {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.canvas = null;
    this.stream = null;
    this.objectUrl = null;
    this.kind = 'none';
    this.deviceId = null;
  }

  get element() {
    return this.kind === 'image' ? this.canvas : this.video;
  }

  get width() {
    return this.kind === 'image' ? this.canvas.width : this.video.videoWidth;
  }

  get height() {
    return this.kind === 'image' ? this.canvas.height : this.video.videoHeight;
  }

  get ready() {
    if (this.kind === 'image') return true;
    return this.kind !== 'none' && this.video.readyState >= 2 && this.video.videoWidth > 0;
  }

  stop() {
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    this.stream = null;
    this.video.pause();
    this.video.srcObject = null;
    this.video.removeAttribute('src');
    this.video.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = null;
    this.kind = 'none';
  }

  /** Picks a real camera: the requested one if it still exists, else the first one. */
  async _resolveDevice(deviceId) {
    let all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    if (all.length && all.every((d) => !d.label)) {
      // Labels are hidden until camera permission is granted once.
      try {
        const s = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        for (const t of s.getTracks()) t.stop();
      } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) throw new SourceError('denied');
      }
      all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    }
    const real = all.filter((d) => !OWN_OUTPUT.test(d.label));
    if (!real.length) throw new SourceError('none');
    return (real.find((d) => d.deviceId === deviceId) || real[0]).deviceId;
  }

  async openCamera(deviceId) {
    this.stop();
    const id = await this._resolveDevice(deviceId);
    const constraints = {
      audio: false,
      video: {
        deviceId: { exact: id },
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
    };
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      const name = err && err.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') throw new SourceError('denied');
      if (name === 'NotFoundError' || name === 'OverconstrainedError') throw new SourceError('none');
      if (name === 'NotReadableError' || name === 'AbortError') throw new SourceError('busy');
      throw new SourceError('failed', String(err && err.message));
    }
    const track = stream.getVideoTracks()[0];
    if (track && OWN_OUTPUT.test(track.label)) {
      for (const t of stream.getTracks()) t.stop();
      throw new SourceError('none');
    }
    this.stream = stream;
    this.deviceId = track?.getSettings().deviceId || deviceId || null;
    this.video.srcObject = stream;
    await this.video.play();
    await this._waitForSize();
    this.kind = 'camera';
    track?.addEventListener('ended', () => this.onEnded?.());
    return { label: track?.label || 'Camera' };
  }

  async openFile(file) {
    this.stop();
    if (!(file instanceof File) || file.size > 512 * 1024 * 1024) throw new SourceError('file');
    if (file.type.startsWith('image/')) {
      const bmp = await createImageBitmap(file).catch(() => null);
      if (!bmp) throw new SourceError('file');
      const max = 1920;
      const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
      this.canvas = document.createElement('canvas');
      this.canvas.width = Math.round(bmp.width * s);
      this.canvas.height = Math.round(bmp.height * s);
      this.canvas.getContext('2d').drawImage(bmp, 0, 0, this.canvas.width, this.canvas.height);
      bmp.close();
      this.kind = 'image';
      return { label: file.name };
    }
    if (file.type.startsWith('video/')) {
      this.objectUrl = URL.createObjectURL(file);
      this.video.src = this.objectUrl;
      this.video.loop = true;
      try {
        await this.video.play();
      } catch {
        throw new SourceError('file');
      }
      await this._waitForSize();
      this.kind = 'video';
      return { label: file.name };
    }
    throw new SourceError('file');
  }

  _waitForSize() {
    return new Promise((resolve, reject) => {
      const start = performance.now();
      const check = () => {
        if (this.video.videoWidth > 0) return resolve();
        if (performance.now() - start > 8000) return reject(new SourceError('failed', 'Timed out'));
        requestAnimationFrame(check);
      };
      check();
    });
  }
}
