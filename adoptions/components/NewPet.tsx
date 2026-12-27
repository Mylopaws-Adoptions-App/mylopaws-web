'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { track } from '@vercel/analytics';
import { photo, textProblem, TRAITS, writeUp, type Draft, type Mine, type Yn } from '@/lib/pets';
import { dropPhotos, shrink, upload } from '@/lib/photos';
import { call } from '@/lib/supabase';
import { Poster } from './Poster';
import SignIn from './SignIn';
import { Steps } from './Steps';
import { Area, Button, Chips, Close, Field, Loading, Picture, Problem, Shell, Tick } from './ui';
import { useMe } from './useMe';

type Pic = { key: string; src: string; path?: string; blob?: Blob };
const EMPTY: Draft = { name: '', species: null, sex: null, age_months: null, breed: '', size: null, city: 'Bengaluru', area: '', vaccinated: 'unsure', dewormed: 'unsure', sterilised: 'unsure', kids: 'unsure', dogs: 'unsure', cats: 'unsure', health_note: '', traits: [], met: '' };
const YN: { id: Yn; label: string }[] = [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }, { id: 'unsure', label: 'Not sure' }];
const KEY = 'adopt-draft';
const HEAD = [['Who are we helping?', 'Clear, bright photos matter most.'], ['A few basics', 'Your best guess is fine.'], ['Health and home', 'Say “Not sure” if you don’t know. Honest pages work better.'], ['What are they like?', 'Pick up to five. We’ll write the story from these.'], ['Your post', 'Change any word you like.'], ['Almost there', 'So adopters can reach you.']];

