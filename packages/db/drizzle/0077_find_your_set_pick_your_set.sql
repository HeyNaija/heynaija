-- Find your set, picking your set (docs/adr/0051): the set a member belongs to at a
-- school when it is not the year they finished, such as the class they left early.
ALTER TABLE "member_orgs" ADD COLUMN "set_year" smallint;
