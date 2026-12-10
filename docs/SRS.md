# Bakery Management System
## Software Requirements Specification, Architecture Proposal & Implementation Roadmap

| Item | Value |
|---|---|
| Version | 0.2 (revision 1: QR sign-in replaced by Employee ID + password, see §8.6) |
| Date | 2026-12-10 |
| Status | Awaiting answers to Open Questions (Section 15) |

### How to read this document

Every requirement, rule and design decision has a source tag:

- **[C] Confirmed**: stated directly in the business brief.
- **[A] Assumption**: my inference or an industry-standard default. **The owner must confirm or correct these.** All of them are also listed in Section 16.

Requirement IDs (e.g. `FR-INV-03`) are stable, so tests, tickets and change requests can refer to them.

---

## 1. Introduction

### 1.1 Purpose
This document defines what the Bakery Management System (BMS) must do, how it will be built, and in what order. It is the baseline for development, testing and acceptance.

### 1.2 Business context
- **[C]** The business runs two outlets:
  - **Main Outlet (MO)**: run by the owner. It stores ingredients and raw materials, prepares cakes, runs production, holds inventory and sells to customers.
  - **Secondary Outlet (SO)**: run by one cashier. It sells products received from the MO and manages its own stock.
- **[C]** There are two user roles: Owner and Cashier.

### 1.3 Definitions

| Term | Meaning |
|---|---|
| Ingredient / Raw material | A stocked input such as flour, sugar, cream or packaging. Only the MO holds these. |
| Finished good (FG) | A sellable product such as bread, pastry or a standard cake. |
| Custom order | A made-to-order item (e.g. a birthday cake) with specifications, a due date and usually an advance payment. |
| Recipe / BOM | Bill of Materials: the ingredients and quantities needed to make a stated yield of a product. |
| Production batch | One recorded production run. It uses up ingredients and creates finished goods. |
| Stock transfer | Movement of finished goods (and optionally ingredients) from one outlet to another, tracked through defined states. |
| Stock ledger | An append-only record of every stock movement. Stock balances are calculated from it. |
| Day close | The end-of-day process for an outlet: cash count, stock count of perishables, and locking the day's sales. |
| FEFO | First-Expired-First-Out. Stock with the earliest expiry is used or sold first. |

---

## 2. Business Workflow Analysis

### 2.1 Core flows (target state)

```mermaid
flowchart LR
    S[Supplier] -->|Purchase / GRN| MOI[(MO Ingredient Stock)]
    MOI -->|Consumed by recipe| P[Production Batch]
    P -->|Produces| MOF[(MO Finished Goods)]
    MOF -->|Sale| C1[Customer @ MO]
    MOF -->|Transfer: Dispatch| T[In Transit]
    T -->|Transfer: Receive| SOF[(SO Finished Goods)]
    SOF -->|Sale| C2[Customer @ SO]
    SOF -->|Expired / Damaged| W[Wastage]
    MOF -->|Expired / Damaged| W
    SOF -.->|Return transfer| T2[In Transit] -.-> MOF
```

### 2.2 Daily operating cycle [A]

| Time | Main Outlet (Owner) | Secondary Outlet (Cashier) |
|---|---|---|
| Early morning | Review low-stock alerts; record production batches | — |
| Morning | Create and dispatch stock transfer to SO | Open shift (Employee ID + password login), declare cash float, receive transfer and confirm counts |
| Day | Sales, custom cake orders, purchases | Sales, customer orders, stock checks, transfer requests |
| Evening | Day close at MO | Record wastage, close shift (cash count), day close at SO |
| After both closes | System generates and sends the **consolidated daily report** to the owner | — |

### 2.3 Custom cake order flow [A]
1. A customer places an order at either outlet: product or design, size or weight, message, flavour, due date and time, pickup outlet, and advance payment.
2. The order appears in the owner's **production queue**.
3. The owner produces the cake, marks it *Ready*, and if pickup is at the SO, sends it on a transfer.
4. At pickup the cashier collects the balance, issues the final bill and marks the order *Delivered*.

### 2.4 Pain points the system addresses
- Stock moved between outlets without records, so it cannot be reconciled.
- No reliable view of the SO's sales and cash while the owner is away.
- Ingredient usage and product cost are unknown, so margins are guesswork.
- Wastage of perishable goods is not measured.
- Daily figures are compiled by hand, if at all.

---

## 3. Stakeholders

| Stakeholder | Type | Responsibilities | Interest in the system |
|---|---|---|---|
| **Owner** [C] | Primary user, administrator | Runs the MO: purchasing, production, sales and pricing. Manages users and devices. Approves exceptions. | Full visibility of both outlets, control, daily reports, profitability |
| **Cashier** [C] | Primary user, operator | SO sales, billing, customer management, SO stock, receiving transfers, cash handling | Fast billing, clear stock information, simple and dependable login |
| Customers | Indirect | Buy products, place orders | Correct bills, receipts, orders fulfilled on time |
| Suppliers | Indirect | Supply ingredients | Purchase records (no system access) |
| Tax authority | External | Sets billing and VAT rules | Compliant invoices and records (see Q3) |
| Accountant | Possible future user [A] | Bookkeeping | Data exports |
| Developer / IT support | Support | Build, host, back up, maintain | Maintainable and observable system |

---

## 4. Functional Requirements

Priority: **M** = Must (MVP), **S** = Should, **C** = Could (later).

### 4.1 Authentication & Access Control (AUTH)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-AUTH-01 | The owner logs in with username + password + a second factor (authenticator-app TOTP). | M | C (secure auth) / A (method) |
| FR-AUTH-02 | *(Revised.)* Owner and cashier log in with a predefined **Employee ID or username plus password** (§8.6). Passwords are stored only as argon2id hashes. Every failed login returns the same message. | M | C (rev. 1) |
| FR-AUTH-03 | *(Revised.)* The owner manages staff accounts: creates cashiers with an Employee ID and password, resets passwords, changes Employee IDs and deactivates accounts. Deactivation and password resets end that user's sessions at once. | M | C (rev. 1) |
| FR-AUTH-04 | *(Revised.)* A cashier session is limited to the outlets the owner assigned to the cashier (the SO). It cannot reach MO data or owner functions. | M | C |
| FR-AUTH-05 | Sessions expire after a configurable idle time (default 15 min) and at shift close. | M | A |
| FR-AUTH-06 | Role-based access control (RBAC) plus outlet scoping: every API request is checked for role **and** outlet. | M | C |
| FR-AUTH-07 | Fallback login when the phone is lost or broken: the owner issues a one-time code (valid for 10 min, single use), and the event is logged. | M | A |
| FR-AUTH-08 | Five failed PIN attempts lock the device and alert the owner. | M | A |
| FR-AUTH-09 | All logins, failed logins, device enrollments and revocations are written to the audit log. | M | A |

