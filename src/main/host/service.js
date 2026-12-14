'use strict';
// "Share this PC": listens on the home network for ViewCraft viewers, asks the person at this PC before
// anyone connects, then streams the screen over WebRTC and plays back their mouse and keyboard.
// Electron specifics (windows, capture, the consent prompt) come in through ctx so this can be tested.
const http = require('http');
const os = require('os');
const { EventEmitter } = require('events');
const { WebSocketServer } = require('ws');
const { verify, fingerprint } = require('../identity');
const { PORT, VERSION, HELLO, WELCOME, nonce, SignalSigner } = require('../rtc/lan');

const CONSENT_TIMEOUT = 60000;

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

class HostService extends EventEmitter {
  // ctx: { identity, settings, injector, port?, host?,
  //        askConsent({ name, fingerprint, address }) -> Promise<boolean>, closeConsent(),
  //        showActive({ name, fingerprint }), hideActive(),
  //        openCapture({ quality }) -> capture: EventEmitter + { signal(data), setQuality(p), close(), target }
  //          emits 'signal' (data), 'input' (msg), 'state' (connectionState) }
  constructor(ctx) {
    super();
    this.ctx = ctx;
    this.server = null;
    this.wss = null;
    this.peer = null; // the one connected or asking viewer
    this.error = '';
    this.listening = false;
  }

  status() {
    const p = this.peer;
    return {
      sharing: !!this.ctx.settings.get('share'),
      listening: this.listening,
      port: this.port(),
      addresses: lanAddresses(),
      name: this.ctx.identity.name,
      fingerprint: this.ctx.identity.fingerprint,
      error: this.error,
      control: this.ctx.injector.kind === 'none' ? this.ctx.injector.reason : '',
      peer: p && p.state !== 'asking' ? { name: p.name, fingerprint: p.fingerprint, address: p.address, state: p.state } : null,
      server: this.ctx.serverStatus ? this.ctx.serverStatus() : null,
      unattended: !!(this.ctx.unattended && this.ctx.unattended.enabled),
      startAtLogin: this.ctx.startAtLogin ? this.ctx.startAtLogin.get() : false,
    };
  }

  port() {
    const a = this.server && this.listening && this.server.address();
    return a && a.port ? a.port : this.ctx.port ?? PORT;
  }

  changed() {
    this.emit('status', this.status());
  }

  async setSharing(on) {
    this.ctx.settings.set({ share: !!on });
    if (on) await this.start();
    else await this.stop();
    return this.status();
  }

  start() {
    if (this.server) return Promise.resolve();
    this.error = '';
    return new Promise((resolve) => {
      const server = http.createServer((_req, res) => res.writeHead(426, { 'Content-Type': 'text/plain' }).end('ViewCraft'));
      this.wss = new WebSocketServer({ server, maxPayload: 256 * 1024 });
      this.wss.on('connection', (ws, req) => this.accept(ws, { address: String(req.socket.remoteAddress || '').replace(/^::ffff:/, '') }));
      this.wss.on('error', () => {}); // the http server's 'error' below reports it
      server.on('error', (e) => {
        this.error = e.code === 'EADDRINUSE' ? `Port ${this.port()} is in use by another program.` : e.message;
        this.listening = false;
        this.server = null;
        this.changed();
        resolve();
      });
      server.listen(this.port(), this.ctx.host || '0.0.0.0', () => {
        this.listening = true;
        this.changed();
        resolve();
      });
      this.server = server;
    });
  }

  async stop() {
    this.endPeer('This PC stopped sharing.');
    const server = this.server;
    this.server = null;
    this.listening = false;
    if (server) {
      for (const ws of this.wss.clients) ws.terminate();
      this.wss.close();
      await new Promise((r) => server.close(() => r()));
    }
    this.changed();
  }

