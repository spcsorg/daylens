CREATE TABLE "folder_choices" (
	"org_id" uuid NOT NULL,
	"member_id" uuid PRIMARY KEY NOT NULL,
	"department_id" uuid,
	"client_ids" uuid[] NOT NULL
);
--> statement-breakpoint
ALTER TABLE "folder_choices" ADD CONSTRAINT "folder_choices_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_choices" ADD CONSTRAINT "folder_choices_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "folder_choices" ADD CONSTRAINT "folder_department" FOREIGN KEY ("org_id","department_id","member_id") REFERENCES "public"."team_members"("org_id","team_id","member_id") ON DELETE SET NULL ("department_id") ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE folder_choices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON folder_choices TO daylens_app;
--> statement-breakpoint
CREATE POLICY own_folders ON folder_choices FOR SELECT TO daylens_app USING (
  member_id = app_admin_id() AND EXISTS (SELECT 1 FROM members WHERE id = app_admin_id() AND status = 'active')
);
