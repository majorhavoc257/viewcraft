# Changelog

## 1.8.1

- Automatic updates are switched on: installed copies now find new versions by themselves.

## 1.8.0

- What's new: after an update, ViewCraft says so once and links to these notes.
- The installer's uninstaller also removes "Start ViewCraft when I sign in".
- Unattended access: the password box's button says Connect.
- README reorganised around the two ways to connect: ViewCraft PCs and VNC servers.

## 1.7.0: Unattended access

- Set a password on a shared PC to connect without anyone clicking Allow. The password never crosses the network,
  and five wrong tries pause unattended access for five minutes.
- Viewers can remember the password; "Ask instead" still sends the usual prompt.
- Start ViewCraft when you sign in to Windows. It waits in the tray and keeps sharing when its window is closed.

## 1.6.0: Clipboard, files, monitors and sound

- Clipboard text both ways with ViewCraft PCs.
- Browse the other PC's files, download, and upload (button or drag and drop onto the screen).
- Pick which monitor to see on a PC with more than one.
- Optional sound from the other PC.

## 1.5.0: Connect from anywhere

- Your own ViewCraft server (Unraid containers: signaling and TURN) gives each PC a 9-digit ID.
- Connect by ID from anywhere: direct when possible, through your relay otherwise (Direct or Relayed badge).
- Reconnects by itself; the same viewer gets straight back in within two minutes.

## 1.4.0: Share this PC

- Two Windows PCs running ViewCraft connect to each other on the home network over WebRTC (H.264), end-to-end
  encrypted, with an Allow or Deny prompt and a "connected" bar on the shared PC.

## 1.3.1

- Internal: the session layer is split by protocol, ready for remote desktop. No visible change.

## 1.3.0

- Automatic updates, code signing setup and a public release feed.

## 1.2.0

- Tabs, view-only, quality presets, keys menu with your own shortcuts, screenshots and recording, multi-monitor
  servers, touch, Wake-on-LAN, SSH tunnels with SFTP file transfer, and .vnc import.

## 1.1.0

- RSA-AES and anonymous-TLS logins (TigerVNC's defaults) and Tight encoding.

## 1.0.0

- First release: connect to VNC servers, saved computers, clipboard sync, scaling, full screen, reconnect on drop and
  certificate change warnings.
