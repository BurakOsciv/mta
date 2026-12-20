# MTA:SA Cloud Panel (Lemehost-style Web Host)

A complete **HTML + CSS + Node.js + Docker** control panel and 24/7 dedicated server host for **Multi Theft Auto: San Andreas (MTA:SA)**.

It pre-installs the **official MTA:SA Linux x64 dedicated server**, **baseconfig**, and **default official resources** inside the Docker image and stores your server persistently in `/data/mta` so uploaded resources, configs, accounts, and backups survive redeploys.

## Features
- **Dashboard & Power Controls**: Start, Stop (graceful `shutdown`), Restart, Force Kill, auto-restart on crash, auto-start on boot, CPU/RAM sparklines, uptime, and live online player list (Kick/Ban) via native UDP ASE query.
- **Live WebSocket Console**: Real-time log stream, colorized log levels, timestamps, filtering, history (`↑`/`↓`), Tab autocomplete, quick commands (`refresh`, `refreshall`, `list`, `status`, `say`, `aclrequest list all`, `help`), and `server.log` download.
- **Resources Manager**: Folders, `.zip` archives, and `[category]` folders. Start/stop/restart, toggle auto-start (`mtaserver.conf`), drag-and-drop ZIP upload with auto-extract & auto-refresh, boilerplate Lua resource generator, ZIP download, delete, and direct link to file editor.
- **File Manager + Code Editor**: Browse, drag-and-drop upload, download, rename, delete, zip/unzip, and edit `.lua`, `.xml`, `.conf`, `.json`, `.log`, `.txt` in the browser (`Ctrl+S` save, line numbers, Tab indent).
- **Config & ACL**: Visual + raw XML editors for `mtaserver.conf` and `acl.xml`, plus quick Admin/ACL manager.
- **Backups & Scheduler**: One-click ZIP backups (full/resources/configs), download/restore, and recurring tasks.
- **Security**: First-visit admin setup screen (or env vars), `bcryptjs` hashing, signed `HttpOnly` cookies, login rate limit, path traversal & Zip-Slip protection, audit log.

## ⚠️ Important: Public Joining & Railway UDP Limitation

MTA:SA requires:
- **UDP `22003`** — Game server port (`serverport`)
- **UDP `22126`** — Server browser / ASE query port (`serverport + 123`)
- **TCP `22005`** — HTTP resource download port (`httpport`)

**Railway does NOT natively expose inbound UDP ports** (HTTP/HTTPS and TCP Proxy only).
On Railway alone, your website, console, resources, and `mta-server64` stay online 24/7 even when your PC is off — **but players cannot connect directly over UDP to a `*.up.railway.app` URL.**

To make your server **joinable by anyone**, choose one option:

### Option A (Recommended): Deploy This Repo on a VPS with Docker
Works on Oracle Cloud Always Free (Ubuntu), Hetzner, Contabo, DigitalOcean, etc.
1. Open firewall ports: `3000/tcp`, `22003/udp`, `22126/udp`, `22005/tcp`.
2. Run:
   ```bash
   git clone <your-github-repo-url> mta
   cd mta
   docker compose up -d
   ```
3. Open `http://YOUR_VPS_IP:3000` to create your admin login.
4. Anyone can join directly at `YOUR_VPS_IP:22003` (`mtasa://YOUR_VPS_IP:22003`).

### Option B: Railway + Playit.gg UDP Tunnel
1. Push this project to **GitHub** (`git init && git add . && git commit -m "Initial" && git push`).
2. On **Railway.com**: **New Project → Deploy from GitHub Repo** (auto-detects `Dockerfile` + `railway.json`).
3. **Add a Persistent Volume** at mount path **`/data`** (critical so your files & resources are never lost on redeploy!).
4. Set optional Variables: `DATA_DIR=/data`, `MTA_AUTO_START=true`, `ADMIN_USERNAME=admin`, `ADMIN_PASSWORD=<strong-password>`.
5. Under **Settings → Networking → Generate Domain**, open your panel URL.
6. Open **Network & Public** inside the panel:
   - Click **Use as httpdownloadurl** to serve fast client downloads over Railway HTTPS (`/mta-dl`).
   - Create a custom UDP tunnel on [playit.gg](https://playit.gg) forwarding to `127.0.0.1:22003` (check Playit's current plan limits for custom UDP).
   - Click **1. Install Playit**, paste your Playit Secret Key, click **2. Start Tunnel**, and paste the assigned public tunnel address/port into **Displayed Public Join Address**.

## Local Development
```bash
npm install
npm start
```
Open `http://localhost:3000`. On Windows, place MTA server files (`MTA Server.exe` + `mods/`) inside `data/mta/`, or deploy via Docker on Linux/Railway/VPS where `mta-server64` and official resources install automatically.
