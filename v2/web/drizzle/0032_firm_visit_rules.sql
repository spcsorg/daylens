-- Daylens support in a firm (system design, "Every firm"). One member per firm stands for it, with an owner's view, no sign-in of its own
-- and no access outside an open visit. The app role reads neither table; the server's own connection does.
ALTER TABLE operators ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE visits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Sets who the transaction acts for. For support, it takes an open visit, and unless that visit may change things the transaction becomes
-- read only, which Postgres doesn't let anything undo before it ends. That holds for functions that skip row-level security too.
CREATE FUNCTION app_enter(person text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  tenant uuid;
  changes boolean;
BEGIN
  PERFORM set_config('app.admin_id', person, true);
  SELECT org_id INTO tenant FROM members WHERE id = nullif(person, '')::uuid AND support;
  IF tenant IS NULL THEN RETURN; END IF;
  SELECT can_change INTO changes FROM visits WHERE org_id = tenant AND ended_at IS NULL AND ends_at > clock_timestamp();
  IF changes IS NULL THEN
    PERFORM set_config('app.admin_id', '', true);
  ELSIF NOT changes THEN
    PERFORM set_config('transaction_read_only', 'on', true);
  END IF;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enter(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enter(text) TO daylens_app;
--> statement-breakpoint
-- Writes down the firm's visits whose hour ran out without anyone coming back, at the time each ended. Reading the audit log calls it.
CREATE FUNCTION app_end_visits() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  WITH ended AS (
    UPDATE visits v SET ended_at = v.ends_at FROM members m
    WHERE v.org_id = app_org_id() AND m.org_id = v.org_id AND m.support AND v.ended_at IS NULL AND v.ends_at <= clock_timestamp()
    RETURNING v.org_id, m.id AS member_id, v.ends_at
  )
  INSERT INTO audit_log (org_id, actor_id, action, target, detail, at)
  SELECT org_id, member_id, 'support.left', 'org:' || org_id, 'The hour was up', ends_at FROM ended;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_end_visits() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_end_visits() TO daylens_app;
--> statement-breakpoint
-- So every admin who reads the audit log sees who it was.
CREATE POLICY support_in_own_firm ON members FOR SELECT TO daylens_app USING (support AND org_id = app_org_id());
--> statement-breakpoint
CREATE POLICY not_support ON members AS RESTRICTIVE FOR UPDATE TO daylens_app USING (NOT support);
--> statement-breakpoint
-- Support never counts as the owner a firm has to keep.
CREATE OR REPLACE FUNCTION members_keep_an_owner() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.role = 'owner' AND OLD.status = 'active' AND NOT OLD.support AND (NEW.role <> 'owner' OR NEW.status <> 'active') THEN
    -- One owner change per org at a time, so two owners can't demote each other at once.
    PERFORM 1 FROM orgs WHERE id = OLD.org_id FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM members WHERE org_id = OLD.org_id AND id <> OLD.id AND role = 'owner' AND status = 'active' AND NOT support) THEN
      RAISE EXCEPTION 'An org needs at least one active owner' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;
