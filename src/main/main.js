'use strict';
const { app, BrowserWindow, ipcMain, nativeTheme, nativeImage, safeStorage, dialog, shell, clipboard, Tray, Menu } = require('electron');
const fs = require('fs');
const extras = require('./extras');
const path = require('path');

const { Settings } = require('./settings');
const { Sessions } = require('./sessions');
const { parseAddress } = require('./address');
const { Connections } = require('./connections');
const { Identity } = require('./identity');
const { HostService } = require('./host/service');
const { createHostWindows } = require('./host/electron');
const { createInjector } = require('./host/input');
const { SignalingClient } = require('./rtc/signaling');
const { Unattended } = require('./host/unattended');

let settings;
let connections;
let mainWindow = null;
let sessions = null;
let host = null;
let tray = null;
let quitting = false;
// Started by Windows at sign-in (unattended access): stay in the tray until someone opens the window.
const startHidden = process.argv.includes('--hidden');

// With unattended access on, ViewCraft keeps running in the tray when its window is closed.
function keepRunning() {
  return !!(settings && settings.get('unattended') && settings.get('share'));
}

function updateTray() {
  const want = keepRunning() || startHidden;
  if (!want) {
    if (tray) tray.destroy();
    tray = null;
    return;
  }
  if (!tray) {
    tray = new Tray(appIcon());
    tray.on('click', showMainWindow);
  }
  const st = host ? host.status() : {};
  tray.setToolTip(st.peer ? `ViewCraft: ${st.peer.name} is connected` : 'ViewCraft: sharing this PC');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open ViewCraft', click: showMainWindow },
      ...(st.peer ? [{ label: `Disconnect ${st.peer.name}`, click: () => host.disconnect() }] : []),
      { type: 'separator' },
      { label: 'Quit ViewCraft', click: () => ((quitting = true), app.quit()) },
    ]),
  );
}

function showMainWindow() {
  if (!mainWindow) return createMainWindow(true);
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// "Start ViewCraft when I sign in to Windows" (Windows and macOS; a no-op elsewhere).
const startAtLogin = {
  get: () => {
    try {
      return !!app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
    } catch {
      return false;
    }
  },
  set: (on) => {
    try {
      app.setLoginItemSettings({ openAtLogin: !!on, args: ['--hidden'] });
    } catch {}
  },
};

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
}

