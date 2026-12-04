// Signs seeded load-test members in through Kratos's API flow (emailed code read
// from Mailpit) and prints their session tokens as JSON: [{ idx, id, token }].
// The browser flow in loadtest/sessions.mjs needs the web app on :3000, which is
// another project's server on this Mac today.
//
//   node tokens.mjs <count>
const kratos = process.env.KRATOS_PUBLIC_URL ?? 'http://127.0.0.1:4533'
const mailpit = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8026'
const count = Number(process.argv[2] ?? 10)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function code(email, since) {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`)
    const { messages } = await res.json()
    const msg = messages.find((m) => new Date(m.Created) >= since)
    const found = msg?.Snippet.match(/\b(\d{6})\b/)?.[1]
    if (found) return found
    await sleep(500)
  }
  throw new Error(`no code for ${email}`)
}

async function signIn(idx) {
  const email = `lt_${idx}@loadtest.test`
  const flow = await (await fetch(`${kratos}/self-service/login/api`)).json()
  const since = new Date(Date.now() - 2000)
  const post = (body) =>
    fetch(`${kratos}/self-service/login?flow=${flow.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    })
  await post({ method: 'code', identifier: email })
  const res = await post({ method: 'code', identifier: email, code: await code(email, since) })
  const json = await res.json()
  if (!json.session_token) throw new Error(`${email}: ${JSON.stringify(json).slice(0, 300)}`)
  return { idx, id: json.session.identity.id, token: json.session_token }
}

const out = []
for (let i = 0; i < count; i++) out.push(await signIn(i))
console.log(JSON.stringify(out))
