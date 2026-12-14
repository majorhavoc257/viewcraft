'use strict';
// A "ViewCraft PC" session: another PC running ViewCraft with "Share this PC" on.
// Main process side: finds the PC, checks its key, waits for the person there to allow it, then passes
// WebRTC setup messages between the renderer (which owns the RTCPeerConnection and the video) and the host.
// Mouse and keyboard go straight from the renderer to the host over the WebRTC data channel.
const WebSocket = require('ws');
const { RemoteSession } = require('./base');
const { verify, fingerprint } = require('../identity');
const { PORT, VERSION, HELLO, WELCOME, nonce, SignalSigner } = require('../rtc/lan');
const { parseId, formatId } = require('../rtc/signaling');
const { answer } = require('../host/unattended');

const err = (message, code) => Object.assign(new Error(message), code ? { code } : {});

// "192.168.1.20", "pc.local:5961", "[fe80::1]:5960" -> { host, port }
function parseLanAddress(address) {
  const a = String(address || '').trim();
  let m = /^\[([^\]]+)\](?::(\d+))?$/.exec(a);
  if (m) return { host: m[1], port: Number(m[2]) || PORT };
  m = /^([^:]+)(?::(\d+))?$/.exec(a);
  if (m) return { host: m[1], port: Number(m[2]) || PORT };
  return { host: a, port: PORT };
}

class WebRtcSession extends RemoteSession {
  static get kind() {
    return 'remote';
  }

  // opts: { sid, address, connections, identity, ask(channel, req), signaling?, createSocket? }
  // address: a 9-digit ID (through the signaling server, from anywhere) or a home-network address.
  constructor(opts) {
    super(opts);
    this.peerId = parseId(opts.address);
    this.address = this.peerId ? formatId(this.peerId) : String(opts.address || '').trim();
    if (this.peerId) Object.assign(this, { host: `ID ${this.address}`, port: 0 });
    else Object.assign(this, parseLanAddress(this.address));
    this.ws = null;
    this.signer = null;
    this.closedByUs = false;
  }

  async connect() {
    let ws;
    let expectKey = null;
    if (this.peerId) {
      const sig = this.opts.signaling;
      if (!sig) throw err('Connecting by ID needs your ViewCraft server. Set it up under This PC on the home screen.');
      let found;
      try {
        found = await sig.lookup(this.peerId);
      } catch (e) {
        throw err(e.code === 'not-found' ? `No PC has the ID ${this.address}. Check the number.` : e.message);
      }
      if (!found.online) throw err(`${found.name || this.address} is offline. ViewCraft has to be open there with Share this PC on.`);
      expectKey = found.publicKey;
      ws = sig.openChannel(this.peerId);
    } else {
      const url = `ws://${this.host.includes(':') ? `[${this.host}]` : this.host}:${this.port}/`;
      ws = (this.opts.createSocket || ((u) => new WebSocket(u, { handshakeTimeout: 8000, maxPayload: 256 * 1024 })))(url);
    }
    this.ws = ws;
    return this.handshake(ws, expectKey);
  }

