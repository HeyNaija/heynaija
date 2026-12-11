-- allow-breaking: follows_followee_created_idx below starts with the same column, so every query that used this index uses that one, before and after the deploy.
DROP INDEX "follows_followee_idx";--> statement-breakpoint
-- allow-breaking: follows is small at the pilot's size, so building this blocks new follows for well under a second; a member's followers are paged newest first from it.
CREATE INDEX "follows_followee_created_idx" ON "follows" USING btree ("followee_id","created_at","follower_id");--> statement-breakpoint
-- allow-breaking: as above; the people a member follows are paged newest first from it.
CREATE INDEX "follows_follower_created_idx" ON "follows" USING btree ("follower_id","created_at","followee_id");
