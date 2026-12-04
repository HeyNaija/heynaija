import path from 'node:path'
import type { NextConfig } from 'next'

// The browser only ever talks to this origin. The NestJS API is proxied under
// /api and Ory Kratos (sign-in, sign-up, sessions) under /kratos, so cookies are
// first-party and no CORS is involved. The API's /internal routes are not proxied.
const apiInternalUrl = process.env.API_INTERNAL_URL ?? 'http://127.0.0.1:4000'
const kratosInternalUrl = process.env.KRATOS_INTERNAL_URL ?? 'http://127.0.0.1:4533'
// Public media bucket (MinIO locally). In a deployment nginx serves /media itself
// (infra/deploy/nginx/heynaija.conf.template), so this rewrite is only used in development.
// These three are read when `next build` runs: the Docker build passes them in.
const mediaInternalUrl = process.env.MEDIA_INTERNAL_URL ?? 'http://127.0.0.1:9100/heynaija-media'

const nextConfig: NextConfig = {
  // A self-contained server with only the files it needs, for the Docker image.
  output: 'standalone',
  // The monorepo root, so the standalone build includes workspace packages.
  outputFileTracingRoot: path.join(__dirname, '../..'),
  cacheComponents: true,
  // Keep the development badge from covering the mobile Home tab.
  devIndicators: false,
  partialPrefetching: true,
  // Dev is served on 127.0.0.1, the origin Kratos is configured to issue cookies
  // and redirects for (infra/kratos/kratos.yml).
  allowedDevOrigins: ['127.0.0.1'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
  async headers() {
    return [
      {
        // The push service worker (docs/adr/0011): never served from a cache, so a
        // fix reaches browsers on their next visit, and it may only load itself.
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ]
  },
  async rewrites() {
    return [
      // In a deployment nginx sends /api/v1/ straight to the API and never gets here
      // (docs/adr/0034): this proxy holds at most 256 requests at once per web process.
      // Kept for development and CI, which run no nginx.
      { source: '/api/v1/:path*', destination: `${apiInternalUrl}/v1/:path*` },
      // LiveKit's webhook for Gists (docs/adr/0017). The proxy passes the body through
      // untouched, which the signature needs; nginx lets only the LiveKit server post it.
      { source: '/api/internal/livekit/webhook', destination: `${apiInternalUrl}/internal/livekit/webhook` },
      { source: '/kratos/:path*', destination: `${kratosInternalUrl}/:path*` },
      { source: '/media/:path*', destination: `${mediaInternalUrl}/:path*` },
    ]
  },
}

export default nextConfig
