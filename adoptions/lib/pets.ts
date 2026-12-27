import { SB_URL } from './supabase';

export type Yn = 'yes' | 'no' | 'unsure';
export type Pet = {
  id: string | null; slug: string; name: string; species: 'dog' | 'cat'; sex: 'male' | 'female'; age_months: number; breed: string | null; size: 'small' | 'medium' | 'large' | null;
  city: string; area: string | null; vaccinated: Yn; dewormed: Yn; sterilised: Yn; kids: Yn; dogs: Yn; cats: Yn; health_note: string | null; traits: string[];
  headline: string; story: string; photos: string[]; status: 'available' | 'on_hold' | 'adopted'; adopted_on: string | null; updated_at: string; listed_ok: boolean;
  rescuer?: { name: string; org: string | null; homed: number };
};
export type Mine = Pet & { id: string; listed: 'pending' | 'approved' | 'declined' | 'blocked'; views: number; enquiries: number };
export type Draft = Pick<Pet, 'name' | 'breed' | 'size' | 'city' | 'area' | 'vaccinated' | 'dewormed' | 'sterilised' | 'kids' | 'dogs' | 'cats' | 'health_note' | 'traits'> & { species: 'dog' | 'cat' | null; sex: 'male' | 'female' | null; age_months: number | null; met: string };

export const photo = (path: string) => `${SB_URL}/storage/v1/object/public/adopt-photos/${path}`;
export const age = (m: number) => (m < 1 ? 'Under a month' : m < 24 ? `${m} month${m === 1 ? '' : 's'}` : `${Math.floor(m / 12)} years`);
export const place = (p: { area: string | null; city: string }) => [p.area, p.city].filter(Boolean).join(', ');
export const kindOf = (p: { species: string; breed: string | null }) => p.breed || (p.species === 'dog' ? 'Dog' : 'Cat');
export const day = (d: string) => new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

/** Rescuers tick what is true; each tick has a headline, a line for the story and a "reward" for the WANTED poster. */
type Trait = { id: string; label: string; head: string; line: (n: string, P: Pro) => string; reward: string; only?: 'dog' | 'cat' };
type Pro = { he: string; He: string; his: string; him: string };
export const TRAITS: Trait[] = [
  { id: 'cuddler', label: 'Cuddler', head: 'Professional cuddler seeks permanent position', line: (n) => `${n} believes personal space is a myth and will lean on you to prove it.`, reward: 'Unlimited cuddles' },
  { id: 'foodie', label: 'Food lover', head: 'Will do anything for a snack', line: (_, p) => `${p.He} can hear a packet open from three rooms away.`, reward: 'A cleaner kitchen floor' },
  { id: 'zoomies', label: 'Zoomies', head: 'Zero to sofa in two seconds', line: (_, p) => `Around 7 pm ${p.he} does laps of the house for reasons ${p.he} won’t discuss.`, reward: 'Free evening entertainment' },
  { id: 'shy', label: 'Shy at first', head: 'Shy for a week, yours for life', line: (_, p) => `${p.He} is quiet with new people. Give ${p.him} time and ${p.he} will decide you’re worth it.`, reward: 'Trust, slowly earned' },
  { id: 'clown', label: 'Goofy', head: 'Full-time clown, no circus attached', line: (_, p) => `${p.He} has fallen off the same step twice and blames the step.`, reward: 'A laugh every day' },
  { id: 'velcro', label: 'Follows you around', head: 'You will never use the bathroom alone again', line: (_, p) => `Wherever you go, ${p.he} goes. Yes, there too.`, reward: 'A shadow with a heartbeat' },
  { id: 'sleepy', label: 'Lazy', head: 'Expert in naps, open to snacks', line: (_, p) => `${p.He} treats sleep as a career and is up for promotion.`, reward: 'Permission to nap more' },
  { id: 'smart', label: 'Quick learner', head: 'Smarter than most people in the group', line: (_, p) => `${p.He} picks things up fast, including where you hide the treats.`, reward: 'A very good student' },
  { id: 'chatty', label: 'Talkative', head: 'Has opinions and will share them', line: (_, p) => `${p.He} will tell you about ${p.his} day whether you ask or not.`, reward: 'A daily news bulletin' },
  { id: 'gentle', label: 'Gentle', head: 'Soft paws, softer heart', line: (_, p) => `${p.He} takes treats from your hand like it’s made of glass.`, reward: 'A calmer home' },
  { id: 'chewer', label: 'Chews things', head: 'Your slippers had a good run', line: (_, p) => `Honest note: ${p.he} chews. Keep the good shoes on a shelf.`, reward: 'A reason to buy new slippers', only: 'dog' },
  { id: 'guard', label: 'Alert barker', head: 'Head of security, no salary needed', line: (_, p) => `${p.He} announces every delivery, every lift and every suspicious leaf.`, reward: 'A free security guard', only: 'dog' },
  { id: 'leash', label: 'Good on walks', head: 'Looking for a walking partner', line: (_, p) => `${p.He} walks nicely on a lead and will happily add to your step count.`, reward: 'Your daily steps, done', only: 'dog' },
  { id: 'gravity', label: 'Knocks things over', head: 'Testing gravity, one glass at a time', line: (_, p) => `If it’s on a table, ${p.he} would like it on the floor.`, reward: 'Fewer glasses to wash', only: 'cat' },
  { id: 'boss', label: 'Bossy', head: 'Now hiring: one human, must take orders', line: (_, p) => `${p.He} will run the house. You’ll be informed of any changes.`, reward: 'A new manager', only: 'cat' },
  { id: 'lap', label: 'Lap sitter', head: 'Your lap, but permanently', line: (_, p) => `Sit down for one minute and ${p.he}’s there. Cancel your plans.`, reward: 'A warm lap, always', only: 'cat' },
];
const T = (id: string) => TRAITS.find((t) => t.id === id);
export const reward = (p: { traits: string[] }) => T(p.traits[0])?.reward ?? 'A friend for life';
const pro = (sex: string | null): Pro => (sex === 'female' ? { he: 'she', He: 'She', his: 'her', him: 'her' } : { he: 'he', He: 'He', his: 'his', him: 'him' });

