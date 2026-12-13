'use strict';
// The WebSocket side: devices prove who they are, then pass WebRTC setup messages to each other by ID.
// It never sees video, input or files: those go straight between the PCs (or through TURN, still encrypted).
//
// Protocol (JSON text frames, see PROTOCOL.md):
//   server -> {type:'challenge', nonce, version}
//   device -> {type:'hello', publicKey, name, sig, enroll?}      sig = Ed25519 over "viewcraft-signaling:v1:" + nonce
//   server -> {type:'welcome', id, name, iceServers}
//   device -> {type:'lookup', rid, id}            -> {type:'lookup', rid, id, online, name, publicKey}
//   device -> {type:'signal', to, data, sig?}     -> to peer: {type:'signal', from, fromKey, fromName, data, sig}
//   device -> {type:'ice', rid}                   -> {type:'ice', rid, iceServers}   (fresh TURN credentials)
//   device -> {type:'rename', name}
//   device -> {type:'ping', rid}                  -> {type:'pong', rid}
//   server -> {type:'error', code, message, rid?}
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { RateLimiter } = require('./ratelimit');
const { iceServers } = require('./turn');

const PROTOCOL_VERSION = 1;
const HELLO_PREFIX = 'viewcraft-signaling:v1:';
const MAX_MESSAGE = 64 * 1024;
const HELLO_TIMEOUT = 10000;

function cleanName(n) {
  return String(n || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 64);
}

function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

