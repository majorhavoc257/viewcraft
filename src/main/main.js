'use strict';
const { app, BrowserWindow, ipcMain, nativeTheme, nativeImage, clipboard, safeStorage } = require('electron');
const path = require('path');

const { Settings } = require('./settings');
const { parseAddress } = require('./address');
const { RfbClient } = require('./vnc/client');
const { Connections } = require('./connections');

let settings;
let connections;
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
  mainWindow.on('enter-full-screen', () => send('window:fullscreen', true));
  mainWindow.on('leave-full-screen', () => send('window:fullscreen', false));
  mainWindow.on('focus', syncClipboardToRemote);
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

handle('vnc:credentials-reply', ({ id, cancel, username, password, remember }) => {
  const p = pendingCreds.get(id);
  if (!p) return false;
  pendingCreds.delete(id);
  if (cancel) p.reject(Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' }));
  else p.resolve({ username: username || '', password: password || '', remember: !!remember });
  return true;
});

// ---------------------------------------------------------------------------
// Clipboard: text copied on either side shows up on the other.
// ---------------------------------------------------------------------------
let lastClip = null; // the text both sides last agreed on
let clipTimer = null;

async function syncClipboardToRemote() {
  if (!session) return;
  const text = await clipboard.readText().catch(() => '');
  if (!session || text === lastClip) return;
  lastClip = text;
  session.clipboard(text);
}

function startClipboardSync() {
  stopClipboardSync();
  lastClip = null;
  clipTimer = setInterval(() => mainWindow && mainWindow.isFocused() && syncClipboardToRemote(), 800);
  syncClipboardToRemote();
}

function stopClipboardSync() {
  clearInterval(clipTimer);
  clipTimer = null;
}

function endSession() {
  if (!session) return;
  const s = session;
  session = null;
  stopClipboardSync();
  s.removeAllListeners();
  s.close();
}

handle('vnc:connect', async ({ address, authError }) => {
  address = String(address || '').trim();
  const { host, port } = parseAddress(address);
  endSession();
  // Try the saved password first (once); after that, or without one, ask.
  let used = null;
  const getCredentials = async (req) => {
    const saved = !used && !authError ? await connections.credentials(address) : null;
    used = saved ? { ...saved, fromSaved: true } : await askCredentials(req, authError);
    return used;
  };
  const client = new RfbClient({ host, port, getCredentials });
  session = client;
  client.on('update', (ops) => client === session && send('vnc:update', ops));
  client.on('cursor', (c) => client === session && send('vnc:cursor', c));
  client.on('bell', () => client === session && send('vnc:bell'));
  client.on('clipboard', (text) => {
    if (client !== session) return;
    lastClip = text;
    clipboard.writeText(text).catch(() => {});
  });
  client.on('closed', (reason) => {
    if (client !== session) return;
    session = null;
    stopClipboardSync();
    send('vnc:closed', { reason });
  });
  try {
    const info = await client.connect();
    settings.set({ lastHost: address });
    const id = await connections.remember({
      address,
      name: info.name,
      username: used && used.username,
      password: used && used.password,
      rememberPassword: !!(used && used.remember),
    });
    const saved = connections.find(id);
    if (mainWindow) mainWindow.setTitle(`${saved.name || info.name || host} - ViewCraft`);
    startClipboardSync();
    return { ...info, host, port, address, id, title: saved.name || info.name || host, scale: saved.scale || 'fit' };
  } catch (e) {
    if (session === client) session = null;
    if (e.code === 'AUTH_FAILED' && used && used.fromSaved) {
      connections.forgetPassword(address);
      e.message = "The saved password didn't work. Type it again.";
    }
    throw e;
  }
});

handle('connections:list', () => connections.list());
handle('connections:update', ({ id, ...patch }) => connections.update(id, patch));
handle('connections:remove', ({ id }) => connections.remove(id));
handle('window:fullscreen', ({ on }) => {
  if (mainWindow) mainWindow.setFullScreen(!!on);
  return !!on;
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
  connections = new Connections(settings, {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
    decrypt: async (b64) => (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result,
  });
  nativeTheme.themeSource = settings.get('theme') || 'system';
  createMainWindow();
});

app.on('window-all-closed', () => app.quit());
