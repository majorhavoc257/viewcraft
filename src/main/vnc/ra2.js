'use strict';
// RSA-AES security types (RA2 = 5, RA2ne = 6, RA2_256 = 129, RA2ne_256 = 130), as specified in
// https://github.com/rfbproto/rfbproto/blob/master/rfbproto.rst#rsa-aes-security-type
// RSA key exchange, then AES-EAX framed messages over the TCP connection.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Eax } = require('./eax');
const { Reader } = require('./reader');

const RA2 = { RA2: 5, RA2NE: 6, RA2_256: 129, RA2NE_256: 130 };

let clientKey = null; // one RSA key per app run; generating it takes a moment
function getClientKey() {
  if (!clientKey) {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = publicKey.export({ format: 'jwk' });
    const n = Buffer.from(jwk.n, 'base64url');
    const e = leftPad(Buffer.from(jwk.e, 'base64url'), n.length);
    const head = Buffer.alloc(4);
    head.writeUInt32BE(n.length * 8);
    clientKey = { privateKey, n, bytes: Buffer.concat([head, n, e]) };
  }
  return clientKey;
}

function leftPad(b, len) {
  if (b.length >= len) return b.subarray(b.length - len);
  return Buffer.concat([Buffer.alloc(len - b.length), b]);
}

// Undoes EME-PKCS1-v1_5 padding by hand: 00 02 <non-zero padding> 00 <message>.
function rsaDecryptPkcs1(privateKey, data) {
  const em = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_NO_PADDING }, data);
  if (em[0] !== 0 || em[1] !== 2) throw new Error('The server sent a badly encrypted key.');
  const sep = em.indexOf(0, 2);
  if (sep < 10) throw new Error('The server sent a badly encrypted key.');
  return em.subarray(sep + 1);
}

// Encrypted layer between TCP and RFB. Looks enough like a socket for Reader and RfbClient.
class Ra2Channel extends EventEmitter {
  constructor(sock, encKey, decKey, pending) {
    super();
    this.sock = sock;
    this.enc = new Eax(encKey);
    this.dec = new Eax(decKey);
    this.encNonce = 0n;
    this.decNonce = 0n;
    this.buf = Buffer.alloc(0);
    this.plain = false; // RA2ne: after the login, everything is unencrypted again
    this.onData = (c) => this.receive(c);
    sock.on('data', this.onData);
    sock.on('close', () => this.emit('close'));
    sock.on('error', (e) => this.emit('error', e));
    if (pending && pending.length) setImmediate(() => this.receive(pending));
  }

