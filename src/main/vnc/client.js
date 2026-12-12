'use strict';
// RFB (VNC) client: handshake, login, framebuffer updates and input.
// Spec: https://github.com/rfbproto/rfbproto/blob/master/rfbproto.rst
const net = require('net');
const tls = require('tls');
const { EventEmitter } = require('events');
const { Reader } = require('./reader');
const { vncAuthResponse, ardResponse } = require('./auth');
const D = require('./decoders');
const { friendlyNetError } = require('../probe');
const { RA2, ra2Handshake } = require('./ra2');
const { TightDecoder } = require('./tight');
const { anonTlsConnect } = require('./anontls');

const SEC = { NONE: 1, VNC: 2, RA2: 5, RA2NE: 6, VENCRYPT: 19, ARD: 30, RA2_256: 129, RA2NE_256: 130 };
const VENC = { PLAIN: 256, TLS_NONE: 257, TLS_VNC: 258, TLS_PLAIN: 259, X509_NONE: 260, X509_VNC: 261, X509_PLAIN: 262 };

// Encodings we ask for, best first. Tight with JPEG is far lighter on slow links; the quality
// preset decides whether JPEG is allowed and how good it looks.
const QUALITY = {
  best: { encodings: [D.ENC.ZRLE, D.ENC.TIGHT, D.ENC.HEXTILE], jpeg: null, compress: 2 },
  balanced: { encodings: [D.ENC.TIGHT, D.ENC.ZRLE, D.ENC.HEXTILE], jpeg: 8, compress: 2 },
  fast: { encodings: [D.ENC.TIGHT, D.ENC.ZRLE, D.ENC.HEXTILE], jpeg: 4, compress: 6 },
};
function encodingList(preset) {
  const q = QUALITY[preset] || QUALITY.balanced;
  const list = [D.ENC.COPYRECT, ...q.encodings, D.ENC.RRE, D.ENC.RAW, D.ENC.CURSOR, D.ENC.DESKTOP_SIZE, D.ENC.EXT_DESKTOP_SIZE, D.ENC.LAST_RECT, D.ENC.FENCE];
  if (q.jpeg !== null) list.push(D.ENC.JPEG_QUALITY_0 + q.jpeg);
  list.push(D.ENC.COMPRESS_LEVEL_0 + q.compress);
  return list;
}

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.code = 'AUTH_FAILED';
  }
}

class RfbClient extends EventEmitter {
  // opts: { host, port, getCredentials: async ({ needUsername, host }) => { username, password } }
  constructor(opts) {
    super();
    this.opts = opts;
    this.sock = null;
    this.r = null;
    this.closed = false;
    this.width = 0;
    this.height = 0;
    this.name = '';
    this.zrle = new D.ZrleDecoder();
    this.tight = new TightDecoder();
    this.quality = opts.quality || 'balanced';
    this.security = '';
  }

  // Resolves once the session is up and the first screen has been asked for.
  async connect() {
    const { host, port } = this.opts;
    // A custom stream (for example an SSH tunnel) can stand in for the TCP connection.
    if (this.opts.connectStream) this.sock = await this.opts.connectStream();
    else this.sock = await new Promise((resolve, reject) => {
      const s = net.connect({ host, port });
      const t = setTimeout(() => {
        s.destroy();
        reject(new Error(`${host} didn't answer within 10 seconds.`));
      }, 10000);
      s.once('connect', () => {
        clearTimeout(t);
        resolve(s);
      });
      s.once('error', (e) => {
        clearTimeout(t);
        reject(new Error(friendlyNetError(e, host, port)));
      });
    });
    if (this.sock.setNoDelay) this.sock.setNoDelay(true);
    this.r = new Reader(this.sock);
    try {
      await this.handshake();
    } catch (e) {
      this.close();
      throw e;
    }
    this.loop();
    return { name: this.name, width: this.width, height: this.height, security: this.security, certFingerprint: this.certFingerprint || '' };
  }

