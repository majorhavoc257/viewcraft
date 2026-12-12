'use strict';
// Smaller features that live in the main process: Wake-on-LAN, importing .vnc files, saving
// screenshots and recordings, and screen thumbnails for the home page.
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const net = require('net');

// ---------------------------------------------------------------------------
// Wake-on-LAN: 6 x 0xFF then the MAC address 16 times, broadcast over UDP.
// ---------------------------------------------------------------------------
function magicPacket(mac) {
  const hex = String(mac).replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) throw new Error('That MAC address isn\'t valid.');
  const m = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(m)]);
}

function wake(mac, host) {
  const packet = magicPacket(mac);
  const targets = ['255.255.255.255'];
  if (net.isIPv4(host)) targets.push(host.replace(/\.\d+$/, '.255'));
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    sock.on('error', (e) => {
      sock.close();
      reject(new Error(`Couldn't send the wake-up signal: ${e.message}`));
    });
    sock.bind(() => {
      sock.setBroadcast(true);
      let left = targets.length * 2;
      const done = () => {
        if (--left === 0) {
          sock.close();
          resolve(true);
        }
      };
      for (const t of targets) for (const port of [9, 7]) sock.send(packet, port, t, done);
    });
  });
}

// ---------------------------------------------------------------------------
// .vnc connection files from RealVNC, TightVNC and UltraVNC viewers.
// RealVNC writes "Host=name:display"; TightVNC and UltraVNC write [connection] host= and port=.
// ---------------------------------------------------------------------------
function parseVncFile(text, fileName) {
  const keys = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][\w.]*)\s*=\s*(.*?)\s*$/);
    if (m) keys[m[1].toLowerCase()] = m[2];
  }
  let host = keys.host || keys.hostname || keys.server || '';
  if (!host) return null;
  const port = Number(keys.port);
  if (port && !/:/.test(host)) host = port === 5900 ? host : `${host}::${port}`;
  const name = keys.friendlyname || keys.name || String(fileName).split(/[\\/]/).pop().replace(/\.vnc$/i, '');
  return { address: host, name, username: keys.username || '' };
}

// ---------------------------------------------------------------------------
// Files: screenshots go to Pictures\ViewCraft, recordings to Videos\ViewCraft.
// ---------------------------------------------------------------------------
function safeName(s) {
  return String(s || 'ViewCraft').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60).trim() || 'ViewCraft';
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

function uniquePath(dir, base, ext) {
  let f = path.join(dir, `${base}.${ext}`);
  for (let i = 2; fs.existsSync(f); i++) f = path.join(dir, `${base} (${i}).${ext}`);
  return f;
}

module.exports = { magicPacket, wake, parseVncFile, safeName, stamp, uniquePath };
