This page sets up the ViewCraft server on Unraid: the **signaling** container and **coturn** (TURN), as one stack in
the Docker Compose Manager plugin. It takes about 15 minutes. Getting at it from outside your home is on
[Access from outside your home](Access-from-outside-your-home.md); do this page first.

You only need the server for **connect by ID**. Two PCs on the same home network can always connect by address
with **Share this PC**, no server needed.

## What you need

- Unraid 6.12 or newer with Docker enabled.
- The Unraid server's address on your home network, for example `192.168.1.10`. A fixed address is best: set a DHCP
  reservation for it on your router.
- A name for your home on the internet: your own domain, or a free dynamic DNS name like `myhome.duckdns.org`.
  See [Access from outside your home](Access-from-outside-your-home.md) if you don't have one yet. You can finish this page with a placeholder and come
  back.

## 1. Let Unraid pull the signaling image

The image lives on GitHub's container registry (GHCR). The ViewCraft repository is private, so the image package
starts out private too and Unraid can't pull it. Pick one:

- **Make the package public** (easiest): on GitHub, open your profile, **Packages**, `viewcraft-signaling`,
  **Package settings**, then **Change visibility** to **Public**. Only the server image becomes public; the source code
  stays private.
- **Or log in from Unraid**: create a classic personal access token with only `read:packages`, then in the Unraid
  terminal run `docker login ghcr.io -u majorhavoc257` and paste the token as the password.

## 2. Install Docker Compose Manager

1. In Unraid, open **Apps** (Community Applications).
2. Search for **Docker Compose Manager** (by dcflacco) and install it.
3. A **Compose** section now shows at the bottom of the **Docker** tab.

## 3. Create the stack

1. On the **Docker** tab, scroll to **Compose** and click **Add New Stack**. Name it `viewcraft`.
2. Click the gear icon next to the new stack, then **Edit Stack** and **Compose File**.
3. Paste the contents of [`server/docker-compose.yml`](https://github.com/majorhavoc257/viewcraft/blob/main/server/docker-compose.yml)
   and save. You don't need to change anything in it; all your settings go in the `.env` file next.

## 4. Fill in the .env file

Click the gear again, **Edit Stack**, then **ENV File**, paste this and change the values:

```ini
# Your home's name on the internet (domain or dynamic DNS). Used for TURN.
TURN_HOST=home.example.com

# Long random secret shared by signaling and coturn. Letters and digits only.
TURN_SECRET=paste-a-long-random-string-here

# The Unraid server's address on your home network.
LAN_IP=192.168.1.10

# Code a new PC needs once to register. Leave empty and the server makes one and prints it in its log.
ENROLL_TOKEN=

# Port on Unraid for the signaling container. Your reverse proxy points at this.
SIGNALING_PORT=8787

# Optional: folder with fullchain.pem and privkey.pem for TURN over TLS (port 5349).
TURN_CERTS=/mnt/user/appdata/viewcraft/certs

# Where the database lives.
APPDATA=/mnt/user/appdata/viewcraft
```

| Setting | What to put | Notes |
| --- | --- | --- |
| `TURN_HOST` | `home.example.com` or `myhome.duckdns.org` | Must point **straight at your home IP**. If you use Cloudflare, this record must be **DNS only** (grey cloud), not proxied. |
| `TURN_SECRET` | 64 random letters and digits | Make one in the Unraid terminal with `openssl rand -hex 32`. Don't use symbols. |
| `LAN_IP` | e.g. `192.168.1.10` | coturn uses it to tell PCs on the home network to talk to it directly. |
| `ENROLL_TOKEN` | empty, or your own code | Anyone with this code can register a PC on your server, so treat it like a password. |
| `SIGNALING_PORT` | `8787` | Change only if something else on Unraid uses 8787. |
| `TURN_CERTS` | leave as is | Optional. Without certificate files coturn just skips port 5349. |
| `APPDATA` | leave as is | The SQLite database is in `signaling/` under this folder. Include it in your appdata backup. |

Save the file.

## 5. Start it

Click **Compose Up** for the `viewcraft` stack. Two containers appear on the Docker tab: `viewcraft-signaling` and
`viewcraft-turn`.

`viewcraft-turn` uses **host networking**, so it listens on the Unraid server itself on ports **3478** (UDP and TCP),
**5349** (TCP) and **49160-49200** (UDP). Nothing else on Unraid may use those ports.

## 6. Get the enrollment code

If you left `ENROLL_TOKEN` empty, the server made one on first start. Either:

- click the `viewcraft-signaling` icon on the Docker tab, then **Logs**, and look for
  `Enrollment code for new PCs: ...`, or
- in the Unraid terminal run:

  ```
  docker exec viewcraft-signaling node src/cli.js enroll-code
  ```

Keep it somewhere safe (a password manager). Each PC needs it once, the first time it signs in.

## 7. Check it works on your home network

Open `http://192.168.1.10:8787` (your Unraid address) in a browser. The ViewCraft health page shows:

- **PCs online** and **registered**: 0 for now.
- **Enrollment**: open.
- **TURN**: *Answering at home.example.com:3478* once your router forwards port 3478 (next page). Before that, or if your
  router doesn't support NAT loopback, it may say *Not answering*. That alone doesn't stop anything working.

The same data is at `http://192.168.1.10:8787/health` as JSON. It returns error 503 when TURN stops answering, so you
can point Uptime Kuma or another monitor at it.

You can already test with PCs at home: in ViewCraft, **Set up server**, server address `http://192.168.1.10:8787`.
The `http://` matters: without it ViewCraft assumes `https://`. For use away from home, set up
[Access from outside your home](Access-from-outside-your-home.md) and switch each PC to the https name.

## 8. Optional: TURN over TLS (port 5349)

Some strict networks (hotels, offices) only allow port 443-style TLS traffic. TURN over TLS helps there.

1. Copy a certificate for `TURN_HOST` from your reverse proxy into `/mnt/user/appdata/viewcraft/certs/` as
   `fullchain.pem` and `privkey.pem`.
   - Nginx Proxy Manager keeps them in its appdata under `letsencrypt/live/npm-N/` (N is the certificate's number).
   - SWAG keeps them in `/mnt/user/appdata/swag/etc/letsencrypt/live/<your domain>/`.
2. Restart `viewcraft-turn`.
3. Forward **5349 TCP** on the router (see the next page).

Certificates renew every 60-90 days, so either copy them again then, or use a User Scripts job that copies them weekly
and runs `docker restart viewcraft-turn`.

## Updating

On the Docker tab, click **Update Stack** (or **Compose Pull** then **Compose Up**) for `viewcraft`. New signaling
images are built automatically whenever the server code changes on `main`. Your registered PCs and enrollment code are
kept in the appdata folder.

Next: [Access from outside your home](Access-from-outside-your-home.md).