  async handshake() {
    const r = this.r;
    const greeting = (await r.read(12)).toString('latin1');
    const m = greeting.match(/^RFB (\d{3})\.(\d{3})\n$/);
    if (!m) throw new Error("That address answered, but it isn't a VNC server.");
    const major = Number(m[1]);
    let minor = Number(m[2]);
    if (major !== 3) throw new Error(`This server speaks RFB ${major}.${minor}, which isn't supported.`);
    if (minor === 889) minor = 8; // Apple Remote Desktop announces 3.889 and talks 3.8.
    minor = minor >= 8 ? 8 : minor >= 7 ? 7 : 3;
    this.write(Buffer.from(`RFB 003.00${minor}\n`, 'latin1'));

    let type;
    if (minor === 3) {
      type = await r.u32();
      if (type === 0) throw new Error(await this.readReason());
    } else {
      const n = await r.u8();
      if (n === 0) throw new Error(await this.readReason());
      const offered = [...(await r.read(n))];
      type = pickSecurity(offered);
      if (!type) throw new Error(unsupportedSecurityMessage(offered));
      this.write(Buffer.from([type]));
    }

    await this.authenticate(type, minor);

    // Logging in may have switched to a TLS socket, so read from this.r from here on.
    this.write(Buffer.from([1])); // ClientInit: share the desktop with other viewers
    const init = await this.r.read(24);
    this.width = init.readUInt16BE(0);
    this.height = init.readUInt16BE(2);
    this.name = (await this.r.read(init.readUInt32BE(20))).toString('utf8');

    this.setPixelFormat();
    this.setEncodings(encodingList(this.quality));
    this.requestUpdate(false);
  }

  async authenticate(type, minor) {
    const r = this.r;
    const { host } = this.opts;
    if (type === SEC.NONE) {
      this.security = 'none';
      if (minor === 8) await this.securityResult(minor);
      return;
    }
    if (type === SEC.VNC) {
      this.security = 'vnc';
      await this.vncAuth();
      await this.securityResult(minor);
      return;
    }
    if (type === SEC.ARD) {
      this.security = 'ard';
      const head = await r.read(4);
      const generator = head.readUInt16BE(0);
      const keyLen = head.readUInt16BE(2);
      const prime = await r.read(keyLen);
      const serverKey = await r.read(keyLen);
      const { username, password } = await this.opts.getCredentials({ needUsername: true, host, kind: 'mac' });
      this.write(ardResponse({ generator, prime, serverKey, username, password }));
      await this.securityResult(minor);
      return;
    }
    if ([RA2.RA2, RA2.RA2NE, RA2.RA2_256, RA2.RA2NE_256].includes(type)) {
      const res = await ra2Handshake(this.sock, this.r, type, {
        checkKey: this.opts.checkCertificate,
        getCredentials: (req) => this.opts.getCredentials({ ...req, host, kind: 'ra2' }),
      });
      this.sock = res.channel;
      this.r = res.reader;
      this.certFingerprint = res.fingerprint;
      this.security = res.encrypted ? 'ra2' : 'ra2ne';
      await this.securityResult(minor);
      return;
    }
    if (type === SEC.VENCRYPT) {
      await this.veNCrypt();
      await this.securityResult(minor);
      return;
    }
    throw new Error(`Unsupported security type ${type}.`);
  }

  async vncAuth() {
    const challenge = await this.r.read(16);
    const { password } = await this.opts.getCredentials({ needUsername: false, host: this.opts.host, kind: 'vnc' });
    this.write(vncAuthResponse(password, challenge));
  }

