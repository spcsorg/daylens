-- Questions asked in Reports (FR-29) are logged as report.asked rows with the target ask:<admin id>. Only owners and
-- the admin who asked read them; any other audit row is read as before. lib/data/audit.ts checks the same.
DROP POLICY in_scope ON audit_log;
--> statement-breakpoint
CREATE POLICY in_scope ON audit_log FOR SELECT TO daylens_app USING (
  org_id = app_org_id() AND CASE
    WHEN target LIKE 'ask:%' THEN actor_id = app_admin_id() OR app_is_owner()
    ELSE app_can_see_audit(target)
  END
);
