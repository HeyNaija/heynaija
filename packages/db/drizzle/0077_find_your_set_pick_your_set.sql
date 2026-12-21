-- Find your set, picking your set (docs/adr/0051): the set a member belongs to at a
-- school when it is not the year they finished, such as the class they left early,
-- and a second set they were in there after repeating a class or an extra year.
ALTER TABLE "member_orgs" ADD COLUMN "set_year" smallint;--> statement-breakpoint
ALTER TABLE "member_orgs" ADD COLUMN "other_set_year" smallint;
