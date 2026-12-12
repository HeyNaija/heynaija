-- Games on profiles (docs/adr/0028, 12 December 2026): off for everyone, members who linked Lichess before today too.
ALTER TABLE "members" ADD COLUMN "show_games_on_profile" boolean DEFAULT false NOT NULL;
