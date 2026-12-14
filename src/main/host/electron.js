'use strict';
// The Electron side of "Share this PC": the consent prompt window and the hidden capture window.
const path = require('path');
const { EventEmitter } = require('events');
const { BrowserWindow, ipcMain, desktopCapturer, screen, nativeTheme } = require('electron');

const PRELOAD = path.join(__dirname, '..', '..', 'helper-preload.js');
const PAGE = (name) => path.join(__dirname, '..', '..', 'renderer', name);

// The shared screen in physical pixels on the virtual desktop (what SendInput uses).
function physicalRect(display) {
  if (process.platform === 'win32') return screen.dipToScreenRect(null, display.bounds);
  const f = display.scaleFactor || 1;
  return { x: Math.round(display.bounds.x * f), y: Math.round(display.bounds.y * f), width: Math.round(display.bounds.width * f), height: Math.round(display.bounds.height * f) };
}

function createHostWindows({ icon, onDisconnectRequest }) {
  let consentWin = null;
  let pendingAnswer = null;

  function consentWindow(mode) {
    const wa = screen.getPrimaryDisplay().workArea;
    const size = mode === 'ask' ? { width: 440, height: 230 } : { width: 360, height: 46 };
    const pos = mode === 'ask' ? { x: Math.round(wa.x + (wa.width - size.width) / 2), y: Math.round(wa.y + (wa.height - size.height) / 3) } : { x: Math.round(wa.x + (wa.width - size.width) / 2), y: wa.y + 8 };
    // The prompt takes focus to be answered; the "connected" bar never does, so the person's typing
    // (and the viewer's) keeps going to the right window. Different windows for the two.
    if (consentWin && !consentWin.isDestroyed() && consentWin.mode !== mode) {
      const old = consentWin;
      consentWin = null;
      if (pendingAnswer && mode !== 'ask') pendingAnswer = null;
      old.destroy();
    }
    if (!consentWin || consentWin.isDestroyed()) {
      consentWin = new BrowserWindow({
        ...size,
        ...pos,
        show: false,
        frame: mode === 'ask',
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        alwaysOnTop: true,
        focusable: mode === 'ask',
        skipTaskbar: mode !== 'ask',
        title: 'ViewCraft',
        icon,
        autoHideMenuBar: true,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#212328' : '#ffffff',
        webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
      });
      consentWin.mode = mode;
      consentWin.setAlwaysOnTop(true, 'screen-saver');
      consentWin.loadFile(PAGE('consent.html'));
      const win = consentWin;
      win.on('closed', () => {
        if (consentWin === win) consentWin = null;
        if (pendingAnswer && win.mode === 'ask') {
          pendingAnswer(false); // closing the prompt is a no
          pendingAnswer = null;
        }
      });
      win.ready = new Promise((r) => {
        const onReady = (e) => {
          if (!win.isDestroyed() && e.sender === win.webContents) {
            ipcMain.removeListener('consent:ready', onReady);
            r();
          }
        };
        ipcMain.on('consent:ready', onReady);
      });
    } else {
      consentWin.setBounds({ ...pos, ...size });
    }
    return consentWin;
  }

  ipcMain.on('consent:answer', (e, yes) => {
    if (!consentWin || e.sender !== consentWin.webContents || !pendingAnswer) return;
    const done = pendingAnswer;
    pendingAnswer = null;
    done(!!yes);
  });
  ipcMain.on('host:disconnect-request', (e) => {
    if (consentWin && e.sender === consentWin.webContents) onDisconnectRequest();
  });

  async function show(mode, info) {
    const win = consentWindow(mode);
    await win.ready;
    if (win.isDestroyed()) return;
    win.webContents.send('consent:show', { mode, ...info, dark: nativeTheme.shouldUseDarkColors, seconds: 60 });
    if (mode === 'ask') {
      win.show();
      win.focus();
      win.flashFrame(true);
    } else {
      win.showInactive();
    }
  }

  return {
    askConsent(info) {
      return new Promise((resolve) => {
        if (pendingAnswer) pendingAnswer(false);
        pendingAnswer = resolve;
        show('ask', info);
      });
    },
    closeConsent() {
      pendingAnswer = null;
      if (consentWin && !consentWin.isDestroyed()) consentWin.destroy();
    },
    showActive(info) {
      show('active', info);
    },
    hideActive() {
      if (consentWin && !consentWin.isDestroyed()) consentWin.destroy();
    },

    // Opens the hidden window that captures the primary screen and talks WebRTC.
    openCapture({ quality, iceServers, relayOnly }) {
      const cap = new EventEmitter();
      const display = screen.getPrimaryDisplay();
      cap.target = physicalRect(display);
      const win = new BrowserWindow({
        show: false,
        width: 320,
        height: 200,
        skipTaskbar: true,
        webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
      });
      const wc = win.webContents;
      const mine = (e) => !win.isDestroyed() && e.sender === wc;
      const handlers = {
        'host:signal': (e, d) => mine(e) && cap.emit('signal', d),
        'host:input': (e, d) => mine(e) && cap.emit('input', d),
        'host:state': (e, d) => mine(e) && cap.emit('state', d),
        'host:error': (e, d) => mine(e) && cap.emit('error', String(d)),
        'host:ready': async (e) => {
          if (!mine(e)) return;
          try {
            const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
            const src = sources.find((s) => String(s.display_id) === String(display.id)) || sources[0];
            if (!src) throw new Error('No screen to share.');
            if (!win.isDestroyed()) wc.send('host:start', { sourceId: src.id, width: cap.target.width, height: cap.target.height, quality, iceServers: iceServers || [], relayOnly: !!relayOnly });
          } catch (err) {
            cap.emit('error', `Could not share the screen: ${err.message}`);
          }
        },
      };
      for (const [ch, fn] of Object.entries(handlers)) ipcMain.on(ch, fn);
      win.loadFile(PAGE('host.html'));
      cap.signal = (data) => !win.isDestroyed() && wc.send('host:signal', data);
      cap.setQuality = (p) => !win.isDestroyed() && wc.send('host:quality', p);
      cap.close = () => {
        for (const [ch, fn] of Object.entries(handlers)) ipcMain.removeListener(ch, fn);
        if (!win.isDestroyed()) win.destroy();
      };
      return cap;
    },
  };
}

module.exports = { createHostWindows };
