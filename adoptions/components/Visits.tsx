'use client';
import { Analytics } from '@vercel/analytics/next';
/** Cookieless visit counts. Pet pages are public, so only the rescuer's private pages are masked. */
export default function Visits() { return <Analytics beforeSend={(e) => ({ ...e, url: e.url.replace(/\/mine\/[^/?#]+/, '/mine/pet').replace(/edit=[^&]+/, 'edit=1') })} />; }
