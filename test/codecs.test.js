'use strict';
const test = require('node:test');
const assert = require('node:assert');
const pako = require('pako');
const { Eax } = require('../src/main/vnc/eax');
const { TightDecoder } = require('../src/main/vnc/tight');

test('AES-EAX matches the published test vectors', () => {
  const e = new Eax(Buffer.from('233952DEE4D5ED5F9B9C6D6FF80FF478', 'hex'));
  const r = e.encrypt(Buffer.from('62EC67F9C3A4A407FCB2A8C49031A8B3', 'hex'), Buffer.from('6BFB914FD07EAE6B', 'hex'), Buffer.alloc(0));
  assert.strictEqual(r.tag.toString('hex'), 'e037830e8389f27b025a2d6527e79d01');
  const e2 = new Eax(Buffer.from('91945D3F4DCBEE0BF45EF52255F095A4', 'hex'));
  const nonce = Buffer.from('BECAF043B0A23D843194BA972C66DEBD', 'hex');
  const hdr = Buffer.from('FA3BFD4806EB53FA', 'hex');
  const r2 = e2.encrypt(nonce, hdr, Buffer.from('F7FB', 'hex'));
  assert.strictEqual(r2.ct.toString('hex') + r2.tag.toString('hex'), '19dd5c4c9331049d0bdab0277408f67967e5');
  assert.strictEqual(e2.decrypt(nonce, hdr, r2.ct, r2.tag).toString('hex'), 'f7fb');
  r2.tag[0] ^= 1;
  assert.throws(() => e2.decrypt(nonce, hdr, r2.ct, r2.tag));
});

// Feeds a byte buffer to a decoder the way the socket reader would.
function reader(buf) {
  let p = 0;
  const read = async (n) => buf.subarray(p, (p += n));
  return { read, u8: async () => (await read(1))[0] };
}

test('Tight fill and gradient rectangles', async () => {
  const t = new TightDecoder();
  const fill = await t.decode(reader(Buffer.from([0x80, 10, 20, 30])), 0, 0, 2, 2);
  assert.deepStrictEqual([...fill.data.subarray(12, 16)], [10, 20, 30, 255]);

  // 4x4 gradient-filtered image whose real pixels are p(i,j) = (i*10, j*10, 5).
  const w = 4;
  const h = 4;
  const px = (i, j) => [i * 10, j * 10, 5];
  const diffs = [];
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      for (let c = 0; c < 3; c++) {
        const left = i ? px(i - 1, j)[c] : 0;
        const up = j ? px(i, j - 1)[c] : 0;
        const ul = i && j ? px(i - 1, j - 1)[c] : 0;
        const pred = Math.max(0, Math.min(255, left + up - ul));
        diffs.push((px(i, j)[c] - pred) & 0xff);
      }
    }
  }
  const z = Buffer.from(pako.deflate(Buffer.from(diffs)));
  const len = z.length < 128 ? [z.length] : [(z.length & 0x7f) | 0x80, z.length >> 7];
  const msg = Buffer.concat([Buffer.from([0x40, 2, ...len]), z]);
  const g = await t.decode(reader(msg), 0, 0, w, h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) assert.deepStrictEqual([...g.data.subarray((j * w + i) * 4, (j * w + i) * 4 + 3)], px(i, j));
});
