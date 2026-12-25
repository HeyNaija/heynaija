import type { Metadata } from 'next'
import Link from 'next/link'
import { Suspense } from 'react'
import { setDataMode } from '@/app/actions'
import { AvatarUploader } from '@/app/ui/avatar-uploader'
import { GamesOnProfileForm } from '@/app/ui/games-on-profile'
import { GetTheApps } from '@/app/ui/get-the-apps'
import { IdentityBadge } from '@/app/ui/identity-badge'
import { NotificationPreferencesForm } from '@/app/ui/notification-preferences-form'
import { ProfileForm } from '@/app/ui/profile-form'
import { PushSwitch } from '@/app/ui/push-switch'
import { SensitiveSettingsForm } from '@/app/ui/sensitive-settings-form'
import { ThemeSwitch } from '@/app/ui/theme-switch'
import { type GovernanceStatus, getGovernanceStatus, getNotificationPreferences, getPushKey, getViewer } from '@/lib/api'
import { currentDataMode } from '@/lib/low-data-server'
import { FINDABLE_LABELS, whoIsWhoText, yearsHref, yearsText } from '@/lib/schools'
import { getMySchools, SchoolsClosedError } from '@/lib/schools-server'
import { canMarkSensitive } from '@/lib/sensitive'
import { AuthForm } from '@/lib/auth/server'

export const metadata: Metadata = { title: 'Settings' }

