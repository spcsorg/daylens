-- Employees can't read their org row, so their week carries the working days too.
CREATE OR REPLACE FUNCTION app_my_week(requested date) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH me AS (
    SELECT m.id, m.org_id, m.name, m.role, o.name AS firm, o.policy->>'timeZone' AS zone,
      o.policy->'deadlineDay' AS deadline_day, o.policy->'deadlineTime' AS deadline_time, o.policy->'workingDays' AS working_days,
      coalesce(requested, date_trunc('week', now() AT TIME ZONE (o.policy->>'timeZone'))::date) AS monday
    FROM members m JOIN orgs o ON o.id = m.org_id WHERE m.id = app_admin_id() AND m.status = 'active'
  ), eligible AS (
    SELECT project_id, array_agg(work_date ORDER BY work_date) AS dates
    FROM me, app_my_project_days(me.monday) GROUP BY project_id
  )
  SELECT jsonb_build_object(
    'name', m.name, 'orgName', m.firm, 'role', m.role, 'timeZone', m.zone, 'weekStart', m.monday,
    'deadlineDay', m.deadline_day, 'deadlineTime', m.deadline_time, 'workingDays', m.working_days,
    'id', t.id, 'version', coalesce(t.version, 0), 'status', coalesce(t.status, 'draft'), 'reviewNote', t.review_note,
    'projects', ARRAY(
      SELECT jsonb_build_object('id', p.id, 'name', p.name, 'code', p.code, 'billable', p.billable,
        'clientId', c.id, 'clientName', c.name, 'dates', coalesce(e.dates, '{}'))
      FROM projects p JOIN clients c ON c.id = p.client_id AND c.org_id = p.org_id
      LEFT JOIN eligible e ON e.project_id = p.id
      WHERE p.org_id = m.org_id AND (e.project_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM timesheet_lines l WHERE l.timesheet_id = t.id AND l.project_id = p.id
      )) ORDER BY c.name, p.name, p.id
    ),
    'lines', ARRAY(
      SELECT jsonb_build_object('date', l.date, 'projectId', p.id, 'hours', l.hours, 'description', l.description)
      FROM timesheet_lines l JOIN projects p ON p.id = l.project_id AND p.org_id = m.org_id
      WHERE l.timesheet_id = t.id ORDER BY l.date, p.id
    ),
    'activity', ARRAY(
      SELECT jsonb_build_object('date', d.date, 'seconds', sum(d.seconds::float8), 'projectId', e.project_id,
        'description', CASE WHEN t.id IS NULL AND e.project_id IS NOT NULL THEN (
          SELECT left(btrim(b.label), 2000) FROM blocks b
          WHERE b.org_id = m.org_id AND b.member_id = m.id AND b.project_id = e.project_id AND b.kind = 'work'
            AND NOT b.deleted AND btrim(b.label) <> '' AND b.start < ((d.date + 1)::timestamp AT TIME ZONE m.zone)
            AND b."end" > (d.date::timestamp AT TIME ZONE m.zone)
          ORDER BY b.start, b.id LIMIT 1
        ) END)
      FROM daily_rollups d LEFT JOIN eligible e ON e.project_id = d.project_id AND d.date = ANY(e.dates)
      WHERE d.org_id = m.org_id AND d.member_id = m.id AND d.date BETWEEN m.monday AND m.monday + 6 AND d.seconds > 0
      GROUP BY d.date, e.project_id ORDER BY d.date, e.project_id
    )
  )
  FROM me m LEFT JOIN timesheets t ON t.member_id = m.id AND t.org_id = m.org_id AND t.week_start = m.monday
  WHERE extract(isodow FROM m.monday) = 1
$$;
