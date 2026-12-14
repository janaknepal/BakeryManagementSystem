/**
 * Bakery Management System - database schema (single source of truth).
 *
 * Conventions
 * - Primary keys: UUID (gen_random_uuid()) for business entities; identity BIGINT for
 *   high-volume append-only tables (stock_movements, audit_logs).
 * - Money: INTEGER in minor units (paisa/cents). Never floating point.
 * - Quantities: INTEGER in the item's base unit (PCS, GRAM or ML).
 * - Timestamps: TIMESTAMPTZ (stored in UTC).
 * - Nothing financial or stock-related is hard-deleted. Append-only and "no delete"
 *   rules are enforced by triggers in drizzle/0001_integrity_triggers.sql.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

/* ------------------------------------------------------------------ enums */

export const userRole = pgEnum('user_role', ['OWNER', 'CASHIER']);
export const outletType = pgEnum('outlet_type', ['MAIN', 'SECONDARY']);
export const itemType = pgEnum('item_type', ['PRODUCT', 'INGREDIENT']);
export const baseUnit = pgEnum('base_unit', ['PCS', 'GRAM', 'ML']);
export const notificationLevel = pgEnum('notification_level', ['INFO', 'WARNING', 'CRITICAL']);
export const stockMovementType = pgEnum('stock_movement_type', [
  'PURCHASE',
  'PRODUCTION_IN',
  'PRODUCTION_OUT',
  'SALE',
  'SALE_VOID',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUSTMENT',
]);
export const adjustmentReason = pgEnum('adjustment_reason', [
  'OPENING_BALANCE',
  'COUNT_CORRECTION',
  'DAMAGED',
  'EXPIRED',
  'THEFT_LOSS',
  'SAMPLE',
  'OTHER',
]);
export const transferStatus = pgEnum('transfer_status', [
  'REQUESTED',
  'DRAFT',
  'DISPATCHED',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CLOSED_SHORT',
  'CANCELLED',
]);
export const saleStatus = pgEnum('sale_status', ['COMPLETED', 'VOIDED']);
// Order matters only for display; new values are appended in migrations (ALTER TYPE ... ADD VALUE).
export const paymentMethod = pgEnum('payment_method', ['CASH', 'CARD', 'WALLET', 'BANK_TRANSFER', 'ESEWA', 'KHALTI']);
export const orderStatus = pgEnum('order_status', [
  'PLACED',
  'IN_PRODUCTION',
  'READY',
  'DELIVERED',
  'CANCELLED',
]);
export const expenseCategory = pgEnum('expense_category', [
  'RENT',
  'UTILITIES',
  'SALARY',
  'TRANSPORT',
  'MAINTENANCE',
  'PACKAGING',
  'MARKETING',
  'OTHER',
]);

/* ---------------------------------------------------------------- helpers */

const id = () => uuid('id').primaryKey().defaultRandom();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

/* ------------------------------------------------------ outlets & identity */

export const outlets = pgTable(
  'outlets',
  {
    id: id(),
    code: varchar('code', { length: 16 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    type: outletType('type').notNull(),
    address: varchar('address', { length: 255 }),
    phone: varchar('phone', { length: 32 }),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('outlets_code_uq').on(t.code),
    check('outlets_code_format_ck', sql`${t.code} ~ '^[A-Z0-9]{2,16}$'`),
  ],
);

export const users = pgTable(
  'users',
  {
    id: id(),
    /** Staff number used to sign in (e.g. EMP001). Stored upper-case; unique. */
    employeeId: varchar('employee_id', { length: 20 }).notNull(),
    username: varchar('username', { length: 50 }).notNull(),
    fullName: varchar('full_name', { length: 120 }).notNull(),
    role: userRole('role').notNull(),
    /** argon2id hash. NULL only for a legacy account that has not been given a password yet (it cannot sign in). */
    passwordHash: text('password_hash'),
    isActive: boolean('is_active').notNull().default(true),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('users_username_uq').on(t.username),
    unique('users_employee_id_uq').on(t.employeeId),
    check('users_employee_id_format_ck', sql`${t.employeeId} ~ '^[A-Z0-9-]{3,20}$'`),
    check('users_username_lower_ck', sql`${t.username} = lower(${t.username})`),
    check('users_owner_password_ck', sql`${t.role} <> 'OWNER' OR ${t.passwordHash} IS NOT NULL`),
  ],
);

/** Which outlets a user may work at. Owners have access to every outlet implicitly. */
export const userOutlets = pgTable(
  'user_outlets',
  {
    userId: uuid('user_id').notNull().references(() => users.id),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: 'user_outlets_pk', columns: [t.userId, t.outletId] }), index('user_outlets_outlet_idx').on(t.outletId)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    tokenHash: varchar('token_hash', { length: 64 }).notNull(),
    /** Cashier sessions are bound to the cashier's assigned outlet. NULL for owner sessions. */
    outletId: uuid('outlet_id').references(() => outlets.id),
    ipAddress: varchar('ip_address', { length: 64 }),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    unique('sessions_token_hash_uq').on(t.tokenHash),
    index('sessions_user_idx').on(t.userId),
  ],
);

