#!/usr/bin/env node
// Draws ViewCraft's app icon and writes PNG and ICO files.
// Pure Node, no image libraries: shapes are rasterised with 4x4 supersampling.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function png(size, pixels) {
  const crcTable = new Int32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c;
  });
  const crc = (buf) => {
    let c = -1;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    pixels.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

function ico(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  const dir = Buffer.alloc(16 * images.length);
  let offset = 6 + dir.length;
  images.forEach(({ size, data }, i) => {
    dir[i * 16] = size >= 256 ? 0 : size;
    dir[i * 16 + 1] = size >= 256 ? 0 : size;
    dir.writeUInt16LE(1, i * 16 + 4);
    dir.writeUInt16LE(32, i * 16 + 6);
    dir.writeUInt32LE(data.length, i * 16 + 8);
    dir.writeUInt32LE(offset, i * 16 + 12);
    offset += data.length;
  });
  return Buffer.concat([header, dir, ...images.map((x) => x.data)]);
}

// Signed distance helpers in a 0..1 coordinate space.
function roundRect(x, y, cx, cy, hw, hh, r) {
  const dx = Math.max(Math.abs(x - cx) - (hw - r), 0);
  const dy = Math.max(Math.abs(y - cy) - (hh - r), 0);
  return Math.hypot(dx, dy) - r;
}

function hex(c) {
  return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];
}

// Each layer: { inside(x, y) -> bool, color }
function render(size, layers) {
  const px = Buffer.alloc(size * size * 4);
  const S = 4;
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = (pxi + (sx + 0.5) / S) / size;
          const y = (py + (sy + 0.5) / S) / size;
          let col = null;
          let alpha = 0;
          for (const L of layers) {
            if (L.inside(x, y)) {
              col = L.rgb;
              alpha = 1;
            }
          }
          if (col) {
            r += col[0];
            g += col[1];
            b += col[2];
            a += alpha;
          }
        }
      }
      const i = (py * size + pxi) * 4;
      if (a > 0) {
        px[i] = Math.round(r / a);
        px[i + 1] = Math.round(g / a);
        px[i + 2] = Math.round(b / a);
      }
      px[i + 3] = Math.round((a / (S * S)) * 255);
    }
  }
  return px;
}

// ViewCraft's icon: a blue tile with a white monitor and a small cursor arrow on its screen.
function appIcon(size) {
  const small = size <= 24;
  const tile = (x, y) => roundRect(x, y, 0.5, 0.5, 0.46, 0.46, 0.2) <= 0;
  const bezel = (x, y) => roundRect(x, y, 0.5, 0.44, 0.3, 0.21, small ? 0.05 : 0.04) <= 0;
  const screen = (x, y) => roundRect(x, y, 0.5, 0.44, small ? 0.24 : 0.255, small ? 0.15 : 0.165, 0.02) <= 0;
  const stand = (x, y) => (x >= 0.45 && x <= 0.55 && y >= 0.64 && y <= 0.74) || roundRect(x, y, 0.5, 0.755, 0.16, 0.025, 0.02) <= 0;
  // Cursor arrow: a triangle with its tip at (ax, ay).
  const ax = 0.46;
  const ay = 0.34;
  const s = small ? 0.2 : 0.17;
  const arrow = (x, y) => {
    const u = (x - ax) / s;
    const v = (y - ay) / s;
    return u >= 0 && v >= 0 && v <= 0.85 && u <= v * 0.72;
  };
  const tail = (x, y) => {
    const u = (x - ax) / s;
    const v = (y - ay) / s;
    return v >= 0.6 && v <= 1.1 && Math.abs(u - (0.2 + (v - 0.6) * 0.5)) <= 0.09;
  };
  return render(size, [
    { rgb: hex('#2f6fec'), inside: tile },
    { rgb: hex('#ffffff'), inside: (x, y) => bezel(x, y) || stand(x, y) },
    { rgb: hex('#5a8dfa'), inside: screen },
    { rgb: hex('#ffffff'), inside: (x, y) => screen(x, y) && (arrow(x, y) || tail(x, y)) },
  ]);
}

function main() {
  const root = path.join(__dirname, '..');
  const build = path.join(root, 'build');
  const assets = path.join(root, 'src', 'assets');
  fs.mkdirSync(build, { recursive: true });
  fs.mkdirSync(assets, { recursive: true });
  const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  const imgs = sizes.map((s) => ({ size: s, data: png(s, appIcon(s)) }));
  fs.writeFileSync(path.join(build, 'icon.ico'), ico(imgs));
  fs.writeFileSync(path.join(build, 'icon.png'), png(512, appIcon(512)));
  fs.writeFileSync(path.join(assets, 'icon.ico'), ico(imgs));
  fs.writeFileSync(path.join(assets, 'icon.png'), png(256, appIcon(256)));
  console.log('icons written');
}

main();
