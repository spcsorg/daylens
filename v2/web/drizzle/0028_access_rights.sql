-- Rights an owner gives (enterprise SRS, FR-8): what an admin sees comes from access_grants, and what they may do from four switches
-- on members. Everyone keeps exactly what they had: an admin of the whole firm or of chosen teams sees everything there and does all four.
INSERT INTO access_grants (org_id, member_id, team_id, level)
  SELECT org_id, id, NULL::uuid, 'everything'::access_level FROM members WHERE role = 'admin' AND admin_scope = 'org'
  UNION ALL
  SELECT r.org_id, r.member_id, r.team_id, 'everything'::access_level FROM team_members r JOIN members m ON m.id = r.member_id
  WHERE m.role = 'admin' AND m.admin_scope = 'teams' AND r.is_admin_scope;
--> statement-breakpoint
UPDATE members SET can_leave = true, can_approve = true, can_export = true, can_add = true WHERE role = 'admin';
--> statement-breakpoint
-- Whether the signed-in person sees this one at any of these levels. Owners see everyone in their firm. A department covers the teams its leads made.
CREATE FUNCTION app_covers(member uuid, levels access_level[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM members a JOIN members m ON m.org_id = a.org_id
    WHERE a.id = app_admin_id() AND m.id = member AND a.status = 'active' AND (a.role = 'owner' OR (a.role = 'admin' AND EXISTS (
      SELECT 1 FROM access_grants g WHERE g.org_id = a.org_id AND g.member_id = a.id AND g.level = ANY (levels) AND (g.team_id IS NULL OR EXISTS (
        SELECT 1 FROM team_members r JOIN teams t ON t.id = r.team_id WHERE r.org_id = g.org_id AND r.member_id = m.id AND g.team_id IN (t.id, t.department_id)
      ))
    )))
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_can(power text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM members a WHERE a.id = app_admin_id() AND a.status = 'active' AND (a.role = 'owner' OR (a.role = 'admin' AND
      CASE power WHEN 'leave' THEN a.can_leave WHEN 'approve' THEN a.can_approve WHEN 'export' THEN a.can_export WHEN 'add' THEN a.can_add ELSE false END))
  )
$$;
--> statement-breakpoint
-- An owner, or an admin who sees everything in the whole firm (team null) or in this team.
CREATE FUNCTION app_runs(tenant uuid, team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM members a WHERE a.id = app_admin_id() AND a.org_id = tenant AND a.status = 'active' AND (a.role = 'owner' OR (a.role = 'admin' AND EXISTS (
      SELECT 1 FROM access_grants g WHERE g.org_id = a.org_id AND g.member_id = a.id AND g.level = 'everything' AND (g.team_id IS NULL OR g.team_id = team OR g.team_id = (SELECT department_id FROM teams WHERE id = team))
    )))
  )
$$;
--> statement-breakpoint
-- The one check behind activity, daily totals, timesheets and computers. Statistics never passes it.
CREATE OR REPLACE FUNCTION app_can_see(member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT app_covers(member, ARRAY['everything']::access_level[])
$$;
--> statement-breakpoint
CREATE FUNCTION app_can_leave(member uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT app_can('leave') AND app_covers(member, ARRAY['statistics', 'everything']::access_level[])
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_can_assign(member uuid, team uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE
    WHEN member IS NOT NULL AND team IS NULL THEN app_can_see(member)
    WHEN team IS NOT NULL AND member IS NULL THEN EXISTS (SELECT 1 FROM teams t WHERE t.id = team AND app_runs(t.org_id, t.id))
    ELSE false
  END
$$;
--> statement-breakpoint
-- Adding and moving people still takes the whole firm.
CREATE OR REPLACE FUNCTION app_directory_access(tenant uuid, person uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT app_runs(tenant, NULL) AND app_can('add') AND (person IS NULL OR EXISTS (
    SELECT 1 FROM members WHERE id = person AND org_id = tenant AND status = 'active' AND role::text IN ('employee', 'approver')
  ))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_covers(uuid, access_level[]), app_can(text), app_runs(uuid, uuid), app_can_leave(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_covers(uuid, access_level[]), app_can(text), app_runs(uuid, uuid), app_can_leave(uuid) TO daylens_app;
--> statement-breakpoint
ALTER TABLE access_grants ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON access_grants TO daylens_app;
--> statement-breakpoint
CREATE POLICY in_scope ON access_grants FOR SELECT TO daylens_app
  USING (org_id = app_org_id() AND (member_id = app_admin_id() OR app_can_see(member_id)));
--> statement-breakpoint
CREATE POLICY owner_insert ON access_grants FOR INSERT TO daylens_app WITH CHECK (org_id = app_org_id() AND app_is_owner());
--> statement-breakpoint
CREATE POLICY owner_delete ON access_grants FOR DELETE TO daylens_app USING (org_id = app_org_id() AND app_is_owner());
--> statement-breakpoint
GRANT UPDATE (can_leave, can_approve, can_export, can_add) ON members TO daylens_app;
--> statement-breakpoint
-- Someone who looks after leave needs the names and teams of the people away, and nothing else about them.
DROP POLICY in_scope ON members;
--> statement-breakpoint
CREATE POLICY in_scope ON members FOR SELECT TO daylens_app
  USING (id = app_admin_id() OR (org_id = app_org_id() AND (app_can_see(id) OR app_can_leave(id))));
--> statement-breakpoint
DROP POLICY in_scope ON team_members;
--> statement-breakpoint
CREATE POLICY in_scope ON team_members FOR SELECT TO daylens_app
  USING (org_id = app_org_id() AND (member_id = app_admin_id() OR app_can_see(member_id) OR app_can_leave(member_id)));
--> statement-breakpoint
DROP POLICY directory_delete ON team_members;
--> statement-breakpoint
CREATE POLICY directory_delete ON team_members FOR DELETE TO daylens_app USING (app_directory_access(org_id, member_id));
--> statement-breakpoint
-- The type of leave is for owners and those who look after leave. Anyone else who sees the person gets the days, through app_leave.
DROP POLICY in_scope ON leave;
--> statement-breakpoint
CREATE POLICY in_scope ON leave FOR ALL TO daylens_app
  USING (org_id = app_org_id() AND app_can_leave(member_id))
  WITH CHECK (org_id = app_org_id() AND app_can_leave(member_id));
--> statement-breakpoint
CREATE FUNCTION app_leave(first date, last date)
RETURNS TABLE (id uuid, "orgId" uuid, "memberId" uuid, type text, "startsOn" text, "endsOn" text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT l.id, l.org_id, l.member_id, CASE WHEN app_can_leave(l.member_id) THEN l.type ELSE 'Away' END, l.starts_on::text, l.ends_on::text
  FROM leave l
  WHERE l.org_id = app_org_id() AND l.starts_on <= last AND l.ends_on >= first AND (app_can_see(l.member_id) OR app_can_leave(l.member_id))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave(date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave(date, date) TO daylens_app;
--> statement-breakpoint
DROP POLICY in_scope_update ON timesheets;
--> statement-breakpoint
CREATE POLICY in_scope_update ON timesheets FOR UPDATE TO daylens_app
  USING (org_id = app_org_id() AND app_can('approve') AND app_can_see(member_id))
  WITH CHECK (org_id = app_org_id() AND app_can('approve') AND app_can_see(member_id) AND status IN ('submitted', 'approved', 'rejected')
    AND (status <> 'approved' OR approved_by = app_admin_id()));
--> statement-breakpoint
-- Clients, projects and who works on them change only with the switch to add. Permissive policies add up, so each is replaced.
DROP POLICY own_org_insert ON clients;
--> statement-breakpoint
CREATE POLICY own_org_insert ON clients FOR INSERT TO daylens_app WITH CHECK (org_id = app_org_id() AND app_can('add'));
--> statement-breakpoint
DROP POLICY own_org_update ON clients;
--> statement-breakpoint
CREATE POLICY own_org_update ON clients FOR UPDATE TO daylens_app USING (org_id = app_org_id() AND app_can('add')) WITH CHECK (org_id = app_org_id() AND app_can('add'));
--> statement-breakpoint
DROP POLICY own_org_insert ON projects;
--> statement-breakpoint
CREATE POLICY own_org_insert ON projects FOR INSERT TO daylens_app
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND EXISTS (SELECT 1 FROM clients c WHERE c.id = client_id AND c.org_id = app_org_id()));
--> statement-breakpoint
DROP POLICY own_org_update ON projects;
--> statement-breakpoint
CREATE POLICY own_org_update ON projects FOR UPDATE TO daylens_app USING (org_id = app_org_id() AND app_can('add'))
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND EXISTS (SELECT 1 FROM clients c WHERE c.id = client_id AND c.org_id = app_org_id()));
--> statement-breakpoint
DROP POLICY in_scope_insert ON assignments;
--> statement-breakpoint
CREATE POLICY in_scope_insert ON assignments FOR INSERT TO daylens_app
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND app_can_assign(member_id, team_id)
    AND EXISTS (SELECT 1 FROM projects p WHERE p.id = project_id AND p.org_id = app_org_id() AND p.archived_at IS NULL));
--> statement-breakpoint
DROP POLICY in_scope_update ON assignments;
--> statement-breakpoint
CREATE POLICY in_scope_update ON assignments FOR UPDATE TO daylens_app
  USING (org_id = app_org_id() AND app_can('add') AND app_can_assign(member_id, team_id))
  WITH CHECK (org_id = app_org_id() AND app_can('add') AND app_can_assign(member_id, team_id)
    AND EXISTS (SELECT 1 FROM projects p WHERE p.id = project_id AND p.org_id = app_org_id() AND p.archived_at IS NULL));
--> statement-breakpoint
DROP POLICY in_scope_delete ON assignments;
--> statement-breakpoint
CREATE POLICY in_scope_delete ON assignments FOR DELETE TO daylens_app USING (org_id = app_org_id() AND app_can('add') AND app_can_assign(member_id, team_id));
--> statement-breakpoint
-- The audit log is for people who see people. Rows about someone's leave name its type, so they follow the leave check.
CREATE OR REPLACE FUNCTION app_can_see_audit(target text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM members a WHERE a.id = app_admin_id() AND a.status = 'active' AND (a.role = 'owner' OR (a.role = 'admin' AND EXISTS (
      SELECT 1 FROM access_grants g WHERE g.org_id = a.org_id AND g.member_id = a.id AND g.level = 'everything'
    )))
  ) AND CASE
    WHEN target ~ '^member:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/leave:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN app_can_leave(substr(target, 8, 36)::uuid)
    WHEN app_runs(app_org_id(), NULL) THEN true
    WHEN target ~ '^member:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN app_can_see(substr(target, 8, 36)::uuid)
    WHEN target ~ '^timesheet:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN EXISTS (SELECT 1 FROM timesheets t WHERE t.id = substr(target, 11)::uuid AND app_can_see(t.member_id))
    WHEN target ~ '^project:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/member:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN app_can_see(right(target, 36)::uuid)
    WHEN target ~ '^project:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/team:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN app_can_assign(NULL, right(target, 36)::uuid)
    ELSE true
  END
$$;
--> statement-breakpoint
-- A function lead (an approver) makes one team and picks its people from their own department. They stay in the department, so whoever
-- sees it still sees them. Neither step opens the directory: these functions check the lead and write the audit rows themselves.
CREATE FUNCTION app_lead_department() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(
    (SELECT department_id FROM teams WHERE lead_id = app_admin_id()),
    (SELECT t.id FROM team_members r JOIN teams t ON t.id = r.team_id WHERE r.member_id = app_admin_id() AND t.lead_id IS NULL ORDER BY t.name, t.id LIMIT 1)
  )
$$;
--> statement-breakpoint
CREATE FUNCTION app_my_team() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', CASE WHEN me.role = 'admin' THEN own.id END, 'name', own.name, 'department', d.name,
    'people', ARRAY(
      SELECT jsonb_build_object('id', m.id, 'name', m.name, 'title', m.title,
        'joined', own.id IS NOT NULL AND EXISTS (SELECT 1 FROM team_members r WHERE r.member_id = m.id AND r.team_id = own.id),
        'otherTeam', (SELECT t.name FROM team_members r JOIN teams t ON t.id = r.team_id WHERE r.member_id = m.id AND t.lead_id <> me.id LIMIT 1))
      FROM members m WHERE m.org_id = me.org_id AND m.status = 'active' AND m.id <> me.id AND (
        (m.role = 'employee' AND EXISTS (SELECT 1 FROM team_members r WHERE r.member_id = m.id AND r.team_id = d.id))
        OR EXISTS (SELECT 1 FROM team_members r WHERE r.member_id = m.id AND r.team_id = own.id))
      ORDER BY m.name, m.id
    )
  )
  FROM members me LEFT JOIN teams own ON own.lead_id = me.id LEFT JOIN teams d ON d.id = app_lead_department()
  WHERE me.id = app_admin_id() AND me.status = 'active' AND (me.role = 'approver' OR (me.role = 'admin' AND own.id IS NOT NULL AND app_runs(me.org_id, own.id)))
$$;
--> statement-breakpoint
CREATE FUNCTION app_start_team(team_name text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me members%ROWTYPE;
  department uuid := app_lead_department();
  made uuid;
BEGIN
  SELECT * INTO me FROM members WHERE id = app_admin_id() AND status = 'active' AND role = 'approver' FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(me.org_id::text || ':teams', 0));
  IF department IS NULL THEN RETURN 'no department'; END IF;
  IF team_name IS NULL OR length(btrim(team_name)) NOT BETWEEN 1 AND 120 THEN RETURN 'name'; END IF;
  IF EXISTS (SELECT 1 FROM teams WHERE org_id = me.org_id AND lower(btrim(name)) = lower(btrim(team_name)) AND lead_id IS DISTINCT FROM me.id) THEN RETURN 'taken'; END IF;
  -- A lead who was made an employee and then an approver again takes their old team back up.
  SELECT id INTO made FROM teams WHERE lead_id = me.id;
  IF made IS NULL THEN
    INSERT INTO teams (org_id, name, lead_id, department_id) VALUES (me.org_id, btrim(team_name), me.id, department) RETURNING id INTO made;
  ELSE
    UPDATE teams SET name = btrim(team_name) WHERE id = made;
  END IF;
  INSERT INTO access_grants (org_id, member_id, team_id, level) VALUES (me.org_id, me.id, made, 'everything') ON CONFLICT DO NOTHING;
  UPDATE members SET role = 'admin', can_approve = true WHERE id = me.id;
  INSERT INTO audit_log (org_id, actor_id, action, target, detail) VALUES
    (me.org_id, me.id, 'team.created', 'team:' || made, btrim(team_name)),
    (me.org_id, me.id, 'member.access_changed', 'member:' || me.id, 'Everything for ' || btrim(team_name) || '; approve weeks');
  -- The people of their department who already name them as approver come along, unless another lead has them. Each waits its turn, as in app_pick_person.
  PERFORM pg_advisory_xact_lock(hashtextextended(me.org_id::text || ':teams:' || p.id, 0))
    FROM (SELECT id FROM members WHERE org_id = me.org_id AND approver_id = me.id ORDER BY id) p;
  WITH joined AS (
    INSERT INTO team_members (org_id, team_id, member_id)
      SELECT p.org_id, made, p.id FROM members p WHERE p.org_id = me.org_id AND p.approver_id = me.id AND p.status = 'active'
        AND EXISTS (SELECT 1 FROM team_members d WHERE d.member_id = p.id AND d.team_id = department) AND NOT EXISTS (
        SELECT 1 FROM team_members r JOIN teams t ON t.id = r.team_id WHERE r.member_id = p.id AND t.lead_id <> me.id)
      ON CONFLICT DO NOTHING RETURNING member_id
  )
  INSERT INTO audit_log (org_id, actor_id, action, target, detail)
    SELECT me.org_id, me.id, 'member.teams_changed', 'member:' || member_id, 'Added to ' || made FROM joined;
  -- Whoever stays where they are loses this approver: their weeks go to their own team's lead or the owner, and the log says whose.
  INSERT INTO audit_log (org_id, actor_id, action, target, detail)
    SELECT me.org_id, me.id, 'member.approver_changed', 'member:' || p.id, 'No approver' FROM members p
    WHERE p.org_id = me.org_id AND p.approver_id = me.id
      AND NOT EXISTS (SELECT 1 FROM team_members r WHERE r.member_id = p.id AND r.team_id = made);
  UPDATE members SET approver_id = NULL WHERE org_id = me.org_id AND approver_id = me.id;
  RETURN 'ok';
END $$;
--> statement-breakpoint
CREATE FUNCTION app_pick_person(person uuid, joining boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me members%ROWTYPE;
  own teams%ROWTYPE;
BEGIN
  SELECT * INTO me FROM members WHERE id = app_admin_id() AND status = 'active' AND role = 'admin';
  SELECT * INTO own FROM teams WHERE lead_id = me.id;
  IF own.id IS NULL OR NOT app_runs(me.org_id, own.id) THEN RETURN 'denied'; END IF;
  -- Two leads picking the same person at once wait here, as an owner moving them does.
  PERFORM pg_advisory_xact_lock(hashtextextended(me.org_id::text || ':teams:' || person, 0));
  IF joining THEN
    IF NOT EXISTS (
      SELECT 1 FROM members m JOIN team_members r ON r.member_id = m.id AND r.team_id = own.department_id
      WHERE m.id = person AND m.org_id = me.org_id AND m.status = 'active' AND m.role = 'employee'
    ) THEN RETURN 'denied'; END IF;
    IF EXISTS (SELECT 1 FROM team_members r JOIN teams t ON t.id = r.team_id WHERE r.member_id = person AND t.lead_id <> me.id) THEN RETURN 'taken'; END IF;
    INSERT INTO team_members (org_id, team_id, member_id) VALUES (me.org_id, own.id, person) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM team_members WHERE team_id = own.id AND member_id = person;
  END IF;
  IF FOUND THEN
    INSERT INTO audit_log (org_id, actor_id, action, target, detail)
      VALUES (me.org_id, me.id, 'member.teams_changed', 'member:' || person, CASE WHEN joining THEN 'Added to ' ELSE 'Taken off ' END || own.id);
  END IF;
  RETURN 'ok';
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_lead_department(), app_my_team(), app_start_team(text), app_pick_person(uuid, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_my_team(), app_start_team(text), app_pick_person(uuid, boolean) TO daylens_app;
