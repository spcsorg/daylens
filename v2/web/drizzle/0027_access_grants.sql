CREATE TYPE "public"."access_level" AS ENUM('statistics', 'everything');--> statement-breakpoint
CREATE TABLE "access_grants" (
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"team_id" uuid,
	"level" "access_level" NOT NULL,
	CONSTRAINT "access_grants_orgId_memberId_teamId_unique" UNIQUE NULLS NOT DISTINCT("org_id","member_id","team_id")
);
--> statement-breakpoint
ALTER TABLE "team_members" ALTER COLUMN "is_admin_scope" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "can_leave" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "can_approve" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "can_export" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "can_add" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "lead_id" uuid;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN "department_id" uuid;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_org_id_team_id_teams_org_id_id_fk" FOREIGN KEY ("org_id","team_id") REFERENCES "public"."teams"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_org_id_lead_id_members_org_id_id_fk" FOREIGN KEY ("org_id","lead_id") REFERENCES "public"."members"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_org_id_department_id_teams_org_id_id_fk" FOREIGN KEY ("org_id","department_id") REFERENCES "public"."teams"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_leadId_unique" UNIQUE("lead_id");--> statement-breakpoint
ALTER TABLE "teams" ADD CONSTRAINT "teams_lead_in_department" CHECK (("teams"."lead_id" is null) = ("teams"."department_id" is null));