-- The audit log screen (FR-11): an owner or a firm-wide admin reads every audit row in the firm. A team-scoped admin reads
-- the rows about people in their teams (a person, their leave, their timesheet, their project assignment), assignments
-- of their teams, and rows about the firm, its clients, projects and teams. lib/data/audit.ts checks the same.
CREATE FUNCTION app_can_see_audit(target text) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM members a WHERE a.id = app_admin_id() AND a.status = 'active'
        AND (a.role = 'owner' OR (a.role = 'admin' AND a.admin_scope = 'org'))
    ) OR CASE
      WHEN target ~ '^member:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(/leave:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?$'
        THEN app_can_see(substr(target, 8, 36)::uuid)
      WHEN target ~ '^timesheet:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN EXISTS (SELECT 1 FROM timesheets t WHERE t.id = substr(target, 11)::uuid AND app_can_see(t.member_id))
      WHEN target ~ '^project:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/member:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN app_can_see(right(target, 36)::uuid)
      WHEN target ~ '^project:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/team:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN app_can_assign(NULL, right(target, 36)::uuid)
      ELSE true
    END
  $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_see_audit(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_see_audit(text) TO daylens_app;
--> statement-breakpoint
DROP POLICY own_org ON audit_log;
--> statement-breakpoint
CREATE POLICY in_scope ON audit_log FOR SELECT TO daylens_app USING (org_id = app_org_id() AND app_can_see_audit(target));
