'use strict';
// The Electron side of "Share this PC": the consent prompt window and the hidden capture window.
const path = require('path');
const { EventEmitter } = require('events');
const { BrowserWindow, ipcMain, desktopCapturer, screen, nativeTheme } = require('electron');
const { HostFiles } = require('./files');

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
  const fsFor = new Map(); // capture window webContents id -> file operations
  ipcMain.handle('host:fs', async (e, a) => {
    const fn = fsFor.get(e.sender.id);
    if (!fn) throw new Error('Not allowed.');
    return fn(a || {});
  });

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
      // Monitors, primary first; the viewer can switch between them.
      const primary = screen.getPrimaryDisplay();
      const displays = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)];
      let display = primary;
      cap.target = physicalRect(display);
      const files = new HostFiles();
      const screensList = () => displays.map((d, i) => ({ index: i, w: physicalRect(d).width, h: physicalRect(d).height, primary: d.id === primary.id, label: d.label || '' }));
      const sourceFor = async (d) => {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const src = sources.find((s) => String(s.display_id) === String(d.id)) || (d.id === primary.id ? sources[0] : null);
        if (!src) throw new Error('No screen to share.');
        return src;
      };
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
            const src = await sourceFor(display);
            if (!win.isDestroyed()) wc.send('host:start', { sourceId: src.id, width: cap.target.width, height: cap.target.height, quality, iceServers: iceServers || [], relayOnly: !!relayOnly, screens: screensList(), current: 0 });
          } catch (err) {
            cap.emit('error', `Could not share the screen: ${err.message}`);
          }
        },
      };
      for (const [ch, fn] of Object.entries(handlers)) ipcMain.on(ch, fn);
      // Files for the viewer, through the capture window's "files" data channel.
      const fsOps = {
        list: (a) => files.list(a.path),
        stat: (a) => files.stat(a.path),
        read: (a) => files.read(a.path, a.offset, a.length),
        open: (a) => files.openWrite(a.dir, a.name),
        write: (a) => files.write(a.handle, a.data),
        close: (a) => files.closeWrite(a.handle, a.keep !== false),
      };
      fsFor.set(wc.id, (a) => {
        const fn = fsOps[a.op];
        if (!fn) throw new Error('Unknown file operation.');
        return fn(a);
      });
      win.loadFile(PAGE('host.html'));
      cap.signal = (data) => !win.isDestroyed() && wc.send('host:signal', data);
      cap.setQuality = (p) => !win.isDestroyed() && wc.send('host:quality', p);
      cap.send = (msg) => !win.isDestroyed() && wc.send('host:send', msg); // to the viewer on the input channel
      cap.setAudio = (on) => !win.isDestroyed() && wc.send('host:audio', !!on);
      cap.switchScreen = async (index) => {
        const d = displays[index];
        if (!d || d === display) return;
        try {
          const src = await sourceFor(d);
          display = d;
          cap.target = physicalRect(d);
          if (!win.isDestroyed()) wc.send('host:switch', { sourceId: src.id, width: cap.target.width, height: cap.target.height, current: index });
        } catch (err) {
          cap.send({ t: 'notice', text: `Could not switch monitors: ${err.message}` });
        }
      };
      const wcId = wc.id;
      cap.close = () => {
        for (const [ch, fn] of Object.entries(handlers)) ipcMain.removeListener(ch, fn);
        fsFor.delete(wcId);
        files.closeAll().catch(() => {});
        if (!win.isDestroyed()) win.destroy();
      };
      return cap;
    },
  };
}

module.exports = { createHostWindows };
