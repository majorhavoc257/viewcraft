'use strict';
// Connecting by ID through the real signaling server (server/), with HostService on one side
// and a WebRtcSession on the other.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Identity } = require('../src/main/identity');
const { HostService } = require('../src/main/host/service');
const { WebRtcSession } = require('../src/main/session/webrtc');
const { SignalingClient, parseId, formatId, normaliseUrl } = require('../src/main/rtc/signaling');
const { Devices } = require('../server/src/db');
const { createServer } = require('../server/src/server');

function store(init = {}) {
  const data = { ...init };
  return { get: (k) => (k ? data[k] : { ...data }), set: (p) => Object.assign(data, p), data };
}
const vault = { available: async () => false, encrypt: async (t) => t, decrypt: async (t) => t };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const quiet = { info() {}, warn() {}, error() {} };

async function startServer() {
  const devices = new Devices(':memory:');
  const config = { enrollToken: 'code123', turnSecret: 's', turnUrls: ['turn:turn.example:3478'], stunUrls: ['stun:turn.example:3478'], turnTtl: 600, trustProxy: false, publicName: 'T' };
  const { server } = createServer({ devices, config, log: quiet, probe: async () => true });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `ws://127.0.0.1:${server.address().port}`, stop: () => new Promise((r) => server.close(r)) };
}

async function pc(name, url, enroll = 'code123', extra = {}) {
  const settings = store({ deviceName: name, server: { url, enroll, ...extra } });
  const identity = await new Identity(settings, vault).load();
  const sig = new SignalingClient({ identity, settings });
  const online = new Promise((resolve) => sig.on('status', (s) => (s.state === 'online' || s.state === 'error') && resolve(s)));
  sig.start();
  return { settings, identity, sig, status: await online };
}

function hostFor(p, opts = {}) {
  const captures = [];
  const host = new HostService({
    identity: p.identity,
    settings: p.settings,
    port: 0,
    host: '127.0.0.1',
    injector: { kind: 'test', pointer() {}, key() {}, releaseAll() {} },
    askConsent: opts.askConsent || (async () => true),
    closeConsent() {},
    showActive() {},
    hideActive() {},
    iceServers: () => p.sig.iceServers(),
    serverStatus: () => p.sig.status(),
    openCapture: (o) => {
      const cap = new EventEmitter();
      cap.opts = o;
      cap.target = { x: 0, y: 0, width: 100, height: 100 };
      cap.signal = () => {};
      cap.setQuality = () => {};
      cap.close = () => (cap.closed = true);
      captures.push(cap);
      return cap;
    },
  });
  p.sig.on('channel', (ch, from) => host.acceptChannel(ch, from));
  return { host, captures };
}

function connections() {
  const list = [];
  return {
    list,
    findByAddress: (a, kind = 'vnc') => list.find((c) => c.address === a && (c.kind || 'vnc') === kind) || null,
    find: (id) => list.find((c) => c.id === id),
    async remember(c) {
      let x = list.find((y) => y.address === c.address);
      if (!x) list.push((x = { id: `c${list.length + 1}`, ...c }));
      return x.id;
    },
  };
}

test('IDs and server addresses parse', () => {
  assert.strictEqual(parseId('123 456 789'), '123456789');
  assert.strictEqual(parseId('123-456-789'), '123456789');
  assert.strictEqual(parseId('012345678'), '');
  assert.strictEqual(parseId('192.168.1.20'), '');
  assert.strictEqual(formatId('123456789'), '123 456 789');
  assert.strictEqual(normaliseUrl('viewcraft.example.com'), 'wss://viewcraft.example.com/');
  assert.strictEqual(normaliseUrl('https://v.example.com/ws'), 'wss://v.example.com/ws');
  assert.strictEqual(normaliseUrl('ws://10.0.0.2:8787'), 'ws://10.0.0.2:8787/');
});

