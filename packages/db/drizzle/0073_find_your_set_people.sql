-- Find your set, step 2 (docs/adr/0051): "I don't know this person", which hides
-- someone from one member's lists of people at one school.
CREATE TABLE "org_unknowns" (
	"member_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"other_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_unknowns_member_id_org_id_other_id_pk" PRIMARY KEY("member_id","org_id","other_id")
);
--> statement-breakpoint
ALTER TABLE "org_unknowns" ADD CONSTRAINT "org_unknowns_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_unknowns" ADD CONSTRAINT "org_unknowns_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_unknowns" ADD CONSTRAINT "org_unknowns_other_id_members_id_fk" FOREIGN KEY ("other_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "org_unknowns_other_idx" ON "org_unknowns" USING btree ("other_id","org_id");