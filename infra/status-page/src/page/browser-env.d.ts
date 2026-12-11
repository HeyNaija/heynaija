// For tsconfig.client.json only. The page's script shares views.ts with the Worker,
// and views.ts reaches servers.ts, whose serverKeys(env) names the Worker's Env. The
// script never calls it; this empty Env stands in for the Worker's types, which
// clash with the browser's.
interface Env {}
