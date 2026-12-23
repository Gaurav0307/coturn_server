<div align="center">

# 🛰️ Coturn Manager

**A sleek, zero-dependency Node.js web control panel to install, configure, manage, test, monitor, and remove a [Coturn](https://github.com/coturn/coturn) TURN/STUN server for WebRTC.**

<p>
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-%E2%89%A520.0-339933?style=for-the-badge&logo=node.js&logoColor=white" />
  <img alt="Zero Dependencies" src="https://img.shields.io/badge/Dependencies-Zero-22d3ee?style=for-the-badge" />
  <img alt="WebRTC STUN/TURN" src="https://img.shields.io/badge/WebRTC-STUN%20%2F%20TURN-3b82f6?style=for-the-badge" />
  <img alt="Modes" src="https://img.shields.io/badge/Modes-Live%20%26%20Simulate-f59e0b?style=for-the-badge" />
  <img alt="License" src="https://img.shields.io/badge/License-MIT-64748b?style=for-the-badge" />
</p>

<p>
  <a href="#-features">Features</a> •
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-architecture">Architecture</a> •
  <a href="#-how-to-use">How to Use</a> •
  <a href="#-using-with-a-localhost-webrtc-app">Localhost Guide</a> •
  <a href="#-configuration-optional-env">Configuration</a> •
  <a href="#-running-tests">Tests</a>
</p>

</div>

---

Built exclusively with native Node.js 20+ modules (`http`, `crypto`, `dgram`, `net`, `child_process`, `fs`) — **no `npm install`, no bundler, and no build step required.**

## ✨ Features

| Area | What You Get |
| :--- | :--- |
| 🚀 **Install & Remove** | Pre-flight checks (OS, package manager, privileges, port availability), real-time SSE install/uninstall console, and `REMOVE`-confirmed uninstallation with optional config & log purge. Supports `apt`, `dnf`, `yum`, and `pacman`. |
| 🧪 **Simulation Mode** | Automatically falls back to a safe local sandbox (`./data/simulated/`) when launched without root/passwordless `sudo`. Explore every workflow risk-free and toggle between **Simulation** and **Live** mode in the UI. |
| ⚙️ **Service Lifecycle** | One-click **Start**, **Stop**, **Restart**, **Reload Config**, and enable/disable `coturn.service` on boot. |
| 📝 **Config Manager** | Structured form editor **and** raw `turnserver.conf` editor with validation, injection protection, one-click RFC1918/IPv6 SSRF blocking preset, and **Security Audit** scoring (Grade `A`–`D`). |
| 🔑 **WebRTC Credentials** | RFC-compliant ephemeral REST API token generator (`use-auth-secret` HMAC-SHA1) with copy-ready **Browser JS** and **Node.js backend** snippets, plus static long-term user CRUD (`lt-cred-mech`). |
| 🩺 **Test & Firewall** | Server-side **RFC 5389 UDP STUN Binding Request** probe (`XOR-MAPPED-ADDRESS` + RTT), TCP port probes, browser-side `RTCPeerConnection` ICE candidate tester, and copy-ready `ufw` / `firewalld` / `iptables` rules. |
| 📜 **Live Logs** | Real-time log streaming via SSE (`/var/log/turnserver.log`, `journalctl -u coturn -f`, or simulated logs) with text search, severity filter, pause/resume, and log download. |
| 🕒 **Auto Backups** | Automatic timestamped snapshots before every config save or user change, with manual snapshot creation, modal preview, one-click restore, and delete. |
| 🔒 **Security First** | Binds to `127.0.0.1` by default, first-run admin setup, `scrypt` password hashing, HMAC-signed `HttpOnly; SameSite=Lax` cookies, same-origin checks, `execFile`/`spawn` only (no shell interpolation), and path traversal guards. |

---

## ⚡ Quick Start

```bash
# 1. Clone or open the project directory (no npm install needed!)
cd coturn_server

# 2. Start safely (auto-detects root/sudo; falls back to Simulation Mode if unprivileged)
npm start
```

Open **http://127.0.0.1:3080** in your browser and create your admin password on the first-run screen.

| Command | Mode | Best For |
| :--- | :--- | :--- |
| `npm start` | `auto` | Default — uses **Live Mode** if root or passwordless `sudo` is detected, otherwise **Simulation Mode**. |
| `npm run start:simulate` | `simulate` | Trying, testing, or demoing the full UI safely without modifying the host OS. |
| `sudo npm run start:live` | `live` | Installing, configuring, and managing the real Coturn server on Linux. |
| `npm run dev` | `auto` (watch) | Local development with automatic restart on file changes. |

---

## 🏗 Architecture

```mermaid
flowchart LR
    Browser["Web Dashboard (public/)"] <-->|REST + SSE| Server["Node.js Server (src/server.js)"]
    Server --> Auth["Auth & Sessions (scrypt + HMAC)"]
    Server --> Cfg["Config Parser, Audit & Backups"]
    Server --> WebRTC["STUN Probe & TURN Creds"]
    Server --> Mode{"Execution Mode"}
    Mode -->|Live System| Host["Host Linux (apt/dnf/yum/pacman, systemd, /etc/turnserver.conf)"]
    Mode -->|Simulation| Sim["Local Sandbox (./data/simulated/)"]
```

<details>
<summary><b>📂 Project Structure</b></summary>

```text
coturn_server/
├── package.json              # Scripts & Node.js >=20 engine declaration (zero dependencies)
├── .env.example              # Optional environment variable template
├── README.md                 # Documentation
├── src/
│   ├── server.js             # HTTP server, API router, static assets & SSE streams
│   ├── config.js             # .env loader, paths, privilege & mode detection
│   ├── auth.js               # First-run setup, scrypt hashing & session cookies
│   ├── system.js             # OS/pkg-mgr detection, safe execFile/spawn & systemd actions
│   ├── coturn-config.js      # Parser, serializer, validator, audit & BackupStore
│   ├── webrtc.js             # HMAC-SHA1 TURN creds, snippets, STUN probe & firewall rules
│   ├── logs.js               # Recent log reader & SSE log streamer
│   └── simulator.js          # Sandboxed simulation state & realistic log generator
├── public/
│   ├── index.html            # Responsive SPA shell
│   ├── styles.css            # Modern dark-mode control panel UI
│   └── app.js                # Vanilla ES module frontend (8 views)
└── test/
    ├── auth.test.js          # Auth & session unit tests
    ├── coturn-config.test.js # Config roundtrip, validation, audit & backup tests
    ├── webrtc.test.js        # Credentials, STUN UDP mock & firewall rule tests
    └── server.test.js        # Full end-to-end API lifecycle test (simulation mode)
```

</details>

---

## 📖 How to Use

A complete step-by-step walkthrough covering every screen and feature in Coturn Manager.

### Typical Production Workflow

```mermaid
flowchart LR
    A["1. Start Live Mode"] --> B["2. Install Coturn"]
    B --> C["3. Configure & Audit"]
    C --> D["4. Open Firewall Ports"]
    D --> E["5. Generate Credentials"]
    E --> F["6. Probe & Test ICE"]
    F --> G["7. Monitor Live Logs"]
```

### Prerequisites

- **Node.js 20+** installed (`node -v`). No `npm install` is required.
- **Simulation Mode:** Works on any OS with no root/sudo privileges. All data is isolated in `./data/simulated/`.
- **Live System Mode:**
  - Linux with `systemd` and `apt`, `dnf`, `yum`, or `pacman`.
  - Root (`sudo npm run start:live`) or passwordless `sudo`.
  - Open firewall ports: `3478` UDP/TCP, `5349` TCP/UDP (TLS/DTLS), and `49152–65535` UDP (relay range).

---

### 1. First-Run Setup & Sign In

1. Open **`http://127.0.0.1:3080`** in your browser.
2. On the **Create Admin Account** screen:
   - **Username** defaults to `admin` (3–32 chars: letters, numbers, `.`, `_`, `-`).
   - **Password** must be at least 8 characters; re-enter it in **Confirm Password**.
   - Click **Create Account & Enter**.
3. Credentials are hashed with `scrypt` and stored in `./data/auth.json`. Sessions stay active for 24 hours via an `HttpOnly; SameSite=Lax` cookie.
4. Click **Sign Out** at the bottom of the sidebar anytime to end your session.

> [!TIP]
> For headless/automated deployments, pre-seed your admin account by setting `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` before the first start.

> [!NOTE]
> Whenever the amber **Simulation Mode Active** banner is visible at the top, every action runs inside `./data/simulated/` without touching your real system. Click **Switch Mode** to change modes anytime.

---

### 2. Overview Dashboard

Your command center for live health and quick actions:

- **Summary Cards** — **Coturn Package** (installed/version), **Service Status** (running/stopped, PID, boot status), **Listeners & Relay** (ports & UDP range), and **Security Score** (`A`–`D` grade).
- **Quick Controls** — Click **Open Install Wizard** if not yet installed, or use **Start**, **Stop**, **Restart**, **Reload Config**, and **Enable / Disable Boot Start**.
- **Host Environment** — Displays OS, package manager, hostname, architecture, Node.js version, uptime, detected network IPs, active mode, and config file path.
- **WebRTC Quick Jump** — One-click shortcuts to edit config, generate credentials, test STUN/ICE, stream logs, or open backups.
- Use the top-right **Refresh** button on any screen to pull fresh status.

---

### 3. Install & Remove Coturn

Open **Install & Remove** from the sidebar.

#### Installing

1. Check **Pre-flight System Checks** (OS, package manager, install privileges, and ports `3478`/`5349`). Click **Re-check** after making host changes.
2. Configure the **Install Coturn** options:
   - **Initial Realm** — Your domain name (e.g., `turn.yourdomain.com`).
   - **External IP (optional)** — Public IP for NAT/cloud VMs (e.g., `203.0.113.10` or `203.0.113.10/10.0.0.5`).
   - **Authentication Mode**:
     - **REST API Shared Secret (`use-auth-secret`)** *(recommended)* — Short-lived HMAC-SHA1 tokens minted by your backend.
     - **Static Long-Term Users (`lt-cred-mech`)** — Fixed username/password pairs for quick tests or internal apps.
   - Keep the recommended defaults checked: initialize hardened `turnserver.conf`, enable on boot, and start immediately.
3. Click **Install Coturn Server** (or **Re-install / Repair Coturn** if already installed) and monitor the live **Operation Output** console. Click **Clear** anytime to wipe the output view.

#### Removing / Uninstalling

> [!WARNING]
> Uninstalling stops and disables `coturn.service` and removes the Coturn package. Check **Also purge configuration files** or **Also delete Coturn log file** only if you want those removed permanently.

1. Scroll to **Remove / Uninstall Coturn** and select optional purge checkboxes.
2. Type **`REMOVE`** (exact uppercase) into the confirmation field.
3. Click **Uninstall Coturn** and monitor **Operation Output**.
4. If you no longer need the open ports, remove your firewall rules (see **Test & Firewall**).

---

### 4. Configure Coturn (`turnserver.conf`)

Open **Configuration** from the sidebar and choose among three tabs:

#### Structured Editor *(recommended)*

- **Network & Listeners** — `listening-port` (`3478`), `tls-listening-port` (`5349`), relay range (`49152`–`65535`), `external-ip`, optional comma-separated `listening-ip` and `relay-ip`.
- **Identity & Authentication** — `realm`, `server-name`, auth mode (`use-auth-secret` vs `lt-cred-mech`, handled mutually exclusively), `static-auth-secret` (with one-click **Generate** for a random 48-char secret), and optional quotas (`total-quota`, `user-quota`, `bps-capacity`).
- **TLS & Security Hardening** — `cert=` & `pkey=` (must be paired together; enables `turns:5349`), security/logging flags (`fingerprint`, `no-cli`, `no-multicast-peers`, `no-loopback-peers`, `stale-nonce`, `no-tlsv1`, `no-tlsv1_1`, `no-tls`, `no-dtls`, `simple-log`, `no-stdout-log`, `verbose`), and `log-file`.
- **Denied / Allowed Peer IPs** — Click **Apply Private Range Preset** to block RFC1918, loopback, link-local, and IPv6 local ranges (protects against SSRF relay abuse).
- **Preview & Save** — Click **Preview Output** to inspect the rendered file, keep **Restart Coturn service if currently running** checked to apply immediately, and click **Save Configuration** (auto-backs up the previous file first).

#### Raw File

Edit `turnserver.conf` directly, click **Copy** to export it, or click **Save Raw Config** to validate and write it with an automatic backup.

#### Security Audit

<details>
<summary><b>View the 9 hardening checks evaluated by the Security Audit</b></summary>

1. Strong authentication (`static-auth-secret` ≥ 24 chars, or static passwords ≥ 12 chars)
2. Internal & private peer IPs blocked via `denied-peer-ip`
3. TLS certificates configured (`cert=` and `pkey=`) with TLS enabled
4. Legacy TLS 1.0 and 1.1 disabled (`no-tlsv1`, `no-tlsv1_1`)
5. Unencrypted telnet admin CLI disabled (`no-cli`)
6. Multicast peer relaying disabled (`no-multicast-peers`)
7. STUN/TURN message fingerprint enabled (`fingerprint`)
8. Replay protection enabled (`stale-nonce`)
9. Placeholder realm (`turn.example.com`) replaced with your own domain

</details>

---

### 5. Credentials & WebRTC Integration

Open **Credentials** from the sidebar.

#### Ephemeral REST API Credentials *(recommended for production)*

1. Make sure a **Static Auth Secret** is saved in **Configuration**.
2. Enter **Server Host / Domain**, **User / Session Label**, and **Token TTL** (`15m`, `1h`, `6h`, or `24h`).
3. Click **Generate Temporary Credentials**.
4. Copy the time-limited `username` / `credential` or click:
   - **Copy Browser JS** — Ready-to-use `new RTCPeerConnection({ iceServers })` example.
   - **Copy Node.js Snippet** — Backend helper to mint fresh credentials per user.

> [!IMPORTANT]
> Never expose `static-auth-secret` in client-side/browser code. Always keep it in your backend environment and send only the short-lived `username` and `credential` to browsers.

#### Static Long-Term Users

1. Enter a **Username** (no spaces or colons) and **Password** (leave blank to auto-generate).
2. Keep **Switch config to `lt-cred-mech` if needed** checked if switching from REST API mode.
3. Click **Add Static User**. Manage entries with **Copy** and **Delete** (every change creates a backup).
4. **Restart** Coturn on the **Overview** page to activate user changes immediately.

---

### 6. Test Connectivity & Firewall Rules

Open **Test & Firewall** from the sidebar.

- **Server-Side STUN / Port Probe** — Enter **Host / IP**, **STUN/TURN Port**, and **TLS Port**, then click **Run Connectivity Probe**. Sends a real RFC 5389 UDP STUN Binding Request (showing `XOR-MAPPED-ADDRESS` + RTT) and checks TCP connectivity.
- **Browser WebRTC ICE Tester** — Enter a `stun:`, `turn:`, or `turns:` URL (plus credentials for `turn:`/`turns:`), then click **Gather ICE Candidates**:
  - `host` — Local network interface candidate.
  - `srflx` — Server reflexive candidate (**STUN works**).
  - `relay` — Relayed media candidate via Coturn (**TURN auth & relay work**).
- **Required Ports & Firewall Rules** — Copy exact, pre-populated commands for **UFW** (Ubuntu/Debian/Mint), **firewalld** (RHEL/Fedora/CentOS), and **iptables**. On cloud VMs (AWS, GCP, Azure, DigitalOcean, etc.), open the same ports in your Security Group.

---

### 7. Live Logs

Open **Live Logs** from the sidebar to tail Coturn logs in real time via SSE:

- Search with **Filter logs...** (IPs, usernames, `session`, etc.).
- Filter severity via dropdown (**All levels**, **INFO**, **WARN**, **ERROR**).
- Click **Pause / Resume** to freeze the feed while inspecting.
- Click **Download** to export a `.log` snapshot or **Clear View** to reset the browser console (leaves the log file intact).

---

### 8. Backups & Admin Settings

- **Backups** — View automatic snapshots saved before every change, click **Create Snapshot Now** for a manual backup, or use **Preview**, **Restore** (automatically backs up current state as `pre-restore` first), and **Delete**.
- **Admin & Mode** — Toggle between **Simulation Mode** and **Live System Mode**, or update your admin password (rotating the session secret and invalidating older sessions).

---

## 💻 Using with a Localhost WebRTC App

Yes! You can use Coturn Manager with a local WebRTC app that expects static credentials like:

```env
# Custom TURN server credentials (coturn / Cloudflare / Xirsys)
TURN_URL=turn:your-turn-host:3478,turns:your-turn-host:5349
TURN_USER=username
TURN_PASS=password
```

Because the default configuration is hardened for public production servers, follow these steps for localhost (or LAN) testing:

1. **Run in Live Mode** *(Simulation Mode does not open real UDP/TCP ports)*:
   ```bash
   sudo npm run start:live
   ```
   Install Coturn from **Install & Remove** using:
   - **Initial Realm:** `localhost` (or `127.0.0.1`)
   - **External IP:** *(leave blank)*
   - **Authentication Mode:** `Static Long-Term Users (lt-cred-mech)`

2. **Allow Loopback / Local Peers** in **Configuration → Structured Editor**:
   - Uncheck **`no-loopback-peers`**.
   - Under **Denied Peer IPs**, remove `127.0.0.0-127.255.255.255` and `::1` *(required for `localhost` / `127.0.0.1`)*.
   - *(Optional for same-LAN/Wi-Fi testing: also remove `192.168.0.0-192.168.255.255`, `10.0.0.0-10.255.255.255`, or `172.16.0.0-172.31.255.255` as needed.)*
   - Click **Save Configuration** (with **Restart Coturn service if currently running** checked).

3. **Add Your Static User** in **Credentials → Static Long-Term Users**:
   - Enter your **Username** and **Password** (e.g., `localuser` / `StrongLocalPass123!`).
   - Keep **Switch config to `lt-cred-mech` if needed** checked, then click **Add Static User**.
   - Go to **Overview** and click **Restart**.

4. **Set Your WebRTC App's `.env`**:

   **Without TLS *(easiest for localhost)*:**
   ```env
   TURN_URL=turn:127.0.0.1:3478
   TURN_USER=localuser
   TURN_PASS=StrongLocalPass123!
   ```
   *(Optionally check `no-tls` in **Configuration** if you don't need port `5349` locally.)*

   **With TLS (`turns:5349`):**
   ```env
   TURN_URL=turn:127.0.0.1:3478,turns:127.0.0.1:5349
   TURN_USER=localuser
   TURN_PASS=StrongLocalPass123!
   ```
   Configure a locally trusted certificate (`cert=` and `pkey=` in **Configuration**) — e.g., generated with [mkcert](https://github.com/FiloSottile/mkcert) — because browsers typically reject untrusted self-signed certificates for `turns:`.

5. **Verify It Works** in **Test & Firewall**:
   - Run **Server-Side STUN / Port Probe** against `127.0.0.1` port `3478`.
   - Run **Browser WebRTC ICE Tester** with `turn:127.0.0.1:3478?transport=udp` plus your `TURN_USER` and `TURN_PASS`, and confirm a **`relay`** candidate appears.

> [!WARNING]
> **Before deploying publicly:** Re-enable **`no-loopback-peers`** and click **Apply Private Range Preset** in **Configuration** to restore SSRF protection against internal network relaying.

> [!NOTE]
> On `localhost`, WebRTC already connects directly via `host` candidates, so this setup is primarily useful for verifying TURN authentication and relaying before going live.

---

## 🔧 Configuration (Optional `.env`)

Copy `.env.example` to `.env` to override defaults:

```bash
cp .env.example .env
```

<details>
<summary><b>View all environment variables</b></summary>

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `127.0.0.1` | HTTP bind address. Keep `127.0.0.1` and put Nginx/Caddy TLS in front for remote access. |
| `PORT` | `3080` | HTTP port for the web dashboard. |
| `COTURN_MANAGER_MODE` | `auto` | Execution mode: `auto`, `live`, or `simulate`. |
| `ADMIN_USERNAME` | `admin` | Optional username when pre-seeding via `ADMIN_PASSWORD`. |
| `ADMIN_PASSWORD` | *(unset)* | Optional first-run admin password (min. 8 characters). |
| `COTURN_CONFIG_PATH` | `/etc/turnserver.conf` | Live Coturn config file path. |
| `COTURN_DEFAULT_PATH` | `/etc/default/coturn` | Debian/Ubuntu service enablement file. |
| `COTURN_LOG_PATH` | `/var/log/turnserver.log` | Live Coturn log file path. |
| `COTURN_USERDB_PATH` | `/var/lib/turn/turndb` | Coturn user database path (removed on purge). |
| `SESSION_SECRET` | *(auto-generated)* | Custom HMAC secret for session cookies. |

</details>

> [!IMPORTANT]
> **Production tip:** Keep `HOST=127.0.0.1` and expose Coturn Manager behind an HTTPS reverse proxy (Nginx, Caddy, or Traefik) if you need remote admin access.

---

## 🛟 Troubleshooting

<details>
<summary><b>Common issues & quick fixes</b></summary>

| Issue | Solution |
| :--- | :--- |
| Starts in **Simulation Mode** instead of Live | Stop the app and run `sudo npm run start:live` (or grant passwordless `sudo`). |
| STUN probe works locally, fails remotely | Open `3478` UDP/TCP, `5349` TCP/UDP, and `49152–65535` UDP in both OS firewall and cloud Security Group. |
| No `relay` candidate in Browser ICE Tester | Verify `external-ip` for NAT, check credentials haven't expired, confirm the relay UDP port range is open, and restart Coturn after saving config. |
| `turns:5349` fails to connect | Ensure both `cert=` and `pkey=` point to readable certificate/key files for your domain, and `no-tls` is unchecked. |
| Forgot the admin password | Stop the server, delete `./data/auth.json`, restart, and complete first-run setup again. |

</details>

---

## 🧪 Running Tests

```bash
npm test
```

Runs the native Node.js test suite (`node --test`) covering:
- `scrypt` password hashing, HMAC session signing/expiry, and password rotation
- Coturn config parsing, roundtrip serialization, injection validation, security audit, and backup traversal protection
- RFC HMAC-SHA1 TURN REST credentials, `iceServers` snippets, UDP STUN mock server roundtrip, and firewall rule generation
- Full end-to-end HTTP API lifecycle test (auth → install → credentials → static users → backups → start/stop → remove)

---

## 📄 License

MIT — built for developers running self-hosted WebRTC infrastructure with Coturn.
