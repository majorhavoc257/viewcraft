'use strict';
// Maps browser keyboard events to X11 keysyms, which is what VNC sends for every key.
(function () {
  const BY_CODE = {
    Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, NumpadEnter: 0xff8d, Escape: 0xff1b, Delete: 0xffff,
    Home: 0xff50, ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54,
    PageUp: 0xff55, PageDown: 0xff56, End: 0xff57, Insert: 0xff63, Pause: 0xff13, ScrollLock: 0xff14,
    PrintScreen: 0xff61, ContextMenu: 0xff67, NumLock: 0xff7f, CapsLock: 0xffe5,
    ShiftLeft: 0xffe1, ShiftRight: 0xffe2, ControlLeft: 0xffe3, ControlRight: 0xffe4,
    AltLeft: 0xffe9, AltRight: 0xffea, MetaLeft: 0xffeb, MetaRight: 0xffec,
  };
  for (let i = 1; i <= 24; i++) BY_CODE['F' + i] = 0xffbd + i;

  // Keypad keys when Num Lock is off send navigation keys; the browser's `key` tells us which.
  const BY_KEY = {
    Backspace: 0xff08, Tab: 0xff09, Enter: 0xff0d, Escape: 0xff1b, Delete: 0xffff, Home: 0xff50,
    ArrowLeft: 0xff51, ArrowUp: 0xff52, ArrowRight: 0xff53, ArrowDown: 0xff54, PageUp: 0xff55,
    PageDown: 0xff56, End: 0xff57, Insert: 0xff63, Clear: 0xff0b, AltGraph: 0xfe03,
  };

  const KEYPAD = {
    Numpad0: 0xffb0, Numpad1: 0xffb1, Numpad2: 0xffb2, Numpad3: 0xffb3, Numpad4: 0xffb4,
    Numpad5: 0xffb5, Numpad6: 0xffb6, Numpad7: 0xffb7, Numpad8: 0xffb8, Numpad9: 0xffb9,
    NumpadMultiply: 0xffaa, NumpadAdd: 0xffab, NumpadSubtract: 0xffad, NumpadDecimal: 0xffae, NumpadDivide: 0xffaf,
  };

  function keysymFor(e) {
    if (e.key === 'AltGraph') return 0xfe03;
    if (BY_CODE[e.code]) return BY_CODE[e.code];
    if (KEYPAD[e.code] && e.key.length === 1) return KEYPAD[e.code];
    if (BY_KEY[e.key]) return BY_KEY[e.key];
    if (e.key && [...e.key].length === 1) {
      const cp = e.key.codePointAt(0);
      if (cp >= 0x20 && cp <= 0xff) return cp;
      return 0x01000000 | cp; // Unicode keysym
    }
    return 0; // dead keys and unknown keys are skipped
  }

  window.keysymFor = keysymFor;
  window.KEYSYM = { CONTROL_L: 0xffe3, ALT_L: 0xffe9, DELETE: 0xffff };
})();