function appIcon() {
  return nativeImage.createFromPath(path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'));
}

function themeBackground() {
  const t = settings.get('theme');
  const dark = t === 'dark' || (t === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? '#1a1c20' : '#f6f6f7';
}

function createMainWindow(show = !startHidden) {
  const b = settings.get('bounds') || {};
  mainWindow = new BrowserWindow({
    width: b.width || 1100,
    height: b.height || 720,
    x: b.x,
    y: b.y,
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
  mainWindow.once('ready-to-show', () => {
    if (!show) return;
    if (b.maximized) mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.on('close', () => {
    if (mainWindow.isFullScreen() || !mainWindow.isVisible()) return;
    settings.set({ bounds: { ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() } });
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (sessions) sessions.endAll();
    // Unattended access keeps sharing from the tray; otherwise the helper windows (the sharing prompt and
    // capture) would keep ViewCraft running unseen.
    if (!keepRunning() || quitting) app.quit();
    else updateTray();
  });
  mainWindow.on('enter-full-screen', () => send('window:fullscreen', true));
  mainWindow.on('leave-full-screen', () => send('window:fullscreen', false));
  mainWindow.on('focus', () => sessions && sessions.syncClipboard());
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

// The unattended key stays in the main process.
const publicSettings = () => {
  const { unattended, ...rest } = settings.get();
  return rest;
};
handle('settings:get', () => publicSettings());
handle('settings:set', (patch) => {
  const { unattended, share, ...safe } = patch || {};
  if (safe.theme) nativeTheme.themeSource = safe.theme;
  settings.set(safe);
  return publicSettings();
});
// "updated": the version this copy ran last time, when that was older (once per update).
let updatedFrom = null;
handle('app:info', () => ({ version: app.getVersion(), dark: nativeTheme.shouldUseDarkColors, updatedFrom }));
handle('app:whats-new', () => shell.openExternal(`https://github.com/majorhavoc257/viewcraft-releases/releases/tag/v${app.getVersion()}`));

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// Home page pictures: a small JPEG of each computer's screen from last time.
const thumbDir = () => path.join(app.getPath('userData'), 'thumbs');
handle('connections:list', () =>
  connections.list().map((c) => {
    try {
      return { ...c, thumb: `data:image/jpeg;base64,${fs.readFileSync(path.join(thumbDir(), `${c.id}.jpg`)).toString('base64')}` };
    } catch {
      return c;
    }
  })
);
handle('thumbs:save', ({ id, dataUrl }) => {
  if (!/^[\w-]+$/.test(id) || !String(dataUrl).startsWith('data:image/jpeg;base64,')) return false;
  fs.mkdirSync(thumbDir(), { recursive: true });
  fs.writeFileSync(path.join(thumbDir(), `${id}.jpg`), Buffer.from(dataUrl.split(',')[1], 'base64'));
  return true;
});

handle('wol:wake', ({ mac, address }) => {
  let host = '';
  try {
    host = parseAddress(address).host;
  } catch {
    /* broadcast only */
  }
  return extras.wake(mac, host);
});

handle('import:vnc', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: 'Import computers',
    filters: [{ name: 'VNC connection files', extensions: ['vnc'] }, { name: 'All files', extensions: ['*'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (r.canceled) return null;
  let added = 0;
  let skipped = 0;
  for (const f of r.filePaths) {
    let entry = null;
    try {
      entry = extras.parseVncFile(fs.readFileSync(f, 'latin1'), f);
    } catch {
      /* unreadable */
    }
    if (!entry) continue;
    if (connections.add(entry)) added++;
    else skipped++;
  }
  return { added, skipped };
});

// Screenshots and recordings.
handle('files:save', ({ kind, name, ext, data }) => {
  const base = app.getPath(kind === 'recording' ? 'videos' : 'pictures');
  const dir = path.join(base, 'ViewCraft');
  fs.mkdirSync(dir, { recursive: true });
  const file = extras.uniquePath(dir, `${extras.safeName(name)} ${extras.stamp()}`, ext === 'webm' ? 'webm' : 'png');
  fs.writeFileSync(file, Buffer.from(data));
  return file;
});
handle('files:show', ({ file }) => {
  shell.showItemInFolder(file);
  return true;
});

handle('connections:update', ({ id, ...patch }) => connections.update(id, patch));
handle('connections:remove', ({ id }) => connections.remove(id));
handle('window:fullscreen', ({ on }) => {
  if (mainWindow) mainWindow.setFullScreen(!!on);
  return !!on;
});

// ---------------------------------------------------------------------------
// Auto-update (installers come from the GitHub release feed in package.json build.publish)
// ---------------------------------------------------------------------------
let updater = null;
let updateState = { state: 'idle' };
function autoUpdater() {
  if (!updater) {
    updater = require('electron-updater').autoUpdater;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.on('checking-for-update', () => setUpdate({ state: 'checking' }));
    updater.on('update-not-available', () => setUpdate({ state: 'none', checkedAt: Date.now() }));
    updater.on('update-available', (i) => setUpdate({ state: 'downloading', version: i.version, percent: 0 }));
    updater.on('download-progress', (p) => setUpdate({ ...updateState, state: 'downloading', percent: Math.round(p.percent) }));
    updater.on('update-downloaded', (i) => setUpdate({ state: 'ready', version: i.version }));
    updater.on('error', (err) => setUpdate({ state: 'error', message: friendlyUpdateError(err) }));
  }
  return updater;
}
function friendlyUpdateError(err) {
  const m = String((err && err.message) || err);
  if (/404|Not Found|no published versions|Cannot find latest/i.test(m)) return 'No updates have been published yet.';
  if (/ENOTFOUND|ETIMEDOUT|ECONNREFUSED|net::/i.test(m)) return 'Could not reach the update server. Check your internet connection.';
  return m.split('\n')[0].slice(0, 200);
}
function setUpdate(s) {
  updateState = s;
  send('update:status', s);
}
async function checkForUpdates(manual) {
  if (!app.isPackaged) {
    setUpdate({ state: 'error', message: 'Updates only work in the installed app.' });
    return updateState;
  }
  if (['checking', 'downloading', 'ready'].includes(updateState.state) && !manual) return updateState;
  try {
    await autoUpdater().checkForUpdates();
  } catch (err) {
    setUpdate({ state: 'error', message: friendlyUpdateError(err) });
  }
  return updateState;
}
handle('update:check', () => checkForUpdates(true));
handle('update:status', () => updateState);
handle('update:install', () => {
  if (sessions) sessions.endAll();
  autoUpdater().quitAndInstall(false, true);
  return true;
});

app.whenReady().then(async () => {
  if (!gotLock) return;
  settings = new Settings(app.getPath('userData'));
  const last = settings.get('lastVersion');
  if (last && last !== app.getVersion()) updatedFrom = last;
  if (last !== app.getVersion()) settings.set({ lastVersion: app.getVersion() });
  const vault = {
    available: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: async (text) => (await safeStorage.encryptStringAsync(text)).toString('base64'),
    decrypt: async (b64) => (await safeStorage.decryptStringAsync(Buffer.from(b64, 'base64'))).result,
  };
  connections = new Connections(settings, vault);
  const identity = await new Identity(settings, vault).load();
  const signaling = new SignalingClient({ identity, settings });
  nativeTheme.themeSource = settings.get('theme') || 'system';
  sessions = new Sessions({
    send,
    handle,
    on: (channel, fn) => ipcMain.on(channel, (_e, payload) => fn(payload || {})),
    clipboard,
    downloads: () => app.getPath('downloads'),
    pickFiles: async () => {
      const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
      return r.canceled ? null : r.filePaths;
    },
    connections,
    settings,
    identity,
    signaling,
    setTitle: (t) => mainWindow && mainWindow.setTitle(t),
    isFocused: () => !!(mainWindow && mainWindow.isFocused()),
  });

  // "Share this PC"
  const unattended = new Unattended(settings);
  const windows = createHostWindows({ icon: appIcon(), onDisconnectRequest: () => host && host.disconnect() });
  host = new HostService({
    identity,
    settings,
    injector: createInjector(),
    unattended,
    startAtLogin,
    clipboard: { read: () => clipboard.readText(), write: (t) => clipboard.writeText(t) },
    iceServers: () => signaling.iceServers(),
    relayOnly: () => signaling.status().relayOnly,
    serverStatus: () => signaling.status(),
    ...windows,
  });
  host.on('status', (st) => {
    send('host:status', st);
    updateTray();
  });
  // Your ViewCraft server: gives this PC an ID and brings in viewers from anywhere.
  signaling.on('status', () => host.changed());
  signaling.on('channel', (ch, from) => host.acceptChannel(ch, from));
  handle('server:set', ({ url, enroll, relayOnly }) => {
    signaling.configure({ url, enroll, relayOnly });
    return host.status();
  });
  signaling.start();
  handle('host:status', () => host.status());
  handle('host:share', ({ on }) => host.setSharing(!!on));
  handle('host:disconnect', () => host.disconnect());
  handle('host:rename', ({ name }) => {
    settings.set({ deviceName: String(name || '').trim().slice(0, 64) });
    return host.status();
  });
  // Unattended access: a password instead of Allow, ViewCraft starting at sign-in and staying in the tray.
  handle('host:unattended', async ({ password, off, startAtLogin: login }) => {
    if (off) {
      unattended.clear();
      startAtLogin.set(false);
    } else {
      if (password !== undefined) await unattended.set(password);
      if (!unattended.enabled) throw new Error('Set a password first.');
      if (login !== undefined) startAtLogin.set(!!login);
      if (!settings.get('share')) await host.setSharing(true);
    }
    host.changed();
    return host.status();
  });
  if (settings.get('share')) host.start();

  createMainWindow();
  updateTray();
  if (app.isPackaged) setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => app.isPackaged && checkForUpdates(false), 6 * 3600 * 1000);
});

app.on('before-quit', () => {
  quitting = true;
  if (host) host.stop();
});

app.on('window-all-closed', () => {
  if (keepRunning() && !quitting) return; // still sharing from the tray
  if (sessions) sessions.endAll();
  if (host) host.stop();
  app.quit();
});
