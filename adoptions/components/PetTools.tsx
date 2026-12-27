'use client';
import { useEffect, useState } from 'react';
import { track } from '@vercel/analytics';
import { caption, type Pet } from '@/lib/pets';
import { call } from '@/lib/supabase';
import { Area, Button, Chips, Panel, Problem } from './ui';
import { linkBtn } from '@/lib/styles';

const WHY = [{ id: 'selling', label: 'Asking for money' }, { id: 'breeding', label: 'Breeder' }, { id: 'stolen', label: 'Lost or stolen pet' }, { id: 'cruelty', label: 'Cruelty' }, { id: 'fake', label: 'Fake' }, { id: 'other', label: 'Something else' }] as const;
/** Visitor actions on a pet's page: share, report, count the visit once per phone session. */
export default function PetTools({ p, url }: { p: Pet; url: string }) {
  const [open, setOpen] = useState(false), [why, setWhy] = useState<(typeof WHY)[number]['id'] | null>(null), [note, setNote] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [sent, setSent] = useState(false);
  useEffect(() => { const k = `seen-${p.slug}`; try { if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, '1'); } catch { /* storage off: count it */ } void call('adopt_view', { p_slug: p.slug }).catch(() => {}); }, [p.slug]);
  const send = async () => {
    if (!why) return setErr('Please choose a reason.');
    setBusy(true); setErr('');
    try { await call('adopt_report', { p_slug: p.slug, p_reason: why, p_note: note || null }); setSent(true); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-8">
      <a href={`https://wa.me/?text=${encodeURIComponent(caption(p, url))}`} onClick={() => track('shared', { by: 'visitor', to: 'whatsapp' })} className={`${linkBtn} border-[1.5px] border-plum text-plum`}>Share {p.name} on WhatsApp</a>
      <button type="button" onClick={() => setOpen(true)} className="mt-2 min-h-[48px] w-full text-[14px] font-semibold text-muted underline">Report this page</button>
      {open && <Panel title="Report this page" onClose={() => setOpen(false)}>{sent ? <><p className="mb-5 text-[16px]">Thank you. The Mylopaws team will look at this page.</p><Button onClick={() => setOpen(false)}>Done</Button></> : <>
        <Chips label="What’s wrong?" options={[...WHY]} value={why} onChange={setWhy} /><Area label="Anything we should know? (optional)" rows={4} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /><Problem>{err}</Problem><Button busy={busy} onClick={send}>{busy ? 'Sending…' : 'Send report'}</Button></>}</Panel>}
    </div>
  );
}
