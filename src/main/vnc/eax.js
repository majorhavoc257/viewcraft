'use strict';
// AES-EAX (CTR + CMAC), the authenticated encryption used by the RSA-AES (RA2) security types.
const crypto = require('crypto');

const ZERO = Buffer.alloc(16);

function dbl(b) {
  const out = Buffer.alloc(16);
  let carry = 0;
  for (let i = 15; i >= 0; i--) {
    const v = (b[i] << 1) | carry;
    out[i] = v & 0xff;
    carry = b[i] >> 7;
  }
  if (b[0] & 0x80) out[15] ^= 0x87;
  return out;
}

class Eax {
  constructor(key) {
    this.key = key;
    this.alg = key.length === 32 ? 'aes-256' : 'aes-128';
    const ecb = crypto.createCipheriv(`${this.alg}-ecb`, key, null);
    ecb.setAutoPadding(false);
    const L = ecb.update(ZERO);
    this.k1 = dbl(L);
    this.k2 = dbl(this.k1);
  }

  // CMAC: CBC-MAC with the last block masked by a subkey.
  cmac(data) {
    const n = Math.max(1, Math.ceil(data.length / 16));
    const full = data.length > 0 && data.length % 16 === 0;
    const m = Buffer.alloc(n * 16);
    data.copy(m);
    const last = (n - 1) * 16;
    if (full) {
      for (let i = 0; i < 16; i++) m[last + i] ^= this.k1[i];
    } else {
      m[data.length] = 0x80;
      for (let i = 0; i < 16; i++) m[last + i] ^= this.k2[i];
    }
    const c = crypto.createCipheriv(`${this.alg}-cbc`, this.key, ZERO);
    c.setAutoPadding(false);
    const out = c.update(m);
    return out.subarray(out.length - 16);
  }

  omac(t, data) {
    const pre = Buffer.alloc(16);
    pre[15] = t;
    return this.cmac(Buffer.concat([pre, data]));
  }

  ctr(iv, data) {
    const c = crypto.createCipheriv(`${this.alg}-ctr`, this.key, iv);
    return Buffer.concat([c.update(data), c.final()]);
  }

  encrypt(nonce, header, plain) {
    const n = this.omac(0, nonce);
    const h = this.omac(1, header);
    const ct = this.ctr(n, plain);
    const c = this.omac(2, ct);
    const tag = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) tag[i] = n[i] ^ h[i] ^ c[i];
    return { ct, tag };
  }

  decrypt(nonce, header, ct, tag) {
    const n = this.omac(0, nonce);
    const h = this.omac(1, header);
    const c = this.omac(2, ct);
    const want = Buffer.alloc(16);
    for (let i = 0; i < 16; i++) want[i] = n[i] ^ h[i] ^ c[i];
    if (!crypto.timingSafeEqual(want, tag)) throw new Error('The encrypted data failed its integrity check.');
    return this.ctr(n, ct);
  }
}

module.exports = { Eax };
