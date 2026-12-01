import Link from 'next/link'
import { Fragment } from 'react'
import { hashtagHref } from '@/lib/hashtags'
import type { TextPart } from '@/lib/mentions'

/**
 * Post text with each mention linked to the profile it leads to now, each
 * hashtag to its topic page, each web address to its page (and words with a
 * link behind them to theirs), and the rest as written. Addresses open in a new
 * tab and tell search engines the link was written by a member, not by us.
 */
export function PostText({ parts }: { parts: TextPart[] }) {
  return parts.map((part, i) =>
    part.handle ? (
      <Link key={i} prefetch={false} href={`/u/${part.handle}`} className="post-mention">
        {part.text}
      </Link>
    ) : part.tag ? (
      <Link key={i} prefetch={false} href={hashtagHref(part.tag)} className="post-hashtag">
        {part.text}
      </Link>
    ) : part.href && part.site ? (
      // Words with a link behind them. Where it really goes shows on hover (the address) and is
      // read out (the site); words that read as an address are refused, so they cannot pretend.
      <a key={i} href={part.href} target="_blank" rel="nofollow noopener noreferrer ugc" className="post-link" title={part.href}>
        {part.text}
        <span className="sr-only"> ({part.site})</span>
      </a>
    ) : part.href ? (
      <a key={i} href={part.href} target="_blank" rel="nofollow noopener noreferrer ugc" className="post-link">
        {/* A long address is shortened on screen, but read out in full. */}
        {part.label === part.text ? (
          part.text
        ) : (
          <>
            <span aria-hidden="true">{part.label}</span>
            <span className="sr-only">{part.text}</span>
          </>
        )}
      </a>
    ) : (
      <Fragment key={i}>{part.text}</Fragment>
    ),
  )
}
