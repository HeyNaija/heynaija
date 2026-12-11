import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeEntities, decodePage, mapsPlace, price, readPageMeta, videoLength, whenOf } from './page-meta.js'

const page = new URL('https://www.example.com/news/story')

test('reads the Open Graph tags', () => {
  const meta = readPageMeta(
    `<html><head>
      <title>Fallback title</title>
      <meta property="og:title" content="Lagos &amp; beyond">
      <meta property="og:description" content="A short   description
        over two lines.">
      <meta property="og:site_name" content="The Example">
      <meta property="og:image" content="/img/cover.jpg">
    </head><body>hi</body></html>`,
    page,
  )
  assert.deepEqual(meta, {
    title: 'Lagos & beyond',
    description: 'A short description over two lines.',
    kind: 'article',
    highlight: null,
    siteName: 'The Example',
    image: 'https://www.example.com/img/cover.jpg',
  })
})

test('falls back to the title, the plain description and the site name', () => {
  const meta = readPageMeta(`<head><TITLE> Plain
    title </TITLE><meta name="description" content='single quotes'></head>`, page)
  assert.deepEqual(meta, { title: 'Plain title', description: 'single quotes', kind: 'article', highlight: null, siteName: 'example.com', image: null })
})

test('Twitter tags are used when there are no Open Graph ones', () => {
  const meta = readPageMeta(
    `<meta name="twitter:title" content="T"><meta name="twitter:description" content="D"><meta name="twitter:image" content="https://cdn.example.net/a.png">`,
    page,
  )
  assert.equal(meta.title, 'T')
  assert.equal(meta.description, 'D')
  assert.equal(meta.image, 'https://cdn.example.net/a.png')
})

test('tags inside scripts, comments and the body are not the page\'s own', () => {
  const meta = readPageMeta(
    `<head><!-- <meta property="og:title" content="commented"> -->
     <script>var s = '<meta property="og:title" content="scripted">'</script>
     <scr<script></script>ipt>var t = '<meta property="og:title" content="joined">'</script>
     <title>Real</title></head>
     <body><meta property="og:title" content="in the body"></body>`,
    page,
  )
  assert.equal(meta.title, 'Real')
})

test('an image that is not a web address is dropped', () => {
  for (const image of ['javascript:alert(1)', 'data:image/png;base64,AAAA', 'file:///etc/passwd']) {
    assert.equal(readPageMeta(`<meta property="og:image" content="${image}">`, page).image, null, image)
  }
})

test('long text is cut at a word, and control characters are removed', () => {
  const long = `${'word '.repeat(100)}end`
  const meta = readPageMeta(`<meta property="og:title" content="${long}"><meta property="og:description" content="a‮b\u0000c">`, page)
  assert.ok(meta.title!.length <= 160)
  assert.ok(meta.title!.endsWith('word…'))
  assert.equal(meta.description, 'abc')
})

test('a page with nothing to say gives nothing', () => {
  assert.deepEqual(readPageMeta('<html><body>just text</body></html>', page), {
    title: null,
    description: null,
    kind: 'article',
    highlight: null,
    siteName: 'example.com',
    image: null,
  })
})

test('entities decode, but only real ones', () => {
  assert.equal(decodeEntities('a &amp; b &lt;i&gt; &#39;x&#39; &#x1F600; &nbsp;|'), "a & b <i> 'x' 😀  |")
  assert.equal(decodeEntities('&bogus; &#0; &#xD800; &#99999999;'), '&bogus; &#0; &#xD800; &#99999999;')
})

test('pages are decoded in the character set they declare', () => {
  const latin1 = Buffer.from('<meta charset="iso-8859-1"><title>café</title>', 'latin1')
  assert.match(decodePage(latin1), /café/)
  assert.match(decodePage(Buffer.from('<title>café</title>', 'utf8'), 'text/html; charset=UTF-8'), /café/)
  assert.match(decodePage(Buffer.from('<title>x</title>'), 'text/html; charset=nonsense'), /x/)
})

