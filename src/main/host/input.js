'use strict';
// Moves the mouse and presses keys on this PC for the person connected to it.
// Windows: user32 SendInput through koffi (no compiler needed). Linux/X11: the XTEST extension (used for tests).
// Coordinates are physical pixels on the virtual desktop.
const { VK, keysymChar, isExtended } = require('./keymap');

// RFB-style button mask bits -> logical buttons.
const LEFT = 1;
const MIDDLE = 2;
const RIGHT = 4;
const WHEEL = { 8: 'up', 16: 'down', 32: 'left', 64: 'right' };

// Turns a stream of (mask, x, y) into moves, button changes and wheel clicks.
class PointerState {
  constructor(sink) {
    this.sink = sink; // { move(x, y), button(which, down), wheel(dir) }
    this.mask = 0;
    this.x = -1;
    this.y = -1;
  }
  update(mask, x, y) {
    if (x !== this.x || y !== this.y) {
      this.sink.move(x, y);
      this.x = x;
      this.y = y;
    }
    for (const [bit, name] of [[LEFT, 'left'], [MIDDLE, 'middle'], [RIGHT, 'right']]) {
      if ((mask & bit) !== (this.mask & bit)) this.sink.button(name, !!(mask & bit));
    }
    for (const bit of [8, 16, 32, 64]) {
      if (mask & bit && !(this.mask & bit)) this.sink.wheel(WHEEL[bit]);
    }
    this.mask = mask;
  }
  release() {
    if (this.mask & 7) this.update(0, this.x, this.y);
    this.mask = 0;
  }
}

