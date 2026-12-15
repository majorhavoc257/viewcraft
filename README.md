# ViewCraft

Remote desktop for your Windows PCs, and a VNC viewer, in one app with ZipCraft's look.

- **ViewCraft PCs**: two PCs running ViewCraft connect to each other, on the home network by address or from anywhere
  by a 9-digit ID through your own small server (Unraid). Screen over WebRTC, end-to-end encrypted, with clipboard,
  files, monitor choice, sound and unattended access. See "Share this PC" and "Connect from anywhere by ID" below.
- **VNC servers**: any standard VNC server: Raspberry Pi (RealVNC, TigerVNC, wayvnc), Mac Screen Sharing, and Windows
  servers like TightVNC and UltraVNC.

Download the installer from the latest release. Installed copies update themselves, and say what's new after an
update. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Status

| Phase | What | Version |
| --- | --- | --- |
| VNC 1-4 | VNC viewer: engine, saved computers, tabs, SSH, files, recording, auto-updates | 1.0-1.3 |
| 1 | Signaling server and TURN (coturn) for Unraid | server |
| 2 | Session layer split by protocol | 1.3.1 |
| 3 | Share this PC on the home network | 1.4.0 |
| 4 | Connect from anywhere by ID, relay fallback, reconnect | 1.5.0 |
| 5 | Clipboard, files, monitors, sound | 1.6.0 |
| 6 | Unattended access | 1.7.0 |
| 7 | Changelog, release notes, installer and README polish | 1.8.0 |

## VNC servers: what works

- Connect, see the remote screen and use mouse, wheel and keyboard.
- Every computer you connect to is saved on the home screen. Tick "Remember password" to store the password,
  encrypted with Windows DPAPI for your user account (Electron `safeStorage`). Edit or remove from the card's pencil.
- Clipboard text syncs both ways (Latin-1, the classic VNC clipboard).
- Fit to window or actual size (remembered per computer), and full screen with Ctrl+Alt+Enter. In full screen,
  touch the top edge for a bar with Ctrl+Alt+Del, exit and disconnect.
- If the connection drops, the last picture stays up and ViewCraft reconnects on its own (5 tries over about 30 seconds).
- The window remembers its size and position.
- Tabs: connect to several computers at once (Ctrl+Alt+PageUp/PageDown switches tabs).
- The home page shows a picture of each computer's screen from last time. Right-click or ⋯ for Edit, Wake up, Remove.
- View-only mode, and quality presets (Best, Balanced, Fastest) with a live fps, speed and latency readout.
  Latency needs a server that supports fences (TigerVNC does).
- Keys menu: Ctrl+Alt+Del, Windows key combos, Mac Cmd combos, plus your own recorded shortcuts.
- Screenshots (Pictures\ViewCraft) and screen recordings as WebM (Videos\ViewCraft).
- Multi-monitor servers: pick one monitor or all of them.
- Touch: tap to click, drag, long-press or two-finger tap to right-click, two fingers to scroll. Pens work like a mouse.
- Wake-on-LAN: add a MAC address to a computer; ViewCraft offers to wake it when it doesn't answer.
- SSH: set a computer to connect through SSH (key from Pageant or ~/.ssh, or a password). The VNC connection is
  tunnelled, and the Files button and drag-and-drop transfer files over SFTP.
