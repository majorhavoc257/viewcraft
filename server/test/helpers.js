'use strict';
const crypto = require('crypto');
const WebSocket = require('ws');
const { Devices } = require('../src/db');
const { createServer } = require('../src/server');
const { HELLO_PREFIX } = require('../src/hub');

function config(over = {}) {
  return { port: 0, host: '127.0.0.1', enrollToken: 'letmein', turnSecret: '', turnUrls: [], stunUrls: [], turnTtl: 600, trustProxy: false, publicName: 'Test', ...over };
}

async function start(over = {}, probe) {
  const devices = new Devices(':memory:');
  const quiet = { info() {}, warn() {}, error() {} };
  const { server, hub } = createServer({ devices, config: config(over), log: quiet, probe });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `ws://127.0.0.1:${server.address().port}`;
  const http = `http://127.0.0.1:${server.address().port}`;
  return { server, hub, devices, url, http, stop: () => new Promise((r) => server.close(r)) };
}

function newKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return { privateKey, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}

// A test device: connects, answers the challenge, collects messages.
function device(url, keys, { enroll, name = 'PC', badSig = false } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    const inbox = [];
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw);
      if (m.type === 'challenge') {
        const sig = crypto.sign(null, Buffer.from(HELLO_PREFIX + (badSig ? 'x' : m.nonce)), keys.privateKey).toString('base64');
        ws.send(JSON.stringify({ type: 'hello', publicKey: keys.publicKey, name, sig, enroll }));
        return;
      }
      const i = waiters.findIndex((w) => w.pred(m));
      if (i >= 0) waiters.splice(i, 1)[0].resolve(m);
      else inbox.push(m);
    });
    const api = {
      ws,
      send: (m) => ws.send(JSON.stringify(m)),
      next(pred = () => true, ms = 2000) {
        const i = inbox.findIndex(pred);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const t = setTimeout(() => rej(new Error('timed out waiting for message')), ms);
          waiters.push({ pred, resolve: (m) => (clearTimeout(t), res(m)) });
        });
      },
      closed: new Promise((r) => ws.on('close', (code, reason) => r({ code, reason: reason.toString() }))),
      close: () => ws.close(),
    };
    ws.on('open', () => resolve(api));
  });
}

module.exports = { start, newKeys, device, config };
