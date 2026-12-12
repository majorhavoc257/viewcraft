'use strict';
// SSH tunnels: reach a VNC server through an SSH login (useful over the internet, or when the
// server only listens on localhost), and SFTP for file transfer on the same login.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('ssh2');

function keyFiles() {
  const dir = path.join(os.homedir(), '.ssh');
  return ['id_ed25519', 'id_ecdsa', 'id_rsa']
    .map((n) => path.join(dir, n))
    .filter((f) => {
      try {
        return fs.statSync(f).isFile();
      } catch {
        return false;
      }
    });
}

class Tunnel {
  // conn: saved computer ({ ssh: { host, port, username }, sshHostKey }); target: VNC host and port
  // ask(req) shows the login dialog; onHostKey(fingerprint) saves the host key the first time.
  constructor(conn, target, ask, onHostKey) {
    this.conn = conn;
    this.target = target;
    this.ask = ask;
    this.onHostKey = onHostKey;
    this.client = null;
    this.sftpP = null;
  }

  open() {
    if (this.ready) return this.ready;
    const { ssh } = this.conn;
    this.ready = new Promise((resolve, reject) => {
      const c = new Client();
      const methods = [];
      if (process.platform === 'win32') methods.push({ type: 'agent', agent: 'pageant' });
      else if (process.env.SSH_AUTH_SOCK) methods.push({ type: 'agent', agent: process.env.SSH_AUTH_SOCK });
      for (const f of keyFiles()) {
        try {
          methods.push({ type: 'publickey', key: fs.readFileSync(f) });
        } catch {
          /* unreadable key */
        }
      }
      let asked = 0;
      const authHandler = (_tried, _partial, next) => {
        const m = methods.shift();
        if (m) {
          if (m.type === 'agent') return next({ type: 'agent', username: ssh.username, agent: m.agent });
          return next({ type: 'publickey', username: ssh.username, key: m.key });
        }
        if (asked >= 3) return next(false);
        asked++;
        this.ask({ kind: 'ssh', needUsername: true, host: ssh.host, username: ssh.username, error: asked > 1 ? 'Wrong SSH password.' : '' })
          .then(({ username, password }) => next({ type: 'password', username: username || ssh.username, password }))
          .catch(() => next(false));
      };
      let hostKeyProblem = null;
      c.on('ready', () => {
        this.client = c;
        resolve(c);
      });
      c.on('error', (e) => {
        this.ready = null;
        reject(new Error(hostKeyProblem || friendly(e, ssh.host)));
      });
      c.on('close', () => {
        this.client = null;
        this.ready = null;
        this.sftpP = null;
      });
      c.connect({
        host: ssh.host,
        port: ssh.port || 22,
        username: ssh.username,
        authHandler,
        readyTimeout: 15000,
        keepaliveInterval: 15000,
        hostVerifier: (key) => {
          const fp = crypto.createHash('sha256').update(key).digest('base64');
          if (!this.conn.sshHostKey) {
            this.onHostKey(fp);
            return true;
          }
          if (this.conn.sshHostKey === fp) return true;
          hostKeyProblem = `${ssh.host}'s SSH host key changed since last time, so ViewCraft stopped. If the computer was reinstalled, edit it and turn SSH off and on again to accept the new key.`;
          return false;
        },
      });
    });
    return this.ready;
  }

  // A stream to the VNC server, carried through SSH.
  async stream() {
    const c = await this.open();
    const { host, port } = this.target;
    // VNC servers often listen only on localhost; when SSH lands on the same computer, use that.
    const to = host === this.conn.ssh.host ? '127.0.0.1' : host;
    return new Promise((resolve, reject) => {
      c.forwardOut('127.0.0.1', 0, to, port, (err, stream) => {
        if (err) return reject(new Error(`The SSH server couldn't reach the VNC server at ${to}:${port} (${err.message}).`));
        resolve(stream);
      });
    });
  }

  async sftp() {
    if (!this.sftpP) {
      const c = await this.open();
      this.sftpP = new Promise((resolve, reject) => c.sftp((err, s) => (err ? reject(err) : resolve(s))));
    }
    return this.sftpP;
  }

  close() {
    if (this.client) this.client.end();
    this.client = null;
    this.ready = null;
    this.sftpP = null;
  }
}

function friendly(e, host) {
  if (e.level === 'client-authentication') return `SSH login to ${host} failed. Check the username and password, or your SSH key.`;
  if (e.code === 'ECONNREFUSED') return `${host} refused the SSH connection. Is SSH turned on there?`;
  if (e.code === 'ENOTFOUND') return `Couldn't find a computer called "${host}".`;
  if (/timed out/i.test(e.message)) return `${host} didn't answer over SSH.`;
  return `SSH: ${e.message}`;
}

module.exports = { Tunnel };
