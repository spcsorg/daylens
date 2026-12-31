CREATE TABLE "project_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"week_start" date NOT NULL,
	"reason" text NOT NULL,
	"forwarded" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_request_monday" CHECK (extract(isodow from "project_requests"."week_start") = 1),
	CONSTRAINT "project_request_reason" CHECK (char_length(btrim("project_requests"."reason")) between 1 and 1000),
	CONSTRAINT "project_request_status" CHECK ("project_requests"."status" in ('pending', 'assigned', 'declined'))
);
--> statement-breakpoint
ALTER TABLE "project_requests" ADD CONSTRAINT "project_requests_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_requests" ADD CONSTRAINT "project_requests_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_request_week" ON "project_requests" USING btree ("member_id","week_start");
--> statement-breakpoint
ALTER TABLE project_requests ENABLE ROW LEVEL SECURITY;
