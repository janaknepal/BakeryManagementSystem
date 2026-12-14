# Maintenance guide

For whoever looks after the server. The install itself is in [DEPLOYMENT.md](DEPLOYMENT.md).

## Routine tasks

| When | Task | How |
|---|---|---|
| Daily (automatic) | Database backup, copied off-site | cron job in DEPLOYMENT §8; check that a new file appeared |
| Weekly | Glance at the logs for errors | `journalctl -u bakery --since "7 days ago" -p warning` |
| Weekly | Stock ledger check | *Inventory → Ledger → Run check* or `npm run db:verify` → must say consistent |
| Monthly | OS security updates; disk space | `apt upgrade`; `df -h` (backups folder) |
| Monthly | Review *Settings & security → Staff* (deactivate people who left) and *Sessions* (sign out anything unfamiliar) | owner |
| Monthly | Review the *Audit log* for voids, large discounts and adjustments | owner |
| Every 3–6 months | **Restore rehearsal**: restore the latest backup into a scratch database and run `db:verify` | DEPLOYMENT §8 |
| Every 3–6 months | Dependency updates (below) | |
| Yearly | Renew nothing by hand: Caddy renews certificates; certbot does too if used. Confirm the certificate is valid | browser padlock |

## Health and monitoring

- `GET /api/health` returns 200 when the API is up. Point an uptime monitor at it, such as UptimeRobot or Healthchecks.
- Logs go to stdout and are captured by journald. Every request that fails with 500 is logged with its stack trace. Clients only ever see a generic message.
- Business alerts (low stock, failed or rejected sign-ins, locked accounts) appear in the owner's 🔔 notifications.

## Common operations

| Need | Steps |
|---|---|
| Cashier forgot password / account locked | *Settings & security → Staff → Edit → Reset password*. This also unlocks the account and signs the cashier out everywhere. Give the new password in person |
| Owner forgot password / account locked | Another owner can reset it under *Staff → Edit*. Otherwise, on the server: `cd backend && npm run owner:reset-password -- EMP001` (Employee ID or username) prints a new one-time password, unlocks the account, signs it out everywhere and writes `PASSWORD_RESET_CLI` to the audit log |
| A password may have leaked | Reset it (above). Every session of that account ends immediately |
| Staff member leaves | *Staff → Edit → untick Active*. They are signed out at once and cannot sign in. History stays attributed to them |
| Change someone's Employee ID | *Staff → Edit → Employee ID*. The old ID stops working at once; it must not equal anyone's ID or username |
| New branch | *Outlets → + Add outlet* (type Branch), then *Staff* (create or assign its cashiers). Bill numbers use the outlet code |
| Wrong stock figure | Never edit the database. Use *Inventory → Count* (records a correction) |
| Wrong bill | Owner voids it with a reason (*Sales history*) and rings it up again |
| Wrong expense | Void it with a reason, then enter it again |
| Change tax, discount limit, time zone | Tax: per product. Discount limit, time zone, session lengths: `.env`, then `systemctl restart bakery` |
| Move the app to a new server | Install per DEPLOYMENT, restore the latest backup, copy `.env`, point DNS at the new server |

## Updating dependencies

```bash
cd backend  && npm outdated && npm update && npm audit && npm test
cd frontend && npm outdated && npm update && npm audit && npm test && npm run build
```

Upgrade major versions (NestJS, React, Drizzle, Vite) one at a time on a branch, then run both
test suites plus the smoke and UI scripts against staging. Never run `npm audit fix --force`
blindly.

## Changing the database schema

1. Edit `backend/src/db/schema.ts`.
2. `npm run db:generate` creates a new SQL file in `backend/drizzle/`. Read it.
3. Never edit or delete a migration that has already run in production. Add a new one instead.
4. History tables are protected by triggers (`0001_integrity_triggers.sql`). A new history table needs its own trigger.
5. `npm test` (applies all migrations to a fresh database) → deploy → `npm run db:migrate`.

## Development accounts (local only)

With `AUTH_DEV_PLAINTEXT=true` in `backend/.env` (never in production):

- `npm run build && npm run dev:accounts` applies migrations, creates `owner` and `cashier` if they are
  missing, and resets their passwords to `owner` / `cashier`. It never deletes data or duplicates users.
- A normal start only creates missing accounts; it never undoes a password someone changed.
- When you switch back to normal mode, the plain-text passwords stop working. The server logs how
  many accounts are affected. Reset them in *Settings & security → Staff* or with
  `npm run owner:reset-password`.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| "Invalid Employee ID/username or password" for a correct password | Caps Lock (the form warns). The account may be inactive or, after the QR upgrade, have no password yet (*Staff* shows **No password set**). The message is the same in all cases on purpose |
| "Account locked after repeated failed attempts" | 5 wrong passwords → 15 minutes. Wait, or the owner resets the password, which unlocks it |
| "Your account is not assigned to an active outlet" | Cashier with no outlet, or their outlet was deactivated. Fix in *Staff → Edit → Works at* |
| Signed out straight after signing in, only on the live site | Production sets the cookie `Secure`. The site must be opened over **https://**. For a plain-http test install set `SESSION_COOKIE_SECURE=false` |
| "Request blocked: missing anti-forgery header" | A script or tool called the API without `X-Requested-With: XMLHttpRequest`. The web app always sends it |
| Everyone gets "Too many attempts" | The in-memory rate limiter. Wait a minute. If many users share one IP behind the proxy, check `NODE_ENV=production` so the real client IP is used |
| Sale fails with "Not enough … in stock" though shelves are full | Stock was never received at that outlet. Check open transfers, or do a stock count |
| Daily report "day" looks shifted | `BUSINESS_TIMEZONE` is wrong |
| `IMMUTABLE_RECORD` error | Someone tried to change history directly. That is blocked by design; make a correction entry instead |
| Ledger check reports mismatches | Should never happen. Stop and take a backup immediately, then investigate with `stock_movements` for the listed item |
| App shows old screens after an update | Hard-refresh the browser. `index.html` is served `no-cache`; assets have hashed names |

## Known limits

These are known limits of the current version. Each was a deliberate scope decision or not yet implemented.

- **Single server process.** Login rate limits are held in memory: a restart resets them, and running two instances would split them. Run one instance.
- **No self-service "forgot password" email.** Recovery is the server command above, so it needs someone with server access.
- **No two-factor login.** Employee ID + password, with lockout, rate limiting and alerts. TOTP for the owner is planned.
- **No offline mode.** The branch needs internet to sell. If the connection drops, sales must wait (retries are safe), or be written on paper and entered later.
- **No shift / cash-drawer reconciliation screen.** Use the daily summary and payments-by-method.
- **No batch / expiry-date tracking per lot (FEFO).** Expired goods are recorded as wastage by quantity.
- **Fiscal / tax invoice rules are not confirmed.** Bill numbers restart each calendar year per outlet, and tax is a per-product rate. If the business must issue VAT/PAN invoices in a regulated format, have this reviewed.
- **No scheduled email of the daily report.** The owner opens or prints it.
