'use strict';
const { app, BrowserWindow, ipcMain, nativeTheme, nativeImage } = require('electron');
const path = require('path');

const { Settings } = require('./settings');
const { parseAddress } = require('./address');
const { RfbClient } = require('./vnc/client');

let settings;
let mainWindow = null;
let session = null; // the RfbClient for the open connection
const pendingCreds = new Map(); // id -> { resolve, reject }
let credSeq = 0;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

function appIcon() {
  return nativeImage.createFromPath(path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'));
}

function themeBackground() {
  const t = settings.get('theme');
  const dark = t === 'dark' || (t === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? '#1a1c20' : '#f6f6f7';
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 720,
    minWidth: 640,
    minHeight: 440,
    show: false,
    title: 'ViewCraft',
    icon: appIcon(),
    backgroundColor: themeBackground(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Every handler answers { ok, data } or { ok: false, error } so the renderer gets plain messages.
function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, args) => {
    try {
      return { ok: true, data: await fn(args || {}) };
    } catch (err) {
      return { ok: false, error: { message: err.message || String(err), code: err.code } };
    }
  });
}

handle('settings:get', () => settings.get());
handle('settings:set', (patch) => {
  if (patch.theme) nativeTheme.themeSource = patch.theme;
  return settings.set(patch);
});
handle('app:info', () => ({ version: app.getVersion(), dark: nativeTheme.shouldUseDarkColors }));

// ---------------------------------------------------------------------------
// VNC sessions
// ---------------------------------------------------------------------------
function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// The client calls this when the server wants a password; the renderer shows the login dialog.
function askCredentials(req, authError) {
  return new Promise((resolve, reject) => {
    const id = ++credSeq;
    pendingCreds.set(id, { resolve, reject });
    send('vnc:credentials', { id, ...req, error: authError || '' });
  });
}

handle('vnc:credentials-reply', ({ id, cancel, username, password }) => {
  const p = pendingCreds.get(id);
  if (!p) return false;
  pendingCreds.delete(id);
  if (cancel) p.reject(Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' }));
  else p.resolve({ username: username || '', password: password || '' });
  return true;
});

function endSession() {
  if (!session) return;
  const s = session;
  session = null;
  s.removeAllListeners();
  s.close();
}

handle('vnc:connect', async ({ address, authError }) => {
  const { host, port } = parseAddress(address);
  endSession();
  const client = new RfbClient({ host, port, getCredentials: (req) => askCredentials(req, authError) });
  session = client;
  client.on('update', (ops) => client === session && send('vnc:update', ops));
  client.on('cursor', (c) => client === session && send('vnc:cursor', c));
  client.on('bell', () => client === session && send('vnc:bell'));
  client.on('closed', (reason) => {
    if (client !== session) return;
    session = null;
    send('vnc:closed', { reason });
  });
  try {
    const info = await client.connect();
    settings.set({ lastHost: address });
    if (mainWindow) mainWindow.setTitle(`${info.name || host} - ViewCraft`);
    return { ...info, host, port };
  } catch (e) {
    if (session === client) session = null;
    throw e;
  }
});

handle('vnc:disconnect', () => {
  endSession();
  if (mainWindow) mainWindow.setTitle('ViewCraft');
  return true;
});

ipcMain.on('vnc:pointer', (_e, { mask, x, y }) => session && session.pointer(mask, x, y));
ipcMain.on('vnc:key', (_e, { down, keysym }) => session && session.key(down, keysym));

app.whenReady().then(() => {
  if (!gotLock) return;
  settings = new Settings(app.getPath('userData'));
  nativeTheme.themeSource = settings.get('theme') || 'system';
  createMainWindow();
});

app.on('window-all-closed', () => app.quit());
