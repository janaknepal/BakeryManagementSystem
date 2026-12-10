CREATE TYPE "public"."adjustment_reason" AS ENUM('OPENING_BALANCE', 'COUNT_CORRECTION', 'DAMAGED', 'EXPIRED', 'THEFT_LOSS', 'SAMPLE', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."auth_method" AS ENUM('PASSWORD', 'QR');--> statement-breakpoint
CREATE TYPE "public"."base_unit" AS ENUM('PCS', 'GRAM', 'ML');--> statement-breakpoint
CREATE TYPE "public"."expense_category" AS ENUM('RENT', 'UTILITIES', 'SALARY', 'TRANSPORT', 'MAINTENANCE', 'PACKAGING', 'MARKETING', 'OTHER');--> statement-breakpoint
CREATE TYPE "public"."item_type" AS ENUM('PRODUCT', 'INGREDIENT');--> statement-breakpoint
CREATE TYPE "public"."notification_level" AS ENUM('INFO', 'WARNING', 'CRITICAL');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('PLACED', 'IN_PRODUCTION', 'READY', 'DELIVERED', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."outlet_type" AS ENUM('MAIN', 'SECONDARY');--> statement-breakpoint
CREATE TYPE "public"."payment_method" AS ENUM('CASH', 'CARD', 'WALLET', 'BANK_TRANSFER');--> statement-breakpoint
CREATE TYPE "public"."sale_status" AS ENUM('COMPLETED', 'VOIDED');--> statement-breakpoint
CREATE TYPE "public"."stock_movement_type" AS ENUM('PURCHASE', 'PRODUCTION_IN', 'PRODUCTION_OUT', 'SALE', 'SALE_VOID', 'TRANSFER_OUT', 'TRANSFER_IN', 'ADJUSTMENT');--> statement-breakpoint
CREATE TYPE "public"."transfer_status" AS ENUM('REQUESTED', 'DRAFT', 'DISPATCHED', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CLOSED_SHORT', 'CANCELLED');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('OWNER', 'CASHIER');--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_logs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_user_id" uuid,
	"outlet_id" uuid,
	"action" varchar(60) NOT NULL,
	"entity_type" varchar(40) NOT NULL,
	"entity_id" varchar(64),
	"before" jsonb,
	"after" jsonb,
	"ip_address" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(80) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "custom_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_no" varchar(40) NOT NULL,
	"outlet_id" uuid NOT NULL,
	"pickup_outlet_id" uuid NOT NULL,
	"customer_id" uuid NOT NULL,
	"title" varchar(120) NOT NULL,
	"specifications" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"total_amount" integer NOT NULL,
	"status" "order_status" DEFAULT 'PLACED' NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" varchar(255),
	CONSTRAINT "custom_orders_no_uq" UNIQUE("order_no"),
	CONSTRAINT "custom_orders_total_ck" CHECK ("custom_orders"."total_amount" > 0),
	CONSTRAINT "custom_orders_cancel_ck" CHECK (("custom_orders"."status" = 'CANCELLED') = ("custom_orders"."cancelled_at" IS NOT NULL AND "custom_orders"."cancel_reason" IS NOT NULL)),
	CONSTRAINT "custom_orders_delivered_ck" CHECK (("custom_orders"."status" = 'DELIVERED') = ("custom_orders"."delivered_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"full_name" varchar(120) NOT NULL,
	"phone" varchar(20) NOT NULL,
	"email" varchar(120),
	"address" varchar(255),
	"notes" varchar(255),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_phone_uq" UNIQUE("phone"),
	CONSTRAINT "customers_phone_format_ck" CHECK ("customers"."phone" ~ '^\+?[0-9]{7,15}$')
);
--> statement-breakpoint
CREATE TABLE "device_enrollments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"device_id" uuid,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_enrollments_token_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"label" varchar(80) NOT NULL,
	"public_key_pem" text NOT NULL,
	"pin_hash" text NOT NULL,
	"failed_pin_count" integer DEFAULT 0 NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "document_sequences" (
	"key" varchar(80) PRIMARY KEY NOT NULL,
	"next_value" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expenses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"category" "expense_category" NOT NULL,
	"amount" integer NOT NULL,
	"description" varchar(255) NOT NULL,
	"expense_date" date NOT NULL,
	"payment_method" "payment_method" NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_by_id" uuid,
	"voided_at" timestamp with time zone,
	"void_reason" varchar(255),
	CONSTRAINT "expenses_amount_ck" CHECK ("expenses"."amount" > 0),
	CONSTRAINT "expenses_void_ck" CHECK (("expenses"."voided_at" IS NULL) = ("expenses"."void_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "ingredients" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"item_type" "item_type" DEFAULT 'INGREDIENT' NOT NULL,
	"reorder_level" integer DEFAULT 0 NOT NULL,
	"is_perishable" boolean DEFAULT false NOT NULL,
	CONSTRAINT "ingredients_item_type_ck" CHECK ("ingredients"."item_type" = 'INGREDIENT'),
	CONSTRAINT "ingredients_reorder_ck" CHECK ("ingredients"."reorder_level" >= 0)
);
--> statement-breakpoint
CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "item_type" NOT NULL,
	"sku" varchar(40) NOT NULL,
	"name" varchar(120) NOT NULL,
	"base_unit" "base_unit" NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_sku_uq" UNIQUE("sku"),
	CONSTRAINT "items_id_type_uq" UNIQUE("id","type")
);
--> statement-breakpoint
CREATE TABLE "login_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"terminal_id" uuid NOT NULL,
	"nonce" varchar(64) NOT NULL,
	"poll_token_hash" varchar(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_user_id" uuid,
	"approved_device_id" uuid,
	"approved_at" timestamp with time zone,
	"consumed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_challenges_nonce_uq" UNIQUE("nonce"),
	CONSTRAINT "login_challenges_consumed_ck" CHECK ("login_challenges"."consumed_at" IS NULL OR "login_challenges"."approved_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"level" "notification_level" DEFAULT 'INFO' NOT NULL,
	"title" varchar(120) NOT NULL,
	"body" varchar(500) NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outlets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(16) NOT NULL,
	"name" varchar(120) NOT NULL,
	"type" "outlet_type" NOT NULL,
	"address" varchar(255),
	"phone" varchar(32),
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outlets_code_uq" UNIQUE("code"),
	CONSTRAINT "outlets_code_format_ck" CHECK ("outlets"."code" ~ '^[A-Z0-9]{2,16}$')
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"sale_id" uuid,
	"custom_order_id" uuid,
	"method" "payment_method" NOT NULL,
	"amount" integer NOT NULL,
	"reference" varchar(80),
	"received_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_target_ck" CHECK (num_nonnulls("payments"."sale_id", "payments"."custom_order_id") = 1),
	CONSTRAINT "payments_amount_ck" CHECK ("payments"."amount" <> 0)
);
--> statement-breakpoint
CREATE TABLE "production_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_no" varchar(40) NOT NULL,
	"outlet_id" uuid NOT NULL,
	"product_item_id" uuid NOT NULL,
	"recipe_id" uuid NOT NULL,
	"planned_quantity" integer,
	"produced_quantity" integer NOT NULL,
	"notes" varchar(255),
	"produced_by_id" uuid NOT NULL,
	"produced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "production_batches_no_uq" UNIQUE("batch_no"),
	CONSTRAINT "production_batches_qty_ck" CHECK ("production_batches"."produced_quantity" > 0),
	CONSTRAINT "production_batches_planned_ck" CHECK ("production_batches"."planned_quantity" IS NULL OR "production_batches"."planned_quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "production_consumptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"ingredient_item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "production_consumptions_uq" UNIQUE("batch_id","ingredient_item_id"),
	CONSTRAINT "production_consumptions_qty_ck" CHECK ("production_consumptions"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "products" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"item_type" "item_type" DEFAULT 'PRODUCT' NOT NULL,
	"category_id" uuid NOT NULL,
	"selling_price" integer NOT NULL,
	"tax_rate_bp" integer DEFAULT 0 NOT NULL,
	"barcode" varchar(64),
	"shelf_life_hours" integer,
	CONSTRAINT "products_barcode_uq" UNIQUE("barcode"),
	CONSTRAINT "products_item_type_ck" CHECK ("products"."item_type" = 'PRODUCT'),
	CONSTRAINT "products_price_ck" CHECK ("products"."selling_price" >= 0),
	CONSTRAINT "products_tax_rate_ck" CHECK ("products"."tax_rate_bp" BETWEEN 0 AND 10000),
	CONSTRAINT "products_shelf_life_ck" CHECK ("products"."shelf_life_hours" IS NULL OR "products"."shelf_life_hours" > 0)
);
--> statement-breakpoint
CREATE TABLE "purchase_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purchase_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"line_cost" integer NOT NULL,
	CONSTRAINT "purchase_lines_item_uq" UNIQUE("purchase_id","item_id"),
	CONSTRAINT "purchase_lines_qty_ck" CHECK ("purchase_lines"."quantity" > 0),
	CONSTRAINT "purchase_lines_cost_ck" CHECK ("purchase_lines"."line_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"purchase_no" varchar(40) NOT NULL,
	"outlet_id" uuid NOT NULL,
	"supplier_name" varchar(120) NOT NULL,
	"invoice_ref" varchar(60),
	"total_cost" integer NOT NULL,
	"notes" varchar(255),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "purchases_no_uq" UNIQUE("purchase_no"),
	CONSTRAINT "purchases_total_ck" CHECK ("purchases"."total_cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "recipe_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"recipe_id" uuid NOT NULL,
	"ingredient_item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "recipe_lines_ingredient_uq" UNIQUE("recipe_id","ingredient_item_id"),
	CONSTRAINT "recipe_lines_qty_ck" CHECK ("recipe_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_item_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"yield_quantity" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"notes" varchar(255),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipes_product_version_uq" UNIQUE("product_item_id","version"),
	CONSTRAINT "recipes_yield_ck" CHECK ("recipes"."yield_quantity" > 0),
	CONSTRAINT "recipes_version_ck" CHECK ("recipes"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "sale_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sale_id" uuid NOT NULL,
	"product_item_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price" integer NOT NULL,
	"discount_amount" integer DEFAULT 0 NOT NULL,
	"tax_rate_bp" integer NOT NULL,
	"tax_amount" integer NOT NULL,
	"line_total" integer NOT NULL,
	CONSTRAINT "sale_items_product_uq" UNIQUE("sale_id","product_item_id"),
	CONSTRAINT "sale_items_qty_ck" CHECK ("sale_items"."quantity" > 0),
	CONSTRAINT "sale_items_price_ck" CHECK ("sale_items"."unit_price" >= 0 AND "sale_items"."tax_amount" >= 0),
	CONSTRAINT "sale_items_discount_ck" CHECK ("sale_items"."discount_amount" >= 0 AND "sale_items"."discount_amount" <= "sale_items"."quantity" * "sale_items"."unit_price"),
	CONSTRAINT "sale_items_total_ck" CHECK ("sale_items"."line_total" = "sale_items"."quantity" * "sale_items"."unit_price" - "sale_items"."discount_amount" + "sale_items"."tax_amount")
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bill_no" varchar(40) NOT NULL,
	"outlet_id" uuid NOT NULL,
	"customer_id" uuid,
	"status" "sale_status" DEFAULT 'COMPLETED' NOT NULL,
	"subtotal" integer NOT NULL,
	"discount_total" integer NOT NULL,
	"tax_total" integer NOT NULL,
	"grand_total" integer NOT NULL,
	"client_ref" varchar(64),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_by_id" uuid,
	"voided_at" timestamp with time zone,
	"void_reason" varchar(255),
	CONSTRAINT "sales_bill_no_uq" UNIQUE("bill_no"),
	CONSTRAINT "sales_client_ref_uq" UNIQUE("outlet_id","client_ref"),
	CONSTRAINT "sales_amounts_ck" CHECK ("sales"."subtotal" >= 0 AND "sales"."discount_total" >= 0 AND "sales"."tax_total" >= 0 AND "sales"."discount_total" <= "sales"."subtotal"),
	CONSTRAINT "sales_grand_total_ck" CHECK ("sales"."grand_total" = "sales"."subtotal" - "sales"."discount_total" + "sales"."tax_total"),
	CONSTRAINT "sales_void_ck" CHECK (("sales"."status" = 'VOIDED') = ("sales"."voided_at" IS NOT NULL AND "sales"."voided_by_id" IS NOT NULL AND "sales"."void_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" varchar(64) NOT NULL,
	"auth_method" "auth_method" NOT NULL,
	"outlet_id" uuid,
	"terminal_id" uuid,
	"device_id" uuid,
	"ip_address" varchar(64),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "sessions_token_hash_uq" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "stock_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity_delta" integer NOT NULL,
	"reason" "adjustment_reason" NOT NULL,
	"note" varchar(255),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_adjustments_delta_ck" CHECK ("stock_adjustments"."quantity_delta" <> 0)
);
--> statement-breakpoint
CREATE TABLE "stock_balances" (
	"outlet_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_balances_pk" PRIMARY KEY("outlet_id","item_id"),
	CONSTRAINT "stock_balances_non_negative_ck" CHECK ("stock_balances"."quantity" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stock_movements_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"outlet_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"movement_type" "stock_movement_type" NOT NULL,
	"quantity_delta" integer NOT NULL,
	"balance_after" integer NOT NULL,
	"reference_type" varchar(40) NOT NULL,
	"reference_id" uuid NOT NULL,
	"note" varchar(255),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_delta_ck" CHECK ("stock_movements"."quantity_delta" <> 0),
	CONSTRAINT "stock_movements_balance_ck" CHECK ("stock_movements"."balance_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"quantity_sent" integer NOT NULL,
	"quantity_received" integer DEFAULT 0 NOT NULL,
	"quantity_written_off" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "stock_transfer_lines_item_uq" UNIQUE("transfer_id","item_id"),
	CONSTRAINT "stock_transfer_lines_sent_ck" CHECK ("stock_transfer_lines"."quantity_sent" > 0),
	CONSTRAINT "stock_transfer_lines_accounted_ck" CHECK ("stock_transfer_lines"."quantity_received" >= 0 AND "stock_transfer_lines"."quantity_written_off" >= 0 AND "stock_transfer_lines"."quantity_received" + "stock_transfer_lines"."quantity_written_off" <= "stock_transfer_lines"."quantity_sent")
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_receipt_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"receipt_id" uuid NOT NULL,
	"transfer_line_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	CONSTRAINT "stock_transfer_receipt_lines_uq" UNIQUE("receipt_id","transfer_line_id"),
	CONSTRAINT "stock_transfer_receipt_lines_qty_ck" CHECK ("stock_transfer_receipt_lines"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_transfer_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_id" uuid NOT NULL,
	"received_by_id" uuid NOT NULL,
	"note" varchar(255),
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"transfer_no" varchar(40) NOT NULL,
	"from_outlet_id" uuid NOT NULL,
	"to_outlet_id" uuid NOT NULL,
	"status" "transfer_status" DEFAULT 'DRAFT' NOT NULL,
	"notes" varchar(255),
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_by_id" uuid,
	"dispatched_at" timestamp with time zone,
	"closed_by_id" uuid,
	"closed_at" timestamp with time zone,
	"close_reason" varchar(255),
	CONSTRAINT "stock_transfers_no_uq" UNIQUE("transfer_no"),
	CONSTRAINT "stock_transfers_outlets_ck" CHECK ("stock_transfers"."from_outlet_id" <> "stock_transfers"."to_outlet_id"),
	CONSTRAINT "stock_transfers_dispatch_ck" CHECK (("stock_transfers"."status" IN ('REQUESTED','DRAFT','CANCELLED')) = ("stock_transfers"."dispatched_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "terminals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"outlet_id" uuid NOT NULL,
	"name" varchar(80) NOT NULL,
	"key_hash" varchar(64) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "terminals_key_hash_uq" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "user_outlets" (
	"user_id" uuid NOT NULL,
	"outlet_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_outlets_pk" PRIMARY KEY("user_id","outlet_id")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"username" varchar(50) NOT NULL,
	"full_name" varchar(120) NOT NULL,
	"role" "user_role" NOT NULL,
	"password_hash" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"failed_login_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_username_uq" UNIQUE("username"),
	CONSTRAINT "users_username_lower_ck" CHECK ("users"."username" = lower("users"."username")),
	CONSTRAINT "users_owner_password_ck" CHECK ("users"."role" <> 'OWNER' OR "users"."password_hash" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_orders" ADD CONSTRAINT "custom_orders_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_orders" ADD CONSTRAINT "custom_orders_pickup_outlet_id_outlets_id_fk" FOREIGN KEY ("pickup_outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_orders" ADD CONSTRAINT "custom_orders_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "custom_orders" ADD CONSTRAINT "custom_orders_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_enrollments" ADD CONSTRAINT "device_enrollments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_enrollments" ADD CONSTRAINT "device_enrollments_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_enrollments" ADD CONSTRAINT "device_enrollments_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "expenses_voided_by_id_users_id_fk" FOREIGN KEY ("voided_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_item_fk" FOREIGN KEY ("item_id","item_type") REFERENCES "public"."items"("id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_challenges" ADD CONSTRAINT "login_challenges_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_challenges" ADD CONSTRAINT "login_challenges_approved_user_id_users_id_fk" FOREIGN KEY ("approved_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_challenges" ADD CONSTRAINT "login_challenges_approved_device_id_devices_id_fk" FOREIGN KEY ("approved_device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_custom_order_id_custom_orders_id_fk" FOREIGN KEY ("custom_order_id") REFERENCES "public"."custom_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_received_by_id_users_id_fk" FOREIGN KEY ("received_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_product_item_id_products_item_id_fk" FOREIGN KEY ("product_item_id") REFERENCES "public"."products"("item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_batches" ADD CONSTRAINT "production_batches_produced_by_id_users_id_fk" FOREIGN KEY ("produced_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_consumptions" ADD CONSTRAINT "production_consumptions_batch_id_production_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."production_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_consumptions" ADD CONSTRAINT "production_consumptions_ingredient_item_id_ingredients_item_id_fk" FOREIGN KEY ("ingredient_item_id") REFERENCES "public"."ingredients"("item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_item_fk" FOREIGN KEY ("item_id","item_type") REFERENCES "public"."items"("id","type") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."purchases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_lines" ADD CONSTRAINT "purchase_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_lines" ADD CONSTRAINT "recipe_lines_ingredient_item_id_ingredients_item_id_fk" FOREIGN KEY ("ingredient_item_id") REFERENCES "public"."ingredients"("item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_product_item_id_products_item_id_fk" FOREIGN KEY ("product_item_id") REFERENCES "public"."products"("item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_items" ADD CONSTRAINT "sale_items_product_item_id_products_item_id_fk" FOREIGN KEY ("product_item_id") REFERENCES "public"."products"("item_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_voided_by_id_users_id_fk" FOREIGN KEY ("voided_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_terminal_id_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_adjustments" ADD CONSTRAINT "stock_adjustments_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_balances" ADD CONSTRAINT "stock_balances_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_transfer_id_stock_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."stock_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_lines" ADD CONSTRAINT "stock_transfer_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_receipt_lines" ADD CONSTRAINT "stock_transfer_receipt_lines_receipt_id_stock_transfer_receipts_id_fk" FOREIGN KEY ("receipt_id") REFERENCES "public"."stock_transfer_receipts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_receipt_lines" ADD CONSTRAINT "stock_transfer_receipt_lines_transfer_line_id_stock_transfer_lines_id_fk" FOREIGN KEY ("transfer_line_id") REFERENCES "public"."stock_transfer_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_receipts" ADD CONSTRAINT "stock_transfer_receipts_transfer_id_stock_transfers_id_fk" FOREIGN KEY ("transfer_id") REFERENCES "public"."stock_transfers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfer_receipts" ADD CONSTRAINT "stock_transfer_receipts_received_by_id_users_id_fk" FOREIGN KEY ("received_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_outlet_id_outlets_id_fk" FOREIGN KEY ("from_outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_outlet_id_outlets_id_fk" FOREIGN KEY ("to_outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_dispatched_by_id_users_id_fk" FOREIGN KEY ("dispatched_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_closed_by_id_users_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terminals" ADD CONSTRAINT "terminals_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_outlets" ADD CONSTRAINT "user_outlets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_outlets" ADD CONSTRAINT "user_outlets_outlet_id_outlets_id_fk" FOREIGN KEY ("outlet_id") REFERENCES "public"."outlets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "audit_logs_time_idx" ON "audit_logs" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_logs_actor_idx" ON "audit_logs" USING btree ("actor_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_name_uq" ON "categories" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "custom_orders_due_idx" ON "custom_orders" USING btree ("status","due_at");--> statement-breakpoint
CREATE INDEX "custom_orders_customer_idx" ON "custom_orders" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "custom_orders_pickup_idx" ON "custom_orders" USING btree ("pickup_outlet_id","due_at");--> statement-breakpoint
CREATE INDEX "customers_name_idx" ON "customers" USING btree (lower("full_name"));--> statement-breakpoint
CREATE INDEX "devices_user_idx" ON "devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "expenses_outlet_date_idx" ON "expenses" USING btree ("outlet_id","expense_date");--> statement-breakpoint
CREATE UNIQUE INDEX "items_type_name_uq" ON "items" USING btree ("type",lower("name"));--> statement-breakpoint
CREATE INDEX "login_challenges_terminal_idx" ON "login_challenges" USING btree ("terminal_id","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_idx" ON "notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "payments_sale_idx" ON "payments" USING btree ("sale_id");--> statement-breakpoint
CREATE INDEX "payments_order_idx" ON "payments" USING btree ("custom_order_id");--> statement-breakpoint
CREATE INDEX "payments_outlet_time_idx" ON "payments" USING btree ("outlet_id","created_at");--> statement-breakpoint
CREATE INDEX "production_batches_outlet_time_idx" ON "production_batches" USING btree ("outlet_id","produced_at");--> statement-breakpoint
CREATE INDEX "products_category_idx" ON "products" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "purchases_outlet_time_idx" ON "purchases" USING btree ("outlet_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "recipes_one_active_per_product_uq" ON "recipes" USING btree ("product_item_id") WHERE "recipes"."is_active";--> statement-breakpoint
CREATE INDEX "sale_items_product_idx" ON "sale_items" USING btree ("product_item_id");--> statement-breakpoint
CREATE INDEX "sales_outlet_time_idx" ON "sales" USING btree ("outlet_id","created_at");--> statement-breakpoint
CREATE INDEX "sales_customer_idx" ON "sales" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "sessions_user_idx" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_device_idx" ON "sessions" USING btree ("device_id");--> statement-breakpoint
CREATE INDEX "stock_adjustments_outlet_time_idx" ON "stock_adjustments" USING btree ("outlet_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_balances_item_idx" ON "stock_balances" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "stock_movements_outlet_item_time_idx" ON "stock_movements" USING btree ("outlet_id","item_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_outlet_time_idx" ON "stock_movements" USING btree ("outlet_id","created_at");--> statement-breakpoint
CREATE INDEX "stock_movements_reference_idx" ON "stock_movements" USING btree ("reference_type","reference_id");--> statement-breakpoint
CREATE INDEX "stock_transfer_receipts_transfer_idx" ON "stock_transfer_receipts" USING btree ("transfer_id");--> statement-breakpoint
CREATE INDEX "stock_transfers_from_idx" ON "stock_transfers" USING btree ("from_outlet_id","status");--> statement-breakpoint
CREATE INDEX "stock_transfers_to_idx" ON "stock_transfers" USING btree ("to_outlet_id","status");--> statement-breakpoint
CREATE INDEX "terminals_outlet_idx" ON "terminals" USING btree ("outlet_id");--> statement-breakpoint
CREATE INDEX "user_outlets_outlet_idx" ON "user_outlets" USING btree ("outlet_id");