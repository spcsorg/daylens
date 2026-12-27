CREATE TABLE "claude_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"challenge" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "claude_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"access_hash" text NOT NULL,
	"access_expires" timestamp with time zone NOT NULL,
	"refresh_hash" text NOT NULL,
	"refresh_expires" timestamp with time zone NOT NULL,
	"previous_hash" text,
	"rotated_at" timestamp with time zone,
	"connected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "claude_connections_accessHash_unique" UNIQUE("access_hash"),
	CONSTRAINT "claude_connections_refreshHash_unique" UNIQUE("refresh_hash")
);
--> statement-breakpoint
CREATE TABLE "waiting_clients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"name" text NOT NULL,
	"project" text NOT NULL,
	"team_id" uuid,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "waiting_clients_length" CHECK (char_length("waiting_clients"."name") between 1 and 120 and char_length("waiting_clients"."project") <= 120)
);
--> statement-breakpoint
ALTER TABLE "claude_codes" ADD CONSTRAINT "claude_codes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_codes" ADD CONSTRAINT "claude_codes_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_connections" ADD CONSTRAINT "claude_connections_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_connections" ADD CONSTRAINT "claude_connections_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_clients" ADD CONSTRAINT "waiting_clients_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_clients" ADD CONSTRAINT "waiting_clients_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "waiting_clients" ADD CONSTRAINT "waiting_clients_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "waiting_clients_once" ON "waiting_clients" USING btree ("member_id",lower("name"),lower("project"));
--> statement-breakpoint
-- Codes and tokens are read and written by the server's own connection. The app role only shows a person that they are
-- connected and disconnects them; it can't read a hash.
ALTER TABLE claude_codes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT (org_id, member_id), DELETE ON claude_codes TO daylens_app;
--> statement-breakpoint
CREATE POLICY own ON claude_codes FOR ALL TO daylens_app USING (org_id = app_org_id() AND member_id = app_admin_id());
--> statement-breakpoint
ALTER TABLE claude_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT (id, org_id, member_id, connected_at, refresh_expires), DELETE ON claude_connections TO daylens_app;
--> statement-breakpoint
CREATE POLICY own ON claude_connections FOR ALL TO daylens_app USING (org_id = app_org_id() AND member_id = app_admin_id());
--> statement-breakpoint
-- A waiting list belongs to the person Claude sent it for: nobody else in the firm reads or adds it.
ALTER TABLE waiting_clients ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON waiting_clients TO daylens_app;
--> statement-breakpoint
CREATE POLICY own ON waiting_clients FOR ALL TO daylens_app
  USING (org_id = app_org_id() AND member_id = app_admin_id())
  WITH CHECK (org_id = app_org_id() AND member_id = app_admin_id() AND (team_id IS NULL OR app_can_assign(NULL, team_id)));
