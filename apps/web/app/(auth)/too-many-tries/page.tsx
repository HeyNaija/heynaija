import type { Metadata } from 'next'
import Link from 'next/link'
import { AuthPage, linkClass } from '@/app/ui/auth-page'

export const metadata: Metadata = { title: 'Too many tries' }

/**
 * What nginx shows, with status 429, when one network sends more sign-in and
 * sign-up forms than it allows (infra/deploy/nginx/heynaija.conf.template,
 * docs/adr/0035). Many people on Nigerian mobile networks share one address, so
 * this is usually other people's tries, not the reader's.
 */
export default function TooManyTriesPage() {
  return (
    <AuthPage
      eyebrow="Too many tries"
      title="Wait a minute, then try again"
      footer={
        <p>
          <Link href="/login" className={linkClass}>
            Back to sign in
          </Link>
        </p>
      }
    >
      <div className="flex flex-col gap-3 text-sm leading-6 text-muted">
        <p>Many people on your network are signing in at the same time.</p>
        <p>We have paused new tries from your network for a moment.</p>
        <p>Wait a minute, then go back to sign in and try again.</p>
        <p>
          <strong className="text-ink">Continue with Google</strong> needs no emailed code, so it is often quicker.
        </p>
      </div>
    </AuthPage>
  )
}
