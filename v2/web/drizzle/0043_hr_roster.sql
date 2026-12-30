ALTER TABLE "members" ADD COLUMN "hr" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
GRANT UPDATE (hr) ON members TO daylens_app;
--> statement-breakpoint
CREATE FUNCTION app_hr() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM members WHERE id = app_admin_id() AND status = 'active' AND role = 'admin' AND hr AND NOT support)
$$;
--> statement-breakpoint
CREATE POLICY hr_join ON members FOR INSERT TO daylens_app WITH CHECK (
  app_hr() AND org_id = app_org_id() AND role = 'employee' AND status = 'active'
  AND btrim(clerk_subject) <> '' AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  AND EXISTS (SELECT 1 FROM orgs o, unnest(o.domains) d WHERE o.id = members.org_id
    AND lower(split_part(email, '@', 2)) = lower(btrim(d)))
);
--> statement-breakpoint
CREATE FUNCTION app_roster(first_day date) RETURNS TABLE(
  id uuid, name text, email text, active boolean, editable boolean, joined boolean, sent boolean, hours double precision
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH weeks AS (
    SELECT t.member_id, sum(l.hours)::double precision AS hours
    FROM timesheets t LEFT JOIN timesheet_lines l ON l.timesheet_id = t.id
    WHERE t.org_id = app_org_id() AND t.week_start = first_day AND t.status IN ('submitted', 'approved')
    GROUP BY t.member_id
  )
  SELECT m.id, m.name, m.email, m.status = 'active', m.role = 'employee',
    EXISTS (SELECT 1 FROM devices d WHERE d.org_id = m.org_id AND d.member_id = m.id),
    w.member_id IS NOT NULL, coalesce(w.hours, 0)
  FROM members m LEFT JOIN weeks w ON w.member_id = m.id
  WHERE m.org_id = app_org_id() AND NOT m.support AND (app_hr() OR app_is_owner())
  ORDER BY m.status, w.member_id IS NOT NULL, m.name, m.id
$$;
--> statement-breakpoint
CREATE FUNCTION app_staff_active(person uuid, active boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (app_hr() OR app_is_owner()) THEN RETURN false; END IF;
  UPDATE members SET status = CASE WHEN active THEN 'active' ELSE 'deactivated' END::member_status
  WHERE id = person AND org_id = app_org_id() AND role = 'employee' AND NOT support
    AND (status = 'active') <> active;
  IF NOT FOUND THEN RETURN false; END IF;
  INSERT INTO audit_log(org_id, actor_id, action, target)
  VALUES (app_org_id(), app_admin_id(), CASE WHEN active THEN 'member.reactivated' ELSE 'member.deactivated' END, 'member:' || person);
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_hr(), app_roster(date), app_staff_active(uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_hr(), app_roster(date), app_staff_active(uuid, boolean) TO daylens_app;
