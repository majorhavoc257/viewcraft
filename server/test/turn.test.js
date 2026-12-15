'use strict';
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const dgram = require('dgram');
const { turnCredentials, parseIceUrl, stunProbe, mappedAddress, publicIp } = require('../src/turn');
const { loadConfig } = require('../src/config');
const { RateLimiter } = require('../src/ratelimit');

test('TURN credentials match coturn use-auth-secret', () => {
  const c = turnCredentials('secret', '123456789', 600, 1_700_000_000_000);
  assert.strictEqual(c.username, '1700000600:123456789');
  assert.strictEqual(c.credential, crypto.createHmac('sha1', 'secret').update('1700000600:123456789').digest('base64'));
});

test('ICE URLs parse', () => {
  assert.deepStrictEqual(parseIceUrl('turn:home.example.com:3478?transport=udp'), { host: 'home.example.com', port: 3478 });
  assert.deepStrictEqual(parseIceUrl('turns:home.example.com'), { host: 'home.example.com', port: 5349 });
  assert.deepStrictEqual(parseIceUrl('stun:[2001:db8::1]:3479'), { host: '2001:db8::1', port: 3479 });
  assert.strictEqual(parseIceUrl('http://x'), null);
});

test('config derives STUN from TURN', () => {
  const c = loadConfig({ TURN_URLS: 'turn:h.example:3478?transport=udp, turn:h.example:3478?transport=tcp, turns:h.example:5349', TURN_SECRET: 'x' });
  assert.deepStrictEqual(c.stunUrls, ['stun:h.example:3478']);
  assert.strictEqual(c.turnUrls.length, 3);
  assert.strictEqual(c.turnTtl, 600);
  assert.strictEqual(loadConfig({ TURN_TTL: '5' }).turnTtl, 60);
});

test('rate limiter refills over time', () => {
  let t = 0;
  const r = new RateLimiter({ rate: 1, burst: 2, now: () => t });
  assert.ok(r.take('a'));
  assert.ok(r.take('a'));
  assert.ok(!r.take('a'));
  t = 1000;
  assert.ok(r.take('a'));
  assert.ok(!r.take('a'));
  t = 10000;
  r.sweep();
  assert.strictEqual(r.buckets.size, 0);
});

test('STUN probe sees a binding response', async () => {
  const srv = dgram.createSocket('udp4');
  srv.on('message', (msg, rinfo) => {
    const res = Buffer.from(msg.subarray(0, 20));
    res.writeUInt16BE(0x0101, 0);
    srv.send(res, rinfo.port, rinfo.address);
  });
  await new Promise((r) => srv.bind(0, '127.0.0.1', r));
  assert.strictEqual(await stunProbe('127.0.0.1', srv.address().port), true);
  srv.close();
  const dead = dgram.createSocket('udp4');
  await new Promise((r) => dead.bind(0, '127.0.0.1', r));
  const port = dead.address().port; // bound but silent
  assert.strictEqual(await stunProbe('127.0.0.1', port, 300), false);
  dead.close();
});

// A STUN server that answers with XOR-MAPPED-ADDRESS 203.0.113.7:40000.
function fakeStun() {
  const srv = dgram.createSocket('udp4');
  srv.on('message', (msg, rinfo) => {
    const res = Buffer.alloc(32);
    res.writeUInt16BE(0x0101, 0);
    res.writeUInt16BE(12, 2);
    msg.copy(res, 4, 4, 20); // cookie + transaction id
    res.writeUInt16BE(0x0020, 20);
    res.writeUInt16BE(8, 22);
    res[25] = 0x01;
    res.writeUInt16BE(40000 ^ 0x2112, 26);
    [203, 0, 113, 7].forEach((b, k) => (res[28 + k] = b ^ res[4 + k]));
    srv.send(res, rinfo.port, rinfo.address);
  });
  return new Promise((r) => srv.bind(0, '127.0.0.1', () => r(srv)));
}

test('public IP comes from the STUN mapped address', async () => {
  const srv = await fakeStun();
  const dead = dgram.createSocket('udp4');
  await new Promise((r) => dead.bind(0, '127.0.0.1', r));
  const deadPort = dead.address().port;
  dead.close();
  assert.strictEqual(await publicIp([`127.0.0.1:${deadPort}`, `127.0.0.1:${srv.address().port}`], 300), '203.0.113.7');
  srv.close();
});

test('mapped address ignores junk', () => {
  assert.strictEqual(mappedAddress(null), null);
  assert.strictEqual(mappedAddress(Buffer.alloc(20)), null);
});
