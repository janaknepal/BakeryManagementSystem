# Testing and verification report

Date of last full run: **14 December 2026**, after the POS / database repair (section 6). Before that:
10 December 2026, after QR sign-in was replaced by Employee ID / username + password (section 5). Everything below was executed. Each item says
whether it was run, on what, and what was **not** tested.

## 1. Test layers

| Layer | Tool | What it exercises | Result |
|---|---|---|---|
| Backend unit | Jest | Pricing, tax rounding, payment allocation, recipe scaling, rate limiter, business time | 8 tests pass |
| Backend end-to-end | Jest + real Nest/Fastify app + in-memory PostgreSQL (PGlite), seeded | Every API module through HTTP injection, including DB triggers | **158 / 158 pass** (9 files) on PGlite **and 158 / 158 on PostgreSQL 18.7** (`TEST_DATABASE_URL`) |
| Frontend unit / component | Vitest + Testing Library (jsdom) | Cart maths **checked against the server's own pricing code**, money parsing, DataTable sorting, paging, states and keyboard access, **login screen** (validation, show/hide, generic error, loading state, cookie request with CSRF header, no token in storage), payment-method list and reference rule | **24 / 24 pass** |
| Type checks | `tsc` strict, backend and frontend | – | Clean |
| Black-box API (live server) | `backend/scripts/smoke-test.mjs`, real HTTP against the built server serving the built web app; the session cookie is handled like a browser | Full flows listed in §2 | **37 / 37 pass** on a fresh PostgreSQL 18.7 database started like Render (production mode, migrate + seed on start) |
| Browser UI (live server) | `frontend/scripts/ui-smoke.mjs`, headless Chrome over the DevTools protocol | Login form (validation, wrong password, show/hide, HttpOnly cookie invisible to scripts), all 14 pages with live data, admin tabs, POS sale to receipt, mobile layout (390 px), owner sign-out, cashier sign-in with Employee ID, cashier redirects, revocation, login page at 360 px, **eSewa payment blocked until a transaction ID is entered** | **23 / 23 pass** (production-style server on PostgreSQL); screenshots reviewed by eye |
| Concurrency and load (live server) | `backend/scripts/load-probe.mjs` | 75 simultaneous sales racing for 60 units; 400 reads at concurrency 25 | No oversell (60 sold / 15 refused / stock 0 / ledger consistent); 181 req/s, p95 163 ms, 0 errors |
| Migration of existing data | Copy of a QR-era database with real test data → `db:migrate` → table-by-table comparison → live upgrade checks | See §5 | All business data preserved; 10 / 10 upgrade checks pass |
| Backup / restore | `npm run db:backup` / `db:restore` | Backup → restore into empty location → verify → boot server on restored copy → UI suite | Identical row counts, ledger consistent, UI 21/21 on the restored copy |

How to run:

```bash
cd backend  && npm test                     # unit + e2e (in-memory DB, ~1 min)
cd frontend && npm test                     # vitest
# against a running staging server (writes test data!)
SMOKE_ALLOW_WRITES=1 BASE_URL=… OWNER_PASSWORD=… node backend/scripts/smoke-test.mjs
SMOKE_ALLOW_WRITES=1 BASE_URL=… OWNER_PASSWORD=… node backend/scripts/load-probe.mjs
SMOKE_ALLOW_WRITES=1 BASE_URL=… OWNER_PASSWORD=… CHROME=/path/to/chrome node frontend/scripts/ui-smoke.mjs
# backend suite against real PostgreSQL (wipes that database):
TEST_DATABASE_URL=postgres://…/bakery_test npm test
```

## 2. Required scenarios: where each is covered

Legend:

- **E2E** = backend end-to-end suite (`backend/test/e2e/<file>`)
- **API** = live HTTP smoke test
- **UI** = headless-browser suite
- **LP** = load probe

### Authentication

