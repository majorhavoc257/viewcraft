'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { magicPacket, parseVncFile } = require('../src/main/extras');

test('Wake-on-LAN magic packet', () => {
  const p = magicPacket('b8:27:EB:12:34:56');
  assert.strictEqual(p.length, 102);
  assert.deepStrictEqual([...p.subarray(0, 6)], [255, 255, 255, 255, 255, 255]);
  assert.strictEqual(p.subarray(6, 12).toString('hex'), 'b827eb123456');
  assert.strictEqual(p.subarray(96).toString('hex'), 'b827eb123456');
  assert.throws(() => magicPacket('nope'));
});

test('reads RealVNC, TightVNC and UltraVNC .vnc files', () => {
  assert.deepStrictEqual(parseVncFile('Host=raspberrypi.local:1\nUserName=pi\n', 'C:\\x\\Pi.vnc'), { address: 'raspberrypi.local:1', name: 'Pi', username: 'pi' });
  assert.deepStrictEqual(parseVncFile('[connection]\r\nhost=192.168.1.9\r\nport=5901\r\npassword=abc\r\n', 'Office.vnc'), { address: '192.168.1.9::5901', name: 'Office', username: '' });
  assert.deepStrictEqual(parseVncFile('[connection]\nhost=pc\nport=5900\n', 'pc.vnc').address, 'pc');
  assert.strictEqual(parseVncFile('[options]\nscale=1\n', 'x.vnc'), null);
});
