'use strict';
// Manage registered PCs from the container:  docker exec viewcraft-signaling node src/cli.js list | remove <id> | enroll-code
const path = require('path');
const { loadConfig } = require('./config');
const { Devices } = require('./db');

const config = loadConfig();
const devices = new Devices(path.join(config.dataDir, 'devices.db'));
const [cmd, arg] = process.argv.slice(2);
const fmt = (id) => id.replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');

if (cmd === 'list') {
  const all = devices.all();
  if (!all.length) console.log('No PCs registered yet.');
  for (const d of all) console.log(`${fmt(d.id)}  ${d.name || '(no name)'}  last seen ${new Date(d.lastSeen).toISOString()}`);
} else if (cmd === 'remove' && arg) {
  console.log(devices.remove(arg.replace(/\D/g, '')) ? 'Removed. That PC has to enroll again to come back.' : 'No PC has that ID.');
} else if (cmd === 'enroll-code') {
  console.log(config.enrollToken || devices.meta('enroll_token') || 'None yet: start the server once.');
} else {
  console.log('Usage: node src/cli.js list | remove <id> | enroll-code');
  process.exitCode = 1;
}
devices.close();
