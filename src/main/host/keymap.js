'use strict';
// X11 keysyms (what ViewCraft sends for every key, as in VNC) to Windows virtual-key codes.
// Printable characters not listed here are looked up with VkKeyScanW on the host's own layout,
// and typed as Unicode when the layout has no key for them.

const VK = {
  0xff08: 0x08, // BackSpace
  0xff09: 0x09, // Tab
  0xff0b: 0x0c, // Clear
  0xff0d: 0x0d, // Return
  0xff13: 0x13, // Pause
  0xff14: 0x91, // Scroll_Lock
  0xff1b: 0x1b, // Escape
  0xff50: 0x24, // Home
  0xff51: 0x25, // Left
  0xff52: 0x26, // Up
  0xff53: 0x27, // Right
  0xff54: 0x28, // Down
  0xff55: 0x21, // Page_Up
  0xff56: 0x22, // Page_Down
  0xff57: 0x23, // End
  0xff61: 0x2c, // Print
  0xff63: 0x2d, // Insert
  0xff67: 0x5d, // Menu
  0xff7f: 0x90, // Num_Lock
  0xff8d: 0x0d, // KP_Enter
  0xffaa: 0x6a, // KP_Multiply
  0xffab: 0x6b, // KP_Add
  0xffad: 0x6d, // KP_Subtract
  0xffae: 0x6e, // KP_Decimal
  0xffaf: 0x6f, // KP_Divide
  0xffe1: 0xa0, // Shift_L
  0xffe2: 0xa1, // Shift_R
  0xffe3: 0xa2, // Control_L
  0xffe4: 0xa3, // Control_R
  0xffe5: 0x14, // Caps_Lock
  0xffe7: 0x5b, // Meta_L -> Windows key
  0xffe8: 0x5c, // Meta_R
  0xffe9: 0xa4, // Alt_L
  0xffea: 0xa5, // Alt_R
  0xffeb: 0x5b, // Super_L
  0xffec: 0x5c, // Super_R
  0xfe03: 0xa5, // ISO_Level3_Shift (AltGr)
  0xffff: 0x2e, // Delete
};
for (let i = 0; i <= 9; i++) VK[0xffb0 + i] = 0x60 + i; // KP_0..KP_9
for (let i = 1; i <= 24; i++) VK[0xffbd + i] = 0x6f + i; // F1..F24

// Keys that need KEYEVENTF_EXTENDEDKEY so Windows doesn't read them as their keypad twins.
const EXTENDED = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2c, 0x2d, 0x2e, 0x5b, 0x5c, 0x5d, 0x6f, 0x90, 0xa3, 0xa5]);

// The character a keysym types, or '' when it isn't a character key.
function keysymChar(keysym) {
  if ((keysym >= 0x20 && keysym <= 0x7e) || (keysym >= 0xa0 && keysym <= 0xff)) return String.fromCodePoint(keysym);
  if (keysym >= 0x01000100 && keysym <= 0x0110ffff) return String.fromCodePoint(keysym - 0x01000000);
  return '';
}

// Number pad keys sent as KP_Enter must carry the extended flag; plain Return must not.
function isExtended(keysym, vk) {
  if (keysym === 0xff8d) return true;
  return EXTENDED.has(vk);
}

module.exports = { VK, keysymChar, isExtended };
