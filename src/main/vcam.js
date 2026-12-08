'use strict';

/**
 * Virtual camera bridge.
 *
 * Masq does not install a camera driver. Instead it writes frames into the
 * shared-memory queue that the (already installed, signed) OBS Virtual Camera
 * DirectShow filter reads from. OBS itself does not need to be running.
 *
 * Layout mirrors obs-studio/plugins/win-dshow/shared-memory-queue.c (OBS 26+):
 *
 *   struct queue_header {            offset
 *     volatile uint32_t write_idx;      0
 *     volatile uint32_t read_idx;       4
 *     volatile uint32_t state;          8
 *     uint32_t offsets[3];             12
 *     uint32_t type;                   24
 *     uint32_t cx;                     28
 *     uint32_t cy;                     32
 *     (4 bytes padding)                36
 *     uint64_t interval;               40
 *     uint32_t reserved[8];            48
 *   };                                 sizeof = 80
 *
 * Each frame slot = 32-byte frame header (first 8 bytes: uint64 timestamp)
 * followed by an NV12 image (Y plane, then interleaved UV plane).
 *
 * Electron runs V8 with the memory cage enabled, so external ArrayBuffers over
 * native memory are not allowed. All writes therefore go through RtlMoveMemory,
 * copying from ordinary JS buffers into the mapped view.
 */

const VIDEO_NAME = 'OBSVirtualCamVideo';
const OBS_VCAM_CLSID = '{A3FCE0F5-3493-419F-958A-ABA1250EC20B}';

const STATE_STARTING = 1;
const STATE_READY = 2;
const STATE_STOPPING = 3;

const HEADER_SIZE = 80;
const FRAME_HEADER_SIZE = 32;

const PAGE_READWRITE = 0x04;
const FILE_MAP_READ = 0x0004;
const FILE_MAP_ALL_ACCESS = 0x000f001f;
const INVALID_HANDLE_VALUE = -1;
const HKEY_CLASSES_ROOT = 0x80000000;
const KEY_READ = 0x20019;

const align32 = (n) => (n + 31) & ~31;

let api = null;

function loadApi() {
  if (api) return api;
  if (process.platform !== 'win32') {
    throw new Error('Virtual camera is only supported on Windows');
  }
  // Loaded lazily so the rest of the app works even if the native module is missing.
  const koffi = require('koffi');
  const k32 = koffi.load('kernel32.dll');
  const adv = koffi.load('advapi32.dll');
  api = {
    OpenFileMappingW: k32.func('__stdcall', 'OpenFileMappingW', 'intptr_t', ['uint32_t', 'int', 'str16']),
    CreateFileMappingW: k32.func('__stdcall', 'CreateFileMappingW', 'intptr_t', [
      'intptr_t', 'void *', 'uint32_t', 'uint32_t', 'uint32_t', 'str16',
    ]),
    MapViewOfFile: k32.func('__stdcall', 'MapViewOfFile', 'uintptr_t', [
      'intptr_t', 'uint32_t', 'uint32_t', 'uint32_t', 'size_t',
    ]),
    UnmapViewOfFile: k32.func('__stdcall', 'UnmapViewOfFile', 'int', ['uintptr_t']),
    CloseHandle: k32.func('__stdcall', 'CloseHandle', 'int', ['intptr_t']),
    RtlMoveMemory: k32.func('__stdcall', 'RtlMoveMemory', 'void', ['uintptr_t', 'const void *', 'size_t']),
    RegOpenKeyExW: adv.func('__stdcall', 'RegOpenKeyExW', 'long', [
      'uintptr_t', 'str16', 'uint32_t', 'uint32_t', koffi.out(koffi.pointer('uintptr_t')),
    ]),
    RegCloseKey: adv.func('__stdcall', 'RegCloseKey', 'long', ['uintptr_t']),
  };
  return api;
}

/** True when the OBS Virtual Camera filter is registered on this PC. */
function isObsVirtualCamInstalled() {
  try {
    const a = loadApi();
    const out = [0];
    const rc = a.RegOpenKeyExW(HKEY_CLASSES_ROOT, `CLSID\\${OBS_VCAM_CLSID}`, 0, KEY_READ, out);
    if (rc === 0) a.RegCloseKey(out[0]);
    return rc === 0;
  } catch {
    return false;
  }
}