test('a PC enrolls once, keeps its ID and forgets the code', async () => {
  const srv = await startServer();
  const a = await pc('Office', srv.url);
  assert.strictEqual(a.status.state, 'online');
  assert.match(a.status.id, /^[1-9]\d{8}$/);
  assert.strictEqual(a.settings.data.server.enroll, '');
  assert.strictEqual(a.settings.data.server.id, a.status.id);
  a.sig.stop();
  const again = new SignalingClient({ identity: a.identity, settings: a.settings });
  const st = await new Promise((r) => {
    again.on('status', (s) => s.state === 'online' && r(s));
    again.start();
  });
  assert.strictEqual(st.id, a.status.id);
  again.stop();
  await srv.stop();
});

test('a wrong enrollment code is reported and not retried', async () => {
  const srv = await startServer();
  const a = await pc('Stranger', srv.url, 'nope');
  assert.strictEqual(a.status.state, 'error');
  assert.match(a.status.error, /enrollment code/);
  await tick(1200);
  assert.strictEqual(a.sig.state, 'error');
  a.sig.stop();
  await srv.stop();
});

test('connect by ID: lookup, consent, setup through the server, TURN credentials for both', async () => {
  const srv = await startServer();
  const h = await pc('Office', srv.url);
  const v = await pc('Laptop', srv.url);
  const { host, captures } = hostFor(h);
  await host.setSharing(true);

  const s = new WebRtcSession({ address: formatId(h.status.id), connections: connections(), identity: v.identity, ask: async () => true, signaling: v.sig });
  const info = await s.connect();
  assert.strictEqual(info.via, 'server');
  assert.strictEqual(info.title, 'Office');
  assert.strictEqual(info.host, `ID ${formatId(h.status.id)}`);
  assert.ok(info.iceServers.some((x) => x.username && x.username.endsWith(`:${v.status.id}`)));
  assert.strictEqual(host.status().peer.address, `ID ${formatId(v.status.id)}`);
  assert.ok(captures[0].opts.iceServers.some((x) => x.username && x.username.endsWith(`:${h.status.id}`)));

  // Setup messages go both ways through the server.
  const got = [];
  s.on('rtc', (d) => got.push(d));
  captures[0].emit('signal', { desc: { type: 'offer', sdp: 'x' } });
  await tick(80);
  assert.deepStrictEqual(got, [{ desc: { type: 'offer', sdp: 'x' } }]);

  // A drop (not a goodbye) lets the same viewer straight back in without asking.
  captures[0].emit('state', 'connected');
  let asked = 0;
  host.ctx.askConsent = async () => (asked++, false);
  captures[0].emit('state', 'failed');
  const again = new WebRtcSession({ address: h.status.id, connections: connections(), identity: v.identity, ask: async () => true, signaling: v.sig });
  const info2 = await again.connect();
  assert.strictEqual(info2.kind, 'remote');
  assert.strictEqual(asked, 0);
  again.close();
  await tick(80);
  // After closing on purpose, the next try asks again (and here is told no).
  await assert.rejects(new WebRtcSession({ address: h.status.id, connections: connections(), identity: v.identity, ask: async () => true, signaling: v.sig }).connect(), /said no/);
  assert.strictEqual(asked, 1);

  await host.stop();
  h.sig.stop();
  v.sig.stop();
  await srv.stop();
});

test('offline, unknown and not-sharing PCs give clear messages', async () => {
  const srv = await startServer();
  const h = await pc('Office', srv.url);
  const v = await pc('Laptop', srv.url);
  const { host } = hostFor(h);
  const mk = (address) => new WebRtcSession({ address, connections: connections(), identity: v.identity, ask: async () => true, signaling: v.sig });
  await assert.rejects(mk(h.status.id).connect(), /Share this PC turned off/);
  await assert.rejects(mk('987 654 321').connect(), /No PC has the ID 987 654 321/);
  h.sig.stop();
  await tick(80);
  await assert.rejects(mk(h.status.id).connect(), /is offline/);
  await host.stop();
  v.sig.stop();
  await srv.stop();
});
