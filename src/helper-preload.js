'use strict';
// Bridge for ViewCraft's helper windows: the hidden screen-sharing window and the "wants to connect" prompt.
const { contextBridge, ipcRenderer } = require('electron');

const SEND = new Set(['host:signal', 'host:input', 'host:state', 'host:error', 'host:ready', 'consent:answer', 'consent:ready', 'host:disconnect-request']);
const RECEIVE = new Set(['host:start', 'host:signal', 'host:quality', 'host:send', 'host:audio', 'host:switch', 'consent:show']);

contextBridge.exposeInMainWorld('helper', {
  send(channel, payload) {
    if (SEND.has(channel)) ipcRenderer.send(channel, payload);
  },
  // File operations for the connected viewer (capture window only; checked in the main process).
  fs: (args) => ipcRenderer.invoke('host:fs', args),
  on(channel, fn) {
    if (!RECEIVE.has(channel)) return () => {};
    const l = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, l);
    return () => ipcRenderer.removeListener(channel, l);
  },
});
