/**
 * Docker's health check for the web app (infra/deploy/compose.yml, docs/adr/0038).
 * It asks nothing of the API, so a failing check means this server does not
 * answer, not that something behind it is down: the API has a check of its own.
 */
export function GET() {
  return new Response('ok\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } })
}
