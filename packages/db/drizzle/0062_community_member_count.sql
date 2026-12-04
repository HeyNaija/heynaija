ALTER TABLE "communities" ADD COLUMN "member_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- communities.member_count is kept by the triggers below, as posts.like_count is
-- (migration 0011), so the communities list, which the shell reads on every page,
-- never counts memberships row by row. At 1M members that count read about
-- 400,000 rows a call (docs/loadtest.md).
--
-- What counts matches what readers have always been shown: memberships of active
-- members. Joining or leaving moves a community's count by one; suspending or
-- reinstating a member, or their asking for deletion and cancelling it, moves the
-- count of every community they have joined (members_active_community_counts).
-- The active check takes a share lock on the member row, so a join or leave that
-- races a suspension waits for it and is counted or not according to its outcome.
-- A membership is never moved: community_id and member_id are its key.
--
-- Statement triggers, so a bulk insert (the load-test seed) updates each
-- community once. Every change locks its community rows in slug order first
-- (byte order, as JavaScript sorts), the order the welcome flow joins them in
-- (OnboardingService.complete), so two transactions that each change several
-- counts never wait for each other in a circle.
CREATE FUNCTION community_member_count_add(ids uuid[], deltas int[]) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM communities WHERE id = ANY (ids) ORDER BY slug COLLATE "C" FOR NO KEY UPDATE;
  UPDATE communities c SET member_count = c.member_count + d.n
  FROM unnest(ids, deltas) AS d (id, n)
  WHERE c.id = d.id;
END $$;
--> statement-breakpoint
-- Joining (INSERT) or leaving (DELETE): `changed` is the rows inserted or deleted.
CREATE FUNCTION community_memberships_count() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  direction int := CASE TG_OP WHEN 'INSERT' THEN 1 ELSE -1 END;
  ids uuid[];
  deltas int[];
BEGIN
  WITH counted AS (
    SELECT m.id FROM members m WHERE m.id IN (SELECT member_id FROM changed) AND m.active FOR SHARE
  ), d AS (
    SELECT cm.community_id, direction * count(*)::int AS n FROM changed cm JOIN counted ON counted.id = cm.member_id
    GROUP BY cm.community_id
  )
  SELECT array_agg(community_id), array_agg(n) INTO ids, deltas FROM d;
  IF ids IS NOT NULL THEN
    PERFORM community_member_count_add(ids, deltas);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER community_memberships_count_insert AFTER INSERT ON community_memberships REFERENCING NEW TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION community_memberships_count();
--> statement-breakpoint
CREATE TRIGGER community_memberships_count_delete AFTER DELETE ON community_memberships REFERENCING OLD TABLE AS changed
  FOR EACH STATEMENT EXECUTE FUNCTION community_memberships_count();
--> statement-breakpoint
-- A member suspended or reinstated: every community they have joined counts them
-- or stops. Separate from members_active_counts (posts) and
-- members_active_poll_counts (polls).
CREATE FUNCTION members_active_community_counts() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ids uuid[];
BEGIN
  SELECT array_agg(community_id) INTO ids FROM community_memberships WHERE member_id = NEW.id;
  IF ids IS NOT NULL THEN
    PERFORM community_member_count_add(ids, array_fill(CASE WHEN NEW.active THEN 1 ELSE -1 END, ARRAY[cardinality(ids)]));
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER members_active_community_counts AFTER UPDATE OF active ON members
  FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active) EXECUTE FUNCTION members_active_community_counts();
--> statement-breakpoint
-- Backfill. The triggers above already exist and hold their locks on
-- community_memberships and members until this migration commits, so no join,
-- leave or suspension slips between.
-- allow-breaking: it writes one row per community and reads every membership once (0.7 s for 79,000 memberships of 200,000 members), while the ADD COLUMN above already holds communities until commit
UPDATE communities c SET member_count = d.n
FROM (
  SELECT cm.community_id, count(*)::int AS n FROM community_memberships cm JOIN members m ON m.id = cm.member_id AND m.active
  GROUP BY cm.community_id
) d
WHERE c.id = d.community_id;
