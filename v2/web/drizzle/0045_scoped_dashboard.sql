-- Resolve the viewer's allowed people once per statement, instead of repeating the same checks on each block and day.
CREATE FUNCTION app_visible_members() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id FROM members m WHERE m.org_id = (SELECT app_org_id()) AND ((SELECT app_runs(app_org_id(), NULL)) OR app_can_see(m.id))
$$;
--> statement-breakpoint
-- Named approvers can see only the sheets sent to them, never a draft or a roster.
CREATE FUNCTION app_named_sheets() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH assigned AS MATERIALIZED (
    SELECT m.org_id, m.id FROM members m
    WHERE m.approver_id = app_admin_id() AND app_can_review(m.org_id, m.id)
  )
  SELECT t.id FROM assigned a JOIN timesheets t ON t.org_id = a.org_id AND t.member_id = a.id
  WHERE t.status IN ('submitted', 'approved', 'rejected')
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_visible_members(), app_named_sheets() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_visible_members(), app_named_sheets() TO daylens_app;
--> statement-breakpoint
ALTER POLICY in_scope ON blocks USING (
  org_id = (SELECT app_org_id()) AND member_id IN (SELECT app_visible_members())
);
--> statement-breakpoint
ALTER POLICY in_scope ON daily_rollups USING (
  org_id = (SELECT app_org_id()) AND member_id IN (SELECT app_visible_members())
);
--> statement-breakpoint
ALTER POLICY in_scope ON timesheets USING (
  org_id = (SELECT app_org_id()) AND member_id IN (SELECT app_visible_members())
);
--> statement-breakpoint
ALTER POLICY named_review ON timesheets USING (id IN (SELECT app_named_sheets()));
