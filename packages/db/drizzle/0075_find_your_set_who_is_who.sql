-- Find your set, who is who (docs/adr/0051): the name a member went by at a school
-- and their class or house, or course, shown only in that school's lists.
ALTER TABLE "member_orgs" ADD COLUMN "known_as" text;--> statement-breakpoint
ALTER TABLE "member_orgs" ADD COLUMN "class_or_course" text;