-- Leave from Odoo. Only the server's own connection writes it; an owner may let go of it when the firm moves to another Odoo. Leave the last
-- run couldn't find there can be changed, which makes it Daylens's own, or removed.
CREATE POLICY not_from_odoo_insert ON leave AS RESTRICTIVE FOR INSERT TO daylens_app WITH CHECK (odoo_id IS NULL);
--> statement-breakpoint
CREATE POLICY not_from_odoo_update ON leave AS RESTRICTIVE FOR UPDATE TO daylens_app USING (odoo_id IS NULL OR odoo_unsure OR app_is_owner()) WITH CHECK (odoo_id IS NULL);
--> statement-breakpoint
CREATE POLICY not_from_odoo_delete ON leave AS RESTRICTIVE FOR DELETE TO daylens_app USING (odoo_id IS NULL OR odoo_unsure);
--> statement-breakpoint
-- What went wrong and who was left out are read on the server's own connection, for owners only.
GRANT SELECT (leave_sync, leave_synced_at), UPDATE (leave_sync) ON odoo_connections TO daylens_app;
--> statement-breakpoint
DROP FUNCTION app_leave(date, date);
--> statement-breakpoint
CREATE FUNCTION app_leave(first date, last date)
RETURNS TABLE (id uuid, "orgId" uuid, "memberId" uuid, type text, "startsOn" text, "endsOn" text, "fromOdoo" boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT l.id, l.org_id, l.member_id, CASE WHEN app_can_leave(l.member_id) THEN l.type ELSE 'Away' END, l.starts_on::text, l.ends_on::text, l.odoo_id IS NOT NULL AND NOT l.odoo_unsure
  FROM leave l
  WHERE l.org_id = app_org_id() AND l.starts_on <= last AND l.ends_on >= first AND (app_can_see(l.member_id) OR app_can_leave(l.member_id))
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave(date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave(date, date) TO daylens_app;
