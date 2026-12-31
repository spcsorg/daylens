ALTER TABLE "members" ADD COLUMN "manager_id" uuid;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_org_id_manager_id_members_org_id_id_fk" FOREIGN KEY ("org_id","manager_id") REFERENCES "public"."members"("org_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_no_self_manager" CHECK ("members"."manager_id" <> "members"."id");
--> statement-breakpoint
GRANT UPDATE (manager_id) ON members TO daylens_app;
