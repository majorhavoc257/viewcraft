'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Identity, fingerprint } = require('../src/main/identity');
const { HostService } = require('../src/main/host/service');
const { WebRtcSession, parseLanAddress } = require('../src/main/session/webrtc');
const { PointerState } = require('../src/main/host/input');
const { VK, keysymChar, isExtended } = require('../src/main/host/keymap');
const { Unattended } = require('../src/main/host/unattended');

function store(init = {}) {
  const data = { ...init };
  return { get: (k) => (k ? data[k] : { ...data }), set: (p) => Object.assign(data, p), data };
}
const plainVault = { available: async () => false, encrypt: async (t) => t, decrypt: async (t) => t };

async function identity(name) {
  return new Identity(store({ deviceName: name }), plainVault).load();
}

function savedList() {
  const list = [];
  return {
    list,
    findByAddress: (a, kind = 'vnc') => list.find((c) => c.address === a && (c.kind || 'vnc') === kind) || null,
    find: (id) => list.find((c) => c.id === id),
    async remember(c) {
      let x = list.find((y) => y.address === c.address && y.kind === c.kind);
      if (!x) list.push((x = { id: `c${list.length + 1}`, ...c }));
      Object.assign(x, { hostKey: c.hostKey });
      if (c.rememberPassword) x.secret = c.password;
      return x.id;
    },
    async credentials(a, kind = 'vnc') {
      const c = this.findByAddress(a, kind);
      return c && c.secret ? { username: '', password: c.secret } : null;
    },
    forgetPassword(a, kind = 'vnc') {
      const c = this.findByAddress(a, kind);
      if (c) delete c.secret;
    },
  };
}

async function setup({ allow = true, unattended = null } = {}) {
  const hostId = await identity('Office PC');
  const injected = [];
  const captures = [];
  const events = [];
  const host = new HostService({
    identity: hostId,
    settings: store(),
    unattended,
    port: 0,
    host: '127.0.0.1',
    injector: {
      kind: 'test',
      pointer: (m, x, y) => injected.push(['p', m, x, y]),
      key: (d, k) => injected.push(['k', d, k]),
      releaseAll: () => injected.push(['release']),
    },
    askConsent: async (info) => {
      events.push(['ask', info]);
      return typeof allow === 'function' ? allow(info) : allow;
    },
    closeConsent: () => events.push(['closeConsent']),
    showActive: (info) => events.push(['active', info.name]),
    hideActive: () => events.push(['hideActive']),
    openCapture: () => {
      const cap = new EventEmitter();
      cap.target = { x: 100, y: 0, width: 1920, height: 1080 };
      cap.sent = [];
      cap.signal = (d) => cap.sent.push(d);
      cap.quality = [];
      cap.setQuality = (q) => cap.quality.push(q);
      cap.close = () => (cap.closed = true);
      captures.push(cap);
      return cap;
    },
  });
  await host.setSharing(true);
  const viewerId = await identity('Laptop');
  const connections = savedList();
  const asks = [];
  const viewer = (answer = true, extra = {}) =>
    new WebRtcSession({
      ...extra,
      sid: 's1',
      address: `127.0.0.1:${host.port()}`,
      connections,
      identity: viewerId,
      ask: async (ch, req) => (asks.push([ch, req]), typeof answer === 'function' ? answer(ch, req) : answer),
    });
  return { host, hostId, viewerId, viewer, injected, captures, events, connections, asks };
}

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('a viewer connects after the host allows it, and setup messages flow both ways', async () => {
  const t = await setup();
  const v = t.viewer();
  const waiting = [];
  v.on('waiting', (w) => waiting.push(w));
  const info = await v.connect();
  assert.strictEqual(info.kind, 'remote');
  assert.strictEqual(info.view, 'video');
  assert.strictEqual(info.title, 'Office PC');
  assert.strictEqual(info.fingerprint, t.hostId.fingerprint);
  assert.match(waiting[0], /Waiting for someone at Office PC/);
  assert.deepStrictEqual(t.events[0], ['ask', { name: 'Laptop', fingerprint: t.viewerId.fingerprint, address: '127.0.0.1' }]);
  assert.deepStrictEqual(t.events[1], ['active', 'Laptop']);
  assert.strictEqual(t.connections.list[0].hostKey, t.hostId.publicKey);
  assert.strictEqual(t.connections.list[0].kind, 'remote');

  const cap = t.captures[0];
  const got = [];
  v.on('rtc', (d) => got.push(d));
  cap.emit('signal', { desc: { type: 'offer', sdp: 'v=0 offer' } });
  cap.emit('signal', { cand: { candidate: 'c1' } });
  await tick();
  assert.deepStrictEqual(got, [{ desc: { type: 'offer', sdp: 'v=0 offer' } }, { cand: { candidate: 'c1' } }]);
  v.rtc({ desc: { type: 'answer', sdp: 'v=0 answer' } });
  v.setQuality('best');
  await tick();
  assert.deepStrictEqual(cap.sent, [{ desc: { type: 'answer', sdp: 'v=0 answer' } }]);
  assert.deepStrictEqual(cap.quality, ['best']);

  // Input from the data channel lands on the shared screen in physical pixels.
  cap.emit('input', { t: 'p', m: 1, x: 0.5, y: 1 });
  cap.emit('input', { t: 'k', d: 1, s: 0x61 });
  cap.emit('input', { t: 'p', m: 999, x: 7, y: -3 });
  assert.deepStrictEqual(t.injected, [['p', 1, 100 + 960, 1079], ['k', true, 0x61], ['p', 999 & 0x7f, 100 + 1919, 0]]);
  assert.strictEqual(t.host.status().peer.name, 'Laptop');

  // The host ends it: the viewer is told, and doesn't retry.
  const closed = new Promise((r) => v.on('closed', (reason, extra) => r({ reason, extra })));
  t.host.disconnect();
  const c = await closed;
  assert.match(c.reason, /ended the session/);
  assert.deepStrictEqual(c.extra, { final: true });
  assert.ok(cap.closed);
  assert.ok(t.injected.some((x) => x[0] === 'release'));
  assert.ok(t.events.some((e) => e[0] === 'hideActive'));
  await t.host.stop();
});

