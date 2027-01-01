ALTER TABLE "blocks" ADD COLUMN "counted" "tstzmultirange";
--> statement-breakpoint
-- NULL means the whole block counts. Only overlapping work needs a stored exception.
CREATE FUNCTION dashboard_recount(tenant uuid, person uuid, lo timestamptz, hi timestamptz)
RETURNS void LANGUAGE sql SET search_path = pg_catalog, public, pg_temp AS $$
  WITH pieces AS MATERIALIZED (
    SELECT b.id, CASE WHEN NOT b.deleted AND b.kind = 'work' THEN
      tstzmultirange(tstzrange(b.start, b."end")) - (
        SELECT range_agg(tstzrange(o.start, o."end")) FROM blocks o
        WHERE o.org_id = b.org_id AND o.member_id = b.member_id AND o.kind = 'work' AND NOT o.deleted
          AND o.start >= b.start AND o.start < b."end" AND (o.start > b.start OR o.id COLLATE "C" > b.id COLLATE "C")
      ) END AS counted
    FROM blocks b WHERE b.org_id = tenant AND b.member_id = person
      AND b.start < hi AND b."end" > lo AND (b.counted IS NOT NULL OR (b.kind = 'work' AND NOT b.deleted))
  )
  UPDATE blocks b SET counted = p.counted FROM pieces p WHERE b.id = p.id AND b.counted IS DISTINCT FROM p.counted
$$;
--> statement-breakpoint
SELECT dashboard_recount(org_id, member_id, min(start), max("end")) FROM blocks
WHERE kind = 'work' AND NOT deleted GROUP BY org_id, member_id;
--> statement-breakpoint
-- Sync already serializes changes to a person. Handle a whole batch, including the old range on replacement.
CREATE FUNCTION dashboard_batch() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM dashboard_recount(org_id, member_id, min(start), max("end")) FROM changed
    WHERE kind = 'work' AND NOT deleted GROUP BY org_id, member_id;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER dashboard_added AFTER INSERT ON blocks REFERENCING NEW TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION dashboard_batch();
--> statement-breakpoint
CREATE TRIGGER dashboard_removed AFTER DELETE ON blocks REFERENCING OLD TABLE AS changed FOR EACH STATEMENT EXECUTE FUNCTION dashboard_batch();
--> statement-breakpoint
CREATE FUNCTION dashboard_changed() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.kind = 'work' AND NOT OLD.deleted THEN
    PERFORM dashboard_recount(OLD.org_id, OLD.member_id, OLD.start, OLD."end");
  END IF;
  IF NEW.kind = 'work' AND NOT NEW.deleted THEN
    PERFORM dashboard_recount(NEW.org_id, NEW.member_id, NEW.start, NEW."end");
  ELSIF NEW.counted IS NOT NULL THEN
    UPDATE blocks SET counted = NULL WHERE id = NEW.id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER dashboard_changed AFTER UPDATE OF id, org_id, member_id, start, "end", kind, deleted ON blocks
  FOR EACH ROW EXECUTE FUNCTION dashboard_changed();
--> statement-breakpoint
REVOKE ALL ON FUNCTION dashboard_recount(uuid, uuid, timestamptz, timestamptz), dashboard_batch(), dashboard_changed() FROM PUBLIC;
--> statement-breakpoint
-- Evaluate viewer-only conditions once per statement. Private clients still check the individual row.
ALTER POLICY own_org ON clients USING (org_id = (SELECT app_org_id()) AND CASE WHEN private THEN app_sees_client(id) ELSE true END);
--> statement-breakpoint
ALTER POLICY hr_catalogue ON clients USING (NOT (SELECT app_hr()));
--> statement-breakpoint
ALTER POLICY own_org ON projects USING (org_id = (SELECT app_org_id()) AND client_id IN (SELECT id FROM clients));
--> statement-breakpoint
ALTER POLICY own_org ON client_teams USING (org_id = (SELECT app_org_id()) AND client_id IN (SELECT id FROM clients));
--> statement-breakpoint
ALTER POLICY own_org ON assignments USING (org_id = (SELECT app_org_id()));
--> statement-breakpoint
ALTER POLICY in_scope ON devices USING (org_id = (SELECT app_org_id()) AND member_id IN (SELECT app_visible_members()));
--> statement-breakpoint
ALTER POLICY in_scope ON client_assignments USING (org_id = (SELECT app_org_id()) AND member_id IN (SELECT app_visible_members()));
--> statement-breakpoint
ALTER POLICY in_scope ON members USING (
  id = (SELECT app_admin_id()) OR (org_id = (SELECT app_org_id()) AND (id IN (SELECT app_visible_members()) OR app_can_leave(id)))
);
--> statement-breakpoint
ALTER POLICY in_scope ON team_members USING (
  org_id = (SELECT app_org_id()) AND (member_id = (SELECT app_admin_id()) OR member_id IN (SELECT app_visible_members()) OR app_can_leave(member_id))
);
--> statement-breakpoint
-- app_runs includes grants inherited from a department. Check it once per team instead of once per person.
CREATE OR REPLACE FUNCTION app_visible_members() RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH allowed AS MATERIALIZED (
    SELECT id FROM teams WHERE org_id = (SELECT app_org_id()) AND app_runs(org_id, id)
  )
  SELECT m.id FROM members m WHERE m.org_id = (SELECT app_org_id()) AND (
    (SELECT app_runs(app_org_id(), NULL)) OR m.id IN (
      SELECT member_id FROM team_members WHERE org_id = (SELECT app_org_id()) AND team_id IN (SELECT id FROM allowed)
    )
  )
$$;
