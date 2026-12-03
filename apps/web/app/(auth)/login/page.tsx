import type { Metadata } from 'next'
import Link from 'next/link'
import { AuthPage, linkClass } from '@/app/ui/auth-page'
import { AuthForm } from '@/lib/auth/server'

export const metadata: Metadata = { title: 'Sign in' }

export default function LoginPage({ searchParams }: PageProps<'/login'>) {
  return (
    <AuthPage
      eyebrow="Welcome back"
      title="Sign in"
      intro="Pick up the conversation. Sign in with an emailed code or your Google account. No password to remember."
      footer={
        <p>
          New here?{' '}
          <Link href="/join" className={linkClass}>
            Join HeyNaija
          </Link>
        </p>
      }
    >
      <LoginForm searchParams={searchParams} />
    </AuthPage>
  )
}

async function LoginForm({ searchParams }: Pick<PageProps<'/login'>, 'searchParams'>) {
  return <AuthForm kind="login" flowId={(await searchParams).flow} />
}