/** Everything in the write-up comes from what the rescuer ticked or typed; nothing about health or behaviour is assumed. */
export function writeUp(d: Draft, turn: number): { headline: string; story: string } {
  const ts = d.traits.map(T).filter((t): t is Trait => !!t), n = d.name.trim(), p = pro(d.sex), m = d.age_months ?? 0;
  const plain = [`${n} is ready for a sofa of ${p.his} own`, `One ${d.species ?? 'pet'}. Zero homes. Let’s fix that.`, `${n} would like to speak to your family`];
  const heads = [...ts.map((t) => t.head), ...plain];
  const kind = d.breed?.trim() || d.species || 'pet';
  const a = m < 1 ? 'a few weeks old' : `${age(m).toLowerCase()} old`;
  const opens = [`Meet ${n}. ${p.He} is ${/^[aeiou]/i.test(kind) ? 'an' : 'a'} ${kind}, ${a}, living in ${d.area?.trim() || d.city.trim()} for now.`, `This is ${n}: ${kind}, ${a}, currently in ${d.area?.trim() || d.city.trim()} and open to offers.`];
  const k = turn % 2 ? [...ts].reverse() : ts;
  const good = ([['kids', 'children'], ['dogs', 'dogs'], ['cats', 'cats']] as const);
  const yes = good.filter(([f]) => d[f] === 'yes').map(([, w]) => w), no = good.filter(([f]) => d[f] === 'no').map(([, w]) => w);
  const list = (x: string[], w: string) => (x.length < 2 ? x[0] : `${x.slice(0, -1).join(', ')} ${w} ${x[x.length - 1]}`);
  const with_ = [yes.length ? `${p.He} gets along with ${list(yes, 'and')}.` : '', no.length ? `${p.He} would do best in a home without ${list(no, 'or')}.` : ''].filter(Boolean).join(' ');
  const met = d.met.trim() && (/[.!?]$/.test(d.met.trim()) ? d.met.trim() : d.met.trim() + '.');
  const ends = [`${n} isn’t asking for much. A corner, a bowl and someone who stays.`, `If you’ve read this far, ${n} thinks you’re already family.`];
  return { headline: heads[turn % heads.length].slice(0, 120), story: [opens[turn % 2], met, k.map((t) => t.line(n, p)).join(' '), with_, ends[turn % 2]].filter(Boolean).join('\n\n').slice(0, 1500) };
}
/** Things that get adoption posts removed, or expose the rescuer. */
export function textProblem(s: string): string {
  if (/(?:\d[\s-]?){10,}/.test(s)) return 'Please leave phone numbers out. Adopters reach you through the button, so your number stays off the internet.';
  if (/₹|\brs\.?\s?\d|\binr\b|for sale|\bprice\b|selling/i.test(s)) return 'Adoptions here are free, so please remove any price or mention of a sale.';
  return '';
}
export function caption(p: Pet, url: string) {
  const facts = [p.vaccinated === 'yes' && 'Vaccinated', p.dewormed === 'yes' && 'Dewormed', p.sterilised === 'yes' && 'Sterilised'].filter(Boolean).map((x) => `✅ ${x}`).join('  ');
  if (p.status === 'adopted') return `*${p.name} is adopted!* 🎉\n\nThank you to everyone who shared.\n${url}`;
  return [`*WANTED: a family for ${p.name}* 🐾`, `_${p.headline}_`, '', `${age(p.age_months)} · ${p.sex === 'male' ? 'Male' : 'Female'} · ${kindOf(p)}`, `📍 ${place(p)}`, facts, '', `Free adoption. Photos, story and how to apply:`, url, '', `Can’t adopt? One share could find ${p.name} a home.`].filter((x, i, a) => x !== '' || a[i - 1] !== '').join('\n');
}
export const QUESTIONS: { id: string; q: string; options: string[] }[] = [
  { id: 'before', q: 'Have you had a pet before?', options: ['Yes, I have one now', 'Yes, in the past', 'This would be my first'] },
  { id: 'home', q: 'Where would {n} live?', options: ['Own home', 'Rented, pets allowed', 'Rented, not checked yet'] },
  { id: 'family', q: 'Is everyone at home happy about it?', options: ['Yes, everyone', 'Still talking about it', 'I live alone'] },
  { id: 'away', q: 'Who looks after {n} when you’re out?', options: ['Someone is usually home', 'Family or friends', 'A sitter or boarding', 'Not sure yet'] },
  { id: 'years', q: 'Pets can live 12 years or more. Are you ready for that?', options: ['Yes', 'I’d like to talk about it first'] },
];
