'use client';
import { createClient } from '@supabase/supabase-js';

// Same Supabase project as mylopaws.app and mylopaws.com. Both values are public by design; row-level security protects the data.
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://sbajixyhyyjpgkxrhltc.supabase.co',
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'sb_publishable_3HscNwOMimpC7a35QPM2tA_Qni9VdWq',
);
