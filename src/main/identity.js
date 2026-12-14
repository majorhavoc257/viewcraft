'use strict';
// This install's own key pair (Ed25519). The public key identifies the PC to others; the private key signs
// connection setup so nobody in between can swap it. Stored in settings, the private key encrypted with
// Windows DPAPI (Electron safeStorage) when available.
const crypto = require('crypto');
const os = require('os');

function exportPublic(key) {
  return key.export({ format: 'der', type: 'spki' }).toString('base64');
}

// Short, readable form of a public key for people to compare: "3F9A-12C4-77B0-E1D2".
function fingerprint(publicKeyB64) {
  const h = crypto.createHash('sha256').update(Buffer.from(publicKeyB64, 'base64')).digest('hex').toUpperCase();
  return h.slice(0, 16).match(/.{4}/g).join('-');
}

function verify(publicKeyB64, text, sigB64) {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(String(publicKeyB64), 'base64'), format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return crypto.verify(null, Buffer.from(String(text)), key, Buffer.from(String(sigB64 || ''), 'base64'));
  } catch {
    return false;
  }
}

class Identity {
  // store: Settings; vault: { available(), encrypt(str), decrypt(str) } (promises)
  constructor(store, vault) {
    this.store = store;
    this.vault = vault;
    this.privateKey = null;
    this.publicKey = '';
  }

  async load() {
    const saved = this.store.get('identity');
    if (saved && saved.publicKey) {
      try {
        const der = saved.encrypted ? await this.vault.decrypt(saved.privateKey) : saved.privateKey;
        this.privateKey = crypto.createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' });
        this.publicKey = saved.publicKey;
        return this;
      } catch {
        /* unreadable (another Windows user, restored backup): make a new one */
      }
    }
    const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
    this.privateKey = privateKey;
    this.publicKey = exportPublic(publicKey);
    const der = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const encrypted = !!(await Promise.resolve(this.vault.available()).catch(() => false));
    this.store.set({ identity: { publicKey: this.publicKey, privateKey: encrypted ? await this.vault.encrypt(der) : der, encrypted, created: Date.now() } });
    return this;
  }

  get name() {
    return this.store.get('deviceName') || os.hostname();
  }

  get fingerprint() {
    return fingerprint(this.publicKey);
  }

  sign(text) {
    return crypto.sign(null, Buffer.from(String(text)), this.privateKey).toString('base64');
  }
}

module.exports = { Identity, fingerprint, verify };
