'use strict';
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, args) {
  const res = await ipcRenderer.invoke(channel, args);
  if (res.ok) return res.data;
  // Plain object: Error objects lose their extra fields when crossing the context bridge.
  throw { message: res.error.message, code: res.error.code };
}

function on(channel, fn) {
  const listener = (_e, payload) => fn(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  call,
  // Input goes one way and often, so it skips the request/response round trip.
  pointer: (mask, x, y) => ipcRenderer.send('vnc:pointer', { mask, x, y }),
  key: (down, keysym) => ipcRenderer.send('vnc:key', { down, keysym }),
  onUpdate: (fn) => on('vnc:update', fn),
  onCursor: (fn) => on('vnc:cursor', fn),
  onClosed: (fn) => on('vnc:closed', fn),
  onBell: (fn) => on('vnc:bell', fn),
  onCredentials: (fn) => on('vnc:credentials', fn),
  onConfirm: (fn) => on('vnc:confirm', fn),
  onFullscreen: (fn) => on('window:fullscreen', fn),
});
