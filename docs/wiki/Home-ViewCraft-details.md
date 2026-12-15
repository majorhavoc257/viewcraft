## What ViewCraft is

ViewCraft is a Windows app that does two jobs in one window:

- **Remote desktop between your own PCs.** Two PCs running ViewCraft connect to each other: on the home network by
  address, or from anywhere by a 9-digit ID (like **392 567 360**) through a small server you run on Unraid. The screen
  goes over WebRTC, end-to-end encrypted, with clipboard, file transfer, monitor choice, sound and unattended access.
- **A VNC viewer** for any standard VNC server: Raspberry Pi (RealVNC, TigerVNC, wayvnc), Mac Screen Sharing, TightVNC,
  UltraVNC and others.

Download the installer from the latest release. Installed copies update themselves.

## Pages

| Page | What it covers |
| --- | --- |
| [Server setup on Unraid](Server-setup-on-Unraid.md) | One container from a Docker template, nothing to fill in |
| [Access from outside your home](Access-from-outside-your-home.md) | Cloudflare Tunnel (built in), Nginx Proxy Manager or SWAG, TURN port forwarding, Tailscale |
| [Connecting your PCs](Connecting-your-PCs.md) | Enrollment code, the 9-digit ID, Share this PC, unattended access |
| [Troubleshooting](Troubleshooting.md) | Health page, logs, common problems and the management commands |

## How the pieces fit

```
   PC A (ViewCraft)                                   PC B (ViewCraft)
        |  \                                            /  |
        |   \---- wss:// (setup messages) ----\        /   |
        |                                  [Signaling]     |
        |                                  on Unraid       |
        |                                                  |
        +======== screen, input, files (WebRTC) ===========+
                  direct when possible, otherwise
                  through [coturn TURN relay] on Unraid
```

Both run in one container, `ghcr.io/majorhavoc257/viewcraft-server`:

- **Signaling** knows which PCs are online and passes the short connection setup messages between them. It keeps each
  PC's ID and public key in a small SQLite file.
- **TURN** (coturn) relays the traffic only when the two PCs can't reach each other directly. The traffic it relays
  is still end-to-end encrypted.
- **Cloudflare Tunnel** (optional) makes the signaling server reachable over https without opening ports.
- The server never sees your screen, keystrokes or files. Every setup message is signed by the PCs themselves,
  so even a compromised server can't pretend to be one of your PCs.

## Feature list

**ViewCraft PC to ViewCraft PC**

- Connect by address on the home network, or by 9-digit ID from anywhere.
- **Direct** or **Relayed** badge in the status bar, and a live fps, speed and latency readout.
- Clipboard text both ways, file browser with download and upload (or drop files on the remote screen).
- Monitor picker, remote sound (off until you turn it on), quality presets Best, Balanced and Fast.
- Allow/Deny prompt on the shared PC, or **unattended access** with a password.
- Reconnects on its own after a drop; the same viewer gets back in within two minutes without a new prompt.

**VNC**

- Saved computers with screenshots, tabs, full screen, view-only, keys menu, recording and screenshots.
- SSH tunnelling with SFTP file transfer, Wake-on-LAN, .vnc file import.
- Logins: VNC password, Mac account login, RSA-AES, VeNCrypt and anonymous TLS.
