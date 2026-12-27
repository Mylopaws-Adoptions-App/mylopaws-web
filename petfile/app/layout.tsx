import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-500.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-700.css';
import '@fontsource/poppins/latin-800.css';
import './globals.css';
import Visits from '@/components/Visits';

export const metadata: Metadata = {
  title: 'Pet File by Mylopaws',
  description: 'Keep your pet’s vaccination cards, prescriptions, lab reports and bills in one private place.',
  robots: { index: false, follow: false }, // hidden from Google until launch
};
export const viewport: Viewport = { themeColor: '#6B1A47', width: 'device-width', initialScale: 1, viewportFit: 'cover', interactiveWidget: 'resizes-content' };
export default function Root({ children }: { children: ReactNode }) {
  return <html lang="en-IN"><body className="font-sans antialiased">{children}<Visits /></body></html>;
}