// The Win32 INPUT structure (40 bytes on 64-bit Windows). Defined once per process.
let winTypes = null;
function windowsTypes() {
  if (winTypes) return winTypes;
  const koffi = require('koffi');
  // LONG is 32-bit on Windows whatever the platform, so int32 rather than 'long'.
  const MOUSEINPUT = koffi.struct('MOUSEINPUT', { dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  const KEYBDINPUT = koffi.struct('KEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
  const HARDWAREINPUT = koffi.struct('HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
  const INPUT_U = koffi.union('INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT });
  const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_U });
  winTypes = { koffi, INPUT, size: koffi.sizeof(INPUT) };
  return winTypes;
}

function windowsInjector() {
  const { koffi, size } = windowsTypes();
  const user32 = koffi.load('user32.dll');
  const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)');
  const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int nIndex)');
  const VkKeyScanW = user32.func('int16 __stdcall VkKeyScanW(uint16 ch)');
  const MapVirtualKeyW = user32.func('uint32 __stdcall MapVirtualKeyW(uint32 uCode, uint32 uMapType)');

  const send = (input) => SendInput(1, input, size);
  const mouse = (mi) => send({ type: 0, u: { mi: { dx: 0, dy: 0, mouseData: 0, time: 0, dwExtraInfo: 0, ...mi } } });
  const kbd = (ki) => send({ type: 1, u: { ki: { wVk: 0, wScan: 0, time: 0, dwExtraInfo: 0, ...ki } } });

  const MOVE = 0x0001;
  const ABSOLUTE = 0x8000;
  const VIRTUALDESK = 0x4000;
  const BTN = { left: [0x0002, 0x0004], right: [0x0008, 0x0010], middle: [0x0020, 0x0040] };
  const KEYUP = 0x0002;
  const EXTENDEDKEY = 0x0001;
  const UNICODE = 0x0004;

  const pointer = new PointerState({
    move(x, y) {
      const vx = GetSystemMetrics(76);
      const vy = GetSystemMetrics(77);
      const vw = Math.max(1, GetSystemMetrics(78) - 1);
      const vh = Math.max(1, GetSystemMetrics(79) - 1);
      mouse({ dx: Math.round(((x - vx) * 65535) / vw), dy: Math.round(((y - vy) * 65535) / vh), dwFlags: MOVE | ABSOLUTE | VIRTUALDESK });
    },
    button(which, down) {
      mouse({ dwFlags: BTN[which][down ? 0 : 1] });
    },
    wheel(dir) {
      const vertical = dir === 'up' || dir === 'down';
      const amount = dir === 'up' || dir === 'right' ? 120 : -120;
      mouse({ mouseData: amount >>> 0, dwFlags: vertical ? 0x0800 : 0x01000 });
    },
  });
  const typed = new Map(); // keysym -> how it was pressed, so the release matches

  return {
    kind: 'windows',
    pointer: (mask, x, y) => pointer.update(mask, x, y),
    key(down, keysym) {
      let how = down ? null : typed.get(keysym);
      if (!how) {
        let vk = VK[keysym];
        if (!vk) {
          const ch = keysymChar(keysym);
          if (!ch) return;
          const r = ch.length === 1 ? VkKeyScanW(ch.charCodeAt(0)) : -1;
          if (r !== -1 && (r & 0xff) !== 0xff) vk = r & 0xff;
          else how = { unicode: ch };
        }
        if (!how) how = { vk, ext: isExtended(keysym, vk) };
      }
      if (down) typed.set(keysym, how);
      else typed.delete(keysym);
      if (how.unicode) {
        for (const unit of how.unicode.split('')) kbd({ wScan: unit.charCodeAt(0), dwFlags: UNICODE | (down ? 0 : KEYUP) });
        return;
      }
      const scan = MapVirtualKeyW(how.vk, 0);
      kbd({ wVk: how.vk, wScan: scan, dwFlags: (how.ext ? EXTENDEDKEY : 0) | (down ? 0 : KEYUP) });
    },
    releaseAll() {
      pointer.release();
      for (const k of [...typed.keys()]) this.key(false, k);
    },
    close() {},
  };
}

function x11Injector() {
  const koffi = require('koffi');
  const X11 = koffi.load('libX11.so.6');
  const Xtst = koffi.load('libXtst.so.6');
  const XOpenDisplay = X11.func('void *XOpenDisplay(const char *name)');
  const XCloseDisplay = X11.func('int XCloseDisplay(void *dpy)');
  const XFlush = X11.func('int XFlush(void *dpy)');
  const XKeysymToKeycode = X11.func('uint8 XKeysymToKeycode(void *dpy, unsigned long keysym)');
  const FakeMotion = Xtst.func('int XTestFakeMotionEvent(void *dpy, int screen, int x, int y, unsigned long delay)');
  const FakeButton = Xtst.func('int XTestFakeButtonEvent(void *dpy, unsigned int button, int is_press, unsigned long delay)');
  const FakeKey = Xtst.func('int XTestFakeKeyEvent(void *dpy, unsigned int keycode, int is_press, unsigned long delay)');
  const dpy = XOpenDisplay(null);
  if (!dpy) throw new Error('Cannot open the X display.');
  const BUTTON = { left: 1, middle: 2, right: 3 };
  const WHEELBTN = { up: 4, down: 5, left: 6, right: 7 };
  const pointer = new PointerState({
    move: (x, y) => FakeMotion(dpy, -1, Math.round(x), Math.round(y), 0),
    button: (which, down) => FakeButton(dpy, BUTTON[which], down ? 1 : 0, 0),
    wheel(dir) {
      FakeButton(dpy, WHEELBTN[dir], 1, 0);
      FakeButton(dpy, WHEELBTN[dir], 0, 0);
    },
  });
  const held = new Set();
  return {
    kind: 'x11',
    pointer(mask, x, y) {
      pointer.update(mask, x, y);
      XFlush(dpy);
    },
    key(down, keysym) {
      const code = XKeysymToKeycode(dpy, keysym);
      if (!code) return;
      if (down) held.add(keysym);
      else held.delete(keysym);
      FakeKey(dpy, code, down ? 1 : 0, 0);
      XFlush(dpy);
    },
    releaseAll() {
      pointer.release();
      for (const k of [...held]) this.key(false, k);
      XFlush(dpy);
    },
    close() {
      XCloseDisplay(dpy);
    },
  };
}

// Returns an injector, or a stub that does nothing (with the reason) when this platform can't inject.
function createInjector(platform = process.platform) {
  try {
    if (platform === 'win32') return windowsInjector();
    if (platform === 'linux' && process.env.DISPLAY) return x11Injector();
  } catch (e) {
    return stub(`Can't control this PC: ${e.message}`);
  }
  return stub('Mouse and keyboard control is only available on Windows for now.');
}

function stub(reason) {
  return { kind: 'none', reason, pointer() {}, key() {}, releaseAll() {}, close() {} };
}

module.exports = { createInjector, PointerState, windowsTypes };
