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

/**
 * For a song on YouTube Music, its video's full-size frame: the plain cover in the
 * middle of a 16:9 picture, which a card's square crop shows alone. The page's own
 * picture is the cover inside an advert for the app ("Play now in the YouTube Music
 * app"), and for some songs an address that answers 400. Not every video has a
 * full-size frame; the page's picture is tried next. Null for any other link.
 */
export function youTubeMusicCover(url: string): string | null {
  let address: URL
  try {
    address = new URL(url)
  } catch {
    return null
  }
  const id = address.searchParams.get('v')
  if (address.hostname.toLowerCase() !== 'music.youtube.com' || address.pathname !== '/watch' || !id || !/^[\w-]{11}$/.test(id)) return null
  return `https://i.ytimg.com/vi/${id}/maxresdefault.jpg`
}