test('a YouTube video is described by its channel and length, not its run-together description', () => {
  const video = (tags: string) => `<head>
    <meta property="og:title" content="Drake - Burning Bridges">
    <meta property="og:description" content="Executive Producer - Christian TylerExecutive Producer - Cam">
    ${tags}</head>`
  const watch = new URL('https://www.youtube.com/watch?v=bpD-JVy2zV4')
  const full = video(`<meta itemprop="duration" content="PT3M53S">
    <span itemprop="author" itemscope itemtype="http://schema.org/Person"><link itemprop="url" href="http://www.youtube.com/@DrakeVEVO"><link itemprop="name" content="DrakeVEVO"></span>`)
  assert.equal(readPageMeta(full, watch).description, 'DrakeVEVO · 3:53')
  assert.equal(readPageMeta(full, watch).kind, 'video')
  assert.equal(readPageMeta(full, new URL('https://m.youtube.com/watch?v=bpD-JVy2zV4')).description, 'DrakeVEVO · 3:53')

  // A live stream has no length; a page without either keeps its own description.
  assert.equal(readPageMeta(video(`<meta itemprop="duration" content="PT0M0S"><span itemprop="author"><link itemprop="name" content="Channels TV"></span>`), watch).description, 'Channels TV')
  assert.equal(readPageMeta(video(''), watch).description, 'Executive Producer - Christian TylerExecutive Producer - Cam')

  // A page that is not a video keeps its own description.
  assert.equal(readPageMeta(video('<meta property="og:type" content="article">'), page).description, 'Executive Producer - Christian TylerExecutive Producer - Cam')
})

test('a song on YouTube Music is a song by its artist, though its page calls it a video', () => {
  const song = `<head><meta property="og:site_name" content="YouTube Music"><meta property="og:title" content="Already Falling">
    <meta property="og:description" content="Davido"><meta property="og:type" content="video.other"></head>`
  const meta = readPageMeta(song, new URL('https://music.youtube.com/watch?v=cgbojK035yE&cbrd=1&ucbcb=1'))
  assert.deepEqual([meta.kind, meta.title, meta.description, meta.highlight, meta.siteName], ['music', 'Already Falling', 'Davido', null, 'YouTube Music'])
  // The same tags on YouTube itself are a video.
  assert.equal(readPageMeta(song, new URL('https://www.youtube.com/watch?v=cgbojK035yE')).kind, 'video')
})