### 4.2 Outlet & User Management (ADM)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-ADM-01 | The owner manages outlets: name, address, contact, operating hours and receipt header. | M | A |
| FR-ADM-02 | The owner creates, edits, deactivates and resets cashier accounts. Accounts are never hard-deleted. | M | A |
| FR-ADM-03 | The owner configures system settings: tax rates, rounding, report time, idle timeout and discount limits. | M | A |
| FR-ADM-04 | The data model supports more roles and outlets later without schema redesign. | S | A |

### 4.3 Product & Catalogue (PRD)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-PRD-01 | The owner manages finished goods: name, category, SKU and barcode, unit, selling price, tax class, shelf life (hours or days), and an active flag. | M | C |
| FR-PRD-02 | Prices are set centrally by the owner. Optional per-outlet price overrides. | M / S | A |
| FR-PRD-03 | Price changes are versioned with an effective date and time. Past bills keep their original price. | M | A |
| FR-PRD-04 | The cashier can view the catalogue and prices but cannot change them. | M | C |
| FR-PRD-05 | Product variants (e.g. cake 0.5 kg / 1 kg / 2 kg) and add-ons (message, candles). | S | A |

### 4.4 Ingredients & Recipes (ING)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-ING-01 | The owner manages ingredients: name, base unit (g, ml, pc), purchase unit with conversion (e.g. 1 sack = 50 kg), reorder level, and whether it is perishable. | M | C |
| FR-ING-02 | The owner defines a recipe (BOM) for each product: ingredients, quantities and standard yield. | M | A |
| FR-ING-03 | The system calculates standard product cost from the recipe and latest ingredient costs (weighted average). | S | A |
| FR-ING-04 | Recipes are versioned. A production batch records which recipe version it used. | S | A |

### 4.5 Purchasing (PUR)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-PUR-01 | The owner manages suppliers. | M | A |
| FR-PUR-02 | The owner records goods received (GRN): supplier, items, quantity, unit cost, batch and expiry, invoice number. Each GRN increases MO ingredient stock through the ledger. | M | C (stores raw materials) / A (GRN) |
| FR-PUR-03 | Purchase orders (planned purchases before receipt). | C | A |
| FR-PUR-04 | Supplier payment and credit tracking. | C | A |

### 4.6 Production (PRO)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-PRO-01 | The owner records a production batch: product, recipe, planned and actual quantity, date and time, expiry. | M | C |
| FR-PRO-02 | Completing a batch **deducts ingredients** (from the recipe, scaled to actual output, with manual adjustment allowed) and **adds finished goods** to MO stock. Both happen in one transaction. | M | C |
| FR-PRO-03 | The system blocks or warns on production when ingredient stock is insufficient (configurable). | M | A |
| FR-PRO-04 | The production queue shows custom orders by due date, plus suggested standard production based on recent sales. | S | A |
| FR-PRO-05 | Production wastage (failed batches) is recorded with a reason. | M | A |

### 4.7 Inventory (INV)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-INV-01 | Each outlet has **separate stock records**. Every stock record carries an `outlet_id`. | M | C |
| FR-INV-02 | Every stock change is an **immutable ledger entry**: type, quantity, outlet, item, batch, reference document, user and timestamp. Balances are derived from the ledger and cached. | M | C (traceability) / A (ledger design) |
| FR-INV-03 | Movement types: GRN, production in, production consume, sale, sale return, transfer out, transfer in, wastage, count adjustment, opening balance. | M | A |
| FR-INV-04 | Batch and expiry tracking for perishable goods. Sales and transfers draw down stock FEFO. | M | A |
| FR-INV-05 | Stock counts: the cashier records an SO count, and the system records the variance as an adjustment. Adjustments above a threshold need owner approval. | M | C (cashier manages SO stock) / A (approval) |
| FR-INV-06 | Wastage recording (expired, damaged, unsold) with reason codes, at both outlets. | M | A |
| FR-INV-07 | Low-stock and near-expiry alerts per outlet. | M | A |
| FR-INV-08 | The cashier can view and change **SO stock only**, and only through the allowed movement types (receive, sale, wastage, count). | M | C |
| FR-INV-09 | The owner can view stock at both outlets in real time. | M | C |

### 4.8 Stock Transfers (TRF)

```mermaid
stateDiagram-v2
    [*] --> Requested: Cashier requests (optional)
    [*] --> Draft: Owner creates
    Requested --> Draft: Owner accepts
    Requested --> Rejected
    Draft --> Dispatched: Owner dispatches (MO stock out, goods in transit)
    Draft --> Cancelled
    Dispatched --> Received: Cashier confirms, quantities match
    Dispatched --> ReceivedWithDiscrepancy: Cashier enters different quantities
    ReceivedWithDiscrepancy --> Closed: Owner resolves (accept loss / correct dispatch)
    Received --> Closed
    Closed --> [*]
```

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-TRF-01 | The owner creates a transfer from MO to SO with items, quantities and batches. | M | C |
| FR-TRF-02 | On **Dispatch**, MO stock decreases and the goods are held in an *in-transit* state. They count toward neither outlet's sellable stock. | M | A |
| FR-TRF-03 | On **Receive**, the cashier enters the quantity received for each line. SO stock increases by the quantity actually received. | M | C |
| FR-TRF-04 | Any difference between dispatched and received quantities creates a discrepancy record. Only the owner can resolve it (record as transit loss, or correct the dispatch). | M | A |
| FR-TRF-05 | Each transfer has a unique sequential number, and each state change records the user and timestamp. A dispatch note can be printed. | M | C (traceable) |
| FR-TRF-06 | The cashier can raise a **transfer request** (what the SO needs). | S | A |
| FR-TRF-07 | Return transfer from SO to MO (unsold or near-expiry goods). It follows the same states in the opposite direction. | S | A |
| FR-TRF-08 | Transfers cannot be edited after dispatch. Corrections go through discrepancy resolution or a reversing transfer. | M | C (traceable) |
| FR-TRF-09 | Transfer history report: filter by date, product and status; follow a product from production batch through transfer to sale. | M | C |