/* ------------------------------------------------------------- catalogue */

export const categories = pgTable(
  'categories',
  {
    id: id(),
    name: varchar('name', { length: 80 }).notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('categories_name_uq').on(sql`lower(${t.name})`)],
);

/**
 * Supertype for everything that is stocked: finished products and ingredients.
 * Sharing one table lets inventory, ledger and transfers reference a single key.
 */
export const items = pgTable(
  'items',
  {
    id: id(),
    type: itemType('type').notNull(),
    sku: varchar('sku', { length: 40 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    baseUnit: baseUnit('base_unit').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('items_sku_uq').on(t.sku),
    uniqueIndex('items_type_name_uq').on(t.type, sql`lower(${t.name})`),
    // Lets subtype tables reference (id, type) and so guarantee the right kind of item.
    unique('items_id_type_uq').on(t.id, t.type),
  ],
);

export const products = pgTable(
  'products',
  {
    itemId: uuid('item_id').primaryKey(),
    itemType: itemType('item_type').notNull().default('PRODUCT'),
    categoryId: uuid('category_id').notNull().references(() => categories.id),
    sellingPrice: integer('selling_price').notNull(),
    taxRateBp: integer('tax_rate_bp').notNull().default(0),
    barcode: varchar('barcode', { length: 64 }),
    /** Optional product photo: an https:// URL or a site-relative path. */
    imageUrl: varchar('image_url', { length: 500 }),
    shelfLifeHours: integer('shelf_life_hours'),
  },
  (t) => [
    // (item_id, item_type) -> items(id, type) with item_type fixed to PRODUCT guarantees
    // a product row can only extend an item of type PRODUCT.
    foreignKey({ name: 'products_item_fk', columns: [t.itemId, t.itemType], foreignColumns: [items.id, items.type] }),
    check('products_item_type_ck', sql`${t.itemType} = 'PRODUCT'`),
    check('products_price_ck', sql`${t.sellingPrice} >= 0`),
    check('products_tax_rate_ck', sql`${t.taxRateBp} BETWEEN 0 AND 10000`),
    check('products_shelf_life_ck', sql`${t.shelfLifeHours} IS NULL OR ${t.shelfLifeHours} > 0`),
    unique('products_barcode_uq').on(t.barcode),
    index('products_category_idx').on(t.categoryId),
  ],
);

export const ingredients = pgTable(
  'ingredients',
  {
    itemId: uuid('item_id').primaryKey(),
    itemType: itemType('item_type').notNull().default('INGREDIENT'),
    /** Alert when stock at an outlet falls to or below this quantity (base unit). */
    reorderLevel: integer('reorder_level').notNull().default(0),
    isPerishable: boolean('is_perishable').notNull().default(false),
  },
  (t) => [
    foreignKey({ name: 'ingredients_item_fk', columns: [t.itemId, t.itemType], foreignColumns: [items.id, items.type] }),
    check('ingredients_item_type_ck', sql`${t.itemType} = 'INGREDIENT'`),
    check('ingredients_reorder_ck', sql`${t.reorderLevel} >= 0`),
  ],
);

/* ------------------------------------------------------------- inventory */

/**
 * Current quantity of an item at an outlet. Exactly one row per (outlet, item):
 * the composite primary key makes duplicate inventory records impossible, and
 * the CHECK makes negative stock impossible. Rows are changed only by
 * InventoryService.applyMovements, in the same transaction as the ledger entry.
 */
export const stockBalances = pgTable(
  'stock_balances',
  {
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    itemId: uuid('item_id').notNull().references(() => items.id),
    quantity: integer('quantity').notNull().default(0),
    updatedAt: updatedAt(),
  },
  (t) => [
    primaryKey({ name: 'stock_balances_pk', columns: [t.outletId, t.itemId] }),
    check('stock_balances_non_negative_ck', sql`${t.quantity} >= 0`),
    index('stock_balances_item_idx').on(t.itemId),
  ],
);

/** Append-only stock ledger. SUM(quantity_delta) per (outlet, item) == stock_balances.quantity. */
export const stockMovements = pgTable(
  'stock_movements',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    itemId: uuid('item_id').notNull().references(() => items.id),
    movementType: stockMovementType('movement_type').notNull(),
    quantityDelta: integer('quantity_delta').notNull(),
    balanceAfter: integer('balance_after').notNull(),
    referenceType: varchar('reference_type', { length: 40 }).notNull(),
    referenceId: uuid('reference_id').notNull(),
    note: varchar('note', { length: 255 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    check('stock_movements_delta_ck', sql`${t.quantityDelta} <> 0`),
    check('stock_movements_balance_ck', sql`${t.balanceAfter} >= 0`),
    index('stock_movements_outlet_item_time_idx').on(t.outletId, t.itemId, t.createdAt),
    index('stock_movements_outlet_time_idx').on(t.outletId, t.createdAt),
    index('stock_movements_reference_idx').on(t.referenceType, t.referenceId),
  ],
);

/** Manual stock corrections (opening stock, counts, wastage). Each one writes a ledger entry. */
export const stockAdjustments = pgTable(
  'stock_adjustments',
  {
    id: id(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    itemId: uuid('item_id').notNull().references(() => items.id),
    quantityDelta: integer('quantity_delta').notNull(),
    reason: adjustmentReason('reason').notNull(),
    note: varchar('note', { length: 255 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    check('stock_adjustments_delta_ck', sql`${t.quantityDelta} <> 0`),
    index('stock_adjustments_outlet_time_idx').on(t.outletId, t.createdAt),
  ],
);

/* ------------------------------------------------------------- purchasing */

export const purchases = pgTable(
  'purchases',
  {
    id: id(),
    purchaseNo: varchar('purchase_no', { length: 40 }).notNull(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    supplierName: varchar('supplier_name', { length: 120 }).notNull(),
    invoiceRef: varchar('invoice_ref', { length: 60 }),
    totalCost: integer('total_cost').notNull(),
    notes: varchar('notes', { length: 255 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique('purchases_no_uq').on(t.purchaseNo),
    check('purchases_total_ck', sql`${t.totalCost} >= 0`),
    index('purchases_outlet_time_idx').on(t.outletId, t.createdAt),
  ],
);

export const purchaseLines = pgTable(
  'purchase_lines',
  {
    id: id(),
    purchaseId: uuid('purchase_id').notNull().references(() => purchases.id),
    itemId: uuid('item_id').notNull().references(() => items.id),
    quantity: integer('quantity').notNull(),
    lineCost: integer('line_cost').notNull(),
  },
  (t) => [
    unique('purchase_lines_item_uq').on(t.purchaseId, t.itemId),
    check('purchase_lines_qty_ck', sql`${t.quantity} > 0`),
    check('purchase_lines_cost_ck', sql`${t.lineCost} >= 0`),
  ],
);

/* ------------------------------------------------------ recipes & production */

/** Versioned recipe (bill of materials). Only one active version per product. */
export const recipes = pgTable(
  'recipes',
  {
    id: id(),
    productItemId: uuid('product_item_id').notNull().references(() => products.itemId),
    version: integer('version').notNull(),
    yieldQuantity: integer('yield_quantity').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    notes: varchar('notes', { length: 255 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    unique('recipes_product_version_uq').on(t.productItemId, t.version),
    uniqueIndex('recipes_one_active_per_product_uq').on(t.productItemId).where(sql`${t.isActive}`),
    check('recipes_yield_ck', sql`${t.yieldQuantity} > 0`),
    check('recipes_version_ck', sql`${t.version} > 0`),
  ],
);

export const recipeLines = pgTable(
  'recipe_lines',
  {
    id: id(),
    recipeId: uuid('recipe_id').notNull().references(() => recipes.id),
    ingredientItemId: uuid('ingredient_item_id').notNull().references(() => ingredients.itemId),
    /** Quantity of the ingredient (base unit) needed for recipes.yield_quantity products. */
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    unique('recipe_lines_ingredient_uq').on(t.recipeId, t.ingredientItemId),
    check('recipe_lines_qty_ck', sql`${t.quantity} > 0`),
  ],
);

export const productionBatches = pgTable(
  'production_batches',
  {
    id: id(),
    batchNo: varchar('batch_no', { length: 40 }).notNull(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    productItemId: uuid('product_item_id').notNull().references(() => products.itemId),
    recipeId: uuid('recipe_id').notNull().references(() => recipes.id),
    plannedQuantity: integer('planned_quantity'),
    producedQuantity: integer('produced_quantity').notNull(),
    notes: varchar('notes', { length: 255 }),
    producedById: uuid('produced_by_id').notNull().references(() => users.id),
    producedAt: timestamp('produced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('production_batches_no_uq').on(t.batchNo),
    check('production_batches_qty_ck', sql`${t.producedQuantity} > 0`),
    check('production_batches_planned_ck', sql`${t.plannedQuantity} IS NULL OR ${t.plannedQuantity} > 0`),
    index('production_batches_outlet_time_idx').on(t.outletId, t.producedAt),
  ],
);

/** Actual ingredients used by a batch (recipe-derived or overridden). */
export const productionConsumptions = pgTable(
  'production_consumptions',
  {
    id: id(),
    batchId: uuid('batch_id').notNull().references(() => productionBatches.id),
    ingredientItemId: uuid('ingredient_item_id').notNull().references(() => ingredients.itemId),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    unique('production_consumptions_uq').on(t.batchId, t.ingredientItemId),
    check('production_consumptions_qty_ck', sql`${t.quantity} > 0`),
  ],
);

/* ------------------------------------------------------------- transfers */

export const stockTransfers = pgTable(
  'stock_transfers',
  {
    id: id(),
    transferNo: varchar('transfer_no', { length: 40 }).notNull(),
    fromOutletId: uuid('from_outlet_id').notNull().references(() => outlets.id),
    toOutletId: uuid('to_outlet_id').notNull().references(() => outlets.id),
    status: transferStatus('status').notNull().default('DRAFT'),
    notes: varchar('notes', { length: 255 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    dispatchedById: uuid('dispatched_by_id').references(() => users.id),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    closedById: uuid('closed_by_id').references(() => users.id),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    closeReason: varchar('close_reason', { length: 255 }),
  },
  (t) => [
    unique('stock_transfers_no_uq').on(t.transferNo),
    check('stock_transfers_outlets_ck', sql`${t.fromOutletId} <> ${t.toOutletId}`),
    check(
      'stock_transfers_dispatch_ck',
      sql`(${t.status} IN ('REQUESTED','DRAFT','CANCELLED')) = (${t.dispatchedAt} IS NULL)`,
    ),
    index('stock_transfers_from_idx').on(t.fromOutletId, t.status),
    index('stock_transfers_to_idx').on(t.toOutletId, t.status),
  ],
);

export const stockTransferLines = pgTable(
  'stock_transfer_lines',
  {
    id: id(),
    transferId: uuid('transfer_id').notNull().references(() => stockTransfers.id),
    itemId: uuid('item_id').notNull().references(() => items.id),
    quantitySent: integer('quantity_sent').notNull(),
    quantityReceived: integer('quantity_received').notNull().default(0),
    /** Shortage accepted by the owner when closing a transfer short (transit loss). */
    quantityWrittenOff: integer('quantity_written_off').notNull().default(0),
  },
  (t) => [
    unique('stock_transfer_lines_item_uq').on(t.transferId, t.itemId),
    check('stock_transfer_lines_sent_ck', sql`${t.quantitySent} > 0`),
    check(
      'stock_transfer_lines_accounted_ck',
      sql`${t.quantityReceived} >= 0 AND ${t.quantityWrittenOff} >= 0 AND ${t.quantityReceived} + ${t.quantityWrittenOff} <= ${t.quantitySent}`,
    ),
  ],
);

/** Each receiving event; several per transfer when goods arrive in parts. */
export const stockTransferReceipts = pgTable(
  'stock_transfer_receipts',
  {
    id: id(),
    transferId: uuid('transfer_id').notNull().references(() => stockTransfers.id),
    receivedById: uuid('received_by_id').notNull().references(() => users.id),
    note: varchar('note', { length: 255 }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('stock_transfer_receipts_transfer_idx').on(t.transferId)],
);

export const stockTransferReceiptLines = pgTable(
  'stock_transfer_receipt_lines',
  {
    id: id(),
    receiptId: uuid('receipt_id').notNull().references(() => stockTransferReceipts.id),
    transferLineId: uuid('transfer_line_id').notNull().references(() => stockTransferLines.id),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    unique('stock_transfer_receipt_lines_uq').on(t.receiptId, t.transferLineId),
    check('stock_transfer_receipt_lines_qty_ck', sql`${t.quantity} > 0`),
  ],
);

/* ------------------------------------------------------------- customers */

export const customers = pgTable(
  'customers',
  {
    id: id(),
    fullName: varchar('full_name', { length: 120 }).notNull(),
    phone: varchar('phone', { length: 20 }).notNull(),
    email: varchar('email', { length: 120 }),
    address: varchar('address', { length: 255 }),
    notes: varchar('notes', { length: 255 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('customers_phone_uq').on(t.phone),
    check('customers_phone_format_ck', sql`${t.phone} ~ '^\\+?[0-9]{7,15}$'`),
    index('customers_name_idx').on(sql`lower(${t.fullName})`),
  ],
);

/* ------------------------------------------------------------- sales */

export const sales = pgTable(
  'sales',
  {
    id: id(),
    billNo: varchar('bill_no', { length: 40 }).notNull(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    customerId: uuid('customer_id').references(() => customers.id),
    status: saleStatus('status').notNull().default('COMPLETED'),
    subtotal: integer('subtotal').notNull(),
    discountTotal: integer('discount_total').notNull(),
    taxTotal: integer('tax_total').notNull(),
    grandTotal: integer('grand_total').notNull(),
    /** Client-generated idempotency key: a retried request returns the original bill. */
    clientRef: varchar('client_ref', { length: 64 }),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    voidedById: uuid('voided_by_id').references(() => users.id),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: varchar('void_reason', { length: 255 }),
  },
  (t) => [
    unique('sales_bill_no_uq').on(t.billNo),
    unique('sales_client_ref_uq').on(t.outletId, t.clientRef),
    check('sales_amounts_ck', sql`${t.subtotal} >= 0 AND ${t.discountTotal} >= 0 AND ${t.taxTotal} >= 0 AND ${t.discountTotal} <= ${t.subtotal}`),
    check('sales_grand_total_ck', sql`${t.grandTotal} = ${t.subtotal} - ${t.discountTotal} + ${t.taxTotal}`),
    check(
      'sales_void_ck',
      sql`(${t.status} = 'VOIDED') = (${t.voidedAt} IS NOT NULL AND ${t.voidedById} IS NOT NULL AND ${t.voidReason} IS NOT NULL)`,
    ),
    index('sales_outlet_time_idx').on(t.outletId, t.createdAt),
    index('sales_customer_idx').on(t.customerId),
  ],
);

export const saleItems = pgTable(
  'sale_items',
  {
    id: id(),
    saleId: uuid('sale_id').notNull().references(() => sales.id),
    productItemId: uuid('product_item_id').notNull().references(() => products.itemId),
    quantity: integer('quantity').notNull(),
    unitPrice: integer('unit_price').notNull(),
    discountAmount: integer('discount_amount').notNull().default(0),
    taxRateBp: integer('tax_rate_bp').notNull(),
    taxAmount: integer('tax_amount').notNull(),
    lineTotal: integer('line_total').notNull(),
  },
  (t) => [
    unique('sale_items_product_uq').on(t.saleId, t.productItemId),
    check('sale_items_qty_ck', sql`${t.quantity} > 0`),
    check('sale_items_price_ck', sql`${t.unitPrice} >= 0 AND ${t.taxAmount} >= 0`),
    check('sale_items_discount_ck', sql`${t.discountAmount} >= 0 AND ${t.discountAmount} <= ${t.quantity} * ${t.unitPrice}`),
    check('sale_items_total_ck', sql`${t.lineTotal} = ${t.quantity} * ${t.unitPrice} - ${t.discountAmount} + ${t.taxAmount}`),
    index('sale_items_product_idx').on(t.productItemId),
  ],
);

/* ------------------------------------------------------- custom cake orders */

export const customOrders = pgTable(
  'custom_orders',
  {
    id: id(),
    orderNo: varchar('order_no', { length: 40 }).notNull(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    pickupOutletId: uuid('pickup_outlet_id').notNull().references(() => outlets.id),
    customerId: uuid('customer_id').notNull().references(() => customers.id),
    title: varchar('title', { length: 120 }).notNull(),
    /** Flavour, weight, message on cake, design notes, image reference... */
    specifications: jsonb('specifications').notNull().default({}),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    totalAmount: integer('total_amount').notNull(),
    status: orderStatus('status').notNull().default('PLACED'),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelReason: varchar('cancel_reason', { length: 255 }),
  },
  (t) => [
    unique('custom_orders_no_uq').on(t.orderNo),
    check('custom_orders_total_ck', sql`${t.totalAmount} > 0`),
    check('custom_orders_cancel_ck', sql`(${t.status} = 'CANCELLED') = (${t.cancelledAt} IS NOT NULL AND ${t.cancelReason} IS NOT NULL)`),
    check('custom_orders_delivered_ck', sql`(${t.status} = 'DELIVERED') = (${t.deliveredAt} IS NOT NULL)`),
    index('custom_orders_due_idx').on(t.status, t.dueAt),
    index('custom_orders_customer_idx').on(t.customerId),
    index('custom_orders_pickup_idx').on(t.pickupOutletId, t.dueAt),
  ],
);

/* ------------------------------------------------------------- payments */

/**
 * Money received (amount > 0) or refunded (amount < 0), for exactly one sale or
 * one custom order. outlet_id is where the money changed hands (cash drawer).
 */
export const payments = pgTable(
  'payments',
  {
    id: id(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    saleId: uuid('sale_id').references(() => sales.id),
    customOrderId: uuid('custom_order_id').references(() => customOrders.id),
    method: paymentMethod('method').notNull(),
    amount: integer('amount').notNull(),
    reference: varchar('reference', { length: 80 }),
    receivedById: uuid('received_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    check('payments_target_ck', sql`num_nonnulls(${t.saleId}, ${t.customOrderId}) = 1`),
    check('payments_amount_ck', sql`${t.amount} <> 0`),
    index('payments_sale_idx').on(t.saleId),
    index('payments_order_idx').on(t.customOrderId),
    index('payments_outlet_time_idx').on(t.outletId, t.createdAt),
  ],
);

/* ------------------------------------------------------------- expenses */

export const expenses = pgTable(
  'expenses',
  {
    id: id(),
    outletId: uuid('outlet_id').notNull().references(() => outlets.id),
    category: expenseCategory('category').notNull(),
    amount: integer('amount').notNull(),
    description: varchar('description', { length: 255 }).notNull(),
    expenseDate: date('expense_date', { mode: 'string' }).notNull(),
    paymentMethod: paymentMethod('payment_method').notNull(),
    createdById: uuid('created_by_id').notNull().references(() => users.id),
    createdAt: createdAt(),
    voidedById: uuid('voided_by_id').references(() => users.id),
    voidedAt: timestamp('voided_at', { withTimezone: true }),
    voidReason: varchar('void_reason', { length: 255 }),
  },
  (t) => [
    check('expenses_amount_ck', sql`${t.amount} > 0`),
    check('expenses_void_ck', sql`(${t.voidedAt} IS NULL) = (${t.voidReason} IS NULL)`),
    index('expenses_outlet_date_idx').on(t.outletId, t.expenseDate),
  ],
);

/* ------------------------------------------------------------- numbering */

/** Gap-free document numbers (bills, transfers...). Incremented inside the business transaction. */
export const documentSequences = pgTable('document_sequences', {
  key: varchar('key', { length: 80 }).primaryKey(),
  nextValue: integer('next_value').notNull(),
});

/* ------------------------------------------------------------- audit */

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    actorUserId: uuid('actor_user_id').references(() => users.id),
    outletId: uuid('outlet_id').references(() => outlets.id),
    action: varchar('action', { length: 60 }).notNull(),
    entityType: varchar('entity_type', { length: 40 }).notNull(),
    entityId: varchar('entity_id', { length: 64 }),
    before: jsonb('before'),
    after: jsonb('after'),
    ipAddress: varchar('ip_address', { length: 64 }),
    createdAt: createdAt(),
  },
  (t) => [
    index('audit_logs_entity_idx').on(t.entityType, t.entityId),
    index('audit_logs_time_idx').on(t.createdAt),
    index('audit_logs_actor_idx').on(t.actorUserId, t.createdAt),
  ],
);

/* ------------------------------------------------------------- notifications */

/** In-app notifications (login alerts, approvals needed, discrepancies, low stock...). */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    userId: uuid('user_id').notNull().references(() => users.id),
    level: notificationLevel('level').notNull().default('INFO'),
    title: varchar('title', { length: 120 }).notNull(),
    body: varchar('body', { length: 500 }).notNull(),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_idx').on(t.userId, t.createdAt)],
);
