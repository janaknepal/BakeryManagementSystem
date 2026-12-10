-- Replace QR / device sign-in with Employee ID (or username) + password.
-- Business data is untouched: only the QR tables and session columns are removed.
-- All existing sessions are ended (everyone signs in again with the new method).
UPDATE "sessions" SET "revoked_at" = now() WHERE "revoked_at" IS NULL;--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_terminal_id_terminals_id_fk";--> statement-breakpoint
ALTER TABLE "sessions" DROP CONSTRAINT "sessions_device_id_devices_id_fk";--> statement-breakpoint
DROP INDEX "sessions_device_idx";--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "auth_method";--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "terminal_id";--> statement-breakpoint
ALTER TABLE "sessions" DROP COLUMN "device_id";--> statement-breakpoint
DROP TABLE "login_challenges";--> statement-breakpoint
DROP TABLE "device_enrollments";--> statement-breakpoint
DROP TABLE "devices";--> statement-breakpoint
DROP TABLE "terminals";--> statement-breakpoint
DROP TYPE "public"."auth_method";--> statement-breakpoint
-- Existing accounts get sequential employee IDs: owners first, then by creation date (EMP001, EMP002, ...).
ALTER TABLE "users" ADD COLUMN "employee_id" varchar(20);--> statement-breakpoint
UPDATE "users" u SET "employee_id" = 'EMP' || lpad(n.rn::text, 3, '0')
FROM (SELECT "id", row_number() OVER (ORDER BY ("role" = 'OWNER') DESC, "created_at", "username") AS rn FROM "users") n
WHERE u."id" = n."id";--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "employee_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employee_id_uq" UNIQUE("employee_id");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_employee_id_format_ck" CHECK ("users"."employee_id" ~ '^[A-Z0-9-]{3,20}$');
