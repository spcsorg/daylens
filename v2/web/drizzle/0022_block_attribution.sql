-- Who attributed a synced block (FR-36). Null on rows from desktops that don't send it. daylens_app's SELECT on blocks covers the column.
CREATE TYPE "public"."block_attribution" AS ENUM('auto', 'corrected');--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "attribution" "block_attribution";