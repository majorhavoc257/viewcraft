'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const crypto = require('crypto');
const { desEncryptBlock, vncAuthResponse } = require('../src/main/vnc/des');
const { modPow, toBuf } = require('../src/main/vnc/auth');
const { RfbClient, pickSecurity } = require('../src/main/vnc/client');
const { Reader } = require('../src/main/vnc/reader');

test('DES matches the standard test vector', () => {
  const out = desEncryptBlock(Buffer.from('133457799BBCDFF1', 'hex'), Buffer.from('0123456789ABCDEF', 'hex'));
  assert.strictEqual(out.toString('hex'), '85e813540f0ab405');
});

test('VNC auth only uses the first 8 password characters', () => {
  const ch = crypto.randomBytes(16);
  assert.deepStrictEqual(vncAuthResponse('password-long', ch), vncAuthResponse('password', ch));
  assert.notDeepStrictEqual(vncAuthResponse('passwor', ch), vncAuthResponse('password', ch));
});

test('security choice prefers no password, then encrypted logins, then Mac login, then VNC password', () => {
  assert.strictEqual(pickSecurity([2, 1]), 1);
  assert.strictEqual(pickSecurity([2, 30]), 30);
  assert.strictEqual(pickSecurity([19, 2]), 19);
  assert.strictEqual(pickSecurity([19]), 19);
  assert.strictEqual(pickSecurity([5, 6, 2]), 5);
  assert.strictEqual(pickSecurity([13]), 0);
});

// A tiny fake VNC server: greets, runs one security type, then sends a 4x2 screen as Raw.
function fakeServer({ version = '003.008', security, check }) {
  return new Promise((resolve) => {
    const srv = net.createServer(async (sock) => {
      const r = new Reader(sock);
      try {
        sock.write(`RFB ${version}\n`);
        await r.read(12);
        sock.write(Buffer.from([1, security]));
        await r.read(1);
        const ok = await check(sock, r);
        const res = Buffer.alloc(4);
        res.writeUInt32BE(ok ? 0 : 1);
        sock.write(res);
        if (!ok) {
          const msg = Buffer.from('Authentication failed');
          const len = Buffer.alloc(4);
          len.writeUInt32BE(msg.length);
          sock.write(Buffer.concat([len, msg]));
          return sock.end();
        }
        await r.read(1); // ClientInit
        const init = Buffer.alloc(24);
        init.writeUInt16BE(4, 0);
        init.writeUInt16BE(2, 2);
        init.writeUInt32BE(4, 20);
        sock.write(Buffer.concat([init, Buffer.from('test')]));
        await r.read(20); // SetPixelFormat
        const encHead = await r.read(4);
        await r.read(encHead.readUInt16BE(2) * 4);
        await r.read(10); // update request
        const head = Buffer.alloc(4 + 12);
        head.writeUInt16BE(1, 2);
        head.writeUInt16BE(4, 8);
        head.writeUInt16BE(2, 10);
        const px = Buffer.alloc(4 * 2 * 4);
        for (let i = 0; i < 8; i++) px.set([10 * i, 1, 2, 0], i * 4);
        sock.write(Buffer.concat([head, px]));
      } catch {
        /* client went away */
      }
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

async function connectTo(srv, creds = {}) {
  const c = new RfbClient({ host: '127.0.0.1', port: srv.address().port, getCredentials: async () => creds });
  const updated = new Promise((resolve) => c.on('update', resolve));
  const info = await c.connect();
  return { c, info, updated };
}

test('connects without a password and decodes a Raw rectangle', async () => {
  const srv = await fakeServer({ security: 1, check: async () => true });
  const { c, info, updated } = await connectTo(srv);
  assert.deepStrictEqual(info, { name: 'test', width: 4, height: 2, security: 'none', certFingerprint: '' });
  const ops = await updated;
  assert.strictEqual(ops[0].t, 'img');
  assert.deepStrictEqual([...ops[0].data.subarray(4, 8)], [10, 1, 2, 255]);
  c.close();
  srv.close();
});

test('VNC password login, right and wrong', async () => {
  const challenge = crypto.randomBytes(16);
  const srv = await fakeServer({
    security: 2,
    check: async (sock, r) => {
      sock.write(challenge);
      const resp = await r.read(16);
      return resp.equals(vncAuthResponse('secret', challenge));
    },
  });
  const ok = await connectTo(srv, { password: 'secret' });
  assert.strictEqual(ok.info.security, 'vnc');
  ok.c.close();
  await assert.rejects(connectTo(srv, { password: 'nope' }), (e) => e.code === 'AUTH_FAILED');
  srv.close();
});

test('Mac (ARD) login sends the username and password the server can decrypt', async () => {
  const prime = toBuf(BigInt('0x' + 'f'.repeat(31) + 'd'), 16); // small prime-ish modulus is fine for a round trip
  const p = BigInt('0x' + prime.toString('hex'));
  const priv = 12345678901234567n;
  const srvPub = toBuf(modPow(2n, priv, p), 16);
  let got = null;
  const srv = await fakeServer({
    version: '003.889',
    security: 30,
    check: async (sock, r) => {
      const head = Buffer.alloc(4);
      head.writeUInt16BE(2, 0);
      head.writeUInt16BE(16, 2);
      sock.write(Buffer.concat([head, prime, srvPub]));
      const enc = await r.read(128);
      const clientPub = BigInt('0x' + (await r.read(16)).toString('hex'));
      const key = crypto.createHash('md5').update(toBuf(modPow(clientPub, priv, p), 16)).digest();
      const d = crypto.createDecipheriv('aes-128-ecb', key, null);
      d.setAutoPadding(false);
      const plain = Buffer.concat([d.update(enc), d.final()]);
      got = { user: plain.subarray(0, plain.indexOf(0)).toString(), pass: plain.subarray(64, plain.indexOf(0, 64)).toString() };
      return true;
    },
  });
  const { c, info } = await connectTo(srv, { username: 'daniel', password: 'hunter2' });
  assert.strictEqual(info.security, 'ard');
  assert.deepStrictEqual(got, { user: 'daniel', pass: 'hunter2' });
  c.close();
  srv.close();
});
