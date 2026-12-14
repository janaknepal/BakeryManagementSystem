# Deployment guide

Both outlets use **one central server**. The main bakery computer, the branch counter and the
owner's phone all open the same HTTPS address and sign in with Employee ID (or username) and password. Recommended layout:

```text
 Branch counter PC ─┐
 Main bakery PC ────┼── HTTPS ──► Caddy/nginx (TLS) ──► Node API :3000 (serves web app) ──► PostgreSQL
 Owner/cashier phones┘                                   one process                       daily pg_dump → off-site
```

A small cloud VM is enough: 1 vCPU, 1–2 GB RAM, Ubuntu 24.04. So is a PC at the main bakery with a
static IP or tunnel. The branch needs only a browser.

## 1. Requirements

| Component | Version | Notes |
|---|---|---|
| Node.js | 22 LTS or 24 | Tested on 24.15 |
| PostgreSQL | 15, 16 or 17 | Plus the matching `postgresql-client` for backups |
| Reverse proxy | Caddy 2 (simplest) or nginx | Terminates HTTPS. **HTTPS is mandatory**: in production the session cookie is `Secure`, so browsers only send it over HTTPS |
| Domain name | e.g. `bakery.example.com` | Needed for a TLS certificate |

> **Embedded PGlite alternative.** `DATABASE_URL=pglite:///var/lib/bakery/db` runs without a
> PostgreSQL server: the database is a folder, migrations run automatically at start-up, and it is
> backed up by stopping the app and archiving the folder (`npm run db:backup`). All automated tests
> ran on PGlite. It handles one process only and has much less production history than
> PostgreSQL, so **PostgreSQL is recommended** for the live system.

## 2. Environment variables

Copy `backend/.env.example` to `backend/.env`, or set the variables in the service unit.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | yes | – | `postgres://user:pass@host:5432/db`, or `pglite://<dir>` for development only (refused in production, as is a `localhost` URL unless `ALLOW_LOCAL_DATABASE=true` for an on-premise server) |
| `DATABASE_SSL` | | `disable` | `require` (encrypted) or `verify` (encrypted + certificate checked) for a database reached over the internet. Use this instead of `sslmode` in the URL |
| `MIGRATE_ON_START` | | `false` | `true` applies pending migrations when the server starts (always done for pglite) |
| `SEED_ON_START` | | `false` | `true` creates the starter data at startup **only if the database has no users**. Needs strong `SEED_OWNER_PASSWORD` / `SEED_CASHIER_PASSWORD` |
| `AUTH_DEV_PLAINTEXT` | | `false` | **Local development only.** Plain-text passwords and the `owner`/`owner`, `cashier`/`cashier` accounts. The server refuses to start with it in production |
| `NODE_ENV` | yes in prod | `development` | `production` turns on HSTS and trusts `X-Forwarded-For` from the proxy, so rate limits and audit IPs see real client addresses |
| `HOST` | | `0.0.0.0` | Use `127.0.0.1` when the proxy runs on the same machine, so the API is not reachable directly |
| `PORT` | | `3000` | |
| `STATIC_DIR` | | empty | Absolute path of `frontend/dist`. The API then serves the web app too |
| `CORS_ORIGINS` | | empty | Only if the web app is hosted on another origin |
| `BUSINESS_TIMEZONE` | | `Asia/Kathmandu` | IANA zone that decides where a business day starts and ends for reports. **Confirm this** |
| `CASHIER_MAX_DISCOUNT_PERCENT` | | `10` | Largest discount per bill a cashier may give |
| `SESSION_IDLE_MINUTES` | | `15` | Sign-out after inactivity |
| `SESSION_MAX_HOURS` | | `12` | Absolute session lifetime (one shift) |
| `SESSION_COOKIE_SECURE` | | `auto` | `auto` = Secure cookie when `NODE_ENV=production`. `false` only for a plain-http test install |
| `SEED_OWNER_PASSWORD` | first install | empty | Owner (EMP001) password, used once by `db:seed`. Empty = a random password is printed once |
| `SEED_CASHIER_PASSWORD` | first install | empty | Branch cashier (EMP002) password, same rule |

Keep `.env` readable only by the service user (`chmod 600`). It holds the database password.

## 3. First installation (PostgreSQL)

```bash
# as root: database and service user
sudo -u postgres psql -c "CREATE USER bakery WITH PASSWORD '<long random>';"
sudo -u postgres psql -c "CREATE DATABASE bakery OWNER bakery;"
sudo useradd --system --create-home --home-dir /opt/bakery bakery

# as the bakery user: get the code and build
cd /opt/bakery && git clone <repo> app && cd app      # or copy the release folder
cd backend  && npm ci && npm run build && cd ..
cd frontend && npm ci && npm run build && cd ..

cd backend
cp .env.example .env && chmod 600 .env && nano .env    # DATABASE_URL, NODE_ENV=production, HOST=127.0.0.1, STATIC_DIR=/opt/bakery/app/frontend/dist

npm run db:migrate
SEED_OWNER_PASSWORD='<choose one>' SEED_CASHIER_PASSWORD='<choose another>' npm run db:seed
#   once: outlets, owner (EMP001 / owner), branch cashier (EMP002 / cashier), starter catalogue
```

