# Running the service

This page is for whoever runs a HeyNaija server. It covers the roles that only the
command line can give, new communities, the list of schools, and how members' pictures are stored. Setting up a server is
in [deployment/](deployment/staging.md).

The commands below are for your own machine. On a server, run the same command inside
the API container. For example, `pnpm mod:grant ada` becomes:

```bash
docker compose exec api node dist/cli/moderator.js grant ada
```

The staging guide's [Day to day](deployment/staging.md#day-to-day) table has more of
these.

## Moderators

Site-wide moderators are assigned only from the command line, by whoever runs the
service. The member must have signed in at least once.

```bash
pnpm mod:grant ada                      # site-wide: every report, can suspend accounts
```

Site moderators can then make members **community** moderators from the
Moderation page in the app. That is logged, and the member is notified. The command
line works for that too:

```bash
pnpm mod:grant ada --community lagos    # only reports about posts in that community
```

`pnpm mod:revoke` takes the same arguments.

Moderators get a Moderation link in the app.

### The "Unverified result" label

For election figures nobody has checked, a moderator can label a post instead of
removing it ([ADR 0049](adr/0049-unverified-result-label.md)). On the Moderation
page, every report about a post has **Label as unverified result**. Site moderators
can use it on any post. Community moderators can use it on posts in their own
communities.

- The post stays up for everyone. It shows "Unverified result: check INEC's IReV"
  and a link to https://inecelectionresults.ng/.
- Discover, Trending and the weekly highlights leave it out.
- The author is told. The reporters are told that a moderator took action.
- To find a post with no report, report it yourself, then decide the report.

Only site moderators take a label off. They use **Take the label off**, either in
**Recent decisions** or in **Posts labelled Unverified result**. That list shows
every post that has the label now, newest first. Nobody is told when a label comes off.

The words are in `apps/api/src/moderation/moderator-labels.ts`. Changing them needs
an API deploy, not an app build.

## Communities

`pnpm db:seed` makes the launch communities when a server is set up. Site moderators
make any others from the Moderation page, under **New community**:

- **Name:** up to 50 characters. Say whose group it is, so nobody takes it for an
  official page.
- **Address:** the part after `heynaija.ng/c/`. It is made from the name unless you
  type one, and it never changes.
- **Description:** shown under the name in lists and on the community's page.
- **Rules:** one rule a line. Left empty, the community gets the standard rules.
- **First moderator:** optional. They are told, as when they are appointed from the
  list of community moderators.

A new community is public and open to everyone at once. Making it is kept in the
decision log. Nothing is made if the address is taken, by a closed community too, or
if an open community has the same name.

Renaming or closing a community is not in the app yet. Every community also shows in
the welcome steps for new members.

### Featured communities

Site moderators choose up to five featured communities on the Moderation page, under
**Featured communities**: one community for each place, **First** to **Fifth**, then
**Save featured communities**. **None** leaves a place empty.

- Featured communities come first, in their order, wherever communities are listed:
  the **Choose communities** welcome step on the web and in the apps, **Find your
  community** beside the feed, and the communities page. The rest follow as before:
  by name, or beside the feed by most members.
- Nobody is joined to them. New members still tick what they want. Joining Naija
  Today means its notice of the day's news each morning.
- Each community featured, moved or taken off is kept in the decision log.
- Naija Today was made the first featured community when this arrived (migration 0071),
  where it already existed.

## The list of schools

Find your set starts with the public lists of universities, polytechnics, colleges of
education and unity schools (ADR 0054). They are files in `apps/api/src/schools/seed/`,
added by a command. Run it on a new server, and again after a deploy that changes a
list, before `findYourSet` is switched on:

```bash
pnpm schools:seed                         # says what it would add; writes nothing
pnpm schools:seed --apply                 # adds it
pnpm schools:seed --list universities     # one list only
```

On a server: `docker compose exec api node dist/cli/school-seed.js`, then the same
with `--apply`.

Each list gets one line: how many schools it adds and how many are already here, and
how many members already added under the same name, if any. Below that:

- **same name:** a school members added with the entry's name, in the same state. It
  becomes the entry; nothing is added, and nothing members gave it changes.
- **check:** a school members added whose name is close. The entry is added all the
  same. If they are the same school, its members can say so on its page (**Same school
  as another?**).

Running it again adds only what is new, even after members renamed or merged a
seeded school. It never changes or removes a school. If a list has a mistake, the
command says what is wrong with each entry and writes nothing.

