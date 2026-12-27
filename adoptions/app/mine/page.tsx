'use client';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import SignIn from '@/components/SignIn';
import { Button, Loading, Problem, Shell } from '@/components/ui';
import { linkBtn } from '@/lib/styles';
import { useMe } from '@/components/useMe';
import { photo, type Mine } from '@/lib/pets';
import { supabase } from '@/lib/supabase';
const state = (p: Mine) => (p.listed === 'blocked' ? 'Taken down' : p.status === 'adopted' ? 'Adopted' : p.status === 'on_hold' ? 'On hold' : 'Looking for a home');
export default function MinePage() {
  const router = useRouter(), { session, me, err, load } = useMe();
  if (session === null) return <Shell title="Your pets" sub="Sign in to see them." onBack={() => router.push('/')}><SignIn /></Shell>;
  return (
    <Shell title="Your pets" sub={me?.rescuer ? `Hello, ${me.rescuer.name.split(' ')[0]}` : undefined} onBack={() => router.push('/')} footer={me ? <Link href="/new" className={`${linkBtn} bg-plum text-white`}>Add a pet</Link> : undefined}>
      {err ? <><Problem>{err}</Problem><Button onClick={load}>Try again</Button></> : !me ? <Loading /> : <>
        {me.pets.length ? <ul className="space-y-3">{me.pets.map((p) => <li key={p.id}><Link href={`/mine/${p.id}`} className="flex items-center gap-4 rounded-card border border-line p-3 active:bg-plum-soft"><span className="relative h-20 w-16 shrink-0 overflow-hidden rounded-input bg-alt"><Image src={photo(p.photos[0])} alt="" fill sizes="64px" className="object-cover" /></span><span className="min-w-0"><b className="block truncate text-[17px] text-ink">{p.name}</b><span className="block text-[14px]">{state(p)}</span><span className="block text-[14px] font-semibold text-plum">{p.enquiries} {p.enquiries === 1 ? 'request' : 'requests'} · {p.views} {p.views === 1 ? 'visit' : 'visits'}</span></span></Link></li>)}</ul>
          : <p className="rounded-card bg-plum-soft px-5 py-6 text-center text-[16px]">You haven’t added a pet yet. It takes about three minutes.</p>}
        <button type="button" onClick={() => supabase.auth.signOut().then(() => router.push('/'))} className="mt-8 min-h-[48px] w-full text-[15px] font-semibold text-muted underline">Sign out</button></>}
    </Shell>
  );
}
