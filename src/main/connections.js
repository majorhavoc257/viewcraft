'use strict';
// Saved computers. Every successful connection is remembered; passwords only when the person
// ticks "Remember password", and then encrypted with Windows' per-user DPAPI (Electron safeStorage).
const crypto = require('crypto');

class Connections {
  // store: { get(key), set(patch) } (the Settings object)
  // vault: { available(), encrypt(str), decrypt(str) }, each returning a promise
  constructor(store, vault) {
    this.store = store;
    this.vault = vault;
  }

  all() {
    return (this.store.get('connections') || []).slice();
  }

  // What the renderer sees: never the password itself.
  list() {
    return this.all()
      .sort((a, b) => (b.lastUsed || 0) - (a.lastUsed || 0))
      .map(({ secret, certFingerprint, sshHostKey, hostKey, ...c }) => ({ ...c, kind: c.kind || 'vnc', hasPassword: !!secret }));
  }

  find(id) {
    return this.all().find((c) => c.id === id) || null;
  }

  // A VNC server and a ViewCraft PC can share an address, so the kind is part of the key.
  findByAddress(address, kind = 'vnc') {
    const key = normalise(address);
    return this.all().find((c) => normalise(c.address) === key && (c.kind || 'vnc') === kind) || null;
  }

  save(list) {
    this.store.set({ connections: list });
  }

  // Adds a computer without connecting (for imports). Returns false if it's already saved.
  add({ address, name, username }) {
    if (!address || this.findByAddress(address)) return false;
    const list = this.all();
    list.push({ id: crypto.randomUUID(), address: String(address).trim(), name: name || '', username: username || '', scale: 'fit', created: Date.now(), lastUsed: 0 });
    this.save(list);
    return true;
  }

  setField(id, key, value) {
    const list = this.all();
    const c = list.find((x) => x.id === id);
    if (!c) return;
    c[key] = value;
    this.save(list);
  }

  // Called after a successful connection.
  async remember({ address, name, username, password, rememberPassword, certFingerprint, kind = 'vnc', hostKey }) {
    const list = this.all();
    let c = list.find((x) => normalise(x.address) === normalise(address) && (x.kind || 'vnc') === kind);
    if (!c) {
      c = { id: crypto.randomUUID(), address, name: '', username: '', scale: 'fit', created: Date.now() };
      if (kind !== 'vnc') c.kind = kind;
      list.push(c);
    }
    if (hostKey) c.hostKey = hostKey;
    if (!c.name && name) c.name = name;
    if (username) c.username = username;
    if (certFingerprint) c.certFingerprint = certFingerprint;
    c.lastUsed = Date.now();
    if (rememberPassword && password !== undefined && (await this.vault.available())) c.secret = await this.vault.encrypt(password);
    this.save(list);
    return c.id;
  }

  update(id, patch) {
    const list = this.all();
    const c = list.find((x) => x.id === id);
    if (!c) throw new Error('That computer is no longer saved.');
    for (const k of ['name', 'address', 'username', 'scale', 'quality', 'screen', 'mac']) if (patch[k] !== undefined) c[k] = String(patch[k]).trim();
    if (patch.viewOnly !== undefined) c.viewOnly = !!patch.viewOnly;
    if (patch.ssh !== undefined && !patch.ssh) delete c.sshHostKey; // turning SSH off forgets its host key
    if (patch.ssh !== undefined) c.ssh = patch.ssh && patch.ssh.host ? sshTarget(patch.ssh) : null;
    if (patch.forgetPassword) delete c.secret;
    this.save(list);
    return this.list();
  }

  remove(id) {
    this.save(this.all().filter((c) => c.id !== id));
    return this.list();
  }

  // Saved login for an address, or null.
  async credentials(address, kind = 'vnc') {
    const c = this.findByAddress(address, kind);
    if (!c || !c.secret) return null;
    try {
      return { username: c.username || '', password: await this.vault.decrypt(c.secret) };
    } catch {
      return null; // encrypted under another Windows account, or damaged
    }
  }

  forgetPassword(address, kind = 'vnc') {
    const list = this.all();
    const c = list.find((x) => normalise(x.address) === normalise(address) && (x.kind || 'vnc') === kind);
    if (c && c.secret) {
      delete c.secret;
      this.save(list);
    }
  }
}

// "host" or "host:port" (port 22 by default).
function sshTarget({ host, port, username }) {
  let h = String(host).trim();
  let p = Number(port) || 22;
  const m = h.match(/^([^:]+):(\d+)$/);
  if (m) {
    h = m[1];
    p = Number(m[2]);
  }
  return { host: h, port: p, username: String(username || '').trim() };
}

function normalise(address) {
  return String(address || '').trim().toLowerCase();
}

module.exports = { Connections };
