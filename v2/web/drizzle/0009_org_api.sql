CREATE TABLE "connect_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"code_challenge" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"device_name" text NOT NULL,
	"platform" text NOT NULL,
	"app_version" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
DROP INDEX "timesheets_member_id_week_start_index";--> statement-breakpoint
ALTER TABLE "blocks" DROP CONSTRAINT "blocks_pkey";--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_member_id_id_pk" PRIMARY KEY("member_id","id");--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "name" text DEFAULT 'Computer' NOT NULL;--> statement-breakpoint
ALTER TABLE "devices" ALTER COLUMN "name" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "token_hash" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "title_sharing" text DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "connect_codes" ADD CONSTRAINT "connect_codes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_codes" ADD CONSTRAINT "connect_codes_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "devices_member_id_index" ON "devices" USING btree ("member_id");--> statement-breakpoint
CREATE UNIQUE INDEX "timesheets_member_id_week_start_index" ON "timesheets" USING btree ("member_id","week_start");--> statement-breakpoint
ALTER TABLE "devices" ADD CONSTRAINT "devices_tokenHash_unique" UNIQUE("token_hash");