### 4.9 Sales & Billing / POS (POS)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-POS-01 | Fast POS screen: product search, category grid, barcode scan, quantity, line discount. | M | C |
| FR-POS-02 | Bill total with tax, rounding and bill-level discount. Discounts above a configurable limit need owner approval. | M | A |
| FR-POS-03 | Payment methods: cash, card, digital wallet or QR payment, split payment, customer credit. | M | A |
| FR-POS-04 | Printed receipt on an 80 mm thermal printer. Optional digital receipt (SMS or WhatsApp). | M / C | A |
| FR-POS-05 | Bill numbers are sequential with no gaps, per outlet and fiscal year, and are generated by the server. | M | A (tax compliance) |
| FR-POS-06 | A saved bill cannot be edited. A **void** (same day, before day close) or a **return / credit note** needs a reason. At the SO it also needs owner approval (remote approval in the app). | M | A |
| FR-POS-07 | Each sale deducts outlet stock (FEFO by batch). Selling into negative stock is blocked by default. The owner can allow it per product, and an alert is raised. | M | A |
| FR-POS-08 | Shift management: open shift with cash float; close shift with counted cash by denomination; variance calculated and reported. | M | A |
| FR-POS-09 | Bills can be put on hold and recalled (for when a customer is still deciding). | S | A |
| FR-POS-10 | Owner sales at the MO use the same POS module, scoped to the MO. | M | A |

### 4.10 Customers & Orders (CUS)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-CUS-01 | Customer records: name, phone (unique), optional address, birthday and notes. | M | C |
| FR-CUS-02 | Customer purchase history and outstanding balance. | M | A |
| FR-CUS-03 | Custom / advance orders (§2.3): specifications, image reference, due date and time, pickup outlet, advance payment, status (Placed → In Production → Ready → Delivered / Cancelled). | M | C (customer orders) |
| FR-CUS-04 | The cashier can create orders and receive the balance at the SO. The order goes into the owner's production queue. | M | C / A |
| FR-CUS-05 | Cancellations and advance refunds follow a configurable policy and need owner approval. | M | A |
| FR-CUS-06 | Credit customers with a credit limit, owner-approved. | S | A |
| FR-CUS-07 | Loyalty points. | C | A |
| FR-CUS-08 | Order reminders to the customer (SMS) and due-order alerts to the owner. | S | A |

### 4.11 Reporting & Dashboard (RPT)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-RPT-01 | **Consolidated daily report**, generated automatically after both outlets close the day (or at a fixed cut-off time if one is still open, flagged as *provisional*). Delivered in-app and by email (PDF). | M | C |
| FR-RPT-02 | Daily report contents: sales by outlet (gross, discounts, returns, net, tax); sales by payment method; cash expected vs counted; top and bottom products; production summary; ingredient consumption; transfers dispatched, received and discrepancies; wastage by outlet with value; closing stock and low stock; orders due tomorrow; voids, returns and approvals; credit sales outstanding. | M | C / A (contents) |
| FR-RPT-03 | Owner dashboard (live): today's sales per outlet, open shifts, pending transfers, alerts. | M | C |
| FR-RPT-04 | Period reports: sales, product performance, stock movement, wastage trend, gross margin (if costing is enabled). Export to CSV or Excel. | S | A |
| FR-RPT-05 | Cashier reports: own shift summary and SO stock only. | M | C |

### 4.12 Audit & Notifications (AUD)

| ID | Requirement | Pri | Src |
|---|---|---|---|
| FR-AUD-01 | An append-only audit log of every create, update, approve, void and delete action: who, when, outlet, device, and before and after values. | M | C (traceability, security) |
| FR-AUD-02 | Only the owner can view the audit log. Nobody can change it. | M | A |
| FR-AUD-03 | Notifications to the owner (in-app push, optionally email or SMS): approval requests, transfer discrepancies, cash variance above a threshold, failed logins, low stock. | M | A |

---

## 5. Non-Functional Requirements

| ID | Category | Requirement |
|---|---|---|
| NFR-01 | Performance | Adding an item to a POS bill takes < 300 ms. Saving a bill takes < 1 s on a 4G connection. The dashboard loads in < 3 s. |
| NFR-02 | Availability | 99.5% monthly uptime during business hours. |
| NFR-03 | Resilience / Offline | **[A, see Q1]** The SO POS can keep selling for up to 8 h without internet: bills are queued on the device and synced when the connection returns (Phase 2). |
| NFR-04 | Data integrity | Every stock and money operation is an ACID transaction. The ledger and audit log are append-only. Idempotency keys prevent duplicate bills when a request is retried. |
| NFR-05 | Security | TLS 1.2+ everywhere. Passwords hashed with Argon2id. PINs are never stored in plain text. Server-side authorization on every endpoint. Database row-level security as a second layer. Follows the OWASP ASVS Level 2 baseline. |
| NFR-06 | Privacy | Customer data (phone, name) is visible only to the roles that need it and is never exported to third parties. Retention policy configurable. |
| NFR-07 | Backup & recovery | Automated daily full backup plus point-in-time recovery (RPO ≤ 15 min, RTO ≤ 4 h). Backups stored off-site. Restore tested every quarter. |
| NFR-08 | Usability | The cashier can learn the POS in under 1 hour. Large touch targets. Works on a 10" tablet and a 15" screen. Optional local language (see Q6). |
| NFR-09 | Scalability | Designed for 2 outlets, scales to 10 outlets and 5,000 bills a day without redesign. |
| NFR-10 | Maintainability | Modular monolith with clear module boundaries. Automated tests cover stock, transfer and billing logic (≥ 80% of the domain layer). |
| NFR-11 | Auditability | Every stock balance can be rebuilt from the ledger. Every bill can be traced to its stock movements. |
| NFR-12 | Time | All timestamps stored in UTC and shown in local time. The business day is defined by day close, not by midnight. |
| NFR-13 | Compliance | Billing meets local tax rules (see Q3). |
| NFR-14 | Hardware | Supports an 80 mm ESC/POS thermal printer, a USB or Bluetooth barcode scanner (keyboard mode) and a cash drawer kicked from the printer. |

