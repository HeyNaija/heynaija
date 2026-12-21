-- Seeding the list of schools (docs/adr/0054): which entry of a public list the team
-- imported a school from, so running the import again never adds it twice.
ALTER TABLE "orgs" ADD COLUMN "seed_key" text;--> statement-breakpoint
-- allow-breaking: the list of schools is behind a flag that is off in production, so orgs holds a few rows and the lock lasts milliseconds; the column is new and null, so the index starts empty.
CREATE UNIQUE INDEX "orgs_seed_key_idx" ON "orgs" USING btree ("seed_key");