'use strict';
// Opens a TCP connection and reads the 12-byte RFB greeting ("RFB 003.008\n") that every
// VNC server sends first. Used to check an address before the full viewer connects.
const net = require('net');

function probe(host, port, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    let buf = Buffer.alloc(0);
    const done = (err, val) => {
      sock.destroy();
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };
    const timer = setTimeout(() => done(new Error(`${host}:${port} didn't answer within ${timeoutMs / 1000} seconds.`)), timeoutMs);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 12) return;
      const m = buf.subarray(0, 12).toString('latin1').match(/^RFB (\d{3})\.(\d{3})\n$/);
      if (!m) return done(new Error(`${host}:${port} answered, but it isn't a VNC server.`));
      done(null, { major: Number(m[1]), minor: Number(m[2]) });
    });
    sock.on('error', (e) => done(new Error(friendlyNetError(e, host, port))));
    sock.on('close', () => done(new Error(`${host}:${port} closed the connection before saying hello.`)));
  });
}

function friendlyNetError(e, host, port) {
  switch (e.code) {
    case 'ECONNREFUSED':
      return `${host} refused the connection on port ${port}. Is the VNC server running?`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `Couldn't find a computer called "${host}".`;
    case 'ETIMEDOUT':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `Couldn't reach ${host}. Check that it's on and on the same network.`;
    default:
      return e.message;
  }
}

module.exports = { probe, friendlyNetError };
