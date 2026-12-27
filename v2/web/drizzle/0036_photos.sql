-- People's photos, from the firm's own records. Everyone at the firm may see them, as in its own staff list, and nobody outside it.
CREATE TABLE "photos" (
	"member_id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"jpeg" "bytea" NOT NULL,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photos_small" CHECK (octet_length("photos"."jpeg") <= 100000)
);
--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_org_id_member_id_members_org_id_id_fk" FOREIGN KEY ("org_id","member_id") REFERENCES "public"."members"("org_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE photos ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Only the server's own connection writes one, through npm run db:load-photos.
GRANT SELECT ON photos TO daylens_app;
--> statement-breakpoint
CREATE POLICY own_org ON photos FOR SELECT TO daylens_app USING (org_id = app_org_id());
