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
      .map(({ secret, certFingerprint, ...c }) => ({ ...c, hasPassword: !!secret }));
  }

  find(id) {
    return this.all().find((c) => c.id === id) || null;
  }

  findByAddress(address) {
    const key = normalise(address);
    return this.all().find((c) => normalise(c.address) === key) || null;
  }

  save(list) {
    this.store.set({ connections: list });
  }

  // Called after a successful connection.
  async remember({ address, name, username, password, rememberPassword, certFingerprint }) {
    const list = this.all();
    let c = list.find((x) => normalise(x.address) === normalise(address));
    if (!c) {
      c = { id: crypto.randomUUID(), address, name: '', username: '', scale: 'fit', created: Date.now() };
      list.push(c);
    }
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
    for (const k of ['name', 'address', 'username', 'scale', 'quality', 'viewOnly']) if (patch[k] !== undefined) c[k] = String(patch[k]).trim();
    if (patch.forgetPassword) delete c.secret;
    this.save(list);
    return this.list();
  }

  remove(id) {
    this.save(this.all().filter((c) => c.id !== id));
    return this.list();
  }

  // Saved login for an address, or null.
  async credentials(address) {
    const c = this.findByAddress(address);
    if (!c || !c.secret) return null;
    try {
      return { username: c.username || '', password: await this.vault.decrypt(c.secret) };
    } catch {
      return null; // encrypted under another Windows account, or damaged
    }
  }

  forgetPassword(address) {
    const list = this.all();
    const c = list.find((x) => normalise(x.address) === normalise(address));
    if (c && c.secret) {
      delete c.secret;
      this.save(list);
    }
  }
}

function normalise(address) {
  return String(address || '').trim().toLowerCase();
}

module.exports = { Connections };
