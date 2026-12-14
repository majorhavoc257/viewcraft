'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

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
  pointer: (sid, mask, x, y) => ipcRenderer.send('session:pointer', { sid, mask, x, y }),
  key: (sid, down, keysym) => ipcRenderer.send('session:key', { sid, down, keysym }),
  // WebRTC setup messages between this window's RTCPeerConnection and the other PC.
  rtc: (sid, data) => ipcRenderer.send('session:rtc', { sid, data }),
  onRtc: (fn) => on('session:rtc', fn),
  // Clipboard text for ViewCraft PCs, which travels on the WebRTC data channel.
  clipIn: (sid, text) => ipcRenderer.send('session:clip-in', { sid, text }),
  onClipOut: (fn) => on('session:clip-out', fn),
  onWaiting: (fn) => on('session:waiting', fn),
  onHostStatus: (fn) => on('host:status', fn),
  onUpdate: (fn) => on('session:update', fn),
  onCursor: (fn) => on('session:cursor', fn),
  onScreens: (fn) => on('session:screens', fn),
  onStats: (fn) => on('session:stats', fn),
  onClosed: (fn) => on('session:closed', fn),
  onBell: (fn) => on('session:bell', fn),
  onCredentials: (fn) => on('session:credentials', fn),
  onConfirm: (fn) => on('session:confirm', fn),
  onFullscreen: (fn) => on('window:fullscreen', fn),
  onUpdateStatus: (fn) => on('update:status', fn),
  // Real disk path of a file dropped from Explorer.
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
