-- Odoo: owners write the connection, admins read it without the API key, and the push records which Odoo line each
-- approved line became, for the timesheets the admin can see. The key is read only by the server's own connection.
GRANT SELECT (org_id, url, database, login), INSERT, UPDATE (url, database, login, api_key) ON odoo_connections TO daylens_app;
--> statement-breakpoint
ALTER TABLE odoo_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY own_org ON odoo_connections FOR SELECT TO daylens_app USING (org_id = app_org_id());
--> statement-breakpoint
CREATE POLICY owner_insert ON odoo_connections FOR INSERT TO daylens_app WITH CHECK (org_id = app_org_id() AND app_is_owner());
--> statement-breakpoint
CREATE POLICY owner_update ON odoo_connections FOR UPDATE TO daylens_app
  USING (org_id = app_org_id() AND app_is_owner()) WITH CHECK (org_id = app_org_id() AND app_is_owner());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE (odoo_id), DELETE ON odoo_lines TO daylens_app;
--> statement-breakpoint
ALTER TABLE odoo_lines ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY in_scope ON odoo_lines FOR ALL TO daylens_app
  USING (org_id = app_org_id() AND EXISTS (SELECT 1 FROM timesheets t WHERE t.id = timesheet_id))
  WITH CHECK (org_id = app_org_id() AND EXISTS (SELECT 1 FROM timesheets t WHERE t.id = timesheet_id AND t.org_id = odoo_lines.org_id));
