# ViewCraft

A simple VNC viewer for Windows, in the same style as ZipCraft. It connects to any standard VNC server: Raspberry Pi
(RealVNC, TigerVNC, wayvnc), Mac Screen Sharing, and Windows servers like TightVNC and UltraVNC.

## Status

| Step | What | State |
| --- | --- | --- |
| 1 | Project, look, Windows installer build | Done |
| 2 | VNC engine: connect, log in, see the screen, mouse and keyboard | Done |
| 3 | Saved connections, clipboard sync, fullscreen, scaling options | Done |
| 4 | Reconnect, certificate check, polish | Done |

## What works

- Connect, see the remote screen and use mouse, wheel and keyboard.
- Every computer you connect to is saved on the home screen. Tick "Remember password" to store the password,
  encrypted with Windows DPAPI for your user account (Electron `safeStorage`). Edit or remove from the card's pencil.
- Clipboard text syncs both ways (Latin-1, the classic VNC clipboard).
- Fit to window or actual size (remembered per computer), and full screen with Ctrl+Alt+Enter. In full screen,
  touch the top edge for a bar with Ctrl+Alt+Del, exit and disconnect.
- If the connection drops, the last picture stays up and ViewCraft reconnects on its own (5 tries over about 30 seconds).
- The window remembers its size and position.
- Logins: no password, VNC password, Mac Screen Sharing account login (Apple's type 30), RSA-AES (RA2, RA2ne,
  RA2_256, RA2ne_256: TigerVNC 1.13+, wayvnc), and VeNCrypt: certificate TLS (X509Vnc/Plain/None) and anonymous TLS
  (TLSVnc/Plain/None, TigerVNC's default). Electron's TLS library has no anonymous cipher suites, so
  `src/main/vnc/anontls.js` is a small TLS 1.2 client for ECDH_anon/DH_anon with AES-CBC or AES-GCM.
- Encrypted servers: the certificate or RSA key is remembered the first time; you're warned if it changes.
- Encodings: Tight (with JPEG), ZRLE, Hextile, RRE, CopyRect and Raw, plus the remote cursor shape and screen resizes.
- Not yet: the two-step RSA-AES types (13, 133).

## Addresses

| You type | Connects to |
| --- | --- |
| `raspberrypi.local` | port 5900 |
| `192.168.1.20:1` | display 1, port 5901 |
| `192.168.1.20:5905` | port 5905 (numbers of 100 and up are ports) |
| `mac.local::5900` | exactly port 5900 |
| `[fe80::1]:1` | IPv6, display 1 |

## Develop

```
npm install
npm start        # run the app
npm test         # unit tests
npm run icons    # redraw the app icon
npm run dist     # build the Windows installer into dist/
```

Every push to `main` builds the installer on GitHub Actions (the run's **ViewCraft-Setup** artifact).
To publish a release, bump `version` in `package.json` and push to `main`: the build publishes the installer as release `vX.Y.Z` when that release doesn't exist yet.

## Layout

- `src/main/` — Electron main process: window, settings, networking.
- `src/main/vnc/` — the RFB client: `client.js` (protocol), `decoders.js`, `tight.js`, `auth.js`, `des.js`,
  `ra2.js` + `eax.js` (RSA-AES), `anontls.js` (anonymous TLS).
- `src/preload.js` — the small `window.api` bridge.
- `src/renderer/` — the UI. `styles.css` uses ZipCraft's colours, fonts and components.
