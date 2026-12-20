CREATE TABLE "circle_choices" (
	"circle_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"left_at" timestamp with time zone,
	"in_following" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circle_choices_circle_id_member_id_pk" PRIMARY KEY("circle_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "circles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"year" smallint,
	"merged_into" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "circles_kind_check" CHECK (kind in ('set', 'all_years')),
	CONSTRAINT "circles_year_check" CHECK ((kind = 'set') = (year is not null)),
	CONSTRAINT "circles_merged_check" CHECK (merged_into is distinct from id)
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "circle_id" uuid;--> statement-breakpoint
ALTER TABLE "circle_choices" ADD CONSTRAINT "circle_choices_circle_id_circles_id_fk" FOREIGN KEY ("circle_id") REFERENCES "public"."circles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circle_choices" ADD CONSTRAINT "circle_choices_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circles" ADD CONSTRAINT "circles_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "circles" ADD CONSTRAINT "circles_merged_into_circles_id_fk" FOREIGN KEY ("merged_into") REFERENCES "public"."circles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "circle_choices_member_idx" ON "circle_choices" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "circles_merged_into_idx" ON "circles" USING btree ("merged_into") WHERE merged_into is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "circles_set_idx" ON "circles" USING btree ("org_id","year") WHERE kind = 'set';--> statement-breakpoint
CREATE UNIQUE INDEX "circles_all_years_idx" ON "circles" USING btree ("org_id") WHERE kind = 'all_years';--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "posts" ADD CONSTRAINT "posts_circle_id_circles_id_fk" FOREIGN KEY ("circle_id") REFERENCES "public"."circles"("id") ON DELETE no action ON UPDATE no action NOT VALID;--> statement-breakpoint
-- allow-breaking: no post is in a circle yet, so building this reads posts once and writes nothing; ADR 0045 measured 0.3 s for a million posts for a bigger index on the same table. A circle's page reads its posts from it.
CREATE INDEX "posts_circle_created_idx" ON "posts" USING btree ("circle_id","created_at","id") WHERE circle_id is not null;--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "posts" ADD CONSTRAINT "posts_circle_check" CHECK ("posts"."circle_id" is null or ("posts"."community_id" is null and "posts"."gist_id" is null and "posts"."quote_post_id" is null)) NOT VALID;