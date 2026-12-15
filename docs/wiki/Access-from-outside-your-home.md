To connect by ID when you're away from home, two things must be reachable from the internet:

1. **The signaling server**, over **https** (secure WebSocket, `wss://`). A **Cloudflare Tunnel** does this with no
   ports opened, or a reverse proxy (Nginx Proxy Manager, SWAG) with ports 80 and 443 forwarded.
2. **The TURN relay**, on its own ports forwarded from the router. TURN is UDP traffic: it **can't go through a
   Cloudflare Tunnel** or a reverse proxy.

Do [Server setup on Unraid](Server-setup-on-Unraid.md) first.

## Do I need the relay?

Often not. Most of the time two PCs find a direct path to each other (the status bar says **Direct**), and the
signaling server alone is enough. The relay is the fallback for networks where that fails: strict company or hotel
Wi-Fi, mobile networks, double NAT. Without it those connections fail instead of showing **Relayed**.

So the options are:

| You do | Works |
| --- | --- |
| Signaling (step 1) + forward the TURN ports (step 2) | Everywhere. Recommended. |
| Signaling only (step 1) | When a direct path works, which is most of the time. |
| Tailscale on both PCs, plus signaling | Everywhere, with no port forwarding: see [With Tailscale](#with-tailscale). |

## Step 1: https for the signaling server

Pick **one**. When it works, opening `https://viewcraft.example.com` shows the ViewCraft health page.

### Option A: Cloudflare Tunnel (easiest, no ports opened)

Your domain must use Cloudflare for DNS. The ViewCraft container runs the tunnel itself.

1. In the Cloudflare dashboard, open **Zero Trust**, **Networks**, **Tunnels**, **Create a tunnel**, type
   **Cloudflared**, and give it a name like `viewcraft`.
2. On the install page, copy the **token**: the long text after `--token` in any of the commands shown. You don't
   need to run those commands.
3. Add a **Public hostname**: subdomain `viewcraft`, your domain, service type **HTTP**, URL `localhost:8787`.
   WebSockets work through tunnels without extra settings.
4. On Unraid, click the ViewCraft icon on the Docker tab, **Edit**, paste the token into **Cloudflare Tunnel token**
   and **Apply**.

The health page then shows **Cloudflare Tunnel: Connected**. If it says *Token refused*, copy the token again.

Don't put Cloudflare Access (a login page) in front of the signaling hostname: ViewCraft can't sign in through it.

Already running a **cloudflared** container for other services? Leave the token empty and add the public hostname to
your existing tunnel instead, with URL `192.168.1.10:8787` (your Unraid address).

### Option B: Nginx Proxy Manager

You need a name pointing at your home IP: your own domain, or a free [DuckDNS](https://www.duckdns.org) name kept
current by the **duckdns** container from Community Applications. Forward ports 80 and 443 to Nginx Proxy Manager
(on Unraid it usually runs on 1880 and 18443: forward outside 80 to 1880 and 443 to 18443).

1. Open Nginx Proxy Manager, **Hosts**, **Proxy Hosts**, **Add Proxy Host**.
2. **Details** tab: Domain Names `viewcraft.example.com`, Scheme `http`, Forward Hostname / IP `192.168.1.10` (your
   Unraid address), Forward Port `8787`. Turn on **Websockets Support** and **Block Common Exploits**.
3. **SSL** tab: **Request a new SSL Certificate**, turn on **Force SSL** and **HTTP/2 Support**, save.

### Option C: SWAG

Same name and port forwarding as option B. In `/mnt/user/appdata/swag/nginx/proxy-confs/`, create
`viewcraft.subdomain.conf`:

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

SWAG's `proxy.conf` already passes the WebSocket upgrade headers. Add `viewcraft` to the `SUBDOMAINS` setting of the
SWAG container (unless you use a wildcard certificate), then restart SWAG.

Don't forward 8787 itself: the signaling server should only be reached through https.

## Step 2: forward the TURN ports

In the router's port forwarding page (sometimes called *virtual servers* or *NAT*), forward these to the Unraid
server's address (e.g. `192.168.1.10`), same port inside and outside:

| Port | Protocol | For |
| --- | --- | --- |
| 3478 | UDP **and** TCP | TURN and STUN |
| 49160-49200 | UDP | TURN relay traffic |
| 5349 | TCP | Only if you set up TURN over TLS |

That's all: the container tells PCs your public IP and follows it when it changes (it checks every 5 minutes and
restarts the relay with the new address). You don't need a DNS name for the relay. If you'd like PCs to use a name
instead, set **Public name for TURN** to one that points straight at your home IP; with Cloudflare that record must be
**DNS only** (grey cloud), never proxied.

If your internet provider uses **CGNAT** (the router's WAN address starts with `100.64`-`100.127`, or differs from what
whatismyip shows), forwarding won't work. Ask the provider for a public IP, or use Tailscale.

### With Tailscale

If you'd rather not open any ports, install [Tailscale](https://tailscale.com) on the PCs you connect between (and
sign them in to the same tailnet). ViewCraft then usually finds a direct path between them over Tailscale, which works
through CGNAT and strict networks, so the relay isn't needed. Keep the signaling server on the Cloudflare Tunnel so
PCs still find each other by ID.

## Step 3: switch your PCs to the https name

On each PC, open **Set up server** on the This PC card and change the server address to `viewcraft.example.com`
(no `https://` needed). The PC keeps its ID and doesn't need the enrollment code again.

## Check from outside

With a phone on mobile data (Wi-Fi off), open `https://viewcraft.example.com`: you should see the health page. Then try
a real connection from a PC on another network, like a phone hotspot. The status bar says **Direct** or **Relayed**;
both are fine. Relayed means the TURN relay is doing its job.

Next: [Connecting your PCs](Connecting-your-PCs.md).
