'use strict';
// A small TLS 1.2 client for anonymous Diffie-Hellman, used by VeNCrypt's TLSNone, TLSVnc and
// TLSPlain (TigerVNC's default). Electron's TLS library (BoringSSL) dropped anonymous cipher
// suites, so this speaks just enough TLS 1.2 itself: anonymous ECDH or DH, with AES-CBC or AES-GCM.
//
// Anonymous TLS encrypts the session but can't prove who the server is.
const crypto = require('crypto');
const { EventEmitter } = require('events');

// Offered in this order. hash is the PRF hash; mac is the record MAC for CBC suites.
const SUITES = {
  0xc018: { name: 'ECDH_anon_WITH_AES_128_CBC_SHA', kx: 'ecdh', mode: 'cbc', keyLen: 16, hash: 'sha256', mac: 'sha1', macLen: 20 },
  0xc019: { name: 'ECDH_anon_WITH_AES_256_CBC_SHA', kx: 'ecdh', mode: 'cbc', keyLen: 32, hash: 'sha256', mac: 'sha1', macLen: 20 },
  0x00a6: { name: 'DH_anon_WITH_AES_128_GCM_SHA256', kx: 'dh', mode: 'gcm', keyLen: 16, hash: 'sha256' },
  0x00a7: { name: 'DH_anon_WITH_AES_256_GCM_SHA384', kx: 'dh', mode: 'gcm', keyLen: 32, hash: 'sha384' },
  0x006c: { name: 'DH_anon_WITH_AES_128_CBC_SHA256', kx: 'dh', mode: 'cbc', keyLen: 16, hash: 'sha256', mac: 'sha256', macLen: 32 },
  0x0034: { name: 'DH_anon_WITH_AES_128_CBC_SHA', kx: 'dh', mode: 'cbc', keyLen: 16, hash: 'sha256', mac: 'sha1', macLen: 20 },
};
const CURVES = { 0x0017: 'prime256v1', 0x0018: 'secp384r1', 0x0019: 'secp521r1' };
const REC = { CCS: 20, ALERT: 21, HANDSHAKE: 22, APP: 23 };
const HS = { CLIENT_HELLO: 1, SERVER_HELLO: 2, SERVER_KEY_EXCHANGE: 12, SERVER_HELLO_DONE: 14, CLIENT_KEY_EXCHANGE: 16, FINISHED: 20 };
const ALERTS = { 40: 'handshake failure', 47: 'illegal parameter', 70: 'protocol version', 71: 'insufficient security', 80: 'internal error' };

function prf(hash, secret, label, seed, len) {
  const s = Buffer.concat([Buffer.from(label, 'latin1'), seed]);
  const out = [];
  let a = s;
  let total = 0;
  while (total < len) {
    a = crypto.createHmac(hash, secret).update(a).digest();
    const block = crypto.createHmac(hash, secret).update(Buffer.concat([a, s])).digest();
    out.push(block);
    total += block.length;
  }
  return Buffer.concat(out).subarray(0, len);
}

