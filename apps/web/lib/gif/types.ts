/** A post's GIF as the API sends it: which provider, its id there, and the author's description. */
export type GifTag = { provider: string; id: string; alt: string }

/** What a post shows of a GIF: the animation, and its first frame for Pause and for less motion. */
export type GifMedia = { animatedUrl: string; stillUrl: string }

/**
 * One result in the search: the provider's id, a title for its label, and a small rendition to
 * show, moving and still. `media` is what a post would show, for a provider whose addresses come
 * from its own answers (it cannot be built from the id later in the composer).
 */
export type GifHit = { id: string; title: string; src: string; still: string; media?: GifMedia }

export type GifPage = { found: GifHit[]; next: number | null }

/**
 * One page of results: trending when `term` is empty. `retry` counts the member's Try again
 * presses, for a provider whose client keeps failed answers (GIPHY's does).
 */
export type GifSearch = (query: { term: string; offset: number; limit: number; retry: number }) => Promise<GifPage>

/**
 * Asks the provider, from the reader's browser, for the media of these ids. An id missing from
 * the answer is one the provider no longer serves (removed, or never one of theirs).
 */
export type GifLookup = (ids: string[]) => Promise<Map<string, GifMedia>>

/**
 * A GIF provider in the web app. The member's browser searches it and readers' browsers load
 * its media directly; HeyNaija stores only `{ provider: id, id }` (docs/adr/0031-gif-providers.md).
 * Adding one is a file like ./giphy.ts, a line in ./providers.ts, and its key in ./composer.ts
 * (and in ./keys.ts too, for one with a `lookup`).
 *
 * A provider gives its media one of two ways, never both: `media` builds the addresses from the
 * id (GIPHY documents its media path), and `lookup` asks the provider for them from the reader's
 * browser (KLIPY asks that its addresses are used as its API gives them, never rebuilt).
 */
export type GifProvider = {
  /** The name stored on posts. Never changes once GIFs are posted with it. */
  id: string
  label: string
  /** Also checked by the API (apps/api/src/gifs/registry.ts); tests/gif-providers.test.mjs keeps them equal. */
  idPattern: RegExp
  /** The search box's placeholder, as the provider asks it to read. */
  searchPlaceholder: string
  /** Under the search results and a picked GIF. */
  attribution: string
  /** Under a GIF in a post. */
  credit: string
  /** Its media addresses, built from a well-formed id only; null for any other. */
  media?: (id: string) => GifMedia | null
  /** Loads its lookup for a key (lib/gif/lookup.ts batches and keeps the answers for the page). */
  lookup?: (apiKey: string) => Promise<GifLookup>
  /** Loads its search (with any client library, in a chunk of its own) for a key. */
  search(apiKey: string): Promise<GifSearch>
}
