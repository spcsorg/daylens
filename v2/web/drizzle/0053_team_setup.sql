CREATE TABLE "odoo_clients" (
	"org_id" uuid NOT NULL,
	"odoo_id" integer NOT NULL,
	"name" text NOT NULL,
	"is_client" boolean NOT NULL,
	"maybe_person" boolean NOT NULL,
	"shown_as" integer NOT NULL,
	"project_name" text,
	"project_odoo_name" text,
	CONSTRAINT "odoo_clients_org_id_odoo_id_pk" PRIMARY KEY("org_id","odoo_id")
);
--> statement-breakpoint
CREATE TABLE "team_setups" (
	"member_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"done" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"added" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "odoo_clients" ADD CONSTRAINT "odoo_clients_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_setups" ADD CONSTRAINT "team_setups_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_setups" ADD CONSTRAINT "team_setups_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Whoever may add clients reads the firm's list from Odoo. Only the server's own connection fills it. The app never gets it.
ALTER TABLE odoo_clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON odoo_clients TO daylens_app;
--> statement-breakpoint
CREATE POLICY own_org ON odoo_clients FOR SELECT TO daylens_app USING (org_id = app_org_id() AND app_can('add'));
--> statement-breakpoint
-- How far someone is with their own team's setup is theirs alone.
ALTER TABLE team_setups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON team_setups TO daylens_app;
--> statement-breakpoint
CREATE POLICY own ON team_setups FOR ALL TO daylens_app
  USING (org_id = app_org_id() AND member_id = app_admin_id())
  WITH CHECK (org_id = app_org_id() AND member_id = app_admin_id());
