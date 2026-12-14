# Bakery Management System

Two-outlet bakery system: a **main bakery** (production, owner) and a **city branch** (one cashier).
They share one central database, with separate stock per outlet and traceable transfers between
them. The owner sees both outlets and a consolidated daily report. Everyone signs in with their
**Employee ID (or username) and password**.

| | |
|---|---|
| Backend | Node.js 24, NestJS 11 on Fastify, Drizzle ORM, PostgreSQL (PGlite for dev/tests), zod, argon2id |
| Frontend | React 19, Vite, TanStack Query, React Router; custom responsive design system; no UI framework |
| Sign-in | Employee ID / username + password (argon2id); server-side sessions in an HttpOnly, SameSite=Strict cookie; anti-CSRF header; lockout and rate limiting |

## Documents

| Document | For |
|---|---|
| [docs/SRS.md](docs/SRS.md) | Requirements, architecture, roadmap (confirmed vs assumed) |
| [docs/DATABASE.md](docs/DATABASE.md) | Schema, integrity rules, code structure |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Installation, environment variables, HTTPS, migrations, **backup and recovery** |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Owner and cashier manual |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) | Routine tasks, troubleshooting, known limits |
| [docs/TESTING.md](docs/TESTING.md) | What was tested, how, results, what was not tested |

## Quick start (development, no PostgreSQL needed)

```bash
cd backend
npm install
cp .env.example .env                 # uses embedded PGlite in ./.data/dev
# for local testing with simple passwords, set AUTH_DEV_PLAINTEXT=true in .env (never in production)
npm run build
npm run dev:accounts                 # owner/owner and cashier/cashier (needs AUTH_DEV_PLAINTEXT=true)
npm start                            # API on http://localhost:3000

cd ../frontend
npm install
npm run dev                          # http://localhost:5173 (proxies /api to :3000)
```

- **Development accounts** (only with `AUTH_DEV_PLAINTEXT=true`): username `owner`, password `owner`;
  username `cashier`, password `cashier` (City Branch). Stored as plain text: local use only.
  The server refuses to start with that setting when `NODE_ENV=production`.
- **Normal mode** (default, and always in production): passwords are argon2id hashes. Create the
  first accounts with `SEED_OWNER_PASSWORD=… SEED_CASHIER_PASSWORD=… npm run db:seed` (owner
  `EMP001`/`owner`, cashier `EMP002`/`cashier`).
- Any signed-in user can change their password (profile menu → Change password). The owner can
  reset a cashier's password in Settings & security → Staff.

Tests: `npm test` in `backend/` (158 end-to-end and unit tests) and in `frontend/` (24).

**Hosting on Render:** see [DEPLOYMENT.md §10](docs/DEPLOYMENT.md#10-render) and [render.yaml](render.yaml).

## Status

**Implemented and tested.** Exercised by automated tests, a live-server HTTP smoke test and a
headless-browser run; see [TESTING.md](docs/TESTING.md).

- **Accounts and sign-in:** Employee ID or username + password for owner and cashier; argon2id hashes; generic error for every failed sign-in; lockout after 5 wrong passwords with alerts; per-IP and per-account rate limits; HttpOnly SameSite=Strict session cookie (Secure in production) with a new session on every sign-in; anti-CSRF header; idle (15 min) and absolute (12 h) expiry; logout and owner revocation of sessions; owner-managed staff accounts and password resets; role- and outlet-based access enforced on the server; audit log.
- **Catalogue:** products, categories, ingredients, versioned recipes.
- **Stock:** per-outlet stock with one append-only ledger; no negative stock; wastage, damage and expiry adjustments with reasons; stock counts; purchases; reconciliation check.
- **Production** with recipe-based ingredient deduction and actual-usage overrides.
- **Transfers:** request, draft, dispatch, partial receipts, cancel, close short with write-off.
- **POS:** cash, card, wallet, bank and split payments, discounts with a cashier limit, receipts and printing, idempotent retry, owner void with reversal.
- **Customers and custom cake orders:** advance and balance payments, delivery rules, cancellation with refund.
- **Expenses** (void, never delete).
- **Reports:** per-outlet and consolidated daily report, owner dashboard, 7-day trend.
- **Operations:** backup, restore and verify (PGlite path tested end to end); emergency owner password reset from the server.

**Implemented but not verified in this environment.** Do these before go-live.

- Running on a **PostgreSQL server**, including `pg_dump` / `pg_restore` backups. Every test ran on PGlite. Run `TEST_DATABASE_URL=… npm test` and one restore on the real server.
- Receipt output on the actual **receipt printer**. Browsers other than Chrome.

**Not implemented** (scope decisions, listed in [MAINTENANCE.md](docs/MAINTENANCE.md#known-limits)):

- Owner two-factor login (TOTP)
- Offline selling
- Shift and cash-drawer reconciliation
- Lot / expiry-date (FEFO) tracking
- Scheduled e-mail of the daily report
- Self-service password reset e-mail
- Multi-instance deployment (the rate limiter is in memory)

**Needs a business decision** (assumptions currently in place, see SRS §open questions):

- Tax and invoice format rules (VAT/PAN, fiscal year); bill numbers currently restart each calendar year.
- `BUSINESS_TIMEZONE` (Asia/Kathmandu assumed).
- Cashier discount limit (10 % assumed).
- The real product list, recipes and opening stock. The seed contains samples.

**Known bugs:** none open. The defects found during final QA, and their fixes, are listed in [TESTING.md §3](docs/TESTING.md#3-defects-found-during-this-phase-and-fixed).