| Scenario | Covered by |
|---|---|
| Owner signs in with Employee ID (any letter case) and with username | E2E auth; API; UI (real login form) |
| Cashier signs in with Employee ID and with username; access limited to the assigned branch | E2E auth; API; UI (lands on the POS) |
| Wrong password, unknown ID, inactive account, account without a password: identical generic message, no cookie | E2E auth; API; UI (message shown, password field cleared) |
| Input validation (empty fields, old `username` body shape refused) | E2E auth; frontend component test; UI |
| Account lockout after 5 wrong passwords (owner and cashier), user notified; owner reset unlocks | E2E auth |
| Login rate limiting (HTTP 429) | E2E auth; API |
| Passwords stored only as argon2id hashes; no hash, counter or token in any response | E2E auth (login, me, users, sessions); API |
| Session cookie: HttpOnly, SameSite=Strict, Path=/api, 12 h Max-Age, Secure in production | E2E auth (headers + config); API; UI (cookie inspected through DevTools, not readable by page scripts) |
| Token never in the response body or browser storage; bearer header not accepted | E2E auth; API; frontend component test; UI |
| Anti-CSRF header required on every state-changing request, including sign-in and logout | E2E auth; API |
| Session fixation: new token on every sign-in; the cookie presented at sign-in is revoked; planted tokens ignored | E2E auth; API |
| Logout revokes the session and clears the cookie; replaying the old cookie fails | E2E auth; API |
| Session expiry: idle (15 min) and absolute (12 h) | E2E auth |
| Session revocation (owner revokes; password reset; user deactivation; logout) | E2E auth; API; UI (browser returns to sign-in) |
| Unauthorised access (no cookie, forged cookie, cashier on owner routes) | E2E security (matrix over all owner-only routes, now including user creation and password resets); API; UI (redirects) |
| Owner account management: create cashier (password required, next Employee ID assigned), unique / well-formed Employee IDs, no ID-username collisions, rename ID, reset password | E2E auth; API |
| Cashier whose outlet is closed cannot sign in | E2E auth |
| Removed QR endpoints return 404 | E2E auth; API |

### Inventory and production

| Scenario | Covered by |
|---|---|
| Add / update products, duplicate SKU, invalid price | E2E inventory-production; API |
| Opening stock, purchases, stock counts with variance | E2E inventory-production |
| Production deducts ingredients by recipe, atomically; owner overrides | E2E inventory-production; API |
| Expired and damaged items recorded with reasons | E2E inventory-production; API |
| No negative stock (sale, adjustment, production, transfer) | E2E (each module); API; LP (race) |
| Cashier may only reduce product stock at the branch | E2E inventory-production; API |
| Ledger reconciliation | E2E; API; LP; restore check |

### Stock transfers

| Scenario | Covered by |
|---|---|
| Create (draft) and request (from branch) | E2E transfers; API |
| Full receipt: Main decreases on dispatch, branch increases on receipt | E2E transfers |
| Partial receipt across deliveries; over-receipt refused | E2E transfers; API |
| Cancel (draft/request only); dispatched cannot be cancelled | E2E transfers; API |
| Close short with write-off, traceable | E2E transfers; API |
| Reconciliation: Main + branch + written-off = what left Main | E2E transfers; API |
| Quantities sent cannot be changed afterwards (DB trigger) | E2E transfers |

### Sales

| Scenario | Covered by |
|---|---|
| Cash sale with change; correct branch stock only | E2E sales; API; UI (POS → receipt) |
| Digital payment (wallet, card) with reference; split payment | E2E sales; API |
| Receipt data / reprint | E2E sales; API; UI |
| Failed sale (short stock) saves nothing and uses no bill number | E2E sales; API |
| Cancelled sale (cart) / voided sale (owner, reason, stock and money reversed) | E2E sales; API; UI (cancel confirm) |
| Server prices win over client-sent prices; discount limit for cashiers | E2E sales |
| Retry after a dropped connection does not double-charge | E2E sales; API |
| Concurrent sales of the last units | E2E sales (serialised driver); LP (75 parallel HTTP requests) |
| Completed sales cannot be deleted or rewritten, even with SQL | E2E sales |

### Reports

| Scenario | Covered by |
|---|---|
| Main, branch and consolidated daily figures match the transactions | E2E orders-expenses-reports; API (exact before/after deltas) |
| Expense reporting; net after expenses | E2E; API |
| Inventory summary / low stock / stock value | E2E; UI (dashboard and report pages) |
| Cashier limited to branch report | E2E; API |

### Security

