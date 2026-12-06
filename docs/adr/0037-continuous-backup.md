# ADR 0037 — Continuous backup of Postgres with pgBackRest

**Date:** 5 December 2026 · **Status:** Proposed · **Roadmap:** backup-restore ·
**Related:** [ADR 0016](0016-account-deletion.md) (what backups keep after an erase),
[ADR 0036](0036-one-api-process-runs-the-jobs.md) (how deploys restart services),
[deployment/staging.md](../deployment/staging.md) (section 6),
[deployment/production.md](../deployment/production.md) (section 6)

## Context

Both databases (the app's and Kratos's) are backed up once a night by `backup.sh`:
a `pg_dump` of each, encrypted with `age` to a key kept off the server, sent to R2
and kept 30 days. Losing the server loses everything since the last one, up to a
day. A mistake (a bad migration, a wrong delete) can only be undone to the night
before, losing the good changes made since.

The scaling plan puts continuous backup first, before Postgres moves to a server
of its own: a rush of members makes a day a lot to lose.

## Decision

### pgBackRest in Postgres's own image

- **pgBackRest 2.60.1, built from source** into an image of our own,
  `infra/postgres/Dockerfile`. Alpine's package is 2.58.0, and versions before
  2.59.3 could make weak encryption keys without saying so.
- **The image stays the official Postgres 17 on Alpine.** The database files were
  written by Postgres on Alpine, and text indexes are in the order Alpine's C
  library sorts text. Under Debian's they can give wrong answers until every index
  is rebuilt.
- **It is tagged with the contents of `infra/postgres`,** like Kratos's image
  (ADR 0036). `build-images.yml` builds it only when that tag is not in the
  registry yet, and `deploy.sh` pulls it only when the server does not have it.
  So only a release that changes that folder restarts Postgres.
- **The local dev stack (`infra/compose`) keeps the plain image.**

### What is kept, and for how long

- **Postgres sends each WAL file to R2 as it is finished.** WAL is Postgres's
  record of every change. `archive_timeout` finishes a file after 60 seconds even
  if little was written, so losing the server loses about a minute of changes.
- **Every night, `backup.sh` runs `continuous-backup.sh`:** a full backup on
  Sunday nights, and on the other nights a differential one (what changed since
  the last full backup). A restore starts from one of these and replays the WAL
  after it.
- **Kept 7 days** (`CONTINUOUS_BACKUP_KEEP_DAYS`): a restore can reach any minute
  of the last 7 days. pgBackRest deletes what that does not need, but keeps the
  full backup that leads into those 7 days. So the oldest data in it is at most
  about 14 days old, inside the 30 days `/privacy` promises for backups.
- **The nightly backups stay as they are,** for 30 days. They are the copy the
  server cannot read, and they reach further back.
- **The same bucket and backups-only token** as the nightly backups, in a folder of
  its own (`/pgbackrest/staging`, `/pgbackrest/production`). No lifecycle rule on
  that folder: pgBackRest deletes its own files, and a rule could delete one a
  restore still needs.

### The key is on the server

The owner chose this over the alternatives (5 December 2026):

- **The continuous backup is encrypted (AES-256) with a passphrase in the
  server's `.env`.** pgBackRest has to read its own backup to make the nightly
  differential ones and to expire old files, so the key cannot be kept off the
  server the way the nightly backups' age key is.
- **So someone who takes over the server can read it.** They can already read the
  live databases, so this exposes only what was deleted in the last 7 to 14 days.
  The nightly backups, 30 days of them, stay readable only with the key kept off
  the server.
- **A copy of the passphrase goes in the password manager.** Without it, the
  backup cannot be read, not even to restore after losing the server.
- Not taken: a key kept off the server (pgBackRest cannot work that way), and a
  longer window (more deleted data kept readable on the server).

### Off until set up, and loud when half set up

- **With `CONTINUOUS_BACKUP_BUCKET` empty, it is off.** Postgres runs with
  `archive_mode=on` anyway. The archive command, `heynaija-pgbackrest-archive`,
  lets each WAL file go, and the nightly run says "not set up".
- **With the bucket set but another setting missing,** the archive command still
  lets WAL go. The nightly run then fails, says what is missing, and does not ping
  `BACKUP_PING_URL`, so the monitoring check alerts.
- **If R2 cannot be reached,** WAL waits on the server's disk and is sent in the
  background (`archive-async`). Past `CONTINUOUS_BACKUP_QUEUE_MAX` (2GiB), pgBackRest
  lets WAL go rather than fill the disk. Restores then cannot cross that gap until
  the next nightly backup.

### Restoring

