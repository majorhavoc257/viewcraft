'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { start, newKeys, device } = require('./helpers');

test('a new PC enrolls with the code, gets a 9-digit ID, and keeps it', async () => {
  const s = await start();
  const keys = newKeys();
  const a = await device(s.url, keys, { enroll: 'letmein', name: 'Office PC' });
  const w = await a.next((m) => m.type === 'welcome');
  assert.match(w.id, /^[1-9]\d{8}$/);
  assert.strictEqual(w.name, 'Office PC');
  a.close();
  await a.closed;
  const again = await device(s.url, keys); // no code needed the second time
  const w2 = await again.next((m) => m.type === 'welcome');
  assert.strictEqual(w2.id, w.id);
  again.close();
  await s.stop();
});

test('unknown PCs without the right code are refused', async () => {
  const s = await start();
  const a = await device(s.url, newKeys(), { enroll: 'wrong' });
  const e = await a.next();
  assert.strictEqual(e.code, 'unknown-device');
  assert.strictEqual((await a.closed).code, 4000);
  assert.strictEqual(s.devices.count(), 0);
  await s.stop();
});

test('a bad signature is refused', async () => {
  const s = await start();
  const a = await device(s.url, newKeys(), { enroll: 'letmein', badSig: true });
  assert.strictEqual((await a.next()).code, 'bad-signature');
  await s.stop();
});

test('hello attempts are rate-limited per address', async () => {
  const s = await start();
  const codes = [];
  for (let i = 0; i < 12; i++) {
    const a = await device(s.url, newKeys(), { enroll: 'wrong' });
    codes.push((await a.next()).code);
    await a.closed;
  }
  assert.deepStrictEqual(codes.slice(0, 10), Array(10).fill('unknown-device'));
  assert.deepStrictEqual(codes.slice(10), ['rate-limited', 'rate-limited']);
  await s.stop();
});

test('lookup and signal pass messages between two PCs', async () => {
  const s = await start();
  const ka = newKeys();
  const kb = newKeys();
  const a = await device(s.url, ka, { enroll: 'letmein', name: 'Viewer' });
  const b = await device(s.url, kb, { enroll: 'letmein', name: 'Host' });
  const wa = await a.next((m) => m.type === 'welcome');
  const wb = await b.next((m) => m.type === 'welcome');

  a.send({ type: 'lookup', rid: 1, id: wb.id.replace(/(\d{3})/g, '$1 ') });
  const l = await a.next((m) => m.type === 'lookup');
  assert.deepStrictEqual(l, { type: 'lookup', rid: 1, id: wb.id, online: true, name: 'Host', publicKey: kb.publicKey });

  a.send({ type: 'signal', to: wb.id, data: { kind: 'offer', sdp: 'v=0' }, sig: 'abc' });
  const sig = await b.next((m) => m.type === 'signal');
  assert.deepStrictEqual(sig, { type: 'signal', from: wa.id, fromKey: ka.publicKey, fromName: 'Viewer', data: { kind: 'offer', sdp: 'v=0' }, sig: 'abc' });

  b.close();
  await b.closed;
  a.send({ type: 'signal', to: wb.id, data: {}, rid: 7 });
  const off = await a.next((m) => m.type === 'error');
  assert.strictEqual(off.code, 'offline');
  assert.strictEqual(off.rid, 7);

  a.send({ type: 'lookup', rid: 2, id: '000000000' });
  assert.strictEqual((await a.next((m) => m.rid === 2)).code, 'not-found');
  a.close();
  await s.stop();
});

test('signing in again replaces the older connection', async () => {
  const s = await start();
  const keys = newKeys();
  const a1 = await device(s.url, keys, { enroll: 'letmein' });
  await a1.next((m) => m.type === 'welcome');
  const a2 = await device(s.url, keys);
  await a2.next((m) => m.type === 'welcome');
  assert.strictEqual((await a1.next((m) => m.type === 'error')).code, 'replaced');
  await a1.closed;
  assert.strictEqual(s.hub.online.size, 1);
  a2.close();
  await s.stop();
});

