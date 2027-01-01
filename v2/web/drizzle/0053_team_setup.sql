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
-- Whoever may add clients reads the firm's list from Odoo, and Daylens support doesn't. Only the server's own connection fills it. The app never gets it.
ALTER TABLE odoo_clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON odoo_clients TO daylens_app;
--> statement-breakpoint
CREATE POLICY own_org ON odoo_clients FOR SELECT TO daylens_app USING (
  org_id = app_org_id() AND app_can('add') AND NOT EXISTS (SELECT 1 FROM members WHERE id = app_admin_id() AND support)
);
--> statement-breakpoint
-- How far someone is with their own team's setup is theirs alone.
ALTER TABLE team_setups ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON team_setups TO daylens_app;
--> statement-breakpoint
CREATE POLICY own ON team_setups FOR ALL TO daylens_app
  USING (org_id = app_org_id() AND member_id = app_admin_id())
  WITH CHECK (org_id = app_org_id() AND member_id = app_admin_id());
--> statement-breakpoint
-- Whether anyone has time or a task on a client, even someone this director can't see. It says yes or no, and nothing about whose.
CREATE FUNCTION app_client_used(client uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT app_can('add') AND (
    EXISTS (SELECT 1 FROM blocks b WHERE b.org_id = app_org_id() AND b.client_id = client AND NOT b.deleted)
    OR EXISTS (
      SELECT 1 FROM projects p WHERE p.org_id = app_org_id() AND p.client_id = client AND (
        EXISTS (SELECT 1 FROM blocks b WHERE b.project_id = p.id AND NOT b.deleted)
        OR EXISTS (SELECT 1 FROM daily_rollups r WHERE r.project_id = p.id)
        OR EXISTS (SELECT 1 FROM timesheet_lines l WHERE l.project_id = p.id)
        OR EXISTS (SELECT 1 FROM project_tasks k WHERE k.project_id = p.id)
      )
    )
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_client_used(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_client_used(uuid) TO daylens_app;
