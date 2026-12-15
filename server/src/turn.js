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

// Sends a STUN Binding Request over UDP. Resolves the Binding Success response (a Buffer), or null on timeout/error.
function stunRequest(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const tid = crypto.randomBytes(12);
    const req = Buffer.alloc(20);
    req.writeUInt16BE(0x0001, 0); // Binding Request
    req.writeUInt16BE(0, 2);
    req.writeUInt32BE(0x2112a442, 4); // magic cookie
    tid.copy(req, 8);
    let done = false;
    const finish = (msg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        sock.close();
      } catch {}
      resolve(msg);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on('error', () => finish(null));
    sock.on('message', (msg) => {
      if (msg.length >= 20 && msg.readUInt16BE(0) === 0x0101 && msg.subarray(8, 20).equals(tid)) finish(msg);
    });
    sock.send(req, port, host, (err) => err && finish(null));
  });
}

// Resolves true if the STUN server at host:port answers.
async function stunProbe(host, port, timeoutMs = 1500) {
  return !!(await stunRequest(host, port, timeoutMs));
}

// The IPv4 address a STUN response says the request came from (XOR-MAPPED-ADDRESS, or MAPPED-ADDRESS), or null.
function mappedAddress(msg) {
  if (!msg || msg.length < 20) return null;
  const end = Math.min(msg.length, 20 + msg.readUInt16BE(2));
  let plain = null;
  for (let i = 20; i + 4 <= end; ) {
    const type = msg.readUInt16BE(i);
    const len = msg.readUInt16BE(i + 2);
    const v = msg.subarray(i + 4, i + 4 + len);
    if ((type === 0x0020 || type === 0x0001) && len >= 8 && v[1] === 0x01) {
      const b = Buffer.from(v.subarray(4, 8));
      if (type === 0x0020) for (let k = 0; k < 4; k++) b[k] ^= msg[4 + k];
      const ip = Array.from(b).join('.');
      if (type === 0x0020) return ip;
      plain = ip;
    }
    i += 4 + len + ((4 - (len % 4)) % 4);
  }
  return plain;
}

// This network's public IPv4 address as a public STUN server sees it, or null.
async function publicIp(servers = ['stun.cloudflare.com:3478', 'stun.l.google.com:19302'], timeoutMs = 2000) {
  for (const s of servers) {
    const i = s.lastIndexOf(':');
    const ip = mappedAddress(await stunRequest(s.slice(0, i), Number(s.slice(i + 1)), timeoutMs));
    if (ip) return ip;
  }
  return null;
}

module.exports = { turnCredentials, iceServers, parseIceUrl, stunProbe, stunRequest, mappedAddress, publicIp };
