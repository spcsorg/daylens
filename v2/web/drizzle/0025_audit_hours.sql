-- A saved or sent week keeps the hours it changed in its audit row. The default lets a dashboard from before this keep saving.
DROP FUNCTION app_save_my_week(date, integer, boolean, jsonb);
--> statement-breakpoint
CREATE FUNCTION app_save_my_week(monday date, expected integer, submit boolean, entries jsonb, changes text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  person uuid := app_admin_id();
  tenant uuid;
  sheet timesheets%ROWTYPE;
BEGIN
  -- Also serialize two first saves, before there is a sheet row to lock.
  SELECT org_id INTO tenant FROM members WHERE id = person AND status = 'active' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  IF monday IS NULL OR extract(isodow FROM monday) <> 1 OR expected IS NULL OR submit IS NULL
    OR jsonb_typeof(entries) IS DISTINCT FROM 'array' OR (submit AND entries = '[]') THEN RETURN 'invalid'; END IF;

  SELECT * INTO sheet FROM timesheets WHERE org_id = tenant AND member_id = person AND week_start = monday FOR UPDATE;
  IF coalesce(sheet.version, 0) <> expected THEN RETURN 'changed'; END IF;
  IF sheet.status IN ('submitted', 'approved') THEN RETURN 'locked'; END IF;

  IF EXISTS (
    SELECT l.date
    FROM jsonb_to_recordset(entries) AS l(date date, "projectId" uuid, hours numeric, description text)
    LEFT JOIN app_my_project_days(monday) a ON a.work_date = l.date AND a.project_id = l."projectId"
    GROUP BY l.date
    HAVING count(*) <> count(DISTINCT a.project_id) OR sum(l.hours) > 24 OR
      bool_or(l.hours IS NULL OR l.hours <= 0 OR l.hours * 4 <> trunc(l.hours * 4)
        OR l.description IS NULL OR length(l.description) > 2000)
  ) THEN RETURN 'invalid'; END IF;

  IF sheet.id IS NULL THEN
    INSERT INTO timesheets (org_id, member_id, week_start, status) VALUES (tenant, person, monday, 'draft')
      RETURNING id INTO sheet.id;
  ELSE
    DELETE FROM timesheet_lines WHERE timesheet_id = sheet.id;
  END IF;
  INSERT INTO timesheet_lines (timesheet_id, date, project_id, hours, description)
    SELECT sheet.id, l.date, l."projectId", l.hours, l.description
    FROM jsonb_to_recordset(entries) AS l(date date, "projectId" uuid, hours real, description text);
  UPDATE timesheets SET status = CASE WHEN submit THEN 'submitted' ELSE status END,
    submitted_at = CASE WHEN submit THEN now() ELSE submitted_at END,
    review_note = CASE WHEN submit THEN NULL ELSE review_note END WHERE id = sheet.id;
  INSERT INTO audit_log (org_id, actor_id, target, action, detail) VALUES (tenant, person, 'timesheet:' || sheet.id,
    CASE WHEN NOT submit THEN 'timesheet.saved' WHEN sheet.status = 'rejected' THEN 'timesheet.resubmitted' ELSE 'timesheet.submitted' END, changes);
  RETURN 'ok';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_save_my_week(date, integer, boolean, jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_save_my_week(date, integer, boolean, jsonb, text) TO daylens_app;