export default function SettingsPage({ searchParams }: PageProps<'/settings'>) {
  return (
    <div className="page-stack">
      <header className="page-intro">
        <p className="page-eyebrow">Make yourself at home</p>
        <h1 className="page-title">Settings</h1>
        <p className="page-description">Your public profile, your preferences and the ways you sign in.</p>
      </header>
      <section className="content-panel settings-section" aria-labelledby="photo-heading">
        <div>
          <h2 id="photo-heading" className="section-title">Profile photo</h2>
          <p className="field-hint mt-1">Help people recognise you in the conversation.</p>
        </div>
        <Suspense fallback={<div className="skeleton h-[72px] w-64" />}>
          <ProfilePhoto />
        </Suspense>
      </section>
      <section className="content-panel settings-section" aria-labelledby="profile-heading">
        <div>
          <h2 id="profile-heading" className="section-title">Name and bio</h2>
          <p className="field-hint mt-1">A little about you. These details are public.</p>
        </div>
        <Suspense fallback={<div className="skeleton h-48" />}>
          <NameAndBio />
        </Suspense>
      </section>
      <Suspense fallback={null}>
        <GamesOnProfile />
      </Suspense>
      <Suspense fallback={null}>
        <Schools />
      </Suspense>
      <section className="content-panel settings-section" aria-labelledby="appearance-heading">
        <h2 id="appearance-heading" className="section-title">Appearance</h2>
        <ThemeSwitch />
        <p className="field-hint">System follows your device. This choice is saved on this device only.</p>
      </section>
      <section className="content-panel settings-section" aria-labelledby="data-use-heading">
        <h2 id="data-use-heading" className="section-title">Data use</h2>
        <Suspense fallback={<div className="skeleton h-24" />}>
          <DataUse />
        </Suspense>
      </section>
      <Suspense fallback={null}>
        <SensitiveContent />
      </Suspense>
      <section className="content-panel settings-section" aria-labelledby="notifications-heading">
        <div>
          <h2 id="notifications-heading" className="section-title">Notifications</h2>
          <p className="field-hint mt-1">Choose which activity from other members notifies you, and how it reaches you.</p>
        </div>
        <Suspense fallback={<div aria-busy="true" className="skeleton h-[46rem]" />}>
          <NotificationSettings />
        </Suspense>
      </section>
      <section className="content-panel settings-section" aria-labelledby="apps-heading">
        <div>
          <h2 id="apps-heading" className="section-title">HeyNaija on your phone</h2>
          <p className="field-hint mt-1">Get the app and sign in with the same account.</p>
        </div>
        <GetTheApps />
      </section>
      <div className="content-panel settings-section">
        <p className="page-eyebrow">Account access</p>
        <Suspense fallback={<div aria-busy="true" className="skeleton h-48" />}>
          <SettingsForm searchParams={searchParams} />
        </Suspense>
      </div>
      <section className="content-panel settings-section" aria-labelledby="governance-heading">
        <div>
          <h2 id="governance-heading" className="section-title">Identity and governance</h2>
          <p className="field-hint mt-1">
            Your age on record, optional NIN verification and voluntary online voting status. Legal association
            membership requires separate formal admission. You never need NIN verification for ordinary social use.
          </p>
        </div>
        <Suspense fallback={<div aria-busy="true" className="skeleton h-40" />}>
          <GovernanceStanding />
        </Suspense>
      </section>
      <section className="content-panel settings-section" aria-labelledby="report-heading">
        <div>
          <h2 id="report-heading" className="section-title">Report a safety concern</h2>
          <p className="field-hint mt-1">
            Tell the people who handle safety, privately, about something you saw or something that happened, above
            all anything that puts a child at risk. It does not need to be about one post or account. Something not
            working, or an idea? Use the <Link href="/ideas" className="font-semibold text-accent-strong hover:underline">ideas board</Link>.{' '}
            <Link href="/child-safety" className="font-semibold text-accent-strong hover:underline">Child safety standards</Link>
          </p>
        </div>
        <Link href="/report" className="btn btn-secondary self-start">Report a safety concern</Link>
      </section>
      <section className="content-panel settings-section" aria-labelledby="data-heading">
        <div>
          <h2 id="data-heading" className="section-title">Your data</h2>
          <p className="field-hint mt-1">
            Download everything HeyNaija holds about you: your profile, posts, likes, bookmarks, who you
            follow, mutes and blocks, your notification settings and reports you made. It comes as one JSON file.{' '}
            <Link href="/privacy" className="font-semibold text-accent-strong hover:underline">How we use your data</Link>
          </p>
        </div>
        <Suspense fallback={null}>
          <ExportNotice searchParams={searchParams} />
        </Suspense>
        {/* A plain link: the browser saves the file, with or without JavaScript. */}
        <a href="/settings/export" className="btn btn-secondary self-start" download>
          Download your data
        </a>
      </section>
      <section className="content-panel settings-section" aria-labelledby="delete-heading">
        <div>
          <h2 id="delete-heading" className="section-title">Delete your account</h2>
          <p className="field-hint mt-1">
            Take your account and what you posted off HeyNaija for good. You can change your mind for a while after
            asking.
          </p>
        </div>
        <Link href="/settings/delete" className="btn btn-danger self-start">Delete your account</Link>
      </section>
      <Link href="/" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-accent-strong hover:underline">
        Back to the feed
      </Link>
    </div>
  )
}

async function ProfilePhoto() {
  const viewer = await getViewer()
  if (viewer.state !== 'member') return null
  return <AvatarUploader handle={viewer.me.handle} avatar={viewer.me.avatar} />
}

async function NameAndBio() {
  const viewer = await getViewer()
  if (viewer.state !== 'member') return null
  return <ProfileForm displayName={viewer.me.displayName} bio={viewer.me.bio} />
}

async function NotificationSettings() {
  const viewer = await getViewer()
  if (viewer.state !== 'member') return null
  const [preferences, pushKey] = await Promise.all([getNotificationPreferences(), getPushKey()])
  if (!preferences) {
    return <p role="alert" className="notice">Your notification settings could not be loaded just now. Try again in a few minutes.</p>
  }
  return (
    <>
      {/* Only where the server can push (it has VAPID keys). */}
      {pushKey ? <PushSwitch publicKey={pushKey} /> : null}
      <NotificationPreferencesForm preferences={preferences} features={viewer.me.features} />
    </>
  )
}

