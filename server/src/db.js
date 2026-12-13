'use strict';
// Registered devices: ID, public key, name. SQLite through Node's built-in node:sqlite (no native modules).
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

class Devices {
  constructor(file) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS devices (
        id         TEXT PRIMARY KEY,
        public_key TEXT NOT NULL UNIQUE,
        name       TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL,
        last_seen  INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.q = {
      byKey: this.db.prepare('SELECT id, public_key AS publicKey, name, created_at AS createdAt, last_seen AS lastSeen FROM devices WHERE public_key = ?'),
      byId: this.db.prepare('SELECT id, public_key AS publicKey, name, created_at AS createdAt, last_seen AS lastSeen FROM devices WHERE id = ?'),
      all: this.db.prepare('SELECT id, public_key AS publicKey, name, created_at AS createdAt, last_seen AS lastSeen FROM devices ORDER BY created_at'),
      count: this.db.prepare('SELECT COUNT(*) AS n FROM devices'),
      insert: this.db.prepare('INSERT INTO devices (id, public_key, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?)'),
      seen: this.db.prepare('UPDATE devices SET last_seen = ?, name = ? WHERE id = ?'),
      remove: this.db.prepare('DELETE FROM devices WHERE id = ?'),
      getMeta: this.db.prepare('SELECT value FROM meta WHERE key = ?'),
      setMeta: this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    };
  }

  byKey(publicKey) {
    return this.q.byKey.get(publicKey) || null;
  }

  byId(id) {
    return this.q.byId.get(String(id)) || null;
  }

  all() {
    return this.q.all.all();
  }

  count() {
    return this.q.count.get().n;
  }

  // A new 9-digit ID like AnyDesk's ("123 456 789" in the app), never starting with 0.
  add(publicKey, name) {
    const now = Date.now();
    for (let i = 0; i < 50; i++) {
      const id = String(100000000 + crypto.randomInt(900000000));
      if (this.byId(id)) continue;
      this.q.insert.run(id, publicKey, name || '', now, now);
      return this.byId(id);
    }
    throw new Error('Could not find a free device ID.');
  }

  seen(id, name) {
    this.q.seen.run(Date.now(), name || '', id);
  }

  remove(id) {
    return this.q.remove.run(String(id)).changes > 0;
  }

  meta(key) {
    const row = this.q.getMeta.get(key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.q.setMeta.run(key, value);
  }

  close() {
    this.db.close();
  }
}

module.exports = { Devices };
