import { createClient } from '@supabase/supabase-js';

// Same Supabase project as mylopaws.app and mylopaws.com. Both values are public by design; the adopt_* functions guard the data.
export const SB_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://sbajixyhyyjpgkxrhltc.supabase.co';
export const SB_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'sb_publishable_3HscNwOMimpC7a35QPM2tA_Qni9VdWq';
export const supabase = createClient(SB_URL, SB_KEY);

export const PLAIN: Record<string, string> = {
  NOT_FOUND: 'This pet’s page isn’t available any more.', NOT_AVAILABLE: 'This pet isn’t looking for a home right now.',
  TOO_MANY: 'You’ve reached today’s limit. Please try again tomorrow.', BLOCKED: 'This account can’t post pets. Please write to us if this is a mistake.',
  LIMIT: 'You have 60 pets up already. Mark some as adopted first.', SIGN_IN: 'Please sign in again.', BAD_PHOTO: 'A photo didn’t upload properly. Please add it again.',
};
/** Browser calls. Throws a sentence people can act on. */
export async function call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(PLAIN[error.message] ?? 'That didn’t go through. Check your internet and try again.');
  return data as T;
}
/** Server-side reads of public data. */
export async function read<T>(fn: string, args: Record<string, unknown>, revalidate: number): Promise<T | null> {
  const r = await fetch(`${SB_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: SB_KEY, 'content-type': 'application/json' }, body: JSON.stringify(args), ...(revalidate ? { next: { revalidate } } : { cache: 'no-store' as const }) });
  if (!r.ok) throw new Error(`${fn} ${r.status}`);
  return r.json();
}
