CREATE TABLE "client_teams" (
	"org_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	CONSTRAINT "client_teams_org_id_client_id_team_id_pk" PRIMARY KEY("org_id","client_id","team_id")
);
--> statement-breakpoint
ALTER TABLE "clients" ADD COLUMN "private" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "client_teams" ADD CONSTRAINT "client_teams_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_teams" ADD CONSTRAINT "client_teams_org_id_client_id_clients_org_id_id_fk" FOREIGN KEY ("org_id","client_id") REFERENCES "public"."clients"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_teams" ADD CONSTRAINT "client_teams_org_id_team_id_teams_org_id_id_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "public"."teams"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- A private client is for owners, whoever may add clients, and whoever sees some team's people in full. Team totals never name it.
CREATE FUNCTION app_sees_private() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT app_can('add') OR EXISTS (
    SELECT 1 FROM members a JOIN access_grants g ON g.org_id = a.org_id AND g.member_id = a.id
    WHERE a.id = app_admin_id() AND a.status = 'active' AND a.role = 'admin' AND g.level = 'everything'
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sees_private() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_sees_private() TO daylens_app;
--> statement-breakpoint
DROP POLICY own_org ON clients;
--> statement-breakpoint
CREATE POLICY own_org ON clients FOR SELECT TO daylens_app USING (org_id = app_org_id() AND (NOT private OR app_sees_private()));
--> statement-breakpoint
-- Reads through the policy above, so a hidden client takes its projects and teams with it.
DROP POLICY own_org ON projects;
--> statement-breakpoint
CREATE POLICY own_org ON projects FOR SELECT TO daylens_app USING (org_id = app_org_id() AND client_id IN (SELECT id FROM clients));
--> statement-breakpoint
ALTER TABLE client_teams ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON client_teams TO daylens_app;
--> statement-breakpoint
CREATE POLICY own_org ON client_teams FOR SELECT TO daylens_app USING (org_id = app_org_id() AND client_id IN (SELECT id FROM clients));
--> statement-breakpoint
CREATE POLICY own_org_insert ON client_teams FOR INSERT TO daylens_app
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND EXISTS (SELECT 1 FROM teams t WHERE t.id = team_id AND t.org_id = app_org_id() AND t.lead_id IS NULL));
--> statement-breakpoint
CREATE POLICY own_org_delete ON client_teams FOR DELETE TO daylens_app USING (org_id = app_org_id() AND app_can('add'));