  async veNCrypt() {
    const r = this.r;
    const ver = await r.read(2);
    if (ver[0] !== 0 || ver[1] < 2) throw new Error('This server uses an old VeNCrypt version that isn\'t supported.');
    this.write(Buffer.from([0, 2]));
    if ((await r.u8()) !== 0) throw new Error('The server refused VeNCrypt version 0.2.');
    const n = await r.u8();
    const subs = [];
    for (let i = 0; i < n; i++) subs.push(await r.u32());
    // Certificate-based TLS first (it can prove who the server is), then anonymous TLS.
    const order = [VENC.X509_VNC, VENC.X509_PLAIN, VENC.X509_NONE, VENC.TLS_VNC, VENC.TLS_PLAIN, VENC.TLS_NONE, VENC.PLAIN];
    const sub = order.find((s) => subs.includes(s));
    if (!sub) throw new Error(`This server offers no VeNCrypt login ViewCraft supports (types ${subs.join(', ')}).`);
    const b = Buffer.alloc(4);
    b.writeUInt32BE(sub);
    this.write(b);
    const anon = [VENC.TLS_NONE, VENC.TLS_VNC, VENC.TLS_PLAIN].includes(sub);
    if (sub !== VENC.PLAIN) {
      if ((await r.u8()) !== 1) throw new Error('The server refused the TLS login.');
      if (anon) await this.startAnonTls();
      else await this.startTls();
    }
    if (sub === VENC.X509_VNC || sub === VENC.TLS_VNC) {
      this.security = anon ? 'anon+vnc' : 'tls+vnc';
      await this.vncAuth();
    } else if (sub === VENC.X509_NONE || sub === VENC.TLS_NONE) {
      this.security = anon ? 'anon' : 'tls';
    } else {
      this.security = sub === VENC.PLAIN ? 'plain' : anon ? 'anon+plain' : 'tls+plain';
      const { username, password } = await this.opts.getCredentials({ needUsername: true, host: this.opts.host, kind: 'plain' });
      const u = Buffer.from(String(username || ''), 'utf8');
      const p = Buffer.from(String(password || ''), 'utf8');
      const head = Buffer.alloc(8);
      head.writeUInt32BE(u.length, 0);
      head.writeUInt32BE(p.length, 4);
      this.write(Buffer.concat([head, u, p]));
    }
  }

  // Wraps the TCP socket in TLS. Servers almost always use self-signed certificates, so the
  // certificate is accepted and its fingerprint kept for the "trust this computer" check.
  async startTls() {
    this.r.detach();
    const raw = this.sock;
    raw.on('error', () => {}); // errors surface through the TLS socket
    const secure = await new Promise((resolve, reject) => {
      const s = tls.connect({ socket: raw, rejectUnauthorized: false, servername: net.isIP(this.opts.host) ? undefined : this.opts.host });
      s.once('secureConnect', () => resolve(s));
      s.once('error', (e) => reject(new Error(`The secure connection failed: ${e.message}`)));
    });
    const cert = secure.getPeerCertificate();
    this.certFingerprint = (cert && cert.fingerprint256) || '';
    this.sock = secure;
    this.r = new Reader(secure);
    // Trust on first use: the app compares this with the fingerprint saved last time,
    // before any password goes over the connection.
    if (this.opts.checkCertificate && !(await this.opts.checkCertificate(this.certFingerprint))) {
      throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
    }
  }

  // Anonymous TLS: encrypted, but nothing identifies the server.
  async startAnonTls() {
    const pending = this.r.drain();
    if (pending.length) throw new Error('The server sent data before the secure connection started.');
    this.r.detach();
    const raw = this.sock;
    raw.on('error', () => {});
    try {
      this.sock = await anonTlsConnect(raw);
    } catch (e) {
      throw new Error(`The secure connection failed: ${e.message}`);
    }
    this.r = new Reader(this.sock);
    this.sock.resume();
  }

  async securityResult(minor) {
    const ok = (await this.r.u32()) === 0;
    if (ok) return;
    let reason = '';
    if (minor === 8) reason = await this.readReason().catch(() => '');
    throw new AuthError(reason && !/^auth/i.test(reason) ? `Login failed: ${reason}` : 'Wrong password or username.');
  }

  async readReason() {
    const len = await this.r.u32();
    return (await this.r.read(len)).toString('utf8');
  }

