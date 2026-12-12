'use strict';
// Buffers bytes from a socket and hands them out in exact sizes: `await r.read(12)`.

class Reader {
  constructor(sock) {
    this.sock = sock;
    this.chunks = [];
    this.len = 0;
    this.err = null;
    this.waiter = null;
    this.total = 0; // bytes received, for the speed readout
    this.onData = (c) => {
      this.total += c.length;
      this.chunks.push(c);
      this.len += c.length;
      this.wake();
    };
    this.onClose = () => {
      if (!this.err) this.err = Object.assign(new Error('The connection was closed.'), { code: 'CLOSED' });
      this.wake();
    };
    this.onError = (e) => {
      this.err = e;
      this.wake();
    };
    sock.on('data', this.onData);
    sock.on('close', this.onClose);
    sock.on('error', this.onError);
  }

  // Hands back whatever has arrived but not been read yet (used when switching to an encrypted layer).
  drain() {
    const out = Buffer.concat(this.chunks);
    this.chunks = [];
    this.len = 0;
    return out;
  }

  detach() {
    this.sock.off('data', this.onData);
    this.sock.off('close', this.onClose);
    this.sock.off('error', this.onError);
  }

  wake() {
    const w = this.waiter;
    this.waiter = null;
    if (w) w();
  }

  async read(n) {
    while (this.len < n) {
      if (this.err) throw this.err;
      await new Promise((r) => (this.waiter = r));
    }
    return this.take(n);
  }

  take(n) {
    if (n === 0) return Buffer.alloc(0);
    this.len -= n;
    const first = this.chunks[0];
    if (first.length === n) return this.chunks.shift();
    if (first.length > n) {
      this.chunks[0] = first.subarray(n);
      return first.subarray(0, n);
    }
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const c = this.chunks[0];
      const k = Math.min(c.length, n - off);
      c.copy(out, off, 0, k);
      off += k;
      if (k === c.length) this.chunks.shift();
      else this.chunks[0] = c.subarray(k);
    }
    return out;
  }

  async u8() {
    return (await this.read(1))[0];
  }
  async u16() {
    return (await this.read(2)).readUInt16BE(0);
  }
  async u32() {
    return (await this.read(4)).readUInt32BE(0);
  }
  async s32() {
    return (await this.read(4)).readInt32BE(0);
  }
}

module.exports = { Reader };
