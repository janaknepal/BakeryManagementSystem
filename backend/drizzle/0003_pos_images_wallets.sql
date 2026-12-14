ALTER TYPE "public"."payment_method" ADD VALUE IF NOT EXISTS 'ESEWA';--> statement-breakpoint
ALTER TYPE "public"."payment_method" ADD VALUE IF NOT EXISTS 'KHALTI';--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN IF NOT EXISTS "image_url" varchar(500);