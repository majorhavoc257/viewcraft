'use strict';
// What every kind of remote session offers the session manager (src/main/sessions.js).
// One instance per tab. Today: VNC (./vnc.js). Next: Remote ID over WebRTC.
//
//   await connect()            -> info for the renderer: { title, width, height, view, ... } (throws on failure)
//   pointer(mask, x, y)        mouse buttons as an RFB-style bit mask, in remote screen pixels
//   key(down, keysym)          X11 keysym
//   clipboard(text)            send local clipboard text to the remote computer
//   setQuality(preset)         'best' | 'balanced' | 'fastest'
//   refresh()                  ask for a full picture again
//   stats()                    -> { bytesIn, rtt } (rtt in ms or null); called once a second
//   files()                    -> Promise<SFTP-like object>, or throws when this kind has no file transfer
//   close()                    hang up; must not emit 'closed' afterwards
//
// Events: 'update' (ops), 'cursor' (shape), 'screens' (list), 'bell', 'clipboard' (text), 'closed' (reason).
// Sessions whose picture arrives as video in the renderer (WebRTC) report view: 'video' and never emit 'update'.
const { EventEmitter } = require('events');

class RemoteSession extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.title = '';
  }

  static get kind() {
    return 'base';
  }

  async connect() {
    throw new Error('Not implemented.');
  }

  pointer() {}
  key() {}
  clipboard() {}
  setQuality() {}
  refresh() {}

  stats() {
    return { bytesIn: 0, rtt: null };
  }

  async files() {
    throw new Error('File transfer is not available for this computer.');
  }

  close() {}
}

module.exports = { RemoteSession };
