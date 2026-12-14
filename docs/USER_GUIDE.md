# User guide

Two parts: **[Owner](#part-1--owner)** and **[Cashier](#part-2--cashier-city-branch)**.
Everything happens in a web browser at your bakery's address, for example `https://bakery.example.com`.

---

## Part 1 – Owner

### Signing in

Open the address. Enter your **Employee ID** (`EMP001`) or your username (`owner`), then your
password, and tap **Sign in**. Tap **Show** to check what you typed. A wrong ID or password always gives the same
message, *Invalid Employee ID/username or password*. After 5 wrong attempts the account locks for 15 minutes and
you get an alert. If you are inactive for 15 minutes you are signed out automatically, and every sign-in ends after
12 hours. Use the profile menu → **Sign out** on shared computers.

**First day:** change the starting password: tap your name (top right) → **Change password**.

### The dashboard

*Dashboard* shows today, live:

- **Total sales today, Main Bakery, City Branch:** net sales and number of bills for each outlet.
- **Expenses today** and **Sales after expenses**.
- **Sales, last 7 days:** blue is Main, orange is the Branch. Hover for exact values, or use *Show table*.
- **Sales by hour:** when the shop is busiest.
- **Low-stock alerts, pending transfers, production today, best sellers, payments by method, recent bills.**

Use the **Both / Main / Branch** switch at the top of the dashboard, or the **Viewing** box in the
header, to look at one outlet. The Viewing choice applies to every page.

### Daily report

*Daily report* is the end-of-day summary for any date: sales, discounts and tax per outlet, money
collected by method, expenses, wastage, production, ingredients used, transfers, cake orders,
stock value, and low stock. **Print** produces a clean paper copy. While the day is still running
the figures say "in progress".

### Products and prices

*Products*: **+ New product**, or click a product to edit its name, price, tax %, barcode or shelf
life. Untick **Active** to stop selling an item; it is never deleted, so old bills stay correct.
**Categories** manages the tabs shown at the POS. Price changes are recorded in the audit log.

### Ingredients, recipes and production

1. *Ingredients & recipes → Ingredients*: add each raw material with its unit (grams, ml or pieces) and a **reorder level**. Below that level it shows as *Low*.
2. *Recipes*: for each product, say how many units **one batch** makes and how much of each ingredient it uses. Saving a change creates a new version; old production keeps the version it used.
3. *Production → + Record batch*: choose the product and how many were baked. The screen shows the ingredients that will be deducted and what is in stock. If the kitchen used a different amount, type the real amount. A batch is refused if any ingredient would go below zero.

Ingredient deliveries: *Inventory → Purchases → + Record purchase*. Stock goes up, and the cost
appears in the daily report.

### Inventory

*Inventory → Stock on hand* lists every item at each outlet, with its status (OK / Low / Out).

- **Adjust:** remove stock (damaged, expired, theft, sample) or add it (opening balance, correction). A reason is always required, and for some reasons a note too.
- **Count:** enter what you physically counted. The difference is recorded as a count correction.
- *Wastage & adjustments* shows all of these. *Ledger* shows every stock movement, and **Run check** confirms the stock figures match the history exactly.

Stock can never go below zero. If something is "missing", record it as a count correction or a
loss; never as a sale.

### Sending stock to the branch (transfers)

1. *Transfers → + New transfer*: choose From (Main) and To (City Branch), then the items and quantities. This creates a **draft**; nothing moves yet.
2. When the goods leave, open the transfer and click **Dispatch**. Stock leaves Main now.
3. The branch confirms what arrived (**Receive**). Only what they confirm is added to the branch.
4. If some items never arrive or are broken, open the transfer and click **Close short** with a reason. The missing quantity is written off and shows in the report.

A branch request appears as **Requested**. Open it and click **Dispatch** to send it as asked.

### Sales history and voiding a bill

*Sales history* lists every bill by day; click one to see or reprint it. If a bill was wrong,
click **Void bill** and give a reason. The stock goes back, the money is recorded as refunded,
and the bill stays visible as **VOIDED**. Bills are never deleted.

### Cake orders

*Cake orders → + New order*: customer, cake, flavour, weight, message, design notes, due time,
pickup outlet, total price, and any advance paid. Move the order along with **Start production**
and **Mark ready**. **Hand over to customer** works only when the balance is fully paid.
**Cancel order** asks for a reason and an optional refund (never more than was paid).

### Expenses

*Expenses → + Add expense*: outlet, category, amount, date and description. A wrong entry is
**voided** with a reason, not edited.

### Staff accounts (*Settings & security*)

| Task | Where |
|---|---|
| Add a cashier | *Staff → + Add staff*: full name, Employee ID (leave blank for the next number, e.g. `EMP003`), username, role **Cashier**, a password (at least 10 characters with letters and numbers, typed twice) and the outlet they work at. Give the Employee ID and password to the cashier in person |
| Cashier forgot the password, or is locked out | *Staff → Edit → Reset password*. This unlocks the account and signs them out everywhere |
| Account shows **No password set** | It came from the old QR sign-in and cannot sign in yet. *Edit → Set password* |
| Change an Employee ID | *Staff → Edit → Employee ID*. The old ID stops working at once |
| Someone leaves | *Staff → Edit → untick Active*. They are signed out everywhere immediately and cannot sign in |
| See who is signed in / sign someone out | *Sessions*, or the profile menu → *Active sessions* |
| Who did what | *Audit log*: every sign-in, price change, void, adjustment and transfer, with before/after values |

The 🔔 bell shows alerts: failed sign-in attempts on your account, locked accounts, low stock.

---

## Part 2 – Cashier (City Branch)

### Signing in

1. Open the bakery address on the counter computer.
2. Type your **Employee ID** (for example `EMP002`) or your username. Capital or small letters both work.
3. Type your password. Tap **Show** if you want to check it. A *Caps Lock is on* warning appears if needed.
4. Tap **Sign in**. The till opens for your shop.

Keep your password to yourself. Never write it on the counter. To change it, tap your name (top right) → **Change password**. If you forget it, ask the owner to reset it.

You are signed out after 15 minutes without activity and at the end of the shift (12 hours).
Use the profile menu → **Sign out** when you leave the counter. Signing in as someone else on the same computer
ends the previous person's session.

### Selling (Point of sale)

1. Tap products to add them, or type or scan a barcode in the search box and press Enter. Each tile shows how many are left at your shop; sold-out items cannot be added.
2. In the cart, use **−** / **+** to change quantities, or **Discount** on a line (cashier discounts are limited to the percentage the owner allows).
3. Optional: type the customer's phone to attach the sale to them, or add a new customer.
4. Tap **Charge**. Choose **Cash** (quick-amount buttons show the change), **eSewa**, **Khalti**, **Card**, **Bank transfer** or **Other wallet**, or split between them.
   For anything except cash, first check that the payment really arrived (the eSewa / Khalti app, the card slip, the bank alert), then type its **Transaction ID**. **Complete sale** stays disabled until you do. The system records what you confirmed; it does not contact eSewa, Khalti or the bank itself.
5. Tap **Complete sale**. The receipt appears; tap **Print receipt**.

If the internet drops while completing a sale, just tap **Complete sale** again when it is back.
The system recognises the same sale and **will not charge twice**.

**Cancel sale** empties the cart before payment. A sale that is already completed can be voided
only by the owner; tell the owner which bill and why.

### Today's sales

*Today's sales* lists your shop's bills. Click one to see it or print the receipt again.

### Stock at your shop

*Inventory* shows your shop's products. To record broken or expired items, use **Record wastage**
on the item and choose the reason. You cannot add stock yourself: stock arrives only through
transfers from Main.

### Asking Main for stock and receiving it

- **Request stock:** *Transfers → + Request stock*. Choose the items and quantities. Main is told.
- **When the delivery arrives:** open the transfer marked **Dispatched** and tap **Receive…**. Check each item. If something is missing or broken, lower that number and write a note (for example "3 croissants crushed"). Tap **Confirm receipt**. Only what you confirm is added to your stock.

### Customers and cake orders

- *Customers*: find a customer by phone or name, or add a new one.
- *Cake orders → + New order*: fill in the cake details, due time and price, and take an advance if paid.
- When the customer collects: open the order, collect any balance (**Record payment**), then **Hand over to customer**.

### Expenses and daily summary

- *Expenses*: record small shop costs paid from the till, such as packaging or transport.
- *Daily summary*: your shop's totals for the day, useful when counting the cash drawer.

### If something goes wrong

| Message | What to do |
|---|---|
| "Not enough … in stock" | The shop does not have that many. Check the count, or request stock from Main |
| "Discounts above 10% need the owner" | Ask the owner to complete that sale |
| "Invalid Employee ID/username or password" | Check Caps Lock and the ID, then try again. After 5 wrong tries the account locks for 15 minutes |
| "Account locked after repeated failed attempts" | Wait 15 minutes, or ask the owner to reset your password |
| "Too many attempts" | Wait one minute |
| You were signed out | Sign in again. Your cart may need to be re-entered if the sale was not completed |
