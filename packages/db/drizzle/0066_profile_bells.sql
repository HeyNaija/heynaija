-- The bell on profiles (docs/adr/0047): a member who follows someone may ask to
-- be told about each of their new posts. Adding these tells nobody anything:
-- nobody has a bell on yet.
CREATE TABLE "profile_bells" (
	"author_id" uuid NOT NULL,
	"member_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_bells_author_id_member_id_pk" PRIMARY KEY("author_id","member_id")
);
--> statement-breakpoint
-- allow-breaking: the check comes straight back below with one more kind, in this same transaction, so nothing the previous release writes is ever unchecked or refused
ALTER TABLE "notification_opt_outs" DROP CONSTRAINT "notification_opt_outs_kind_check";--> statement-breakpoint
ALTER TABLE "profile_bells" ADD CONSTRAINT "profile_bells_author_id_members_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_bells" ADD CONSTRAINT "profile_bells_member_id_members_id_fk" FOREIGN KEY ("member_id") REFERENCES "public"."members"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "profile_bells_member_idx" ON "profile_bells" USING btree ("member_id");--> statement-breakpoint
-- NOT VALID: every existing row holds one of the kinds allowed before, all of which are still allowed, so there is nothing to check.
ALTER TABLE "notification_opt_outs" ADD CONSTRAINT "notification_opt_outs_kind_check" CHECK (kind in ('reply', 'like', 'repost', 'quote', 'mention', 'follow', 'story_update', 'chess_challenge', 'chess_game_started', 'community_announcement', 'new_post')) NOT VALID;
