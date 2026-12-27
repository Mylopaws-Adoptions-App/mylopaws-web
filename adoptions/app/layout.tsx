import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import './globals.css';
import Visits from '@/components/Visits';
import { LIVE, origin } from '@/lib/site';

export async function generateMetadata(): Promise<Metadata> {
  return {
    metadataBase: new URL(await origin()),
    title: { default: 'Mylopaws Adoptions: rescue dogs and cats in Bengaluru', template: '%s | Mylopaws Adoptions' },
    description: 'Rescuers in Bengaluru: add photos and a few details, and get a page for your rescue that you can share on WhatsApp, Instagram and Facebook. Free, always.',
    openGraph: { siteName: 'Mylopaws Adoptions', type: 'website', locale: 'en_IN' },
    robots: LIVE ? undefined : { index: false, follow: false },
  };
}
export const viewport: Viewport = { themeColor: '#6B1A47', width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content' };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en-IN"><body className="font-sans antialiased">{children}<Visits /></body></html>;
}
