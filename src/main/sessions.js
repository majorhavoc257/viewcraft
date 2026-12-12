'use strict';
// Open VNC connections, one per tab. The renderer names each with a session id (sid).
const fs = require('fs');
const path = require('path');
const { ipcMain, clipboard, app, dialog, shell } = require('electron');
const { Tunnel } = require('./ssh');
const { uniquePath } = require('./extras');
const { parseAddress } = require('./address');
const { RfbClient } = require('./vnc/client');

class Sessions {
  // ctx: { send(channel, payload), handle(channel, fn), connections, settings, setTitle(text), isFocused(),
  //        tunnel(connection) -> Promise<stream factory or null> }
  constructor(ctx) {
    this.ctx = ctx;
    this.map = new Map(); // sid -> { client, address, statsTimer, lastBytes, ... }
    this.pending = new Map(); // question id -> { resolve, reject }
    this.seq = 0;
    this.loginCache = new Map(); // address -> last login that worked, in memory only (for reconnects)
    this.active = null; // sid of the tab in front
    this.lastClip = null;
    this.clipTimer = setInterval(() => ctx.isFocused() && this.syncClipboard(), 800);
    this.register();
  }

  register() {
    const { handle } = this.ctx;
    handle('vnc:connect', (args) => this.connect(args));
    handle('vnc:disconnect', ({ sid }) => this.end(sid));
    handle('vnc:activate', ({ sid }) => this.activate(sid));
    handle('vnc:quality', ({ sid, preset }) => {
      const s = this.map.get(sid);
      if (s) s.client.setQuality(preset);
      if (s && s.connectionId) this.ctx.connections.update(s.connectionId, { quality: preset });
      return preset;
    });
    handle('vnc:refresh', ({ sid }) => {
      const s = this.map.get(sid);
      if (s) s.client.requestUpdate(false);
      return true;
    });
    handle('vnc:credentials-reply', ({ id, cancel, username, password, remember }) => {
      const p = this.pending.get(id);
      if (!p) return false;
      this.pending.delete(id);
      if (cancel) p.reject(Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' }));
      else p.resolve({ username: username || '', password: password || '', remember: !!remember });
      return true;
    });
    handle('vnc:confirm-reply', ({ id, yes }) => {
      const p = this.pending.get(id);
      if (!p) return false;
      this.pending.delete(id);
      p.resolve(!!yes);
      return true;
    });
    // ---- Files over SFTP, for computers reached through SSH ----
    const sftpFor = async (sid) => {
      const s = this.map.get(sid);
      if (!s || !s.tunnel) throw new Error('File transfer needs the computer to be set up to connect through SSH. Edit it on the home screen.');
      return s.tunnel.sftp();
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
      const dl = app.getPath('downloads');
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
      const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
      return r.canceled ? null : r.filePaths;
    });

    ipcMain.on('vnc:pointer', (_e, { sid, mask, x, y }) => {
      const s = this.map.get(sid);
      if (s) s.client.pointer(mask, x, y);
    });
    ipcMain.on('vnc:key', (_e, { sid, down, keysym }) => {
      const s = this.map.get(sid);
      if (s) s.client.key(down, keysym);
    });
  }

