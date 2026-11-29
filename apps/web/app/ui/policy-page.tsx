import Link from 'next/link'
import type { ReactNode } from 'react'

export type PolicySection = { id: string; title: string; body: ReactNode }

/**
 * A governance document: the terms, rules, privacy policy, charter or licence. While a
 * document is a draft it says so at the top, with the date, so nobody mistakes it
 * for a reviewed commitment (PLAN.md §10: no claims before legal review).
 */
export function PolicyPage({
  eyebrow,
  title,
  summary,
  updated,
  updatedLabel = 'Last updated',
  version,
  draft = true,
  notice,
  header,
  numbered = true,
  contents = true,
  footer,
  sections,
}: {
  eyebrow: string
  title: string
  summary: ReactNode
  /** Shown as "Last updated", e.g. "15 October 2026". Left out, the line is not shown. */
  updated?: string
  /** The words before the date; a guide says "Checked on". */
  updatedLabel?: string
  /** Shown before the date, e.g. "Draft v0.2". */
  version?: string
  draft?: boolean
  /** Replaces the standard draft notice, for documents with a status of their own. */
  notice?: ReactNode
  /** Extra content at the end of the header, such as section navigation. */
  header?: ReactNode
  /** Number the contents list; off when the section titles carry their own numbers. */
  numbered?: boolean
  /** The "On this page" list; off for a page of one or two sections. */
  contents?: boolean
  /** Replaces the list of governance documents at the foot, for a page that is not one of them. */
  footer?: ReactNode
  sections: PolicySection[]
}) {
  return (
    <article className="policy-page">
      <header className="page-intro">
        <p className="page-eyebrow">{eyebrow}</p>
        <h1 className="page-title">{title}</h1>
        <p className="policy-summary">{summary}</p>
        {updated ? (
          <p className="policy-updated">
            {version ? <>{version} · </> : null}{updatedLabel} {updated}
          </p>
        ) : null}
        {header}
      </header>

      {notice ?? (draft ? (
        <p className="notice policy-draft" role="note">
          <strong>Draft.</strong> Published for the invite-only pilot so you can see how HeyNaija works. It
          has not been reviewed by a lawyer yet and may change; changes will be announced on the{' '}
          <Link href="/governance" className="font-semibold underline">governance page</Link>. Text in{' '}
          <Placeholder>brackets</Placeholder> is still to be filled in.
        </p>
      ) : null)}

      {contents ? (
        <nav aria-label="On this page" className="policy-contents">
          <p className="policy-contents-title">On this page</p>
          <ol className={numbered ? undefined : 'is-plain'}>
            {sections.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`}>{s.title}</a>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      {sections.map((s) => (
        <section key={s.id} id={s.id} className="policy-section" aria-labelledby={`${s.id}-heading`}>
          <h2 id={`${s.id}-heading`} className="section-title">
            {s.title}
          </h2>
          <div className="policy-body">{s.body}</div>
        </section>
      ))}

      <footer className="policy-footer">
        {footer ?? (
          <>
            <p>Governance documents</p>
            <PolicyLinks />
          </>
        )}
      </footer>
    </article>
  )
}

/** A fact the operators still have to supply. Visible on purpose. */
/** Where people write to whoever runs HeyNaija: safety, privacy and everything else. */
export const CONTACT_EMAIL = 'contact@heynaija.ng'

export function ContactEmail() {
  return <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
}

export function Placeholder({ children }: { children: ReactNode }) {
  return <mark className="policy-placeholder">[{children}]</mark>
}

/** Public information and governance documents, for footers. */
export function PolicyLinks({ className = 'policy-links' }: { className?: string }) {
  return (
    <ul className={className}>
      <li><Link href="/about">About</Link></li>
      <li><Link href="/progress">Progress</Link></li>
      <li><Link href="/terms">Terms</Link></li>
      <li><Link href="/rules">Rules</Link></li>
      <li><Link href="/privacy">Privacy</Link></li>
      <li><Link href="/child-safety">Child safety</Link></li>
      <li><Link href="/charter">Charter</Link></li>
      <li><Link href="/governance/constitution">Draft constitution</Link></li>
      <li><Link href="/licence">Licence</Link></li>
      <li><Link href="/governance">Governance</Link></li>
    </ul>
  )
}
