'use strict';
// Entry point for the signaling-only container: node src/index.js
const { loadConfig } = require('./config');
const { startSignaling } = require('./start');

startSignaling(loadConfig());
