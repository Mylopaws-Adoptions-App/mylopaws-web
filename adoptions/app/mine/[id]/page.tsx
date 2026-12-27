'use client';
import { use, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { track } from '@vercel/analytics';
import SignIn from '@/components/SignIn';
import { Button, Loading, Panel, Problem, Shell } from '@/components/ui';
import { linkBtn } from '@/lib/styles';
import { useMe } from '@/components/useMe';
import { caption, day, QUESTIONS, type Mine } from '@/lib/pets';
import { dropPhotos } from '@/lib/photos';
import { call } from '@/lib/supabase';

type Ask = { id: string; name: string; phone: string; area: string | null; answers: Record<string, string>; created_at: string };
export default function Manage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params), router = useRouter(), { session, me, err: meErr, load } = useMe();
  const [asks, setAsks] = useState<Ask[] | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(''), [said, setSaid] = useState(''), [ask, setAsk] = useState<'adopted' | 'delete' | null>(null), [isNew, setNew] = useState(false), [web, setWeb] = useState('');
  useEffect(() => { setWeb(location.origin); if (new URLSearchParams(location.search).has('new')) { setNew(true); history.replaceState(null, '', location.pathname); } }, []);
  const loadAsks = useCallback(() => { setErr(''); call<Ask[]>('adopt_enquiries_for', { p_id: id }).then(setAsks, (e) => setErr(e.message)); }, [id]);
  useEffect(() => { if (session) loadAsks(); }, [session, loadAsks]);
  const p: Mine | undefined = me?.pets.find((x) => x.id === id);
  if (session === null) return <Shell title="Sign in" sub="To manage this pet."><SignIn /></Shell>;
  if (!me || !p) return <Shell title="Your pet" onBack={() => router.push('/mine')}>{meErr ? <><Problem>{meErr}</Problem><Button onClick={load}>Try again</Button></> : me ? <Problem>We couldn’t find this pet in your account.</Problem> : <Loading />}</Shell>;
  const url = `${web}/p/${p.slug}`, text = caption(p, url), v = Date.parse(p.updated_at), done = p.status === 'adopted';
  const card = (k: string) => `/p/${p.slug}/card/${k}?v=${v}`;
  const status = async (s: Mine['status']) => { setBusy(s); setErr(''); try { await call('adopt_set_status', { p_id: id, p_status: s }); track('status', { to: s }); await load(); setAsk(null); setNew(false); scrollTo(0, 0); } catch (e) { setErr((e as Error).message); } finally { setBusy(''); } };
  const remove = async () => { setBusy('delete'); setErr(''); try { const f = await call<string[]>('adopt_delete_pet', { p_id: id }); await dropPhotos(f); router.replace('/mine'); } catch (e) { setErr((e as Error).message); setBusy(''); } };
  const copy = async (s: string, ok: string) => { try { await navigator.clipboard.writeText(s); setSaid(ok); } catch { setSaid('Copying is blocked on this phone. Press and hold the link instead.'); } setTimeout(() => setSaid(''), 3000); };
  const image = async (k: string) => {
    setBusy(k); setErr('');
    try {
      const r = await fetch(card(k)); if (!r.ok) throw 0;
      const b = await r.blob(), file = new File([b], `${p.slug}-${k}.jpg`, { type: 'image/jpeg' });
      track('shared', { by: 'rescuer', to: k });
      if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); } catch (e) { if ((e as Error).name !== 'AbortError') save(b, file.name); } } else save(b, file.name);
    } catch { setErr('We couldn’t make that image. Please try again.'); } finally { setBusy(''); }
  };
  const save = (b: Blob, name: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); };
  const soft = `${linkBtn} border-[1.5px] border-plum bg-white text-plum`;
  if (p.listed === 'blocked') return <Shell title={p.name} onBack={() => router.push('/mine')}><Problem>This page was taken down by the Mylopaws team because it broke the adoption rules.</Problem><Button kind="danger" busy={!!busy} onClick={remove}>Delete {p.name}’s details</Button></Shell>;
  return (
    <Shell title={isNew ? 'Wohoo! It’s live.' : p.name} sub={isNew ? `Now share ${p.name}’s page everywhere.` : done ? 'Adopted' : p.status === 'on_hold' ? 'On hold: new requests are paused' : `${p.views} ${p.views === 1 ? 'visit' : 'visits'} so far`} onBack={() => router.push('/mine')}>
      <Problem>{err}</Problem>
      {said && <p role="status" className="mb-4 rounded-input bg-mint px-4 py-3 text-[14px] font-semibold text-ink">{said}</p>}
      <img src={card(done ? 'gotcha' : 'square')} alt={done ? `${p.name}’s Gotcha Day card` : `${p.name}’s poster`} width={1080} height={done ? 1350 : 1080} className="mb-5 h-auto w-full rounded-card bg-butter" />
      <div className="space-y-3">
        <a href={`https://wa.me/?text=${encodeURIComponent(text)}`} onClick={() => track('shared', { by: 'rescuer', to: 'whatsapp' })} className={`${linkBtn} bg-plum text-white`}>Share on WhatsApp</a>
        <button type="button" disabled={!!busy} onClick={() => image(done ? 'gotcha' : 'story')} className={soft}>{busy === 'story' || busy === 'gotcha' ? 'Making the image…' : done ? 'Get the Gotcha Day card' : 'Get the Instagram Story'}</button>
        {!done && <button type="button" disabled={!!busy} onClick={() => image('square')} className={soft}>{busy === 'square' ? 'Making the image…' : 'Get the poster image'}</button>}
        <a href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url)}`} target="_blank" rel="noopener" onClick={() => track('shared', { by: 'rescuer', to: 'facebook' })} className={soft}>Share on Facebook</a>
        <div className="flex gap-3"><button type="button" onClick={() => copy(url, 'Link copied.')} className={soft}>Copy link</button><button type="button" onClick={() => copy(text, 'Caption copied.')} className={soft}>Copy caption</button></div>
      </div>
      {!done && <p className="mt-4 text-[14px] leading-relaxed">On Facebook, use your own profile and rescue groups. Marketplace and buy-and-sell groups remove adoption posts.</p>}
      {!done && <p className="mt-3 rounded-input bg-plum-soft px-4 py-3 text-[14px] leading-relaxed">{p.listed === 'approved' ? `${p.name} is also on the public list on our home page.` : p.listed === 'declined' ? `${p.name} isn’t on the public list, but the link works for anyone you send it to.` : `The link works now. ${p.name} joins the public list once the Mylopaws team has checked the page.`}</p>}
      <h2 className="mb-3 mt-9 text-[20px] font-bold text-ink">Requests{asks?.length ? ` (${asks.length})` : ''}</h2>
      {!asks ? (err ? <Button kind="secondary" onClick={loadAsks}>Load requests again</Button> : <Loading />) : !asks.length ? <p className="text-[15px]">Nobody has asked yet. Try sharing the page in two or three groups today.</p>
        : <ul className="space-y-4">{asks.map((a) => <li key={a.id} className="rounded-card border border-line p-4"><p className="text-[17px] font-bold text-ink">{a.name}</p><p className="text-[14px]">{[a.area, day(a.created_at)].filter(Boolean).join(' · ')}</p>
          <dl className="mt-3 space-y-2 text-[14px]">{QUESTIONS.filter((q) => a.answers[q.id]).map((q) => <div key={q.id}><dt>{q.q.replace('{n}', p.name)}</dt><dd className="font-bold text-ink">{String(a.answers[q.id])}</dd></div>)}</dl>
          <div className="mt-4 flex gap-3"><a href={`tel:${a.phone}`} className={soft}>Call</a><a href={`https://wa.me/${a.phone.slice(1)}?text=${encodeURIComponent(`Hi ${a.name}, thank you for asking about ${p.name}.`)}`} className={`${linkBtn} bg-plum text-white`}>WhatsApp</a></div></li>)}</ul>}
      <h2 className="mb-3 mt-9 text-[20px] font-bold text-ink">Manage</h2>
      <div className="space-y-3">
        {done ? <Button kind="secondary" busy={busy === 'available'} onClick={() => status('available')}>{p.name} needs a home again</Button> : <>
          <Button onClick={() => setAsk('adopted')}>{p.name} got adopted!</Button>
          <Button kind="secondary" busy={busy === 'on_hold' || busy === 'available'} onClick={() => status(p.status === 'on_hold' ? 'available' : 'on_hold')}>{p.status === 'on_hold' ? 'Accept requests again' : 'Pause requests'}</Button></>}
        <Link href={`/p/${p.slug}`} className={soft}>See the public page</Link>
        <Link href={`/new?edit=${p.id}`} className={soft}>Edit details and photos</Link>
        <button type="button" onClick={() => setAsk('delete')} className="min-h-[48px] w-full text-[15px] font-semibold text-[#C93238] underline">Delete this page</button>
      </div>
      {ask && <Panel title={ask === 'adopted' ? `${p.name} has a home?` : `Delete ${p.name}’s page?`} onClose={() => setAsk(null)}>
        <p className="mb-6 text-[16px] leading-relaxed">{ask === 'adopted' ? `Wonderful news. The page will say “Adopted”, new requests will stop, and you’ll get a Gotcha Day card to share. You can undo this.` : `The page, photos and all requests will be gone for good, and shared links will stop working. If ${p.name} was adopted, choose “${p.name} got adopted!” instead.`}</p>
        <Problem>{err}</Problem>
        <div className="space-y-3">{ask === 'adopted' ? <Button busy={busy === 'adopted'} onClick={() => status('adopted')}>{busy ? 'Saving…' : 'Yes, adopted!'}</Button> : <Button kind="danger" busy={busy === 'delete'} onClick={remove}>{busy ? 'Deleting…' : 'Yes, delete it'}</Button>}<Button kind="secondary" onClick={() => setAsk(null)}>Go back</Button></div></Panel>}
    </Shell>
  );
}
