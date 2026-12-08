# exp — Roommate Expense Tracker

Minimalistic glassmorphic roommate expense tracker built with React, Express, and Node's built-in SQLite (`node:sqlite`).

## Requirements

- **Node.js 22.18+ or 24+** (`node -v`) — uses built-in `node:sqlite` and native TypeScript execution (no external database required).

## Run Locally

```bash
npm install
npm run build
npm start
```

Open `http://localhost:3001` and set your house password on first visit.

## Deploy on Your VPS

### Option 1: Node.js + PM2 (Ubuntu / Debian)

```bash
npm ci
npm run build
PORT=3001 DB_PATH=./data/ledger.db APP_PASSWORD=your-secret pm2 start server/index.ts --name exp
pm2 save && pm2 startup
```

*(Note: `APP_PASSWORD` sets the initial house password if none is stored yet; you can change it anytime in **Settings**.)*

### Option 2: Docker

```bash
docker build -t exp .
docker run -d --name exp \
  -p 3001:3001 \
  -e APP_PASSWORD=your-secret \
  -v exp_data:/app/data \
  --restart unless-stopped \
  exp
```

### Option 3: HTTPS Reverse Proxy (Caddy — recommended)

```caddyfile
expenses.yourdomain.com {
    reverse_proxy localhost:3001
}
```

Or with **Nginx** (SSE buffering disabled automatically by `X-Accel-Buffering: no`):

```nginx
server {
    listen 80;
    server_name expenses.yourdomain.com;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

## Roommate Access (Screen Lock: Name & Password)

- **Admin Setup**: First person sets their **Name** + **Password**.
- **Adding Roommates (Admin Only)**: Open **Roommates**, enter the roommate's **Name** and a **Password** (or share a 1-time invite link from **Share**).
- **Unlocking**: Roommates enter their **Name** + **Password** (remembers their name on their own device, just like a phone lock screen). Only the **Admin** can add/edit/remove roommates, change budgets, export/reset house data, or reset roommate passwords.

## Security & Database Notes

- **Password & Sessions**: House password is salted and hashed with `scrypt`. Sessions use `HttpOnly`, `SameSite=Lax` HMAC-SHA256 cookies (30-day TTL) with `Secure` enabled automatically behind HTTPS reverse proxies (`trust proxy` + `X-Forwarded-Proto: https`). Changing the house password invalidates all existing sessions immediately.
- **Brute-Force & Header Protection**: Auth endpoints enforce per-IP rate limiting (10 attempts per 15-minute window, returning HTTP `429`), strict same-origin checks on mutating API routes, and CSP / `X-Frame-Options: DENY` / `nosniff` security headers.
- **SQLite WAL & Backups**: Configured with `WAL` mode, `synchronous = NORMAL`, `foreign_keys = ON`, and `busy_timeout = 5000`. Multi-row operations (batch add, reset, JSON import) execute inside `BEGIN IMMEDIATE` transactions. Back up safely anytime via in-app **Settings → Export JSON** or on your VPS with:

```bash
sqlite3 ./data/ledger.db ".backup './data/ledger-backup.db'"
```
