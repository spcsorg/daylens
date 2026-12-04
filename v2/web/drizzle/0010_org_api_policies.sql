-- The desktop app's org API. Its calls run as daylens_app with app.member_id set for the transaction (asMember in lib/db/client.ts),
-- never app.admin_id, so a person who is also an admin gets only these policies from their computer.
-- A member reads their own row, their org, their teams and assignments, and the projects they can log time to:
-- internal (non-billable) ones and any assigned to them or one of their teams. They write only their own devices, blocks,
-- rollups and timesheets, and a timesheet's lines only while it's a draft. A deactivated member reads and writes nothing.
-- connect_codes is reached only by the table owner, before anyone is known.
CREATE FUNCTION app_member_id() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.member_id', true), '')::uuid $$;
--> statement-breakpoint
CREATE FUNCTION app_member_org_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT org_id FROM members WHERE id = app_member_id() AND status = 'active' $$;
--> statement-breakpoint
CREATE FUNCTION app_member_can_use(project uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = project AND p.org_id = app_member_org_id() AND (
        NOT p.billable
        OR EXISTS (
          SELECT 1 FROM assignments a
          WHERE a.project_id = p.id
            AND (a.member_id = app_member_id() OR a.team_id IN (SELECT tm.team_id FROM team_members tm WHERE tm.member_id = app_member_id()))
        )
      )
    )
  $$;
--> statement-breakpoint
ALTER TABLE connect_codes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY member_self ON members FOR SELECT TO daylens_app USING (id = app_member_id());
--> statement-breakpoint
CREATE POLICY member_org ON orgs FOR SELECT TO daylens_app USING (id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_self ON team_members FOR SELECT TO daylens_app USING (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_own ON assignments FOR SELECT TO daylens_app
  USING (org_id = app_member_org_id()
    AND (member_id = app_member_id() OR team_id IN (SELECT tm.team_id FROM team_members tm WHERE tm.member_id = app_member_id())));
--> statement-breakpoint
CREATE POLICY member_usable ON projects FOR SELECT TO daylens_app USING (app_member_can_use(id));
--> statement-breakpoint
CREATE POLICY member_usable ON clients FOR SELECT TO daylens_app
  USING (org_id = app_member_org_id() AND EXISTS (SELECT 1 FROM projects p WHERE p.client_id = clients.id AND app_member_can_use(p.id)));
--> statement-breakpoint
GRANT INSERT ON devices TO daylens_app;
--> statement-breakpoint
GRANT UPDATE (last_seen_at, app_version, revoked_at) ON devices TO daylens_app;
--> statement-breakpoint
CREATE POLICY member_own ON devices FOR SELECT TO daylens_app USING (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_insert ON devices FOR INSERT TO daylens_app
  WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id() AND revoked_at IS NULL);
--> statement-breakpoint
CREATE POLICY member_update ON devices FOR UPDATE TO daylens_app
  USING (member_id = app_member_id() AND org_id = app_member_org_id() AND revoked_at IS NULL)
  WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
-- Admins sign a computer out from the person's page.
CREATE POLICY in_scope_update ON devices FOR UPDATE TO daylens_app
  USING (org_id = app_org_id() AND app_can_see(member_id))
  WITH CHECK (org_id = app_org_id() AND app_can_see(member_id));
--> statement-breakpoint
GRANT INSERT, UPDATE ON blocks TO daylens_app;
--> statement-breakpoint
CREATE POLICY member_own ON blocks FOR SELECT TO daylens_app USING (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_insert ON blocks FOR INSERT TO daylens_app
  WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id()
    AND EXISTS (SELECT 1 FROM devices d WHERE d.id = blocks.device_id AND d.member_id = app_member_id() AND d.revoked_at IS NULL)
    AND (project_id IS NULL OR app_member_can_use(project_id))
    AND client_id IS NOT DISTINCT FROM (SELECT p.client_id FROM projects p WHERE p.id = blocks.project_id));
--> statement-breakpoint
CREATE POLICY member_update ON blocks FOR UPDATE TO daylens_app
  USING (member_id = app_member_id() AND org_id = app_member_org_id())
  WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id()
    AND EXISTS (SELECT 1 FROM devices d WHERE d.id = blocks.device_id AND d.member_id = app_member_id() AND d.revoked_at IS NULL)
    AND (project_id IS NULL OR app_member_can_use(project_id))
    AND client_id IS NOT DISTINCT FROM (SELECT p.client_id FROM projects p WHERE p.id = blocks.project_id));
--> statement-breakpoint
CREATE POLICY member_own ON daily_rollups FOR SELECT TO daylens_app USING (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_insert ON daily_rollups FOR INSERT TO daylens_app WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_delete ON daily_rollups FOR DELETE TO daylens_app USING (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
GRANT INSERT (org_id, member_id, week_start, status) ON timesheets TO daylens_app;
--> statement-breakpoint
GRANT UPDATE (submitted_at) ON timesheets TO daylens_app;
--> statement-breakpoint
CREATE POLICY member_own ON timesheets FOR SELECT TO daylens_app USING (member_id = app_member_id() AND org_id = app_member_org_id());
--> statement-breakpoint
CREATE POLICY member_insert ON timesheets FOR INSERT TO daylens_app
  WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id() AND status = 'draft');
--> statement-breakpoint
CREATE POLICY member_update ON timesheets FOR UPDATE TO daylens_app
  USING (member_id = app_member_id() AND org_id = app_member_org_id() AND status IN ('draft', 'submitted', 'rejected'))
  WITH CHECK (member_id = app_member_id() AND org_id = app_member_org_id() AND status IN ('draft', 'submitted') AND approved_by IS NULL);
--> statement-breakpoint
GRANT INSERT, DELETE ON timesheet_lines TO daylens_app;
--> statement-breakpoint
CREATE POLICY member_insert ON timesheet_lines FOR INSERT TO daylens_app
  WITH CHECK (app_member_can_use(project_id) AND EXISTS (
    SELECT 1 FROM timesheets t WHERE t.id = timesheet_lines.timesheet_id AND t.member_id = app_member_id() AND t.org_id = app_member_org_id() AND t.status = 'draft'));
--> statement-breakpoint
CREATE POLICY member_delete ON timesheet_lines FOR DELETE TO daylens_app
  USING (EXISTS (
    SELECT 1 FROM timesheets t WHERE t.id = timesheet_lines.timesheet_id AND t.member_id = app_member_id() AND t.org_id = app_member_org_id() AND t.status = 'draft'));
--> statement-breakpoint
CREATE POLICY member_insert ON audit_log FOR INSERT TO daylens_app WITH CHECK (org_id = app_member_org_id() AND actor_id = app_member_id());
