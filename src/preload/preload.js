'use strict';

// Runs sandboxed with context isolation. Exposes a tiny, typed API — the page
// never gets ipcRenderer, Node.js, or any way to name arbitrary channels.
const { contextBridge, ipcRenderer } = require('electron');

const isU8 = (v) => v instanceof Uint8Array;

contextBridge.exposeInMainWorld('masq', Object.freeze({
  vcam: Object.freeze({
    status: () => ipcRenderer.invoke('vcam:status'),
    start: (width, height, fps) => ipcRenderer.invoke('vcam:start', { width, height, fps }),
    stop: () => ipcRenderer.invoke('vcam:stop'),
    sendFrame: (nv12) => {
      if (isU8(nv12)) ipcRenderer.send('vcam:frame', nv12);
    },
    onChange: (cb) => {
      if (typeof cb !== 'function') return () => {};
      const listener = (_e, state) => cb(state);
      ipcRenderer.on('vcam:changed', listener);
      return () => ipcRenderer.removeListener('vcam:changed', listener);
    },
  }),
  saveSnapshot: (png) => (isU8(png) ? ipcRenderer.invoke('snapshot:save', png) : Promise.resolve({ saved: false })),
  info: () => ipcRenderer.invoke('app:info'),
  open: (key) => ipcRenderer.invoke('app:open', String(key)),
}));
