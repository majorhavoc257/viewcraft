'use strict';
// Session kinds by name. A saved computer's `kind` picks one; computers saved before kinds existed are VNC.
const { VncSession } = require('./vnc');

const kinds = new Map([[VncSession.kind, VncSession]]);

function sessionClass(kind) {
  const K = kinds.get(kind || 'vnc');
  if (!K) throw Object.assign(new Error(`This version of ViewCraft can't open "${kind}" connections.`), { code: 'UNKNOWN_KIND' });
  return K;
}

function registerKind(K) {
  kinds.set(K.kind, K);
}

module.exports = { sessionClass, registerKind };