function u16(n) {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
}
function u24(n) {
  return Buffer.from([(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}
function seqBuf(n) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64BE(n);
  return b;
}

class AnonTlsSocket extends EventEmitter {
  constructor(sock) {
    super();
    this.sock = sock;
    this.buf = Buffer.alloc(0);
    this.hsBuf = Buffer.alloc(0);
    this.transcript = [];
    this.readCipher = null;
    this.writeCipher = null;
    this.readSeq = 0n;
    this.writeSeq = 0n;
    this.ready = false;
    this.waiters = [];
    this.onData = (c) => this.receive(c);
    sock.on('data', this.onData);
    sock.on('close', () => this.emit('close'));
    sock.on('error', (e) => this.fail(e));
  }

  fail(err) {
    if (this.failed) return;
    this.failed = err;
    for (const w of this.waiters.splice(0)) w.reject(err);
    this.emit('error', err);
  }

  // ---- record layer ----
  receive(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 5) {
      const type = this.buf[0];
      const len = this.buf.readUInt16BE(3);
      if (this.buf.length < 5 + len) break;
      let frag = this.buf.subarray(5, 5 + len);
      this.buf = this.buf.subarray(5 + len);
      try {
        if (this.readCipher && type !== REC.CCS) frag = this.decrypt(type, frag);
      } catch (e) {
        return this.fail(e);
      }
      if (type === REC.ALERT) {
        const desc = frag[1];
        if (desc === 0) return this.sock.destroy(); // close_notify
        return this.fail(new Error(`The server ended the secure connection (${ALERTS[desc] || 'alert ' + desc}).`));
      }
      if (type === REC.CCS) {
        this.readCipher = this.pendingRead;
        this.readSeq = 0n;
        continue;
      }
      if (type === REC.HANDSHAKE) {
        this.hsBuf = Buffer.concat([this.hsBuf, frag]);
        this.pumpHandshake();
        continue;
      }
      if (type === REC.APP) {
        // Data can arrive in the same packet as the server's Finished, before anyone listens.
        if (this.flowing) this.emit('data', frag);
        else (this.queued = this.queued || []).push(frag);
      }
    }
  }

  pumpHandshake() {
    while (this.hsBuf.length >= 4) {
      const len = (this.hsBuf[1] << 16) | (this.hsBuf[2] << 8) | this.hsBuf[3];
      if (this.hsBuf.length < 4 + len) return;
      const msg = this.hsBuf.subarray(0, 4 + len);
      this.hsBuf = this.hsBuf.subarray(4 + len);
      const w = this.waiters.shift();
      if (w) w.resolve(msg);
      else (this.early = this.early || []).push(msg);
    }
  }

  nextHandshake(expectType) {
    const take = (msg) => {
      if (msg[0] !== expectType) throw new Error(`Unexpected TLS handshake message ${msg[0]} (wanted ${expectType}).`);
      return msg;
    };
    if (this.early && this.early.length) return Promise.resolve(take(this.early.shift()));
    if (this.failed) return Promise.reject(this.failed);
    return new Promise((resolve, reject) => this.waiters.push({ resolve: (m) => { try { resolve(take(m)); } catch (e) { reject(e); } }, reject }));
  }

  writeRecord(type, data) {
    let body = data;
    if (this.writeCipher) body = this.encrypt(type, data);
    this.sock.write(Buffer.concat([Buffer.from([type, 3, 3]), u16(body.length), body]));
  }

  encrypt(type, plain) {
    const c = this.writeCipher;
    if (c.mode === 'cbc') return this.encryptCbc(type, plain);
    const explicit = seqBuf(this.writeSeq);
    const aad = Buffer.concat([seqBuf(this.writeSeq), Buffer.from([type, 3, 3]), u16(plain.length)]);
    this.writeSeq++;
    const g = crypto.createCipheriv(c.alg, c.key, Buffer.concat([c.salt, explicit]));
    g.setAAD(aad);
    const ct = Buffer.concat([g.update(plain), g.final()]);
    return Buffer.concat([explicit, ct, g.getAuthTag()]);
  }

  // MAC-then-encrypt with an explicit random IV per record (TLS 1.2 CBC suites).
  encryptCbc(type, plain) {
    const c = this.writeCipher;
    const mac = crypto.createHmac(c.mac, c.macKey).update(Buffer.concat([seqBuf(this.writeSeq), Buffer.from([type, 3, 3]), u16(plain.length), plain])).digest();
    this.writeSeq++;
    const body = Buffer.concat([plain, mac]);
    const padLen = 15 - (body.length % 16);
    const padded = Buffer.concat([body, Buffer.alloc(padLen + 1, padLen)]);
    const iv = crypto.randomBytes(16);
    const e = crypto.createCipheriv(c.alg, c.key, iv);
    e.setAutoPadding(false);
    return Buffer.concat([iv, e.update(padded), e.final()]);
  }

  decryptCbc(type, rec) {
    const c = this.readCipher;
    if (rec.length < 32 || rec.length % 16) throw new Error('The server sent a damaged secure record.');
    const d = crypto.createDecipheriv(c.alg, c.key, rec.subarray(0, 16));
    d.setAutoPadding(false);
    const out = Buffer.concat([d.update(rec.subarray(16)), d.final()]);
    const padLen = out[out.length - 1];
    const end = out.length - padLen - 1 - c.macLen;
    if (end < 0) throw new Error('The server sent a damaged secure record.');
    const plain = out.subarray(0, end);
    const mac = out.subarray(end, end + c.macLen);
    const want = crypto.createHmac(c.mac, c.macKey).update(Buffer.concat([seqBuf(this.readSeq), Buffer.from([type, 3, 3]), u16(plain.length), plain])).digest();
    this.readSeq++;
    if (!crypto.timingSafeEqual(mac, want)) throw new Error('The secure connection failed its integrity check.');
    return plain;
  }

  decrypt(type, rec) {
    const c = this.readCipher;
    if (c.mode === 'cbc') return this.decryptCbc(type, rec);
    const explicit = rec.subarray(0, 8);
    const ct = rec.subarray(8, rec.length - 16);
    const tag = rec.subarray(rec.length - 16);
    const aad = Buffer.concat([seqBuf(this.readSeq), Buffer.from([type, 3, 3]), u16(ct.length)]);
    this.readSeq++;
    const d = crypto.createDecipheriv(c.alg, c.key, Buffer.concat([c.salt, explicit]));
    d.setAAD(aad);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(ct), d.final()]);
  }

  sendHandshake(type, body) {
    const msg = Buffer.concat([Buffer.from([type]), u24(body.length), body]);
    this.transcript.push(msg);
    this.writeRecord(REC.HANDSHAKE, msg);
  }

  // ---- handshake ----
  async handshake() {
    const clientRandom = crypto.randomBytes(32);
    const suites = Buffer.concat([...Object.keys(SUITES).map((k) => u16(Number(k))), u16(0x00ff)]);
    const ems = Buffer.concat([u16(0x0017), u16(0)]);
    const sigAlgs = Buffer.from([0x04, 0x01, 0x05, 0x01, 0x04, 0x03, 0x02, 0x01]);
    const sig = Buffer.concat([u16(0x000d), u16(sigAlgs.length + 2), u16(sigAlgs.length), sigAlgs]);
    const groups = Buffer.concat(Object.keys(CURVES).map((k) => u16(Number(k))));
    const groupsExt = Buffer.concat([u16(0x000a), u16(groups.length + 2), u16(groups.length), groups]);
    const pointFormats = Buffer.concat([u16(0x000b), u16(2), Buffer.from([1, 0])]);
    const exts = Buffer.concat([ems, sig, groupsExt, pointFormats]);
    this.sendHandshake(
      HS.CLIENT_HELLO,
      Buffer.concat([Buffer.from([3, 3]), clientRandom, Buffer.from([0]), u16(suites.length), suites, Buffer.from([1, 0]), u16(exts.length), exts])
    );

    const sh = await this.nextHandshake(HS.SERVER_HELLO);
    this.transcript.push(sh);
    let p = 4;
    if (sh[p] !== 3 || sh[p + 1] !== 3) throw new Error('The server wants an old TLS version.');
    p += 2;
    const serverRandom = sh.subarray(p, p + 32);
    p += 32;
    p += 1 + sh[p]; // session id
    const suiteId = sh.readUInt16BE(p);
    p += 3; // suite + compression
    const suite = SUITES[suiteId];
    if (!suite) throw new Error('The server picked a TLS cipher ViewCraft doesn\'t support.');
    let extMaster = false;
    if (p + 2 <= sh.length) {
      const end = p + 2 + sh.readUInt16BE(p);
      p += 2;
      while (p + 4 <= end) {
        const t = sh.readUInt16BE(p);
        const l = sh.readUInt16BE(p + 2);
        if (t === 0x0017) extMaster = true;
        p += 4 + l;
      }
    }

    const ske = await this.nextHandshake(HS.SERVER_KEY_EXCHANGE);
    this.transcript.push(ske);
    p = 4;
    let pms;
    let clientKx;
    if (suite.kx === 'ecdh') {
      if (ske[p] !== 3) throw new Error('The server uses an unsupported kind of elliptic curve.');
      const curve = CURVES[ske.readUInt16BE(p + 1)];
      if (!curve) throw new Error(`The server picked an unsupported curve (${ske.readUInt16BE(p + 1)}).`);
      const plen = ske[p + 3];
      const point = ske.subarray(p + 4, p + 4 + plen);
      const ecdh = crypto.createECDH(curve);
      const pub = ecdh.generateKeys(null, 'uncompressed');
      pms = ecdh.computeSecret(point);
      clientKx = Buffer.concat([Buffer.from([pub.length]), pub]);
    } else {
      const readVec = () => {
        const l = ske.readUInt16BE(p);
        const v = ske.subarray(p + 2, p + 2 + l);
        p += 2 + l;
        return v;
      };
      const dhP = readVec();
      const dhG = readVec();
      const dhYs = readVec();
      if (dhP.length < 128) throw new Error('The server\'s encryption key is too weak (under 1024 bits).');
      const dh = crypto.createDiffieHellman(dhP, dhG);
      const yc = dh.generateKeys();
      pms = dh.computeSecret(dhYs);
      let z = 0;
      while (z < pms.length - 1 && pms[z] === 0) z++;
      pms = pms.subarray(z);
      clientKx = Buffer.concat([u16(yc.length), yc]);
    }

    const done = await this.nextHandshake(HS.SERVER_HELLO_DONE);
    this.transcript.push(done);
    this.sendHandshake(HS.CLIENT_KEY_EXCHANGE, clientKx);

    const hashOf = () => crypto.createHash(suite.hash).update(Buffer.concat(this.transcript)).digest();
    const master = extMaster
      ? prf(suite.hash, pms, 'extended master secret', hashOf(), 48)
      : prf(suite.hash, pms, 'master secret', Buffer.concat([clientRandom, serverRandom]), 48);
    const alg = `aes-${suite.keyLen * 8}-${suite.mode}`;
    let clientKey;
    if (suite.mode === 'gcm') {
      const kb = prf(suite.hash, master, 'key expansion', Buffer.concat([serverRandom, clientRandom]), suite.keyLen * 2 + 8);
      clientKey = { mode: 'gcm', alg, key: kb.subarray(0, suite.keyLen), salt: kb.subarray(suite.keyLen * 2, suite.keyLen * 2 + 4) };
      this.pendingRead = { mode: 'gcm', alg, key: kb.subarray(suite.keyLen, suite.keyLen * 2), salt: kb.subarray(suite.keyLen * 2 + 4, suite.keyLen * 2 + 8) };
    } else {
      const m = suite.macLen;
      const k = suite.keyLen;
      const kb = prf(suite.hash, master, 'key expansion', Buffer.concat([serverRandom, clientRandom]), 2 * m + 2 * k);
      const base = { mode: 'cbc', alg, mac: suite.mac, macLen: m };
      clientKey = { ...base, macKey: kb.subarray(0, m), key: kb.subarray(2 * m, 2 * m + k) };
      this.pendingRead = { ...base, macKey: kb.subarray(m, 2 * m), key: kb.subarray(2 * m + k, 2 * m + 2 * k) };
    }

    this.writeRecord(REC.CCS, Buffer.from([1]));
    this.writeCipher = clientKey;
    this.writeSeq = 0n;
    const verify = prf(suite.hash, master, 'client finished', hashOf(), 12);
    this.sendHandshake(HS.FINISHED, verify);

    const expected = prf(suite.hash, master, 'server finished', hashOf(), 12);
    const fin = await this.nextHandshake(HS.FINISHED);
    if (!this.readCipher) throw new Error('The server finished TLS without encrypting.');
    if (!crypto.timingSafeEqual(fin.subarray(4), expected)) throw new Error('The secure connection failed its integrity check.');
    this.ready = true;
    this.suite = suite.name;
  }

  // ---- socket-like interface for Reader / RfbClient ----
  write(data) {
    for (let off = 0; off < data.length; off += 16384) this.writeRecord(REC.APP, data.subarray(off, Math.min(data.length, off + 16384)));
    return true;
  }

  // Starts delivering application data (call once a reader is listening).
  resume() {
    this.flowing = true;
    for (const f of (this.queued || []).splice(0)) this.emit('data', f);
  }

  setNoDelay() {}

  destroy() {
    this.sock.destroy();
  }
}

async function anonTlsConnect(sock) {
  const s = new AnonTlsSocket(sock);
  const onErr = () => {};
  s.on('error', onErr); // handshake errors are thrown instead
  try {
    await s.handshake();
  } finally {
    s.off('error', onErr);
  }
  return s;
}

module.exports = { anonTlsConnect, prf };
