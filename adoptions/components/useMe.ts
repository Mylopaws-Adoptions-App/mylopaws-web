'use client';
import { useCallback, useEffect, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { call, supabase } from '@/lib/supabase';
import type { Mine } from '@/lib/pets';
export type Me = { rescuer: { name: string; org: string | null; blocked: boolean } | null; pets: Mine[] };
/** undefined = still checking, null = signed out */
export function useMe() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [me, setMe] = useState<Me | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  const uid = session?.user.id;
  const load = useCallback(async () => { if (!uid) return; setErr(''); try { setMe(await call<Me>('adopt_me')); } catch (e) { setErr((e as Error).message); } }, [uid]);
  useEffect(() => { if (uid) void load(); else setMe(null); }, [uid, load]);
  return { session, uid, me, err, load };
}
