import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AdoptForm from '@/components/AdoptForm';
import { getPet } from '@/lib/site';
export const metadata: Metadata = { title: 'Adopt', robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const p = await getPet((await params).slug); if (!p) notFound();
  if (p.status !== 'available') redirect(`/p/${p.slug}`);
  return <AdoptForm slug={p.slug} name={p.name} rescuer={p.rescuer?.name ?? 'the rescuer'} />;
}
