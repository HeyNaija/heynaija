const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'])
const ID = /^[\w-]{6,}$/

/**
 * Whether `url` is a YouTube video, short or live stream: an address whose page,
 * when YouTube serves it to us, says it is a video ("video.other"). One that does
 * not is YouTube turning our reader away ("Your browser is deprecated. Please
 * upgrade.", a page with that title and nothing else), not a card to show.
 * Playlists ("website") and embeds (no tags at all) are left out.
 */
export function isYouTubeVideo(url: string): boolean {
  let address: URL
  try {
    address = new URL(url)
  } catch {
    return false
  }
  const host = address.hostname.toLowerCase()
  const [first, second] = address.pathname.split('/').filter(Boolean)
  if (host === 'youtu.be') return ID.test(first ?? '')
  if (!YOUTUBE_HOSTS.has(host)) return false
  if (first === 'watch') return address.searchParams.has('v')
  return (first === 'shorts' || first === 'live') && ID.test(second ?? '')
}
