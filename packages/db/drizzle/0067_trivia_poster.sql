ALTER TABLE "games"."trivia_rounds" ADD COLUMN "poster_image_id" uuid;--> statement-breakpoint
ALTER TABLE "games"."trivia_rounds" ADD COLUMN "poster_alt" text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Every existing round has no poster, so there is nothing to validate; new rows are checked.
ALTER TABLE "games"."trivia_rounds" ADD CONSTRAINT "trivia_rounds_poster_image_id_media_id_fk" FOREIGN KEY ("poster_image_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action NOT VALID;--> statement-breakpoint
-- allow-breaking: the games tables are small (Games is dark in production), so the brief write lock is harmless
CREATE INDEX "trivia_rounds_poster_idx" ON "games"."trivia_rounds" USING btree ("poster_image_id") WHERE poster_image_id is not null;
