'use strict';
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, args) {
  const res = await ipcRenderer.invoke(channel, args);
  if (res.ok) return res.data;
  // Plain object: Error objects lose their extra fields when crossing the context bridge.
  throw { message: res.error.message, code: res.error.code };
}

contextBridge.exposeInMainWorld('api', {
  call,
});
