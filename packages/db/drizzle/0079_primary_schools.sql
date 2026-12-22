-- Find your set takes nursery and primary schools (docs/adr/0056): one more kind of school.
-- allow-breaking: the list only grows, so every school the old release writes still passes; the two statements run in one transaction.
ALTER TABLE "orgs" DROP CONSTRAINT "orgs_kind_check";--> statement-breakpoint
-- allow-breaking: orgs holds about 900 schools, so checking them holds the lock for milliseconds.
ALTER TABLE "orgs" ADD CONSTRAINT "orgs_kind_check" CHECK (kind in ('primary_school', 'secondary_school', 'university', 'polytechnic', 'college_of_education'));