  send(ws, obj) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(obj));
  }

  // A viewer that came through the signaling server (already signed in there with its key).
  acceptChannel(ch, from) {
    if (!this.ctx.settings.get('share')) return ch.close(4000, 'not-sharing');
    this.accept(ch, { address: `ID ${String(from.id).replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3')}`, viaKey: from.publicKey });
  }

  // ws: a WebSocket from the home network, or a signaling channel (same interface).
  accept(ws, { address, viaKey }) {
    const id = this.ctx.identity;
    const myNonce = nonce();
    let peer = null;
    const timer = setTimeout(() => !peer && ws.close(4000, 'timeout'), 10000);
    ws.on('error', () => {});
    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return ws.close(4000, 'bad-message');
      }
      if (!peer) {
        clearTimeout(timer);
        const badKey = viaKey && msg.publicKey !== viaKey; // must be the key the server checked
        if (msg.type !== 'hello' || badKey || !verify(msg.publicKey, HELLO + myNonce, msg.sig) || typeof msg.nonce !== 'string') {
          this.send(ws, { type: 'denied', reason: "The other PC's identity could not be checked." });
          return ws.close(4000, 'bad-hello');
        }
        this.send(ws, { type: 'welcome', sig: id.sign(WELCOME + msg.nonce) });
        if (this.peer) {
          this.send(ws, { type: 'denied', reason: 'Someone else is already connected to this PC.' });
          return ws.close(4000, 'busy');
        }
        const name = String(msg.name || 'Another PC').slice(0, 64);
        // Unattended access: the right password skips the Allow prompt (the "connected" bar still shows).
        let unattended = false;
        if (msg.proof && this.ctx.unattended) {
          const r = this.ctx.unattended.check(msg.proof, myNonce, msg.publicKey);
          if (r !== 'ok') {
            this.send(ws, {
              type: 'denied',
              code: r === 'locked' ? 'locked' : 'bad-password',
              reason: r === 'locked' ? 'Too many wrong passwords. Unattended access is paused for a few minutes; someone at the PC can still allow you.' : 'Wrong unattended access password.',
            });
            return ws.close(4000, 'bad-password');
          }
          unattended = true;
        }
        peer = { ws, name, publicKey: msg.publicKey, fingerprint: fingerprint(msg.publicKey), address, state: 'asking', unattended };
        peer.signer = new SignalSigner(id, msg.publicKey, `${myNonce}.${msg.nonce}`);
        this.peer = peer;
        this.consent(peer);
        return;
      }
      if (this.peer !== peer) return;
      if (msg.type === 'signal') {
        const data = peer.signer.open(msg);
        if (!data) return this.endPeer('A setup message failed its signature check.');
        if (data.quality && peer.capture) peer.capture.setQuality(data.quality);
        else if (peer.capture) peer.capture.signal(data);
      } else if (msg.type === 'bye') {
        peer.left = true; // closed on purpose: no quick reconnect
        this.endPeer(null);
      }
    });
    ws.on('close', () => {
      clearTimeout(timer);
      if (peer && this.peer === peer) this.endPeer(null);
    });
    const salt = this.ctx.unattended && this.ctx.unattended.enabled && !this.ctx.unattended.locked() ? this.ctx.unattended.salt : undefined;
    this.send(ws, { type: 'challenge', nonce: myNonce, name: id.name, publicKey: id.publicKey, version: VERSION, unattended: salt });
  }

  async consent(peer) {
    let ok = false;
    // The same viewer coming back within two minutes of a dropped connection doesn't need a new Allow.
    const back = this.recent && this.recent.publicKey === peer.publicKey && Date.now() < this.recent.until;
    this.recent = null;
    try {
      ok = back || peer.unattended || await Promise.race([
        this.ctx.askConsent({ name: peer.name, fingerprint: peer.fingerprint, address: peer.address }),
        new Promise((r) => (peer.consentTimer = setTimeout(() => r(false), CONSENT_TIMEOUT))),
      ]);
    } catch {
      ok = false;
    }
    clearTimeout(peer.consentTimer);
    if (this.peer !== peer) return;
    if (!ok) {
      this.ctx.closeConsent();
      this.send(peer.ws, { type: 'denied', reason: 'The person at that PC said no, or didn\'t answer.' });
      this.peer = null;
      peer.ws.close(4000, 'denied');
      return;
    }
    peer.state = 'connecting';
    this.send(peer.ws, { type: 'accepted' });
    this.ctx.showActive({ name: peer.name, fingerprint: peer.fingerprint });
    const iceServers = this.ctx.iceServers ? await this.ctx.iceServers().catch(() => []) : [];
    if (this.peer !== peer) return;
    const capture = this.ctx.openCapture({ quality: 'balanced', iceServers, relayOnly: !!this.ctx.relayOnly?.() });
    peer.capture = capture;
    capture.on('signal', (data) => this.send(peer.ws, peer.signer.wrap(data)));
    capture.on('input', (m) => this.input(peer, m));
    capture.on('state', (state) => {
      if (this.peer !== peer) return;
      if (state === 'connected') {
        peer.state = 'connected';
        this.watchClipboard(peer);
      }
      if (state === 'failed' || state === 'closed') return this.endPeer('The connection was lost.', { grace: true });
      this.changed();
    });
    capture.on('error', (message) => this.endPeer(message));
    this.changed();
  }

  // Input from the viewer: normalized pointer positions (0..1 of the shared screen) and X11 keysyms.
  input(peer, m) {
    if (this.peer !== peer || !peer.capture) return;
    const inj = this.ctx.injector;
    const t = peer.capture.target; // physical pixels of the shared screen on the virtual desktop
    if (m.t === 'p' && t) {
      const nx = Math.min(1, Math.max(0, Number(m.x) || 0));
      const ny = Math.min(1, Math.max(0, Number(m.y) || 0));
      inj.pointer(Number(m.m) & 0x7f, Math.round(t.x + nx * (t.width - 1)), Math.round(t.y + ny * (t.height - 1)));
    } else if (m.t === 'k') {
      const sym = Number(m.s) >>> 0;
      if (sym) inj.key(!!m.d, sym);
    } else if (m.t === 'release') {
      inj.releaseAll();
    } else if (m.t === 'clip' && typeof m.text === 'string' && this.ctx.clipboard) {
      const text = m.text.slice(0, 1024 * 1024);
      peer.lastClip = text; // don't echo it straight back
      Promise.resolve(this.ctx.clipboard.write(text)).catch(() => {});
    } else if (m.t === 'screen' && peer.capture.switchScreen) {
      peer.capture.switchScreen(Number(m.index) | 0);
    }
  }

  // Sends this PC's clipboard text to the viewer whenever it changes while they're connected.
  watchClipboard(peer) {
    const cb = this.ctx.clipboard;
    if (!cb || peer.clipTimer) return;
    const tick = async () => {
      if (this.peer !== peer || !peer.capture) return;
      let text = '';
      try {
        text = String((await cb.read()) || '');
      } catch {
        return;
      }
      if (peer.lastClip === undefined) peer.lastClip = text; // what was there before they connected stays private
      else if (text && text !== peer.lastClip && text.length <= 1024 * 1024) {
        peer.lastClip = text;
        peer.capture.send?.({ t: 'clip', text });
      }
    };
    peer.clipTimer = setInterval(tick, this.ctx.clipInterval ?? 800);
    peer.clipTimer.unref?.();
    tick();
  }

  // Ends the current viewer's session; reason goes to the viewer (null = they left).
  endPeer(reason, { grace = false } = {}) {
    const p = this.peer;
    if (!p) return;
    this.peer = null;
    // Lost (not ended by either person) after it was up: let the same viewer straight back in for a while.
    if ((grace || (reason === null && !p.left)) && p.state === 'connected') this.recent = { publicKey: p.publicKey, until: Date.now() + 120000 };
    clearTimeout(p.consentTimer);
    clearInterval(p.clipTimer);
    this.ctx.injector.releaseAll();
    if (p.capture) {
      p.capture.removeAllListeners();
      p.capture.close();
    }
    if (p.state === 'asking') this.ctx.closeConsent();
    else this.ctx.hideActive();
    if (reason !== null) this.send(p.ws, { type: 'bye', reason: reason || 'The other PC ended the session.' });
    try {
      p.ws.close(1000);
    } catch {}
    this.changed();
  }

  disconnect() {
    this.endPeer('The person at that PC ended the session.');
    return this.status();
  }
}

module.exports = { HostService, lanAddresses };
