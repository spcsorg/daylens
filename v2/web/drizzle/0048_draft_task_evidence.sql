-- Only this member's assigned projects, clipped to eligible days. Later work wins overlaps as in workOnce.
CREATE FUNCTION app_my_task_seconds(monday date)
RETURNS TABLE (day text, project uuid, task uuid, seconds double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH me AS (
    SELECT m.id, m.org_id, o.policy->>'timeZone' AS zone
    FROM members m JOIN orgs o ON o.id = m.org_id
    WHERE m.id = app_admin_id() AND m.status = 'active' AND extract(isodow FROM monday) = 1
  ), eligible AS (
    SELECT p.project_id, p.work_date, p.work_date::timestamp AT TIME ZONE m.zone AS begins,
      (p.work_date + 1)::timestamp AT TIME ZONE m.zone AS ends, m.id, m.org_id
    FROM me m CROSS JOIN app_my_project_days(monday) p
  )
  SELECT e.work_date::text, e.project_id, k.id,
    sum(extract(epoch FROM upper(piece) - lower(piece)))::float8
  FROM eligible e JOIN blocks b ON b.org_id = e.org_id AND b.member_id = e.id AND b.project_id = e.project_id
    AND b.kind = 'work' AND NOT b.deleted AND b.start < e.ends AND b."end" > e.begins
  LEFT JOIN project_tasks k ON k.org_id = e.org_id AND k.project_id = e.project_id AND k.archived_at IS NULL
    AND lower(btrim(k.name)) = lower(btrim(b.label))
  CROSS JOIN LATERAL unnest(tstzmultirange(tstzrange(greatest(b.start, e.begins), least(b."end", e.ends))) - coalesce((
    SELECT range_agg(tstzrange(o.start, o."end")) FROM blocks o
    WHERE o.org_id = e.org_id AND o.member_id = e.id AND o.kind = 'work' AND NOT o.deleted
      AND o.start >= b.start AND o.start < b."end" AND (o.start > b.start OR o.id COLLATE "C" > b.id COLLATE "C")
  ), '{}'::tstzmultirange)) AS piece
  GROUP BY e.work_date, e.project_id, k.id
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_my_task_seconds(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_my_task_seconds(date) TO daylens_app;
