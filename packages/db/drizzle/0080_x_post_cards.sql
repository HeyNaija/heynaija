ALTER TABLE "link_previews" ADD COLUMN "posted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "link_previews" ADD COLUMN "has_media" boolean DEFAULT false NOT NULL;