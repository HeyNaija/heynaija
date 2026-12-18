CREATE TABLE "gist_reminders" (
	"gist_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gist_reminders_gist_id_member_id_pk" PRIMARY KEY("gist_id","member_id")
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "gist_id" uuid;--> statement-breakpoint
ALTER TABLE "gist_reminders" ADD CONSTRAINT "gist_reminders_gist_id_gists_id_fk" FOREIGN KEY ("gist_id") REFERENCES "public"."gists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gist_reminders" ADD CONSTRAINT "gist_reminders_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gist_reminders_member_idx" ON "gist_reminders" USING btree ("member_id");--> statement-breakpoint
-- NOT VALID: every existing row has a null gist_id, so there is nothing to check; new rows are checked as they are written.
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_gist_id_gists_id_fk" FOREIGN KEY ("gist_id") REFERENCES "public"."gists"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
-- allow-breaking: gists is small (one row per Gist ever held) and nothing is scheduled yet, so the partial index starts empty and builds in well under a second
CREATE INDEX "gists_scheduled_idx" ON "gists" USING btree ("scheduled_for") WHERE status = 'scheduled';--> statement-breakpoint
-- allow-breaking: gist_id was added above, so the index starts empty, but building it still scans every notifications row once, under the lock ADD COLUMN already holds until this migration commits; a few seconds at this table size
CREATE UNIQUE INDEX "notifications_gist_once_idx" ON "notifications" USING btree ("gist_id","recipient_id","detail") WHERE kind = 'gist_reminder' and detail <> 'moved';--> statement-breakpoint
-- allow-breaking: gist_id was added above, so the index starts empty, but building it still scans every notifications row once, under the lock ADD COLUMN already holds until this migration commits; a few seconds at this table size
CREATE INDEX "notifications_gist_idx" ON "notifications" USING btree ("gist_id") WHERE gist_id is not null;