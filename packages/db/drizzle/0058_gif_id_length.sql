-- allow-breaking: the same check with ids up to 200 characters instead of 64 (KLIPY's slugs reach 85 with their search tag). Every id the old rule took still passes, so the previous release's writes and a rollback's code keep working; dropping and adding it again in one transaction leaves no gap.
ALTER TABLE "posts" DROP CONSTRAINT "posts_gif_check";--> statement-breakpoint
-- NOT VALID: every existing row already passed the stricter rule it replaces, so there is nothing to check.
ALTER TABLE "posts" ADD CONSTRAINT "posts_gif_check" CHECK ((gif_provider is null) = (gif_id is null) and (gif_alt is null or gif_id is not null) and (gif_provider is null or (gif_provider ~ '^[a-z][a-z0-9]{0,19}$' and gif_id ~ '^[A-Za-z0-9_-]{1,200}$'))) NOT VALID;
