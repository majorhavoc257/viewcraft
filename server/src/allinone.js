'use strict';
// The all-in-one container (image viewcraft-server): signaling + coturn, and a Cloudflare Tunnel when TUNNEL_TOKEN
// is set. Meant for host networking on Unraid. Nothing has to be filled in: the TURN secret and the enrollment code
// are made on first start and kept in /data, the LAN and public addresses are detected, and coturn is restarted
// with the new address when the home IP changes.
//
// Optional settings (environment):
//   PORT          web port for the health page and PCs (default 8787)
//   PUBLIC_HOST   a name pointing at your home IP (DNS only), used for TURN instead of the detected IP
//   TUNNEL_TOKEN  Cloudflare Tunnel token: runs cloudflared too
//   ENROLL_TOKEN  your own enrollment code instead of a generated one
//   LAN_IP        the server's address at home, if detection picks the wrong one
//   PUBLIC_IP     your public IP, if you have a fixed one and detection doesn't work
//   TURN          "off" to run without the relay
//   TURN_PORT, TURN_TLS_PORT, TURN_MIN_PORT, TURN_MAX_PORT   coturn ports (3478, 5349, 49160-49200)
//   PUID, PGID    who owns the files in /data (default 99:100, Unraid's nobody:users)
const fs = require('fs');
const path = require('path');
const dgram = require('dgram');
const dns = require('dns').promises;
const crypto = require('crypto');
const { spawn } = require('child_process');
const { loadConfig, stunFromTurn, list } = require('./config');
const { publicIp } = require('./turn');
const { startSignaling } = require('./start');

const env = process.env;
const DATA = env.DATA_DIR || '/data';
const num = (v, d) => (Number(v) > 0 ? Number(v) : d);
const TURN_PORT = num(env.TURN_PORT, 3478);
const TLS_PORT = num(env.TURN_TLS_PORT, 5349);
const MIN_PORT = num(env.TURN_MIN_PORT, 49160);
const MAX_PORT = num(env.TURN_MAX_PORT, 49200);
const IP_CHECK_MS = 5 * 60 * 1000;
const say = (m) => console.log(`[viewcraft] ${m}`);

// Runs as root only long enough to hand /data to PUID:PGID, then everything (coturn and cloudflared too) runs as that user.
function dropRoot() {
  fs.mkdirSync(DATA, { recursive: true });
  if (typeof process.getuid !== 'function' || process.getuid() !== 0) return;
  const uid = num(env.PUID, 99);
  const gid = env.PGID !== undefined && env.PGID !== '' && Number(env.PGID) >= 0 ? Number(env.PGID) : 100;
  const walk = (p) => {
    try {
      fs.lchownSync(p, uid, gid);
      if (fs.lstatSync(p).isDirectory()) for (const f of fs.readdirSync(p)) walk(path.join(p, f));
    } catch (e) {
      say(`Could not change the owner of ${p}: ${e.message}`);
    }
  };
  walk(DATA);
  process.setgroups?.([gid]);
  process.setgid(gid);
  process.setuid(uid);
}

// The TURN secret: made once, kept in /data/secrets.json.
function turnSecret() {
  const file = path.join(DATA, 'secrets.json');
  let s = {};
  try {
    s = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {}
  if (!/^[A-Za-z0-9]{32,}$/.test(s.turnSecret || '')) {
    s.turnSecret = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
    say('Made a new TURN secret (kept in secrets.json in your appdata folder).');
  }
  return s.turnSecret;
}

// The address this machine uses to reach the internet, i.e. its LAN address. No packet is sent.
function lanIp() {
  if (env.LAN_IP) return Promise.resolve(env.LAN_IP.trim());
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    sock.on('error', () => resolve(null));
    sock.connect(53, '1.1.1.1', () => {
      const a = sock.address().address;
      sock.close();
      resolve(a);
    });
  });
}

