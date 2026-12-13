'use strict';
// A VNC session: the RFB client plus logins, certificate checks and SSH tunnels.
const { RemoteSession } = require('./base');
const { Tunnel } = require('../ssh');
const { parseAddress } = require('../address');
const { RfbClient } = require('../vnc/client');

class VncSession extends RemoteSession {
  static get kind() {
    return 'vnc';
  }

  // opts: { sid, address, authError, reconnect, connections, ask(channel, req), loginCache: Map, createClient? }
  constructor(opts) {
    super(opts);
    this.address = String(opts.address || '').trim();
    const { host, port } = parseAddress(this.address);
    this.host = host;
    this.port = port;
    this.rtt = null;
    this.tunnel = null;
    this.client = null;
  }

  async connect() {
    const { sid, authError, reconnect, connections, ask, loginCache } = this.opts;
    const { address, host, port } = this;
    const saved0 = connections.findByAddress(address) || {};

    // Saved password first (once); reconnects reuse the login that just worked; otherwise ask.
    let used = null;
    const getCredentials = async (req) => {
      if (!used && reconnect && loginCache.has(address)) {
        used = { ...loginCache.get(address) };
        return used;
      }
      const saved = !used && !authError ? await connections.credentials(address) : null;
      used = saved ? { ...saved, fromSaved: true } : await ask('session:credentials', { sid, ...req, error: authError || '' });
      return used;
    };
    // Encrypted servers: remember the certificate or key the first time, warn if it changes.
    const checkCertificate = async (fingerprint) => {
      const known = (connections.findByAddress(address) || {}).certFingerprint;
      if (!known || known === fingerprint) return true;
      return ask('session:confirm', {
        sid,
        title: "This computer's identity changed",
        message: `${host} is showing a different security key than last time. That's expected if its VNC server was reinstalled, but it can also mean someone is intercepting the connection. Only continue if you know why it changed.`,
        yes: 'Connect anyway',
        no: 'Cancel',
        danger: true,
      });
    };

    // Through SSH when the computer is set up for it.
    if (saved0.ssh && saved0.ssh.host) {
      this.tunnel = new Tunnel(saved0, { host, port }, (req) => ask('session:credentials', { sid, ...req }), (fp) => connections.setField(saved0.id, 'sshHostKey', fp));
    }
    const connectStream = this.tunnel ? () => this.tunnel.stream() : null;
    const make = this.opts.createClient || ((o) => new RfbClient(o));
    const client = make({ host, port, getCredentials, checkCertificate, quality: saved0.quality || 'balanced', connectStream });
    this.client = client;
    for (const ev of ['update', 'cursor', 'screens', 'bell', 'clipboard']) client.on(ev, (...a) => this.emit(ev, ...a));
    client.on('rtt', (ms) => (this.rtt = ms));
    client.on('closed', (reason) => this.emit('closed', reason));

    try {
      const info = await client.connect();
      const id = await connections.remember({
        address,
        name: info.name,
        username: used && used.username,
        password: used && used.password,
        rememberPassword: !!(used && used.remember),
        certFingerprint: info.certFingerprint,
      });
      if (used) loginCache.set(address, { username: used.username, password: used.password });
      const saved = connections.find(id);
      this.connectionId = id;
      this.title = saved.name || info.name || host;
      const { certFingerprint, ...pub } = info;
      return {
        ...pub,
        kind: 'vnc',
        view: 'canvas',
        host,
        port,
        address,
        id,
        title: this.title,
        scale: saved.scale || 'fit',
        quality: saved.quality || 'balanced',
        viewOnly: !!saved.viewOnly,
        screen: saved.screen || 'all',
        ssh: !!this.tunnel,
      };
    } catch (e) {
      if (e.code === 'AUTH_FAILED' && used && used.fromSaved) {
        connections.forgetPassword(address);
        e.message = "The saved password didn't work. Type it again.";
      }
      throw e;
    }
  }

  pointer(mask, x, y) {
    this.client.pointer(mask, x, y);
  }

  key(down, keysym) {
    this.client.key(down, keysym);
  }

  clipboard(text) {
    this.client.clipboard(text);
  }

  setQuality(preset) {
    this.client.setQuality(preset);
  }

  refresh() {
    this.client.requestUpdate(false);
  }

  // Called once a second; every other call also measures latency (servers with fences).
  stats() {
    this.tick = (this.tick || 0) + 1;
    if (this.tick % 2 === 0) this.client.ping();
    return { bytesIn: this.client.bytesIn(), rtt: this.client.fenceSupported ? this.rtt ?? null : null };
  }

  async files() {
    if (!this.tunnel) throw new Error('File transfer needs the computer to be set up to connect through SSH. Edit it on the home screen.');
    return this.tunnel.sftp();
  }

  close() {
    if (this.client) {
      this.client.removeAllListeners();
      this.client.close();
    }
    if (this.tunnel) this.tunnel.close();
  }
}

module.exports = { VncSession };
