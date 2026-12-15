'use strict';
// HTTP server: "/" health page, "/health" JSON, WebSocket upgrades on "/" or "/ws".
const http = require('http');
const { Hub, PROTOCOL_VERSION } = require('./hub');
const { healthPage } = require('./page');
const { parseIceUrl, stunProbe } = require('./turn');
const { version } = require('../package.json');

function createServer({ devices, config, log = console, probe = stunProbe }) {
  const hub = new Hub({ devices, config, log });

  // Ask the TURN server for a STUN binding now and then, so the page can say whether coturn answers.
  let turnCheck = { at: 0, answering: null, probe: null };
  // Read the config each time: the all-in-one image updates the TURN address when the home IP changes.
  async function turnStatus() {
    const first = config.turnProbe ? parseIceUrl(`turn:${config.turnProbe}`) : config.turnUrls.map(parseIceUrl).find(Boolean);
    if (!first) return turnCheck;
    if (Date.now() - turnCheck.at > 30000 || turnCheck.probe !== `${first.host}:${first.port}`) {
      turnCheck = { at: Date.now(), answering: turnCheck.answering, probe: `${first.host}:${first.port}` };
      turnCheck.answering = await probe(first.host, first.port).catch(() => false);
    }
    return turnCheck;
  }

  async function health() {
    const s = hub.status();
    const configured = !!(config.turnUrls.length && config.turnSecret);
    const t = configured ? await turnStatus() : { answering: null, probe: null };
    return {
      ok: !configured || t.answering !== false,
      name: config.publicName,
      version,
      protocol: PROTOCOL_VERSION,
      enrollment: !!config.enrollToken,
      ...s,
      turn: { configured, answering: t.answering, probe: t.probe, ttl: config.turnTtl, address: configured ? parseIceUrl(config.turnUrls[0])?.host || null : null },
      ...(config.tunnel ? { tunnel: config.tunnel } : {}),
    };
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, headers).end();
      } else if (url.pathname === '/health' || url.pathname === '/healthz') {
        const h = await health();
        res.writeHead(h.ok ? 200 : 503, { ...headers, 'Content-Type': 'application/json' }).end(JSON.stringify(h));
      } else if (url.pathname === '/') {
        const h = await health();
        res
          .writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:" })
          .end(healthPage(h));
      } else {
        res.writeHead(404, { ...headers, 'Content-Type': 'text/plain' }).end('Not found');
      }
    } catch (e) {
      log.error?.(e);
      res.writeHead(500, headers).end();
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p !== '/' && p !== '/ws') return socket.destroy();
    hub.upgrade(req, socket, head);
  });
  server.on('close', () => hub.close());
  return { server, hub, health };
}

module.exports = { createServer };
