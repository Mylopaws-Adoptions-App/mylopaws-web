import type { Metadata } from 'next';
import Image from 'next/image';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Poster } from '@/components/Poster';
import { Footer, Header } from '@/components/Site';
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
  const adopt = <Link href={`/p/${p.slug}/adopt`} className="btn btn-primary btn-full"><span className="truncate">I’d like to adopt {p.name}</span></Link>;
  const H = 'mb-3 mt-9 text-[24px]';
  return (
    <><Header /><main>
      <div className="wrap grid gap-8 pb-14 pt-5 lg:grid-cols-[460px_1fr] lg:gap-16 lg:pt-12">
        <div className="lg:sticky lg:top-[100px] lg:self-start"><Poster p={p} eager />
          {p.photos.length > 1 && <ul aria-label={`More photos of ${p.name}`} className="snap -mx-4 mt-4 flex snap-x gap-3 overflow-x-auto px-4 lg:mx-0 lg:px-0">{p.photos.slice(1).map((f, i) => <li key={f} className="relative aspect-[4/5] w-[58%] shrink-0 snap-start overflow-hidden rounded-[16px] bg-alt lg:w-[31%]"><Image src={photo(f)} alt={`${p.name}, photo ${i + 2}`} fill sizes="280px" className="object-cover" /></li>)}</ul>}
        </div>
        <div className="min-w-0 lg:max-w-[640px]">
          <div className="eyebrow">{p.status === 'adopted' ? 'Gone home' : 'Looking for a family'}</div>
          <h1 className="break-words !text-[clamp(2.1rem,4.6vw,3.3rem)]">{p.status === 'adopted' ? <>{p.name} is <em>adopted!</em></> : <>Meet <em>{p.name}.</em></>}</h1>
          <p className="mt-3 flex flex-wrap gap-2">{p.vaccinated === 'yes' && <span className="tag g">Vaccinated</span>}{p.dewormed === 'yes' && <span className="tag g">Dewormed</span>}{p.sterilised === 'yes' && <span className="tag g">Sterilised</span>}<span className="tag b">{p.area ?? p.city}</span></p>
          {p.status === 'adopted' && <p className="notice ok mt-5 font-semibold">{p.name} went home{p.adopted_on ? ` on ${day(p.adopted_on)}` : ''}. Thank you to everyone who shared. <Link href="/#pets" className="underline">Meet the ones still waiting.</Link></p>}
          {p.status === 'on_hold' && <p className="notice ok mt-5 font-semibold">{p.name} may have found a family, so new requests are paused for now.</p>}
          <p className="mt-6 whitespace-pre-line break-words text-[17px] leading-[1.7]">{p.story}</p>
          {open && <div className="mt-7 hidden lg:block">{adopt}</div>}
          <h2 className={H}>The <em>facts</em></h2>
          <dl><Row k="Age" v={age(p.age_months)} /><Row k="Sex" v={p.sex === 'male' ? 'Male' : 'Female'} /><Row k="Breed" v={kindOf(p)} />{p.size && <Row k="Size" v={p.size[0].toUpperCase() + p.size.slice(1)} />}
            <Row k="Vaccinated" v={say(p.vaccinated)} /><Row k="Dewormed" v={say(p.dewormed)} /><Row k="Sterilised" v={say(p.sterilised)} /><Row k="Good with children" v={say(p.kids)} /><Row k="Good with dogs" v={say(p.dogs)} /><Row k="Good with cats" v={say(p.cats)} /></dl>
          {p.health_note && <p className="mt-4 rounded-input bg-plum-soft px-4 py-3 text-[15px]"><b className="text-ink">Health note:</b> {p.health_note}</p>}
          <p className="mt-3 text-[14px] text-muted">These details come from the rescuer. Ask to see the vaccination card when you meet {p.name}.</p>
          {p.rescuer && <><h2 className={H}>Rescued by <em>{p.rescuer.name}</em></h2><p className="text-[16px]">{[p.rescuer.org, p.rescuer.homed ? `${p.rescuer.homed} ${p.rescuer.homed === 1 ? 'pet' : 'pets'} found homes through Mylopaws Adoptions` : null].filter(Boolean).join(' · ') || 'Adoption is always free here. If anyone asks you for money, please report this page.'}</p></>}
          <PetTools p={p} url={url} />
          <section className="card flat mt-9"><span className="tag">The first week</span><h3>Bringing a pet home? Mylopaws can help.</h3>
            <ul>{[[u('/travel/'), 'Book a pet-friendly ride home', 'Mylopaws Travel'], [u('/shopping/adoption-kit/'), 'Get an adoption kit', 'Food, grooming and basics'], [u('/dermacare/'), 'First bath and skin care', 'Mylopaws Dermacare, HSR Layout']].map(([h, a, b]) => <li key={a} className="border-b border-line last:border-0"><a href={h} className="plain flex min-h-[60px] items-center justify-between gap-3 py-2"><span><b className="block text-[15px] text-plum">{a}</b><span className="text-[13px] text-muted">{b}</span></span><span aria-hidden>→</span></a></li>)}</ul></section>
        </div>
      </div>
    </main>{open && <div className="cta-bar lg:hidden"><div className="narrow">{adopt}</div></div>}<Footer /></>
  );
}
