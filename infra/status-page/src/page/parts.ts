// What each box of the tree is, in plain words, for everyone who opens the page.
// Every sentence was checked against the repository on 9 December 2026. Only facts that
// are always true go here; the numbers that change come from the reports, in model.ts.
// When a part changes, change its words here. Where each part's words come from:
//
// - cf, nginx: infra/deploy/nginx/heynaija.conf.template, docs/deployment/production.md
//   and staging.md (DNS, origin pulls), docs/safety/abuse-material-scanning.md;
// - proxy, standin: infra/deploy/proxy/nginx.conf, deploy.sh, ADR 0041;
// - main: infra/deploy/compose.yml, ADR 0036, production.md (WEB_WORKERS, API_WORKERS);
// - kratos: compose.yml (Kratos's settings), ADR 0035, kratos-cleanup.sh;
// - pg: packages/db/src/schema.ts, scripts/migrations.mjs, AGENTS.md;
// - redis: apps/api/src/rate-limit.ts, auth/session-cache.ts, email/sign-in-mail.ts;
// - livekit: docs/deployment/livekit.md, infra/livekit/compose.yml, ADR 0017,
//   apps/api/src/gists/livekit-room-service.ts;
// - cbk, nbk: ADR 0037, compose.yml (pgBackRest), backup.sh;
// - vw: apps/api/src/video/video-processor.ts and hls.ts, docs/safety/video-scanning.md,
//   production.md (the video worker's server).

import type { PartId } from './layout'

export interface Part {
  name: string
  /** Two letters in the round icon. */
  code: string
  /** A few words: what kind of part it is. */
  kind: string
  about: string
  /** Facts that are always true. */
  facts: [string, string][]
  /** Drawn in the storage tone (Cloudflare R2). */
  storage?: boolean
}

