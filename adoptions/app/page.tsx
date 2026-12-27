import Image from 'next/image';
import Link from 'next/link';
import { Paw } from '@/components/ui';
import { linkBtn } from '@/lib/styles';
import { age, kindOf, photo, place, type Pet } from '@/lib/pets';
import { read } from '@/lib/supabase';

const STEPS = [['Add photos and tick what’s true', 'Age, health, habits. It takes about three minutes.'], ['We write the post', 'A short, honest and slightly funny story. Change any word you like.'], ['Share one link', 'WhatsApp, Instagram, Facebook. Adopters answer five questions before they message you.']];
export default async function Home({ searchParams }: { searchParams: Promise<{ pet?: string }> }) {
  const want = (await searchParams).pet, species = want === 'dog' || want === 'cat' ? want : null;
  const pets = await read<Pet[]>('adopt_list', { p_species: species }, 60).catch(() => null);
  return (
    <div className="mx-auto min-h-screen max-w-[480px] bg-plum">
      <header className="px-5 pb-10 pt-[calc(1rem+env(safe-area-inset-top))] text-white">
        <div className="flex min-h-[48px] items-center justify-between"><span className="flex items-center gap-2 text-[17px] font-bold"><Paw className="h-6 w-6 text-mint" /> Mylopaws <span className="font-medium text-white/80">Adoptions</span></span>
          <Link href="/mine" className="-mr-3 flex min-h-[48px] items-center px-3 text-[15px] font-semibold">My pets</Link></div>
        <h1 className="mt-5 text-[34px] font-extrabold leading-[1.12] tracking-[-0.6px]">Every rescue deserves a good introduction.</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-white/90">Rescued a dog or cat in Bengaluru? Make them a page and share it anywhere. Free for rescuers, free for families.</p>
        <Link href="/new" className={`${linkBtn} mt-6 bg-butter text-ink`}>Find a rescue a home</Link>
      </header>
      <main className="-mt-4 rounded-t-sheet bg-white px-5 pb-14 pt-7">
        <div className="mb-4 flex items-center justify-between gap-2"><h2 className="text-[20px] font-bold text-ink">Looking for a family in Bengaluru</h2></div>
        <nav aria-label="Filter pets" className="mb-5 flex gap-2">{([[null, 'All'], ['dog', 'Dogs'], ['cat', 'Cats']] as const).map(([k, l]) => <Link key={l} href={k ? `/?pet=${k}` : '/'} scroll={false} aria-current={species === k ? 'page' : undefined} className={`flex min-h-[48px] items-center rounded-full px-5 text-[15px] font-semibold ${species === k ? 'bg-ink text-white' : 'border border-line text-body'}`}>{l}</Link>)}</nav>
        {pets === null ? <p role="alert" className="rounded-input bg-[#FDECEC] px-4 py-3 text-[14px] font-medium text-[#A8232A]">We couldn’t load the pets just now. Please refresh the page.</p>
          : pets.length ? <ul className="grid grid-cols-2 gap-3">{pets.map((p) => (
            <li key={p.slug}><Link href={`/p/${p.slug}`} className="block overflow-hidden rounded-card bg-butter shadow-card transition active:scale-[0.98]">
              <span className="relative block aspect-[4/5]"><Image src={photo(p.photos[0])} alt="" fill sizes="(max-width:480px) 50vw, 220px" className="object-cover" /></span>
              <span className="block px-3 py-3"><span className="block truncate text-[17px] font-bold text-ink">{p.name}</span><span className="block truncate text-[13px] font-medium text-ink">{age(p.age_months)} · {kindOf(p)}</span><span className="block truncate text-[13px] text-ink">{place(p)}</span></span>
            </Link></li>))}</ul>
          : <div className="rounded-card bg-plum-soft px-5 pb-6 pt-5 text-center"><Image src="/people.webp" alt="" width={720} height={844} className="mx-auto h-44 w-auto" /><p className="mt-4 text-[17px] font-bold text-ink">No {species === 'cat' ? 'cats' : species === 'dog' ? 'dogs' : 'pets'} here yet</p><p className="mt-1 text-[15px]">Know a rescue who needs a family? Be the first to add one.</p></div>}
        <h2 className="mb-4 mt-10 text-[20px] font-bold text-ink">How it works for rescuers</h2>
        <ol className="space-y-4">{STEPS.map(([a, b], i) => <li key={a} className="flex gap-4"><span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-mint text-[16px] font-bold text-ink">{i + 1}</span><span><b className="block text-[16px] text-ink">{a}</b><span className="text-[15px]">{b}</span></span></li>)}</ol>
        <Link href="/new" className={`${linkBtn} mt-7 bg-plum text-white`}>Add a pet</Link>
        <footer className="mt-10 border-t border-line pt-5 text-[14px] leading-relaxed"><p>Made by <a className="font-semibold text-plum underline" href="https://www.mylopaws.com/?utm_source=adoptions&utm_medium=footer">Mylopaws</a>, Bengaluru. Pets here are never for sale.</p><p className="mt-1 flex gap-5"><Link className="flex min-h-[44px] items-center font-semibold text-plum underline" href="/rules">Adoption rules</Link><Link className="flex min-h-[44px] items-center font-semibold text-plum underline" href="/privacy">Privacy</Link></p></footer>
      </main>
    </div>
  );
}
