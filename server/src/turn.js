'use strict';
// TURN credentials in coturn's shared-secret mode (use-auth-secret), and a STUN probe for the health page.
const crypto = require('crypto');
const dgram = require('dgram');
const net = require('net');

// username = "<expiry unix seconds>:<device id>", credential = base64(HMAC-SHA1(secret, username)).
function turnCredentials(secret, deviceId, ttlSeconds, nowMs = Date.now()) {
  const username = `${Math.floor(nowMs / 1000) + ttlSeconds}:${deviceId}`;
  const credential = crypto.createHmac('sha1', secret).update(username).digest('base64');
  return { username, credential, ttl: ttlSeconds };
}

// RTCPeerConnection iceServers for a device.
function iceServers(config, deviceId) {
  const out = [];
  if (config.stunUrls.length) out.push({ urls: config.stunUrls });
  if (config.turnUrls.length && config.turnSecret) {
    const c = turnCredentials(config.turnSecret, deviceId, config.turnTtl);
    out.push({ urls: config.turnUrls, username: c.username, credential: c.credential });
  }
  return out;
}

// "turn:home.example.com:3478?transport=udp" -> { host, port }
function parseIceUrl(url) {
  const m = /^(?:stuns?|turns?):(\[[^\]]+\]|[^:?]+)(?::(\d+))?/i.exec(String(url).trim());
  if (!m) return null;
  const host = m[1].replace(/^\[|\]$/g, '');
  const secure = /^(stuns|turns):/i.test(url);
  return { host, port: m[2] ? Number(m[2]) : secure ? 5349 : 3478 };
}

// Sends a STUN Binding Request over UDP and resolves true if any STUN Binding Success comes back.
function stunProbe(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const tid = crypto.randomBytes(12);
    const req = Buffer.alloc(20);
    req.writeUInt16BE(0x0001, 0); // Binding Request
    req.writeUInt16BE(0, 2);
    req.writeUInt32BE(0x2112a442, 4); // magic cookie
    tid.copy(req, 8);
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {}
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    sock.on('error', () => finish(false));
    sock.on('message', (msg) => {
      if (msg.length >= 20 && msg.readUInt16BE(0) === 0x0101 && msg.subarray(8, 20).equals(tid)) finish(true);
    });
    sock.send(req, port, host, (err) => err && finish(false));
  });
}

module.exports = { turnCredentials, iceServers, parseIceUrl, stunProbe };
