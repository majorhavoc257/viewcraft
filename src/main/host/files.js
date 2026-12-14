'use strict';
// File access on the shared PC for the connected viewer (who can already use the whole PC with mouse and
// keyboard, so this adds no new reach). Used only by the capture window while a session is on.
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');

const CHUNK = 64 * 1024;

class HostFiles {
  constructor({ home = os.homedir() } = {}) {
    this.home = home;
    this.writers = new Map(); // handle -> { fd, path }
    this.seq = 0;
  }

  // Folders in the list are named; "parent" is where Up goes ('' at the top).
  async list(dir) {
    const p = path.resolve(dir || this.home);
    const names = await fsp.readdir(p, { withFileTypes: true });
    const entries = [];
    for (const d of names) {
      if (d.name.startsWith('.') || d.name === 'desktop.ini' || d.name === 'Thumbs.db') continue;
      let st = null;
      try {
        st = await fsp.stat(path.join(p, d.name));
      } catch {
        continue; // locked system files and broken links
      }
      entries.push({ name: d.name, dir: st.isDirectory(), size: st.size, mtime: Math.floor(st.mtimeMs / 1000) });
    }
    entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
    const parent = path.dirname(p);
    return { path: p, parent: parent === p ? '' : parent, sep: path.sep, entries };
  }

  async stat(file) {
    const p = path.resolve(file);
    const st = await fsp.stat(p);
    if (!st.isFile()) throw new Error('Only files can be downloaded.');
    return { path: p, name: path.basename(p), size: st.size };
  }

  async read(file, offset, length = CHUNK) {
    const fh = await fsp.open(path.resolve(file), 'r');
    try {
      const buf = Buffer.alloc(Math.min(length, CHUNK * 4));
      const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
      return buf.subarray(0, bytesRead);
    } finally {
      await fh.close();
    }
  }

  // Uploads go to the folder on show, or the Desktop, with "name (2).ext" when the name is taken.
  async openWrite(dir, name) {
    const base = String(name || 'file').split(/[\\/]/).pop().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+$/, '') || 'file';
    let target = dir ? path.resolve(dir) : path.join(this.home, 'Desktop');
    if (!fs.existsSync(target)) target = this.home;
    const ext = path.extname(base);
    let p = path.join(target, base);
    for (let i = 2; fs.existsSync(p); i++) p = path.join(target, `${base.slice(0, base.length - ext.length)} (${i})${ext}`);
    const fd = await fsp.open(p, 'wx');
    const handle = ++this.seq;
    this.writers.set(handle, { fd, path: p });
    return { handle, path: p };
  }

  async write(handle, data) {
    const w = this.writers.get(handle);
    if (!w) throw new Error('That upload was closed.');
    await w.fd.write(Buffer.from(data));
  }

  async closeWrite(handle, keep = true) {
    const w = this.writers.get(handle);
    if (!w) return null;
    this.writers.delete(handle);
    await w.fd.close();
    if (!keep) await fsp.unlink(w.path).catch(() => {});
    return w.path;
  }

  async closeAll() {
    for (const h of [...this.writers.keys()]) await this.closeWrite(h, false);
  }
}

module.exports = { HostFiles, CHUNK };
