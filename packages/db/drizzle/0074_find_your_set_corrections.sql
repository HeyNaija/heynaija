-- Find your set, step 3 (docs/adr/0052): members correct the list of schools.
-- Changes and the answers to them, merges, and moderators locking a school.
CREATE TABLE "org_change_votes" (
	"change_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"side" uuid NOT NULL,
	"yes" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_change_votes_change_id_member_id_pk" PRIMARY KEY("change_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "org_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"other_org_id" uuid,
	"what" text NOT NULL,
	"target_id" uuid,
	"before" jsonb,
	"after" jsonb,
	"undoes" uuid,
	"proposed_by" uuid,
	"by_moderator" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"lapse_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "org_changes_what_check" CHECK (what in ('name', 'site', 'details', 'merge')),
	CONSTRAINT "org_changes_status_check" CHECK (status in ('waiting', 'live', 'lapsed', 'withdrawn', 'undone')),
	CONSTRAINT "org_changes_lapse_reason_check" CHECK (lapse_reason in ('expired', 'outdated', 'locked', 'merged', 'refused')),
	CONSTRAINT "org_changes_lapsed_check" CHECK ((lapse_reason is null) = (status <> 'lapsed')),
	CONSTRAINT "org_changes_merge_check" CHECK ((what = 'merge') = (other_org_id is not null) and other_org_id is distinct from org_id),
	CONSTRAINT "org_changes_decided_check" CHECK ((status = 'waiting') = (decided_at is null))
);
--> statement-breakpoint
ALTER TABLE "member_orgs" ADD COLUMN "merged_from" uuid;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "org_names" ADD COLUMN "merged_from" uuid;--> statement-breakpoint
ALTER TABLE "org_names" ADD COLUMN "copy_of" uuid;--> statement-breakpoint
ALTER TABLE "org_sites" ADD COLUMN "merged_from" uuid;--> statement-breakpoint
ALTER TABLE "org_sites" ADD COLUMN "copy_of" uuid;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "locked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "merged_into" uuid;--> statement-breakpoint
ALTER TABLE "orgs" ADD COLUMN "merged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "org_id" uuid;--> statement-breakpoint
ALTER TABLE "org_change_votes" ADD CONSTRAINT "org_change_votes_change_id_org_changes_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."org_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_change_votes" ADD CONSTRAINT "org_change_votes_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_change_votes" ADD CONSTRAINT "org_change_votes_side_orgs_id_fk" FOREIGN KEY ("side") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_changes" ADD CONSTRAINT "org_changes_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_changes" ADD CONSTRAINT "org_changes_other_org_id_orgs_id_fk" FOREIGN KEY ("other_org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_changes" ADD CONSTRAINT "org_changes_undoes_org_changes_id_fk" FOREIGN KEY ("undoes") REFERENCES "public"."org_changes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_changes" ADD CONSTRAINT "org_changes_proposed_by_members_id_fk" FOREIGN KEY ("proposed_by") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "org_change_votes_member_idx" ON "org_change_votes" USING btree ("member_id");--> statement-breakpoint
CREATE INDEX "org_changes_org_idx" ON "org_changes" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "org_changes_other_org_idx" ON "org_changes" USING btree ("other_org_id") WHERE "org_changes"."other_org_id" is not null;--> statement-breakpoint
CREATE INDEX "org_changes_waiting_idx" ON "org_changes" USING btree ("created_at") WHERE "org_changes"."status" = 'waiting';--> statement-breakpoint
CREATE INDEX "org_changes_proposed_by_idx" ON "org_changes" USING btree ("proposed_by","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "org_changes_one_waiting_idx" ON "org_changes" USING btree ("org_id","what",coalesce("target_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "org_changes"."status" = 'waiting' and "org_changes"."what" <> 'merge';--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "member_orgs" ADD CONSTRAINT "member_orgs_merged_from_orgs_id_fk" FOREIGN KEY ("merged_from") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "org_names" ADD CONSTRAINT "org_names_merged_from_orgs_id_fk" FOREIGN KEY ("merged_from") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "org_sites" ADD CONSTRAINT "org_sites_merged_from_orgs_id_fk" FOREIGN KEY ("merged_from") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "orgs" ADD CONSTRAINT "orgs_merged_into_orgs_id_fk" FOREIGN KEY ("merged_into") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "reports" ADD CONSTRAINT "reports_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE no action ON UPDATE no action NOT VALID;
--> statement-breakpoint
-- allow-breaking: the school tables are new (0072) and behind a flag that is off in production, so they hold a few rows and the lock lasts milliseconds; the column is new and null, so the index starts empty.
CREATE INDEX "org_names_merged_from_idx" ON "org_names" USING btree ("merged_from") WHERE "org_names"."merged_from" is not null;--> statement-breakpoint
-- allow-breaking: the school tables are new (0072) and behind a flag that is off in production, so they hold a few rows and the lock lasts milliseconds; the column is new and null, so the index starts empty.
CREATE INDEX "org_sites_merged_from_idx" ON "org_sites" USING btree ("merged_from") WHERE "org_sites"."merged_from" is not null;--> statement-breakpoint
-- allow-breaking: the school tables are new (0072) and behind a flag that is off in production, so they hold a few rows and the lock lasts milliseconds; the column is new and null, so the index starts empty.
CREATE INDEX "orgs_merged_into_idx" ON "orgs" USING btree ("merged_into") WHERE "orgs"."merged_into" is not null;--> statement-breakpoint
-- NOT VALID: the column is new and null in every row, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "orgs" ADD CONSTRAINT "orgs_merged_check" CHECK ((merged_into is null) = (merged_at is null) and merged_into is distinct from id) NOT VALID;