| Scenario | Covered by |
|---|---|
| RBAC matrix: every owner-only route refused for the cashier | E2E security |
| Outlet isolation for every outlet-scoped read and write | E2E security; API |
| Session validation (missing, forged, revoked, expired, deactivated user) | E2E auth and security; API |
| CSRF, session fixation, cookie flags | see Authentication |
| Input validation, oversized values, malformed IDs, SQL injection attempt | E2E security; API |
| Password storage (argon2id, never returned), weak passwords refused | E2E auth and security |
| Errors never leak stack traces or SQL | E2E security |
| Security headers (CSP, nosniff, frame protection, no `x-powered-by`; HSTS in production) | E2E security and static; API |
| Brute-force throttling (HTTP 429) and account lockout | E2E auth; API |
| Append-only audit and stock history at DB level | E2E security |

## 3. Defects found during this phase and fixed

| # | Defect | Found by | Fix | Regression test |
|---|---|---|---|---|
| 1 | Serving the web app from the API (`STATIC_DIR`) crashed the server at start-up (Fastify not-found handler conflict) | Live server start | SPA fallback is now a wildcard GET route; `index.html` is read per request so a redeploy needs no restart | `e2e/static.spec.ts` |
| 2 | Absurd production batch size returned HTTP 500 (32-bit overflow) | API smoke | Guard in production service; DB "value out of range" mapped to 400 | `inventory-production.spec.ts` |
| 3 | Branch cashier could not address a stock request to Main (outlet list limited to own outlet) | Writing the transfers UI | `GET /outlets/directory` (id, code, name, type only) | `security.spec.ts` |
| 4 | Backup could exit 0 without writing a file (PGlite not ready; unsettled promise) | Backup test | Waits for the database; the process fails loudly if it does not finish | Manual backup/restore run |
| 5 | Sortable table headers not reachable by keyboard | Component test | Real `<button>` inside the header | `DataTable.test.tsx` |
| 6 | Mobile header title wrapped onto 3 lines | Screenshot review | Ellipsis and smaller title on narrow screens | UI suite overflow check |
| 7 | `db:migrate/seed/backup` needed dev-only tooling (tsx) | Deployment review | Run from compiled `dist/` | Manual run |
| 8 | Owner changing their own password was signed out of the session they were using | Code review while writing docs | Current session kept; all other sessions of that user end | `security.spec.ts` |
| 9 | No way to recover if the only owner forgets the password or is locked out | Maintenance review | `npm run owner:reset-password -- <employee-id or username>` on the server (audited) | `security.spec.ts` + manual CLI run |
| 10 | Labels differed between sidebar and settings page ("Users & security") | Writing the user guide | One set of names everywhere | UI suite |
| 11 | The drizzle-kit migration for the auth change dropped the QR tables with CASCADE *before* dropping the session foreign keys (the later `DROP CONSTRAINT` would fail), and added `employee_id NOT NULL` with no values for existing users | Reviewing the generated SQL | Migration hand-ordered; Employee IDs backfilled before `NOT NULL` | Legacy-database rehearsal (§5) + every test run applies it |

## 4. Not tested, or tested only partly

- **PostgreSQL server.** Since 14 December 2026 the full backend suite, the API smoke test, the UI smoke test and a 75-way concurrent sale race were run on a local PostgreSQL 18.7 server through the node-postgres pool. Still not exercised: `pg_dump` / `pg_restore` against PostgreSQL, TLS to a database (`DATABASE_SSL=require`), and **Render itself** (no deployment was made).
- **The `Secure` cookie over real HTTPS.** All live runs were plain http on localhost in development mode. Production marking the cookie `Secure` is covered by a configuration test, not by a browser behind the TLS proxy. After go-live, check the cookie in DevTools (DEPLOYMENT §9).
- **Migrations 0002 and 0003 on a PostgreSQL server holding old data.** On PostgreSQL they were applied to empty databases; the upgrade of existing data was rehearsed on PGlite copies (§5, §6).
- **Printing.** Receipt printing uses the browser print dialog. It was not tested on the real receipt printer (58/80 mm).
- **Network interruption in the browser.** Idempotent retry was tested at the API level. A cable pull during "Complete sale" was not simulated in a real browser.
- **Long-running behaviour.** No multi-day soak test, and no test with a year of data volume.
- **Accessibility.** Keyboard and labels were checked on key components only. No full screen-reader audit.
- **Cross-browser.** Chrome/Chromium only. Firefox and Safari were not run.

