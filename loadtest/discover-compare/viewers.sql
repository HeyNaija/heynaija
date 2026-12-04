-- Readers of different kinds among the seeded members, for the before/after
-- comparison. Only on the throwaway copy heynaija_discover.
-- lt_10 follows the 2,000 most-followed members.
insert into follows (follower_id, followee_id)
select (select id from loadtest_members where idx = 10), followee_id
from (select followee_id from follows group by 1 order by count(*) desc limit 2000) t
where followee_id <> (select id from loadtest_members where idx = 10)
on conflict do nothing;
-- lt_11 follows nobody and joined nothing.
delete from follows where follower_id = (select id from loadtest_members where idx = 11);
delete from community_memberships where member_id = (select id from loadtest_members where idx = 11);
-- lt_12 joined every community.
insert into community_memberships (community_id, member_id)
select c.id, (select id from loadtest_members where idx = 12) from communities c where c.active
on conflict do nothing;
-- lt_13 blocked the 50 authors with the most posts in the window, and muted the next 50.
insert into blocks (blocker_id, blocked_id)
select (select id from loadtest_members where idx = 13), author_id
from (select author_id from posts where created_at > now() - interval '72 hours' and reply_parent_id is null
  group by 1 order by count(*) desc limit 50) t
on conflict do nothing;
insert into mutes (muter_id, muted_id)
select (select id from loadtest_members where idx = 13), author_id
from (select author_id from posts where created_at > now() - interval '72 hours' and reply_parent_id is null
  group by 1 order by count(*) desc offset 50 limit 50) t
on conflict do nothing;
-- The readers, for measure.mjs.
\t on
\pset format unaligned
select json_agg(json_build_object(
  'id', lm.id,
  'label', 'lt_' || lm.idx || case lm.idx when 10 then ' (follows 2,000)' when 11 then ' (follows nobody)'
    when 12 then ' (every community)' when 13 then ' (blocks/mutes 100)' else '' end,
  'follows', (select count(*) from follows f where f.follower_id = lm.id),
  'communities', (select count(*) from community_memberships cm where cm.member_id = lm.id)) order by lm.idx)
from loadtest_members lm where lm.kratos and lm.idx < 20;
