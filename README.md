# ViewCraft

A simple VNC viewer for Windows, in the same style as ZipCraft. It connects to any standard VNC server: Raspberry Pi
(RealVNC, TigerVNC, wayvnc), Mac Screen Sharing, and Windows servers like TightVNC and UltraVNC.

## Status

| Step | What | State |
| --- | --- | --- |
| 1 | Project, look, Windows installer build | Done |
| 2 | VNC engine: connect, log in, see the screen, mouse and keyboard | Next |
| 3 | Saved connections, clipboard sync, scale-to-fit, fullscreen | Planned |
| 4 | Reconnect, clear errors, polish | Planned |

Today the app checks an address and tells you whether a VNC server answers there.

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
- `src/preload.js` — the small `window.api` bridge.
- `src/renderer/` — the UI. `styles.css` uses ZipCraft's colours, fonts and components.
