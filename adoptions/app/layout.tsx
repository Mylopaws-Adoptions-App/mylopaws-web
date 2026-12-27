import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import './globals.css';
import Visits from '@/components/Visits';
import { LIVE, origin } from '@/lib/site';

// Same self-hosted Montserrat as mylopaws.com.
const mont = localFont({
  src: [
    { path: '../node_modules/@fontsource/montserrat/files/montserrat-latin-400-normal.woff2', weight: '400', style: 'normal' },
    { path: '../node_modules/@fontsource/montserrat/files/montserrat-latin-500-normal.woff2', weight: '500', style: 'normal' },
    { path: '../node_modules/@fontsource/montserrat/files/montserrat-latin-600-normal.woff2', weight: '600', style: 'normal' },
    { path: '../node_modules/@fontsource/montserrat/files/montserrat-latin-700-normal.woff2', weight: '700', style: 'normal' },
    { path: '../node_modules/@fontsource/montserrat/files/montserrat-latin-800-normal.woff2', weight: '800', style: 'normal' },
  ],
  variable: '--font-mont', display: 'swap', adjustFontFallback: 'Arial',
});

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: new URL(await origin()),
    title: { default: 'Mylopaws Adoptions: rescue dogs and cats in Bengaluru', template: '%s | Mylopaws Adoptions' },
    description: 'Rescuers in Bengaluru: add photos and a few details, and get a page for your rescue that you can share on WhatsApp, Instagram and Facebook. Free, always.',
    openGraph: { siteName: 'Mylopaws Adoptions', type: 'website', locale: 'en_IN' },
    robots: LIVE ? undefined : { index: false, follow: false },
  };
}
export const viewport: Viewport = { themeColor: '#681947', width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content' };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en-IN" className={mont.variable}><body>{children}<Visits /></body></html>;
}
