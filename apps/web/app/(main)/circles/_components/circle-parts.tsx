import Link from 'next/link'
import type { ReactNode } from 'react'
import { joinCircle, leaveCircle, setCircleFollowing } from '@/app/circle-actions'
import { EmptyState } from '@/app/ui/empty-state'
import { CheckIcon, LockIcon } from '@/app/ui/icons'
import { SubmitButton } from '@/app/ui/submit-button'
import {
  type Circle,
  circleAloneText,
  circleDoneText,
  circleHref,
  circleMembersText,
  circlePeopleHref,
  circlePrivacyText,
  type CircleRefusal,
  circleRefusalText,
  circleShortName,
} from '@/lib/circles'

// The parts a circle's two pages share (docs/adr/0053): its header, with who can see
// what is posted there and the member's own choices, and its Posts and People tabs.

/** The circle's name, school and people, what its privacy means, and Show in Following and Leave. */
export function CircleHeader({ circle, done, tab }: { circle: Circle; done: unknown; tab: 'posts' | 'people' }) {
  // After leaving, the panel below says so; the notice would say it twice.
  const notice = circle.joined ? circleDoneText(done) : null
  return (
    <>
      <header className="page-header">
        <Link href="/circles" prefetch={false} className="page-eyebrow inline-flex min-h-8 items-center hover:underline">
          Your circles
        </Link>
        <div className="mt-3 flex min-w-0 items-center gap-4">
          <span className="circle-mark" aria-hidden="true">
            <LockIcon size={22} />
          </span>
          <div className="min-w-0 flex-1">
            {/* The school is the line under it, so the heading is the circle's own short name. */}
            <h1 className="page-title [overflow-wrap:anywhere]">{circleShortName(circle)}</h1>
            <p className="mt-1 text-sm text-muted [overflow-wrap:anywhere]">
              {circle.kind === 'set' ? `Everyone who finished in ${circle.year} at ` : 'Everyone from every year at '}
              <Link href={`/schools/${encodeURIComponent(circle.school.slug)}`} prefetch={false} className="text-ink hover:underline">
                {circle.school.name}
              </Link>
            </p>
          </div>
        </div>
        <p className="mt-4 text-sm leading-6">
          <span className="font-semibold">{circleMembersText(circle.members, circle.joined)}</span>
        </p>
        <p className="circle-privacy">
          <LockIcon size={16} />
          <span>{circlePrivacyText(circle)}</span>
        </p>
        {circle.joined ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <form action={setCircleFollowing}>
              <input type="hidden" name="id" value={circle.id} />
              <input type="hidden" name="on" value={circle.inFollowing ? '0' : '1'} />
              <SubmitButton pressed={circle.inFollowing} className="btn btn-secondary btn-sm">
                {circle.inFollowing ? <CheckIcon size={16} /> : null}
                Show in my Following feed
              </SubmitButton>
            </form>
            <form action={leaveCircle}>
              <input type="hidden" name="id" value={circle.id} />
              <SubmitButton
                className="btn btn-ghost btn-sm"
                confirmMessage="Leave this circle? Its posts and people will be hidden from you until you join it again."
                confirmLabel="Leave circle"
              >
                Leave this circle
              </SubmitButton>
            </form>
          </div>
        ) : null}
      </header>

      {notice ? (
        <p role="status" className="notice">
          {notice}
        </p>
      ) : null}

      {circle.joined ? (
        <>
          {circle.members <= 1 ? <p className="notice">{circleAloneText(circle)}</p> : null}
          <nav aria-label="This circle" className="feed-tabs">
            <Tab href={circleHref(circle.id)} active={tab === 'posts'}>
              Posts
            </Tab>
            <Tab href={circlePeopleHref(circle.id)} active={tab === 'people'}>
              People
            </Tab>
          </nav>
        </>
      ) : (
        <LeftCircle circle={circle} />
      )}
    </>
  )
}

function Tab({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link href={href} prefetch={false} aria-current={active ? 'page' : undefined} className="feed-tab">
      {children}
    </Link>
  )
}

/** After "Leave this circle": the way back in. */
function LeftCircle({ circle }: { circle: Circle }) {
  const words = circleRefusalText('left_circle')
  return (
    <EmptyState
      icon={<LockIcon size={22} />}
      title={words.title}
      action={
        <form action={joinCircle}>
          <input type="hidden" name="id" value={circle.id} />
          <SubmitButton className="btn btn-primary btn-sm">Join again</SubmitButton>
        </form>
      }
    >
      {words.detail}
    </EmptyState>
  )
}

/** A circle that is not open to the member: not theirs (or not there), or not for under-18s. */
export function CircleRefused({ code }: { code: CircleRefusal }) {
  const words = circleRefusalText(code)
  return (
    <div className="page-stack">
      <header className="page-intro">
        <Link href="/circles" prefetch={false} className="page-eyebrow inline-flex min-h-8 items-center hover:underline">
          Your circles
        </Link>
        <h1 className="page-title mt-3">{words.title}</h1>
      </header>
      <EmptyState
        icon={<LockIcon size={22} />}
        title="Only the people in a circle can see it"
        action={
          code === 'adults_only' ? null : (
            <Link href="/schools" prefetch={false} className="btn btn-primary btn-sm">
              Find your set
            </Link>
          )
        }
      >
        {words.detail}
      </EmptyState>
    </div>
  )
}
