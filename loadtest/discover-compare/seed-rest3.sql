-- The rest of loadtest/seed.mjs on the throwaway copy heynaija_discover, loaded
-- without indexes and rebuilt after, because inserting through eight indexes with
-- 128 MB of shared buffers on Docker's file system took minutes per 200,000 rows.
-- The same rows as seed-rest2.sql; the indexes and keys come back with the same
-- names and definitions. Only on the copy.
\timing on
set synchronous_commit = off; set statement_timeout = 0; set work_mem = '512MB'; set maintenance_work_mem = '1GB';
set enable_nestloop = off;
-- The rows are made from ids that exist, so foreign keys hold; skip their checks.
set session_replication_role = replica;

\echo drop posts indexes
drop index posts_author_created_idx, posts_community_created_idx, posts_created_idx, posts_gist_created_idx,
  posts_quote_idx, posts_reply_parent_created_idx, posts_story_created_idx;

\echo replies 1000000-3000000
insert into posts (id, author_id, text, reply_parent_id, root_id, community_id, created_at)
select r.id, m.id, (array['Omo, this one dey hot.','Facts!','I no gree o.','Same here, honestly.','Thanks for sharing.','Which area exactly?','Can you send more details?','Lol this made my day.','Wahala.','Congrats!']::text[])[1 + floor(random() * 10)::int],
  par.id, coalesce(par.root_id, par.id), par.community_id,
  par.created_at + random() * least(interval '2 days', now() - par.created_at)
from (
  select idx, id, ((floor(200000 * power(random(), 2)))::bigint * 7919 + 13) % 200000 as aidx,
    5 * floor((idx / 5) * (1 - power(random(), 3)))::int as pidx
  from loadtest_posts where idx >= 1000000 and idx < 3000000 and idx % 5 = 4
) r
join loadtest_members m on m.idx = r.aidx
join loadtest_posts lp on lp.idx = r.pidx
join posts par on par.id = lp.id;

\echo posts indexes
CREATE INDEX posts_author_created_idx ON public.posts USING btree (author_id, created_at);
CREATE INDEX posts_community_created_idx ON public.posts USING btree (community_id, created_at);
CREATE INDEX posts_created_idx ON public.posts USING btree (created_at, id);
CREATE INDEX posts_gist_created_idx ON public.posts USING btree (gist_id, created_at, id) WHERE (gist_id IS NOT NULL);
CREATE INDEX posts_quote_idx ON public.posts USING btree (quote_post_id) WHERE (quote_post_id IS NOT NULL);
CREATE INDEX posts_reply_parent_created_idx ON public.posts USING btree (reply_parent_id, created_at, id);
CREATE INDEX posts_story_created_idx ON public.posts USING btree (story_id, created_at, id) WHERE (story_id IS NOT NULL);

\echo follows
alter table follows drop constraint follows_follower_id_followee_id_pk;
drop index follows_followee_idx;
insert into follows (follower_id, followee_id, created_at)
select distinct on (a.id, b.id) a.id, b.id, now() - random() * interval '365 days'
from (
  select floor(random() * 200000)::int as fi, ((floor(200000 * power(random(), 3)))::bigint * 7919 + 13) % 200000 as ti
  from generate_series(0, 2399999)
) x
join loadtest_members a on a.idx = x.fi
join loadtest_members b on b.idx = x.ti
where a.id <> b.id
  and not exists (select 1 from follows f where f.follower_id = a.id and f.followee_id = b.id);
alter table follows add constraint follows_follower_id_followee_id_pk primary key (follower_id, followee_id);
CREATE INDEX follows_followee_idx ON public.follows USING btree (followee_id);

\echo likes
alter table likes drop constraint likes_post_id_member_id_pk;
drop index likes_member_idx;
insert into likes (member_id, post_id, created_at)
select distinct on (po.id, m.id) m.id, po.id, po.created_at + random() * least(interval '3 days', now() - po.created_at)
from (
  select ((floor(200000 * power(random(), 1.5)))::bigint * 104729 + 7) % 200000 as mi,
    least(2999999, floor(3000000 * (1 - power(random(), 4))))::int as pi
  from generate_series(0, 9999999)
) x
join loadtest_members m on m.idx = x.mi
join loadtest_posts lp on lp.idx = x.pi
join posts po on po.id = lp.id
where not exists (select 1 from likes l where l.post_id = po.id and l.member_id = m.id);
alter table likes add constraint likes_post_id_member_id_pk primary key (post_id, member_id);
CREATE INDEX likes_member_idx ON public.likes USING btree (member_id);

set session_replication_role = origin;
\echo counts
update posts p set reply_count = c.n from (
  select r.reply_parent_id as id, count(*)::int as n from posts r join members m on m.id = r.author_id and m.active
  where r.reply_parent_id is not null and r.deleted_at is null and r.removed_at is null group by 1
) c where p.id = c.id and p.reply_count <> c.n;
update posts p set like_count = c.n from (
  select l.post_id as id, count(*)::int as n from likes l join members m on m.id = l.member_id and m.active group by 1
) c where p.id = c.id and p.like_count <> c.n;
\echo text index
CREATE INDEX posts_text_search_idx ON public.posts USING gin (to_tsvector('simple'::regconfig, text));
alter table posts enable trigger user;
alter table likes enable trigger user;
\echo analyze
vacuum analyze;
