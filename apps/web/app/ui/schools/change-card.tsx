import Link from 'next/link'
import {
  answersText,
  changeRows,
  changeStatusLabel,
  changeTitle,
  type ChangeView,
  historyHref,
  mergeSideText,
  mergeText,
  outcomeText,
  waitingText,
  yourPartText,
} from '@/lib/schools'
import { LocalTime } from '../local-time'
import { ChangeActions, FocusedStatus } from './change-actions'

/**
 * One change to a school (docs/adr/0052), on its History page or among the questions
 * on Find your set: what it changes, before and after; its status and answers; when
 * it goes live or lapses while it waits; and the buttons its flags allow. Nobody is
 * named, except to site moderators, who see who suggested it.
 *
 * `slug` and `back` say where its buttons land (the History page, or Find your set);
 * `note` is the status note after an action on it; `school` shows which school it is
 * at, for the questions.
 */
export function ChangeCard({
  change,
  slug,
  back,
  cursor = null,
  note = null,
  now,
  moderator = false,
  school = false,
}: {
  change: ChangeView
  slug: string
  back: string
  cursor?: string | null
  note?: string | null
  now: number
  moderator?: boolean
  school?: boolean
}) {
  const titleId = `change-${change.id}-title`
  const rows = changeRows(change)
  const merge = mergeText(change)
  const outcome = outcomeText(change)
  const part = yourPartText(change)
  return (
    <li id={`change-${change.id}`} className="school-result scroll-mt-24" aria-labelledby={titleId}>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 id={titleId} className="text-[15px] font-semibold">
            {changeTitle(change)}
          </h3>
          <span className="chip">{changeStatusLabel(change.status)}</span>
        </div>

        {school ? (
          <p className="text-sm [overflow-wrap:anywhere]">
            <span className="text-muted">At </span>
            <Link href={historyHref(change.school.slug)} prefetch={false} className="font-semibold text-accent-strong hover:underline">
              {change.school.name}
            </Link>
          </p>
        ) : null}

        {merge ? <p className="text-[15px] [overflow-wrap:anywhere]">{merge}</p> : null}

        {rows.length ? (
          <dl className="flex flex-col gap-2 text-[15px]">
            {rows.map((row) => (
              <div key={row.label}>
                <dt className="text-sm text-muted">{row.label}</dt>
                {row.before !== null && row.after !== null ? (
                  <dd className="[overflow-wrap:anywhere]">
                    <span className="block">
                      <span className="text-muted">Before:</span> {row.before}
                    </span>
                    <span className="block">
                      <span className="text-muted">After:</span> {row.after}
                    </span>
                  </dd>
                ) : (
                  <dd className="[overflow-wrap:anywhere]">{row.after ?? row.before}</dd>
                )}
              </div>
            ))}
          </dl>
        ) : null}

        {change.merge && change.merge.sides.length ? (
          <ul className="flex flex-col gap-0.5 text-sm" aria-label="Answers at each school">
            {change.merge.sides.map((side) => (
              <li key={side.slug} className="[overflow-wrap:anywhere]">
                <span className="font-medium">{side.name}:</span> {mergeSideText(side)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">{answersText(change)}</p>
        )}

        {waitingText(change).map((line) => (
          <p key={line} className="text-sm text-muted">
            {line}
          </p>
        ))}
        {outcome ? <p className="text-sm text-muted">{outcome}</p> : null}
        {change.byModerator ? <p className="text-sm text-muted">A site moderator made it at once with Undo now, with no answers.</p> : null}

        <p className="text-sm text-muted">
          Suggested <LocalTime at={change.createdAt} now={now} title />
          {moderator ? (change.proposedBy ? ` by @${change.proposedBy}` : ' by an account that was deleted') : null}
          {change.decidedAt && change.status !== 'waiting' ? (
            <>
              {' · '}
              {change.status === 'withdrawn' ? 'Withdrawn' : 'Decided'} <LocalTime at={change.decidedAt} now={now} title />
            </>
          ) : null}
        </p>
        {part ? <p className="text-sm">{part}</p> : null}

        {note ? <FocusedStatus className="notice">{note}</FocusedStatus> : null}

        <ChangeActions
          // A new answer or status draws its buttons afresh, without an old refusal.
          key={`${change.status}-${change.yourAnswer}`}
          id={change.id}
          slug={slug}
          back={back}
          cursor={cursor}
          canAnswer={change.canAnswer}
          yourAnswer={change.yourAnswer}
          canWithdraw={change.canWithdraw}
          canUndo={change.canUndo}
          canUndoNow={change.canUndoNow}
        />
      </div>
    </li>
  )
}
