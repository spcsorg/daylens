ALTER TABLE "leave" ADD COLUMN "odoo_id" integer;--> statement-breakpoint
ALTER TABLE "leave" ADD COLUMN "odoo_unsure" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "odoo_connections" ADD COLUMN "leave_sync" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "odoo_connections" ADD COLUMN "leave_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "odoo_connections" ADD COLUMN "leave_problem" text;--> statement-breakpoint
ALTER TABLE "odoo_connections" ADD COLUMN "leave_skipped" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "leave" ADD CONSTRAINT "leave_orgId_odooId_unique" UNIQUE("org_id","odoo_id");