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
-- A private client is for owners, whoever may add clients, whoever sees the whole firm in full, and whoever sees in full a person
-- who is on it or has time on it. Seeing one team in full doesn't show the others' private clients, and team totals never name one.
CREATE FUNCTION app_sees_client(client uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT app_can('add') OR app_runs(app_org_id(), NULL) OR EXISTS (
    SELECT 1 FROM members m WHERE m.org_id = app_org_id() AND (m.id = app_admin_id() OR app_can_see(m.id)) AND (
      EXISTS (SELECT 1 FROM client_assignments c WHERE c.member_id = m.id AND c.client_id = client)
      OR EXISTS (
        SELECT 1 FROM assignments a JOIN projects p ON p.id = a.project_id WHERE p.client_id = client
          AND (a.member_id = m.id OR EXISTS (SELECT 1 FROM team_members r WHERE r.team_id = a.team_id AND r.member_id = m.id)))
      OR EXISTS (SELECT 1 FROM daily_rollups d JOIN projects p ON p.id = d.project_id WHERE d.member_id = m.id AND p.client_id = client)
      OR EXISTS (SELECT 1 FROM blocks b WHERE b.org_id = m.org_id AND b.member_id = m.id AND b.client_id = client AND b.project_id IS NULL AND b.kind = 'work' AND NOT b.deleted)
      OR EXISTS (
        SELECT 1 FROM timesheets t JOIN timesheet_lines l ON l.timesheet_id = t.id JOIN projects p ON p.id = l.project_id
        WHERE t.member_id = m.id AND p.client_id = client))
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_sees_client(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_sees_client(uuid) TO daylens_app;
--> statement-breakpoint
DROP POLICY own_org ON clients;
--> statement-breakpoint
CREATE POLICY own_org ON clients FOR SELECT TO daylens_app USING (org_id = app_org_id() AND CASE WHEN private THEN app_sees_client(id) ELSE true END);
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
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND app_runs(org_id, team_id) AND EXISTS (SELECT 1 FROM teams t WHERE t.id = team_id AND t.org_id = app_org_id() AND t.lead_id IS NULL));
--> statement-breakpoint
CREATE POLICY own_org_delete ON client_teams FOR DELETE TO daylens_app USING (org_id = app_org_id() AND app_can('add') AND app_runs(org_id, team_id));
