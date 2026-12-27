import type { Metadata } from 'next';
import { Suspense } from 'react';
import NewPet from '@/components/NewPet';
export const metadata: Metadata = { title: 'Find a rescue a home', description: 'Add photos, tick what’s true, and get a page to share. Free.' };
export default function Page() { return <Suspense><NewPet /></Suspense>; }