export default function NewPet() {
  const router = useRouter(), editId = useSearchParams().get('edit');
  const { session, uid, me, err: meErr, load } = useMe();
  const [step, setStep] = useState(0), [d, setD] = useState<Draft>(EMPTY), [pics, setPics] = useState<Pic[]>([]), [num, setNum] = useState(''), [unit, setUnit] = useState<'m' | 'y'>('m');
  const [head, setHead] = useState(''), [story, setStory] = useState(''), [turn, setTurn] = useState(0), [touched, setTouched] = useState(false), [promise, setPromise] = useState(false);
  const [who, setWho] = useState(''), [org, setOrg] = useState(''), [busy, setBusy] = useState(''), [err, setErr] = useState(''), [old, setOld] = useState<Mine | null>(null);
  const input = useRef<HTMLInputElement>(null), ready = useRef(false), srcs = useRef<string[]>([]);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setD((x) => ({ ...x, [k]: v })); setErr(''); };

  useEffect(() => { // a half-finished form survives a closed tab; photos have to be added again
    if (!editId) try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s) { setD({ ...EMPTY, ...s.d }); setNum(s.num ?? ''); setUnit(s.unit === 'y' ? 'y' : 'm'); } } catch { /* start fresh */ }
    ready.current = true;
    return () => srcs.current.forEach((s) => URL.revokeObjectURL(s));
  }, [editId]);
  useEffect(() => { if (ready.current && !editId && (d.name || d.met || d.traits.length)) try { localStorage.setItem(KEY, JSON.stringify({ d, num, unit })); } catch { /* storage off */ } }, [d, num, unit, editId]);
  useEffect(() => { // editing: fill the form once
    if (!editId || !me || old) return;
    const p = me.pets.find((x) => x.id === editId); if (!p) return;
    setOld(p); setD({ ...EMPTY, ...p, breed: p.breed ?? '', area: p.area ?? '', health_note: p.health_note ?? '', met: '' });
    const y = p.age_months >= 24 && p.age_months % 12 === 0; setUnit(y ? 'y' : 'm'); setNum(String(y ? p.age_months / 12 : p.age_months));
    setPics(p.photos.map((f) => ({ key: f, src: photo(f), path: f }))); setHead(p.headline); setStory(p.story); setTouched(true); setPromise(true);
  }, [editId, me, old]);
  const months = num === '' ? null : Number(num) * (unit === 'y' ? 12 : 1);
  const draft = useMemo(() => ({ ...d, age_months: months }), [d, months]);

  const add = async (files: FileList | null) => {
    if (!files?.length) return; setErr(''); setBusy('photos');
    try { for (const f of Array.from(files).slice(0, 5 - pics.length)) { const blob = await shrink(f), src = URL.createObjectURL(blob); srcs.current.push(src); setPics((x) => (x.length < 5 ? [...x, { key: src, src, blob }] : x)); } if (files.length > 5 - pics.length) setErr('Five photos is the most a page can have.'); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(''); if (input.current) input.current.value = ''; }
  };
  const fresh = (t: number) => { const w = writeUp(draft, t); setTurn(t); setHead(w.headline); setStory(w.story); setTouched(false); };
  const check = (): string => {
    if (step === 0) return !pics.length ? 'Please add at least one photo.' : !d.name.trim() ? 'Please add a name. A temporary one is fine.' : !d.species ? 'Please choose dog or cat.' : !d.sex ? 'Please choose male or female.' : textProblem(d.name);
    if (step === 1) return months === null || !Number.isInteger(months) || months > 300 ? 'Please check the age.' : d.city.trim().length < 2 ? 'Please add the city.' : textProblem(`${d.breed} ${d.area} ${d.city}`);
    if (step === 2) return textProblem(d.health_note ?? '');
    if (step === 3) return !d.traits.length ? 'Please pick at least one.' : textProblem(d.met);
    if (step === 4) return head.trim().length < 3 ? 'Please add a headline.' : story.trim().length < 20 ? 'Please add a little more to the story.' : textProblem(`${head}\n${story}`) || (promise ? '' : 'Please tick the box to continue.');
    return '';
  };
  const go = (n: number) => { setErr(''); setStep(n); scrollTo(0, 0); };
  const next = () => {
    const e = check(); if (e) return setErr(e);
    if (step === 3 && (!touched || !story)) fresh(turn);
    if (step === 4 && uid && me?.rescuer) return void publish();
    go(step + 1);
  };
  const publish = async () => {
    if (!uid) return;
    const fresh_: string[] = [];
    setErr('');
    try {
      if (!me?.rescuer) { if (who.trim().length < 2) return setErr('Please add your name.'); setBusy('Saving…'); await call('adopt_save_me', { p_name: who, p_org: org || null }); }
      const paths: string[] = [];
      for (const [i, p] of pics.entries()) { setBusy(`Uploading photo ${i + 1} of ${pics.length}…`); if (p.path) paths.push(p.path); else { const f = await upload(uid, p.blob!); fresh_.push(f); paths.push(f); } }
      setBusy('Saving…');
      const { met: _met, ...rest } = draft; void _met;
      const r = await call<{ id: string; slug: string }>('adopt_save_pet', { p: { ...rest, headline: head, story, photos: paths }, p_id: editId });
      if (old) void dropPhotos(old.photos.filter((f) => !paths.includes(f)));
      track(editId ? 'pet_edited' : 'pet_added', { species: d.species! }); try { localStorage.removeItem(KEY); } catch { /* fine */ }
      router.push(`/mine/${r.id}${editId ? '' : '?new=1'}`);
    } catch (e) { void dropPhotos(fresh_); setErr((e as Error).message); setBusy(''); }
  };

  if (editId && session === null) return <Shell title="Sign in to edit"><SignIn /></Shell>;
  if (editId && !old) return <Shell title="Edit your pet" onBack={() => router.push('/mine')}>{meErr ? <><Problem>{meErr}</Problem><Button onClick={load}>Try again</Button></> : me ? <Problem>We couldn’t find this pet in your account.</Problem> : <Loading />}</Shell>;
  const onBack = busy && busy !== 'photos' ? undefined : () => (step ? go(step - 1) : router.push(editId ? `/mine/${editId}` : '/'));
  const last = step === 5 || (step === 4 && !!uid && !!me?.rescuer);
  const foot = step === 5 && !uid ? undefined : <Button busy={!!busy} onClick={step === 5 ? publish : next}>{busy && busy !== 'photos' ? busy : last ? (editId ? 'Save changes' : 'Create the page') : 'Next'}</Button>;
  return (
    <Shell title={HEAD[step][0]} sub={HEAD[step][1]} onBack={onBack} footer={foot}>
      <Steps at={Math.min(step, 4)} of={5} />
      {step === 0 && <>
        <p className="mb-1.5 text-[14px] font-medium">Photos (1 to 5). The first one goes on the poster.</p>
        <ul className="mb-5 grid grid-cols-3 gap-3">
          {pics.map((p, i) => <li key={p.key} className={`relative aspect-[4/5] overflow-hidden rounded-input bg-alt ${i === 0 ? 'ring-[3px] ring-plum' : ''}`}>
            <button type="button" aria-label={i ? `Make photo ${i + 1} the main photo` : 'Main photo'} disabled={!i} onClick={() => setPics([p, ...pics.filter((x) => x !== p)])} className="h-full w-full"><img src={p.src} alt="" className="h-full w-full object-cover" /></button>
            <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => setPics(pics.filter((x) => x !== p))} className="absolute right-0 top-0 flex h-12 w-12 items-start justify-end p-1.5"><span className="flex h-7 w-7 items-center justify-center rounded-full bg-black/70 p-1 text-white"><Close /></span></button>
            {i === 0 && <span className="absolute bottom-0 left-0 right-0 bg-plum py-0.5 text-center text-[12px] font-semibold text-white">Main</span>}</li>)}
          {pics.length < 5 && <li><button type="button" onClick={() => input.current?.click()} disabled={busy === 'photos'} className="flex aspect-[4/5] w-full flex-col items-center justify-center gap-1 rounded-input border-2 border-dashed border-plum bg-plum-soft text-[14px] font-semibold text-plum"><Picture />{busy === 'photos' ? 'Adding…' : 'Add photos'}</button></li>}
        </ul>
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => add(e.target.files)} aria-label="Choose photos" />
        {pics.length > 1 && <p className="-mt-3 mb-5 text-[13px] text-muted">Tap a photo to make it the main one.</p>}
        <Field label="Name" value={d.name} maxLength={40} autoComplete="off" onChange={(e) => set('name', e.target.value)} />
        <Chips label="Pet" options={[{ id: 'dog', label: 'Dog' }, { id: 'cat', label: 'Cat' }]} value={d.species} onChange={(v) => setD((x) => ({ ...x, species: v, traits: x.traits.filter((t) => { const o = TRAITS.find((y) => y.id === t)?.only; return !o || o === v; }) }))} />
        <Chips label="Sex" options={[{ id: 'male', label: 'Male' }, { id: 'female', label: 'Female' }]} value={d.sex} onChange={(v) => set('sex', v)} />
      </>}
      {step === 1 && <>
        <Field label="Age" inputMode="numeric" value={num} maxLength={3} placeholder="For example, 8" onChange={(e) => { setNum(e.target.value.replace(/\D/g, '')); setErr(''); }} />
        <Chips label="Months or years?" options={[{ id: 'm', label: 'Months' }, { id: 'y', label: 'Years' }]} value={unit} onChange={setUnit} />
        <Field label="Breed (optional)" value={d.breed ?? ''} maxLength={60} placeholder="Indie, Labrador mix…" onChange={(e) => set('breed', e.target.value)} />
        <Chips label="Size when grown (optional)" options={[{ id: 'small', label: 'Small' }, { id: 'medium', label: 'Medium' }, { id: 'large', label: 'Large' }]} value={d.size} onChange={(v) => set('size', d.size === v ? null : v)} />
        <Field label="City" value={d.city} maxLength={60} onChange={(e) => set('city', e.target.value)} />
        <Field label="Area (optional)" value={d.area ?? ''} maxLength={60} placeholder="HSR Layout" onChange={(e) => set('area', e.target.value)} />
        <p className="-mt-2 text-[13px] text-muted">The area only. Never add your full address.</p>
      </>}
      {step === 2 && <>
        {([['vaccinated', 'Vaccinated?'], ['dewormed', 'Dewormed?'], ['sterilised', 'Sterilised?'], ['kids', 'Good with children?'], ['dogs', 'Good with dogs?'], ['cats', 'Good with cats?']] as const).map(([k, l]) => <Chips key={k} label={l} options={YN} value={d[k]} onChange={(v) => set(k, v)} />)}
        <Area label="Anything about their health? (optional)" hint="An old injury, a skin problem, medicine they take." rows={3} maxLength={300} value={d.health_note ?? ''} onChange={(e) => set('health_note', e.target.value)} />
      </>}
      {step === 3 && <>
        <div role="group" aria-label="Personality" className="mb-6 flex flex-wrap gap-2">{TRAITS.filter((t) => !t.only || t.only === d.species).map((t) => { const on = d.traits.includes(t.id); return <button key={t.id} type="button" aria-pressed={on} disabled={!on && d.traits.length >= 5} onClick={() => set('traits', on ? d.traits.filter((x) => x !== t.id) : [...d.traits, t.id])} className={`min-h-[48px] rounded-full px-5 text-[15px] font-semibold disabled:text-[#8A8A8A] ${on ? 'bg-ink text-white' : 'border border-line bg-white text-body'}`}>{t.label}</button>; })}</div>
        <Area label={`How did you meet ${d.name.trim() || 'them'}? (optional)`} hint="One or two sentences. This is the part people remember." rows={4} maxLength={500} placeholder="I found her under a parked car near Agara Lake in the rain…" value={d.met} onChange={(e) => set('met', e.target.value)} />
      </>}
      {step === 4 && <>
        <Area label="Headline" rows={2} maxLength={120} value={head} onChange={(e) => { setHead(e.target.value); setTouched(true); setErr(''); }} />
        <Area label="Story" rows={12} maxLength={1500} value={story} onChange={(e) => { setStory(e.target.value); setTouched(true); setErr(''); }} />
        {(!editId || d.traits.length > 0) && <div className="mb-6"><Button kind="secondary" onClick={() => fresh(turn + 1)}>{touched ? 'Write it again for me' : 'Try another version'}</Button></div>}
        <p className="mb-3 text-[14px] font-medium">How the poster will look</p>
        <Poster p={{ name: d.name.trim(), species: d.species ?? 'dog', breed: d.breed || null, age_months: months ?? 0, area: d.area || null, city: d.city, traits: d.traits, photos: [], headline: head, status: 'available' }} src={pics[0]?.src} />
        <div className="mt-6"><Tick checked={promise} onChange={(v) => { setPromise(v); setErr(''); }}>These details are true, I’m caring for {d.name.trim() || 'this pet'} or have the carer’s permission, and the adoption is free. I agree to the <a href="/rules" target="_blank" className="font-semibold text-plum underline">adoption rules</a>.</Tick></div>
      </>}
      {step === 5 && (!uid ? <SignIn /> : !me ? (meErr ? <><Problem>{meErr}</Problem><Button kind="secondary" onClick={load}>Try again</Button></> : <Loading />) : me.rescuer ? <p className="text-[16px]">Welcome back, {me.rescuer.name.split(' ')[0]}. {d.name.trim()}’s page is ready to create.</p> : <>
        <Field label="Your name" autoComplete="name" maxLength={60} value={who} onChange={(e) => { setWho(e.target.value); setErr(''); }} /><p className="-mt-2 mb-4 text-[13px] text-muted">Only your first name shows on the page.</p>
        <Field label="Rescue group or NGO (optional)" maxLength={80} value={org} onChange={(e) => setOrg(e.target.value)} /></>)}
      <Problem>{err}</Problem>
    </Shell>
  );
}