// Base64 SPKI DER of an Ed25519 key -> KeyObject, or null.
function readPublicKey(b64) {
  try {
    if (typeof b64 !== 'string' || b64.length > 200) return null;
    const key = crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' });
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

class Hub {
  // opts: { devices, config, log, now }
  constructor({ devices, config, log = console, now = Date.now }) {
    this.devices = devices;
    this.config = config;
    this.log = log;
    this.online = new Map(); // id -> socket
    this.started = now();
    this.helloLimit = new RateLimiter({ rate: 1 / 6, burst: 10, now }); // per IP: 10 tries, then one every 6 s
    this.msgLimit = new RateLimiter({ rate: 50, burst: 200, now }); // per device
    this.lookupLimit = new RateLimiter({ rate: 1, burst: 10, now }); // per device: no ID scanning
    this.stats = { refused: 0, enrolled: 0, relayed: 0 };
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
    this.sweeper = setInterval(() => {
      this.helloLimit.sweep();
      this.msgLimit.sweep();
      this.lookupLimit.sweep();
    }, 60000);
    this.sweeper.unref();
    // Drop sockets that stop answering pings (sleeping laptops, dead Wi-Fi).
    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (ws.alive === false) {
          ws.terminate();
          continue;
        }
        ws.alive = false;
        try {
          ws.ping();
        } catch {}
      }
    }, 30000);
    this.heartbeat.unref();
  }

  clientIp(req) {
    if (this.config.trustProxy) {
      const h = req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (h) return h;
    }
    return req.socket.remoteAddress || '?';
  }

  // Called from the HTTP server's 'upgrade' event.
  upgrade(req, socket, head) {
    this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, req));
  }

  accept(ws, req) {
    const ip = this.clientIp(req);
    const state = { ip, nonce: crypto.randomBytes(32).toString('base64'), device: null };
    ws.alive = true;
    ws.on('pong', () => (ws.alive = true));
    const helloTimer = setTimeout(() => !state.device && this.refuse(ws, 'timeout', 'No hello in time.'), HELLO_TIMEOUT);
    ws.on('message', (raw, isBinary) => {
      if (isBinary) return this.refuse(ws, 'bad-message', 'Binary frames are not used.');
      let msg;
      try {
        msg = JSON.parse(raw.toString('utf8'));
      } catch {
        return this.refuse(ws, 'bad-message', 'Not JSON.');
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return this.refuse(ws, 'bad-message', 'No type.');
      if (!state.device) {
        clearTimeout(helloTimer);
        return this.hello(ws, state, msg);
      }
      if (!this.msgLimit.take(state.device.id)) return this.send(ws, { type: 'error', code: 'rate-limited', message: 'Too many messages.', rid: msg.rid });
      this.handle(ws, state, msg);
    });
    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (state.device && this.online.get(state.device.id) === ws) {
        this.online.delete(state.device.id);
        this.devices.seen(state.device.id, state.device.name);
      }
    });
    ws.on('error', () => {});
    this.send(ws, { type: 'challenge', nonce: state.nonce, version: PROTOCOL_VERSION });
  }

  hello(ws, state, msg) {
    if (msg.type !== 'hello') return this.refuse(ws, 'bad-message', 'Expected hello.');
    if (!this.helloLimit.take(state.ip)) {
      this.stats.refused++;
      return this.refuse(ws, 'rate-limited', 'Too many attempts. Try again in a minute.');
    }
    const key = readPublicKey(msg.publicKey);
    if (!key) return this.refuse(ws, 'bad-key', 'publicKey must be an Ed25519 key (base64 SPKI DER).');
    let ok = false;
    try {
      ok = crypto.verify(null, Buffer.from(HELLO_PREFIX + state.nonce), key, Buffer.from(String(msg.sig || ''), 'base64'));
    } catch {}
    if (!ok) {
      this.stats.refused++;
      return this.refuse(ws, 'bad-signature', 'The signature does not match the key.');
    }
    const name = cleanName(msg.name);
    let device = this.devices.byKey(msg.publicKey);
    if (!device) {
      // Unknown key: only allowed with the enrollment token from the server's settings.
      if (!this.config.enrollToken || !msg.enroll || !sameSecret(msg.enroll, this.config.enrollToken)) {
        this.stats.refused++;
        this.log.warn?.(`refused unknown device from ${state.ip}`);
        return this.refuse(ws, 'unknown-device', 'This PC is not registered with the server. Enter the server\'s enrollment code in ViewCraft\'s settings.');
      }
      device = this.devices.add(msg.publicKey, name);
      this.stats.enrolled++;
      this.log.info?.(`enrolled device ${device.id} (${name || 'no name'}) from ${state.ip}`);
    }
    device = { id: device.id, publicKey: device.publicKey, name: name || device.name };
    this.devices.seen(device.id, device.name);
    state.device = device;
    // One socket per device: a new login replaces the old one (the PC reconnected).
    const old = this.online.get(device.id);
    if (old && old !== ws) this.refuse(old, 'replaced', 'This PC signed in again from somewhere else.');
    this.online.set(device.id, ws);
    this.send(ws, { type: 'welcome', id: device.id, name: device.name, iceServers: iceServers(this.config, device.id) });
  }

  handle(ws, state, msg) {
    const me = state.device;
    switch (msg.type) {
      case 'ping':
        return this.send(ws, { type: 'pong', rid: msg.rid });
      case 'ice':
        return this.send(ws, { type: 'ice', rid: msg.rid, iceServers: iceServers(this.config, me.id) });
      case 'rename':
        me.name = cleanName(msg.name);
        this.devices.seen(me.id, me.name);
        return this.send(ws, { type: 'renamed', rid: msg.rid, name: me.name });
      case 'lookup': {
        if (!this.lookupLimit.take(me.id)) return this.send(ws, { type: 'error', code: 'rate-limited', message: 'Too many lookups.', rid: msg.rid });
        const id = String(msg.id || '').replace(/\D/g, '');
        const d = this.devices.byId(id);
        if (!d) return this.send(ws, { type: 'error', code: 'not-found', message: 'No PC has that ID.', rid: msg.rid });
        return this.send(ws, { type: 'lookup', rid: msg.rid, id: d.id, online: this.online.has(d.id), name: d.name, publicKey: d.publicKey });
      }
      case 'signal': {
        const to = String(msg.to || '').replace(/\D/g, '');
        const peer = this.online.get(to);
        if (!peer || to === me.id) return this.send(ws, { type: 'error', code: 'offline', message: 'That PC is not online.', rid: msg.rid, to });
        this.stats.relayed++;
        return this.send(peer, { type: 'signal', from: me.id, fromKey: me.publicKey, fromName: me.name, data: msg.data, sig: msg.sig });
      }
      default:
        return this.send(ws, { type: 'error', code: 'unknown-type', message: `Unknown message type "${msg.type}".`, rid: msg.rid });
    }
  }

  send(ws, obj) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  }

  refuse(ws, code, message) {
    this.send(ws, { type: 'error', code, message });
    ws.close(4000, code);
  }

  status() {
    return {
      uptime: Math.round((Date.now() - this.started) / 1000),
      online: this.online.size,
      registered: this.devices.count(),
      enrolledSinceStart: this.stats.enrolled,
      refusedSinceStart: this.stats.refused,
    };
  }

  close() {
    clearInterval(this.sweeper);
    clearInterval(this.heartbeat);
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }
}

module.exports = { Hub, HELLO_PREFIX, PROTOCOL_VERSION, readPublicKey };
