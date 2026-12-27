'use client';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { LoadingState } from '@/components/design';

// Mylopaws Adoptions: approve pets for the public list, act on reports. The pet's link already works before approval.
const SITE = 'https://mylopaws-adoptions.vercel.app';
type Row = {
  id: string; slug: string; name: string; species: string; sex: string; breed: string | null; age_months: number; city: string; area: string | null; headline: string; story: string; health_note: string | null; photos: string[];
  status: 'available' | 'on_hold' | 'adopted'; listed: 'pending' | 'approved' | 'declined' | 'blocked'; views: number; enquiries: number; created_at: string;
  rescuer: string; org: string | null; rescuer_phone: string; reports: { reason: string; note: string | null; at: string }[];
};
const WHY: Record<string, string> = { selling: 'Asking for money', breeding: 'Breeder', stolen: 'Lost or stolen pet', cruelty: 'Cruelty', fake: 'Fake', other: 'Other' };
const TABS = [{ id: 'todo', label: 'To check' }, { id: 'live', label: 'On the list' }, { id: 'home', label: 'Adopted' }, { id: 'rest', label: 'Not listed' }] as const;
type Tab = (typeof TABS)[number]['id'];
const tabOf = (r: Row): Tab => (r.reports.length ? 'todo' : r.listed === 'blocked' || r.listed === 'declined' ? 'rest' : r.status === 'adopted' ? 'home' : r.listed === 'pending' ? 'todo' : 'live');
const BTN = 'inline-flex min-h-[48px] flex-1 items-center justify-center rounded-full px-4 text-[15px] font-bold disabled:opacity-50';

export default function OpsAdoptions() {
  const [rows, setRows] = useState<Row[] | null>(null), [tab, setTab] = useState<Tab>('todo'), [busy, setBusy] = useState(''), [err, setErr] = useState(''), [sure, setSure] = useState('');
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('adopt_admin_list');
    if (error) setErr('We couldn’t load the pets. Please try again.'); else { setErr(''); setRows(data as Row[]); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const decide = async (r: Row, d: 'approved' | 'declined' | 'blocked') => {
    setBusy(r.id); setErr('');
    const { error } = await supabase.rpc('adopt_review', { p_id: r.id, p_decision: d });
    if (error) setErr('That didn’t save. Please try again.'); else await load();
    setBusy(''); setSure('');
  };
  if (!rows) return err ? <main className="mx-auto max-w-2xl px-5 py-6"><p role="alert" className="mb-4 text-[15px] font-semibold text-danger">{err}</p><button onClick={load} className={`${BTN} w-full bg-plum text-white`}>Try again</button></main> : <LoadingState label="Loading adoptions…" />;
  const shown = rows.filter((r) => tabOf(r) === tab), total = (k: keyof Row) => rows.reduce((n, r) => n + (r[k] as number), 0);
  return (
    <main className="mx-auto max-w-2xl px-5 py-6">
      <h1 className="text-[22px] font-extrabold tracking-[-0.5px] text-ink">Adoptions</h1>
      <p className="mt-1 text-[14px] text-body">{rows.length} pets · {total('views')} visits · {total('enquiries')} requests · {rows.filter((r) => r.status === 'adopted').length} adopted</p>
      <div className="mt-4 flex gap-2 overflow-x-auto pb-1">{TABS.map((t) => { const n = rows.filter((r) => tabOf(r) === t.id).length; return <button key={t.id} aria-pressed={tab === t.id} onClick={() => setTab(t.id)} className={`min-h-[44px] shrink-0 rounded-full px-4 text-[14px] font-semibold ${tab === t.id ? 'bg-ink text-white' : 'border border-line bg-white text-body'}`}>{t.label}{n ? ` (${n})` : ''}</button>; })}</div>
      {err && <p role="alert" className="mt-4 text-[15px] font-semibold text-danger">{err}</p>}
      {!shown.length && <p className="mt-8 text-center text-[15px] text-body">{tab === 'todo' ? 'Nothing to check right now.' : 'No pets here.'}</p>}
      <ul className="mt-4 space-y-4">{shown.map((r) => (
        <li key={r.id} className={`rounded-card border bg-white p-4 shadow-card ${r.reports.length ? 'border-danger' : 'border-line'}`}>
          {r.reports.map((x, i) => <p key={i} className="mb-3 rounded-input bg-[#FDECEC] px-3 py-2 text-[14px] text-[#A8232A]"><b>Reported: {WHY[x.reason] ?? x.reason}</b>{x.note ? ` · ${x.note}` : ''}</p>)}
          <div className="flex gap-2 overflow-x-auto">{r.photos.map((p, i) => <img key={p} src={`${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/adopt-photos/${p}`} alt={`${r.name}, photo ${i + 1}`} loading="lazy" className="h-36 w-28 shrink-0 rounded-input bg-surface-alt object-cover" />)}</div>
          <p className="mt-3 text-[18px] font-bold text-ink">{r.name}</p>
          <p className="text-[14px] text-body">{[r.age_months < 24 ? `${r.age_months} months` : `${Math.floor(r.age_months / 12)} years`, r.sex, r.breed || r.species, [r.area, r.city].filter(Boolean).join(', ')].join(' · ')}</p>
          <p className="mt-2 text-[15px] font-semibold text-ink">{r.headline}</p>
          <p className="mt-1 whitespace-pre-line break-words text-[14px] leading-relaxed text-body">{r.story}</p>
          {r.health_note && <p className="mt-2 text-[14px] text-body"><b>Health:</b> {r.health_note}</p>}
          <p className="mt-3 text-[14px] text-body">{r.rescuer}{r.org ? `, ${r.org}` : ''} · {r.views} visits · {r.enquiries} requests</p>
          <div className="mt-3 flex gap-2"><a href={`https://wa.me/${r.rescuer_phone.replace(/\D/g, '')}`} className={`${BTN} border border-line text-plum`}>WhatsApp rescuer</a><a href={`${SITE}/p/${r.slug}`} target="_blank" rel="noopener" className={`${BTN} border border-line text-plum`}>See page</a></div>
          {sure === r.id ? <div className="mt-2 rounded-input bg-[#FDECEC] p-3"><p className="mb-3 text-[14px] text-ink">The page and its link will stop working for everyone.</p><div className="flex gap-2"><button disabled={!!busy} onClick={() => decide(r, 'blocked')} className={`${BTN} bg-danger text-white`}>Take it down</button><button onClick={() => setSure('')} className={`${BTN} border border-line bg-white text-ink`}>Go back</button></div></div>
            : <><div className="mt-2 flex gap-2">
              {(r.listed !== 'approved' || r.reports.length > 0) && <button disabled={!!busy} onClick={() => decide(r, 'approved')} className={`${BTN} bg-plum text-white`}>{busy === r.id ? 'Saving…' : r.listed === 'approved' ? 'Page is fine' : r.listed === 'blocked' ? 'Bring it back' : 'Approve'}</button>}
              {(r.listed === 'pending' || r.listed === 'approved') && <button disabled={!!busy} onClick={() => decide(r, 'declined')} className={`${BTN} border border-line bg-white text-ink`}>Keep off the list</button>}</div>
              {r.listed !== 'blocked' && <button disabled={!!busy} onClick={() => setSure(r.id)} className="mt-1 min-h-[44px] w-full text-[14px] font-semibold text-danger">Take the page down</button>}</>}
        </li>))}</ul>
    </main>
  );
}
