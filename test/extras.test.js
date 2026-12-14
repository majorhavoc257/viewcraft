'use strict';
// Phase 5 extras on the shared PC: files for the viewer, clipboard both ways, monitor switching.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { HostFiles } = require('../src/main/host/files');
const { HostService } = require('../src/main/host/service');
const { WebRtcSession } = require('../src/main/session/webrtc');

function tmpHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vc-files-'));
  fs.mkdirSync(path.join(home, 'Desktop'));
  fs.mkdirSync(path.join(home, 'Docs'));
  fs.writeFileSync(path.join(home, 'notes.txt'), 'hello');
  fs.writeFileSync(path.join(home, '.hidden'), 'x');
  return home;
}

test('files: lists folders first, hides dot files, knows the parent', async () => {
  const home = tmpHome();
  const f = new HostFiles({ home });
  const r = await f.list();
  assert.strictEqual(r.path, home);
  assert.deepStrictEqual(r.entries.map((e) => [e.name, e.dir]), [['Desktop', true], ['Docs', true], ['notes.txt', false]]);
  assert.strictEqual(r.parent, path.dirname(home));
  assert.strictEqual(r.sep, path.sep);
  const root = await f.list(path.parse(home).root);
  assert.strictEqual(root.parent, '');
});

test('files: reads in chunks and refuses folders', async () => {
  const home = tmpHome();
  const f = new HostFiles({ home });
  const big = Buffer.alloc(200 * 1024, 7);
  fs.writeFileSync(path.join(home, 'big.bin'), big);
  const st = await f.stat(path.join(home, 'big.bin'));
  assert.strictEqual(st.size, big.length);
  const parts = [];
  for (let off = 0; off < st.size; ) {
    const c = await f.read(st.path, off, 64 * 1024);
    parts.push(c);
    off += c.length;
  }
  assert.ok(Buffer.concat(parts).equals(big));
  await assert.rejects(f.stat(path.join(home, 'Docs')), /Only files/);
});

test('files: uploads land on the Desktop with a free, safe name; cancelled ones are removed', async () => {
  const home = tmpHome();
  const f = new HostFiles({ home });
  fs.writeFileSync(path.join(home, 'Desktop', 'a.txt'), 'old');
  const w = await f.openWrite('', '..\\..\\a.txt');
  assert.strictEqual(w.path, path.join(home, 'Desktop', 'a (2).txt'));
  await f.write(w.handle, new Uint8Array([104, 105]));
  assert.strictEqual(await f.closeWrite(w.handle, true), w.path);
  assert.strictEqual(fs.readFileSync(w.path, 'utf8'), 'hi');
  const w2 = await f.openWrite(path.join(home, 'Docs'), 'b.txt');
  await f.write(w2.handle, Buffer.from('x'));
  await f.closeAll();
  assert.ok(!fs.existsSync(w2.path));
  await assert.rejects(f.write(w2.handle, Buffer.from('y')), /closed/);
});

function hostWithPeer() {
  let clip = 'before';
  const writes = [];
  const host = new HostService({
    identity: { name: 'PC', fingerprint: 'x', publicKey: 'k' },
    settings: { get: () => false, set: () => {} },
    injector: { kind: 'test', pointer() {}, key() {}, releaseAll() {} },
    clipboard: { read: async () => clip, write: async (t) => writes.push(t) && (clip = t) },
    clipInterval: 10,
    closeConsent() {},
    hideActive() {},
  });
  const cap = new EventEmitter();
  cap.sent = [];
  cap.switched = [];
  cap.send = (m) => cap.sent.push(m);
  cap.switchScreen = (i) => cap.switched.push(i);
  cap.close = () => {};
  const peer = { ws: { readyState: 3, close() {} }, state: 'connected', capture: cap };
  host.peer = peer;
  return { host, peer, cap, writes, setClip: (t) => (clip = t) };
}

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test('clipboard: the viewer\'s text is written here and not echoed back; new text here goes to the viewer', async () => {
  const { host, peer, cap, writes, setClip } = hostWithPeer();
  host.watchClipboard(peer);
  await tick();
  assert.deepStrictEqual(cap.sent, [], 'what was on the clipboard before stays here');
  host.input(peer, { t: 'clip', text: 'from viewer' });
  await tick();
  assert.deepStrictEqual(writes, ['from viewer']);
  assert.deepStrictEqual(cap.sent, []);
  setClip('copied here');
  await tick();
  assert.deepStrictEqual(cap.sent, [{ t: 'clip', text: 'copied here' }]);
  host.endPeer(null);
  setClip('after');
  await tick();
  assert.strictEqual(cap.sent.length, 1, 'stops when the viewer leaves');
});

test('monitor choice goes to the capture', () => {
  const { host, peer, cap } = hostWithPeer();
  host.input(peer, { t: 'screen', index: 1 });
  assert.deepStrictEqual(cap.switched, [1]);
  host.endPeer(null);
});

test('viewer session passes clipboard text out and in', () => {
  const s = new WebRtcSession({ sid: 's1', address: '127.0.0.1', connections: {}, identity: {} });
  const out = [];
  const into = [];
  s.on('clip-out', (t) => out.push(t));
  s.on('clipboard', (t) => into.push(t));
  s.clipboard('local');
  s.clipIn('remote');
  assert.deepStrictEqual(out, ['local']);
  assert.deepStrictEqual(into, ['remote']);
});
