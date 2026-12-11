'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { probe } = require('../src/main/probe');

function server(greeting) {
  return new Promise((resolve) => {
    const s = net.createServer((c) => c.write(greeting));
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

test('reads the RFB version from a VNC server', async () => {
  const s = await server('RFB 003.008\n');
  const v = await probe('127.0.0.1', s.address().port);
  assert.deepStrictEqual(v, { major: 3, minor: 8 });
  s.close();
});

test('rejects a server that is not VNC', async () => {
  const s = await server('SSH-2.0-OpenSSH_9.6\r\n');
  await assert.rejects(probe('127.0.0.1', s.address().port), /isn't a VNC server/);
  s.close();
});

test('explains a refused connection', async () => {
  const s = await server('');
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  await assert.rejects(probe('127.0.0.1', port), /refused/);
});
