'use strict';
// Open remote sessions, one per tab, whatever their kind (see ./session/). The renderer names each with a
// session id (sid). Protocol details live in the session classes; this file routes IPC to them.
const fs = require('fs');
const path = require('path');
const { sessionClass } = require('./session');

class Sessions {
  // ctx: { send(channel, payload), handle(channel, fn), on(channel, fn) (one-way messages), connections, settings,
  //        setTitle(text), isFocused(), clipboard: { readText(), writeText(text) },
  //        downloads() -> folder, pickFiles() -> paths or null, createClient? (tests) }
  constructor(ctx) {
    this.ctx = ctx;
    this.map = new Map(); // sid -> { session, address, statsTimer, lastBytes, ... }
    this.pending = new Map(); // question id -> { resolve, reject }
    this.seq = 0;
    this.loginCache = new Map(); // address -> last login that worked, in memory only (for reconnects)
    this.active = null; // sid of the tab in front
    this.lastClip = null;
    this.clipTimer = setInterval(() => ctx.isFocused() && this.syncClipboard(), 800);
    if (this.clipTimer.unref) this.clipTimer.unref();
    this.register();
  }

  register() {
    const { handle, on } = this.ctx;
    handle('session:connect', (args) => this.connect(args));
    handle('session:disconnect', ({ sid }) => this.end(sid));
    handle('session:activate', ({ sid }) => this.activate(sid));
    handle('session:quality', ({ sid, preset }) => {
      const s = this.map.get(sid);
      if (s) s.session.setQuality(preset);
      if (s && s.connectionId) this.ctx.connections.update(s.connectionId, { quality: preset });
      return preset;
    });
    handle('session:refresh', ({ sid }) => {
      const s = this.map.get(sid);
      if (s) s.session.refresh();
      return true;
    });
    handle('session:credentials-reply', ({ id, cancel, username, password, remember }) => {
      const p = this.pending.get(id);
      if (!p) return false;
      this.pending.delete(id);
      if (cancel) p.reject(Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' }));
      else p.resolve({ username: username || '', password: password || '', remember: !!remember });
      return true;
    });
    handle('session:confirm-reply', ({ id, yes }) => {
      const p = this.pending.get(id);
      if (!p) return false;
      this.pending.delete(id);
      p.resolve(!!yes);
      return true;
    });
    // ---- Files over SFTP (VNC computers reached through SSH) ----
    const sftpFor = async (sid) => {
      const s = this.map.get(sid);
      if (!s) throw new Error('Not connected.');
      return s.session.files();
    };
    const call = (sftp, fn, ...args) => new Promise((resolve, reject) => sftp[fn](...args, (err, v) => (err ? reject(err) : resolve(v))));
    const home = async (sftp) => call(sftp, 'realpath', '.');
    handle('files:list', async ({ sid, path: p }) => {
      const sftp = await sftpFor(sid);
      const dir = p || (await home(sftp));
      const list = await call(sftp, 'readdir', dir);
      const entries = list
        .filter((e) => !e.filename.startsWith('.'))
        .map((e) => ({ name: e.filename, dir: (e.attrs.mode & 0o170000) === 0o040000, size: e.attrs.size, mtime: e.attrs.mtime }))
        .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
      return { path: dir, entries };
    });
    handle('files:download', async ({ sid, path: remote }) => {
      const sftp = await sftpFor(sid);
      const base = path.posix.basename(remote);
      const dl = this.ctx.downloads();
      let local = path.join(dl, base);
      const ext = path.extname(base);
      for (let i = 2; fs.existsSync(local); i++) local = path.join(dl, `${base.slice(0, base.length - ext.length)} (${i})${ext}`);
      await call(sftp, 'fastGet', remote, local);
      return local;
    });
    handle('files:upload', async ({ sid, paths, dir }) => {
      const sftp = await sftpFor(sid);
      let target = dir;
      if (!target) {
        const h = await home(sftp);
        target = (await call(sftp, 'stat', `${h}/Desktop`).then(() => true, () => false)) ? `${h}/Desktop` : h;
      }
      for (const p of paths) {
        if (!fs.statSync(p).isFile()) continue; // folders aren't uploaded
        await call(sftp, 'fastPut', p, `${target.replace(/\/$/, '')}/${path.basename(p)}`);
      }
      return { dir: target };
    });
    handle('files:pick', async () => {
      return this.ctx.pickFiles();
    });

    on('session:pointer', ({ sid, mask, x, y }) => {
      const s = this.map.get(sid);
      if (s) s.session.pointer(mask, x, y);
    });
    on('session:key', ({ sid, down, keysym }) => {
      const s = this.map.get(sid);
      if (s) s.session.key(down, keysym);
    });
    on('session:clip-in', ({ sid, text }) => {
      const s = this.map.get(sid);
      if (s && s.session.clipIn && typeof text === 'string') s.session.clipIn(text);
    });
    // ---- Local files for transfers the renderer runs itself (ViewCraft PCs, over WebRTC) ----
    this.writers = new Map();
    this.writerSeq = 0;
    handle('local:write-open', async ({ name }) => {
      const base = String(name || 'file').split(/[\\/]/).pop().replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^\.+$/, '') || 'file';
      const dl = this.ctx.downloads();
      const ext = path.extname(base);
      let p = path.join(dl, base);
      for (let i = 2; fs.existsSync(p); i++) p = path.join(dl, `${base.slice(0, base.length - ext.length)} (${i})${ext}`);
      const fd = await fs.promises.open(p, 'wx');
      const h = ++this.writerSeq;
      this.writers.set(h, { fd, path: p });
      return { handle: h, path: p };
    });
    handle('local:write', async ({ handle: h, data }) => {
      const w = this.writers.get(h);
      if (!w) throw new Error('That download was closed.');
      await w.fd.write(Buffer.from(data));
      return true;
    });
    handle('local:write-close', async ({ handle: h, keep }) => {
      const w = this.writers.get(h);
      if (!w) return null;
      this.writers.delete(h);
      await w.fd.close();
      if (!keep) await fs.promises.unlink(w.path).catch(() => {});
      return w.path;
    });
    handle('local:stat', async ({ path: p }) => {
      const st = await fs.promises.stat(p);
      return { path: p, name: path.basename(p), size: st.size, file: st.isFile() };
    });
    handle('local:read', async ({ path: p, offset, length }) => {
      const fh = await fs.promises.open(p, 'r');
      try {
        const buf = Buffer.alloc(Math.min(Number(length) || 65536, 262144));
        const { bytesRead } = await fh.read(buf, 0, buf.length, Number(offset) || 0);
        return buf.subarray(0, bytesRead);
      } finally {
        await fh.close();
      }
    });
    on('session:rtc', ({ sid, data }) => {
      const s = this.map.get(sid);
      if (s && s.session.rtc) s.session.rtc(data);
    });
  }

