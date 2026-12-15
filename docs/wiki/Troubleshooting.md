Start with the health page: `http://<unraid>:8787` at home, or `https://viewcraft.example.com` from outside. It shows
PCs online and registered, whether enrollment is open and whether coturn answers. Container logs are on the Unraid
Docker tab (click the container, **Logs**).

| Problem | What to check |
| --- | --- |
| Compose Up fails with `set TURN_SECRET in .env` or `set LAN_IP in .env` | The `.env` file wasn't saved, or the setting is empty. Edit Stack, ENV File. |
| `pull access denied` or `unauthorized` for `ghcr.io/majorhavoc257/viewcraft-signaling` | The package is still private. Make it public, or `docker login ghcr.io` (setup step 1). |
| `viewcraft-turn` stops right away | Another container already uses 3478, 5349 or 49160-49200 on Unraid. Look at its log. |
| ViewCraft says *not registered with the server* | The PC's first sign-in needs the enrollment code. Copy it again with `enroll-code`. |
| ViewCraft can't reach the server from outside, but the health page opens in a browser | WebSockets are off in the reverse proxy (Nginx Proxy Manager: **Websockets Support**), or Cloudflare Access is in front of it. |
| Server address `192.168.1.10:8787` doesn't work at home | Type `http://192.168.1.10:8787`. Without `http://` ViewCraft uses https. |
| Health page says TURN *Not answering* | Ports 3478 UDP/TCP not forwarded, `TURN_HOST` doesn't point at your home IP, or your router doesn't do NAT loopback (then the check fails from inside even though it works from outside; test from a phone on mobile data). |
| Connects at home, fails from outside, never shows **Relayed** | TURN ports (3478 and 49160-49200 UDP) not forwarded, `TURN_HOST` is proxied by Cloudflare (orange cloud), or your provider uses CGNAT. |
| Worked for days, then connections from outside fail | Your home IP changed. coturn reads it only at start: restart `viewcraft-turn`. Check your DDNS updater is running. |
| *rate-limited* | Too many sign-in tries from one address (10, then one every 6 seconds). Wait a minute. |
| A PC is shown offline | It's asleep, ViewCraft isn't running, or it lost its internet connection. The server drops silent PCs after missed pings. |

### Useful commands

```
docker logs --tail 50 viewcraft-signaling
docker logs --tail 50 viewcraft-turn
docker exec viewcraft-signaling node src/cli.js list
curl -s http://localhost:8787/health
```

The full signaling protocol is in
[`server/PROTOCOL.md`](https://github.com/majorhavoc257/viewcraft/blob/main/server/PROTOCOL.md).
