'use strict';
// Tight encoding: fill, JPEG, and zlib-compressed rectangles with copy, palette or gradient filters.
// JPEG rectangles are passed to the renderer to decode (Chromium has a fast JPEG decoder).
const pako = require('pako');

class TightDecoder {
  constructor() {
    this.streams = [null, null, null, null];
  }

  stream(i) {
    if (!this.streams[i]) {
      const inf = new pako.Inflate();
      inf.out = [];
      inf.onData = (c) => inf.out.push(c);
      this.streams[i] = inf;
    }
    return this.streams[i];
  }

  inflate(i, data, expected) {
    const inf = this.stream(i);
    inf.out = [];
    inf.push(data, pako.constants.Z_SYNC_FLUSH);
    if (inf.err) throw new Error(`Tight data is damaged (${inf.msg}).`);
    const out = Buffer.concat(inf.out.map((c) => Buffer.from(c.buffer, c.byteOffset, c.length)));
    if (out.length < expected) throw new Error('Tight data was shorter than expected.');
    return out;
  }

  async compactLength(r) {
    let b = await r.u8();
    let len = b & 0x7f;
    if (b & 0x80) {
      b = await r.u8();
      len |= (b & 0x7f) << 7;
      if (b & 0x80) len |= (await r.u8()) << 14;
    }
    return len;
  }

  async decode(r, x, y, w, h) {
    const ctl = await r.u8();
    for (let i = 0; i < 4; i++) if (ctl & (1 << i)) this.streams[i] = null; // reset
    const type = ctl >> 4;

    if (type === 8) {
      const c = await r.read(3);
      const buf = Buffer.allocUnsafe(w * h * 4);
      for (let o = 0; o < buf.length; o += 4) {
        buf[o] = c[0];
        buf[o + 1] = c[1];
        buf[o + 2] = c[2];
        buf[o + 3] = 255;
      }
      return { t: 'img', x, y, w, h, data: buf };
    }
    if (type === 9) {
      const len = await this.compactLength(r);
      return { t: 'jpeg', x, y, w, h, data: Buffer.from(await r.read(len)) };
    }
    if (type > 9) throw new Error(`Tight rectangle uses unknown compression ${type}.`);

    const streamId = type & 3;
    let filter = 0;
    if (type & 4) filter = await r.u8();
    let palette = null;
    let dataSize;
    if (filter === 1) {
      const n = (await r.u8()) + 1;
      palette = await r.read(n * 3);
      dataSize = n === 2 ? ((w + 7) >> 3) * h : w * h;
    } else if (filter === 0 || filter === 2) {
      dataSize = w * h * 3;
    } else {
      throw new Error(`Tight rectangle uses unknown filter ${filter}.`);
    }

    let data;
    if (dataSize < 12) {
      data = await r.read(dataSize);
    } else {
      const len = await this.compactLength(r);
      data = this.inflate(streamId, await r.read(len), dataSize);
    }

    const buf = Buffer.allocUnsafe(w * h * 4);
    if (filter === 0) {
      for (let i = 0, o = 0; i < w * h; i++, o += 4) {
        buf[o] = data[i * 3];
        buf[o + 1] = data[i * 3 + 1];
        buf[o + 2] = data[i * 3 + 2];
        buf[o + 3] = 255;
      }
    } else if (filter === 1) {
      const n = palette.length / 3;
      if (n === 2) {
        const row = (w + 7) >> 3;
        for (let j = 0; j < h; j++) {
          for (let i = 0; i < w; i++) {
            const idx = ((data[j * row + (i >> 3)] >> (7 - (i & 7))) & 1) * 3;
            const o = (j * w + i) * 4;
            buf[o] = palette[idx];
            buf[o + 1] = palette[idx + 1];
            buf[o + 2] = palette[idx + 2];
            buf[o + 3] = 255;
          }
        }
      } else {
        for (let i = 0, o = 0; i < w * h; i++, o += 4) {
          const idx = data[i] * 3;
          buf[o] = palette[idx];
          buf[o + 1] = palette[idx + 1];
          buf[o + 2] = palette[idx + 2];
          buf[o + 3] = 255;
        }
      }
    } else {
      // Gradient: each value is the difference from left + above - above-left.
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) {
          const o = (j * w + i) * 4;
          const d = (j * w + i) * 3;
          for (let c = 0; c < 3; c++) {
            const left = i > 0 ? buf[o - 4 + c] : 0;
            const up = j > 0 ? buf[o - w * 4 + c] : 0;
            const ul = i > 0 && j > 0 ? buf[o - w * 4 - 4 + c] : 0;
            let p = left + up - ul;
            p = p < 0 ? 0 : p > 255 ? 255 : p;
            buf[o + c] = (p + data[d + c]) & 0xff;
          }
          buf[o + 3] = 255;
        }
      }
    }
    return { t: 'img', x, y, w, h, data: buf };
  }
}

module.exports = { TightDecoder };
