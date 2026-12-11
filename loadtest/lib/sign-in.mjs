// Signing a load-test member in the way a browser does: a sign-in flow through
// the web app's /kratos proxy, "Email me a code", and the code read from Mailpit.
// Used by sessions.mjs (players and members) and trivia-host.mjs (the host).
import { env } from './target.mjs'

/** A tiny cookie jar: enough for Kratos's CSRF cookie and the session cookie. */
const jar = () => {
  const cookies = new Map()
  return {
    take(res) {
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';')
        const eq = pair.indexOf('=')
        cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1))
      }
    },
    header: () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    get: (name) => cookies.get(name),
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function codeFromMailpit(email, notBefore) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${env.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)
    if (!res.ok) throw new Error(`Mailpit: ${res.status}`)
    const { messages } = await res.json()
    const msg = messages.find((m) => new Date(m.Created) >= notBefore)
    const code = msg?.Snippet.match(/\b(\d{6})\b/)?.[1]
    if (code) {
      await fetch(`${env.mailpitUrl}/api/v1/messages`, {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ IDs: messages.map((m) => m.ID) }),
      })
      return code
    }
    await sleep(500)
  }
  throw new Error(`no sign-in code for ${email} in Mailpit after 30s`)
}

export async function signIn(idx) {
  const email = `lt_${idx}@loadtest.test`
  const cookies = jar()
  const json = { accept: 'application/json', 'content-type': 'application/json' }

  let res = await fetch(`${env.baseUrl}/kratos/self-service/login/browser`, { headers: json, redirect: 'manual' })
  cookies.take(res)
  const flow = await res.json()
  const csrf = flow.ui.nodes.find((n) => n.attributes.name === 'csrf_token').attributes.value
  const submit = (body) =>
    fetch(`${env.baseUrl}/kratos/self-service/login?flow=${flow.id}`, {
      method: 'POST',
      headers: { ...json, cookie: cookies.header() },
      body: JSON.stringify({ method: 'code', csrf_token: csrf, identifier: email, ...body }),
      redirect: 'manual',
    })

  const asked = new Date(Date.now() - 1000)
  res = await submit({})
  cookies.take(res)
  // 400 here is Kratos saying "code sent, now enter it".
  if (res.status !== 400 && !res.ok) throw new Error(`${email}: asking for a code got ${res.status}`)

  res = await submit({ code: await codeFromMailpit(email, asked) })
  cookies.take(res)
  const session = cookies.get('hn_session')
  if (!res.ok || !session) throw new Error(`${email}: entering the code got ${res.status} ${await res.text()}`)
  return { handle: `lt_${idx}`, cookie: session }
}