## 5. Authentication change: QR sign-in replaced by Employee ID / password

**What changed.**
- **Removed:** the 4 QR tables, the QR, device and terminal endpoints, the counter and phone pages, and the `qrcode` and `jsqr` packages.
- **Sign-in:** owners and cashiers sign in with Employee ID or username plus password, checked against argon2id hashes.
- **Sessions:** the session token now lives only in an HttpOnly cookie, and state-changing requests must carry an anti-CSRF header.
- **Business modules:** not modified. They still receive the same `Actor`; a cashier's outlets now come from `user_outlets`.

**Existing data, rehearsed.** I copied a database that had been used under QR sign-in. It held 69 sales, 122 stock movements,
8 transfers, 194 audit entries, 5 linked phones, 6 counters and 7 open sessions. Then I ran `db:migrate` and compared every
table before and after:

| Check | Result |
|---|---|
| Row counts of all 30 remaining tables | Identical |
| Sales total and stock quantity sums | Identical (Rs 3,200.00; 116,726 base units) |
| QR tables | Removed |
| Open sessions | 7 → 0 (everyone signs in again) |
| Accounts | Owner → `EMP001`, cashier → `EMP002`. The cashier is flagged *No password set* |

Then, on the live server running that upgraded database, `legacy-upgrade` checks passed 10/10:
- The owner signs in with `EMP001` and their **existing** password.
- The password-less cashier is refused with the generic message.
- The owner sets the cashier's password and the cashier signs in, limited to the branch.
- All 69 old sales are visible.
- QR-era audit entries are still there.
- Owner-only functions stay blocked for the cashier.

The full API smoke then passed 36/36 on the same database.

**Results after the change.**
- Backend: 141/141.
- Frontend: 22/22.
- Live API smoke: 37/37.
- Headless-browser UI: 22/22.
- Load probe: no oversell, 0 errors.
- Type checks and production builds: clean.

The backend count fell from 145 to 141 for two reasons. First, the old authentication spec (27 tests, mostly QR) was replaced by a 26-test password and session spec. Second, the security matrix dropped 5 QR routes and gained 2 account-management routes.


## 6. POS and database repair (14 December 2026)

Executed on that date:

| Check | Result |
|---|---|
| Backend suite on PGlite | 158 / 158 pass |
| Backend suite on PostgreSQL 18.7 (local server, node-postgres pool) | 158 / 158 pass |
| New `pos-repair.spec.ts` | 17 tests: dev accounts `owner`/`owner` and `cashier`/`cashier`; no duplicates after repeated runs; plain text stored but never returned by the API; owner resets the cashier password; self-service password change; a restart does not undo a changed password; a missing `cashier` added to an old database at the branch with a free Employee ID; a `plain:` value rejected in normal mode; production refuses `AUTH_DEV_PLAINTEXT`, pglite and localhost; digital payments without a reference refused with no stock movement; eSewa / Khalti sales; payment-method filter + invoice search; sales breakdown by product, cashier, outlet and method each summing to net sales; cashier limited to the branch; image URL validation |
| Frontend tests | 24 / 24 pass; type check clean; production build OK |
| Production-style start on an **empty** PostgreSQL database (`NODE_ENV=production`, `MIGRATE_ON_START`, `SEED_ON_START`, `STATIC_DIR`) | Migrated, seeded, served the app; the log shows no credentials or passwords. Startup refused with a localhost URL and without strong seed passwords |
| API smoke on that server | 37 / 37 pass |
| UI smoke on that server | 23 / 23 pass (the first attempt ran inside the API smoke's deliberate rate-limit window and failed at sign-in; it passed when rerun after the window) |
| Copy of the developer's existing PGlite database (pre-0002) | `npm run dev:accounts` applied 0002 + 0003; products 8, stock balances 13, stock movements 13 and audit rows 7 were unchanged; `owner` password set, `cashier` created as EMP003 (EMP002 already belonged to `cashier1`); a second run created nothing. A dev-mode server on that copy accepted `owner`/`owner` and `cashier`/`cashier`, refused a wrong password, and refused the cashier changing main-outlet stock (403) |

Not done: deploying to Render. The Blueprint was written to Render's documented format and the
same start sequence was run locally, but no Render service was created.
