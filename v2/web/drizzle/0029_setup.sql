-- Which steps of setting the firm up its owner has finished. A firm that already has hours has nothing left to set up.
ALTER TABLE "orgs" ADD COLUMN "setup" jsonb DEFAULT '{"done":[]}'::jsonb NOT NULL;--> statement-breakpoint
UPDATE orgs o SET setup = '{"done":["welcome","clients","people"]}'::jsonb WHERE EXISTS (SELECT 1 FROM blocks b WHERE b.org_id = o.id);
--> statement-breakpoint
-- Written through the existing owner_update policy on orgs.
GRANT UPDATE (setup) ON orgs TO daylens_app;