---

## 6. Business Rules & Constraints

### 6.1 Business rules

| ID | Rule | Src |
|---|---|---|
| BR-01 | Both outlets use **one central database**. | C |
| BR-02 | Each outlet keeps **separate inventory records**. Stock never moves between outlets except through a stock transfer. | C |
| BR-03 | Every stock transfer is **traceable**: a unique number, line items with batches, and the user and time of every state change. It cannot be edited after dispatch. | C |
| BR-04 | The owner can **see and report on both outlets**. | C |
| BR-05 | The cashier **cannot create, update or delete MO records**: MO stock, MO sales, products, prices, recipes, ingredients, suppliers, users or settings. | C |
| BR-06 | The owner gets a **consolidated daily report**. | C |
| BR-07 | Authentication is **secure**: hashed passwords (argon2id), server-side sessions in HttpOnly cookies, CSRF protection, session rotation at login, login rate limiting and lockout, secure logout (rev. 1). Owner MFA is planned. | C / A |
| BR-08 | Only the MO holds ingredients and runs production. The SO only sells, receives and returns finished goods. | C / A |
| BR-09 | Receiving a transfer is the cashier's write action on the *transfer document* and on *SO stock*. It does not change MO records. A discrepancy only creates a record for the owner to resolve. | A (interpretation of BR-05) |
| BR-10 | Bills are never deleted. Corrections are made by void or credit note, with a reason. | A |
| BR-11 | Prices are owner-controlled. The cashier cannot sell below price except through a discount within the configured limit. | A |
| BR-12 | Expired stock cannot be sold. It must be recorded as wastage. | A |
| BR-13 | Each shift belongs to one cashier and one terminal. Cash variance is recorded against that shift. | A |
| BR-14 | Each outlet's sales day is locked at day close. Changes after close need the owner to reopen the day, which is logged. | A |

### 6.2 Constraints
- Small business budget: hosting and licence costs should stay low (target < USD 30 a month) [A].
- One developer or a small team maintains the system [A].
- The SO may have unreliable internet [A].
- Hardware at the SO is likely a single PC or tablet plus a printer [A].
- Tax and invoicing law in the operating country applies (see Q3).

---

## 7. System Scope & Limitations

### 7.1 In scope (overall)
Authentication and devices, outlet and user administration, catalogue and pricing, ingredients and recipes, purchasing (receipts), production, per-outlet inventory with ledger, stock transfers, POS billing, shifts and cash, customers and custom orders, reports and dashboards, audit log and notifications.

### 7.2 Out of scope (this release)
- Full accounting (general ledger, balance sheet). Export to accounting software instead.
- Payroll, HR, staff attendance.
- E-commerce storefront or delivery-app integration.
- Supplier portal.
- Multi-company or franchise management.
- Advanced demand forecasting (ML).
- Native Android or iOS store apps. A PWA (installable web app) is used instead.

### 7.3 Limitations
- Recipe-based ingredient deduction is an estimate. Actual consumption varies, and periodic ingredient counts reconcile the difference.
- Offline mode (Phase 2) covers **sales only** at the SO. Transfers, approvals and reports need a connection.
- Passwords can be shared or guessed. Mitigated by lockout, rate limiting, alerts, owner resets and the audit log. Owner MFA is planned.
- The system cannot stop physical theft. It makes variances visible.

---

## 8. System Architecture

### 8.1 Architectural style
A **cloud-hosted modular monolith** with a single **PostgreSQL** database, used by **browser-based clients (PWA)** at both outlets.

Why this shape:
- A single central database is a confirmed requirement. Cloud hosting gives both outlets and the owner's phone equal, location-independent access.
- At this scale (2 outlets, 2 users), microservices would add operating cost with no benefit. A modular monolith keeps module boundaries clean and can be split later if ever needed.
- A PWA runs on any PC, tablet or phone, needs no app-store releases, and supports offline caching (Service Worker + IndexedDB).

### 8.2 Context diagram

```mermaid
flowchart TB
    subgraph MO[Main Outlet]
      OW[Owner: PC / phone PWA]
      MOPOS[MO POS terminal + printer]
    end
    subgraph SO[Secondary Outlet]
      SOPOS[SO POS terminal + printer + scanner]
      CPH[Cashier phone: enrolled authenticator PWA]
    end
    subgraph Cloud[Cloud hosting]
      API[Application server<br/>REST API + WebSocket]
      JOB[Background worker<br/>reports, alerts, sync]
      DB[(PostgreSQL<br/>single central DB)]
      R[(Redis<br/>queues, cache)]
      OBJ[(Object storage<br/>backups, PDFs, images)]
    end
    EMAIL[Email / SMS provider]

    OW & MOPOS & SOPOS & CPH -->|HTTPS| API
    API --> DB
    API --> R
    JOB --> DB
    JOB --> R
    JOB --> OBJ
    JOB --> EMAIL
```

### 8.3 Logical layers

