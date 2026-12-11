'use strict';
const { app, BrowserWindow, ipcMain, nativeTheme, nativeImage } = require('electron');
const path = require('path');

const { Settings } = require('./settings');
const { parseAddress } = require('./address');
const { probe } = require('./probe');

let settings;
let mainWindow = null;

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
handle('vnc:probe', async ({ address }) => {
  const { host, port } = parseAddress(address);
  const version = await probe(host, port);
  settings.set({ lastHost: address });
  return { host, port, version };
});

app.whenReady().then(() => {
  if (!gotLock) return;
  settings = new Settings(app.getPath('userData'));
  nativeTheme.themeSource = settings.get('theme') || 'system';
  createMainWindow();
});

app.on('window-all-closed', () => app.quit());
