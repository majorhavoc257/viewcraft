This page sets up the ViewCraft server on Unraid: **one container** from a Docker template, with nothing to fill in.
It takes about 5 minutes. Getting at it from outside your home is on
[Access from outside your home](Access-from-outside-your-home.md); do this page first.

You only need the server for **connect by ID**. Two PCs on the same home network can always connect by address
with **Share this PC**, no server needed.

The container holds everything: the **signaling** server (finds PCs by ID), the **TURN relay** (coturn, for when two
PCs can't reach each other directly) and, if you want it, a **Cloudflare Tunnel**. On first start it makes its own
TURN secret and enrollment code and keeps them in its appdata folder. It finds your home's public IP by itself and
follows it when it changes, so you don't need a dynamic DNS name for the relay.

## What you need

- Unraid 6.12 or newer with Docker enabled.
- Ports **8787**, **3478** and **49160-49200** free on the Unraid server (the container uses host networking).

## 1. Add the template

Open the Unraid **Terminal** (the `>_` icon at the top right) and paste:

```
wget -O /boot/config/plugins/dockerMan/templates-user/my-ViewCraft.xml https://raw.githubusercontent.com/majorhavoc257/viewcraft-releases/main/unraid/viewcraft-server.xml
```

This saves the ViewCraft template to your flash drive, where Unraid keeps its container templates.

## 2. Create the container

1. On the **Docker** tab, click **Add Container**.
2. In **Template**, pick **ViewCraft** (under *User templates*).
3. Leave everything as it is. Two fields show:
   - **Appdata**: `/mnt/user/appdata/viewcraft`. Fine as is.
   - **Cloudflare Tunnel token**: leave empty for now. You add it on the next page if you use Cloudflare.
4. Click **Apply**.

A **ViewCraft** container appears on the Docker tab. Updates come the usual Unraid way: **Check for Updates**, then
**Apply Update**.

## 3. Get the enrollment code

Click the ViewCraft icon on the Docker tab, then **Logs**. Near the top:

```
[viewcraft] Home network address: 192.168.1.10. Public address: 203.0.113.7.
[viewcraft] TURN relay for PCs: 203.0.113.7:3478. Forward 3478 UDP+TCP and 49160-49200 UDP on your router to 192.168.1.10.
Enrollment code for new PCs: uDAJ8d6p07sQ   (set ENROLL_TOKEN to choose your own)
[viewcraft] PCs at home can use http://192.168.1.10:8787 as the server address.
```

Keep the enrollment code somewhere safe (a password manager). Each PC needs it once, the first time it signs in.
Anyone with it can register a PC on your server, so treat it like a password. To see it again later, run
`docker exec ViewCraft viewcraft enroll-code` in the terminal.

## 4. Check it works on your home network

Click the ViewCraft icon, then **WebUI** (or open `http://192.168.1.10:8787`, with your Unraid address). The health
page shows:

- **PCs online** and **registered**: 0 for now.
- **New PCs**: allowed with the enrollment code.
- **TURN relay**: *Answering*, and the **Relay address for PCs** (your public IP).

The same data is at `/health` as JSON. It returns error 503 when the relay stops answering, so you can point Uptime
Kuma or another monitor at it.

You can already test with PCs at home: in ViewCraft, **Set up server**, server address `http://192.168.1.10:8787`.
The `http://` matters: without it ViewCraft assumes `https://`. For use away from home, set up
[Access from outside your home](Access-from-outside-your-home.md) and switch each PC to the https name.

## Optional settings

Click **Show more settings** in the template to see these. All can stay empty.

| Setting | What it does |
| --- | --- |
| **Web port** (`PORT`) | Port for PCs and the health page. Change only if something else on Unraid uses 8787. |
| **Public name for TURN** (`PUBLIC_HOST`) | A name pointing straight at your home IP (DNS only, like `myhome.duckdns.org`). PCs then get this name for the relay instead of the IP. Needed only for TURN over TLS. |
| **Enrollment code** (`ENROLL_TOKEN`) | Your own code instead of the generated one. Change it if the code may have leaked; PCs already registered keep working. |
| **LAN IP** (`LAN_IP`) | The server's address at home, only if the log shows the wrong one (for example with several network cards). |

### TURN over TLS (port 5349)

Some strict networks (hotels, offices) only allow TLS traffic. TURN over TLS helps there. Set **Public name for
TURN**, copy a certificate for that name into `/mnt/user/appdata/viewcraft/certs/` as `fullchain.pem` and
`privkey.pem` (Nginx Proxy Manager keeps them under `letsencrypt/live/npm-N/` in its appdata, SWAG under
`/mnt/user/appdata/swag/etc/letsencrypt/live/<your domain>/`), restart the container and forward **5349 TCP** on the
router. Certificates renew every 60-90 days, so copy them again then (a weekly User Scripts job works).

## Coming from the old two-container setup

If you set up the older Docker Compose stack (`viewcraft-signaling` and `viewcraft-turn`): **Compose Down** that
stack, then follow this page with the same appdata folder (`/mnt/user/appdata/viewcraft`). The container moves the
old database over on first start, so your PCs keep their IDs and the generated enrollment code stays the same. If you
had set your own `ENROLL_TOKEN` in the old `.env`, enter it under **Enrollment code**. Remove the old port forward
for 5349 unless you set up TURN over TLS again.

Not on Unraid? [`server/docker-compose.yml`](https://github.com/majorhavoc257/viewcraft/blob/main/server/docker-compose.yml)
runs the same container on any Docker host.

Next: [Access from outside your home](Access-from-outside-your-home.md).
