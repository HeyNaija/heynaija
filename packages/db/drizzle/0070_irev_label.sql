-- A moderator's label on a post (docs/adr/0049): "Unverified result: check INEC's IReV",
-- put on a post instead of removing it. Adding the column labels nothing: no post has one yet.
ALTER TABLE "posts" ADD COLUMN "moderator_label" text;--> statement-breakpoint
-- allow-breaking: no post has a label yet, so building this reads posts once and writes nothing; ADR 0045 measured 0.3 s for a million posts for a bigger index on the same table. The moderation page's list of labelled posts reads it.
CREATE INDEX "posts_moderator_label_idx" ON "posts" USING btree ("moderator_label","created_at","id") WHERE moderator_label is not null;--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check.
ALTER TABLE "posts" ADD CONSTRAINT "posts_moderator_label_check" CHECK (moderator_label in ('unverified_result')) NOT VALID;
