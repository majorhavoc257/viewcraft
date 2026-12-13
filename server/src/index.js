'use strict';
// Entry point for the container: node src/index.js
const path = require('path');
const crypto = require('crypto');
const { loadConfig } = require('./config');
const { Devices } = require('./db');
const { createServer } = require('./server');

const config = loadConfig();
const devices = new Devices(path.join(config.dataDir, 'devices.db'));

// No ENROLL_TOKEN set: make one once, keep it in the database and print it, so new PCs can register.
if (!config.enrollToken) {
  let token = devices.meta('enroll_token');
  if (!token) {
    token = crypto.randomBytes(9).toString('base64url');
    devices.setMeta('enroll_token', token);
  }
  config.enrollToken = token;
  console.log(`Enrollment code for new PCs: ${token}   (set ENROLL_TOKEN to choose your own)`);
}
if (!config.turnSecret || !config.turnUrls.length) console.log('TURN is not set up (TURN_URLS, TURN_SECRET). PCs will only connect when a direct path works.');

const log = { info: (m) => console.log(m), warn: (m) => console.warn(m), error: (e) => console.error(e) };
const { server } = createServer({ devices, config, log });
server.listen(config.port, config.host, () => console.log(`ViewCraft signaling listening on ${config.host}:${config.port}`));

const stop = () => {
  console.log('Shutting down');
  server.close();
  devices.close();
  process.exit(0);
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
