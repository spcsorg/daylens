-- An owner names their firm and its teams while setting it up, through the existing owner_update policy on orgs.
GRANT UPDATE (name, short_name) ON orgs TO daylens_app;--> statement-breakpoint
-- Removing a team also removes who is in it, who sees it, which clients are under it and its place on projects. So only an empty one can go,
-- and never the only one on an open project.
CREATE FUNCTION app_team_in_use(team uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT EXISTS (SELECT 1 FROM team_members WHERE team_id = team)
      OR EXISTS (SELECT 1 FROM access_grants WHERE team_id = team)
      OR EXISTS (SELECT 1 FROM teams WHERE department_id = team)
      OR EXISTS (SELECT 1 FROM client_teams ct JOIN clients c ON c.id = ct.client_id WHERE ct.team_id = team AND c.archived_at IS NULL)
      OR EXISTS (
        SELECT 1 FROM assignments a JOIN projects p ON p.id = a.project_id JOIN clients c ON c.id = p.client_id
        WHERE a.team_id = team AND p.archived_at IS NULL AND c.archived_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM assignments o WHERE o.project_id = a.project_id AND o.team_id IS DISTINCT FROM team))
  $$;--> statement-breakpoint
GRANT UPDATE (name), DELETE ON teams TO daylens_app;--> statement-breakpoint
CREATE POLICY owner_update ON teams FOR UPDATE TO daylens_app
  USING (org_id = app_org_id() AND app_is_owner() AND lead_id IS NULL)
  WITH CHECK (org_id = app_org_id() AND app_is_owner() AND lead_id IS NULL AND length(btrim(name)) BETWEEN 1 AND 120);--> statement-breakpoint
CREATE POLICY owner_delete ON teams FOR DELETE TO daylens_app
  USING (org_id = app_org_id() AND app_is_owner() AND lead_id IS NULL AND NOT app_team_in_use(id));
