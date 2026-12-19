-- Employees can't read rollups, leave or the org row, so their own summary's facts come through this, for themselves only.
CREATE FUNCTION app_my_summary(first date, last date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH me AS (
    SELECT m.id, m.org_id, o.policy FROM members m JOIN orgs o ON o.id = m.org_id
    WHERE m.id = app_admin_id() AND m.status = 'active'
  ), mine AS (
    SELECT d.* FROM me JOIN daily_rollups d ON d.org_id = me.org_id AND d.member_id = me.id WHERE d.date BETWEEN first AND last
  )
  SELECT jsonb_build_object(
    'timeZone', me.policy->>'timeZone', 'workingDays', me.policy->'workingDays',
    'rollups', ARRAY(
      SELECT jsonb_build_object('date', d.date, 'projectId', d.project_id, 'seconds', d.seconds, 'billableSeconds', d.billable_seconds,
        'coreSeconds', d.core_seconds, 'idleSeconds', d.idle_seconds)
      FROM mine d ORDER BY d.date, d.project_id
    ),
    'projects', ARRAY(
      SELECT jsonb_build_object('id', p.id, 'name', p.name, 'clientId', c.id, 'clientName', c.name, 'clientBillable', c.billable)
      FROM projects p JOIN clients c ON c.id = p.client_id AND c.org_id = p.org_id
      WHERE p.org_id = me.org_id AND p.id IN (SELECT project_id FROM mine) ORDER BY p.id
    ),
    'leave', ARRAY(
      SELECT jsonb_build_object('type', l.type, 'startsOn', l.starts_on, 'endsOn', l.ends_on)
      FROM leave l WHERE l.org_id = me.org_id AND l.member_id = me.id AND l.starts_on <= last AND l.ends_on >= first ORDER BY l.starts_on
    ),
    'timesheets', ARRAY(
      SELECT jsonb_build_object('weekStart', t.week_start, 'status', t.status)
      FROM timesheets t WHERE t.org_id = me.org_id AND t.member_id = me.id AND t.week_start BETWEEN first AND last ORDER BY t.week_start
    )
  )
  FROM me WHERE first <= last AND last - first < 62
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_my_summary(date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_my_summary(date, date) TO daylens_app;
