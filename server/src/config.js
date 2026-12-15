'use strict';
// Settings from environment variables (see docker-compose.yml and .env.example).
const path = require('path');
const { parseIceUrl } = require('./turn');

const list = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

// The TURN server doubles as the STUN server (coturn answers both).
function stunFromTurn(turnUrls) {
  const out = [];
  for (const u of turnUrls) {
    const p = parseIceUrl(u);
    if (!p || /^turns:/i.test(u)) continue;
    const host = p.host.includes(':') ? `[${p.host}]` : p.host;
    const s = `stun:${host}:${p.port}`;
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

function loadConfig(env = process.env) {
  const turnUrls = list(env.TURN_URLS);
  let stunUrls = list(env.STUN_URLS);
  if (!stunUrls.length) stunUrls = stunFromTurn(turnUrls);
  return {
    port: Number(env.PORT) || 8080,
    host: env.HOST || '0.0.0.0',
    dataDir: env.DATA_DIR || path.join(__dirname, '..', 'data'),
    enrollToken: env.ENROLL_TOKEN || '',
    turnSecret: env.TURN_SECRET || '',
    turnUrls,
    stunUrls,
    turnTtl: Math.max(60, Number(env.TURN_TTL) || 600),
    trustProxy: /^(1|true|yes)$/i.test(env.TRUST_PROXY || ''),
    publicName: env.SERVER_NAME || 'ViewCraft signaling',
    // Where the health page sends its STUN probe; defaults to the first TURN URL's host.
    turnProbe: env.TURN_PROBE || '',
  };
}

module.exports = { loadConfig, stunFromTurn, list };
