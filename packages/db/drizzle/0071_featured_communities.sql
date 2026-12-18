-- Featured communities (18 December 2026): a site moderator puts up to five first in every list of
-- communities, so first when a new member chooses some and first beside the feed. Naija Today starts
-- as the first, where it exists.
ALTER TABLE "communities" ADD COLUMN "featured_rank" smallint;--> statement-breakpoint
-- allow-breaking: communities has about ten rows (site moderators make each one by hand), so the write lock lasts milliseconds
CREATE UNIQUE INDEX "communities_featured_rank_idx" ON "communities" USING btree ("featured_rank") WHERE "communities"."featured_rank" is not null;--> statement-breakpoint
-- allow-breaking: one row of a table of about ten, so its lock lasts milliseconds
UPDATE "communities" SET "featured_rank" = 1 WHERE "slug" = 'naija-today' AND "active";
