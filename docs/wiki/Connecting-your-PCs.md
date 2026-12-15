With the server running ([Server setup on Unraid](Server-setup-on-Unraid.md)), each PC that should be reachable or should connect needs to be
signed in to it once.

## Sign each PC in to your server

1. Install ViewCraft from the latest release and open it.
2. On the **This PC** card at the top of the home screen, click **Set up server**.
3. Fill in:
   - **Server address**: `viewcraft.example.com` (or `http://192.168.1.10:8787` while you're only testing at home).
   - **Enrollment code**: the code from the server's log (see step 6 of the setup page). Only needed the first time
     each PC signs in.
   - **Always go through my relay server**: optional. Forces every connection through coturn, so neither PC learns
     the other's internet address. A little slower; leave it off unless you want that.
4. Save. The card now shows the PC's **9-digit ID**, like **392 567 360**, with a green online dot.

The ID belongs to that PC's key for good. Changing the server address (say from the home address to the https name)
keeps it, as long as it's the same server and database.

## Connect to a PC

1. On the PC you want to reach, turn on **Share this PC**.
2. On the PC you're sitting at, choose **ViewCraft PC** above the address box, type the ID and press **Connect**.
3. Someone at the shared PC clicks **Allow** (it denies by itself after 60 seconds).

The status bar shows **Direct** when the two PCs found a direct path, or **Relayed** when the traffic goes through
coturn. Both are end-to-end encrypted.

## Reach a PC when nobody is at it (unattended)

1. On that PC, click **Unattended access** on the This PC card.
2. Set a password of 8 characters or more. Leave **Start ViewCraft when I sign in to Windows** on.
3. Close the window: ViewCraft keeps sharing from the system tray.

Now viewers get a password box instead of waiting for Allow. Five wrong passwords in five minutes pause unattended
access for five minutes. The password never crosses the network.

Limits for now: the PC must be signed in to Windows (ViewCraft runs as your user, not as a service, so it can't show
the lock screen or sign-in screen), and Windows won't take input for programs running as administrator.

## Manage PCs on the server

From the Unraid terminal:

```
docker exec viewcraft-signaling node src/cli.js list                # every registered PC, with last seen time
docker exec viewcraft-signaling node src/cli.js remove 123456789    # remove a lost or old PC
docker exec viewcraft-signaling node src/cli.js enroll-code         # show the enrollment code again
```

A removed PC needs the enrollment code to sign in again. If the code may have leaked, set a new `ENROLL_TOKEN` in the
stack's `.env` and **Compose Up** again; PCs already registered keep working.
