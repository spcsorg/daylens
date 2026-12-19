-- Who attributed a synced block (FR-36). Null on rows from desktops that don't send it. daylens_app's SELECT on blocks covers the column.
-- Migrations run in one transaction, so SET LOCAL ends with it. Fail fast rather than queue syncs behind a long reader.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."block_attribution" AS ENUM('auto', 'corrected');--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "attribution" "block_attribution";