  ask(channel, req) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject: channel === 'vnc:confirm' ? () => resolve(false) : reject });
      this.ctx.send(channel, { id, ...req });
    });
  }

  async connect({ sid, address, authError, reconnect }) {
    const { connections, settings, send } = this.ctx;
    address = String(address || '').trim();
    const { host, port } = parseAddress(address);
    this.end(sid);
    const saved0 = connections.findByAddress(address) || {};

    // Saved password first (once); reconnects reuse the login that just worked; otherwise ask.
    let used = null;
    const getCredentials = async (req) => {
      if (!used && reconnect && this.loginCache.has(address)) {
        used = { ...this.loginCache.get(address) };
        return used;
      }
      const saved = !used && !authError ? await connections.credentials(address) : null;
      used = saved ? { ...saved, fromSaved: true } : await this.ask('vnc:credentials', { sid, ...req, error: authError || '' });
      return used;
    };
    // Encrypted servers: remember the certificate or key the first time, warn if it changes.
    const checkCertificate = async (fingerprint) => {
      const known = (connections.findByAddress(address) || {}).certFingerprint;
      if (!known || known === fingerprint) return true;
      return this.ask('vnc:confirm', {
        sid,
        title: "This computer's identity changed",
        message: `${host} is showing a different security key than last time. That's expected if its VNC server was reinstalled, but it can also mean someone is intercepting the connection. Only continue if you know why it changed.`,
        yes: 'Connect anyway',
        no: 'Cancel',
        danger: true,
      });
    };

    // Through SSH when the computer is set up for it.
    let tunnel = null;
    if (saved0.ssh && saved0.ssh.host) {
      tunnel = new Tunnel(saved0, { host, port }, (req) => this.ask('vnc:credentials', { sid, ...req }), (fp) => connections.setField(saved0.id, 'sshHostKey', fp));
    }
    const connectStream = tunnel ? () => tunnel.stream() : null;
    const client = new RfbClient({ host, port, getCredentials, checkCertificate, quality: saved0.quality || 'balanced', connectStream });
    const s = { sid, client, address, lastBytes: 0, tunnel };
    this.map.set(sid, s);
    const live = () => this.map.get(sid) === s;
    client.on('update', (ops) => live() && send('vnc:update', { sid, ops }));
    client.on('cursor', (c) => live() && send('vnc:cursor', { sid, ...c }));
    client.on('screens', (screens) => live() && send('vnc:screens', { sid, screens }));
    client.on('bell', () => live() && send('vnc:bell', { sid }));
    client.on('rtt', (ms) => {
      s.rtt = ms;
    });
    client.on('clipboard', (text) => {
      if (!live()) return;
      this.lastClip = text;
      clipboard.writeText(text).catch(() => {});
    });
    client.on('closed', (reason) => {
      if (!live()) return;
      this.cleanup(s);
      send('vnc:closed', { sid, reason });
    });

    try {
      const info = await client.connect();
      if (!live()) {
        client.close();
        throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
      }
      settings.set({ lastHost: address });
      const id = await connections.remember({
        address,
        name: info.name,
        username: used && used.username,
        password: used && used.password,
        rememberPassword: !!(used && used.remember),
        certFingerprint: info.certFingerprint,
      });
      if (used) this.loginCache.set(address, { username: used.username, password: used.password });
      const saved = connections.find(id);
      s.connectionId = id;
      s.title = saved.name || info.name || host;
      s.statsTimer = setInterval(() => this.stats(s), 1000);
      this.activate(sid);
      const { certFingerprint, ...pub } = info;
      return {
        ...pub,
        sid,
        host,
        port,
        address,
        id,
        title: s.title,
        scale: saved.scale || 'fit',
        quality: saved.quality || 'balanced',
        viewOnly: !!saved.viewOnly,
        screen: saved.screen || 'all',
        ssh: !!tunnel,
      };
    } catch (e) {
      if (live()) this.cleanup(s);
      if (e.code === 'AUTH_FAILED' && used && used.fromSaved) {
        connections.forgetPassword(address);
        e.message = "The saved password didn't work. Type it again.";
      }
      throw e;
    }
  }

  stats(s) {
    const bytes = s.client.bytesIn();
    const kbps = Math.max(0, Math.round(((bytes - s.lastBytes) * 8) / 1000));
    s.lastBytes = bytes;
    s.tick = (s.tick || 0) + 1;
    if (s.tick % 2 === 0) s.client.ping();
    this.ctx.send('vnc:stats', { sid: s.sid, kbps, rtt: s.client.fenceSupported ? s.rtt ?? null : null });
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
    const text = await clipboard.readText().catch(() => '');
    if (text === this.lastClip || this.map.get(this.active) !== s) return;
    this.lastClip = text;
    s.client.clipboard(text);
  }

  cleanup(s) {
    clearInterval(s.statsTimer);
    if (s.tunnel) s.tunnel.close();
    if (this.map.get(s.sid) === s) this.map.delete(s.sid);
    if (this.active === s.sid) this.activate(null);
  }

  end(sid) {
    const s = this.map.get(sid);
    if (!s) return true;
    this.cleanup(s);
    s.client.removeAllListeners();
    s.client.close();
    return true;
  }

  endAll() {
    for (const sid of [...this.map.keys()]) this.end(sid);
  }
}

module.exports = { Sessions };