test('the host can say no', async () => {
  const t = await setup({ allow: false });
  await assert.rejects(t.viewer().connect(), (e) => e.code === 'DENIED' && /said no/.test(e.message));
  assert.strictEqual(t.host.peer, null);
  assert.strictEqual(t.captures.length, 0);
  await t.host.stop();
});

test('only one viewer at a time', async () => {
  let release;
  const t = await setup({ allow: () => new Promise((r) => (release = r)) });
  const first = t.viewer().connect();
  await tick(50);
  await assert.rejects(t.viewer().connect(), /already connected/);
  release(true);
  const info = await first;
  assert.strictEqual(info.kind, 'remote');
  await t.host.stop();
});

test('a changed host key needs confirmation', async () => {
  const t = await setup();
  t.connections.list.push({ id: 'old', address: `127.0.0.1:${t.host.port()}`, kind: 'remote', hostKey: (await identity('x')).publicKey });
  await assert.rejects(t.viewer(false).connect(), (e) => e.code === 'CANCELLED');
  assert.strictEqual(t.asks[0][0], 'session:confirm');
  assert.match(t.asks[0][1].message, /different security key/);
  assert.strictEqual(t.events.length, 0); // the host never asked its person
  const ok = await t.viewer(true).connect();
  assert.strictEqual(ok.kind, 'remote');
  await t.host.stop();
});

test('tampered setup messages end the session', async () => {
  const t = await setup();
  const v = t.viewer();
  await v.connect();
  const cap = t.captures[0];
  v.send({ type: 'signal', n: 99, data: { desc: { type: 'answer', sdp: 'evil' } }, sig: 'AAAA' });
  await tick(50);
  assert.deepStrictEqual(cap.sent, []);
  assert.ok(cap.closed);
  assert.strictEqual(t.host.peer, null);
  await t.host.stop();
});