  nonce(counter) {
    const b = Buffer.alloc(16);
    let v = counter;
    for (let i = 0; i < 16; i++) {
      b[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    return b;
  }

  receive(chunk) {
    if (this.plain) return this.emit('data', chunk);
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 2) {
      const len = this.buf.readUInt16BE(0);
      if (this.buf.length < 2 + len + 16) break;
      const header = this.buf.subarray(0, 2);
      const ct = this.buf.subarray(2, 2 + len);
      const tag = this.buf.subarray(2 + len, 2 + len + 16);
      let msg;
      try {
        msg = this.dec.decrypt(this.nonce(this.decNonce++), header, ct, tag);
      } catch (e) {
        this.emit('error', e);
        this.sock.destroy();
        return;
      }
      this.buf = this.buf.subarray(2 + len + 16);
      this.emit('data', msg);
      if (this.plain) {
        // Anything left over arrived after the switch back to plain text.
        const rest = this.buf;
        this.buf = Buffer.alloc(0);
        if (rest.length) this.emit('data', rest);
        return;
      }
    }
  }

  write(data) {
    if (this.plain) return this.sock.write(data);
    for (let off = 0; off < data.length; off += 8192) {
      const part = data.subarray(off, Math.min(data.length, off + 8192));
      const header = Buffer.alloc(2);
      header.writeUInt16BE(part.length);
      const { ct, tag } = this.enc.encrypt(this.nonce(this.encNonce++), header, part);
      this.sock.write(Buffer.concat([header, ct, tag]));
    }
    return true;
  }

  setNoDelay() {}

  destroy() {
    this.sock.destroy();
  }
}

// Runs the RA2 handshake on `reader`/`sock`. Returns the channel and reader to use from now on.
// opts: { type, checkKey(fingerprint) -> Promise<bool>, getCredentials({ needUsername }) }
async function ra2Handshake(sock, reader, type, opts) {
  const wide = type === RA2.RA2_256 || type === RA2.RA2NE_256;
  const hashAlg = wide ? 'sha256' : 'sha1';

  // 1. Server key
  const bits = await reader.u32();
  if (bits < 1024 || bits > 8192) throw new Error(`The server's key size (${bits} bits) isn't supported.`);
  const size = Math.ceil(bits / 8);
  const n = await reader.read(size);
  const e = await reader.read(size);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(bits);
  const serverBytes = Buffer.concat([head, n, e]);
  const fingerprint = crypto.createHash('sha256').update(serverBytes).digest('hex').toUpperCase().match(/../g).join(':');
  if (opts.checkKey && !(await opts.checkKey(fingerprint))) throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
  const serverKey = crypto.createPublicKey({
    key: { kty: 'RSA', n: Buffer.from(n).toString('base64url'), e: stripZeros(e).toString('base64url') },
    format: 'jwk',
  });

  // 2. Our key
  const ck = getClientKey();
  sock.write(ck.bytes);

  // 3. Random numbers both ways (as long as the AES key: 16 bytes, or 32 for the 256-bit types)
  const keyLen = wide ? 32 : 16;
  const sLen = await reader.u16();
  const serverRandom = rsaDecryptPkcs1(ck.privateKey, await reader.read(sLen));
  if (serverRandom.length !== keyLen) throw new Error('The server sent a badly sized key.');
  const clientRandom = crypto.randomBytes(keyLen);
  const encRandom = crypto.publicEncrypt({ key: serverKey, padding: crypto.constants.RSA_PKCS1_PADDING }, clientRandom);
  const lenBuf = Buffer.alloc(2);
  lenBuf.writeUInt16BE(encRandom.length);
  sock.write(Buffer.concat([lenBuf, encRandom]));

  const clientSessionKey = crypto.createHash(hashAlg).update(Buffer.concat([serverRandom, clientRandom])).digest().subarray(0, keyLen);
  const serverSessionKey = crypto.createHash(hashAlg).update(Buffer.concat([clientRandom, serverRandom])).digest().subarray(0, keyLen);

  // 4. From here on, the encrypted layer.
  const pending = reader.drain();
  reader.detach();
  sock.on('error', () => {}); // errors surface through the channel
  const channel = new Ra2Channel(sock, clientSessionKey, serverSessionKey, pending);
  const r = new Reader(channel);

  const hashLen = wide ? 32 : 20;
  const serverHash = await r.read(hashLen);
  const wantServer = crypto.createHash(hashAlg).update(Buffer.concat([serverBytes, ck.bytes])).digest();
  if (!serverHash.equals(wantServer)) throw new Error("The server's identity check failed.");
  channel.write(crypto.createHash(hashAlg).update(Buffer.concat([ck.bytes, serverBytes])).digest());

  const subtype = await r.u8();
  if (subtype !== 1 && subtype !== 2) throw new Error(`The server asked for an unknown login type (${subtype}).`);
  const { username, password } = await opts.getCredentials({ needUsername: subtype === 1 });
  const u = Buffer.from(subtype === 1 ? String(username || '') : '', 'utf8').subarray(0, 255);
  const p = Buffer.from(String(password || ''), 'utf8').subarray(0, 255);
  const unencrypted = type === RA2.RA2NE || type === RA2.RA2NE_256;
  const creds = Buffer.concat([Buffer.from([u.length]), u, Buffer.from([p.length]), p]);
  channel.write(creds);
  if (unencrypted) channel.plain = true;
  return { channel, reader: r, fingerprint, encrypted: !unencrypted };
}

function stripZeros(b) {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  return b.subarray(i);
}

module.exports = { RA2, ra2Handshake, Ra2Channel };
