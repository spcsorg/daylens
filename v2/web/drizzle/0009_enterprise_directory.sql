ALTER TYPE "public"."member_role" ADD VALUE 'approver';--> statement-breakpoint
CREATE TABLE "client_assignments" (
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	CONSTRAINT "client_assignments_org_id_member_id_client_id_pk" PRIMARY KEY("org_id","member_id","client_id")
);
--> statement-breakpoint
ALTER TABLE "assignments" DROP CONSTRAINT "assignments_project_id_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "assignments" DROP CONSTRAINT "assignments_member_id_members_id_fk";
--> statement-breakpoint
ALTER TABLE "assignments" DROP CONSTRAINT "assignments_team_id_teams_id_fk";
--> statement-breakpoint
ALTER TABLE "projects" DROP CONSTRAINT "projects_client_id_clients_id_fk";
--> statement-breakpoint
ALTER TABLE "team_members" DROP CONSTRAINT "team_members_team_id_teams_id_fk";
--> statement-breakpoint
ALTER TABLE "team_members" DROP CONSTRAINT "team_members_member_id_members_id_fk";
--> statement-breakpoint
DROP INDEX "clients_org_id_index";--> statement-breakpoint
DROP INDEX "members_org_id_index";--> statement-breakpoint
DROP INDEX "projects_org_id_index";--> statement-breakpoint
DROP INDEX "teams_org_id_index";--> statement-breakpoint
ALTER TABLE "members" ALTER COLUMN "entra_object_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "orgs" ALTER COLUMN "entra_tenant_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_org_id_team_id_member_id_pk" PRIMARY KEY("org_id","team_id","member_id");--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "clerk_subject" text;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "approver_id" uuid;--> statement-breakpoint
ALTER TABLE "clients" ADD CONSTRAINT "clients_orgId_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_clerkSubject_unique" UNIQUE("clerk_subject");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_orgId_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_orgId_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_orgId_id_unique" UNIQUE("org_id","id");--> statement-breakpoint
ALTER TABLE "client_assignments" ADD CONSTRAINT "client_assignments_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_assignments" ADD CONSTRAINT "client_assignments_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_assignments" ADD CONSTRAINT "client_assignments_org_id_client_id_clients_org_id_id_fk" FOREIGN KEY ("org_id","client_id") REFERENCES "public"."clients"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignments" ADD CONSTRAINT "assignments_org_id_team_id_teams_org_id_id_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "public"."teams"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_org_id_approver_id_members_org_id_id_fk" FOREIGN KEY ("org_id","approver_id") REFERENCES "public"."members"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_org_id_client_id_clients_org_id_id_fk" FOREIGN KEY ("org_id","client_id") REFERENCES "public"."clients"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_org_id_team_id_teams_org_id_id_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "public"."teams"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "members_org_email" ON "members" USING btree ("org_id",lower(btrim("email")));--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_no_self_approval" CHECK ("members"."approver_id" <> "members"."id");
--> statement-breakpoint
-- Only admins and protected owners have access to the admin dashboard.
CREATE OR REPLACE FUNCTION app_org_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT org_id FROM members WHERE id = app_admin_id() AND status = 'active' AND role IN ('owner', 'admin') $$;
--> statement-breakpoint
ALTER TABLE client_assignments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON client_assignments TO daylens_app;
--> statement-breakpoint
CREATE POLICY in_scope ON client_assignments FOR SELECT TO daylens_app
  USING (org_id = app_org_id() AND app_can_see(member_id));