  // ---------------------------------------------------------------------------
  // Messages from the server
  // ---------------------------------------------------------------------------
  async loop() {
    const r = this.r;
    try {
      for (;;) {
        const type = await r.u8();
        if (type === 0) await this.framebufferUpdate();
        else if (type === 1) {
          const h = await r.read(5);
          await r.read(h.readUInt16BE(3) * 6); // colour map: unused with true colour
        } else if (type === 2) this.emit('bell');
        else if (type === 3) {
          const h = await r.read(7);
          const text = (await r.read(h.readUInt32BE(3))).toString('latin1');
          this.emit('clipboard', text);
        } else if (type === 248) await this.fence();
        else if (type === 150) {
          /* EndOfContinuousUpdates: nothing to do */
        } else throw new Error(`The server sent a message ViewCraft doesn't understand (type ${type}).`);
      }
    } catch (e) {
      this.close(this.closed ? null : e);
    }
  }

  // Fence messages: answer the server's, and time our own to measure the round trip.
  async fence() {
    const h = await this.r.read(8);
    const flags = h.readUInt32BE(3);
    const payload = await this.r.read(h[7]);
    this.fenceSupported = true;
    if (flags & 0x80000000) {
      this.sendFence(flags & 7, payload);
    } else if (payload.length === 11 && payload.toString('latin1', 0, 3) === 'vcp') {
      const sent = Number(payload.readBigUInt64BE(3));
      this.emit('rtt', Date.now() - sent);
    }
  }

  sendFence(flags, payload) {
    const b = Buffer.alloc(9);
    b[0] = 248;
    b.writeUInt32BE(flags >>> 0, 4);
    b[8] = payload.length;
    this.write(Buffer.concat([b, payload]));
  }

  // Measures latency if the server supports fences (TigerVNC and others); otherwise does nothing.
  ping() {
    if (!this.fenceSupported) return false;
    const p = Buffer.alloc(11);
    p.write('vcp', 0, 'latin1');
    p.writeBigUInt64BE(BigInt(Date.now()), 3);
    this.sendFence(0x80000000, p);
    return true;
  }

  bytesIn() {
    return this.r ? this.r.total : 0;
  }

  async framebufferUpdate() {
    const r = this.r;
    const n = (await r.read(3)).readUInt16BE(1);
    const ops = [];
    for (let i = 0; i < n; i++) {
      const h = await r.read(12);
      const x = h.readUInt16BE(0);
      const y = h.readUInt16BE(2);
      const w = h.readUInt16BE(4);
      const ht = h.readUInt16BE(6);
      const enc = h.readInt32BE(8);
      if (enc === D.ENC.LAST_RECT) break;
      switch (enc) {
        case D.ENC.RAW:
          ops.push(await D.raw(r, x, y, w, ht));
          break;
        case D.ENC.COPYRECT:
          ops.push(await D.copyRect(r, x, y, w, ht));
          break;
        case D.ENC.RRE:
          ops.push(await D.rre(r, x, y, w, ht));
          break;
        case D.ENC.HEXTILE:
          ops.push(await D.hextile(r, x, y, w, ht));
          break;
        case D.ENC.ZRLE:
          ops.push(await this.zrle.decode(r, x, y, w, ht));
          break;
        case D.ENC.TIGHT:
          ops.push(await this.tight.decode(r, x, y, w, ht));
          break;
        case D.ENC.CURSOR:
          this.emit('cursor', await D.cursor(r, x, y, w, ht));
          break;
        case D.ENC.DESKTOP_SIZE:
          this.resize(w, ht, ops);
          break;
        case D.ENC.EXT_DESKTOP_SIZE: {
          const count = (await r.read(4))[0];
          const raw = await r.read(count * 16);
          if (y === 0) {
            // y is the status: 0 means the layout is valid. Each screen is one monitor.
            const screens = [];
            for (let k = 0; k < count; k++) {
              const o = k * 16;
              screens.push({ id: raw.readUInt32BE(o), x: raw.readUInt16BE(o + 4), y: raw.readUInt16BE(o + 6), w: raw.readUInt16BE(o + 8), h: raw.readUInt16BE(o + 10) });
            }
            this.screens = screens;
            this.emit('screens', screens);
            if (w !== this.width || ht !== this.height) this.resize(w, ht, ops);
          }
          break;
        }
        default:
          throw new Error(`The server used an encoding ViewCraft didn't ask for (${enc}).`);
      }
    }
    if (ops.length) this.emit('update', ops);
    this.requestUpdate(true);
  }

