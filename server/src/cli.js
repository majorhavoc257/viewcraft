'use strict';
// Manage registered PCs from the container:  docker exec ViewCraft viewcraft list | remove <id> | enroll-code
// (signaling-only image: docker exec viewcraft-signaling node src/cli.js ...)
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('./config');
const { Devices } = require('./db');

const config = loadConfig();
// docker exec runs as root: act as the owner of the data folder, so the database files keep the right owner.
if (process.getuid?.() === 0) {
  try {
    const st = fs.statSync(config.dataDir);
    if (st.uid !== 0) process.setgroups([st.gid]), process.setgid(st.gid), process.setuid(st.uid);
  } catch {}
}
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
  console.log('Usage: viewcraft list | remove <id> | enroll-code');
  process.exitCode = 1;
}
devices.close();
