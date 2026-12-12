'use strict';
// Rectangle decoders. The client asks for 32-bit pixels laid out as R, G, B, unused, so a
// decoded rectangle is an RGBA buffer once the fourth byte is set to 255.
const pako = require('pako');

const ENC = {
  RAW: 0,
  COPYRECT: 1,
  RRE: 2,
  HEXTILE: 5,
  TIGHT: 7,
  ZRLE: 16,
  // Pseudo-encodings
  CURSOR: -239,
  DESKTOP_SIZE: -223,
  LAST_RECT: -224,
  EXT_DESKTOP_SIZE: -308,
  FENCE: -312,
  JPEG_QUALITY_0: -32, // -32 + quality (0-9)
  COMPRESS_LEVEL_0: -256, // -256 + level (0-9)
};

function opaque(buf) {
  for (let i = 3; i < buf.length; i += 4) buf[i] = 255;
  return buf;
}

async function raw(r, x, y, w, h) {
  const data = Buffer.from(await r.read(w * h * 4)); // copy: the reader may hand out a view of a shared chunk
  return { t: 'img', x, y, w, h, data: opaque(data) };
}

async function copyRect(r, x, y, w, h) {
  const b = await r.read(4);
  return { t: 'copy', sx: b.readUInt16BE(0), sy: b.readUInt16BE(2), x, y, w, h };
}

function fillRect(buf, stride, x, y, w, h, c0, c1, c2) {
  for (let j = y; j < y + h; j++) {
    let o = (j * stride + x) * 4;
    for (let i = 0; i < w; i++, o += 4) {
      buf[o] = c0;
      buf[o + 1] = c1;
      buf[o + 2] = c2;
      buf[o + 3] = 255;
    }
  }
}

async function rre(r, x, y, w, h) {
  const n = await r.u32();
  const bg = await r.read(4);
  const buf = Buffer.allocUnsafe(w * h * 4);
  fillRect(buf, w, 0, 0, w, h, bg[0], bg[1], bg[2]);
  const subs = await r.read(n * 12);
  for (let i = 0; i < n; i++) {
    const o = i * 12;
    fillRect(buf, w, subs.readUInt16BE(o + 4), subs.readUInt16BE(o + 6), subs.readUInt16BE(o + 8), subs.readUInt16BE(o + 10), subs[o], subs[o + 1], subs[o + 2]);
  }
  return { t: 'img', x, y, w, h, data: buf };
}

async function hextile(r, x, y, w, h) {
  const buf = Buffer.allocUnsafe(w * h * 4);
  let bg = [0, 0, 0];
  let fg = [0, 0, 0];
  for (let ty = 0; ty < h; ty += 16) {
    const th = Math.min(16, h - ty);
    for (let tx = 0; tx < w; tx += 16) {
      const tw = Math.min(16, w - tx);
      const sub = await r.u8();
      if (sub & 1) {
        const px = await r.read(tw * th * 4);
        for (let j = 0; j < th; j++) {
          const dst = ((ty + j) * w + tx) * 4;
          px.copy(buf, dst, j * tw * 4, (j + 1) * tw * 4);
          for (let i = 3; i < tw * 4; i += 4) buf[dst + i] = 255;
        }
        continue;
      }
      if (sub & 2) {
        const b = await r.read(4);
        bg = [b[0], b[1], b[2]];
      }
      if (sub & 4) {
        const b = await r.read(4);
        fg = [b[0], b[1], b[2]];
      }
      fillRect(buf, w, tx, ty, tw, th, bg[0], bg[1], bg[2]);
      if (sub & 8) {
        const n = await r.u8();
        const coloured = (sub & 16) !== 0;
        const data = await r.read(n * (coloured ? 6 : 2));
        let o = 0;
        for (let k = 0; k < n; k++) {
          let c = fg;
          if (coloured) {
            c = [data[o], data[o + 1], data[o + 2]];
            o += 4;
          }
          const xy = data[o];
          const wh = data[o + 1];
          o += 2;
          fillRect(buf, w, tx + (xy >> 4), ty + (xy & 15), (wh >> 4) + 1, (wh & 15) + 1, c[0], c[1], c[2]);
        }
      }
    }
  }
  return { t: 'img', x, y, w, h, data: buf };
}

