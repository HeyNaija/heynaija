'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { ReactNode } from 'react'

/** A navigation link that knows whether it points at the current page. */
export function NavLink({
  href,
  exact = false,
  also = [],
  className,
  activeClassName = '',
  children,
  label,
}: {
  href: string
  /** Match only this exact path (used for Home, which is a prefix of everything). */
  exact?: boolean
  /** Other parts of the site this link leads to, which light it too. */
  also?: readonly string[]
  className: string
  /** Extra classes when active. Styling off [aria-current="page"] in CSS also works. */
  activeClassName?: string
  children: ReactNode
  label?: string
}) {
  const pathname = usePathname()
  const path = href.split(/[?#]/)[0]!
  const active = [path, ...also].some((part) => pathname === part || (!exact && pathname.startsWith(`${part}/`)))
  return (
    <Link
      href={href}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={`${className} ${active ? activeClassName : ''}`}
    >
      {children}
    </Link>
  )
}
