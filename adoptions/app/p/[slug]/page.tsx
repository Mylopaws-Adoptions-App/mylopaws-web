import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Poster } from '@/components/Poster';
import { Paw } from '@/components/ui';
import { linkBtn } from '@/lib/styles';
import PetTools from '@/components/PetTools';
import { age, day, kindOf, photo, place, type Pet, type Yn } from '@/lib/pets';
import { getPet, LIVE, origin } from '@/lib/site';

type P = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: P): Promise<Metadata> {
  const p = await getPet((await params).slug); if (!p) return { title: 'Pet not found', robots: { index: false } };
  const title = p.status === 'adopted' ? `${p.name} is adopted!` : `WANTED: a family for ${p.name}`;
  const description = p.status === 'adopted' ? `${p.name} found a home. See who is still waiting.` : `${p.headline}. ${age(p.age_months)}, ${kindOf(p)}, ${place(p)}. Free adoption.`;
  const img = `${await origin()}/p/${p.slug}/card/wide?v=${Date.parse(p.updated_at)}`;
  return { title, description, alternates: { canonical: `/p/${p.slug}` }, robots: LIVE && p.listed_ok ? undefined : { index: false }, openGraph: { title, description, url: `/p/${p.slug}`, images: [{ url: img, width: 1200, height: 630, type: 'image/jpeg', alt: title }] }, twitter: { card: 'summary_large_image', title, description, images: [img] } };
}
const say = (v: Yn) => ({ yes: 'Yes', no: 'No', unsure: 'Not known' })[v];
const Row = ({ k, v }: { k: string; v: string }) => <div className="flex min-h-[48px] items-center justify-between gap-4 border-b border-line py-2 last:border-0"><dt className="text-[15px]">{k}</dt><dd className="text-right text-[15px] font-bold text-plum">{v}</dd></div>;
const u = (path: string) => `https://www.mylopaws.com${path}?utm_source=adoptions&utm_medium=pet_page`;

export default async function PetPage({ params }: P) {
  const p: Pet | null = await getPet((await params).slug); if (!p) notFound();
  const open = p.status === 'available', url = `${await origin()}/p/${p.slug}`;
  return (
    <div className="mx-auto min-h-screen max-w-[480px] bg-plum">
      <header className="flex min-h-[64px] items-center px-5 pt-[env(safe-area-inset-top)] text-white"><Link href="/" className="flex min-h-[48px] items-center gap-2 text-[17px] font-bold"><Paw className="h-6 w-6 text-mint" /> Mylopaws <span className="font-medium text-white/80">Adoptions</span></Link></header>
      <main className={`rounded-t-sheet bg-white px-5 pt-5 ${open ? 'pb-36' : 'pb-12'}`}>
        <h1 className="sr-only">{p.status === 'adopted' ? `${p.name} is adopted` : `Adopt ${p.name}`}</h1>
        <Poster p={p} eager />
        {p.status === 'adopted' && <p className="mt-5 rounded-card bg-mint px-5 py-4 text-[16px] font-semibold text-ink">{p.name} went home{p.adopted_on ? ` on ${day(p.adopted_on)}` : ''}. Thank you to everyone who shared. <Link href="/" className="underline">Meet the ones still waiting.</Link></p>}
        {p.status === 'on_hold' && <p className="mt-5 rounded-card bg-mint px-5 py-4 text-[16px] font-semibold text-ink">{p.name} may have found a family, so new requests are paused for now.</p>}
        {p.photos.length > 1 && <ul aria-label={`More photos of ${p.name}`} className="snap -mx-5 mt-5 flex snap-x gap-3 overflow-x-auto px-5">{p.photos.slice(1).map((f, i) => <li key={f} className="relative aspect-[4/5] w-[62%] shrink-0 snap-start overflow-hidden rounded-card bg-alt"><Image src={photo(f)} alt={`${p.name}, photo ${i + 2}`} fill sizes="300px" className="object-cover" /></li>)}</ul>}
        <h2 className="mb-3 mt-8 text-[20px] font-bold text-ink">{p.name}’s story</h2>
        <p className="whitespace-pre-line break-words text-[16px] leading-[1.65]">{p.story}</p>
        <h2 className="mb-1 mt-8 text-[20px] font-bold text-ink">The facts</h2>
        <dl><Row k="Age" v={age(p.age_months)} /><Row k="Sex" v={p.sex === 'male' ? 'Male' : 'Female'} /><Row k="Breed" v={kindOf(p)} />{p.size && <Row k="Size" v={p.size[0].toUpperCase() + p.size.slice(1)} />}
          <Row k="Vaccinated" v={say(p.vaccinated)} /><Row k="Dewormed" v={say(p.dewormed)} /><Row k="Sterilised" v={say(p.sterilised)} /><Row k="Good with children" v={say(p.kids)} /><Row k="Good with dogs" v={say(p.dogs)} /><Row k="Good with cats" v={say(p.cats)} /></dl>
        {p.health_note && <p className="mt-3 rounded-input bg-plum-soft px-4 py-3 text-[15px]"><b className="text-ink">Health note:</b> {p.health_note}</p>}
        <p className="mt-3 text-[13px] text-muted">These details come from the rescuer. Ask to see the vaccination card when you meet {p.name}.</p>
        {p.rescuer && <><h2 className="mb-2 mt-8 text-[20px] font-bold text-ink">Rescued by {p.rescuer.name}</h2><p className="text-[15px]">{[p.rescuer.org, p.rescuer.homed ? `${p.rescuer.homed} ${p.rescuer.homed === 1 ? 'pet' : 'pets'} found homes through Mylopaws Adoptions` : null].filter(Boolean).join(' · ') || 'Adoption is always free here. If anyone asks you for money, please report this page.'}</p></>}
        <PetTools p={p} url={url} />
        <section className="mt-9 rounded-card bg-plum-soft px-5 py-5"><h2 className="text-[18px] font-bold text-ink">Bringing a pet home?</h2><p className="mt-1 text-[15px]">Mylopaws can help in the first week.</p>
          <ul className="mt-2">{[[u('/travel/'), 'Book a pet-friendly ride home', 'Bengaluru'], [u('/shopping/adoption-kit/'), 'Get an adoption kit', 'Food, bowls and basics'], [u('/dermacare/'), 'First bath and skin care', 'HSR Layout']].map(([h, a, b]) => <li key={a}><a href={h} className="flex min-h-[56px] items-center justify-between gap-3 border-b border-plum-tint py-2 last:border-0"><span><b className="block text-[15px] text-plum">{a}</b><span className="text-[13px]">{b}</span></span><span aria-hidden className="text-plum">›</span></a></li>)}</ul></section>
      </main>
      {open && <div className="fixed bottom-0 left-1/2 z-20 w-full max-w-[480px] -translate-x-1/2 border-t border-line bg-white px-5 pb-[calc(12px+env(safe-area-inset-bottom))] pt-3"><Link href={`/p/${p.slug}/adopt`} className={`${linkBtn} bg-plum text-white`}><span className="truncate">I’d like to adopt {p.name}</span></Link></div>}
    </div>
  );
}