export const PARTS: Record<PartId, Part> = {
  cf: {
    name: 'Cloudflare',
    code: 'CF',
    kind: 'network edge',
    about:
      "Every visit to heynaija.ng reaches Cloudflare first. It keeps copies of pictures and code files in its data centres, so they reach you faster. It also stores members' pictures and videos, in its R2 storage. Then it passes the rest of each visit to our server, whose own address stays hidden.",
    facts: [
      ['Every request to heynaija.ng', 'passes through it, except the live sound in Gists'],
      ['Keeps copies of', 'pictures and code files'],
      ['Checks the pictures it serves', 'against known abuse material'],
      ['If Cloudflare is down', 'heynaija.ng and this page are down too'],
    ],
  },
  nginx: {
    name: 'nginx',
    code: 'NG',
    kind: 'front door',
    about:
      "The front door on our server. It only lets in connections that carry Cloudflare's certificate, so nobody can reach the site around Cloudflare. It limits how many sign-in and sign-up forms one network address can send. Then it hands pages and app requests to the proxy, and fetches pictures from storage.",
    facts: [
      ['Lets in', 'only connections that come through Cloudflare'],
      ['Sign-in forms from one network address', '120 at once, then one a second'],
      ['Changed by', 'a person, by hand: deploys never change it'],
    ],
  },
  proxy: {
    name: 'proxy',
    code: 'PX',
    kind: 'copy switch',
    about:
      'Decides which copy of HeyNaija answers you. It looks for one small file on every request. While the file is there, the stand-in copy answers. Otherwise the main copy does. So a switch needs no restart and closes no connection.',
    facts: [
      ['Switches', 'twice in a normal deploy'],
      ['Restarted by a deploy', 'no, unless its own image or ports change'],
      ['Counts', 'requests and how long they take, for this page; it writes no log of them'],
      ['Tested on staging', '10 deploys in a row, 7,728 requests, none failed (8 December 2026)'],
    ],
  },
  main: {
    name: 'main copy',
    code: 'M',
    kind: 'web app and API',
    about:
      'The copy of HeyNaija that answers almost all the time. Its web app draws the pages you see in a browser. Its API answers the site and the Android and iPhone apps. The API also runs the background jobs, such as emails, push notifications and games.',
    facts: [
      ['Web app', 'Next.js'],
      ['API', 'NestJS, on Node.js'],
      ['Processes', '4 web app and 4 API on production; 1 of each on staging'],
      ['Background jobs', 'all but videos, which the video worker runs'],
    ],
  },
  standin: {
    name: 'stand-in copy',
    code: 'S',
    kind: 'deploy copy',
    about:
      'Runs only during a deploy. The new release starts here first. Once it answers, the proxy sends every new request to it while the main copy is replaced. Then requests go back to the new main copy, and the stand-in is stopped and removed.',
    facts: [
      ['Runs', 'only during a deploy'],
      ['Settings', "the same as the main copy's"],
      ['If a deploy stops half way', 'it keeps answering until the next deploy puts the main copy back'],
    ],
  },
  kratos: {
    name: 'Kratos',
    code: 'KR',
    kind: 'sign-in',
    about:
      'Our sign-in service. You sign in with a code sent to your email, or with Google. The iPhone app also offers Sign in with Apple. Kratos makes each code and checks it; the API sends the email. Members have no passwords, so there are none to leak.',
    facts: [
      ['Ways to sign in', 'email code, Google; Apple in the iPhone app'],
      ['Member passwords', 'none'],
      ['A sign-in code lasts', '15 minutes'],
      ['Copies of sign-in emails kept', '7 days'],
    ],
  },
  pg: {
    name: 'Postgres',
    code: 'PG',
    kind: 'database',
    about:
      "The database. It holds members' accounts and profiles, posts and replies, communities, follows, likes and notifications. Both copies share it, and Kratos keeps its accounts here too, in a database of its own. A release changes it while the older release is still answering, so changes add to it. Removing anything needs a written reason, and a check refuses a change without one.",
    facts: [
      ['Databases', "two: HeyNaija's and the sign-in service's"],
      ['Shared by', 'both copies'],
      ['Pictures and videos', 'not here: they are in Cloudflare R2'],
      ['A change that removes something', 'needs a written reason'],
    ],
  },
  redis: {
    name: 'Redis',
    code: 'RD',
    kind: 'queues and limits',
    about:
      'Fast, short-lived memory. It holds the job queues for emails, push notifications, videos and more. It counts how often each member or network address posts, searches or asks for sign-in codes. It also remembers, for 30 seconds at a time, which member each sign-in belongs to, so the API need not ask Kratos on every request.',
    facts: [
      ['Holds', 'job queues, limit counters, a short note of who is signed in'],
      ['The sign-in note keeps', 'a fingerprint of your sign-in cookie, never the cookie'],
      ["A sign-in code's email", 'removed from the queue once it is sent'],
    ],
  },
  livekit: {
    name: 'LiveKit',
    code: 'LK',
    kind: 'live audio',
    about:
      "Carries the live sound in Gists, HeyNaija's live audio rooms. Your browser or app connects to it directly, not through Cloudflare, because Cloudflare's proxy cannot carry live audio. Only the API can open a room, and the API tells LiveKit who may speak. LiveKit runs on a server of its own and keeps no recordings.",
    facts: [
      ['Reached', 'directly, not through Cloudflare'],
      ['Everyone joins as', 'a listener, until the host lets them speak'],
      ['If your network blocks it', 'the sound goes through a relay on the usual web port'],
      ['Checked by this page', 'from outside, once a minute'],
    ],
  },
  cbk: {
    name: 'continuous backup',
    code: 'R2',
    kind: 'backup in R2',
    storage: true,
    about:
      'Every change to the database is sent to Cloudflare R2 within about a minute. A restore can go back to any minute of the last 7 days, for example to just before a mistake. If R2 cannot be reached, the changes wait on the server and are sent later. This backup is locked with a key kept on the server, because the backup tool needs to read it.',
    facts: [
      ['Sent', 'within about a minute of each change'],
      ['Restore to', 'any minute of the last 7 days'],
      ['Covers', 'both databases'],
      ['Locked with', 'a key kept on the server'],
    ],
  },
  nbk: {
    name: 'nightly backup',
    code: 'R2',
    kind: 'backup in R2',
    storage: true,
    about:
      'Once a night, a full copy of both databases is locked and sent to Cloudflare R2. Only a key kept off the server can open it. So even someone who broke into the server could not read these copies. Each copy is kept for 30 days, then deleted.',
    facts: [
      ['Every', 'night'],
      ['Covers', 'both databases'],
      ['Locked with', 'a key that is never on the server'],
      ['Kept', '30 days'],
    ],
  },
  vw: {
    name: 'video worker',
    code: 'VW',
    kind: 'video processing',
    about:
      'Gets uploaded videos ready to play. First it checks each video against known abuse material. Only when that check is clear does it turn the video into streams at up to four qualities, from 240p to 720p, so the player can pick one your connection can carry. A video that has not passed the check is never shown.',
    facts: [
      ['Checks', 'every video, before it is shown'],
      ['Checks the sound', 'no, only the pictures'],
      ['On production it reaches', 'only the database and Redis, over a private link'],
    ],
  },
}