  handshake(ws, expectKey) {
    const { identity, connections, ask, sid } = this.opts;
    const myNonce = nonce();
    let hostKey = null;
    let hostName = '';
    let stage = 'challenge';

    return new Promise((resolve, reject) => {
      const fail = (e) => {
        if (stage === 'done') return;
        stage = 'done';
        this.closedByUs = true;
        try {
          ws.close();
        } catch {}
        reject(e);
      };
      ws.on('error', (e) => {
        const m = /ECONNREFUSED/.test(e.message)
          ? `${this.host} isn't sharing. Turn on "Share this PC" in ViewCraft there.`
          : /ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|timed out/i.test(e.message)
            ? `Could not reach ${this.host}. Check that it's on and on the same network.`
            : e.message;
        fail(err(m));
      });
      ws.on('close', (code, reasonBuf) => {
        const why = reasonBuf.toString();
        if (stage !== 'done') {
          return fail(
            err(
              why === 'busy'
                ? 'Someone else is already connected to that PC.'
                : why === 'not-sharing'
                  ? 'That PC has Share this PC turned off.'
                  : why === 'offline'
                    ? 'That PC just went offline.'
                    : 'The other PC closed the connection.',
            ),
          );
        }
        if (!this.closedByUs) this.emit('closed', this.byeReason || 'The connection to the other PC was lost.', { final: !!this.byeReason });
      });
      ws.on('message', async (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return fail(err('The other PC sent something unexpected.'));
        }
        if (msg.type === 'denied' && msg.code === 'bad-password' && stage !== 'done') {
          // Ask again (with the reason); a saved password that stopped working is forgotten.
          if (this.pw && this.pw.fromSaved) await connections.forgetPassword(this.address, 'remote');
          if (this.pw && this.opts.loginCache) this.opts.loginCache.delete(`remote:${this.address}`);
          return fail(err(msg.reason || 'Wrong password.', 'AUTH_FAILED'));
        }
        if (stage === 'challenge') {
          if (msg.type !== 'challenge' || typeof msg.nonce !== 'string' || !msg.publicKey) return fail(err("That isn't a ViewCraft PC."));
          if (msg.version !== VERSION) return fail(err('That PC runs a different version of ViewCraft. Update both to the latest version.'));
          if (expectKey && msg.publicKey !== expectKey) return fail(err("That PC's key doesn't match what your server knows about it."));
          hostKey = msg.publicKey;
          hostName = String(msg.name || this.host).slice(0, 64);
          // Like the VNC certificate check: remember the PC's key the first time, warn if it changes.
          const known = connections.findByAddress(this.address, 'remote');
          if (known && known.hostKey && known.hostKey !== hostKey) {
            stage = 'confirm';
            const go = await ask('session:confirm', {
              sid,
              title: "This PC's identity changed",
              message: `${hostName} is showing a different security key than last time (now ${fingerprint(hostKey)}). That's expected if ViewCraft was reinstalled there, but it can also mean someone is intercepting the connection. Only continue if you know why it changed.`,
              yes: 'Connect anyway',
              no: 'Cancel',
              danger: true,
            });
            if (!go) return fail(err('Cancelled.', 'CANCELLED'));
          }
          // Unattended access: answer with the password (saved, or asked for) instead of waiting for Allow.
          let proof;
          if (typeof msg.unattended === 'string' && msg.unattended) {
            stage = 'password';
            const pw = await this.unattendedPassword(hostName);
            if (stage !== 'password') return; // closed while asking
            if (pw) proof = await answer(pw.password, msg.unattended, msg.nonce, identity.publicKey);
          }
          stage = 'welcome';
          this.send({ type: 'hello', name: identity.name, publicKey: identity.publicKey, sig: identity.sign(HELLO + msg.nonce), nonce: myNonce, proof });
          this.signer = new SignalSigner(identity, hostKey, `${msg.nonce}.${myNonce}`);
        } else if (stage === 'welcome') {
          if (msg.type === 'denied') return fail(err(msg.reason || 'The other PC said no.', 'DENIED'));
          if (msg.type !== 'welcome' || !verify(hostKey, WELCOME + myNonce, msg.sig)) return fail(err("The other PC's identity could not be checked."));
          stage = 'consent';
          if (!this.pw) this.emit('waiting', `Waiting for someone at ${hostName} to allow the connection…`);
        } else if (stage === 'consent') {
          if (msg.type === 'denied') return fail(err(msg.reason || 'The other PC said no.', 'DENIED'));
          if (msg.type !== 'accepted') return;
          stage = 'done';
          try {
            resolve(await this.connected(hostKey, hostName));
          } catch (e) {
            this.closedByUs = true;
            ws.close();
            reject(e);
          }
        } else if (msg.type === 'signal') {
          const data = this.signer.open(msg);
          if (!data) {
            this.byeReason = 'A setup message failed its signature check.';
            return ws.close();
          }
          this.emit('rtc', data);
        } else if (msg.type === 'bye') {
          this.byeReason = msg.reason || 'The other PC ended the session.';
        }
      });
    });
  }

  // The saved unattended password for this PC, or one typed now; null = ask the person there instead.
  async unattendedPassword(hostName) {
    const { connections, ask, sid, authError } = this.opts;
    const cache = this.opts.loginCache;
    const cacheKey = `remote:${this.address}`;
    if (this.opts.reconnect && cache && cache.has(cacheKey)) return (this.pw = { ...cache.get(cacheKey), fromCache: true });
    const saved = authError ? null : await connections.credentials(this.address, 'remote');
    if (saved && saved.password) return (this.pw = { password: saved.password, fromSaved: true });
    try {
      const r = await ask('session:credentials', { sid, host: hostName, kind: 'unattended', error: authError || '' });
      if (!r.password) return null;
      return (this.pw = { password: r.password, remember: !!r.remember });
    } catch (e) {
      if (e.code === 'CANCELLED') return null; // "Ask instead"
      throw e;
    }
  }

  async connected(hostKey, hostName) {
    const { connections } = this.opts;
    const pw = this.pw && !this.pw.fromSaved && this.pw.remember ? { password: this.pw.password, rememberPassword: true } : {};
    const id = await connections.remember({ address: this.address, name: hostName, kind: 'remote', hostKey, ...pw });
    if (this.pw && this.opts.loginCache) this.opts.loginCache.set(`remote:${this.address}`, { password: this.pw.password });
    const saved = connections.find(id) || {};
    const sig = this.opts.signaling;
    const iceServers = sig ? await sig.iceServers() : [];
    const relayOnly = !!(sig && sig.status().relayOnly && iceServers.some((s) => s.username));
    this.connectionId = id;
    this.title = saved.name || hostName;
    return {
      kind: 'remote',
      view: 'video',
      security: 'webrtc',
      host: this.host,
      port: this.port,
      address: this.address,
      id,
      name: hostName,
      title: this.title,
      fingerprint: fingerprint(hostKey),
      iceServers,
      iceTransportPolicy: relayOnly ? 'relay' : 'all',
      via: this.peerId ? 'server' : 'lan',
      width: 0,
      height: 0,
      scale: saved.scale || 'fit',
      quality: saved.quality || 'balanced',
      viewOnly: !!saved.viewOnly,
      screen: 'all',
      ssh: false,
    };
  }

  send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  // From the renderer's RTCPeerConnection to the host.
  rtc(data) {
    if (this.signer) this.send(this.signer.wrap(data));
  }

  setQuality(preset) {
    this.rtc({ quality: preset });
  }

  // The renderer measures WebRTC itself.
  stats() {
    return null;
  }

  // Clipboard text goes over the WebRTC data channel, which the renderer owns.
  clipboard(text) {
    this.emit('clip-out', text);
  }

  clipIn(text) {
    this.emit('clipboard', String(text || ''));
  }

  // Files go over the WebRTC "files" data channel in the renderer (see RemoteFiles), not through here.
  async files() {
    throw new Error('Files with ViewCraft PCs go over the video connection.');
  }

  close() {
    this.closedByUs = true;
    if (!this.ws) return;
    this.send({ type: 'bye' });
    try {
      this.ws.close(1000);
    } catch {}
  }
}

module.exports = { WebRtcSession, parseLanAddress };
