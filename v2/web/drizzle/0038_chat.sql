CREATE TABLE "chat_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "chat_caps" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"firm_cents" integer NOT NULL,
	"person_cents" integer NOT NULL,
	CONSTRAINT "chat_caps_not_negative" CHECK ("chat_caps"."firm_cents" >= 0 and "chat_caps"."person_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "chat_calls" ADD CONSTRAINT "chat_calls_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_calls" ADD CONSTRAINT "chat_calls_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_caps" ADD CONSTRAINT "chat_caps_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "chat_calls_org_id_at_index" ON "chat_calls" USING btree ("org_id","at");
--> statement-breakpoint
-- Only the server's own connection reads or writes these. The app role gets no grant on either, so no signed-in person can see
-- who asked what it cost, or raise a cap.
ALTER TABLE chat_caps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE chat_calls ENABLE ROW LEVEL SECURITY;
