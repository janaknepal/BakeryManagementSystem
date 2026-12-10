-- Integrity rules that the database itself enforces, so that no application bug
-- (or manual SQL session) can silently delete or rewrite financial and stock history.
-- Note: TRUNCATE does not fire these row-level triggers; only DB administrators can truncate.

CREATE OR REPLACE FUNCTION bms_forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'BMS_IMMUTABLE: % on % is not allowed', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'P0001';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

-- Append-only tables: no UPDATE, no DELETE.
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER stock_adjustments_append_only BEFORE UPDATE OR DELETE ON stock_adjustments
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER sale_items_append_only BEFORE UPDATE OR DELETE ON sale_items
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER production_batches_append_only BEFORE UPDATE OR DELETE ON production_batches
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER production_consumptions_append_only BEFORE UPDATE OR DELETE ON production_consumptions
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER purchases_append_only BEFORE UPDATE OR DELETE ON purchases
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER purchase_lines_append_only BEFORE UPDATE OR DELETE ON purchase_lines
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER transfer_receipts_append_only BEFORE UPDATE OR DELETE ON stock_transfer_receipts
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER transfer_receipt_lines_append_only BEFORE UPDATE OR DELETE ON stock_transfer_receipt_lines
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint

-- Records that change state but are never deleted.
CREATE TRIGGER sales_no_delete BEFORE DELETE ON sales
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER custom_orders_no_delete BEFORE DELETE ON custom_orders
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER expenses_no_delete BEFORE DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfers_no_delete BEFORE DELETE ON stock_transfers
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint
CREATE TRIGGER stock_transfer_lines_no_delete BEFORE DELETE ON stock_transfer_lines
  FOR EACH ROW EXECUTE FUNCTION bms_forbid_change();
--> statement-breakpoint

-- A completed sale may only change by being voided; a voided sale is frozen.
CREATE OR REPLACE FUNCTION bms_sales_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'VOIDED' THEN
    RAISE EXCEPTION 'BMS_IMMUTABLE: voided sale % cannot be changed', OLD.bill_no USING ERRCODE = 'P0001';
  END IF;
  IF NEW.status <> 'VOIDED'
     OR NEW.outlet_id <> OLD.outlet_id
     OR NEW.bill_no <> OLD.bill_no
     OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
     OR NEW.subtotal <> OLD.subtotal
     OR NEW.discount_total <> OLD.discount_total
     OR NEW.tax_total <> OLD.tax_total
     OR NEW.grand_total <> OLD.grand_total
     OR NEW.client_ref IS DISTINCT FROM OLD.client_ref
     OR NEW.created_by_id <> OLD.created_by_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'BMS_IMMUTABLE: completed sale % can only be voided', OLD.bill_no USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER sales_guard_update BEFORE UPDATE ON sales
  FOR EACH ROW EXECUTE FUNCTION bms_sales_guard();
--> statement-breakpoint

-- Expense amounts are fixed once recorded; only voiding is allowed.
CREATE OR REPLACE FUNCTION bms_expenses_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.voided_at IS NOT NULL
     OR NEW.amount <> OLD.amount
     OR NEW.outlet_id <> OLD.outlet_id
     OR NEW.category <> OLD.category
     OR NEW.expense_date <> OLD.expense_date
     OR NEW.created_by_id <> OLD.created_by_id THEN
    RAISE EXCEPTION 'BMS_IMMUTABLE: expense can only be voided' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER expenses_guard_update BEFORE UPDATE ON expenses
  FOR EACH ROW EXECUTE FUNCTION bms_expenses_guard();
--> statement-breakpoint

-- Transfer line quantities sent are fixed after dispatch.
CREATE OR REPLACE FUNCTION bms_transfer_lines_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.quantity_sent <> OLD.quantity_sent OR NEW.item_id <> OLD.item_id OR NEW.transfer_id <> OLD.transfer_id THEN
    RAISE EXCEPTION 'BMS_IMMUTABLE: transfer line item and quantity sent cannot change' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.quantity_received < OLD.quantity_received OR NEW.quantity_written_off < OLD.quantity_written_off THEN
    RAISE EXCEPTION 'BMS_IMMUTABLE: received / written-off quantities can only increase' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER stock_transfer_lines_guard_update BEFORE UPDATE ON stock_transfer_lines
  FOR EACH ROW EXECUTE FUNCTION bms_transfer_lines_guard();
