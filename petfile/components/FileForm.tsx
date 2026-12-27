'use client';
import { useRef, useState, type FormEvent } from 'react';
import { track } from '@vercel/analytics';
import { addFile, KINDS, today, type Kind, type Pet } from '@/lib/files';
import { Button, Chips, Field, Panel, Problem } from './ui';

export default function FileForm({ uid, pet, onClose, onSaved }: { uid: string; pet: Pet; onClose: () => void; onSaved: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState<Kind | null>(null);
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!file) return setErr('Please choose a photo or PDF first.');
    if (!kind) return setErr('Please choose what kind of record this is.');
    setBusy(true); setErr('');
    try {
      await addFile(uid, pet.id, file, { kind, title: title.trim() || KINDS.find((k) => k.id === kind)!.label, file_date: date || null, note: note.trim() || null });
      track('file_added', { kind });
      onSaved();
    } catch (x) { setErr(x instanceof Error ? x.message : 'The upload didn’t finish. Please try again.'); setBusy(false); }
  };
  return (
    <Panel title={`Add to ${pet.name}’s file`} onClose={() => { if (!busy) onClose(); }}>
      <form onSubmit={save} noValidate>
        <input ref={input} type="file" accept="image/*,application/pdf" aria-label="Photo or PDF" className="sr-only" tabIndex={-1} onChange={(e) => { const f = e.target.files?.[0]; if (f) { setFile(f); setErr(''); } }} />
        <button type="button" onClick={() => input.current?.click()} className={`mb-5 flex min-h-[104px] w-full flex-col items-center justify-center rounded-card border-2 px-4 py-4 text-center ${file ? 'border-plum bg-plum-soft' : 'border-dashed border-plum/50 bg-white'}`}>
          <span className="max-w-full break-words text-[16px] font-bold text-plum">{file ? file.name : 'Take a photo or choose a file'}</span>
          <span className="mt-1 text-[14px]">{file ? 'Tap to change' : 'Photo or PDF, up to 10 MB'}</span>
        </button>
        <Chips label="What is it?" options={KINDS} value={kind} onChange={setKind} />
        <Field label="Name (optional)" value={title} maxLength={120} placeholder="Rabies booster, blood test…" onChange={(e) => setTitle(e.target.value)} />
        <Field label="Date on the record (optional)" type="date" max={today()} value={date} onChange={(e) => setDate(e.target.value)} />
        <Field label="Note (optional)" value={note} maxLength={500} placeholder="Clinic, doctor, dose…" onChange={(e) => setNote(e.target.value)} />
        <Problem>{err}</Problem>
        <Button type="submit" busy={busy}>{busy ? 'Uploading…' : 'Save file'}</Button>
      </form>
    </Panel>
  );
}
