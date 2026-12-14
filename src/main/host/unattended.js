'use strict';
// Unattended access: a password that lets a viewer in without someone at this PC clicking Allow.
// The password never travels: this PC keeps only a scrypt key, sends its salt with each challenge, and the
// viewer answers with an HMAC of that key over this connection's nonce and the viewer's public key.
const crypto = require('crypto');

const TAG = 'viewcraft-unattended-v1';
const SCRYPT = { N: 16384, r: 8, p: 1 };
const MIN_LENGTH = 8;
const MAX_FAILS = 5; // wrong passwords within WINDOW lock unattended access for LOCK
const WINDOW = 5 * 60 * 1000;
const LOCK = 5 * 60 * 1000;

function deriveKey(password, salt) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(String(password).normalize('NFKC'), Buffer.from(salt, 'base64'), 32, SCRYPT, (e, k) => (e ? reject(e) : resolve(k))),
  );
}

function proof(key, hostNonce, viewerPublicKey) {
  return crypto.createHmac('sha256', key).update(`${TAG}|${hostNonce}|${viewerPublicKey}`).digest('base64');
}

// The viewer's side: password + what the PC sent -> the answer to put in hello.
async function answer(password, salt, hostNonce, viewerPublicKey) {
  return proof(await deriveKey(password, salt), hostNonce, viewerPublicKey);
}

class Unattended {
  // settings key "unattended": { salt, key } (base64) or null
  constructor(settings, now = () => Date.now()) {
    this.settings = settings;
    this.now = now;
    this.fails = [];
    this.lockedUntil = 0;
  }

  get enabled() {
    const u = this.settings.get('unattended');
    return !!(u && u.salt && u.key);
  }

  get salt() {
    return this.enabled ? this.settings.get('unattended').salt : null;
  }

  async set(password) {
    password = String(password || '');
    if (password.length < MIN_LENGTH) throw new Error(`Use at least ${MIN_LENGTH} characters.`);
    const salt = crypto.randomBytes(16).toString('base64');
    const key = (await deriveKey(password, salt)).toString('base64');
    this.settings.set({ unattended: { salt, key } });
    this.fails = [];
    this.lockedUntil = 0;
  }

  clear() {
    this.settings.set({ unattended: null });
  }

  locked() {
    return this.now() < this.lockedUntil;
  }

  // 'ok' | 'wrong' | 'locked'
  check(given, hostNonce, viewerPublicKey) {
    if (!this.enabled) return 'wrong';
    if (this.locked()) return 'locked';
    const want = Buffer.from(proof(Buffer.from(this.settings.get('unattended').key, 'base64'), hostNonce, viewerPublicKey));
    const got = Buffer.from(String(given || ''));
    if (got.length === want.length && crypto.timingSafeEqual(got, want)) {
      this.fails = [];
      return 'ok';
    }
    const t = this.now();
    this.fails = this.fails.filter((f) => t - f < WINDOW).concat(t);
    if (this.fails.length >= MAX_FAILS) {
      this.lockedUntil = t + LOCK;
      this.fails = [];
    }
    return 'wrong';
  }
}

module.exports = { Unattended, answer, deriveKey, proof, MIN_LENGTH };