// ZRLE keeps one zlib stream for the whole connection, so each client gets its own decoder.
class ZrleDecoder {
  constructor() {
    this.inflator = new pako.Inflate();
    this.out = [];
    this.inflator.onData = (chunk) => this.out.push(chunk);
  }

  inflate(data) {
    this.out = [];
    this.inflator.push(data, pako.constants.Z_SYNC_FLUSH);
    if (this.inflator.err) throw new Error(`ZRLE data is damaged (${this.inflator.msg}).`);
    return Buffer.concat(this.out.map((c) => Buffer.from(c.buffer, c.byteOffset, c.length)));
  }

  async decode(r, x, y, w, h) {
    const len = await r.u32();
    const d = this.inflate(await r.read(len));
    const buf = Buffer.allocUnsafe(w * h * 4);
    let p = 0;
    const palette = new Uint8Array(128 * 3);
    for (let ty = 0; ty < h; ty += 64) {
      const th = Math.min(64, h - ty);
      for (let tx = 0; tx < w; tx += 64) {
        const tw = Math.min(64, w - tx);
        const sub = d[p++];
        if (sub === 0) {
          for (let j = 0; j < th; j++) {
            let o = ((ty + j) * w + tx) * 4;
            for (let i = 0; i < tw; i++, o += 4, p += 3) {
              buf[o] = d[p];
              buf[o + 1] = d[p + 1];
              buf[o + 2] = d[p + 2];
              buf[o + 3] = 255;
            }
          }
        } else if (sub === 1) {
          fillRect(buf, w, tx, ty, tw, th, d[p], d[p + 1], d[p + 2]);
          p += 3;
        } else if (sub <= 16) {
          for (let i = 0; i < sub * 3; i++) palette[i] = d[p++];
          const bits = sub === 2 ? 1 : sub <= 4 ? 2 : 4;
          const mask = (1 << bits) - 1;
          for (let j = 0; j < th; j++) {
            let o = ((ty + j) * w + tx) * 4;
            let shift = 8 - bits;
            let byte = d[p++];
            for (let i = 0; i < tw; i++, o += 4) {
              if (shift < 0) {
                byte = d[p++];
                shift = 8 - bits;
              }
              const idx = ((byte >> shift) & mask) * 3;
              shift -= bits;
              buf[o] = palette[idx];
              buf[o + 1] = palette[idx + 1];
              buf[o + 2] = palette[idx + 2];
              buf[o + 3] = 255;
            }
          }
        } else if (sub === 128 || sub >= 130) {
          const usePalette = sub >= 130;
          if (usePalette) for (let i = 0; i < (sub - 128) * 3; i++) palette[i] = d[p++];
          let i = 0;
          const total = tw * th;
          while (i < total) {
            let c0;
            let c1;
            let c2;
            let run = 1;
            if (usePalette) {
              const v = d[p++];
              const idx = (v & 127) * 3;
              c0 = palette[idx];
              c1 = palette[idx + 1];
              c2 = palette[idx + 2];
              if (v & 128) run = readRun();
            } else {
              c0 = d[p];
              c1 = d[p + 1];
              c2 = d[p + 2];
              p += 3;
              run = readRun();
            }
            for (let k = 0; k < run && i < total; k++, i++) {
              const o = ((ty + ((i / tw) | 0)) * w + tx + (i % tw)) * 4;
              buf[o] = c0;
              buf[o + 1] = c1;
              buf[o + 2] = c2;
              buf[o + 3] = 255;
            }
          }
        } else {
          throw new Error(`ZRLE tile uses unknown subencoding ${sub}.`);
        }
      }
    }
    return { t: 'img', x, y, w, h, data: buf };

    function readRun() {
      let run = 1;
      let b;
      do {
        b = d[p++];
        run += b;
      } while (b === 255);
      return run;
    }
  }
}

// Cursor pseudo-encoding: the pixels plus a 1-bit transparency mask.
async function cursor(r, hotX, hotY, w, h) {
  const px = await r.read(w * h * 4);
  const rowBytes = (w + 7) >> 3;
  const mask = await r.read(rowBytes * h);
  const data = Buffer.from(px);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const on = mask[j * rowBytes + (i >> 3)] & (0x80 >> (i & 7));
      data[(j * w + i) * 4 + 3] = on ? 255 : 0;
    }
  }
  return { t: 'cursor', hotX, hotY, w, h, data };
}

module.exports = { ENC, raw, copyRect, rre, hextile, ZrleDecoder, cursor };