To add a list: put a file in the same form in `apps/api/src/schools/seed/`, with a
`list` name of its own and a `key` for each school that never changes, add it to
`seed/index.ts`, and deploy. The API tests check every list.

A list that may not be published stays out of this repository, which is public. The
nursery and primary schools are one (ADR 0057). Give the command the file instead, as
JSON or JSON in gzip; it adds that list alone. On a server, send it to the command, so no
copy stays there:

```bash
pnpm schools:seed --file <path>                                                          # on your computer
docker compose exec -T api node dist/cli/school-seed.js --file - < primary-schools.json.gz          # says what it would add
docker compose exec -T api node dist/cli/school-seed.js --file - --apply < primary-schools.json.gz  # adds it
```

The 132,516 primary schools take about 20 seconds and 120 MB of database. Do it at a quiet
time. If it stops half way, run it again: it goes on from where it was.

## The moderation queue around elections

Reports of child sexual abuse or exploitation and of illegal content always come
first. Then the oldest report comes first.

Around each 2027 polling day, reports of **False election information** (rule 7 on
`/rules`) come next after those, ahead of everything else. The windows are in Nigerian
time:

- 00:00 on Friday 15 January to the end of Wednesday 20 January 2027.
- 00:00 on Friday 5 February to the end of Tuesday 9 February 2027.

Outside the windows, these reports wait their turn like any other. They are not
urgent: nobody is emailed, and a reported video stays up until a moderator decides.

The windows are in `apps/api/src/moderation/election-days.ts`. A presidential run-off,
or a moved polling day, needs a window added or changed there, and a deploy.

## Promise Book

The Promise Book ([ADR 0048](adr/0048-promise-book.md)) is behind the `promiseBook`
flag. It is off in production until the owner turns it on.

Its pages come from `apps/web/content/promise-book.json`. Every change to a page is a
pull request. Production shows a page only once its `checked` field holds the date two
people checked every link and quote on it.

Site moderators post as @promisebook from the Moderation page, under **Promise Book**:

- **New entry:** the first post of a story, up to 1,000 characters, with a preview. It
  can start from an entry in the data file that is not posted yet. Once it is posted,
  put its ID in that entry's `post` field, in a pull request, so the page links it.
- **Add update:** to one of its entries. One dated fact and one named source.
- **Close replies** and **Open replies:** for every Promise Book post at once. Close them
  for the quiet days around the 2027 votes, which the section lists.

Each of these is kept in the decision log under the moderator's name. To let some
moderators post before the pages open, keep the flag to them in the flags list.

## Founder badge

The people who founded HeyNaija carry a **Founder** badge for good. It shows next to
their name on:

- their profile
- their posts and replies
- quoted posts
- notifications
- search results

It links to the idea behind HeyNaija (`/about#about-origin`). It is not an identity
check.

Like moderator roles, it is given only from the command line, to a member who has
signed in at least once:

```bash
pnpm founder:grant ada
pnpm founder:revoke ada
```

## Media

This covers profile photos and post images.

1. The browser shrinks the image.
2. It uploads it straight to a private bucket, using a short-lived signed URL.
3. The API checks it is a real image.
4. The API re-encodes it at two sizes, which removes any location data.
5. The API publishes both sizes to a public bucket.

Profile photos are processed during the request.

Post images are processed by a background job. The job runs on BullMQ and Redis,
inside the API process that holds the job lock
([ADR 0036](adr/0036-one-api-process-runs-the-jobs.md)). Until the images are ready,
the composer shows "Processing…".

An hourly job clears uploads that were never finished or never posted.

Storage is any S3-compatible service, set by the `S3_*` variables:

- Locally it is MinIO. Its console is at <http://127.0.0.1:9101>.
- In production it is Cloudflare R2. Follow [cloudflare-r2.md](deployment/cloudflare-r2.md).

Images that moderators take down are kept privately, not deleted.

Uploads are scanned for child sexual abuse material. How the scanning works, and
what to do when it finds something, are in
[abuse-material-scanning.md](safety/abuse-material-scanning.md). Its last section
lists what is still needed before uploads open beyond the pilot.

## Privacy requests

Some people ask by email to see, correct or delete what HeyNaija holds about them.
These requests are recorded and answered with `pnpm privacy-request`, as
[privacy-requests.md](governance/privacy-requests.md) explains.