| Layer | Responsibility |
|---|---|
| Presentation | React PWA with three shells: **Owner Console**, **POS**, **Cashier Authenticator** (a small view on the cashier's phone) |
| API | REST endpoints, input validation, authentication middleware, **policy guard (role + outlet scope)**, idempotency handling |
| Application / Domain | One module per bounded context (Section 9). Business rules live here, e.g. the transfer state machine and FEFO allocation. |
| Persistence | ORM repositories, transactions, row-level security (RLS) by `outlet_id` |
| Integration | Email and SMS, printing (ESC/POS through the browser print or a local print helper), scheduled jobs |

### 8.4 Core data model (simplified)

```mermaid
erDiagram
    OUTLET ||--o{ USER_OUTLET_ROLE : has
    USER ||--o{ USER_OUTLET_ROLE : has
    USER ||--o{ DEVICE : enrolls
    OUTLET ||--o{ STOCK_LEDGER : records
    ITEM ||--o{ STOCK_LEDGER : moves
    ITEM ||--o{ STOCK_BATCH : "batched as"
    OUTLET ||--o{ STOCK_BATCH : holds
    ITEM ||--o{ RECIPE_LINE : "is ingredient in"
    RECIPE ||--o{ RECIPE_LINE : contains
    ITEM ||--o{ RECIPE : "is produced by"
    PRODUCTION_BATCH }o--|| RECIPE : uses
    TRANSFER ||--o{ TRANSFER_LINE : contains
    TRANSFER }o--|| OUTLET : from
    TRANSFER }o--|| OUTLET : to
    TRANSFER ||--o{ TRANSFER_EVENT : "state history"
    SALE ||--o{ SALE_LINE : contains
    SALE ||--o{ PAYMENT : "paid by"
    SALE }o--|| SHIFT : "in"
    SHIFT }o--|| OUTLET : at
    SALE }o--o| CUSTOMER : for
    CUSTOMER ||--o{ CUSTOM_ORDER : places
    AUDIT_LOG }o--|| USER : by
```

Key design decisions:
- **`ITEM`** covers both ingredients and finished goods (`item_type`), so the ledger, batches and transfers work the same way for both.
- **`STOCK_LEDGER`** is append-only: `(id, outlet_id, item_id, batch_id, qty_delta, movement_type, ref_type, ref_id, user_id, created_at)`. **`STOCK_BALANCE`** is a cached per-outlet, per-item, per-batch balance, updated in the same transaction and checked by a nightly job that rebuilds it from the ledger.
- Every outlet-owned table has `outlet_id`. PostgreSQL **RLS** policies stop a cashier session from reading or writing rows for another outlet, even if application code has a bug.
- Money is stored as integer minor units (paisa / cents), never floats.
- Document numbers (bill, transfer, GRN) come from per-outlet, per-fiscal-year sequence tables, locked by row inside the transaction, so there are no gaps.

### 8.5 Authorization model

| Resource | Owner | Cashier (SO-scoped) |
|---|---|---|
| Outlets, users, devices, settings | CRUD | — |
| Products, prices, recipes, ingredients, suppliers | CRUD | Read products and prices |
| MO stock, MO sales, production, purchases | CRUD (via documents) | — |
| SO stock | Read, adjust, approve | Read; receive, sale, wastage, count (via documents) |
| Transfers | Create, dispatch, cancel, resolve | Read SO transfers; request; receive |
| SO sales, shifts | Read, void approval | Create; own shift read and close |
| Customers, orders | CRUD | Create, read, update (no delete); refund needs approval |
| Reports | All | Own shift / SO stock |
| Audit log | Read | — |

Authorization is enforced in three layers: **(1)** the UI hides what the user cannot do; **(2)** the API policy guard checks role, outlet and action; **(3)** database RLS checks outlet scope.

### 8.6 Authentication: Employee ID / username + password (revision 1) [C]

> **Revision 1 (owner instruction).** The QR / phone sign-in originally proposed here was implemented and then **removed completely**
> on the owner's instruction. It is replaced by the traditional sign-in below.

- **Identity.** Each user has a unique **Employee ID** (e.g. `EMP002`, upper-case `A–Z 0–9 -`, 3–20 characters) and a unique username.
  Either one can be used to sign in, with any letter case. An Employee ID may not equal another user's username.
- **Passwords.** At least 10 characters with letters and digits. Stored only as **argon2id** hashes, never returned by any API.
  The owner sets a password when creating an account and can reset it later. A reset unlocks the account and ends every session of that user.
- **Login.** `POST /api/auth/login {identifier, password}`. Failure always returns *Invalid Employee ID/username or password*.
  The same message covers an unknown user, a wrong password, an inactive account and an account without a password.
  After 5 wrong passwords the account is locked for 15 minutes and the user is notified. Logins are rate-limited per IP and per identifier.
- **Session.** A random 256-bit token is set as the cookie `bms_session` with these attributes: `HttpOnly; SameSite=Strict; Path=/api; Max-Age=12 h`, plus `Secure` in production.
  Only its SHA-256 hash is stored. The token never appears in a response body or in browser storage.
  The session expires after 15 minutes idle and 12 hours in total.
- **Session fixation.** Every login creates a new token. Any session cookie the browser presents at login is revoked.
- **CSRF.** SameSite=Strict, and in addition every state-changing request must carry `X-Requested-With: XMLHttpRequest`.
  Cross-site forms cannot set that header.
- **Logout.** `POST /api/auth/logout` revokes the session on the server and clears the cookie.
- **Authorisation.** This is unchanged. A global guard checks the session, then the role (`@Roles`). Services check outlet scope:
  the owner sees all outlets, a cashier only the outlets in `user_outlets`.

### 8.7 Offline strategy for the SO (Phase 2) [A, see Q1]
- The POS caches the catalogue, prices and current SO stock in IndexedDB.
- Offline bills get a device-reserved number from a pre-allocated block (e.g. 100 numbers leased per terminal) and a client-generated UUID that serves as the idempotency key.
- On reconnect, the queued bills sync in order. The server is authoritative for stock: oversells caused by offline sales are recorded and flagged for owner review rather than rejected, because the sale already happened.
- Auth while offline: only an already-active session can continue, within a maximum offline window. New logins need a connection.

### 8.8 Daily report generation
- A scheduled job runs at the configured cut-off time (e.g. 22:30), or as soon as both outlets complete day close, whichever comes first.
- Queries run against the transactional database (at this scale, no warehouse is needed). The job renders an HTML and PDF report, stores it, emails it to the owner and sends a push notification.
- Reports are stored with the business date so they can be re-sent and kept for history.

### 8.9 Deployment
- A managed PostgreSQL (with automated backups and point-in-time recovery) plus one small application server or container platform. Region close to the business.
- CI/CD: on push to `main`, run tests, build, deploy to staging, then promote to production manually.
- Monitoring: uptime checks, error tracking, and alerts for failed jobs and backups.

---

## 9. Module Inventory

| # | Module | Key responsibilities | Main FR group | Phase |
|---|---|---|---|---|
| 1 | Identity & Access | Employee ID / password login (rev. 1), owner MFA (planned), sessions, RBAC, RLS | AUTH | 1 |
| 2 | Administration | Outlets, users, settings, tax configuration | ADM | 1 |
| 3 | Catalogue & Pricing | Products, categories, variants, price versions | PRD | 1 |
| 4 | Inventory Core | Items, batches, ledger, balances, counts, wastage, alerts | INV | 1 |
| 5 | Stock Transfers | Transfer state machine, discrepancies, requests, returns | TRF | 1 |
| 6 | POS & Billing | Bills, payments, receipts, voids, returns, holds | POS | 1 |
| 7 | Shift & Cash | Shift open and close, float, cash count, variance, day close | POS | 1 |
| 8 | Customers & Orders | Customers, custom orders, advances, credit | CUS | 1 (basic) / 2 |
| 9 | Ingredients & Recipes | Ingredients, units and conversions, recipes / BOM, costing | ING | 2 |
| 10 | Purchasing | Suppliers, GRN | PUR | 2 |
| 11 | Production | Batches, ingredient deduction, production queue | PRO | 2 |
| 12 | Reporting & Dashboard | Daily consolidated report, dashboards, exports | RPT | 1 (daily) / 3 |
| 13 | Audit & Notifications | Audit log, approvals, alerts, email / SMS / push | AUD | 1 |
| 14 | Offline Sync | POS offline queue, number blocks, reconciliation | NFR-03 | 2 |
| 15 | Integration | Printing, scanner, export to accounting, tax-authority API if required | — | 1–3 |

---

## 10. Use Cases

### 10.1 Use case index

| ID | Use case | Actor |
|---|---|---|
| UC-O01 | Log in with password + MFA | Owner |
| UC-O02 | Enroll / revoke cashier device | Owner |
| UC-O03 | Manage cashier accounts | Owner |
| UC-O04 | Manage products and prices | Owner |
| UC-O05 | Manage ingredients and recipes | Owner |
| UC-O06 | Record goods received from a supplier | Owner |
| UC-O07 | Record a production batch | Owner |
| UC-O08 | Create and dispatch a stock transfer | Owner |
| UC-O09 | Resolve a transfer discrepancy | Owner |
| UC-O10 | Sell at the MO (POS) | Owner |
| UC-O11 | Approve a void, return, discount or refund request | Owner |
| UC-O12 | View the live dashboard for both outlets | Owner |
| UC-O13 | Receive and review the consolidated daily report | Owner |
| UC-O14 | Perform MO stock count and wastage | Owner |
| UC-O15 | Review the audit log | Owner |
| UC-O16 | Reopen a closed day | Owner |
| UC-C01 | Log in with Employee ID and password | Cashier |
| UC-C02 | Open shift (declare float) | Cashier |
| UC-C03 | Receive a stock transfer | Cashier |
| UC-C04 | Create a sale and print a bill | Cashier |
| UC-C05 | Request a void or return | Cashier |
| UC-C06 | Register or find a customer | Cashier |
| UC-C07 | Take a custom cake order with advance | Cashier |
| UC-C08 | Deliver an order and collect the balance | Cashier |
| UC-C09 | Record wastage | Cashier |
| UC-C10 | Perform SO stock count | Cashier |
| UC-C11 | Request stock from the MO | Cashier |
| UC-C12 | Close shift and day | Cashier |

### 10.2 Detailed use cases (critical paths)

**UC-O08 Create and dispatch a stock transfer**
- *Actor:* Owner. *Precondition:* logged in; MO has finished goods in stock.
- *Main flow:* 1) Owner opens Transfers → New (or converts an SO request). 2) Adds products and quantities; the system suggests batches FEFO and shows available quantities. 3) Saves as Draft. 4) Clicks Dispatch. The system checks stock, creates TRANSFER_OUT ledger entries at the MO, sets the status to *Dispatched* and records the user and time. 5) A dispatch note is printed. 6) The SO terminal gets a real-time notification.
- *Alternatives:* 4a) Insufficient stock: dispatch is blocked and the shortage lines are shown. 2a) An item is near expiry: a warning is shown.
- *Postcondition:* MO stock reduced; goods in transit; transfer visible to the cashier.

