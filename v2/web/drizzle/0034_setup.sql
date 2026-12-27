-- Which steps of setting the firm up its owner has finished. Every firm starts with none, whatever it has recorded: staff may install the
-- app before their owner has set anything up. npm run db:finish-setup marks a firm that needs no setup.
ALTER TABLE "orgs" ADD COLUMN "setup" jsonb DEFAULT '{"done":[]}'::jsonb NOT NULL;--> statement-breakpoint
-- Written through the existing owner_update policy on orgs.
GRANT UPDATE (setup) ON orgs TO daylens_app;
