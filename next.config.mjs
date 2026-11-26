/** @type {import('next').NextConfig} */
const securityHeaders = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // geolocation is used by the ops trip screen; payments run in Razorpay's checkout
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(self), payment=(self "https://checkout.razorpay.com" "https://api.razorpay.com")' },
  // Safe CSP subset: stops clickjacking of the logged-in app and ops board, <base> hijacking and plugins.
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; upgrade-insecure-requests" },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin-allow-popups' },
];

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    // Vercel bills each (image × width) as a transformation. Every image on this app is shown at 480px or less,
    // so a short width list covers all slots at 2x without paying for unused sizes. All values are Next defaults,
    // so already-cached transformations are reused.
    imageSizes: [128, 256, 384],
    deviceSizes: [640, 1080],
    minimumCacheTTL: 2678400, // 31 days: re-transform only when an image changes
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'sbajixyhyyjpgkxrhltc.supabase.co',
        pathname: '/storage/v1/object/public/**',
      },
    ],
  },
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }];
  },
};
export default nextConfig;