  // Changes the quality preset on a live connection.
  setQuality(preset) {
    this.quality = preset;
    this.setEncodings(encodingList(preset));
  }

  resize(w, h, ops) {
    this.width = w;
    this.height = h;
    ops.push({ t: 'resize', w, h });
  }

  // ---------------------------------------------------------------------------
  // Messages to the server
  // ---------------------------------------------------------------------------
  write(buf) {
    if (this.closed || !this.sock) return;
    this.sock.write(buf);
  }

  setPixelFormat() {
    const b = Buffer.alloc(20);
    b[0] = 0; // SetPixelFormat
    b[4] = 32; // bits per pixel
    b[5] = 24; // depth
    b[6] = 0; // little-endian
    b[7] = 1; // true colour
    b.writeUInt16BE(255, 8);
    b.writeUInt16BE(255, 10);
    b.writeUInt16BE(255, 12);
    b[14] = 0; // red shift   -> byte 0
    b[15] = 8; // green shift -> byte 1
    b[16] = 16; // blue shift -> byte 2
    this.write(b);
  }

  setEncodings(list) {
    const b = Buffer.alloc(4 + list.length * 4);
    b[0] = 2;
    b.writeUInt16BE(list.length, 2);
    list.forEach((e, i) => b.writeInt32BE(e, 4 + i * 4));
    this.write(b);
  }

  requestUpdate(incremental) {
    const b = Buffer.alloc(10);
    b[0] = 3;
    b[1] = incremental ? 1 : 0;
    b.writeUInt16BE(this.width, 6);
    b.writeUInt16BE(this.height, 8);
    this.write(b);
  }

  key(down, keysym) {
    const b = Buffer.alloc(8);
    b[0] = 4;
    b[1] = down ? 1 : 0;
    b.writeUInt32BE(keysym >>> 0, 4);
    this.write(b);
  }

  pointer(mask, x, y) {
    const b = Buffer.alloc(6);
    b[0] = 5;
    b[1] = mask & 0xff;
    b.writeUInt16BE(clamp(x, this.width), 2);
    b.writeUInt16BE(clamp(y, this.height), 4);
    this.write(b);
  }

  clipboard(text) {
    // Classic VNC clipboard text is Latin-1; anything outside it becomes "?".
    const t = Buffer.from(String(text).replace(/\r\n/g, '\n').replace(/[^\x00-\xff]/g, '?'), 'latin1');
    const b = Buffer.alloc(8);
    b[0] = 6;
    b.writeUInt32BE(t.length, 4);
    this.write(Buffer.concat([b, t]));
  }

  close(err) {
    if (this.closed) return;
    this.closed = true;
    try {
      this.sock && this.sock.destroy();
    } catch {
      /* already gone */
    }
    this.emit('closed', err && err.code !== 'CLOSED' ? err.message : null);
  }
}

function clamp(v, max) {
  return Math.max(0, Math.min(Math.round(v), Math.max(0, max - 1)));
}

// Best first: no password, then the common logins.
// Encrypted sessions (RSA-AES, VeNCrypt/TLS) come before the classic password.
function pickSecurity(offered) {
  for (const t of [SEC.NONE, SEC.RA2_256, SEC.RA2, SEC.VENCRYPT, SEC.ARD, SEC.VNC, SEC.RA2NE_256, SEC.RA2NE]) if (offered.includes(t)) return t;
  return 0;
}

function unsupportedSecurityMessage(offered) {
  if (offered.some((t) => [13, 133].includes(t))) {
    return 'This server only allows the two-step RSA-AES login, which ViewCraft doesn\'t support yet. In the server\'s options, allow RA2 or "VNC password" authentication.';
  }
  return `This server asks for a login ViewCraft doesn't support (types ${offered.join(', ')}).`;
}

module.exports = { RfbClient, AuthError, pickSecurity, SEC, QUALITY, encodingList };

