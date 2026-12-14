'use strict';
// "Share this PC" on the home network: the host listens on TCP 5960 and the viewer connects with a WebSocket.
// The socket only carries setup (who is who, consent, WebRTC offer/answer/candidates); the picture and input
// then flow over WebRTC, encrypted end to end. Both sides prove their key by signing the other's nonce,
// and every setup message is signed, so the viewer can trust the DTLS fingerprint in the offer.
//
//   host   -> {type:'challenge', nonce, name, publicKey, version}
//   viewer -> {type:'hello', name, publicKey, sig, nonce}         sig over HELLO + host nonce
//   host   -> {type:'welcome', sig}                               sig over WELCOME + viewer nonce
//   host   -> {type:'accepted'} | {type:'denied', reason}         after the person at the host answers
//   either -> {type:'signal', data, sig}                          sig over SIGNAL + JSON(data) + per-direction counter
//   either -> {type:'bye', reason}
const crypto = require('crypto');
const { verify } = require('../identity');

const PORT = 5960;
const VERSION = 1;
const HELLO = 'viewcraft-lan:v1:hello:';
const WELCOME = 'viewcraft-lan:v1:welcome:';
const SIGNAL = 'viewcraft-lan:v1:signal:';

const nonce = () => crypto.randomBytes(24).toString('base64');

// Signs outgoing signal messages and checks incoming ones (counters stop replays within a connection).
class SignalSigner {
  constructor(identity, peerKey, sessionNonce) {
    this.identity = identity;
    this.peerKey = peerKey;
    this.sessionNonce = sessionNonce;
    this.out = 0;
    this.in = 0;
  }
  wrap(data) {
    const n = ++this.out;
    return { type: 'signal', n, data, sig: this.identity.sign(`${SIGNAL}${this.sessionNonce}:${this.identity.publicKey}:${n}:${JSON.stringify(data)}`) };
  }
  open(msg) {
    if (!(msg.n > this.in)) return null;
    if (!verify(this.peerKey, `${SIGNAL}${this.sessionNonce}:${this.peerKey}:${msg.n}:${JSON.stringify(msg.data)}`, msg.sig)) return null;
    this.in = msg.n;
    return msg.data;
  }
}

module.exports = { PORT, VERSION, HELLO, WELCOME, SIGNAL, nonce, SignalSigner };
