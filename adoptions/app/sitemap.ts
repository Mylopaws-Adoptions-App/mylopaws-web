import type { MetadataRoute } from 'next';
import type { Pet } from '@/lib/pets';
import { LIVE, origin } from '@/lib/site';
import { read } from '@/lib/supabase';
export const dynamic = 'force-dynamic';
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!LIVE) return [];
  const o = await origin(), pets = (await read<Pet[]>('adopt_list', {}, 600).catch(() => null)) ?? [];
  return [{ url: o }, { url: `${o}/rules` }, ...pets.map((p) => ({ url: `${o}/p/${p.slug}`, lastModified: p.updated_at }))];
}
