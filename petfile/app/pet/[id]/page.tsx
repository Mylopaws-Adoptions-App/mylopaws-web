'use client';
import { useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Gate, { useUid } from '@/components/Gate';
import FileForm from '@/components/FileForm';
import FileList from '@/components/FileList';
import PetForm from '@/components/PetForm';
import { Button, Doc, Loading, Problem, Shell } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { FILE_COLS, PET_COLS, type Pet, type PetFile } from '@/lib/files';

function PetPage() {
  const uid = useUid();
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [pet, setPet] = useState<Pet | null>(null);
  const [files, setFiles] = useState<PetFile[]>([]);
  const [state, setState] = useState<'loading' | 'ok' | 'error' | 'missing'>('loading');
  const [open, setOpen] = useState<'' | 'file' | 'pet'>('');
  const load = useCallback(async () => {
    const [p, f] = await Promise.all([
      supabase.from('pets').select(PET_COLS).eq('id', id).eq('customer_id', uid).maybeSingle(),
      supabase.from('pet_files').select(FILE_COLS).eq('pet_id', id).eq('customer_id', uid),
    ]);
    if (p.error || f.error) return setState('error');
    if (!p.data) return setState('missing');
    setPet(p.data as Pet); setFiles(f.data as PetFile[]); setState('ok');
  }, [id, uid]);
  useEffect(() => { void load(); }, [load]);
  const back = () => router.push('/');
  if (!pet || state !== 'ok') return (
    <Shell title={state === 'missing' ? 'Pet not found' : 'Pet file'} onBack={back}>
      {state === 'loading' && <Loading />}
      {state === 'error' && <><Problem>We couldn’t load this file. Check your internet and try again.</Problem><Button kind="secondary" onClick={() => { setState('loading'); void load(); }}>Try again</Button></>}
      {state === 'missing' && <><p className="mb-5 text-[16px]">This pet isn’t in your account.</p><Button onClick={back}>See your pets</Button></>}
    </Shell>
  );
  const about = [pet.species === 'cat' ? 'Cat' : pet.species === 'dog' ? 'Dog' : null, pet.breed, pet.age_years != null ? `${pet.age_years} ${pet.age_years === 1 ? 'year' : 'years'}` : null].filter(Boolean).join(' · ');
  return (
    <Shell title={pet.name} sub={about || undefined} onBack={back}
      action={<button type="button" onClick={() => setOpen('pet')} className="min-h-[48px] px-2 text-[15px] font-semibold">Edit</button>}
      footer={<Button onClick={() => setOpen('file')}>Add a file</Button>}>
      {files.length ? <FileList files={files} onChanged={() => void load()} />
        : <div className="py-10 text-center text-plum"><span className="mx-auto flex h-16 w-16 items-center justify-center rounded-card bg-plum-soft"><Doc /></span><p className="mt-4 text-[18px] font-bold text-ink">No files yet</p><p className="mt-1 text-[15px] text-body">Start with {pet.name}’s vaccination card.</p></div>}
      {open === 'file' && <FileForm uid={uid} pet={pet} onClose={() => setOpen('')} onSaved={() => { setOpen(''); void load(); }} />}
      {open === 'pet' && <PetForm uid={uid} pet={pet} onClose={() => setOpen('')} onSaved={(p) => { setPet(p); setOpen(''); }} />}
    </Shell>
  );
}
export default function Page() { return <Gate><PetPage /></Gate>; }
