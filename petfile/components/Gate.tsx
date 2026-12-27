'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import SignIn from './SignIn';
import { Button, Loading, Problem, Shell } from './ui';

const Ctx = createContext<Session | null>(null);
export const useUid = () => useContext(Ctx)!.user.id;

export default function Gate({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [ready, setReady] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  const uid = session?.user.id, phone = session?.user.phone;
  // Pets and files hang off the shared customers row, so it must exist before anything is saved. Only id and phone are written.
  useEffect(() => {
    if (!uid) return setReady(null);
    setFailed(false);
    void supabase.from('customers').upsert({ id: uid, ...(phone ? { phone_number: `+${phone.replace(/^\+/, '')}` } : {}) }, { onConflict: 'id' }).then(({ error }) => (error ? setFailed(true) : setReady(uid)));
  }, [uid, phone, n]);
  if (session === null) return <SignIn />;
  if (failed) return <Shell title="Something went wrong"><Problem>We couldn’t open your account. Check your internet and try again.</Problem><Button onClick={() => setN((x) => x + 1)}>Try again</Button></Shell>;
  if (!session || ready !== uid) return <Shell title="Opening your files"><Loading /></Shell>;
  return <Ctx.Provider value={session}>{children}</Ctx.Provider>;
}
