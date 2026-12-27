import Image from 'next/image';
import { age, kindOf, photo, place, reward, type Pet } from '@/lib/pets';
/** The WANTED poster: the one thing people recognise as a Mylopaws adoption post, on the site and in every shared image. */
export function Poster({ p, eager, sizes = '(max-width:480px) 100vw, 440px', src }: { p: Pick<Pet, 'name' | 'species' | 'breed' | 'age_months' | 'area' | 'city' | 'traits' | 'photos' | 'headline' | 'status'>; eager?: boolean; sizes?: string; src?: string }) {
  const done = p.status === 'adopted';
  return (
    <div className="poster relative">
      <p className="wanted">{done ? 'Adopted' : 'Wanted'}</p>
      <p className="mt-2 text-center text-[15px] font-bold">{done ? `${p.name} has a family` : `A family for ${p.name}`}</p>
      <div className="relative mt-3 aspect-[4/5] overflow-hidden rounded-[14px] bg-white/60">
        {src ? <img src={src} alt={p.name} className="h-full w-full object-cover" /> : <Image src={photo(p.photos[0])} alt={`${p.name}, ${kindOf(p)} in ${p.city}`} fill sizes={sizes} priority={eager} className="object-cover" />}
        {done && <span className="stamp absolute right-3 top-3 -rotate-12 rounded-input border-[3px] border-white bg-plum px-3 py-1 text-[18px] font-extrabold uppercase text-white">Home!</span>}
      </div>
      <p className="mt-3 text-[19px] font-extrabold leading-snug tracking-[-0.01em]">{p.headline}</p>
      <p className="mt-1 text-[14px] font-medium">{age(p.age_months)} · {kindOf(p)} · {place(p)}</p>
      <p className="mt-3 border-t-2 border-dashed border-ink/25 pt-3 text-[14px]"><b>Reward:</b> {reward(p)}</p>
    </div>
  );
}
