CREATE FUNCTION app_directory_access(tenant uuid, person uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM members WHERE id = app_admin_id() AND org_id = tenant AND status = 'active'
      AND (role = 'owner' OR (role = 'admin' AND admin_scope = 'org'))
  ) AND (person IS NULL OR EXISTS (
    SELECT 1 FROM members WHERE id = person AND org_id = tenant AND status = 'active' AND role::text IN ('employee', 'approver')
  ))
$$;
--> statement-breakpoint
GRANT INSERT (id, org_id, clerk_subject, email, name, title, role, status) ON members TO daylens_app;
--> statement-breakpoint
CREATE POLICY directory_insert ON members FOR INSERT TO daylens_app WITH CHECK (
  app_directory_access(org_id) AND status = 'active' AND role::text IN ('employee', 'approver')
  AND btrim(clerk_subject) <> '' AND email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  AND EXISTS (
    SELECT 1 FROM orgs o, unnest(o.domains) d WHERE o.id = members.org_id
      AND lower(split_part(email, '@', 2)) = lower(btrim(d))
  )
);
--> statement-breakpoint
GRANT INSERT (org_id, name) ON teams TO daylens_app;
--> statement-breakpoint
CREATE POLICY directory_insert ON teams FOR INSERT TO daylens_app
  WITH CHECK (app_directory_access(org_id) AND length(btrim(name)) BETWEEN 1 AND 120);
--> statement-breakpoint
CREATE POLICY directory_insert ON team_members FOR INSERT TO daylens_app
  WITH CHECK (NOT is_admin_scope AND app_directory_access(org_id, member_id));
--> statement-breakpoint
CREATE POLICY directory_delete ON team_members FOR DELETE TO daylens_app
  USING (NOT is_admin_scope AND app_directory_access(org_id, member_id));
--> statement-breakpoint
GRANT INSERT, DELETE ON client_assignments TO daylens_app;
--> statement-breakpoint
CREATE POLICY directory_insert ON client_assignments FOR INSERT TO daylens_app
  WITH CHECK (app_directory_access(org_id, member_id) AND EXISTS (
    SELECT 1 FROM clients c WHERE c.id = client_id AND c.org_id = client_assignments.org_id AND c.archived_at IS NULL
  ));
--> statement-breakpoint
CREATE POLICY directory_delete ON client_assignments FOR DELETE TO daylens_app
  USING (app_directory_access(org_id, member_id) AND EXISTS (
    SELECT 1 FROM clients c WHERE c.id = client_id AND c.org_id = client_assignments.org_id AND c.archived_at IS NULL
  ));
--> statement-breakpoint
-- A second members UPDATE policy would also unlock the role and status columns reserved for Settings.
CREATE FUNCTION app_set_approver(person uuid, reviewer uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  UPDATE members m SET approver_id = reviewer
  WHERE m.id = person AND app_directory_access(m.org_id, m.id) AND m.id IS DISTINCT FROM reviewer
    AND (reviewer IS NULL OR EXISTS (
      SELECT 1 FROM members a WHERE a.id = reviewer AND a.org_id = m.org_id AND a.status = 'active' AND a.role::text = 'approver'
    ))
  RETURNING true
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_set_approver(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_set_approver(uuid, uuid) TO daylens_app;
