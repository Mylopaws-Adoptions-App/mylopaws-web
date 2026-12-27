import { headers } from 'next/headers';
import { cache } from 'react';
import { read } from './supabase';
import type { Pet } from './pets';
/** Turn on when Kush says launch. Until then Google is asked not to list the site; shared links work normally. */
export const LIVE = false;
export async function origin() {
  const h = await headers(), host = h.get('x-forwarded-host') ?? h.get('host') ?? 'www.mylopaws.org';
  return `${/^(localhost|127\.)/.test(host) ? 'http' : 'https'}://${host}`;
}
export const getPet = cache((slug: string) => (/^[a-z0-9-]{3,40}$/.test(slug) ? read<Pet>('adopt_pet', { p_slug: slug }, 0) : Promise.resolve(null)));
