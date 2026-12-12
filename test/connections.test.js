'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Connections } = require('../src/main/connections');

function make() {
  const data = {};
  const store = { get: (k) => data[k], set: (p) => Object.assign(data, p) };
  const vault = { available: async () => true, encrypt: async (s) => Buffer.from(s).toString('base64'), decrypt: async (s) => Buffer.from(s, 'base64').toString() };
  return { c: new Connections(store, vault), data };
}

test('remembers a computer once per address, newest first', async () => {
  const { c } = make();
  await c.remember({ address: 'pi.local', name: 'pi' });
  await c.remember({ address: 'mac.local', name: 'Mac' });
  await c.remember({ address: 'PI.local ', name: 'other' });
  const list = c.list();
  assert.strictEqual(list.length, 2);
  assert.strictEqual(list.find((x) => x.address === 'pi.local').name, 'pi');
});

test('keeps the password only when asked, and never lists it', async () => {
  const { c, data } = make();
  await c.remember({ address: 'pi.local', password: 'a' });
  assert.strictEqual(await c.credentials('pi.local'), null);
  await c.remember({ address: 'pi.local', username: 'dan', password: 'secret', rememberPassword: true });
  assert.deepStrictEqual(await c.credentials('pi.local'), { username: 'dan', password: 'secret' });
  assert.strictEqual(c.list()[0].hasPassword, true);
  assert.strictEqual(JSON.stringify(c.list()).includes('secret'), false);
  assert.notStrictEqual(data.connections[0].secret, 'secret');
  c.forgetPassword('pi.local');
  assert.strictEqual(await c.credentials('pi.local'), null);
});

test('edit and remove', async () => {
  const { c } = make();
  const id = await c.remember({ address: 'pi.local' });
  c.update(id, { name: ' Living room Pi ', scale: 'actual' });
  assert.strictEqual(c.list()[0].name, 'Living room Pi');
  assert.strictEqual(c.list()[0].scale, 'actual');
  assert.deepStrictEqual(c.remove(id), []);
});