async function homeIp() {
  if (env.PUBLIC_IP) return env.PUBLIC_IP.trim();
  const ip = await publicIp().catch(() => null);
  if (ip) return ip;
  if (env.PUBLIC_HOST) return (await dns.lookup(env.PUBLIC_HOST, { family: 4 }).catch(() => null))?.address || null;
  return null;
}

// Keeps a child process running: restarts it after it exits, waiting longer each time it dies quickly.
function supervise(name, cmd, args, { env: childEnv, onLine } = {}) {
  let child = null;
  let stopping = false;
  let delay = 2000;
  let timer = null;
  const start = () => {
    const began = Date.now();
    child = spawn(cmd, args(), { env: { ...process.env, ...childEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
    const pipe = (stream, out) => {
      let buf = '';
      stream.on('data', (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          out.write(`[${name}] ${line}\n`);
          onLine?.(line);
        }
      });
    };
    pipe(child.stdout, process.stdout);
    pipe(child.stderr, process.stderr);
    child.on('error', (e) => say(`${name} could not start: ${e.message}`));
    child.on('exit', (code, sig) => {
      child = null;
      if (stopping) return;
      delay = Date.now() - began > 60000 ? 2000 : Math.min(delay * 2, 60000);
      say(`${name} stopped (${sig || code}); starting it again in ${delay / 1000}s.`);
      onLine?.('\u0000exit');
      timer = setTimeout(start, delay);
    });
  };
  start();
  return {
    restart() {
      if (child) child.kill('SIGTERM');
      else if (!stopping) clearTimeout(timer), start();
    },
    stop() {
      stopping = true;
      clearTimeout(timer);
      child?.kill('SIGTERM');
    },
  };
}

// coturn settings go in a file only this user can read, so the secret doesn't show in the process list.
function coturnConfig({ secret, realm, pub, lan, certs }) {
  const lines = [
    'log-file=stdout',
    'simple-log',
    `realm=${realm}`,
    'use-auth-secret',
    `static-auth-secret=${secret}`,
    `listening-port=${TURN_PORT}`,
    `min-port=${MIN_PORT}`,
    `max-port=${MAX_PORT}`,
    `external-ip=${pub && lan && pub !== lan ? `${pub}/${lan}` : pub || lan}`,
    'pidfile=/tmp/turnserver.pid',
    'userdb=/tmp/turndb',
    'fingerprint',
    'no-multicast-peers',
    'denied-peer-ip=0.0.0.0-0.255.255.255',
    'denied-peer-ip=100.64.0.0-100.127.255.255',
    'denied-peer-ip=169.254.0.0-169.254.255.255',
    'total-quota=50',
    'user-quota=12',
    'stale-nonce=600',
  ];
  if (certs) lines.push(`tls-listening-port=${TLS_PORT}`, `cert=${certs.cert}`, `pkey=${certs.key}`);
  else lines.push('no-tls');
  const file = '/tmp/turnserver.conf';
  fs.writeFileSync(file, lines.join('\n') + '\n', { mode: 0o600 });
  return ['-c', file];
}

function turnUrls(host, tls) {
  const h = host.includes(':') ? `[${host}]` : host;
  const u = [`turn:${h}:${TURN_PORT}?transport=udp`, `turn:${h}:${TURN_PORT}?transport=tcp`];
  if (tls) u.push(`turns:${h}:${TLS_PORT}?transport=tcp`);
  return u;
}

// The older two-container setup kept the database in signaling/ under the same appdata folder: move it up,
// so PCs registered there keep their IDs.
function moveOldDatabase() {
  const old = path.join(DATA, 'signaling', 'devices.db');
  if (!fs.existsSync(old) || fs.existsSync(path.join(DATA, 'devices.db'))) return;
  for (const ext of ['', '-wal', '-shm']) if (fs.existsSync(old + ext)) fs.renameSync(old + ext, path.join(DATA, 'devices.db' + ext));
  say('Moved the database from the old signaling/ folder. Registered PCs keep their IDs.');
}

async function main() {
  dropRoot();
  moveOldDatabase();
  const config = loadConfig({ ...env, PORT: env.PORT || '8787', DATA_DIR: DATA, TRUST_PROXY: env.TRUST_PROXY || 'true', TURN_URLS: '' });
  const children = [];
  const lan = await lanIp();
  const turnOn = !/^(0|off|false|no)$/i.test(env.TURN || '');

  if (turnOn) {
    config.turnSecret = turnSecret();
    const certFile = path.join(DATA, 'certs', 'fullchain.pem');
    const keyFile = path.join(DATA, 'certs', 'privkey.pem');
    const certs = fs.existsSync(certFile) && fs.existsSync(keyFile) ? { cert: certFile, key: keyFile } : null;
    // TURN over TLS needs a name the certificate is for, so only offer it with PUBLIC_HOST.
    const tls = !!(certs && env.PUBLIC_HOST);
    let pub = await homeIp();

    const apply = () => {
      const host = env.PUBLIC_HOST || pub;
      config.turnUrls = host ? turnUrls(host, tls) : [];
      config.stunUrls = list(env.STUN_URLS).length ? list(env.STUN_URLS) : stunFromTurn(config.turnUrls);
      config.turnProbe = lan ? `${lan}:${TURN_PORT}` : '';
    };
    apply();
    if (!pub) say('Could not find your public IP yet (no internet?). Trying again every 5 minutes; the relay starts then.');

    let coturn = null;
    const startCoturn = () => {
      coturn = supervise('coturn', 'turnserver', () => coturnConfig({ secret: config.turnSecret, realm: env.PUBLIC_HOST || 'viewcraft', pub, lan, certs: tls ? certs : null }));
      children.push(coturn);
    };
    if (pub) startCoturn();

    setInterval(async () => {
      const now = await homeIp();
      if (!now || now === pub) return;
      say(`Your public IP changed from ${pub || 'unknown'} to ${now}.`);
      pub = now;
      apply();
      if (coturn) coturn.restart();
      else startCoturn();
    }, IP_CHECK_MS).unref();

    say(`Home network address: ${lan || 'unknown'}${env.LAN_IP ? ' (from LAN_IP)' : ''}. Public address: ${pub || 'unknown'}.`);
    if (config.turnUrls.length)
      say(`TURN relay for PCs: ${env.PUBLIC_HOST || pub}:${TURN_PORT}. Forward ${TURN_PORT} UDP+TCP and ${MIN_PORT}-${MAX_PORT} UDP on your router to ${lan || 'this server'}.`);
  } else {
    say('TURN is off (TURN=off): PCs connect only when a direct path works.');
  }

  if (env.TUNNEL_TOKEN) {
    config.tunnel = { state: 'warn', text: 'Starting' };
    const tunnel = supervise('cloudflared', 'cloudflared', () => ['tunnel', '--no-autoupdate', 'run'], {
      env: { TUNNEL_TOKEN: env.TUNNEL_TOKEN.trim() },
      onLine(line) {
        if (line === '\u0000exit') {
          if (config.tunnel.state !== 'bad') config.tunnel = { state: 'bad', text: 'Stopped, restarting' };
        } else if (/Registered tunnel connection/i.test(line)) config.tunnel = { state: 'ok', text: 'Connected' };
        else if (/Unauthorized|invalid token|Provided Tunnel token is not valid/i.test(line)) config.tunnel = { state: 'bad', text: 'Token refused: copy it again from Cloudflare' };
      },
    });
    children.push(tunnel);
    say(`Cloudflare Tunnel is on. In Cloudflare, point the tunnel's public hostname at http://localhost:${config.port}.`);
  }

  startSignaling(config, { onStop: () => children.forEach((c) => c.stop()) });
  say(`PCs at home can use http://${lan || '<this server>'}:${config.port} as the server address.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
