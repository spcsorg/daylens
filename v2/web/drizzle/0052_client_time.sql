-- Each client's recorded time with no project, by day and counted once, so a person's week can ask only which project it was.
CREATE FUNCTION app_my_client_seconds(monday date)
RETURNS TABLE (day text, client uuid, name text, seconds double precision)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH me AS (
    SELECT m.id, m.org_id, o.policy->>'timeZone' AS zone
    FROM members m JOIN orgs o ON o.id = m.org_id
    WHERE m.id = app_admin_id() AND m.status = 'active' AND extract(isodow FROM monday) = 1
  ), days AS (
    SELECT m.id, m.org_id, monday + n AS work_date, (monday + n)::timestamp AT TIME ZONE m.zone AS begins,
      (monday + n + 1)::timestamp AT TIME ZONE m.zone AS ends
    FROM me m CROSS JOIN generate_series(0, 6) n
  )
  SELECT d.work_date::text, c.id, c.name, sum(extract(epoch FROM upper(piece) - lower(piece)))::float8
  FROM days d JOIN blocks b ON b.org_id = d.org_id AND b.member_id = d.id AND b.client_id IS NOT NULL AND b.project_id IS NULL
    AND b.kind = 'work' AND NOT b.deleted AND b.start < d.ends AND b."end" > d.begins
  JOIN clients c ON c.id = b.client_id AND c.org_id = d.org_id
  CROSS JOIN LATERAL unnest(tstzmultirange(tstzrange(greatest(b.start, d.begins), least(b."end", d.ends))) - coalesce((
    SELECT range_agg(tstzrange(o.start, o."end")) FROM blocks o
    WHERE o.org_id = d.org_id AND o.member_id = d.id AND o.kind = 'work' AND NOT o.deleted
      AND o.start >= b.start AND o.start < b."end" AND (o.start > b.start OR o.id COLLATE "C" > b.id COLLATE "C")
  ), '{}'::tstzmultirange)) AS piece
  GROUP BY d.work_date, c.id, c.name
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_my_client_seconds(date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_my_client_seconds(date) TO daylens_app;
