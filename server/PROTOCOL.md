# ViewCraft signaling protocol (v1)

JSON text frames over a WebSocket at `wss://<your signaling host>/` (or `/ws`). Messages up to 64 KB.

## Signing in

1. Server: `{"type":"challenge","nonce":"<base64>","version":1}`
2. PC: `{"type":"hello","publicKey":"<base64 SPKI DER, Ed25519>","name":"Office PC","sig":"<base64>","enroll":"<code>"}`
   - `sig` is the Ed25519 signature of the UTF-8 string `viewcraft-signaling:v1:` + nonce.
   - `enroll` is only needed the first time a key is seen: the server's enrollment code (`ENROLL_TOKEN`).
3. Server: `{"type":"welcome","id":"123456789","name":"Office PC","iceServers":[...]}`
   - The ID belongs to the key for good. `iceServers` goes straight into `RTCPeerConnection`.

Refusals come as `{"type":"error","code":...}` followed by close code 4000. Codes: `unknown-device`,
`bad-signature`, `bad-key`, `rate-limited` (10 sign-in tries per address, then one every 6 seconds),
`replaced` (the same PC signed in elsewhere), `timeout` (no hello within 10 seconds), `bad-message`.

## After sign-in

| PC sends | Server answers |
| --- | --- |
| `{"type":"lookup","rid":1,"id":"123 456 789"}` | `{"type":"lookup","rid":1,"id","online","name","publicKey"}` or error `not-found` |
| `{"type":"signal","to":"123456789","data":{...},"sig":"..."}` | delivered as `{"type":"signal","from","fromKey","fromName","data","sig"}`, or error `offline` |
| `{"type":"ice","rid":2}` | `{"type":"ice","rid":2,"iceServers":[...]}` with fresh TURN credentials |
| `{"type":"rename","name":"New name"}` | `{"type":"renamed","name"}` |
| `{"type":"ping","rid":3}` | `{"type":"pong","rid":3}` |

`rid` is any value the PC picks to match answers to requests. Messages are limited to 50 a second per PC
(bursts of 200) and lookups to 1 a second (bursts of 10).

`data` and `sig` in `signal` are passed through untouched. The app puts the WebRTC offer, answer and ICE
candidates in `data` and signs them with its own key, so the other PC can check them against the key it
paired with, even if the server were compromised.

## How ViewCraft uses `signal`

`data` is `{"ch":"<channel id>","open":1}` to open a channel, `{"ch","m":{...}}` for a message and
`{"ch","close":"<reason>"}` to close it. Inside a channel the two PCs speak the same signed protocol as on the home
network (`src/main/rtc/lan.js`: challenge, hello, welcome, accepted/denied, signed signal messages, bye). The host also
checks that the key in `hello` is the `fromKey` the server verified.

## TURN credentials

coturn's shared-secret mode: `username = "<expiry unix time>:<device id>"`,
`credential = base64(HMAC-SHA1(TURN_SECRET, username))`, valid for `TURN_TTL` seconds (default 600).
