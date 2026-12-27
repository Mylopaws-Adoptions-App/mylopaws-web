import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// Photos live in the shared Supabase project; the address can be swapped for tests.
const sb = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://sbajixyhyyjpgkxrhltc.supabase.co');

/** @type {import('next').NextConfig} */
export default {
  reactStrictMode: true,
  poweredByHeader: false,
  images: { remotePatterns: [{ protocol: sb.protocol.slice(0, -1), hostname: sb.hostname, port: sb.port, pathname: '/storage/v1/object/public/adopt-photos/**' }], minimumCacheTTL: 2678400 },
  outputFileTracingIncludes: { '/p/[slug]/card/[kind]': ['./assets/*.woff'] },
  outputFileTracingRoot: dirname(fileURLToPath(import.meta.url)),
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests" },
      ],
    }];
  },
};
