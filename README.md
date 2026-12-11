# ViewCraft

A simple VNC viewer for Windows, in the same style as ZipCraft. It connects to any standard VNC server: Raspberry Pi
(RealVNC, TigerVNC, wayvnc), Mac Screen Sharing, and Windows servers like TightVNC and UltraVNC.

## Status

| Step | What | State |
| --- | --- | --- |
| 1 | Project, look, Windows installer build | Done |
| 2 | VNC engine: connect, log in, see the screen, mouse and keyboard | Done |
| 3 | Saved connections, clipboard sync, fullscreen, scaling options | Next |
| 4 | Reconnect, clear errors, polish | Planned |

## What works

- Connect, see the remote screen (scaled down to fit the window) and use mouse, wheel and keyboard.
- Logins: no password, VNC password, Mac Screen Sharing account login (Apple's type 30), and VeNCrypt over TLS
  (X509Vnc, X509Plain, X509None, Plain). Anonymous-TLS VeNCrypt types aren't available in Electron's TLS library.
- Encodings: ZRLE, Hextile, RRE, CopyRect and Raw, plus the remote cursor shape and screen resizes.
- Not yet: RealVNC's own login and RSA-AES (newer wayvnc and TigerVNC). Set those servers to allow VNC password login.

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

Every push to `main` builds the installer on GitHub Actions. Download it from the run's **ViewCraft-Setup** artifact.

## Layout

- `src/main/` — Electron main process: window, settings, networking.
- `src/main/vnc/` — the RFB client: `client.js` (protocol), `decoders.js`, `auth.js`, `des.js`.
- `src/preload.js` — the small `window.api` bridge.
- `src/renderer/` — the UI. `styles.css` uses ZipCraft's colours, fonts and components.
