'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { track } from '@vercel/analytics';
import { QUESTIONS } from '@/lib/pets';
import { call } from '@/lib/supabase';
import { Button, Field, Problem, Shell, Tick } from './ui';
import { Steps } from './Steps';

/** Five questions, one at a time, then WhatsApp opens with the answers written out. No account needed. */
export default function AdoptForm({ slug, name, rescuer }: { slug: string; name: string; rescuer: string }) {
  const router = useRouter(), N = QUESTIONS.length;
  const [i, setI] = useState(0), [a, setA] = useState<Record<string, string>>({}), [who, setWho] = useState(''), [tel, setTel] = useState(''), [area, setArea] = useState('');
  const [ok, setOk] = useState(false), [offers, setOffers] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState(''), [link, setLink] = useState('');
  const fill = (s: string) => s.replace('{n}', name);
  const back = () => (link || i === 0 ? router.push(`/p/${slug}`) : (setErr(''), setI(i - 1)));
  const send = async () => {
    if (who.trim().length < 2) return setErr('Please add your name.');
    if (!/^[6-9]\d{9}$/.test(tel)) return setErr('Enter a valid 10-digit mobile number.');
    if (area.trim().length < 2) return setErr('Please add your area, so the rescuer knows how far you are.');
    if (!ok) return setErr(`Please tick the box so we can share your answers with ${rescuer}.`);
    setBusy(true); setErr('');
    try {
      const r = await call<{ whatsapp: string }>('adopt_enquire', { p_slug: slug, p_name: who.trim(), p_phone: `+91${tel}`, p_area: area, p_answers: a, p_offers: offers });
      const msg = [`Hi ${rescuer}, I’d like to adopt ${name}.`, '', ...QUESTIONS.map((q) => `${fill(q.q)}\n➡️ ${a[q.id]}`), '', `I’m ${who.trim()}${area.trim() ? ` from ${area.trim()}` : ''}. When could I meet ${name}?`, `${location.origin}/p/${slug}`].join('\n');
      setLink(`https://wa.me/${r.whatsapp}?text=${encodeURIComponent(msg)}`); track('adopter_applied'); scrollTo(0, 0);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  if (link) return (
    <Shell eyebrow={`Adopt ${name}`} title={<>{rescuer} has your <em>answers</em></>} sub="One last step: say hello." onBack={back} footer={<a href={link} onClick={() => track('adopter_whatsapp')} className="btn btn-primary btn-full">Message {rescuer} on WhatsApp</a>}>
      <p className="mb-5 text-[16px] leading-relaxed">Your message is already written. Press send in WhatsApp and wait for {rescuer} to reply.</p>
      <h2 className="mb-2 text-[19px] font-extrabold text-ink">Before you take {name} home</h2>
      <ul className="ticks"><li>Meet {name} in person, with everyone who lives with you.</li><li>Ask for the vaccination card and any vet papers.</li><li>Never pay for the pet. If someone asks, report the page.</li></ul>
    </Shell>
  );
  const q = QUESTIONS[i];
  return (
    <Shell eyebrow={`Adopt ${name}`} title={q ? fill(q.q) : <>Who should we <em>introduce?</em></>} sub={q ? `Question ${i + 1} of ${N}` : 'Last step'} onBack={back} footer={q ? undefined : <Button busy={busy} onClick={send}>{busy ? 'Sending…' : 'Send my answers'}</Button>}>
      <Steps at={i} of={N + 1} />
      {q ? <div className="space-y-3">{q.options.map((o) => <button key={o} type="button" aria-pressed={a[q.id] === o} onClick={() => { setA({ ...a, [q.id]: o }); setI(i + 1); scrollTo(0, 0); }} className={`min-h-[60px] w-full rounded-[14px] border px-5 text-left text-[16px] font-semibold transition-colors ${a[q.id] === o ? 'border-plum bg-plum text-white' : 'border-[#ddd3da] bg-white text-ink hover:border-plum active:bg-plum-soft'}`}>{o}</button>)}<p className="pt-2 text-[14px] text-muted">There are no wrong answers. Honest ones help {name} find the right home.</p></div>
        : <><Field label="Your name" autoComplete="name" maxLength={60} value={who} onChange={(e) => setWho(e.target.value)} /><Field label="Your WhatsApp number (+91)" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={18} value={tel} onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); setTel((d.length > 10 ? d.replace(/^(91|0)/, '') : d).slice(0, 10)); }} /><Field label="Your area in Bengaluru" placeholder="HSR Layout" maxLength={80} value={area} onChange={(e) => setArea(e.target.value)} />
          <Tick checked={ok} onChange={setOk}>I’m 18 or older, and Mylopaws may share my name, number and answers with {rescuer}.</Tick>
          <Tick checked={offers} onChange={setOffers}>Optional: Mylopaws may WhatsApp me pet care tips and offers.</Tick><Problem>{err}</Problem></>}
    </Shell>
  );
}
