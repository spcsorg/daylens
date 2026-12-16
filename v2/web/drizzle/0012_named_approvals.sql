-- A named assignment grants access to a sheet, never to the admin dashboard or activity tables.
CREATE FUNCTION app_can_review(tenant uuid, person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM members m JOIN members a ON a.id = m.approver_id AND a.org_id = m.org_id
    WHERE m.id = person AND m.org_id = tenant AND m.status = 'active' AND m.id <> a.id
      AND a.id = app_admin_id() AND a.role::text = 'approver' AND a.status = 'active'
  )
$$;
--> statement-breakpoint
CREATE POLICY named_review ON timesheets FOR SELECT TO daylens_app
  USING (status IN ('submitted', 'approved', 'rejected') AND app_can_review(org_id, member_id));
--> statement-breakpoint
CREATE POLICY named_decision ON timesheets FOR UPDATE TO daylens_app
  USING (status = 'submitted' AND app_can_review(org_id, member_id))
  WITH CHECK (app_can_review(org_id, member_id) AND (
    (status = 'approved' AND approved_by = app_admin_id() AND review_note IS NULL)
    OR (status = 'rejected' AND approved_by IS NULL AND approved_at IS NULL)
  ));
--> statement-breakpoint
CREATE POLICY named_audit ON audit_log FOR INSERT TO daylens_app
  WITH CHECK (actor_id = app_admin_id() AND EXISTS (
    SELECT 1 FROM timesheets t WHERE t.org_id = audit_log.org_id AND target = 'timesheet:' || t.id
      AND app_can_review(t.org_id, t.member_id) AND (
        (action = 'timesheet.approved' AND t.status = 'approved' AND t.approved_by = actor_id AND detail IS NULL)
        OR (action = 'timesheet.rejected' AND t.status = 'rejected' AND t.review_note = detail)
      )
  ));
--> statement-breakpoint
CREATE POLICY named_history ON audit_log FOR SELECT TO daylens_app
  USING (action IN ('timesheet.rejected', 'timesheet.reopened') AND EXISTS (
    SELECT 1 FROM timesheets t WHERE t.org_id = audit_log.org_id AND target = 'timesheet:' || t.id
      AND app_can_review(t.org_id, t.member_id)
  ));
--> statement-breakpoint
CREATE FUNCTION app_reviewer() RETURNS TABLE ("orgId" uuid, name text, "orgName" text, "timeZone" text, "workingDays" jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT o.id, a.name, o.name, o.policy->>'timeZone', o.policy->'workingDays'
  FROM members a JOIN orgs o ON a.org_id = o.id
  WHERE a.id = app_admin_id() AND a.status = 'active' AND a.role::text = 'approver'
$$;
--> statement-breakpoint
-- Only the labels and daily totals displayed alongside the selected sheets.
CREATE FUNCTION app_review_details(sheets uuid[])
RETURNS TABLE ("memberId" uuid, name text, teams text[], projects jsonb, tracked jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT m.id, m.name,
    ARRAY(SELECT x.name FROM team_members r JOIN teams x ON x.id = r.team_id AND x.org_id = r.org_id
      WHERE r.member_id = m.id AND r.org_id = m.org_id ORDER BY x.name),
    (SELECT jsonb_object_agg(p.id, jsonb_build_object('name', p.name, 'code', p.code, 'clientId', c.id,
      'clientName', c.name, 'internal', NOT c.billable, 'billable', p.billable))
      FROM timesheet_lines l JOIN projects p ON p.id = l.project_id AND p.org_id = t.org_id
      JOIN clients c ON c.id = p.client_id AND c.org_id = t.org_id WHERE l.timesheet_id = t.id),
    (SELECT jsonb_agg(jsonb_build_object('date', d.date, 'seconds', d.seconds, 'unassigned', d.project_id IS NULL))
      FROM daily_rollups d WHERE d.org_id = t.org_id AND d.member_id = m.id AND d.date BETWEEN t.week_start AND t.week_start + 6)
  FROM timesheets t JOIN members m ON m.id = t.member_id AND m.org_id = t.org_id
  WHERE t.id = ANY(sheets) AND t.status IN ('submitted', 'approved', 'rejected') AND app_can_review(t.org_id, m.id)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_review(uuid, uuid), app_reviewer(), app_review_details(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_review(uuid, uuid), app_reviewer(), app_review_details(uuid[]) TO daylens_app;