**UC-C03 Receive a stock transfer**
- *Actor:* Cashier. *Precondition:* logged in at the SO; a transfer to the SO is *Dispatched*.
- *Main flow:* 1) Cashier opens Incoming Transfers. 2) Counts the physical goods and enters the received quantity for each line (pre-filled with the dispatched quantity). 3) Confirms. The system creates TRANSFER_IN entries at the SO and sets the status to *Received*.
- *Alternatives:* 2a) Quantity differs or goods are damaged: the cashier enters the actual quantity plus a reason and an optional photo, and the status becomes *Received with discrepancy*. The owner is notified and resolves it in UC-O09. 3a) Offline: receiving is not possible until the connection returns (Phase 2 may queue it).
- *Business rules:* BR-03, BR-05, BR-09. The cashier cannot change dispatched quantities.

**UC-C04 Create a sale and print a bill**
- *Actor:* Cashier. *Precondition:* shift open.
- *Main flow:* 1) Scan or select items. 2) Optionally attach a customer. 3) Apply a discount within the limit. 4) Choose payment, tender cash, see the change due. 5) Save. The server assigns the bill number, deducts SO stock FEFO and records payments, all in one transaction. 6) The receipt prints and the cash drawer opens.
- *Alternatives:* 1a) Item out of stock: blocked, unless the product allows negative stock. 3a) Discount above the limit: an approval request goes to the owner; the bill waits or the discount is removed. 5a) Network failure while saving: the client retries with the same idempotency key, so no duplicate bill is created.

**UC-C01 Log in with Employee ID and password**: see §8.6. *Alternatives:* wrong details → generic error; 5 wrong passwords → account locked 15 min and user notified; forgotten password → owner resets it; deactivated account → login refused.

**UC-C12 Close shift and day**
- *Main flow:* 1) Cashier records end-of-day wastage. 2) Enters the counted cash by denomination. 3) The system shows the expected cash (float + cash sales + cash order advances − cash refunds) and the variance. 4) Cashier adds a note if there is a variance and confirms. The shift closes and the SO's day closes. 5) If the MO is also closed, the daily report is triggered.
- *Rules:* variance above the threshold → owner alert. After close, sales for that business date are locked (BR-14).

