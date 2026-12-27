import Image from 'next/image';
import Link from 'next/link';
import { Footer, Header } from '@/components/Site';
import { age, kindOf, photo, type Pet } from '@/lib/pets';
import { read } from '@/lib/supabase';

const STEPS = [['Add photos and tick what’s true', 'Age, health and habits. It takes about three minutes.'], ['We write the post', 'A short, honest and slightly funny story. Change any word you like.'], ['Share one link', 'On WhatsApp, Instagram and Facebook. Adopters answer five questions before they message you.']];
export default async function Home({ searchParams }: { searchParams: Promise<{ pet?: string }> }) {
  const want = (await searchParams).pet, species = want === 'dog' || want === 'cat' ? want : null;
  const pets = await read<Pet[]>('adopt_list', { p_species: species }, 60).catch(() => null);
  return (
    <><Header /><main>
      <section className="page-hero" style={{ ['--acc' as string]: 'var(--mint)', ['--acc-50' as string]: 'var(--mint-50)' }}><div className="wrap split">
        <div><div className="eyebrow">Mylopaws Adoptions · Bengaluru</div><h1>Every rescue deserves a <em>good introduction.</em></h1>
          <p className="lead">Rescued a dog or cat? Make them a page and share it anywhere. Free for rescuers, free for families.</p>
          <div className="btn-row mt-7"><Link href="/new" className="btn btn-primary">Find a rescue a home</Link><a href="#pets" className="btn btn-ghost">Meet the pets</a></div></div>
        <div className="slot"><Image src="/hero.webp" alt="A dog and a black cat looking up at a treat" fill priority sizes="(max-width: 860px) 100vw, 600px" /><span className="slot-cap relative text-white">Somebody’s best friend is waiting.</span></div>
      </div></section>
      <section className="section tight" id="pets"><div className="wrap">
        <div className="eyebrow">Looking for a family</div><h2>Meet your <em>next pawchild.</em></h2>
        <nav aria-label="Filter pets" className="mb-7 mt-6 flex gap-2">{([[null, 'All'], ['dog', 'Dogs'], ['cat', 'Cats']] as const).map(([k, l]) => <Link key={l} href={k ? `/?pet=${k}#pets` : '/#pets'} scroll={false} aria-current={species === k ? 'page' : undefined} className={`chip plain inline-flex items-center ${species === k ? '!border-plum !bg-plum !text-white' : ''}`}>{l}</Link>)}</nav>
        {pets === null ? <p role="alert" className="notice err">We couldn’t load the pets just now. Please refresh the page.</p>
          : pets.length ? <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-5 lg:grid-cols-4">{pets.map((p) => (
            <li key={p.slug}><Link href={`/p/${p.slug}`} className="card !gap-0 !p-2 md:!p-3">
              <span className="relative block aspect-[4/5] overflow-hidden rounded-[16px] bg-alt"><Image src={photo(p.photos[0])} alt="" fill sizes="(max-width:760px) 50vw, 300px" className="object-cover" /></span>
              <span className="block px-2 pb-2 pt-3"><span className="block truncate text-[19px] font-extrabold tracking-[-0.02em] text-ink">{p.name}</span><span className="block truncate text-[14px] text-muted">{age(p.age_months)} · {kindOf(p)}</span><span className="tag b mt-2 max-w-full !normal-case !tracking-normal"><span className="truncate">{p.area ?? p.city}</span></span></span>
            </Link></li>))}</ul>
          : <div className="card flat items-start md:!p-10"><span className="tag y">Be the first</span><h3>No {species === 'cat' ? 'cats' : species === 'dog' ? 'dogs' : 'pets'} here yet.</h3><p>Know a rescue in Bengaluru who needs a family? Add them and share the page today.</p><Link href="/new" className="btn btn-primary mt-2">Add a pet</Link></div>}
      </div></section>
      <section className="section tight alt"><div className="wrap split !items-start">
        <div><div className="eyebrow">For rescuers</div><h2>One page. <em>Every group.</em></h2><p className="lead mt-4">Stop typing the same post again and again. Make it once, share it everywhere, and keep every request in one place.</p></div>
        <div className="steps">{STEPS.map(([a, b]) => <div key={a} className="step"><div><h3>{a}</h3><p>{b}</p></div></div>)}</div>
      </div></section>
      <section className="section tight"><div className="wrap"><div className="cta-band"><div><h2>Know a rescue who needs <em>a family?</em></h2><p>Three minutes from you could mean a sofa for them.</p></div><Link href="/new" className="btn btn-yellow">Add a pet</Link></div></div></section>
    </main><Footer /></>
  );
}