  ask(channel, req) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject: channel === 'session:confirm' ? () => resolve(false) : reject });
      this.ctx.send(channel, { id, ...req });
    });
  }


  async connect({ sid, address, kind, authError, reconnect }) {
    const { connections, settings, send } = this.ctx;
    address = String(address || '').trim();
    this.end(sid);
    const Kind = sessionClass(kind || 'vnc');
    const session = new Kind({
      sid,
      address,
      authError,
      reconnect,
      connections,
      ask: (channel, req) => this.ask(channel, req),
      loginCache: this.loginCache,
      identity: this.ctx.identity,
      signaling: this.ctx.signaling,
      createClient: this.ctx.createClient,
    });
    const s = { sid, session, address, lastBytes: 0 };
    this.map.set(sid, s);
    const live = () => this.map.get(sid) === s;
    session.on('update', (ops) => live() && send('session:update', { sid, ops }));
    session.on('cursor', (c) => live() && send('session:cursor', { sid, ...c }));
    session.on('screens', (screens) => live() && send('session:screens', { sid, screens }));
    session.on('bell', () => live() && send('session:bell', { sid }));
    session.on('clipboard', (text) => {
      if (!live()) return;
      this.lastClip = text;
      Promise.resolve(this.ctx.clipboard.writeText(text)).catch(() => {});
    });
    session.on('rtc', (data) => live() && send('session:rtc', { sid, data }));
    session.on('clip-out', (text) => live() && send('session:clip-out', { sid, text }));
    session.on('waiting', (text) => live() && send('session:waiting', { sid, text }));
    session.on('closed', (reason, extra) => {
      if (!live()) return;
      this.cleanup(s);
      send('session:closed', { sid, reason, final: !!(extra && extra.final) });
    });

    try {
      const info = await session.connect();
      if (!live()) {
        session.close();
        throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
      }
      settings.set({ lastHost: address });
      s.connectionId = info.id;
      s.title = info.title;
      s.statsTimer = setInterval(() => this.stats(s), 1000);
      this.activate(sid);
      return { ...info, sid };
    } catch (e) {
      if (live()) this.cleanup(s);
      throw e;
    }
  }

  stats(s) {
    const st = s.session.stats();
    if (!st) return; // the renderer measures this kind itself
    const { bytesIn, rtt } = st;
    const kbps = Math.max(0, Math.round(((bytesIn - s.lastBytes) * 8) / 1000));
    s.lastBytes = bytesIn;
    this.ctx.send('session:stats', { sid: s.sid, kbps, rtt: rtt ?? null });
  }

  activate(sid) {
    this.active = this.map.has(sid) ? sid : null;
    const s = this.map.get(sid);
    this.ctx.setTitle(s ? `${s.title} - ViewCraft` : 'ViewCraft');
    this.lastClip = null; // send the current clipboard to the newly active computer
    this.syncClipboard();
    return true;
  }

  async syncClipboard() {
    const s = this.map.get(this.active);
    if (!s) return;
    const text = await Promise.resolve(this.ctx.clipboard.readText()).catch(() => '');
    if (text === this.lastClip || this.map.get(this.active) !== s) return;
    this.lastClip = text;
    s.session.clipboard(text);
  }

  cleanup(s) {
    clearInterval(s.statsTimer);
    if (this.map.get(s.sid) === s) this.map.delete(s.sid);
    if (this.active === s.sid) this.activate(null);
    s.session.removeAllListeners();
    s.session.close();
  }

  end(sid) {
    const s = this.map.get(sid);
    if (s) this.cleanup(s);
    return true;
  }

  endAll() {
    for (const sid of [...this.map.keys()]) this.end(sid);
  }

  dispose() {
    this.endAll();
    clearInterval(this.clipTimer);
  }
}

module.exports = { Sessions };
