CREATE TABLE "week_changes" (
	"timesheet_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "claude_codes" ADD COLUMN "changes_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "claude_connections" ADD COLUMN "changes_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "week_changes" ADD CONSTRAINT "week_changes_timesheet_id_timesheets_id_fk" FOREIGN KEY ("timesheet_id") REFERENCES "public"."timesheets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "week_changes" ADD CONSTRAINT "week_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "week_changes" ADD CONSTRAINT "week_changes_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE week_changes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON week_changes TO daylens_app;
--> statement-breakpoint
CREATE POLICY read_week_change ON week_changes FOR SELECT TO daylens_app USING (
  (member_id = app_admin_id() AND EXISTS (SELECT 1 FROM members m WHERE m.id = app_admin_id() AND m.status = 'active'))
  OR app_can_review(org_id, member_id)
  OR (org_id = app_org_id() AND app_can('approve') AND app_can_see(member_id))
);
--> statement-breakpoint
-- A reopened week is still locked. The request ends when the person can edit the week again.
CREATE FUNCTION finish_week_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM week_changes WHERE timesheet_id = NEW.id;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION finish_week_change() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER finish_week_change AFTER UPDATE OF status ON timesheets
  FOR EACH ROW WHEN (NEW.status IN ('rejected', 'draft')) EXECUTE FUNCTION finish_week_change();
--> statement-breakpoint
GRANT SELECT (changes_only) ON claude_connections, claude_codes TO daylens_app;
--> statement-breakpoint
-- Let an exporter skip approved weeks awaiting a correction without disclosing the reason.
CREATE FUNCTION app_week_change_pending(sheet uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM week_changes c JOIN timesheets t ON t.id = c.timesheet_id
    WHERE t.id = sheet AND t.status = 'approved' AND t.org_id = app_org_id()
      AND app_can('export') AND app_can_see(t.member_id)
  )
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_week_change_pending(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_week_change_pending(uuid) TO daylens_app;
