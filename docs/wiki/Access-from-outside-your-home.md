To connect by ID when you're away from home, two things must be reachable from the internet:

1. **The signaling server**, over **https** (secure WebSocket, `wss://`). This goes through a reverse proxy or a
   Cloudflare Tunnel, which gives it a certificate.
2. **coturn**, on its own ports, forwarded straight from the router. TURN can't go through a reverse proxy or
   Cloudflare.

Do [Server setup on Unraid](Server-setup-on-Unraid.md) first.

## Step 1: a name for your home

ViewCraft PCs need a name that points to your home's internet address.

| You have | Use |
| --- | --- |
| Your own domain | An A record, e.g. `home.example.com`, pointing at your home IP, kept up to date by a dynamic DNS updater (most home IPs change). On Unraid, the **cloudflare-ddns** or **ddclient** containers do this. |
| No domain | A free **DuckDNS** name: sign in at duckdns.org, create `myhome.duckdns.org`, and run the **duckdns** container from Community Applications with your token so it stays current. |
| Cloudflare for DNS | Same as your own domain, but the record for `TURN_HOST` must be **DNS only** (grey cloud). The signaling name can be proxied (orange) or go through a tunnel. |

Usually you'll have two names: `home.example.com` (used as `TURN_HOST`, must be DNS only) and
`viewcraft.example.com` (the signaling address the PCs use). With DuckDNS, any name under yours works without extra
setup, so `viewcraft.myhome.duckdns.org` already points home.

## Step 2: forward ports on your router

In the router's port forwarding page (sometimes called *virtual servers* or *NAT*), forward these to the Unraid
server's address (e.g. `192.168.1.10`), same port inside and outside:

| Port | Protocol | For | Needed? |
| --- | --- | --- | --- |
| 3478 | UDP **and** TCP | TURN and STUN | Yes |
| 49160-49200 | UDP | TURN relay traffic | Yes |
| 5349 | TCP | TURN over TLS | Only if you did step 8 of the setup page |
| 443 (and 80) | TCP | Reverse proxy, for the signaling server | Only with Nginx Proxy Manager or SWAG. **Not** with Cloudflare Tunnel. |

Don't forward 8787 itself: the signaling server should only be reached through https.

Unraid's own web interface uses ports 80 and 443 by default. That's why Nginx Proxy Manager and SWAG usually run on
other ports (like 1880 and 18443) on Unraid; then forward outside port 80 to 1880 and 443 to 18443.

If your internet provider uses **CGNAT** (the router's WAN address starts with `100.64`-`100.127`, or differs from what
whatismyip shows), forwarding won't work. Ask the provider for a public IP, or run only the `turn` service on a small
cloud VPS with the same `TURN_SECRET` and point `TURN_HOST` at the VPS.

## Step 3: https for the signaling server

Pick **one** of the three. In all of them, the target is `http://<unraid address>:8787` and **WebSockets must be
on**. When it works, opening `https://viewcraft.example.com` shows the ViewCraft health page.

### Option A: Nginx Proxy Manager

1. Install **Nginx-Proxy-Manager-Official** from Community Applications if you don't have it, and forward 80 and 443
   to it (step 2).
2. Open its web UI, **Hosts**, **Proxy Hosts**, **Add Proxy Host**.
3. **Details** tab:
   - Domain Names: `viewcraft.example.com`
   - Scheme: `http`
   - Forward Hostname / IP: `192.168.1.10` (your Unraid address)
   - Forward Port: `8787`
   - Turn on **Websockets Support** and **Block Common Exploits**.
4. **SSL** tab: **Request a new SSL Certificate**, turn on **Force SSL** and **HTTP/2 Support**, agree to the Let's
   Encrypt terms, save.

### Option B: SWAG

1. In `/mnt/user/appdata/swag/nginx/proxy-confs/`, create `viewcraft.subdomain.conf` with:

   ```nginx
   server {
       listen 443 ssl;
       listen [::]:443 ssl;
       server_name viewcraft.*;

       include /config/nginx/ssl.conf;
       client_max_body_size 0;

       location / {
           include /config/nginx/proxy.conf;
           include /config/nginx/resolver.conf;
           set $upstream_app 192.168.1.10;
           set $upstream_port 8787;
           set $upstream_proto http;
           proxy_pass $upstream_proto://$upstream_app:$upstream_port;
       }
   }
   ```

   SWAG's `proxy.conf` already passes the WebSocket upgrade headers.
2. Add `viewcraft` to the `SUBDOMAINS` setting of the SWAG container (unless you use a wildcard certificate), then
   restart SWAG.

### Option C: Cloudflare Tunnel (no 80/443 forwarding)

Your domain must use Cloudflare for DNS.

1. In the Cloudflare dashboard, **Zero Trust**, **Networks**, **Tunnels**, **Create a tunnel** (type Cloudflared).
   Copy the token it shows.
2. On Unraid, install the **cloudflared** container from Community Applications and give it that token.
3. In the tunnel, add a **Public hostname**: subdomain `viewcraft`, your domain, service type **HTTP**, URL
   `192.168.1.10:8787`. WebSockets work through tunnels without extra settings.
4. Still forward the TURN ports (3478, 49160-49200) on the router, and keep `TURN_HOST` as a **DNS only** record that
   your DDNS updater keeps current. The tunnel only carries the signaling server.

Don't put Cloudflare Access (a login page) in front of the signaling hostname: ViewCraft can't sign in through it.

## Step 4: switch your PCs to the https name

On each PC, open **Set up server** on the This PC card and change the server address to `viewcraft.example.com`
(no `https://` needed). The PC keeps its ID and doesn't need the enrollment code again.

## Check from outside

With a phone on mobile data (Wi-Fi off), open `https://viewcraft.example.com`: you should see the health page. Then try
a real connection from a PC on another network, like a phone hotspot. The status bar says **Direct** or **Relayed**;
both are fine. Relayed means coturn is doing its job.

Next: [Connecting your PCs](Connecting-your-PCs.md).
