'use strict';
// Connection to Daniel's signaling server (server/ in this repo). It gives this PC its ID, finds other PCs
// by ID and passes messages to them. On top of it, "channels" carry the same signed setup protocol as the
// home-network socket (src/main/rtc/lan.js), so the server only ever sees signed, opaque setup messages.
const crypto = require('crypto');
const { EventEmitter } = require('events');
const WebSocket = require('ws');

const HELLO_PREFIX = 'viewcraft-signaling:v1:';
const RETRY = [1000, 2000, 5000, 10000, 30000];
const FATAL = new Set(['unknown-device', 'bad-key', 'bad-signature', 'replaced']);

// "123 456 789" / "123-456-789" / "123456789" -> "123456789", or '' when it isn't an ID.
function parseId(text) {
  const t = String(text || '').trim();
  if (!/^[\d\s-]+$/.test(t)) return '';
  const d = t.replace(/\D/g, '');
  return d.length === 9 && d[0] !== '0' ? d : '';
}

const formatId = (id) => String(id || '').replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3');

// "viewcraft.example.com" -> "wss://viewcraft.example.com/"
function normaliseUrl(url) {
  let u = String(url || '').trim();
  if (!u) return '';
  if (!/^wss?:\/\//i.test(u)) u = /^https?:\/\//i.test(u) ? u.replace(/^http/i, 'ws') : `wss://${u}`;
  try {
    return new URL(u).toString();
  } catch {
    return '';
  }
}

// A ws-like pipe to one PC through the server.
class Channel extends EventEmitter {
  constructor(client, peerId, id) {
    super();
    this.client = client;
    this.peerId = peerId;
    this.id = id;
    this.readyState = 1;
    this.OPEN = 1;
  }
  send(text) {
    if (this.readyState !== 1) return;
    this.client.signal(this.peerId, { ch: this.id, m: JSON.parse(text) });
  }
  close(code = 1000, reason = '') {
    if (this.readyState !== 1) return;
    this.client.signal(this.peerId, { ch: this.id, close: String(reason || code) });
    this.ended(code, reason);
  }
  terminate() {
    this.close(1000, '');
  }
  ended(code, reason) {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.client.channels.delete(`${this.peerId}/${this.id}`);
    this.emit('close', code, Buffer.from(String(reason || '')));
  }
}

class SignalingClient extends EventEmitter {
  // opts: { identity, settings, createSocket? }
  constructor({ identity, settings, createSocket }) {
    super();
    this.identity = identity;
    this.settings = settings;
    this.createSocket = createSocket || ((url) => new WebSocket(url, { handshakeTimeout: 10000, maxPayload: 64 * 1024 }));
    this.ws = null;
    this.state = 'off'; // off | connecting | online | error
    this.error = '';
    this.id = (settings.get('server') || {}).id || '';
    this.iceServersCache = [];
    this.rid = 0;
    this.pending = new Map();
    this.channels = new Map(); // "peerId/channelId" -> Channel
    this.tries = 0;
    this.timer = null;
  }

  get config() {
    return this.settings.get('server') || {};
  }

  status() {
    return { configured: !!this.config.url, url: this.config.url || '', state: this.state, id: this.id, error: this.error, relayOnly: !!this.config.relayOnly };
  }

  changed() {
    this.emit('status', this.status());
  }

  // Saves new settings and reconnects. enroll is only kept until the server has accepted this PC.
  configure({ url, enroll, relayOnly }) {
    const cur = this.config;
    const next = { ...cur, url: normaliseUrl(url), relayOnly: !!relayOnly };
    if (enroll !== undefined) next.enroll = String(enroll || '').trim();
    if (next.url !== cur.url) next.id = '';
    this.settings.set({ server: next });
    if (next.url !== cur.url) this.id = '';
    this.stop();
    this.start();
    return this.status();
  }

  start() {
    const { url } = this.config;
    if (!url) {
      this.state = 'off';
      this.error = '';
      return this.changed();
    }
    clearTimeout(this.timer);
    this.state = 'connecting';
    this.changed();
    let ws;
    try {
      ws = this.createSocket(url);
    } catch (e) {
      return this.fail(e.message, false);
    }
    this.ws = ws;
    ws.on('message', (raw) => this.onMessage(ws, raw));
    ws.on('error', (e) => this.ws === ws && (this.error = friendly(e)));
    ws.on('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.dropAll();
      if (this.state !== 'error' || !this.fatal) this.retry();
    });
  }

  stop() {
    clearTimeout(this.timer);
    const ws = this.ws;
    this.ws = null;
    this.fatal = false;
    this.dropAll();
    if (ws) {
      try {
        ws.terminate ? ws.terminate() : ws.close();
      } catch {}
    }
    this.state = this.config.url ? 'connecting' : 'off';
  }

  retry() {
    const delay = RETRY[Math.min(this.tries, RETRY.length - 1)];
    this.tries++;
    this.state = 'error';
    if (!this.error) this.error = 'Lost the connection to the server.';
    this.changed();
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.start(), delay);
    if (this.timer.unref) this.timer.unref();
  }

  fail(message, fatal) {
    this.state = 'error';
    this.error = message;
    this.fatal = fatal;
    this.changed();
  }

  dropAll() {
    for (const [, p] of this.pending) p.reject(new Error('Not connected to the server.'));
    this.pending.clear();
    for (const ch of [...this.channels.values()]) ch.ended(1006, 'The connection to the server dropped.');
  }

  raw(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  onMessage(ws, raw) {
    if (this.ws !== ws) return;
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    switch (msg.type) {
      case 'challenge': {
        const enroll = this.config.enroll || undefined;
        this.raw({ type: 'hello', publicKey: this.identity.publicKey, name: this.identity.name, sig: this.identity.sign(HELLO_PREFIX + msg.nonce), enroll });
        return;
      }
      case 'welcome': {
        this.id = msg.id;
        this.iceServersCache = msg.iceServers || [];
        this.state = 'online';
        this.error = '';
        this.tries = 0;
        const cfg = this.config;
        if (cfg.id !== msg.id || cfg.enroll) this.settings.set({ server: { ...cfg, id: msg.id, enroll: '' } });
        return this.changed();
      }
      case 'signal':
        return this.onSignal(msg);
      case 'error': {
        if (msg.rid !== undefined && this.pending.has(msg.rid)) {
          const p = this.pending.get(msg.rid);
          this.pending.delete(msg.rid);
          return p.reject(Object.assign(new Error(msg.message || msg.code), { code: msg.code }));
        }
        if (msg.code === 'offline' && msg.to) {
          for (const ch of [...this.channels.values()]) if (ch.peerId === msg.to) ch.ended(4404, 'offline');
          return;
        }
        if (FATAL.has(msg.code)) {
          const text = msg.code === 'unknown-device' ? 'The server doesn\'t know this PC yet. Enter its enrollment code.' : msg.code === 'replaced' ? 'This PC signed in to the server from another copy of ViewCraft.' : msg.message || msg.code;
          return this.fail(text, true);
        }
        if (msg.code === 'rate-limited') this.error = msg.message || 'Too many attempts. Trying again shortly.';
        return;
      }
      default: {
        if (msg.rid !== undefined && this.pending.has(msg.rid)) {
          const p = this.pending.get(msg.rid);
          this.pending.delete(msg.rid);
          p.resolve(msg);
        }
      }
    }
  }

  request(obj, timeout = 8000) {
    if (this.state !== 'online') return Promise.reject(new Error(this.config.url ? 'Not connected to your ViewCraft server yet.' : 'Set up your ViewCraft server first (This PC, Server).'));
    const rid = ++this.rid;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        this.pending.delete(rid);
        reject(new Error('The server did not answer.'));
      }, timeout);
      this.pending.set(rid, {
        resolve: (v) => (clearTimeout(t), resolve(v)),
        reject: (e) => (clearTimeout(t), reject(e)),
      });
      this.raw({ ...obj, rid });
    });
  }

  lookup(id) {
    return this.request({ type: 'lookup', id });
  }

  // Fresh TURN credentials (they expire after minutes), or what we have when the server isn't there.
  async iceServers() {
    if (this.state !== 'online') return [];
    try {
      const r = await this.request({ type: 'ice' }, 4000);
      this.iceServersCache = r.iceServers || [];
    } catch {}
    return this.iceServersCache;
  }

  signal(to, data) {
    this.raw({ type: 'signal', to, data });
  }

  onSignal(msg) {
    const d = msg.data || {};
    if (!d.ch || typeof d.ch !== 'string') return;
    const key = `${msg.from}/${d.ch}`;
    let ch = this.channels.get(key);
    if (d.open && !ch) {
      ch = new Channel(this, msg.from, d.ch);
      this.channels.set(key, ch);
      this.emit('channel', ch, { id: msg.from, publicKey: msg.fromKey, name: msg.fromName });
      return;
    }
    if (!ch) return;
    if (d.close !== undefined) return ch.ended(1000, d.close);
    if (d.m) ch.emit('message', Buffer.from(JSON.stringify(d.m)));
  }

  // Opens a channel to another PC by ID; the host answers with its challenge.
  openChannel(peerId) {
    const ch = new Channel(this, peerId, crypto.randomBytes(8).toString('hex'));
    this.channels.set(`${peerId}/${ch.id}`, ch);
    this.signal(peerId, { ch: ch.id, open: 1 });
    return ch;
  }
}

function friendly(e) {
  const m = String((e && e.message) || e);
  if (/ENOTFOUND|EAI_AGAIN/.test(m)) return "Can't find the server. Check its address.";
  if (/ECONNREFUSED/.test(m)) return 'The server refused the connection. Is the container running?';
  if (/ETIMEDOUT|timed out/i.test(m)) return 'The server did not answer.';
  if (/certificate|self.signed|SSL|TLS/i.test(m)) return `The server's certificate isn't trusted: ${m}`;
  if (/Unexpected server response: (\d+)/.test(m)) return `The server answered with HTTP ${m.match(/(\d+)/)[1]}. Check the address and that WebSockets are on in the reverse proxy.`;
  return m;
}

module.exports = { SignalingClient, parseId, formatId, normaliseUrl, Channel };