test('nothing listening gives a clear message', async () => {
  const t = await setup();
  const port = t.host.port();
  await t.host.setSharing(false);
  const v = new WebRtcSession({ address: `127.0.0.1:${port}`, connections: savedList(), identity: t.viewerId, ask: async () => true });
  await assert.rejects(v.connect(), /isn't sharing/);
});

test('identity keys persist and fingerprints are short', async () => {
  const s = store();
  const a = await new Identity(s, plainVault).load();
  const b = await new Identity(s, plainVault).load();
  assert.strictEqual(a.publicKey, b.publicKey);
  assert.match(fingerprint(a.publicKey), /^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  assert.strictEqual(s.data.identity.encrypted, false);
});

test('LAN addresses parse with the default port', () => {
  assert.deepStrictEqual(parseLanAddress('192.168.1.20'), { host: '192.168.1.20', port: 5960 });
  assert.deepStrictEqual(parseLanAddress('pc.local:6000'), { host: 'pc.local', port: 6000 });
  assert.deepStrictEqual(parseLanAddress('[fe80::1]'), { host: 'fe80::1', port: 5960 });
});

test('pointer masks become moves, button changes and wheel clicks', () => {
  const out = [];
  const p = new PointerState({ move: (x, y) => out.push(['move', x, y]), button: (b, d) => out.push([b, d]), wheel: (d) => out.push(['wheel', d]) });
  p.update(0, 10, 10);
  p.update(1, 10, 10);
  p.update(1 | 4, 12, 10);
  p.update(8, 12, 10);
  p.update(0, 12, 10);
  assert.deepStrictEqual(out, [['move', 10, 10], ['left', true], ['move', 12, 10], ['right', true], ['left', false], ['right', false], ['wheel', 'up']]);
  out.length = 0;
  p.update(2, 12, 10);
  p.release();
  assert.deepStrictEqual(out, [['middle', true], ['middle', false]]);
});

test('keysyms map to Windows keys', () => {
  assert.strictEqual(VK[0xff0d], 0x0d);
  assert.strictEqual(VK[0xffbe], 0x70); // F1
  assert.strictEqual(VK[0xffc9], 0x7b); // F12
  assert.strictEqual(VK[0xffb5], 0x65); // KP_5
  assert.ok(isExtended(0xff51, VK[0xff51])); // Left arrow
  assert.ok(!isExtended(0xff0d, VK[0xff0d]));
  assert.ok(isExtended(0xff8d, VK[0xff8d])); // KP_Enter
  assert.strictEqual(keysymChar(0x61), 'a');
  assert.strictEqual(keysymChar(0xe9), 'é');
  assert.strictEqual(keysymChar(0x010020ac), '€');
  assert.strictEqual(keysymChar(0xff0d), '');
});

test('a port that is already in use is reported, not thrown', async () => {
  const a = await setup();
  const port = a.host.port();
  const b = new HostService({ identity: a.hostId, settings: store(), port, host: '127.0.0.1', injector: { kind: 'test', releaseAll() {} } });
  const st = await b.setSharing(true);
  assert.strictEqual(st.listening, false);
  assert.match(st.error, new RegExp(`Port ${port} is in use`));
  await a.host.stop();
});

test('the Windows INPUT structure has the size SendInput expects', () => {
  const { windowsTypes } = require('../src/main/host/input');
  const { koffi, INPUT, size } = windowsTypes();
  assert.strictEqual(size, process.arch === 'ia32' ? 28 : 40);
  assert.strictEqual(koffi.offsetof(INPUT, 'u'), process.arch === 'ia32' ? 4 : 8);
  // A union value encodes without throwing.
  const buf = koffi.encode ? Buffer.alloc(size) : null;
  if (buf) koffi.encode(buf, INPUT, { type: 1, u: { ki: { wVk: 0x41, wScan: 0, dwFlags: 0, time: 0, dwExtraInfo: 0 } } });
  if (buf) assert.strictEqual(buf.readUInt16LE(8), 0x41);
});

test('unattended access: the right password skips Allow, a wrong one is refused, Ask instead still asks', async () => {
  const u = new Unattended(store());
  await assert.rejects(u.set('short'), /8 characters/);
  await u.set('correct horse');
  const t = await setup({ unattended: u });
  const typed = (pw, remember = false) => async (ch) => {
    if (ch !== 'session:credentials') return true;
    if (pw === null) throw Object.assign(new Error('Cancelled.'), { code: 'CANCELLED' });
    return { password: pw, remember };
  };
  // Wrong password: refused before anyone is asked.
  await assert.rejects(t.viewer(typed('nope nope')).connect(), (e) => e.code === 'AUTH_FAILED' && /Wrong/.test(e.message));
  assert.strictEqual(t.events.length, 0);
  // Right password, remembered: in without the prompt, the "connected" bar still shows.
  const v = t.viewer(typed('correct horse', true));
  const info = await v.connect();
  assert.strictEqual(info.kind, 'remote');
  assert.ok(!t.events.some((e) => e[0] === 'ask'));
  assert.ok(t.events.some((e) => e[0] === 'active'));
  assert.strictEqual(t.connections.list[0].secret, 'correct horse');
  v.close();
  await tick(50);
  // Next time the saved password is used without asking.
  t.asks.length = 0;
  const v2 = t.viewer(typed('never asked'));
  await v2.connect();
  assert.ok(!t.asks.some((a) => a[0] === 'session:credentials'));
  v2.close();
  await tick(50);
  // "Ask instead": the person at the PC gets the usual prompt.
  t.connections.forgetPassword(`127.0.0.1:${t.host.port()}`, 'remote');
  const v3 = t.viewer(typed(null));
  await v3.connect();
  assert.ok(t.events.some((e) => e[0] === 'ask'));
  v3.close();
  await t.host.stop();
});

test('unattended access locks after repeated wrong passwords and keeps only a key', async () => {
  let now = 1000;
  const st = store();
  const u = new Unattended(st, () => now);
  await u.set('correct horse');
  assert.ok(!JSON.stringify(st.data).includes('correct horse'));
  for (let i = 0; i < 5; i++) assert.strictEqual(u.check('bad', 'n', 'k'), 'wrong');
  assert.strictEqual(u.check('bad', 'n', 'k'), 'locked');
  now += 5 * 60 * 1000 + 1;
  const { answer } = require('../src/main/host/unattended');
  assert.strictEqual(u.check(await answer('correct horse', u.salt, 'n', 'k'), 'n', 'k'), 'ok');
  assert.strictEqual(u.check(await answer('correct horse', u.salt, 'n', 'other key'), 'n', 'k'), 'wrong', 'bound to the viewer key');
  u.clear();
  assert.ok(!u.enabled);
});