Passwords left out of the environment are generated and **printed once**; store them safely. The seed creates sample products and recipes ("Black Forest Cake 1 lb", …) with
opening stock at Main. Edit or deactivate them to match the real menu before go-live, or replace
`seed-data.ts`.

## 4. Run as a service (systemd)

`/etc/systemd/system/bakery.service`:

```ini
[Unit]
Description=Bakery Management System API
After=network-online.target postgresql.service

[Service]
User=bakery
WorkingDirectory=/opt/bakery/app/backend
EnvironmentFile=/opt/bakery/app/backend/.env
ExecStart=/usr/bin/node dist/main.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/bakery/app/backend/backups
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now bakery
journalctl -u bakery -f          # logs
```

Run exactly **one** instance. The sign-in rate limiter is in memory; see [MAINTENANCE.md](MAINTENANCE.md#known-limits).

## 5. HTTPS reverse proxy

**Caddy** (gets and renews the certificate automatically), `/etc/caddy/Caddyfile`:

```caddy
bakery.example.com {
    encode gzip
    reverse_proxy 127.0.0.1:3000
}
```

**nginx** alternative (certificate via certbot):

```nginx
server {
    listen 443 ssl http2;
    server_name bakery.example.com;
    ssl_certificate     /etc/letsencrypt/live/bakery.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/bakery.example.com/privkey.pem;
    client_max_body_size 1m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto https;
    }
}
server { listen 80; server_name bakery.example.com; return 301 https://$host$request_uri; }
```

Firewall: allow only 22 (ideally restricted), 80 and 443. PostgreSQL must not be reachable from the internet.

## 6. Verify the installation

1. Open `https://bakery.example.com`. Sign in with Employee ID `EMP001` and **change the password**: *Settings & security → Staff → Edit → Reset password*. Set the cashier's own password the same way and give it to them in person.
2. On a **staging copy** (never the live database, because it writes test data), run the automated checks:
   ```bash
   SMOKE_ALLOW_WRITES=1 BASE_URL=https://staging.example.com OWNER_PASSWORD=... node scripts/smoke-test.mjs
   SMOKE_ALLOW_WRITES=1 BASE_URL=https://staging.example.com OWNER_PASSWORD=... node scripts/load-probe.mjs
   ```
3. Before go-live, run the backend test suite once against a throw-away PostgreSQL database. **This is the one environment the tests have not yet been run on.**
   ```bash
   TEST_DATABASE_URL=postgres://bakery_test:...@127.0.0.1:5432/bakery_test npm test     # wipes that database
   ```
4. Branch counter PC: open `https://bakery.example.com` and sign in as the cashier (`EMP002`). The till opens on the branch outlet.

## 7. Updating to a new version

```bash
cd /opt/bakery/app
npm --prefix backend run db:backup                  # always back up first
git pull                                            # or copy the new release
(cd backend && npm ci && npm run build && npm run db:migrate)
(cd frontend && npm ci && npm run build)
sudo systemctl restart bakery
```

Migrations are forward-only and run in order. If a migration fails, the app must not be started;
restore the backup taken above (section 8).

### Upgrading from the QR sign-in version

Migration `0002_password_auth` replaces QR / phone sign-in with Employee ID + password. It keeps
every business record (sales, stock, transfers, orders, expenses, audit history). It:

- removes the `terminals`, `devices`, `device_enrollments` and `login_challenges` tables and the
  session columns that pointed at them;
- gives every account an Employee ID: owners first, then by creation date (`EMP001`, `EMP002`, …);
- ends all open sessions, so everyone signs in again.

After updating:

1. The owner signs in with `EMP001` (or their username) and their **existing** password.
2. Cashiers had no password under QR sign-in, so they **cannot sign in yet**. In *Settings & security → Staff* they show
   **No password set**. Open each one, choose *Set password*, and give it to the cashier in person.
3. Counter computers need nothing: the old counter key stored in the browser is no longer used. Old phone links stop working.

This upgrade was rehearsed on a copy of a database with real QR-era data: all 30 remaining tables kept their row counts,
sales totals and stock were unchanged, and the full smoke test then passed.

## 8. Backup and recovery

### What to back up

| Item | How |
|---|---|
| Database | `npm run db:backup` (below) |
| `backend/.env` | Copy to a password manager or vault once; it changes rarely |
| Code | The git repository or release archive |

### Automatic daily backup (PostgreSQL)

`npm run db:backup` runs `pg_dump --format=custom` into `backend/backups/bms-<timestamp>.dump`.
Credentials go through environment variables, never the command line. It is safe while the app runs.

```cron
# crontab -e  (as the bakery user) – 23:30 every day, keep 30 days, copy off-site
30 23 * * * cd /opt/bakery/app/backend && npm run -s db:backup && find backups -name 'bms-*' -mtime +30 -delete && rclone copy backups remote:bakery-backups
```

Keep at least one copy **off the server**: cloud storage, or a USB disk at the owner's home.
A backup only on the same machine does not survive a disk failure or theft.

### Restore

```bash
sudo systemctl stop bakery
cd /opt/bakery/app/backend
npm run db:restore -- backups/bms-20261210-233000.dump --force
#   PostgreSQL: pg_restore --clean --single-transaction into DATABASE_URL
#   PGlite: the current folder is kept as <dir>.before-restore-<time>
sudo systemctl start bakery
```

After restoring, the tool prints row counts for the key tables and runs the **stock ledger
check**. It exits with code 3 if any balance disagrees with its movements. Then sign in and
compare the last few bills with paper receipts. Anything sold after the backup was taken
must be re-entered.

**Recovery point:** with a daily backup, up to one day of data can be lost. For a smaller window,
run the backup more often (hourly is fine), or enable PostgreSQL WAL archiving or managed
point-in-time recovery.

**Tested:** backup → restore into an empty location → identical row counts → ledger consistent →
server started on the restored copy → full browser test suite passed (21/21). This was done with
the PGlite backend. The PostgreSQL path (`pg_dump` / `pg_restore`) is implemented but was **not
executed** here, because no PostgreSQL server was available. Rehearse one restore on the server
before go-live, and then every few months.

## 9. Security checklist for go-live

- [ ] HTTPS only (HSTS is sent when `NODE_ENV=production`); API bound to 127.0.0.1 behind the proxy
- [ ] Owner and cashier passwords changed from the seed values (or set, after an upgrade from QR sign-in)
- [ ] Browser shows the session cookie as `Secure` and `HttpOnly` (DevTools → Application → Cookies)
- [ ] `.env` is `chmod 600`, owned by the service user; PostgreSQL not exposed publicly
- [ ] Daily off-site backups running, and one restore rehearsed
- [ ] `BUSINESS_TIMEZONE`, tax rates on products, and `CASHIER_MAX_DISCOUNT_PERCENT` confirmed
- [ ] Sample products / recipes / opening stock replaced with real data
- [ ] Server OS updates enabled (`unattended-upgrades`)

## 10. Render

The repository contains a Blueprint, [render.yaml](../render.yaml): **one web service** (API and
built web app on the same address) and a **Render Postgres** database.

Why one service: the session cookie is `SameSite=Strict`, and `onrender.com` is a public suffix,
so a web app on one `*.onrender.com` host and an API on another would not share the cookie.

1. Render dashboard → **New → Blueprint** → choose this repository.
2. Enter `SEED_OWNER_PASSWORD` and `SEED_CASHIER_PASSWORD` when asked. Each needs at least 10
   characters with letters and numbers. They are used only while the database is empty.
3. Deploy. Each start applies pending migrations (`MIGRATE_ON_START=true`). The first start seeds
   the outlets, catalogue, owner (`EMP001` / `owner`) and cashier (`EMP002` / `cashier`).
   Later starts never seed or reset anything.
4. Sign in as the owner, change both passwords, and edit the sample catalogue.

| Setting | Value |
|---|---|
| Build command | `cd frontend && npm ci --include=dev && npm run build && cd ../backend && npm ci --include=dev && npm run build` |
| Start command | `cd backend && node dist/main.js` |
| Health check | `/api/health` (checks the database too) |
| `PORT` | set by Render; the server reads it |
| `DATABASE_URL` | the database's **Internal** connection string (Blueprint wires it) |
| `DATABASE_SSL` | `disable` on the internal network; `require` if you use the External URL |
| `STATIC_DIR` | `../frontend/dist` |
| `NODE_ENV` | `production` (Secure cookie, HSTS, `AUTH_DEV_PLAINTEXT` refused) |

Notes:

- **Data lives only in Render Postgres.** The web service disk is wiped on every deploy and
  restart, so never use `pglite://` there (the server refuses it in production).
- **Free plans:** a free web service sleeps after inactivity (the first request then takes about a
  minute). A free Render Postgres database **expires after 30 days**. Use a paid database plan
  for real business data, and take backups (`pg_dump` with the External URL, §8).
- `CORS_ORIGINS` stays empty for this single-service setup.
- Product images: owners enter an `https://` image address on the product form. Images are not
  uploaded to the server, because Render's disk is not persistent.