- **`restore.sh --to '<time>'` or `--to end`.** The time must say how far it is
  from UTC (`+01` is the servers' clock and Nigerian time). pgBackRest picks the
  backup to start from only with a time written its way, so `restore.sh` rewrites
  the time into that form and refuses one with no offset.
- **It stops the whole site,** restores into Postgres's data folder (keeping files
  that already match), starts Postgres alone and waits until it has replayed the
  WAL up to that time. Then it starts the rest. If the backup does not reach that
  time, Postgres stops, and `restore.sh` says so and leaves the site stopped.
- **It asks whether this is the server members use (`live`) or a rehearsal on
  another machine (`rehearsal`).**
- **A rehearsal copy never writes to the backup.** Its changes would sit beside
  the real server's, and a later restore could follow the copy's. `restore.sh`
  marks it with a file in the data folder, `heynaija-rehearsal`, and both the
  archive command and `continuous-backup.sh` do nothing where it is.
  pgBackRest's own `--archive-mode=off` cannot do this here: our command-line
  `-c archive_mode=on` wins over what it writes.
- **After a `live` restore, it makes a full backup straight away.** The restored
  database goes on as a new branch of its history (a new timeline). No earlier
  backup leads into that branch, so pgBackRest cannot start a later restore from
  one (found in testing).

### Postgres needs an init process

`compose.yml` gives Postgres `init: true`, a small init process running first with
Postgres under it. pgBackRest sends WAL from a process that outlives the archive
command. Without an init process, that process is handed to Postgres when it ends.
Postgres takes it for one of its own that crashed, and restarts, dropping every
connection (found in testing on 5 December 2026).

`stop_grace_period` is 2 minutes, so Docker no longer cuts short Postgres's
shutdown, which writes every changed page to disk first.

## Tested

`infra/deploy/continuous-backup.test.sh` runs the real image, `continuous-backup.sh`
and `restore.sh` against MinIO standing in for R2, with stand-ins for the web
app, API and Kratos. The `Continuous backup` workflow runs it on pull requests
that change what it covers. It checks:

1. a full backup, then changes, a "mistake" and a differential backup;
2. a live restore to the minute before the mistake, of both databases;
3. a restore to the end on the new branch of history;
4. a rehearsal that sends nothing to the backup and is not backed up;
5. a time the backup does not reach, which leaves the site stopped;
6. R2 out of reach: the queue stays under its limit, and Postgres never restarts;
7. continuous backup switched off: WAL is let go and nothing is sent.

It was then checked against R2 itself, once its settings were in `.env`: on staging
on 5 December 2026, and on production on 6 December.

- `continuous-backup.sh full` made a full backup, and `pgbackrest info` said
  `status: ok`.
- `pgbackrest verify` read the whole backup and its WAL back from R2. So the
  passphrase and the backups-only token both work.
- Postgres sent new WAL to R2 on its own (2 files in 3 minutes on each server), and
  none failed (`pg_stat_archiver`).
- Postgres did not restart.

Restores were rehearsed for both servers on a throwaway server on 6 December 2026
("Rehearsing a restore" in [deployment/staging.md](../deployment/staging.md)):

- **`--to end`:** every table had as many rows as on the server at that moment
  (12,742 rows on production, 9,544 on staging). A post's page read word for word
  the same as on the site. Production's took 40 seconds.
- **`--to` a minute** (production, 00:30 UTC): the Keno rounds up to 00:30 were
  there, and none after it. Postgres stopped right before the first change after
  that minute.
- **Neither copy wrote to the backup:** no new branch of history appeared in it.
- **The nightly backups** of both servers restored too, in 9 seconds each, behind
  the server by what had changed since they were made.

## Consequences

- **The first deploy with this change restarts Postgres** on staging and on
  production (a new image and new settings). Requests fail for the few seconds
  that takes. Setting it up later restarts Postgres once more.
- **R2:** about one upload a minute while little is written (about 45,000 a
  month), and one per 16 MB of changes when busy. That is a small part of the
  million uploads a month R2 gives free. A mostly empty WAL file is compressed
  small.
- **The server's disk** holds up to `CONTINUOUS_BACKUP_QUEUE_MAX` of WAL while R2
  is away, on top of Postgres's own WAL.
- **A restore stops the site** for as long as it takes to fetch the backup and
  replay the WAL since it: at most a day of WAL, since a backup is made every night.
- **An erased member comes back** when a restore goes to a time before the erase,
  as with the nightly backups (ADR 0016, Rollback).
- **Rollback:** to switch it off, empty `CONTINUOUS_BACKUP_BUCKET` and run
  `./deploy.sh "$(git rev-parse HEAD)"`. Rolling back to a release from before
  this runs the plain `postgres:17-alpine` image again, which reads the same data
  files; Postgres restarts.