/** The member's age on record, in words. Unknown is said plainly, never shown as adult. */
function ageLabel({ band, assurance }: GovernanceStatus['age']): { value: string; detail: string } {
  if (band === 'unknown') {
    return {
      value: 'Not on record',
      detail: 'There is no age on record for your account. It is not treated as a confirmed adult.',
    }
  }
  const age = band === '18_plus' ? '18 or older' : 'Under 18'
  if (assurance === 'verified') return { value: `${age}, verified`, detail: 'Confirmed by an age or identity check.' }
  if (assurance === 'reviewed') return { value: age, detail: 'Decided by a moderator. You can appeal it.' }
  return { value: age, detail: 'As you stated it. It is not a verified age.' }
}

/** A YYYY-MM-DD date of birth in words, "27 March 1990", the same in every time zone. */
function birthDateLabel(date: string): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  )
}

const verificationLabel: Record<GovernanceStatus['verification']['status'], string> = {
  none: 'Not verified',
  pending: 'Checking',
  verified: 'Verified',
  rejected: 'Not verified',
  expired: 'Expired',
  revoked: 'Withdrawn or revoked',
}

const membershipLabel: Record<GovernanceStatus['membership']['status'], string> = {
  none: 'Not a voting member',
  pending: 'Waiting for checks',
  active: 'Voting member',
  suspended: 'Suspended',
  resigned: 'Online voting deactivated',
}

/** What the API knows about the member's verification and membership, in words. */
async function GovernanceStanding() {
  const viewer = await getViewer()
  if (viewer.state !== 'member') return null
  const status = await getGovernanceStatus()
  if (!status) {
    return <p role="alert" className="notice">Your status could not be loaded just now. Try again in a few minutes.</p>
  }
  const linkClass = 'font-semibold text-accent-strong hover:underline'
  const age = ageLabel(status.age)
  return (
    <dl className="settings-status">
      <div>
        <dt>Age</dt>
        <dd>
          <p className="settings-status-value">{age.value}</p>
          <p>{age.detail} Your age is never shown on your profile.</p>
        </dd>
      </div>
      {status.age.birthDate ? (
        <div>
          <dt>Date of birth</dt>
          <dd>
            <p className="settings-status-value">{birthDateLabel(status.age.birthDate)}</p>
            <p>
              As you gave it. Only you can see it. To correct it, write to{' '}
              <a href="mailto:contact@heynaija.ng" className={linkClass}>contact@heynaija.ng</a>.
            </p>
          </dd>
        </div>
      ) : null}
      <div>
        <dt>Identity verification</dt>
        <dd>
          <p className="settings-status-value">{verificationLabel[status.verification.status]}</p>
          {status.verification.open ? null : (
            <p>Verification has not opened. HeyNaija is not collecting NIN details.</p>
          )}
          <Link href="/governance/verification" className={linkClass}>How verification would work</Link>
        </dd>
      </div>
      <div>
        <dt>Green identity tick</dt>
        <dd>
          {status.badge.shown ? (
            <p className="settings-status-value">Shown on your profile <IdentityBadge withLabel /></p>
          ) : (
            <p className="settings-status-value">Not shown</p>
          )}
          <p>Only possible after verification, and only if you choose to show it.</p>
        </dd>
      </div>
      <div>
        <dt>Voting membership</dt>
        <dd>
          <p className="settings-status-value">{membershipLabel[status.membership.status]}</p>
          {status.membership.registrationOpen ? null : <p>Voting membership registration has not opened.</p>}
          <Link href="/governance/membership" className={linkClass}>What voting membership means</Link>
        </dd>
      </div>
    </dl>
  )
}

/** Why the last download did not happen, when it did not. */
async function ExportNotice({ searchParams }: Pick<PageProps<'/settings'>, 'searchParams'>) {
  const state = (await searchParams).export
  if (state === 'busy') {
    return <p role="alert" className="notice">You have downloaded your data several times this hour. Try again in an hour.</p>
  }
  if (state === 'failed') {
    return <p role="alert" className="notice notice-danger">Your data could not be prepared just now. Try again in a few minutes.</p>
  }
  return null
}

async function SettingsForm({ searchParams }: Pick<PageProps<'/settings'>, 'searchParams'>) {
  return <AuthForm kind="settings" flowId={(await searchParams).flow} />
}

