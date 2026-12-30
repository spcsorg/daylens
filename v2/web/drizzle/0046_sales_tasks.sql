ALTER TABLE "odoo_lines" ADD COLUMN "task_key" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "odoo_lines" DROP CONSTRAINT "odoo_lines_timesheet_id_date_project_id_pk";--> statement-breakpoint
ALTER TABLE "odoo_lines" ADD CONSTRAINT "odoo_lines_timesheet_id_date_project_id_task_key_pk" PRIMARY KEY("timesheet_id","date","project_id","task_key");--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "odoo_partner_id" integer;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD COLUMN "odoo_id" integer;
