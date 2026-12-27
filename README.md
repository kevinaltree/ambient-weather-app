# Ambient Weather — local live dashboard

The Ambient Weather app refreshes from the cloud every 5 minutes. This server
gets readings **straight from your console over Wi-Fi** (as often as every
16 seconds) and pushes each one to a live dashboard the moment it arrives.

```
Console ──HTTP upload every 16 s──▶ server.js (this computer) ──live stream──▶ dashboard (iPhone / Mac)
```

The console still uploads to ambientweather.net as before; this is an extra
upload sent to your own computer.

<p align="center">
  <img src="docs/screenshots/iphone-now-light.png" width="260" alt="Current conditions on iPhone: outside temperature, humidity, dew point, today's high and low, and a wind compass">
  <img src="docs/screenshots/iphone-history-dark.png" width="260" alt="History charts in dark mode on iPhone: 24 hours of outside temperature, wind speed and gusts, and pressure">
  <img src="docs/screenshots/iphone-air-quality-light.png" width="260" alt="Pressure and air quality charts on iPhone: PM2.5 outside and inside over 24 hours">
</p>

## 1. Start the server

Needs Node 18+ and nothing else (no `npm install`).

```sh
npm start            # or: PORT=8080 node server.js
```

It prints the dashboard address and the exact settings for step 2, for example:

```
Dashboard:   http://192.168.0.90:8080/
In the awnet app → Customized:
  Enable · Protocol: Ambient Weather
  Server IP: 192.168.0.90 · Path: /data/? · Port: 8080 · Interval: 16
```

The first time, macOS asks whether to allow incoming connections for `node`. Click **Allow**.

## 2. Point the console at it (awnet app)

1. Open the **awnet** app on your phone (it's separate from the Ambient Weather app) and connect to your console.
2. Go to **Customized** (on some firmware it's under *Weather Services*).
3. Set:
   - **Customized:** Enable
   - **Protocol Type:** Ambient Weather (Wunderground also works)
   - **Server IP / Hostname:** the IP the server printed
   - **Path:** `/data/?`
   - **Port:** `8080`
   - **Upload Interval:** `16` (the console's minimum, in seconds)
4. Save. The server terminal logs a line each time a reading arrives.

The server accepts an upload on any path, with either `?` or `&` before the
parameters, so a slightly different path setting still works.

**Give this computer a fixed IP** (a DHCP reservation in your router).
Otherwise the console loses track of it when the IP changes.

## 3. Open the dashboard

Go to `http://<server-ip>:8080/` on any device on your Wi-Fi. On iPhone, tap
**Share → Add to Home Screen** to get an app-style icon.

- The status dot is green while readings arrive. It turns amber if the console
  stops uploading and red if the server can't be reached.
- History covers 1h, 6h, 24h or 48h, with hover/tap readouts.
- The °F button switches to metric.
- Extra sensors the console reports (WH31 temp/humidity, PM2.5, lightning,
  soil, leak) show up under **Other sensors** automatically.

## Try it without the station

```sh
npm start                 # terminal 1
npm run simulate          # terminal 2: fake console upload every 4 s
```

## Data & API

- Readings are saved to `data/readings-YYYY-MM-DD.jsonl`, one JSON object per line.
  Your station's MAC address (PASSKEY) is removed before anything is saved.
- Once a day's file is 48 hours old (counted from the end of that day) it is
  gzipped to `readings-YYYY-MM-DD.jsonl.gz`, about 25× smaller. The check runs at
  startup and hourly. Set `COMPRESS_AFTER_HOURS` to change the cutoff (`0` compresses
  every finished day right away) or to `off` to keep plain files. Open a compressed
  file with `zcat`, or double-click it in Finder.
- `GET /api/latest`: the most recent reading
- `GET /api/history?hours=24`: readings for the last N hours (up to 48)
- `GET /events`: Server-Sent Events stream with one `reading` event per upload

## Run it at login (macOS)

Save the following as `~/Library/LaunchAgents/local.ambient-weather.plist`, after checking
the `node` path with `which node`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>local.ambient-weather</string>
  <key>ProgramArguments</key><array>
    <string>/opt/homebrew/bin/node</string>
    <string>/Users/kaltree/ambient-weather-app/server.js</string>
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/tmp/ambient-weather.log</string>
  <key>StandardErrorPath</key><string>/tmp/ambient-weather.log</string>
</dict></plist>
```

Then run `launchctl load ~/Library/LaunchAgents/local.ambient-weather.plist`.
The Mac needs to stay awake: System Settings → Energy → *Prevent automatic sleeping*.
A Raspberry Pi or other always-on machine also works well. Copy the folder there and
run `node server.js`.

## Deploy on a Synology NAS (Container Manager)

Container Manager builds the image on the NAS from this folder. There's no
registry and nothing to upload except the files. Needs DSM 7.2+.

1. **Copy the project to the NAS.** In Finder, choose Go → Connect to Server →
   `smb://<nas-ip>/docker`, make a folder named `ambient-weather`, and copy in:
   `Dockerfile`, `docker-compose.yml`, `.dockerignore`, `package.json`,
   `server.js`, `lib/`, `public/`, `scripts/`. Also copy `data/` to keep your
   history. (Hidden files: press ⌘⇧. in Finder to see `.dockerignore`.)
2. **Check `docker-compose.yml`.** Set `TZ` to your timezone, and change the
   left-hand port if 8080 is already used on the NAS.
3. **Create the project.** Container Manager → Project → Create.
   - Project name: `ambient-weather`
   - Path: `/docker/ambient-weather`
   - Source: *Use existing docker-compose.yml*
   - Skip the Web Station portal page, tick *Start the project once it is created*, then Done.

   The first build takes a minute or two (it downloads `node:22-alpine`).
4. **Check it.** Open `http://<nas-ip>:8080/`. Server output is in
   Container Manager → Container → `ambient-weather` → Log.
5. **Repoint the console.** In awnet → Customized, set Server IP to the NAS's IP
   (give the NAS a fixed IP in your router).
6. **Stop the copy on your Mac** (Ctrl-C, or `launchctl unload` if you set up the
   login item) so only one server is collecting.

If the DSM firewall is on, allow TCP 8080 from both the console's network and
the network your phone uses.

**Updating:** copy the changed files over the old ones, then go to Project →
`ambient-weather` → Action → **Build**. That rebuilds the image and restarts
the container. `data/` is untouched.

## License

MIT. See [LICENSE](LICENSE).
