'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Gate, { useUid } from '@/components/Gate';
import PetForm from '@/components/PetForm';
import FileList from '@/components/FileList';
import { Button, Loading, Next, Paw, Problem, Shell } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { FILE_COLS, PET_COLS, type Pet, type PetFile } from '@/lib/files';

function Home() {
  const uid = useUid();
  const router = useRouter();
  const [pets, setPets] = useState<Pet[] | null>(null);
  const [files, setFiles] = useState<PetFile[]>([]);
  const [err, setErr] = useState(false);
  const [adding, setAdding] = useState(false);
  const load = useCallback(async () => {
    setErr(false);
    // staff accounts can read every pet, so always ask for this person's own
    const [p, f] = await Promise.all([
      supabase.from('pets').select(PET_COLS).eq('customer_id', uid).order('created_at'),
      supabase.from('pet_files').select(FILE_COLS).eq('customer_id', uid),
    ]);
    if (p.error || f.error) return setErr(true);
    setPets(p.data as Pet[]); setFiles(f.data as PetFile[]);
  }, [uid]);
  useEffect(() => { void load(); }, [load]);
  const loose = files.filter((f) => !f.pet_id);
  return (
    <Shell title="Your pets" sub="Tap a pet to open its file"
      action={<button type="button" onClick={() => void supabase.auth.signOut({ scope: 'local' })} className="min-h-[48px] px-2 text-[15px] font-semibold">Log out</button>}
      footer={pets ? <Button onClick={() => setAdding(true)}>Add a pet</Button> : undefined}>
      {err ? <><Problem>We couldn’t load your pets. Check your internet and try again.</Problem><Button kind="secondary" onClick={() => void load()}>Try again</Button></>
        : !pets ? <Loading />
        : !pets.length ? <div className="py-10 text-center"><Paw className="mx-auto h-14 w-14 text-plum-tint" /><p className="mt-4 text-[18px] font-bold text-ink">Add your first pet</p><p className="mt-1 text-[15px]">Then upload its vaccination card, so it’s with you at the next vet visit.</p></div>
        : <ul className="space-y-3">{pets.map((p) => { const n = files.filter((f) => f.pet_id === p.id).length; return (
          <li key={p.id}><Link href={`/pet/${p.id}`} className="flex min-h-[84px] items-center gap-4 rounded-card bg-white p-4 shadow-card ring-1 ring-line">
            <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-mint text-[22px] font-extrabold text-plum">{p.name.slice(0, 1).toUpperCase()}</span>
            <span className="min-w-0 flex-1"><span className="block truncate text-[18px] font-bold text-ink">{p.name}</span><span className="block truncate text-[15px]">{[p.breed, n === 1 ? '1 file' : `${n} files`].filter(Boolean).join(' · ')}</span></span>
            <span className="text-plum"><Next /></span></Link></li>); })}</ul>}
      {!err && loose.length > 0 && <div className="mt-9"><p className="mb-4 rounded-card bg-butter p-4 text-[15px] text-ink">These files belonged to a pet that was removed from your Mylopaws account.</p><FileList files={loose} onChanged={() => void load()} /></div>}
      {adding && <PetForm uid={uid} onClose={() => setAdding(false)} onSaved={(p) => router.push(`/pet/${p.id}`)} />}
    </Shell>
  );
}
export default function Page() { return <Gate><Home /></Gate>; }