**UC-O13 Receive the consolidated daily report**: generated per §8.8. The owner can view it in-app, download the PDF, and drill down from any figure to the transactions behind it.

---

## 11. Risks & Edge Cases

### 11.1 Project & business risks

| Risk | Impact | Likelihood | Mitigation |
|---|---|---|---|
| SO internet outage stops sales | High | Medium | Offline POS (Phase 2); mobile hotspot as backup; manual bill book with later entry (numbered, entered as "manual bill") |
| Cashier loses or changes phone | Medium | Medium | Owner fallback code; quick re-enrollment |
| Recipe deduction differs from reality, so ingredient stock drifts | Medium | High | Weekly ingredient count; variance report; recipes kept up to date |
| Low adoption (staff go back to paper) | High | Medium | Simple POS UX; training; phased rollout; owner dashboard shows value early |
| Tax compliance not met | High | Unknown | Confirm Q3 before Phase 1 billing go-live |
| Data loss | High | Low | Managed DB with PITR; off-site backups; restore drills |
| Owner is a single point of approval (busy) | Medium | High | Configurable thresholds; approvals from a phone; auto-escalation rules |
| Scope creep (accounting, HR) | Medium | Medium | Scope agreed in Section 7; change control |

### 11.2 Edge cases the design must handle

| # | Edge case | Handling |
|---|---|---|
| E1 | Received quantity ≠ dispatched (shortage, extra, damage) | Discrepancy state; owner resolves; loss recorded as transit wastage |
| E2 | Transfer dispatched but never received (forgotten) | Alert if not received within X hours; shown in the daily report |
| E3 | Cashier tries to receive the same transfer twice (double tap) | State check + idempotency; second attempt rejected |
| E4 | Two terminals sell the last unit at the same moment | Row lock on the balance; second sale gets "insufficient stock" |
| E5 | Network drops after the bill is saved but before the response | Idempotency key on retry returns the original bill |
| E6 | Price changed while a bill is open | Price locked when the line is added; warning if the bill is older than N min |
| E7 | Product expires while held at the SO | Blocked at POS; prompt to record wastage; near-expiry alert the day before |
| E8 | Void requested after the receipt was given | Owner approval; void reverses stock and payment; audit entry |
| E9 | Return of a perishable item | Return to stock or straight to wastage (cashier chooses, owner sets the policy) |
| E10 | Custom order cancelled after production | Policy: advance kept or partly refunded (owner approval); cake recorded as wastage or sold as standard stock |
| E11 | Custom order due at the SO but the cake is not yet transferred | Due-order alert to the owner (T−4 h) |
| E12 | Unit conversion mistakes (kg vs g) | Single base unit per item; conversions defined once; quantity sanity checks |
| E13 | Production output less than planned | Actual output entered; ingredient deduction follows the actual recipe scaling or manual override |
| E14 | Day not closed (cashier forgets) | Auto provisional report at cut-off; owner alert; forced close the next morning before a new shift |
| E15 | Shift still open when the cashier leaves | Idle timeout locks the POS; the shift stays open until closed or force-closed by the owner |
| E16 | Device clock wrong | Server time is authoritative; session expiry is decided on the server |
| E17 | Negative stock caused by unrecorded production or transfer | Blocked by default; if allowed, flagged on the exception report |
| E18 | Offline sales oversell (Phase 2) | Accepted, flagged, reconciled by the owner |
| E19 | Fiscal year rollover | Bill number sequences reset per fiscal year (configurable start date) |
| E20 | Cashier role later needed at the MO, or a second cashier hired | Role model supports multiple users and outlets per role (FR-ADM-04) |
| E21 | Owner account compromised | MFA; login alerts; recovery codes kept offline |

---

## 12. Technology Stack Recommendation

| Layer | Recommendation | Justification |
|---|---|---|
| Language | **TypeScript** end to end | One language for frontend and backend; types shared between client and API cut down on integration bugs; large hiring pool |
| Backend | **NestJS** (Node.js) | Built-in module system matches the modular monolith; guards and interceptors suit the role + outlet policy checks; good testing support |
| Database | **PostgreSQL 16+** | ACID transactions for stock and money; **row-level security** for outlet isolation; strong reporting SQL; free; widely offered as a managed service |
| ORM / migrations | **Prisma** (or Drizzle) | Type-safe queries and versioned migrations. Raw SQL for ledger and report queries where needed |
| Cache / queue | **Redis** + **BullMQ** | Scheduled report jobs, notification queue (sessions live in PostgreSQL) |
| Frontend | **React + Vite**, PWA (Workbox), **TanStack Query**, a component library (e.g. shadcn/ui or Mantine) | Installable on PC, tablet and phone; offline caching for the POS; fast to build |
| Offline storage | **IndexedDB** (via Dexie) | Offline bill queue and catalogue cache (Phase 2) |
| Real-time | **WebSocket** (Socket.IO or native) | Transfer notifications, live dashboard |
| Auth crypto | **WebAuthn / passkeys** where the phone supports them, otherwise WebCrypto ECDSA P-256 keys; Argon2id; TOTP for the owner | Proven standards; no custom cryptography |
| Reports / PDF | Server-side HTML templates rendered to PDF (Playwright / headless Chromium) | Same template for screen and PDF |
| Printing | Browser print to an 80 mm template (MVP); optional small local print bridge (ESC/POS) for silent printing and the cash drawer | Works without drivers at first; can be upgraded later |
| Email / SMS | Transactional email service + local SMS gateway | Daily report and alerts |
| Hosting | Managed PostgreSQL + a container host or small VPS (Docker), near the business region | Low cost; managed backups. Avoid running the database yourself |
| Observability | Sentry (errors) + uptime monitor + structured logs | Small-team friendly |
| CI/CD | GitHub Actions | Tests, build and deploy pipeline |
| Testing | Jest / Vitest (domain), Supertest (API), Playwright (E2E POS flows) | Stock, transfer and billing rules need strong automated coverage |

**Alternative considered:** Django + DRF + PostgreSQL. It is just as valid, with a strong admin panel and ORM, and is a good choice if the developer team is Python-first. I don't recommend Firebase or another NoSQL store: stock and money need relational integrity, multi-row transactions and SQL reporting.

