'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  theme: 'system', // system | light | dark
  lastHost: '',
  connections: [], // see connections.js
  bounds: null, // last window size and position
  shortcuts: [], // [{ label, keys: [keysym] }] for the keys menu
  share: false, // "Share this PC" on the home network
  deviceName: '', // how this PC introduces itself (empty = the computer name)
  unattended: null, // { salt, key }: unattended access password (scrypt key), main process only
};

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.data = { ...DEFAULTS };
    try {
      Object.assign(this.data, JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      /* first run */
    }
  }
  get(key) {
    return key ? this.data[key] : { ...this.data };
  }
  set(patch) {
    Object.assign(this.data, patch);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } catch {
      /* ignore write errors */
    }
    return this.get();
  }
}

module.exports = { Settings, DEFAULTS };