class VirtualCamera {
  constructor() {
    this.handle = 0;
    this.base = 0;
    this.width = 0;
    this.height = 0;
    this.frameSize = 0;
    this.offsets = [0, 0, 0];
    this.writeIdx = 0;
    this.u32 = new Uint32Array(1);
    this.u64 = new BigUint64Array(1);
    this.startTime = 0;
  }

  get running() {
    return this.base !== 0;
  }

  /**
   * @returns {{ok: true} | {ok: false, reason: 'unsupported'|'obs-missing'|'in-use'|'error', message?: string}}
   */
  start(width, height, fps) {
    if (this.running) this.stop();
    if (!Number.isInteger(width) || !Number.isInteger(height) || width % 4 || height % 2 || width > 3840 || height > 2160) {
      return { ok: false, reason: 'error', message: 'Invalid resolution' };
    }
    let a;
    try {
      a = loadApi();
    } catch (err) {
      return { ok: false, reason: 'unsupported', message: String(err && err.message) };
    }
    if (!isObsVirtualCamInstalled()) return { ok: false, reason: 'obs-missing' };

    // Refuse if someone (OBS itself, or another app) already owns the queue.
    const existing = a.OpenFileMappingW(FILE_MAP_READ, 0, VIDEO_NAME);
    if (existing) {
      a.CloseHandle(existing);
      return { ok: false, reason: 'in-use' };
    }

    const frameSize = (width * height * 3) / 2;
    let size = align32(HEADER_SIZE);
    const offsets = [];
    for (let i = 0; i < 3; i++) {
      offsets.push(size);
      size = align32(size + frameSize + FRAME_HEADER_SIZE);
    }

    const handle = a.CreateFileMappingW(INVALID_HANDLE_VALUE, null, PAGE_READWRITE, 0, size, VIDEO_NAME);
    if (!handle) return { ok: false, reason: 'error', message: 'CreateFileMapping failed' };
    const base = a.MapViewOfFile(handle, FILE_MAP_ALL_ACCESS, 0, 0, 0);
    if (!base) {
      a.CloseHandle(handle);
      return { ok: false, reason: 'error', message: 'MapViewOfFile failed' };
    }

    const header = Buffer.alloc(HEADER_SIZE);
    header.writeUInt32LE(0, 0); // write_idx
    header.writeUInt32LE(0, 4); // read_idx
    header.writeUInt32LE(STATE_STARTING, 8);
    header.writeUInt32LE(offsets[0], 12);
    header.writeUInt32LE(offsets[1], 16);
    header.writeUInt32LE(offsets[2], 20);
    header.writeUInt32LE(0, 24); // type = video
    header.writeUInt32LE(width, 28);
    header.writeUInt32LE(height, 32);
    header.writeBigUInt64LE(BigInt(Math.round(1e7 / fps)), 40); // 100ns units
    a.RtlMoveMemory(base, header, HEADER_SIZE);

    Object.assign(this, { handle, base, width, height, frameSize, offsets, writeIdx: 0 });
    this.startTime = process.hrtime.bigint();
    return { ok: true };
  }

  /** @param {Uint8Array} nv12 exactly width*height*1.5 bytes */
  writeFrame(nv12) {
    if (!this.running) return false;
    if (!(nv12 instanceof Uint8Array) || nv12.byteLength !== this.frameSize) return false;
    const a = api;
    const inc = (this.writeIdx = (this.writeIdx + 1) >>> 0);
    const slot = this.base + this.offsets[inc % 3];

    // write_idx first (matches OBS ordering), then data, then publish read_idx + state.
    this.u32[0] = inc;
    a.RtlMoveMemory(this.base + 0, this.u32, 4);
    this.u64[0] = (process.hrtime.bigint() - this.startTime) / 100n;
    a.RtlMoveMemory(slot, this.u64, 8);
    a.RtlMoveMemory(slot + FRAME_HEADER_SIZE, nv12, this.frameSize);
    a.RtlMoveMemory(this.base + 4, this.u32, 4);
    this.u32[0] = STATE_READY;
    a.RtlMoveMemory(this.base + 8, this.u32, 4);
    return true;
  }

  stop() {
    if (!this.running) return;
    const a = api;
    try {
      this.u32[0] = STATE_STOPPING;
      a.RtlMoveMemory(this.base + 8, this.u32, 4);
      a.UnmapViewOfFile(this.base);
      a.CloseHandle(this.handle);
    } finally {
      this.base = 0;
      this.handle = 0;
    }
  }
}

module.exports = { VirtualCamera, isObsVirtualCamInstalled };
