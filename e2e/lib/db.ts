// Direct database access, for the two things the UI cannot do quickly: removing
// earlier runs' data, and giving the feed test more posts than the rate limits allow.
import pg from 'pg'
import { assertLocal, env, MARK } from './env.ts'

export function pool() {
  assertLocal()
  return new pg.Pool({ connectionString: env.databaseUrl, max: 2 })
}

/**
 * Removes every member these tests created, everything they did and everything
 * done to them, their invites and their Kratos identities. A member counts only
 * if their handle starts with e2e_ and their Kratos email ends in @e2e.test, so a
 * real member who picked an e2e_ handle is left alone. An erased member has
 * neither any more, so the privacy request that erased them, marked as ours, is
 * what finds them; tombstones are never picked out by their handle.
 */
export async function cleanTestData(log = (_: string) => {}) {
  const db = pool()
  try {
    const { rows } = await db.query<{ id: string }>(`select id from members where handle like $1`, [
      `${MARK.handlePrefix.replace('_', '\\_')}%`,
    ])
    const ids: string[] = []
    // Erased through our mark, and Kratos has forgotten them: ours without asking it.
    const { rows: erased } = await db.query<{ id: string }>(
      `select distinct member_id as id from privacy_requests where notes = $1 and member_id is not null`,
      [MARK.inviteNote],
    )
    for (const { id } of erased) ids.push(id)
    for (const { id } of rows) {
      if (ids.includes(id)) continue
      const res = await fetch(`${env.kratosAdminUrl}/admin/identities/${id}`)
      if (res.status === 404) {
        ids.push(id) // Kratos already forgot it; the app rows are still ours to remove.
        continue
      }
      if (!res.ok) throw new Error(`Kratos identity ${id}: ${res.status}`)
      const identity = (await res.json()) as { traits?: { email?: string } }
      if (identity.traits?.email?.endsWith(`@${MARK.emailDomain}`)) ids.push(id)
    }

    const client = await db.connect()
    try {
      await client.query('begin')
      await client.query(`create temp table e2e_m on commit drop as select unnest($1::uuid[]) as id`, [ids])
      await client.query(`create temp table e2e_g on commit drop as select id from gists where host_id in (select id from e2e_m)`)
      // A test Gist's comment section goes with it, whoever wrote the replies.
      await client.query(`create temp table e2e_p on commit drop as select id from posts where author_id in (select id from e2e_m)
         or gist_id in (select id from e2e_g)`)
      // The Arbiter's threads and results for test members' games (docs/adr/0028), and every reply under them.
      await client.query(`insert into e2e_p select p.id from posts p where (p.id in (select thread_post_id from games.chess_games
           where white_id in (select id from e2e_m) or black_id in (select id from e2e_m))
         or p.root_id in (select thread_post_id from games.chess_games
           where white_id in (select id from e2e_m) or black_id in (select id from e2e_m)))
         and p.id not in (select id from e2e_p)`)
      // The Arbiter's result posts for competitions test moderators made (phase 5), and replies under them.
      await client.query(`insert into e2e_p select p.id from posts p where (p.id in (select result_post_id from games.competitions
           where created_by in (select id from e2e_m)) or p.root_id in (select result_post_id from games.competitions
           where created_by in (select id from e2e_m)))
         and p.id not in (select id from e2e_p)`)
      // The Arbiter's Trivia threads for rounds test members hosted (phase 7), the updates to their
      // stories (a new time, the results), and the replies under any of them (answers, who was first).
      await client.query(`with t as (select thread_post_id as id from games.trivia_rounds where host_id in (select id from e2e_m)
           union select result_post_id from games.trivia_rounds where host_id in (select id from e2e_m)),
         s as (select id from t union select p.id from posts p where p.story_id in (select id from t))
         insert into e2e_p select p.id from posts p where (p.id in (select id from s) or p.root_id in (select id from s))
         and p.id not in (select id from e2e_p)`)
      // The Promise Book's entries and updates that test moderators posted as @promisebook (docs/adr/0048),
      // found through the moderation log, with every update and reply under them. Other Promise Book posts stay.
      await client.query(`with t as (select post_id as id from moderation_actions where actor_id in (select id from e2e_m)
           and action in ('promise_book_entry', 'promise_book_update') and post_id is not null)
         insert into e2e_p select p.id from posts p where (p.id in (select id from t) or p.root_id in (select id from t)
           or p.story_id in (select id from t)) and p.id not in (select id from e2e_p)`)
      // Schools test members added that nobody else is on, and nobody hid anyone at (docs/adr/0050).
      const TEST_SCHOOLS = `select id from orgs where created_by in (select id from e2e_m)
           and not exists (select 1 from member_orgs mo where mo.org_id = orgs.id)
           and not exists (select 1 from org_unknowns u where u.org_id = orgs.id)`
      const steps: [string, string][] = [
        ['notifications', `delete from notifications where recipient_id in (select id from e2e_m) or actor_id in (select id from e2e_m)
           or subject_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['gist report records', `delete from gist_report_participants where member_id in (select id from e2e_m)
           or report_id in (select id from reports where reporter_id in (select id from e2e_m) or member_id in (select id from e2e_m)
           or post_id in (select id from e2e_p) or resolved_by in (select id from e2e_m) or gist_id in (select id from e2e_g))`],
        ['moderation actions', `delete from moderation_actions where actor_id in (select id from e2e_m) or member_id in (select id from e2e_m)
           or post_id in (select id from e2e_p) or gist_id in (select id from e2e_g) or report_id in (select id from reports
           where reporter_id in (select id from e2e_m) or member_id in (select id from e2e_m) or post_id in (select id from e2e_p)
           or gist_id in (select id from e2e_g))`],
        ['reports', `delete from reports where reporter_id in (select id from e2e_m) or member_id in (select id from e2e_m)
           or post_id in (select id from e2e_p) or resolved_by in (select id from e2e_m) or gist_id in (select id from e2e_g)`],
        ['notification settings', `delete from notification_opt_outs where member_id in (select id from e2e_m)`],
        ['push subscriptions', `delete from push_subscriptions where member_id in (select id from e2e_m)`],
        ['link previews', `delete from link_previews where url like 'https://links.e2e.test/%' or url like 'https://x.com/e2e/%'`],
        ['mentions', `delete from post_mentions where member_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['hashtags', `delete from post_hashtags where post_id in (select id from e2e_p)`],
        ['poll votes', `delete from poll_votes where member_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['likes', `delete from likes where member_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['reposts', `delete from reposts where member_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['bookmarks', `delete from bookmarks where member_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['bells', `delete from profile_bells where member_id in (select id from e2e_m) or author_id in (select id from e2e_m)`],
        ['follows', `delete from follows where follower_id in (select id from e2e_m) or followee_id in (select id from e2e_m)`],
        ['blocks', `delete from blocks where blocker_id in (select id from e2e_m) or blocked_id in (select id from e2e_m)`],
        ['mutes', `delete from mutes where muter_id in (select id from e2e_m) or muted_id in (select id from e2e_m)`],
        ['community memberships', `delete from community_memberships where member_id in (select id from e2e_m)`],
        // Gists hosted by test members go whole; elsewhere a test member's row goes, and
        // who changed a role or removed someone is forgotten rather than the row deleted.
        ['gist members', `delete from gist_members where member_id in (select id from e2e_m)
           or gist_id in (select id from gists where host_id in (select id from e2e_m))`],
        ['gist role changes', `update gist_members set role_changed_by = null where role_changed_by in (select id from e2e_m)`],
        ['gist removals', `update gist_members set removed_by = null where removed_by in (select id from e2e_m)`],
        // Chess (docs/adr/0028): challenges (their notifications cascade) and Lichess accounts.
        ['chess games', `delete from games.chess_games where white_id in (select id from e2e_m) or black_id in (select id from e2e_m)`],
        ['chess challenges', `delete from games.chess_challenges where challenger_id in (select id from e2e_m) or challenged_id in (select id from e2e_m)`],
        ['lichess linking', `delete from games.lichess_link_attempts where member_id in (select id from e2e_m)`],
        ['lichess accounts', `delete from games.lichess_accounts where member_id in (select id from e2e_m)`],
        // Keno (docs/adr/0028, phase 4): tickets. The shared rounds stay.
        ['keno tickets', `delete from games.keno_tickets where member_id in (select id from e2e_m)`],
        // Trivia (phase 7): test members' answers and results, and the rounds test hosts ran with everything in them.
        ['trivia answers', `delete from games.trivia_answers where member_id in (select id from e2e_m)
           or round_id in (select id from games.trivia_rounds where host_id in (select id from e2e_m))`],
        ['trivia results', `delete from games.trivia_results where member_id in (select id from e2e_m)
           or round_id in (select id from games.trivia_rounds where host_id in (select id from e2e_m))`],
        ['trivia questions', `delete from games.trivia_questions where round_id in (select id from games.trivia_rounds where host_id in (select id from e2e_m))`],
        ['trivia rounds', `delete from games.trivia_rounds where host_id in (select id from e2e_m)`],
        // The Game Score and competitions (phase 5); competitions the test moderators made go with their entries.
        ['xp totals', `delete from games.xp_totals where member_id in (select id from e2e_m)`],
        ['competition invites', `delete from games.competition_invites where member_id in (select id from e2e_m)`],
        // Community Lichess teams (phase 6): test communities' links go, and a test member who linked one is forgotten.
        ['community teams', `delete from games.community_teams where community_id in (select id from communities where slug like 'e2e-%')`],
        ['community teams linked', `update games.community_teams set linked_by = null where linked_by in (select id from e2e_m)`],
        // Games (docs/adr/0028): competitions test members created go whole, entries and events with them.
        ['game events', `delete from games.game_events where member_id in (select id from e2e_m)
           or competition_id in (select id from games.competitions where created_by in (select id from e2e_m))`],
        ['competition entries', `delete from games.competition_entries where member_id in (select id from e2e_m)`],
        ['competitions', `delete from games.competitions where created_by in (select id from e2e_m)`],
        ['season scores', `delete from games.season_scores where member_id in (select id from e2e_m)`],
        ['game profiles', `delete from games.game_profiles where member_id in (select id from e2e_m)`],
        // Find your set (docs/adr/0050): test members' years and answers, then the schools they added that
        // nobody else is on, with their names, places, changes, merges and reports (docs/adr/0052).
        // A school someone else added years to stays, unsigned.
        ['school answers', `delete from org_change_votes where member_id in (select id from e2e_m)`],
        ['school hides', `delete from org_unknowns where member_id in (select id from e2e_m) or other_id in (select id from e2e_m)`],
        ['school years', `delete from member_orgs where member_id in (select id from e2e_m)`],
        // Circles (docs/adr/0053): test members' choices, and the circles of the schools that go. Test posts
        // in them go below with the other test posts; they let go of their circle first.
        ['circle choices', `delete from circle_choices where member_id in (select id from e2e_m)
           or circle_id in (select id from circles where org_id in (${TEST_SCHOOLS}))`],
        ['circle posts', `update posts set circle_id = null where id in (select id from e2e_p) and circle_id is not null`],
        ['circle merges', `update circles set merged_into = null where merged_into in (select id from circles where org_id in (${TEST_SCHOOLS}))`],
        ['circles', `delete from circles where org_id in (${TEST_SCHOOLS})`],
        ['school change answers', `delete from org_change_votes where change_id in (select id from org_changes
           where org_id in (${TEST_SCHOOLS}) or other_org_id in (${TEST_SCHOOLS}))`],
        ['school changes', `delete from org_changes where org_id in (${TEST_SCHOOLS}) or other_org_id in (${TEST_SCHOOLS})`],
        ['school changes kept', `update org_changes set proposed_by = null where proposed_by in (select id from e2e_m)`],
        ['school moderation', `delete from moderation_actions where org_id in (${TEST_SCHOOLS})
           or report_id in (select id from reports where org_id in (${TEST_SCHOOLS}))`],
        ['school reports', `delete from reports where org_id in (${TEST_SCHOOLS})`],
        ['school merges', `update orgs set merged_into = null, merged_at = null where merged_into in (${TEST_SCHOOLS})`],
        ['school names copied', `update org_names set merged_from = null where merged_from in (${TEST_SCHOOLS})`],
        ['school places copied', `update org_sites set merged_from = null where merged_from in (${TEST_SCHOOLS})`],
        ['school years moved', `update member_orgs set merged_from = null where merged_from in (${TEST_SCHOOLS})`],
        ['school names', `delete from org_names where org_id in (${TEST_SCHOOLS})`],
        ['school places', `delete from org_sites where org_id in (${TEST_SCHOOLS})`],
        ['schools', `delete from orgs where id in (${TEST_SCHOOLS})`],
        ['schools kept', `update orgs set created_by = null where created_by in (select id from e2e_m)`],
        ['school names kept', `update org_names set created_by = null where created_by in (select id from e2e_m)`],
        ['school places kept', `update org_sites set created_by = null where created_by in (select id from e2e_m)`],
        // A community photo points at a media row by id only, so unlink before the media goes.
        ['community photos', `update communities set photo_media_id = null where photo_media_id in (select id from media where owner_id in (select id from e2e_m))`],
        ['media', `delete from media where owner_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        // Replies by others to these posts would be orphaned; tests only reply among themselves.
        ['idea votes', `delete from idea_votes where member_id in (select id from e2e_m) or post_id in (select id from e2e_p)`],
        ['idea history', `delete from idea_status_changes where post_id in (select id from e2e_p) or moderator_id in (select id from e2e_m)`],
        ['problem details', `delete from problem_details where post_id in (select id from e2e_p)`],
        ['duplicates reopened', `update ideas set status = 'under_review', duplicate_of = null where duplicate_of in (select id from e2e_p) and post_id not in (select id from e2e_p)`],
        ['ideas', `delete from ideas where post_id in (select id from e2e_p)`],
        ['posts', `delete from posts where id in (select id from e2e_p)`],
        // After the posts: a Gist's replies point at it.
        ['gists', `delete from gists where id in (select id from e2e_g)`],
        ['invite redemptions', `delete from invite_redemptions where identity_id in (select id from e2e_m)
           or code_hash in (select code_hash from invites where note = $1)`],
        ['released handles', `delete from released_handles where member_id in (select id from e2e_m)`],
        ['profile badges', `delete from profile_badges where member_id in (select id from e2e_m)`],
        ['verifications', `delete from restricted.identity_verifications where member_id in (select id from e2e_m)
           or reviewed_by in (select id from e2e_m)`],
        ['voting memberships', `delete from restricted.governance_memberships where member_id in (select id from e2e_m)`],
        ['age records', `delete from restricted.age_assurances where member_id in (select id from e2e_m)`],
        ['governance audit', `delete from restricted.governance_audit_log where subject_id in (select id from e2e_m)`],
        ['privacy requests', `delete from privacy_requests where member_id in (select id from e2e_m) or handled_by in (select id from e2e_m)`],
        ['test communities', `delete from moderation_actions where community_id in (select id from communities where slug like 'e2e-%')`],
        ['test community memberships', `delete from community_memberships where community_id in (select id from communities where slug like 'e2e-%')`],
        ['test communities (2)', `delete from communities where slug like 'e2e-%'`],
        ['members', `delete from members where id in (select id from e2e_m)`],
        ['invites', `delete from invites where note = $1`],
      ]
      for (const [label, sql] of steps) {
        const res = await client.query(sql, sql.includes('$1') ? [MARK.inviteNote] : [])
        if (res.rowCount) log(`${label}: ${res.rowCount}`)
      }
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }

    // Kratos last: if the database step fails, the identities still say what is left.
    for (const id of ids) {
      const res = await fetch(`${env.kratosAdminUrl}/admin/identities/${id}`, { method: 'DELETE' })
      if (!res.ok && res.status !== 404) throw new Error(`Kratos delete ${id}: ${res.status}`)
    }
    if (ids.length) log(`identities: ${ids.length}`)
    return ids.length
  } finally {
    await db.end()
  }
}

/**
 * Gives `handle` `count` plain posts, one second apart, newest last. Returns their
 * ids, newest first. They are dated a day back, so they fill the member's profile
 * without pushing other tests' fresh posts out of the top of Latest.
 */
export async function seedPosts(handle: string, count: number): Promise<string[]> {
  const db = pool()
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (author_id, text, created_at)
       select m.id, 'Seeded post ' || n, now() - interval '1 day' - make_interval(secs => $2 - n)
       from members m, generate_series(1, $2::int) as n
       where m.handle = $1
       returning id`,
      [handle, count],
    )
    if (rows.length !== count) throw new Error(`no member @${handle} to seed posts for`)
    return rows.map((r) => r.id).reverse()
  } finally {
    await db.end()
  }
}

/**
 * A post by `handle` carrying a GIF from `provider`, written straight to the database: the way to
 * make one from a provider the app no longer offers (or never knew), which no composer can.
 */
export async function seedGifPost(handle: string, text: string, gif: { provider: string; id: string; alt: string }): Promise<string> {
  const db = pool()
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (author_id, text, gif_provider, gif_id, gif_alt) select id, $2, $3, $4, $5 from members where handle = $1 returning id`,
      [handle, text, gif.provider, gif.id, gif.alt],
    )
    if (!rows[0]) throw new Error(`no member @${handle} to seed a post for`)
    return rows[0].id
  } finally {
    await db.end()
  }
}

/** A post by `handle` quoting `quoteId`, written straight to the database. */
export async function seedQuotePost(handle: string, text: string, quoteId: string): Promise<string> {
  const db = pool()
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into posts (author_id, text, quote_post_id) select id, $2, $3 from members where handle = $1 returning id`,
      [handle, text, quoteId],
    )
    if (!rows[0]) throw new Error(`no member @${handle} to seed a post for`)
    return rows[0].id
  } finally {
    await db.end()
  }
}

/**
 * Takes a member's age away: with `ticked`, any date of birth goes and their "I
 * am 18 or older" statement stays; otherwise no age record is left at all.
 */
export async function forgetBirthDate(handle: string, { ticked = false } = {}) {
  const db = pool()
  try {
    const member = `(select id from members where handle = $1)`
    const { rowCount } = ticked
      ? await db.query(`update restricted.age_assurances set birth_date = null where member_id = ${member}`, [handle])
      : await db.query(`delete from restricted.age_assurances where member_id = ${member}`, [handle])
    if (!rowCount) throw new Error(`no age record for @${handle}`)
  } finally {
    await db.end()
  }
}

/**
 * Makes a member 15 by the date of birth on record, as a member already here who
 * gave such a date is kept (ADR 0020): listening to Gists, never hosting or speaking.
 */
export async function makeMinor(handle: string) {
  const db = pool()
  try {
    const { rowCount } = await db.query(
      `update restricted.age_assurances set band = 'under_18', birth_date = ((now() at time zone 'Africa/Lagos')::date - interval '15 years')::date
        where member_id = (select id from members where handle = $1) and withdrawn_at is null`,
      [handle],
    )
    if (!rowCount) throw new Error(`no age record for @${handle}`)
  } finally {
    await db.end()
  }
}

/** Dates a member's account `days` back, for rules that wait on its age (video waits VIDEO_MIN_ACCOUNT_AGE_DAYS, 7 by default). */
export async function ageAccount(handle: string, days: number) {
  const db = pool()
  try {
    const { rowCount } = await db.query('update members set created_at = now() - make_interval(days => $2) where handle = $1', [handle, days])
    if (!rowCount) throw new Error(`no member @${handle} to age`)
  } finally {
    await db.end()
  }
}

/**
 * Gives `handle` a post with a ready video, as the worker leaves one: the rows only.
 * The dev stack runs no worker, and without a scanner it would hold the video anyway,
 * so nothing is stored: a test serves `/media/videos/<mediaId>/…` itself (`page.route`).
 * The rows describe e2e/fixtures/minute-hls, made from minute.webm: one quality, 180p.
 */
export async function seedVideoPost(handle: string, text: string): Promise<{ postId: string; mediaId: string }> {
  const db = pool()
  const client = await db.connect()
  try {
    await client.query('begin')
    const { rows: [post] } = await client.query<{ id: string; author_id: string }>(
      `insert into posts (author_id, text) select id, $2 from members where handle = $1 returning id, author_id`,
      [handle, text],
    )
    if (!post) throw new Error(`no member @${handle} to seed a video for`)
    const { rows: [video] } = await client.query<{ id: string }>(
      `insert into media (owner_id, kind, status, content_type, bytes, width, height, post_id, position, ready_at)
       values ($1, 'post_video', 'ready', 'video/webm', 46306, 320, 180, $2, 0, now()) returning id`,
      [post.author_id, post.id],
    )
    await client.query(
      `insert into video_details (media_id, duration_ms, width, height, scan_result, poster_key)
       values ($1, 60008, 320, 180, 'clear', $2)`,
      [video!.id, `videos/${video!.id}/poster.webp`],
    )
    await client.query(`insert into video_renditions (media_id, height, width, bytes, bitrate_kbps) values ($1, 180, 320, 111714, 16)`, [video!.id])
    await client.query('commit')
    return { postId: post.id, mediaId: video!.id }
  } catch (err) {
    await client.query('rollback')
    throw err
  } finally {
    client.release()
    await db.end()
  }
}

/** A wide conversation plus a branch through two deleted intermediate replies. */
export async function seedThread(handle: string) {
  const db = pool()
  const client = await db.connect()
  try {
    await client.query('begin')
    const { rows: authors } = await client.query<{ id: string }>('select id from members where handle = $1', [handle])
    const author = authors[0]?.id
    if (!author) throw new Error(`no member @${handle} to seed a conversation for`)
    const { rows: roots } = await client.query<{ id: string }>(
      "insert into posts (author_id, text, created_at) values ($1, $2, now() - interval '1 day') returning id",
      [author, `Thread fixture from ${handle}`],
    )
    const root = roots[0]!.id
    const { rows: replies } = await client.query<{ id: string; text: string }>(
      `insert into posts (author_id, text, reply_parent_id, root_id, created_at)
       select $1, 'Thread reply ' || lpad(n::text, 2, '0') || ' from ' || $3, $2, $2,
         now() - interval '1 day' + make_interval(secs => n)
       from generate_series(1, 25) as n returning id, text`,
      [author, root, handle],
    )
    const first = replies.find((r) => r.text.startsWith('Thread reply 01 '))!.id
    const bridgeParent = replies.find((r) => r.text.startsWith('Thread reply 02 '))!.id
    const { rows: nested } = await client.query<{ id: string; text: string }>(
      `insert into posts (author_id, text, reply_parent_id, root_id, created_at)
       select $1, 'Nested reply ' || n || ' from ' || $4, $2, $3,
         now() - interval '1 day' + make_interval(secs => 30 + n)
       from generate_series(1, 2) as n returning id, text`,
      [author, first, root, handle],
    )
    const { rows: bridges } = await client.query<{ id: string }>(
      `insert into posts (author_id, text, reply_parent_id, root_id, deleted_at)
       values ($1, 'Deleted bridge content must not appear', $2, $3, now()) returning id`,
      [author, bridgeParent, root],
    )
    const bridge = bridges[0]!.id
    const { rows: nextBridges } = await client.query<{ id: string }>(
      `insert into posts (author_id, text, reply_parent_id, root_id, removed_at)
       values ($1, 'Moderated bridge content must not appear', $2, $3, now()) returning id`,
      [author, bridge, root],
    )
    const nextBridge = nextBridges[0]!.id
    const survivorText = `Surviving reply from ${handle}`
    const { rows: survivors } = await client.query<{ id: string }>(
      `insert into posts (author_id, text, reply_parent_id, root_id)
       values ($1, $2, $3, $4) returning id`,
      [author, survivorText, nextBridge, root],
    )
    await client.query('commit')
    return { root, first, replies: replies.map((r) => r.id), nested: nested.map((r) => r.id), bridgeParent, bridge, nextBridge, survivor: survivors[0]!.id, survivorText }
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
    await db.end()
  }
}

/**
 * Makes a member's sign-in look `minutes` old, so Kratos asks them to verify it is
 * them again before a change in Settings (privileged_session_max_age is 15m).
 */
export async function ageSignIn(handle: string, minutes: number) {
  assertLocal()
  // Kratos keeps its tables in its own database on the same server.
  const kratos = new pg.Client({ connectionString: env.databaseUrl!.replace(/\/[^/?]+(\?|$)/, '/kratos$1') })
  await kratos.connect()
  try {
    const { rowCount } = await kratos.query(
      `update sessions set authenticated_at = now() - make_interval(mins => $2)
       where identity_id = (select id from identities where traits->>'handle' = $1) and active`,
      [handle, minutes],
    )
    if (!rowCount) throw new Error(`no active Kratos session for @${handle}`)
  } finally {
    await kratos.end()
  }
}

/**
 * The card of a post on X (docs/adr/0058), as if X's embed service had answered:
 * the tests never ask X itself. Use an address under https://x.com/e2e/, which cleaning removes.
 */
export async function seedXPostPreview(url: string, { name, handle, words, hasMedia = false }: { name: string; handle: string; words: string | null; hasMedia?: boolean }) {
  if (!url.startsWith('https://x.com/e2e/')) throw new Error('seed posts on X only for https://x.com/e2e/')
  const db = pool()
  try {
    await db.query(
      `insert into link_previews (url, status, kind, title, highlight, description, site_name, posted_at, has_media, fetched_at)
       values ($1, 'ready', 'post', $2, $3, $4, 'X', '2024-10-13T12:33:11Z', $5, now())`,
      [url, name, handle, words, hasMedia],
    )
  } finally {
    await db.end()
  }
}

/**
 * Gives an address a ready preview card without the page being fetched: the API
 * (rightly) refuses to read pages from this machine, and tests cannot reach the
 * internet. Use an address under https://links.e2e.test/, which cleaning removes.
 */
export async function seedLinkPreview(url: string, { title, description }: { title: string; description: string }) {
  if (!url.startsWith('https://links.e2e.test/')) throw new Error('seed previews only for https://links.e2e.test/')
  const db = pool()
  try {
    await db.query(
      `insert into link_previews (url, status, title, description, site_name, fetched_at) values ($1, 'ready', $2, $3, 'E2E News', now())
       on conflict (url) do update set status = 'ready', title = $2, description = $3, fetched_at = now()`,
      [url, title, description],
    )
  } finally {
    await db.end()
  }
}

/**
 * Makes what has happened to `handle` so far look `minutes` old, so the email job
 * treats it as ready to send instead of waiting out its real delay (five minutes).
 */
export async function ageNotifications(handle: string, minutes = 10) {
  const db = pool()
  try {
    const { rowCount } = await db.query(
      `update notifications set created_at = created_at - make_interval(mins => $2)
       where recipient_id = (select id from members where handle = $1)`,
      [handle, minutes],
    )
    if (!rowCount) throw new Error(`no notifications for @${handle} to age`)
  } finally {
    await db.end()
  }
}

/** Waits until the email job has dealt with every notification `handle` has: sent, or passed over. */
export async function waitForEmailJob(handle: string, timeoutMs = 90_000) {
  const db = pool()
  try {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const { rows } = await db.query<{ waiting: number; total: number }>(
        `select count(*) filter (where n.email_settled_at is null)::int as waiting, count(*)::int as total
         from notifications n join members m on m.id = n.recipient_id where m.handle = $1`,
        [handle],
      )
      if (rows[0]!.total > 0 && rows[0]!.waiting === 0) return
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error(`the email job did not deal with @${handle}'s notifications within ${timeoutMs / 1000}s`)
  } finally {
    await db.end()
  }
}

/** Waits until the push job has dealt with every notification `handle` has: pushed, or passed over. */
export async function waitForPushJob(handle: string, timeoutMs = 60_000) {
  const db = pool()
  try {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const { rows } = await db.query<{ waiting: number; total: number }>(
        `select count(*) filter (where n.push_settled_at is null)::int as waiting, count(*)::int as total
         from notifications n join members m on m.id = n.recipient_id where m.handle = $1`,
        [handle],
      )
      if (rows[0]!.total > 0 && rows[0]!.waiting === 0) return
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error(`the push job did not deal with @${handle}'s notifications within ${timeoutMs / 1000}s`)
  } finally {
    await db.end()
  }
}

/** How many browsers `handle`'s notifications are pushed to. */
export async function pushSubscriptionCount(handle: string): Promise<number> {
  const db = pool()
  try {
    const { rows } = await db.query<{ count: number }>(
      `select count(*)::int as count from push_subscriptions s join members m on m.id = s.member_id where m.handle = $1`,
      [handle],
    )
    return rows[0]!.count
  } finally {
    await db.end()
  }
}

/** How many videos `handle` has started to upload: none until the composer sends one. */
export async function videoUploadCount(handle: string): Promise<number> {
  const db = pool()
  try {
    const { rows } = await db.query<{ count: number }>(
      `select count(*)::int as count from media v join members m on m.id = v.owner_id where m.handle = $1 and v.kind = 'post_video'`,
      [handle],
    )
    return rows[0]!.count
  } finally {
    await db.end()
  }
}

/**
 * The post pinned at the top of a community (by id), or null. For a test that
 * pins one in a real community to put back what was there before.
 */
export async function communityPin(slug: string): Promise<string | null> {
  const db = pool()
  try {
    const { rows } = await db.query<{ id: string | null }>('select pinned_post_id as id from communities where slug = $1', [slug])
    return rows[0]?.id ?? null
  } finally {
    await db.end()
  }
}

export async function setCommunityPin(slug: string, postId: string | null) {
  const db = pool()
  try {
    await db.query('update communities set pinned_post_id = $2 where slug = $1', [slug, postId])
  } finally {
    await db.end()
  }
}

/** A community of its own, so a test can change its photo without touching a real one. Removed by cleanTestData. */
export async function createCommunity(slug: string, name: string) {
  if (!slug.startsWith('e2e-')) throw new Error('test communities have slugs starting e2e-')
  const db = pool()
  try {
    await db.query(`insert into communities (slug, name, description) values ($1, $2, 'Made by an end-to-end test.') on conflict do nothing`, [slug, name])
  } finally {
    await db.end()
  }
}
