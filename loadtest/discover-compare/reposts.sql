-- Reposts by the people the measured readers follow, on the 300 busiest posts in
-- the window, so the comparison covers "@… reposted" reasons (the seed makes no
-- reposts). Throwaway copy only; run after viewers.sql. Inserted as members do,
-- so the triggers keep posts.repost_count.
create temp table busy as
  select p.id, p.author_id, p.created_at,
    row_number() over (order by (1 + p.like_count) / power(extract(epoch from now() - p.created_at) / 3600 + 2, 1.5) desc) as n
  from posts p
  where p.reply_parent_id is null and p.gist_id is null and not p.superseded and p.deleted_at is null and p.removed_at is null
    and p.created_at > now() - interval '70 hours';
delete from busy where n > 300;
-- Picked row by row first: a random() in the join condition is worked out once.
create temp table picks as
  select distinct f.followee_id as member_id, (1 + floor(random() * 300))::int as n, random() as r
  from follows f cross join generate_series(1, 3) g
  where f.follower_id in (select id from loadtest_members where idx < 20 and kratos);
insert into reposts (member_id, post_id, created_at)
select p.member_id, b.id, b.created_at + (now() - interval '5 minutes' - b.created_at) * p.r
from picks p join busy b on b.n = p.n
where b.author_id <> p.member_id
on conflict do nothing;
