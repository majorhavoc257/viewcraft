'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const { Sessions } = require('../src/main/sessions');
const { RemoteSession } = require('../src/main/session/base');
const { sessionClass, registerKind } = require('../src/main/session');
const { VncSession } = require('../src/main/session/vnc');

// A stand-in for RfbClient: records calls, connects at once.
class FakeRfb extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.calls = [];
    this.fenceSupported = true;
    this.bytes = 0;
    FakeRfb.last = this;
  }
  async connect() {
    const creds = await this.opts.getCredentials({ kind: 'vnc' });
    this.creds = creds;
    if (this.opts.fail) throw Object.assign(new Error('Authentication failed'), { code: 'AUTH_FAILED' });
    return { name: 'pi', width: 800, height: 600, certFingerprint: 'abc' };
  }
  pointer(...a) { this.calls.push(['pointer', ...a]); }
  key(...a) { this.calls.push(['key', ...a]); }
  clipboard(t) { this.calls.push(['clipboard', t]); }
  setQuality(p) { this.calls.push(['quality', p]); }
  requestUpdate(inc) { this.calls.push(['refresh', inc]); }
  ping() { this.calls.push(['ping']); }
  bytesIn() { return this.bytes; }
  close() { this.calls.push(['close']); this.closed = true; }
}

function fakeConnections() {
  const saved = [];
  return {
    saved,
    findByAddress: (a) => saved.find((c) => c.address === a) || null,
    find: (id) => saved.find((c) => c.id === id),
    credentials: async () => ({ username: '', password: 'pw' }),
    remember: async ({ address, name }) => {
      let c = saved.find((x) => x.address === address);
      if (!c) saved.push((c = { id: `id${saved.length + 1}`, address, name }));
      return c.id;
    },
    update: (id, patch) => Object.assign(saved.find((c) => c.id === id), patch),
    forgetPassword() {},
    setField() {},
  };
}

function setup(createClient = (o) => new FakeRfb(o)) {
  const handlers = new Map();
  const sent = [];
  const clip = { text: 'local text', writes: [] };
  const connections = fakeConnections();
  const sessions = new Sessions({
    send: (channel, payload) => sent.push([channel, payload]),
    handle: (channel, fn) => handlers.set(channel, fn),
    on: (channel, fn) => handlers.set(channel, fn),
    clipboard: { readText: async () => clip.text, writeText: async (t) => clip.writes.push(t) },
    downloads: () => '/tmp',
    pickFiles: async () => null,
    connections,
    settings: { set() {} },
    setTitle: (t) => (sessions.title = t),
    isFocused: () => false,
    createClient,
  });
  return { sessions, handlers, sent, clip, connections, call: (ch, args) => handlers.get(ch)(args) };
}

test('IPC channels are protocol-neutral', () => {
  const { handlers, sessions } = setup();
  for (const ch of ['session:connect', 'session:disconnect', 'session:activate', 'session:quality', 'session:refresh', 'session:credentials-reply', 'session:confirm-reply', 'session:pointer', 'session:key', 'files:list', 'files:upload', 'files:download', 'files:pick']) {
    assert.ok(handlers.has(ch), ch);
  }
  assert.ok(![...handlers.keys()].some((k) => k.startsWith('vnc:')));
  sessions.dispose();
});

