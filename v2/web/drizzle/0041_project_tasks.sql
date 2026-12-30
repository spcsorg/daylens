CREATE TABLE "project_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "project_tasks_projectId_id_unique" UNIQUE("project_id","id"),
	CONSTRAINT "project_tasks_name_length" CHECK (char_length(btrim("project_tasks"."name")) between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "timesheet_lines" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "timesheet_lines" ADD COLUMN "task_name" text;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_tasks_name" ON "project_tasks" USING btree ("project_id",lower(btrim("name")));--> statement-breakpoint
ALTER TABLE "timesheet_lines" ADD CONSTRAINT "line_task" FOREIGN KEY ("project_id","task_id") REFERENCES "public"."project_tasks"("project_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timesheet_lines" ADD CONSTRAINT "line_task_name" CHECK (("timesheet_lines"."task_id" is null) = ("timesheet_lines"."task_name" is null));
--> statement-breakpoint
ALTER TABLE project_tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE(archived_at) ON project_tasks TO daylens_app;
--> statement-breakpoint
CREATE POLICY eligible ON project_tasks FOR SELECT TO daylens_app
  USING (org_id = app_org_id() AND project_id IN (SELECT id FROM projects));
--> statement-breakpoint
CREATE POLICY editors ON project_tasks FOR INSERT TO daylens_app
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND project_id IN (SELECT id FROM projects WHERE archived_at IS NULL));
--> statement-breakpoint
CREATE POLICY archive ON project_tasks FOR UPDATE TO daylens_app
  USING (org_id = app_org_id() AND app_can('add') AND project_id IN (SELECT id FROM projects WHERE archived_at IS NULL)) WITH CHECK (org_id = app_org_id() AND app_can('add') AND project_id IN (SELECT id FROM projects WHERE archived_at IS NULL));
--> statement-breakpoint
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
        'clientId', c.id, 'clientName', c.name, 'dates', coalesce(e.dates, '{}'),
        'tasks', ARRAY(
          SELECT jsonb_build_object('id', k.id, 'name', k.name, 'archived', k.archived_at IS NOT NULL)
          FROM project_tasks k WHERE k.org_id = m.org_id AND k.project_id = p.id AND (
            (e.project_id IS NOT NULL AND k.archived_at IS NULL) OR EXISTS (
              SELECT 1 FROM timesheet_lines l WHERE l.timesheet_id = t.id AND l.task_id = k.id
            )
          ) ORDER BY k.name, k.id
        ))
      FROM projects p JOIN clients c ON c.id = p.client_id AND c.org_id = p.org_id
      LEFT JOIN eligible e ON e.project_id = p.id
      WHERE p.org_id = m.org_id AND (e.project_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM timesheet_lines l WHERE l.timesheet_id = t.id AND l.project_id = p.id
      )) ORDER BY c.name, p.name, p.id
    ),
    'lines', ARRAY(
      SELECT jsonb_strip_nulls(jsonb_build_object('date', l.date, 'projectId', p.id, 'taskId', l.task_id,
        'hours', l.hours, 'description', l.description))
      FROM timesheet_lines l JOIN projects p ON p.id = l.project_id AND p.org_id = m.org_id
      WHERE l.timesheet_id = t.id ORDER BY l.date, p.id, l.task_id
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_save_my_week(monday date, expected integer, submit boolean, entries jsonb, changes text DEFAULT NULL) RETURNS text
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
    FROM jsonb_to_recordset(entries) AS l(date date, "projectId" uuid, "taskId" uuid, hours numeric, description text)
    LEFT JOIN app_my_project_days(monday) a ON a.work_date = l.date AND a.project_id = l."projectId"
    GROUP BY l.date
    HAVING count(*) <> count(a.project_id) OR count(*) <> count(DISTINCT (a.project_id, l."taskId")) OR sum(l.hours) > 24 OR
      bool_or(l.hours IS NULL OR l.hours <= 0 OR l.hours * 4 <> trunc(l.hours * 4)
        OR l.description IS NULL OR length(l.description) > 2000)
  ) THEN RETURN 'invalid'; END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(entries) AS l("projectId" uuid, "taskId" uuid)
    WHERE CASE WHEN l."taskId" IS NULL THEN EXISTS (
      SELECT 1 FROM project_tasks k WHERE k.org_id = tenant AND k.project_id = l."projectId" AND k.archived_at IS NULL
    ) ELSE NOT EXISTS (
      SELECT 1 FROM project_tasks k WHERE k.org_id = tenant AND k.project_id = l."projectId" AND k.id = l."taskId" AND k.archived_at IS NULL
      FOR SHARE
    ) END
  ) THEN RETURN 'invalid_task'; END IF;

  IF sheet.id IS NULL THEN
    INSERT INTO timesheets (org_id, member_id, week_start, status) VALUES (tenant, person, monday, 'draft')
      RETURNING id INTO sheet.id;
  ELSE
    DELETE FROM timesheet_lines WHERE timesheet_id = sheet.id;
  END IF;
  INSERT INTO timesheet_lines (timesheet_id, date, project_id, task_id, task_name, hours, description)
    SELECT sheet.id, l.date, l."projectId", l."taskId", k.name, l.hours, l.description
    FROM jsonb_to_recordset(entries) AS l(date date, "projectId" uuid, "taskId" uuid, hours real, description text)
    LEFT JOIN project_tasks k ON k.org_id = tenant AND k.project_id = l."projectId" AND k.id = l."taskId";
  UPDATE timesheets SET status = CASE WHEN submit THEN 'submitted' ELSE status END,
    submitted_at = CASE WHEN submit THEN now() ELSE submitted_at END,
    review_note = CASE WHEN submit THEN NULL ELSE review_note END WHERE id = sheet.id;
  INSERT INTO audit_log (org_id, actor_id, target, action, detail) VALUES (tenant, person, 'timesheet:' || sheet.id,
    CASE WHEN NOT submit THEN 'timesheet.saved' WHEN sheet.status = 'rejected' THEN 'timesheet.resubmitted' ELSE 'timesheet.submitted' END, changes);
  RETURN 'ok';
END $$;