const DATA_CHOICES = [
  { value: 'auto', label: 'Automatic' },
  { value: 'saver', label: 'Save data' },
  { value: 'full', label: 'Always load' },
] as const

/**
 * Posts marked sensitive (ADR 0020). Only for adults: nobody else is ever shown
 * such a post, or may mark one.
 */
async function SensitiveContent() {
  const viewer = await getViewer()
  if (viewer.state !== 'member' || !viewer.me.sensitive?.adult) return null
  return (
    <section className="content-panel settings-section" aria-labelledby="sensitive-heading">
      <div>
        <h2 id="sensitive-heading" className="section-title">Sensitive content</h2>
        <p className="field-hint mt-1">
          Posts with graphic violence, nudity that is not sexual, or sexual talk are marked sensitive. They are never
          shown to anyone under 18.
        </p>
      </div>
      <SensitiveSettingsForm settings={viewer.me.sensitive} offerMark={canMarkSensitive(viewer.me)} />
    </section>
  )
}

/**
 * Whether other members see your games on your profile (docs/adr/0028). Only for members with
 * Games: nobody else has any games to show.
 */
async function GamesOnProfile() {
  const viewer = await getViewer()
  if (viewer.state !== 'member' || !viewer.me.features.games) return null
  return (
    <section className="content-panel settings-section" aria-labelledby="profile-games-heading">
      <div>
        <h2 id="profile-games-heading" className="section-title">Games on your profile</h2>
        <p className="field-hint mt-1">Choose whether other members see your games when they open your profile.</p>
      </div>
      <GamesOnProfileForm shown={viewer.me.gamesOnProfile} id="settings-games" />
    </section>
  )
}

/**
 * Your schools (docs/adr/0050): each with your years and who can find you there.
 * Changes are made on the school's own page. Only while Find your set is open to you.
 */
async function Schools() {
  const viewer = await getViewer()
  if (viewer.state !== 'member' || !viewer.me.features.findYourSet) return null
  const schools = await getMySchools().catch((err: unknown) => {
    if (err instanceof SchoolsClosedError) return null
    throw err
  })
  if (!schools) return null
  return (
    <section className="content-panel settings-section" aria-labelledby="schools-heading">
      <div>
        <h2 id="schools-heading" className="section-title">Schools</h2>
        <p className="field-hint mt-1">
          The schools you added in Find your set, and who can find you at each. Nobody sees them on your profile.
        </p>
      </div>
      {schools.length ? (
        <ul className="school-results">
          {schools.map((school) => (
            <li key={school.slug} className="school-result">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-semibold [overflow-wrap:anywhere]">{school.name}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {yearsText(school.entry)} · Who can find you: {FINDABLE_LABELS[school.entry.findable]}
                </p>
                {whoIsWhoText(school.entry) ? (
                  <p className="mt-0.5 text-sm text-muted [overflow-wrap:anywhere]">At school: {whoIsWhoText(school.entry)}</p>
                ) : null}
              </div>
              <Link
                href={yearsHref(school.slug)}
                aria-label={`Change ${school.name}`}
                className="inline-flex min-h-10 shrink-0 items-center text-sm font-semibold text-accent-strong hover:underline"
              >
                Change
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[15px]">You have not added a school yet.</p>
      )}
      <p>
        <Link href="/schools" className="btn btn-secondary btn-sm">
          Find your set
        </Link>
      </p>
    </section>
  )
}

/** Saves with a plain form post, so it works without JavaScript. */
async function DataUse() {
  const mode = await currentDataMode()
  return (
    <form action={setDataMode} className="grid gap-2">
      <div role="group" aria-label="Data use" className="segmented">
        {DATA_CHOICES.map(({ value, label }) => (
          <button key={value} type="submit" name="mode" value={value} aria-pressed={mode === value}>
            {label}
          </button>
        ))}
      </div>
      <p className="field-hint">
        Save data holds pictures and GIFs back until you tap them, and leaves link pictures out.
        Automatic follows your browser&apos;s data saver. This choice is saved on this device only.
      </p>
    </form>
  )
}