- Import .vnc files from RealVNC, TightVNC and UltraVNC viewers (passwords aren't imported).
- Logins: no password, VNC password, Mac Screen Sharing account login (Apple's type 30), RSA-AES (RA2, RA2ne,
  RA2_256, RA2ne_256: TigerVNC 1.13+, wayvnc), and VeNCrypt: certificate TLS (X509Vnc/Plain/None) and anonymous TLS
  (TLSVnc/Plain/None, TigerVNC's default). Electron's TLS library has no anonymous cipher suites, so
  `src/main/vnc/anontls.js` is a small TLS 1.2 client for ECDH_anon/DH_anon with AES-CBC or AES-GCM.
- Encrypted servers: the certificate or RSA key is remembered the first time; you're warned if it changes.
- Encodings: Tight (with JPEG), ZRLE, Hextile, RRE, CopyRect and Raw, plus the remote cursor shape and screen resizes.
- Not yet: the two-step RSA-AES types (13, 133).

## Connect from anywhere by ID

With your ViewCraft server running (see "Remote desktop server (Unraid)" below):

1. On each PC, click **Set up server** on the This PC card, enter the server address (for example
   `viewcraft.example.com`) and, the first time, the enrollment code from the server's log. The PC gets a 9-digit ID
   like **392 567 360**, shown on the card with an online dot.
2. On the PC to reach, turn on **Share this PC**. On the other one, pick **ViewCraft PC** and type the ID.
3. Someone at the shared PC clicks **Allow**, as on the home network.

The two PCs connect directly when they can (**Direct** badge) and through your TURN server when they can't
(**Relayed**, still end-to-end encrypted). "Always go through my relay server" in the server settings forces the relay
and keeps each PC's internet address from the other. If the connection drops, ViewCraft reconnects by itself; the
shared PC lets the same viewer back in within two minutes without asking again (not after either side disconnects).

The server checks each PC's key when it signs in, and the PCs still check each other's keys and sign every setup
message, so the server can't impersonate either PC. Setup messages are tunnelled through the server in the same signed
protocol as on the home network (`src/main/rtc/lan.js`, `src/main/rtc/signaling.js`).

## Share this PC (home network)

Two Windows PCs that both run ViewCraft can connect to each other directly, without a VNC server:

1. On the PC you want to reach, turn on **Share this PC** at the top of the home screen. It shows the address to use.
   The first time, Windows asks whether ViewCraft may use the network: allow it on **private** networks.
2. On the other PC, pick **ViewCraft PC** above the address box, type that address and press Connect.
3. On the shared PC, a prompt says "*name* wants to connect" with **Allow** and **Deny** (it denies by itself after 60
   seconds). While someone is connected, a small bar at the top of the screen says so and has a **Disconnect** button.

The screen goes over WebRTC (H.264 where available), end-to-end encrypted, with the fps, speed and latency readout and a
**Direct** badge in the status bar. Mouse, wheel and keyboard go over a WebRTC data channel and are played back with
Windows `SendInput`. Fit, full screen, screenshots, recording, view-only, the keys menu and touch work as for VNC.

Each install has its own key pair (Ed25519, private key encrypted with DPAPI). Both PCs prove their key when they connect
and every setup message is signed; the prompt shows the viewer's key, and the viewer remembers the shared PC's key and
warns if it changes. Setup uses TCP port 5960 on the home network.

While connected to a ViewCraft PC:

- **Clipboard**: text copied on either PC can be pasted on the other. What was on the shared PC's clipboard before you
  connected stays there; only what's copied during the session comes across.
- **Files**: the folder button browses the shared PC (starting in its user folder). Double-click a file to download it
  to your Downloads folder; **Upload**, or drop files on the remote screen, to send them to the folder on show (the
  Desktop if the dialog isn't open). Files go over the same encrypted WebRTC connection, in 64 KB pieces.
- **Monitors**: with more than one monitor on the shared PC, the monitor button picks which one you see and control.
- **Sound**: the speaker button plays what the shared PC is playing (Windows loopback capture). Off until you turn it on.
- **Quality**: Best (up to 60 fps, 16 Mb/s), Balanced (30 fps, 8 Mb/s) or Fast (30 fps, 2.5 Mb/s, lower detail).

### Unattended access

To reach a PC when nobody is at it, click **Unattended access** on its This PC card and set a password (8 characters or
more). Viewers then get a password box instead of waiting for Allow; **Ask instead** still sends the usual prompt, and
"Remember password on this PC" saves it (encrypted with DPAPI) for next time. The "connected" bar still shows on the
shared PC.

- The password never crosses the network: the PC keeps only a scrypt key and checks an HMAC answer bound to that
  connection and the viewer's key. Five wrong passwords in five minutes pause unattended access for five minutes.
- **Start ViewCraft when I sign in to Windows** (on by default in that dialog) starts it in the tray at sign-in. With
  unattended access on, closing the window keeps ViewCraft sharing from the tray; quit from the tray menu.
- **Turn off** forgets the password and the sign-in start.

For now: one viewer at a time, the PC has to be signed in (ViewCraft runs as your user, not as a Windows service, so it
can't show the sign-in screen or the lock screen), and Windows won't take input for programs running as administrator
(UAC).

## Addresses

| You type | Connects to |
| --- | --- |
| `raspberrypi.local` | port 5900 |
| `192.168.1.20:1` | display 1, port 5901 |
| `192.168.1.20:5905` | port 5905 (numbers of 100 and up are ports) |
| `mac.local::5900` | exactly port 5900 |
| `[fe80::1]:1` | IPv6, display 1 |

## Remote desktop server (Unraid)

Remote desktop by ID needs two small containers on your server. Neither one sees
your screen: video, mouse, keyboard and files go straight between the two PCs, end-to-end encrypted.

- **Signaling** (`server/`, image `ghcr.io/majorhavoc257/viewcraft-signaling`): knows which PCs are online and
  passes connection setup messages between them. Keeps device IDs and public keys in SQLite.
- **TURN** (`coturn/coturn`): relays the (still encrypted) traffic only when the two PCs can't reach each other directly.

### Set up

1. Install the **Docker Compose Manager** plugin from Community Applications.
2. Copy `server/docker-compose.yml` and `server/.env.example` to a new compose stack and save the example as `.env`. Fill in:
   - `TURN_HOST`: your home's name on the internet (a domain or dynamic DNS name pointing at your router).
   - `TURN_SECRET`: a long random string of letters and digits (`openssl rand -hex 32`).
   - `LAN_IP`: the Unraid server's address on your network.
   - `ENROLL_TOKEN`: optional. Leave it empty and the signaling log prints one on first start.
3. Start the stack.
4. Point your reverse proxy (Nginx Proxy Manager, SWAG) or a Cloudflare Tunnel at `http://<unraid>:8787` with
   **WebSockets turned on**, for example `https://viewcraft.example.com`. Opening that address shows the health page.
5. On the router, forward to the Unraid server: **3478 UDP and TCP**, **5349 TCP** (optional, TURN over TLS) and
   **49160-49200 UDP**. TURN can't go through Cloudflare. If your router can't forward UDP, run the `turn` service
   on a small cloud VPS instead, with the same secret.
6. Optional TURN over TLS: put `fullchain.pem` and `privkey.pem` for `TURN_HOST` in `/mnt/user/appdata/viewcraft/certs`
   (copy them from your reverse proxy). Without them coturn just skips port 5349.

The health page (`/`, or JSON at `/health`) shows PCs online and registered, whether new PCs can enroll and whether
coturn answers. `/health` returns 503 when TURN stops answering, so you can point an uptime monitor at it.

Manage PCs from the Unraid terminal:

```
docker exec viewcraft-signaling node src/cli.js list
docker exec viewcraft-signaling node src/cli.js remove 123456789
docker exec viewcraft-signaling node src/cli.js enroll-code
```

The image is built and pushed to GHCR by the **Signaling server** workflow on every push to `main` that touches
`server/`. This repo is private, so the package starts private too: either make the package public under your
GitHub profile's **Packages**, or run `docker login ghcr.io` on Unraid with a token that has `read:packages`.
To build on Unraid instead, swap `image:` for `build: .` in the compose file. The protocol is in `server/PROTOCOL.md`.

## Develop

```
npm install
npm start        # run the app
npm test         # unit tests
npm run icons    # redraw the app icon
npm run dist     # build the Windows installer into dist/
```

Every push to `main` builds the installer on GitHub Actions and, when the version in `package.json` has no release yet,
publishes it straight to release `vX.Y.Z` (no artifact storage used), here and in the public updates repo. A manual
run on `main` (**Run workflow**) publishes whatever is missing (for example the public copy) and keeps the
installer as a 1-day **ViewCraft-Setup** artifact too.

### Releases

Bump `version` in `package.json` and add a section for it at the top of `CHANGELOG.md`; pushing to `main` builds the
installer and publishes the release, with that section as the release notes (`scripts/release-notes.js`).

### Auto-updates

The app checks for updates on start and every 6 hours (click the version in the status bar to check now), downloads in the background and offers **Restart to update**. It reads the feed from the public repo `majorhavoc257/viewcraft-releases` (because this repo is private). For that to work:

1. Create the public repo `majorhavoc257/viewcraft-releases` (empty is fine).
2. Add a repo secret `RELEASES_TOKEN` here: a fine-grained token with *Contents: read and write* on `viewcraft-releases`.

Each release then gets copied there with `latest.yml`, the installer and its blockmap.

### Code signing

Unsigned builds work but show a SmartScreen warning. The build signs automatically when either is set up:

- **Certificate file (.pfx):** secrets `WIN_CSC_LINK` (the .pfx as base64) and `WIN_CSC_KEY_PASSWORD`.
- **Azure Artifact Signing** (like ZipCraft): secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` and variables `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE`, `AZURE_SIGNING_PUBLISHER`.

## Layout

- `src/main/` — Electron main process: window, settings, networking.
- `src/main/sessions.js` — open tabs: routes IPC (`session:*` channels) to a session object, whatever its kind.
- `src/main/session/` — session kinds behind one interface (`base.js`: connect, pointer, key, clipboard, quality,
  stats, files, close). `vnc.js` wraps the RFB client with logins, certificate checks and SSH; `index.js` picks the
  kind from the saved computer (VNC when unset).
- `src/main/session/webrtc.js` — "ViewCraft PC" sessions: finds the PC, checks its key, waits for Allow, passes WebRTC
  setup between the renderer and the host (`src/main/rtc/lan.js` is the protocol, `src/main/identity.js` the key pair).
- `src/main/host/` — Share this PC: `service.js` (listener, consent, input routing), `electron.js` (prompt and capture
  windows), `input.js` + `keymap.js` (SendInput through koffi on Windows, XTEST on Linux for tests), `files.js` (file
  access for the connected viewer).
- `src/renderer/host.*`, `consent.*` — the hidden capture page and the "wants to connect" prompt.
- `src/main/vnc/` — the RFB client: `client.js` (protocol), `decoders.js`, `tight.js`, `auth.js`, `des.js`,
  `ra2.js` + `eax.js` (RSA-AES), `anontls.js` (anonymous TLS).
- `src/preload.js` — the small `window.api` bridge.
- `server/` — the signaling server for remote desktop (Node, WebSocket, SQLite) and the Unraid compose file.
- `src/renderer/` — the UI. `styles.css` uses ZipCraft's colours, fonts and components.
