'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseAddress } = require('../src/main/address');

test('plain host uses port 5900', () => {
  assert.deepStrictEqual(parseAddress('raspberrypi.local'), { host: 'raspberrypi.local', port: 5900 });
});

test('display numbers map to 5900 + n', () => {
  assert.deepStrictEqual(parseAddress('10.0.0.5:1'), { host: '10.0.0.5', port: 5901 });
});

test('large numbers after one colon are ports', () => {
  assert.deepStrictEqual(parseAddress('10.0.0.5:5905'), { host: '10.0.0.5', port: 5905 });
});

test('double colon is always a port', () => {
  assert.deepStrictEqual(parseAddress('mac.local::22'), { host: 'mac.local', port: 22 });
});

test('IPv6 in brackets', () => {
  assert.deepStrictEqual(parseAddress('[fe80::1]:5901'), { host: 'fe80::1', port: 5901 });
  assert.deepStrictEqual(parseAddress('[fe80::1]'), { host: 'fe80::1', port: 5900 });
});

test('bare IPv6', () => {
  assert.deepStrictEqual(parseAddress('2001:db8::1'), { host: '2001:db8::1', port: 5900 });
});

test('rejects empty and junk', () => {
  assert.throws(() => parseAddress('  '));
  assert.throws(() => parseAddress('host:abc'));
  assert.throws(() => parseAddress('host::70000'));
});