test('a VNC tab connects through the session interface and routes input', async () => {
  const { sessions, call, sent, clip } = setup();
  const info = await call('session:connect', { sid: 't1', address: 'pi.local' });
  assert.strictEqual(info.kind, 'vnc');
  assert.strictEqual(info.view, 'canvas');
  assert.strictEqual(info.sid, 't1');
  assert.strictEqual(info.title, 'pi');
  assert.strictEqual(info.certFingerprint, undefined);
  assert.strictEqual(sessions.title, 'pi - ViewCraft');
  const rfb = FakeRfb.last;
  assert.strictEqual(rfb.creds.password, 'pw');

  call('session:pointer', { sid: 't1', mask: 1, x: 5, y: 6 });
  call('session:key', { sid: 't1', down: true, keysym: 0x61 });
  call('session:quality', { sid: 't1', preset: 'best' });
  call('session:refresh', { sid: 't1' });
  call('session:pointer', { sid: 'nope', mask: 1, x: 0, y: 0 }); // unknown tabs are ignored
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(rfb.calls.filter((c) => c[0] !== 'clipboard'), [['pointer', 1, 5, 6], ['key', true, 0x61], ['quality', 'best'], ['refresh', false]]);
  assert.deepStrictEqual(rfb.calls.find((c) => c[0] === 'clipboard'), ['clipboard', 'local text']); // sent on activate

  rfb.emit('update', [{ op: 'x' }]);
  rfb.emit('clipboard', 'remote text');
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(sent.find((m) => m[0] === 'session:update'), ['session:update', { sid: 't1', ops: [{ op: 'x' }] }]);
  assert.deepStrictEqual(clip.writes, ['remote text']);

  rfb.bytes = 125000;
  sessions.stats(sessions.map.get('t1'));
  rfb.emit('rtt', 12);
  sessions.stats(sessions.map.get('t1'));
  const stats = sent.filter((m) => m[0] === 'session:stats').map((m) => m[1]);
  assert.deepStrictEqual(stats, [{ sid: 't1', kbps: 1000, rtt: null }, { sid: 't1', kbps: 0, rtt: 12 }]);

  rfb.emit('closed', 'Server went away');
  assert.deepStrictEqual(sent.at(-1), ['session:closed', { sid: 't1', reason: 'Server went away' }]);
  assert.strictEqual(sessions.map.size, 0);
  assert.strictEqual(sessions.title, 'ViewCraft');
  sessions.dispose();
});

test('disconnect closes the session; failed connects clean up', async () => {
  const { sessions, call } = setup();
  await call('session:connect', { sid: 't1', address: 'pi.local' });
  const rfb = FakeRfb.last;
  call('session:disconnect', { sid: 't1' });
  assert.ok(rfb.closed);
  assert.strictEqual(sessions.map.size, 0);

  const bad = setup((o) => new FakeRfb({ ...o, fail: true }));
  await assert.rejects(bad.call('session:connect', { sid: 't2', address: 'x' }), /saved password didn't work/);
  assert.strictEqual(bad.sessions.map.size, 0);
  sessions.dispose();
  bad.sessions.dispose();
});

test('files need an SSH tunnel for VNC', async () => {
  const { sessions, call } = setup();
  await call('session:connect', { sid: 't1', address: 'pi.local' });
  await assert.rejects(call('files:list', { sid: 't1' }), /through SSH/);
  await assert.rejects(call('files:list', { sid: 'missing' }), /Not connected/);
  sessions.dispose();
});

test('other session kinds plug in by name, saved computers pick their kind', async () => {
  class EchoSession extends RemoteSession {
    static get kind() {
      return 'echo-test';
    }
    async connect() {
      this.title = 'Echo';
      return { kind: 'echo-test', view: 'video', title: 'Echo', id: 'e1', width: 1, height: 1 };
    }
    pointer(...a) {
      (this.got = this.got || []).push(a);
    }
  }
  registerKind(EchoSession);
  assert.strictEqual(sessionClass('vnc'), VncSession);
  assert.strictEqual(sessionClass(undefined), VncSession);
  assert.throws(() => sessionClass('teleport'), /can't open "teleport"/);

  const { sessions, call, connections } = setup();
  connections.saved.push({ id: 'e1', address: '123 456 789', kind: 'echo-test' });
  const info = await call('session:connect', { sid: 't1', address: '123 456 789' });
  assert.strictEqual(info.view, 'video');
  call('session:pointer', { sid: 't1', mask: 0, x: 1, y: 2 });
  assert.deepStrictEqual(sessions.map.get('t1').session.got, [[0, 1, 2]]);
  await assert.rejects(call('files:list', { sid: 't1' }), /not available/);
  sessions.dispose();
});
