'use client';
import { useEffect, useState } from 'react';
import { day, KINDS, openUrl, removeFile, type PetFile } from '@/lib/files';
import { Button, Doc, Next, Panel, Picture, Problem } from './ui';

function Viewer({ f, onClose, onDeleted }: { f: PetFile; onClose: () => void; onDeleted: () => void }) {
  const [url, setUrl] = useState('');
  const [err, setErr] = useState('');
  const [sure, setSure] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { let on = true; openUrl(f).then((u) => on && setUrl(u)).catch((e: Error) => on && setErr(e.message)); return () => { on = false; }; }, [f]);
  const del = async () => { setBusy(true); setErr(''); try { await removeFile(f); onDeleted(); } catch (e) { setErr((e as Error).message); setBusy(false); } };
  return (
    <Panel title={f.title} onClose={onClose}>
      <p className="mb-4 text-[15px]">{KINDS.find((k) => k.id === f.kind)?.label} · {f.file_date ? day(f.file_date) : `Added ${day(f.created_at)}`}</p>
      {f.note && <p className="mb-4 whitespace-pre-wrap break-words rounded-card bg-alt p-4 text-[15px]">{f.note}</p>}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {f.mime !== 'application/pdf' && url && <img src={url} alt={f.title} className="mb-5 w-full rounded-card border border-line" />}
      <Problem>{err}</Problem>
      {url && <a href={url} target="_blank" rel="noopener noreferrer" className="mb-3 flex min-h-[54px] w-full items-center justify-center rounded-btn bg-plum text-[16px] font-bold text-white">{f.mime === 'application/pdf' ? 'Open PDF' : 'Open full size'}</a>}
      {!sure ? <Button kind="danger" onClick={() => setSure(true)}>Delete file</Button> : (
        <div className="rounded-card border border-line p-4">
          <p className="mb-3 text-[15px] font-semibold text-ink">Delete “{f.title}”? You can’t get it back.</p>
          <div className="space-y-2"><Button kind="danger" busy={busy} onClick={del}>{busy ? 'Deleting…' : 'Yes, delete it'}</Button><Button kind="secondary" onClick={() => setSure(false)}>Keep it</Button></div>
        </div>
      )}
    </Panel>
  );
}
export default function FileList({ files, onChanged }: { files: PetFile[]; onChanged: () => void }) {
  const [open, setOpen] = useState<PetFile | null>(null);
  const when = (f: PetFile) => f.file_date ?? f.created_at;
  return (
    <>
      {KINDS.map((k) => {
        const list = files.filter((f) => f.kind === k.id).sort((a, b) => when(b).localeCompare(when(a)));
        return list.length ? (
          <section key={k.id} className="mb-7"><h2 className="mb-3 text-[18px] font-bold text-ink">{k.plural}</h2>
            <ul className="divide-y divide-line rounded-card border border-line">
              {list.map((f) => <li key={f.id}><button type="button" onClick={() => setOpen(f)} className="flex min-h-[72px] w-full items-center gap-3 px-4 py-3 text-left">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-input bg-plum-soft text-plum">{f.mime === 'application/pdf' ? <Doc /> : <Picture />}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-[16px] font-semibold text-ink">{f.title}</span><span className="block text-[14px]">{f.file_date ? day(f.file_date) : `Added ${day(f.created_at)}`}</span></span>
                <span className="text-plum"><Next /></span></button></li>)}
            </ul>
          </section>
        ) : null;
      })}
      {open && <Viewer f={open} onClose={() => setOpen(null)} onDeleted={() => { setOpen(null); onChanged(); }} />}
    </>
  );
}
