CREATE TABLE "odoo_connections" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"database" text NOT NULL,
	"login" text NOT NULL,
	"api_key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "odoo_lines" (
	"org_id" uuid NOT NULL,
	"timesheet_id" uuid NOT NULL,
	"date" date NOT NULL,
	"project_id" uuid NOT NULL,
	"odoo_id" integer NOT NULL,
	CONSTRAINT "odoo_lines_timesheet_id_date_project_id_pk" PRIMARY KEY("timesheet_id","date","project_id")
);
--> statement-breakpoint
ALTER TABLE "odoo_connections" ADD CONSTRAINT "odoo_connections_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_lines" ADD CONSTRAINT "odoo_lines_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "odoo_lines" ADD CONSTRAINT "odoo_lines_timesheet_id_timesheets_id_fk" FOREIGN KEY ("timesheet_id") REFERENCES "public"."timesheets"("id") ON DELETE cascade ON UPDATE no action;