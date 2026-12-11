'use strict';
const crypto = require('crypto');
const { vncAuthResponse } = require('./des');

// Apple Remote Desktop (security type 30), used by macOS Screen Sharing for account logins.
// Diffie-Hellman with the server's prime, then the username and password are AES-128-ECB
// encrypted with MD5(shared secret).
function ardResponse({ generator, prime, serverKey, username, password }) {
  const keyLen = prime.length;
  const p = BigInt('0x' + prime.toString('hex'));
  const g = BigInt(generator);
  const priv = BigInt('0x' + crypto.randomBytes(keyLen).toString('hex')) % (p - 2n) + 1n;
  const pub = modPow(g, priv, p);
  const secret = modPow(BigInt('0x' + serverKey.toString('hex')), priv, p);
  const key = crypto.createHash('md5').update(toBuf(secret, keyLen)).digest();

  const creds = crypto.randomBytes(128);
  writeCString(creds, 0, username);
  writeCString(creds, 64, password);
  const c = crypto.createCipheriv('aes-128-ecb', key, null);
  c.setAutoPadding(false);
  const encrypted = Buffer.concat([c.update(creds), c.final()]);
  return Buffer.concat([encrypted, toBuf(pub, keyLen)]);
}

function writeCString(buf, off, text) {
  const b = Buffer.from(String(text || ''), 'utf8').subarray(0, 63);
  b.copy(buf, off);
  buf[off + b.length] = 0;
}

function modPow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = (result * base) % mod;
    base = (base * base) % mod;
    exp >>= 1n;
  }
  return result;
}

function toBuf(n, len) {
  let hex = n.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const b = Buffer.from(hex, 'hex');
  if (b.length >= len) return b.subarray(b.length - len);
  return Buffer.concat([Buffer.alloc(len - b.length), b]);
}

module.exports = { vncAuthResponse, ardResponse, modPow, toBuf };