test('any video is described by its creator and length, however the page says so', () => {
  const talk = (tags: string, body = '') => `<head><meta property="og:description" content="A talk about schools.">${tags}</head><body>${body}</body>`

  // A schema.org VideoObject in JSON-LD, with its author as a person (or a list of them).
  const ld = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},
    {"@type":"VideoObject","duration":"PT19M11S","author":[{"@type":"Person","name":"Sir Ken Robinson"}]}]}</script>`
  assert.equal(readPageMeta(talk(ld), page).description, 'Sir Ken Robinson · 19:11')
  assert.equal(readPageMeta(talk(`<script type="application/ld+json">{"@type":"VideoObject","creator":"TED"}</script>`), page).description, 'TED')

  // Open Graph: a video type, its length in seconds.
  assert.equal(readPageMeta(talk('<meta property="og:type" content="video.other"><meta property="og:video:duration" content="1151">'), page).description, '19:11')

  // JSON-LD counts wherever it is in the page; many sites put it in the body.
  assert.equal(readPageMeta(talk('', '<script type="application/ld+json">{"@type":"VideoObject","duration":"PT1M","author":"TED"}</script>'), page).description, 'TED · 1:00')

  // A video that gives neither keeps its description, and is still a video; one whose JSON-LD
  // is broken is not one at all.
  const bare = readPageMeta(talk('<meta property="og:type" content="video.other">'), page)
  assert.deepEqual([bare.description, bare.kind], ['A talk about schools.', 'video'])
  assert.equal(readPageMeta(talk(''), page).kind, 'article')
  assert.equal(readPageMeta(talk('<script type="application/ld+json">{"@type":"VideoObject",</script>'), page).description, 'A talk about schools.')
  assert.equal(readPageMeta(talk(''), page).description, 'A talk about schools.')
})

test('video lengths read as a clock', () => {
  assert.equal(videoLength('PT3M53S'), '3:53')
  assert.equal(videoLength('PT45S'), '0:45')
  assert.equal(videoLength('PT1H2M5S'), '1:02:05')
  assert.equal(videoLength('PT0M0S'), null)
  assert.equal(videoLength('PT2M3.6S'), '2:03')
  assert.equal(videoLength('PT'), null)
  assert.equal(videoLength('3:53'), null)
  assert.equal(videoLength(undefined), null)
})

const ld = (thing: object) => `<script type="application/ld+json">${JSON.stringify(thing)}</script>`
const og = (tags: Record<string, string>) => Object.entries(tags).map(([k, v]) => `<meta property="${k}" content="${v}">`).join('')

test("music: the title without the site's name, described by the page's own line or else its artist", () => {
  // As Spotify writes it: its own line, which its card shows.
  const spotify = readPageMeta(`<head>${og({ 'og:type': 'music.song', 'og:title': 'Can&#x27;t Tell Me Nothing', 'og:description': 'Kanye West · Graduation · Song · 2007', 'music:duration': '272', 'music:musician_description': 'Kanye West' })}</head>`, new URL('https://open.spotify.com/track/1'))
  assert.deepEqual([spotify.kind, spotify.title, spotify.description, spotify.highlight], ['music', "Can't Tell Me Nothing", 'Kanye West · Graduation · Song · 2007', null])
  // As Apple Music writes it: no line, the artist only in an address and in the title.
  const apple = readPageMeta(`<head>${og({ 'og:type': 'music.song', 'og:title': "Can't Tell Me Nothing by Kanye West on Apple Music", 'music:song:duration': 'PT4M31S', 'music:musician': 'https://music.apple.com/ng/artist/kanye-west/2715720' })}</head>`, new URL('https://music.apple.com/ng/song/1'))
  assert.deepEqual([apple.kind, apple.title, apple.description, apple.highlight], ['music', "Can't Tell Me Nothing", 'Kanye West', null])
})

test('a podcast episode: its show, and how long it is or when it came out', () => {
  const episode = (extra: object) => readPageMeta(`<head><title>Seinfeld | Acquired</title></head><body>${ld({ '@graph': [{ '@type': 'PodcastSeries', name: 'Acquired' }, { '@type': 'PodcastEpisode', name: 'Seinfeld', datePublished: '2026-10-18', ...extra }] })}</body>`, page)
  assert.deepEqual([episode({}).kind, episode({}).title, episode({}).description, episode({}).highlight], ['podcast', 'Seinfeld', 'Acquired', 'Sun 18 Oct 2026'])
  assert.equal(episode({ timeRequired: 'PT3H50M' }).highlight, '3:50:00')
})

test('a product: its price and brand, and whether it is out of stock', () => {
  const product = (offers: object) => readPageMeta(`<head>${og({ 'og:type': 'product', 'og:title': 'Hisense 43 TV' })}</head><body>${ld({ '@type': 'Product', name: 'Hisense 43 INCHES TV', brand: { '@type': 'Brand', name: 'Hisense' }, offers })}</body>`, page)
  const tv = product({ '@type': 'Offer', price: '330000.00', priceCurrency: 'NGN', availability: 'http://schema.org/InStock' })
  assert.deepEqual([tv.kind, tv.title, tv.description, tv.highlight], ['product', 'Hisense 43 INCHES TV', 'Hisense', '₦330,000'])
  assert.equal(product([{ '@type': 'AggregateOffer', lowPrice: '19.99', priceCurrency: 'USD', availability: 'https://schema.org/OutOfStock' }]).highlight, 'US$19.99')
  assert.equal(product({ price: '5000', priceCurrency: 'NGN', availability: 'OutOfStock' }).description, 'Hisense · Out of stock')
  // An empty price is no price ("price on request"), not a free product.
  assert.equal(product({ price: '', priceCurrency: 'NGN' }).highlight, null)
  assert.equal(product({ price: '', lowPrice: '7500', priceCurrency: 'NGN' }).highlight, '₦7,500')
  assert.equal(product({ price: '0', priceCurrency: 'NGN' }).highlight, 'Free')
  // Open Graph's price tags, for a shop without JSON-LD.
  assert.equal(readPageMeta(`<head>${og({ 'og:type': 'product', 'og:title': 'Ankara', 'product:price:amount': '12500', 'product:price:currency': 'NGN' })}</head>`, page).highlight, '₦12,500')
})

test('an event: when it starts, in its own time zone, and where', () => {
  const festival = readPageMeta(`<head>${og({ 'og:type': 'events.event', 'og:title': 'COOK FOR PEACE' })}${ld({ '@type': 'Festival', name: 'COOK FOR PEACE FESTIVAL 3.0', startDate: '2026-12-18T09:00:00+01:00', location: { '@type': 'Place', name: 'The Stable', address: { addressLocality: 'Lagos' } } })}</head>`, page)
  assert.deepEqual([festival.kind, festival.title, festival.description, festival.highlight], ['event', 'COOK FOR PEACE FESTIVAL 3.0', 'The Stable, Lagos', 'Fri 18 Dec 2026, 9:00'])
  assert.equal(readPageMeta(`<head>${ld({ '@type': 'MusicEvent', name: 'Afronation', startDate: '2027-01-02' })}</head>`, page).highlight, 'Sat 2 Jan 2027')
})

test('a broken escape in an address the page gives is left out, not thrown', () => {
  const song = readPageMeta(`<head>${og({ 'og:type': 'music.song', 'og:title': 'Ye', 'music:musician': 'https://music.example.com/artist/caf%E9-lagos/1' })}</head>`, page)
  assert.deepEqual([song.kind, song.title, song.description], ['music', 'Ye', null])
})

test('a book, a profile and a place', () => {
  const book = readPageMeta(`<head>${ld({ '@type': 'Book', name: 'Things Fall Apart', author: { '@type': 'Person', name: 'Chinua Achebe' }, datePublished: '1958-06-17' })}</head>`, page)
  assert.deepEqual([book.kind, book.title, book.description, book.highlight], ['book', 'Things Fall Apart', 'Chinua Achebe', '1958'])

  const profile = readPageMeta(`<head>${og({ 'og:type': 'profile', 'og:title': 'Reshad Rahman (@ReshadRahman) on X', 'og:description': 'Reporting @fcbarcelona.', 'profile:username': 'ReshadRahman', 'profile:first_name': 'Reshad', 'profile:last_name': 'Rahman' })}</head>`, new URL('https://x.com/ReshadRahman'))
  assert.deepEqual([profile.kind, profile.title, profile.description, profile.highlight], ['profile', 'Reshad Rahman', 'Reporting @fcbarcelona.', '@ReshadRahman'])

  // Google Maps names the place in its address; its page is the same for every place.
  const maps = new URL('https://www.google.com/maps/place/Ile+Iyan+by+PODs,+339+Herbert+Macaulay+Wy,+Yaba,+Lagos/data=!4m2')
  const place = readPageMeta(`<head><title>Google Maps</title>${og({ 'og:image': 'https://maps.google.com/logo.png' })}</head>`, maps)
  assert.deepEqual([place.kind, place.title, place.description, place.image], ['place', 'Ile Iyan by PODs', '339 Herbert Macaulay Wy, Yaba, Lagos', null])
  assert.equal(mapsPlace(new URL('https://www.google.com/search?q=maps')), null)
})

test('prices and dates read as people say them', () => {
  assert.equal(price('330000.00', 'NGN'), '₦330,000')
  // Written for readers in Nigeria: a dollar is a US one.
  assert.equal(price(19.5, 'usd'), 'US$19.50')
  assert.equal(price('0', 'NGN'), undefined)
  assert.equal(price('12', 'naira'), undefined)
  assert.equal(whenOf('2026-12-18T09:00:00+01:00'), 'Fri 18 Dec 2026, 9:00')
  assert.equal(whenOf('2026-12-18T21:30:00Z'), 'Fri 18 Dec 2026, 21:30')
  assert.equal(whenOf('2026-13-01'), undefined)
  assert.equal(whenOf('soon'), undefined)
})
