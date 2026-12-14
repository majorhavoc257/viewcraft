'use strict';
// Session kinds by name. A saved computer's `kind` picks one; computers saved before kinds existed are VNC.
const { VncSession } = require('./vnc');
const { WebRtcSession } = require('./webrtc');

const kinds = new Map([
  [VncSession.kind, VncSession],
  [WebRtcSession.kind, WebRtcSession],
]);

function sessionClass(kind) {
  const K = kinds.get(kind || 'vnc');
  if (!K) throw Object.assign(new Error(`This version of ViewCraft can't open "${kind}" connections.`), { code: 'UNKNOWN_KIND' });
  return K;
}

function registerKind(K) {
  kinds.set(K.kind, K);
}

module.exports = { sessionClass, registerKind };
