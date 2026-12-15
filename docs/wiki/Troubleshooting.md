Start with the health page: `http://<unraid>:8787` at home, or `https://viewcraft.example.com` from outside. It shows
PCs online and registered, whether enrollment is open, whether the TURN relay answers, the relay address PCs get and
the Cloudflare Tunnel state. Container logs are on the Unraid Docker tab (click the ViewCraft icon, **Logs**).

| Problem | What to check |
| --- | --- |
| **Add Container** has no ViewCraft template | The `wget` in setup step 1 didn't run or failed. Run it again in the Unraid terminal. |
| `pull access denied` or `unauthorized` for `ghcr.io/majorhavoc257/viewcraft-server` | The image isn't public yet. |
| Log shows `[coturn]` errors about ports in use, or the container stops right away | Another container already uses 8787, 3478, 5349 or 49160-49200 on Unraid. Change **Web port** for 8787; stop the other container for the TURN ports. |
| Log says it could not find your public IP | The server has no internet, or UDP to the outside is blocked. It tries again every 5 minutes. If you have a fixed IP, set `PUBLIC_IP` in the template (**Add another Path, Port, Variable**). |
| Health page: **Cloudflare Tunnel** *Token refused* | Copy the token again from the tunnel's install page in Cloudflare (only the text after `--token`). |
| Tunnel *Connected* but the hostname shows a Cloudflare error 502 | The tunnel's public hostname must point at `localhost:8787`, type **HTTP** (not HTTPS). |
| ViewCraft says *not registered with the server* | The PC's first sign-in needs the enrollment code. Copy it again with `enroll-code`. |
| ViewCraft can't reach the server from outside, but the health page opens in a browser | WebSockets are off in the reverse proxy (Nginx Proxy Manager: **Websockets Support**), or Cloudflare Access is in front of it. |
| Connections through Cloudflare work, but never **Relayed** | Expected if you didn't forward the TURN ports: TURN can't go through a Cloudflare Tunnel. Forward 3478 and 49160-49200, or use Tailscale. |
| Server address `192.168.1.10:8787` doesn't work at home | Type `http://192.168.1.10:8787`. Without `http://` ViewCraft uses https. |
| Health page says TURN *Not answering* | The relay inside the container isn't running: look for `[coturn]` errors in the log. |
| Connects at home, fails from outside, never shows **Relayed** | TURN ports (3478 and 49160-49200 UDP) not forwarded, **Public name for TURN** is proxied by Cloudflare (orange cloud), or your provider uses CGNAT. |
| Worked for days, then relayed connections fail | Your home IP changed less than 5 minutes ago: the server picks it up on its next check (the log says *Your public IP changed*). |
| *rate-limited* | Too many sign-in tries from one address (10, then one every 6 seconds). Wait a minute. |
| A PC is shown offline | It's asleep, ViewCraft isn't running, or it lost its internet connection. The server drops silent PCs after missed pings. |

### Useful commands

```
docker logs --tail 50 ViewCraft
docker exec ViewCraft viewcraft list
docker exec ViewCraft viewcraft enroll-code
curl -s http://localhost:8787/health
```

The full signaling protocol is in
[`server/PROTOCOL.md`](https://github.com/majorhavoc257/viewcraft/blob/main/server/PROTOCOL.md).
