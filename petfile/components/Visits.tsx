'use client';
import { Analytics } from '@vercel/analytics/next';
/** Cookieless visit counts. Pet ids never leave the app. */
export default function Visits() {
  return <Analytics beforeSend={(e) => ({ ...e, url: e.url.replace(/\/pet\/[^/?#]+/, '/pet') })} />;
}