test('welcome and ice carry short-lived TURN credentials', async () => {
  const s = await start({ turnSecret: 's3cret', turnUrls: ['turn:turn.example.com:3478?transport=udp'], stunUrls: ['stun:turn.example.com:3478'] });
  const a = await device(s.url, newKeys(), { enroll: 'letmein' });
  const w = await a.next((m) => m.type === 'welcome');
  assert.strictEqual(w.iceServers.length, 2);
  assert.deepStrictEqual(w.iceServers[0], { urls: ['stun:turn.example.com:3478'] });
  const t = w.iceServers[1];
  assert.match(t.username, new RegExp(`^\\d+:${w.id}$`));
  assert.ok(Number(t.username.split(':')[0]) > Date.now() / 1000 + 590);
  a.send({ type: 'ice', rid: 3 });
  assert.strictEqual((await a.next((m) => m.type === 'ice')).iceServers.length, 2);
  a.close();
  await s.stop();
});

test('garbage and unknown messages get errors', async () => {
  const s = await start();
  const a = await device(s.url, newKeys(), { enroll: 'letmein' });
  await a.next((m) => m.type === 'welcome');
  a.send({ type: 'nope', rid: 9 });
  assert.strictEqual((await a.next((m) => m.rid === 9)).code, 'unknown-type');
  a.ws.send('not json');
  assert.strictEqual((await a.next((m) => m.type === 'error')).code, 'bad-message');
  await a.closed;
  await s.stop();
});

test('health JSON and page', async () => {
  const s = await start({ turnSecret: 'x', turnUrls: ['turn:127.0.0.1:3478'] }, async () => true);
  const a = await device(s.url, newKeys(), { enroll: 'letmein' });
  await a.next((m) => m.type === 'welcome');
  const h = await (await fetch(`${s.http}/health`)).json();
  assert.strictEqual(h.ok, true);
  assert.strictEqual(h.online, 1);
  assert.strictEqual(h.registered, 1);
  assert.deepStrictEqual(h.turn, { configured: true, answering: true, probe: '127.0.0.1:3478', ttl: 600, address: '127.0.0.1' });
  const page = await (await fetch(`${s.http}/`)).text();
  assert.match(page, /PCs online<\/span><span class="value">1</);
  assert.match(page, /Answering at 127\.0\.0\.1:3478/);
  assert.strictEqual((await fetch(`${s.http}/nope`)).status, 404);
  a.close();
  await s.stop();
});

test('health follows TURN changes made while running (all-in-one image)', async () => {
  const seen = [];
  const s = await start({ turnSecret: 'x', turnUrls: ['turn:203.0.113.7:3478'], turnProbe: '192.168.1.10:3478', tunnel: { state: 'ok', text: 'Connected' } }, async (h, p) => (seen.push(`${h}:${p}`), true));
  let h = await (await fetch(`${s.http}/health`)).json();
  assert.strictEqual(h.turn.probe, '192.168.1.10:3478');
  assert.strictEqual(h.turn.address, '203.0.113.7');
  assert.deepStrictEqual(h.tunnel, { state: 'ok', text: 'Connected' });
  s.hub.config.turnUrls = ['turn:198.51.100.2:3478'];
  h = await (await fetch(`${s.http}/health`)).json();
  assert.strictEqual(h.turn.address, '198.51.100.2');
  const page = await (await fetch(`${s.http}/`)).text();
  assert.match(page, /Cloudflare Tunnel/);
  assert.match(page, /198\.51\.100\.2/);
  await s.stop();
});

test('health reports 503 when TURN stops answering', async () => {
  const s = await start({ turnSecret: 'x', turnUrls: ['turn:127.0.0.1:3478'] }, async () => false);
  const r = await fetch(`${s.http}/health`);
  assert.strictEqual(r.status, 503);
  assert.strictEqual((await r.json()).turn.answering, false);
  await s.stop();
});