**Alternative considered (deployment):** an on-premise server at the MO. Rejected because the SO and the owner's phone would depend on the MO's internet and power, and backups would be weaker.

---

## 13. Implementation Roadmap

Estimates assume 1 full-stack developer plus part-time owner involvement. [A]

| Phase | Duration | Deliverables | Exit criteria |
|---|---|---|---|
| **0. Discovery & Design** | 1–2 weeks | Answers to Open Questions; confirmed SRS v1.0; UI wireframes (POS, transfer, dashboard); final data model; tax and invoice format confirmed; hardware list | Owner signs off on SRS and wireframes |
| **1. MVP: Sell, Move, See** | 6–8 weeks | Identity & Access (**Employee ID / password login**, owner MFA planned), Admin, Catalogue & Pricing, Inventory Core (finished goods, ledger, batches, wastage, counts), **Stock Transfers**, **POS & Billing**, Shift & Cash, basic Customers + custom orders, **Consolidated daily report**, owner dashboard, Audit log, backups and monitoring | Both outlets bill only through the system for 2 weeks in parallel with the old method; stock reconciles; daily report accepted by the owner |
| **2. Production & Resilience** | 4–6 weeks | Ingredients & units, Recipes / BOM, Purchasing (GRN), Production batches with ingredient deduction, product costing, **Offline POS for the SO**, return transfers, transfer requests, approvals from the owner's phone, SMS notifications | Ingredient stock tracked for 1 month with weekly count variance within an agreed tolerance |
| **3. Insight & Polish** | 3–4 weeks | Period reports and margin analysis, exports (CSV / Excel / accounting), credit customers, loyalty (optional), silent ESC/POS print bridge, performance tuning, security review / penetration test | Owner uses reports for weekly decisions; security findings closed |
| **4. Ongoing** | — | Support, enhancements, possible extra outlets or roles | — |

**Go-live plan for Phase 1:**
1. Enter opening stock at both outlets (physical count on a closed day).
2. Enroll the cashier's device and train the cashier (1 h).
3. Run 1–2 weeks in parallel with the current method.
4. Cut over. The old method stays only as the documented offline fallback.

---

## 14. Acceptance Criteria (summary)
- A cashier session **cannot** read or change MO stock, MO sales, products, prices or settings. Checked by automated API tests and by RLS tests run directly against the database.
- Every SO stock unit can be traced to a transfer, and every transfer line to its MO production batch.
- Stock balance rebuilt from the ledger equals the cached balance for 100% of items (nightly check).
- The daily report reaches the owner by the configured time every day, and its totals match the transaction-level reports.
- Passwords are stored only as argon2id hashes. The session cookie is HttpOnly and SameSite=Strict, Secure in production. Requests without the anti-CSRF header are refused. A revoked, expired or logged-out session cannot be reused.
- No duplicate bills under retry or network-failure tests. Bill numbers have no gaps.

---

## 15. Open Questions (owner input needed)

These affect design or scope. Where there is no answer, the assumption shown is used.

| # | Question | Why it matters | Default assumption if unanswered |
|---|---|---|---|
| Q1 | **How reliable is internet at the SO?** Must sales continue during outages? | Offline POS is significant extra work | Offline sales in Phase 2; Phase 1 needs connectivity (with a mobile-hotspot backup) |
| Q2 | ~~Does the cashier have a smartphone for QR login?~~ **Closed by revision 1:** sign-in is Employee ID + password for everyone | – | – |
| Q3 | **Which country, currency and tax regime?** Is the business VAT-registered? Must billing software be certified by the tax authority or report bills in real time? (e.g. in Nepal, VAT-registered businesses need IRD-approved billing software and CBMS reporting above certain thresholds) | Invoice format, numbering, fiscal year, possible certification: can block go-live | VAT-inclusive pricing, sequential bill numbers per fiscal year, tax configurable; certification requirements to be confirmed |
| Q4 | Does the SO ever receive goods directly from suppliers, or produce anything itself? | Affects BR-08 and the SO's permissions | No: the SO only receives from the MO |
| Q5 | Approximate volumes: number of products, bills a day per outlet, transfers a day? | Sizing, UI design (grid vs search) | ≤ 300 products, ≤ 400 bills a day per outlet, 1–3 transfers a day |
| Q6 | Interface language(s) and calendar (e.g. a local calendar alongside Gregorian)? | UI, receipts and reports | English UI; local calendar date shown on receipts and reports if needed |
| Q7 | Which payment methods are used (cash, card, local wallets / QR payment)? Any integration needed? | Payment module | Record method and reference manually; no gateway integration in Phase 1 |
| Q8 | Will other staff (bakers, a helper at the MO) need logins in future? | Role model | Supported by the design, not built in Phase 1 |
| Q9 | How should the daily report be delivered (email, in-app, WhatsApp), and at what time? | Notification channel | In-app + email PDF at 22:30 |
| Q10 | Existing hardware at each outlet (PC or tablet, printer model, scanner)? | Printing approach, budget | One PC or tablet + 80 mm thermal printer + USB scanner per outlet |
| Q11 | Do you need product costing and profit margins (needs recipes kept up to date)? | Phase 2 effort | Yes, Phase 2 |
| Q12 | Is any data to be migrated (product list, customers, opening balances)? | Phase 1 tasks | Products and opening stock entered or imported from a spreadsheet |

---

## 16. Assumptions Register

All **[A]** items above apply. The most significant:

1. **A1** The system is cloud-hosted and both outlets are online in normal operation.
2. **A2** *(Revision 1, confirmed by the owner)* Everyone signs in with Employee ID or username + password (§8.6). QR sign-in was removed.
3. **A3** The owner also operates the MO POS (no separate MO cashier for now).
4. **A4** Only the MO holds ingredients and runs production. The SO only sells finished goods.
5. **A5** Receiving a transfer is allowed for the cashier and does not count as modifying MO records.
6. **A6** Voids, returns, refunds and above-limit discounts at the SO need owner approval.
7. **A7** The daily report is generated after both outlets close, or at a fixed cut-off time.
8. **A8** Bills must be sequential with no gaps per outlet and fiscal year (typical tax requirement).
9. **A9** Stock uses batch and expiry tracking with FEFO for perishables.
10. **A10** Budget favours low-cost managed hosting. Team is one developer.
