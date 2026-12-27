import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import sharp from 'sharp';
import { age, day, kindOf, photo, place, reward } from '@/lib/pets';
import { wordmarkUri } from '@/lib/brand';
import { getPet } from '@/lib/site';

export const runtime = 'nodejs';
// Share images are JPEGs because WhatsApp ignores heavy preview pictures.
const SIZE = { wide: [1200, 630], square: [1080, 1080], story: [1080, 1920], gotcha: [1080, 1350] } as const;
const font = (w: 500 | 700 | 800) => readFile(join(process.cwd(), 'assets', `m${w}.woff`)).then((data) => ({ name: 'P', data, weight: w, style: 'normal' as const }));
const fonts = Promise.all([font(500), font(700), font(800)]);
const fit = (s: string, big: number, min: number, room: number) => Math.max(min, Math.min(big, Math.floor(room / Math.max(1, s.length * 0.62))));
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

/** Fill the frame when little is lost; otherwise show the whole photo on a blurred copy of itself, so a face is never cut off. */
async function frame(img: Buffer, w: number, h: number) {
  const m = await sharp(img).metadata(), r = (m.width! / m.height!) / (w / h);
  if (r > 0.8 && r < 1.25) return sharp(img).resize(w, h, { fit: 'cover' }).jpeg({ quality: 88 }).toBuffer();
  const [back, front] = await Promise.all([sharp(img).resize(Math.ceil(w / 4), Math.ceil(h / 4), { fit: 'cover' }).blur(8).modulate({ brightness: 0.8 }).toBuffer().then((x) => sharp(x).resize(w, h).toBuffer()), sharp(img).resize(w, h, { fit: 'inside' }).toBuffer()]);
  return sharp(back).composite([{ input: front, gravity: 'centre' }]).jpeg({ quality: 88 }).toBuffer();
}
/** The image maker can't shape Kannada, Hindi or emoji, so those parts fall back to plain English on images only. The page shows them as typed. */
const latin = (t: string) => /^[\u0020-\u024F\u2010-\u2026]*$/.test(t);
const clean = (t: string) => t.replace(/[\p{Extended_Pictographic}\u200d\ufe0f]/gu, '').replace(/\s+/g, ' ').trim();

export async function GET(req: Request, { params }: { params: Promise<{ slug: string; kind: string }> }) {
  const { slug, kind } = await params;
  if (!(kind in SIZE)) return new Response('Not found', { status: 404 });
  const p = await getPet(slug); if (!p) return new Response('Not found', { status: 404 });
  const [W, H] = SIZE[kind as keyof typeof SIZE], done = p.status === 'adopted';
  const [pw, ph] = kind === 'wide' ? [500, 550] : kind === 'square' ? [960, 540] : kind === 'story' ? [920, 830] : [920, 800];
  const raw = await fetch(photo(p.photos[0])); if (!raw.ok) return new Response('Photo missing', { status: 502 });
  const jpg = await frame(Buffer.from(await raw.arrayBuffer()), pw, ph);
  const src = `data:image/jpeg;base64,${jpg.toString('base64')}`, host = (req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? '').replace(/^www\./, '');
  const site = /vercel\.app$|localhost|127\./.test(host) ? 'mylopaws.co' : host;
  const Animal = p.species === 'dog' ? 'Dog' : 'Cat', nm = clean(p.name), hd = clean(p.headline), bd = clean(kindOf(p)), pl = clean(place(p));
  const facts = `${age(p.age_months)} · ${latin(bd) && bd ? cut(bd, 24) : Animal}`, where = latin(pl) ? cut(pl, 34) : '', title = done ? 'ADOPTED' : 'WANTED', name = latin(nm) && nm ? cut(nm, 22) : `this ${Animal.toLowerCase()}`;
  const headline = latin(hd) && hd ? hd : p.species === 'dog' ? 'Good dog. Needs a sofa.' : 'Good cat. Needs a lap.', Name = name[0].toUpperCase() + name.slice(1);
  const pic = <img src={src} width={pw} height={ph} style={{ borderRadius: 28, objectFit: 'cover' }} />;
  const brand = (s: number) => <div style={{ display: 'flex', alignItems: 'center' }}><img src={wordmarkUri('#681947')} width={Math.round(s * 6.2)} height={Math.round(s * 1.14)} style={{ marginRight: 16 }} /><span style={{ fontSize: s * 0.86, fontWeight: 700, color: '#681947' }}>{site}</span></div>;
  const col = { display: 'flex', flexDirection: 'column' as const };
  const el = kind === 'wide' ? (
    <div style={{ display: 'flex', width: W, height: H, background: '#FEE46B', padding: 40, fontFamily: 'P', color: '#1E1420' }}>{pic}
      <div style={{ ...col, flex: 1, marginLeft: 44, justifyContent: 'space-between' }}><div style={col}><div style={{ display: 'flex', fontSize: 96, fontWeight: 800, letterSpacing: 6, lineHeight: 1 }}>{title}</div><div style={{ display: 'flex', fontSize: fit(`A family for ${name}`, 42, 26, 570), fontWeight: 700, marginTop: 14 }}>{done ? `${Name} has a family` : `A family for ${name}`}</div><div style={{ display: 'flex', fontSize: 34, fontWeight: 500, marginTop: 26, lineHeight: 1.3 }}>{cut(headline, 78)}</div></div>
        <div style={col}><div style={{ display: 'flex', fontSize: 28, fontWeight: 700 }}>{facts}</div><div style={{ display: 'flex', fontSize: 28, fontWeight: 500, marginBottom: 14 }}>{where}</div>{brand(26)}</div></div></div>
  ) : kind === 'square' ? (
    <div style={{ ...col, width: W, height: H, background: '#FEE46B', padding: '44px 60px 40px', fontFamily: 'P', color: '#1E1420', justifyContent: 'space-between' }}><div style={{ ...col, alignItems: 'center' }}><div style={{ display: 'flex', fontSize: 112, fontWeight: 800, letterSpacing: 14, lineHeight: 1 }}>{title}</div><div style={{ display: 'flex', fontSize: 38, fontWeight: 700, margin: '10px 0 22px' }}>{done ? `${Name} has a family` : `A family for ${name}`}</div>{pic}</div>
      <div style={col}><div style={{ display: 'flex', fontSize: 40, fontWeight: 700, lineHeight: 1.25 }}>{cut(headline, 80)}</div><div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 16, fontSize: 28, fontWeight: 500 }}><span>{facts}</span></div><div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 28, fontWeight: 500 }}><span>{where}</span>{brand(28)}</div></div></div>
  ) : kind === 'story' ? (
    <div style={{ ...col, width: W, height: H, background: '#681947', padding: '210px 40px 250px', fontFamily: 'P', color: '#1E1420' }}><div style={{ ...col, flex: 1, background: '#FEE46B', borderRadius: 48, padding: 40, justifyContent: 'space-between' }}><div style={{ ...col, alignItems: 'center' }}><div style={{ display: 'flex', fontSize: 120, fontWeight: 800, letterSpacing: 14, lineHeight: 1 }}>{title}</div><div style={{ display: 'flex', fontSize: 40, fontWeight: 700, margin: '8px 0 20px' }}>{done ? `${Name} has a family` : `A family for ${name}`}</div>{pic}</div>
      <div style={col}><div style={{ display: 'flex', fontSize: 40, fontWeight: 700, lineHeight: 1.2 }}>{cut(headline, 76)}</div><div style={{ display: 'flex', fontSize: 29, fontWeight: 500, marginTop: 10 }}>{facts}</div><div style={{ display: 'flex', fontSize: 29, fontWeight: 500 }}>{where}</div><div style={{ display: 'flex', fontSize: 29, fontWeight: 700, marginTop: 6, color: '#681947' }}>Reward: {reward(p)}</div></div></div><div style={{ display: 'flex', justifyContent: 'center', marginTop: 34 }}><img src={wordmarkUri('#FFFFFF')} width={300} height={55} /></div></div>
  ) : (
    <div style={{ ...col, width: W, height: H, background: '#A4EAE6', padding: '56px 80px 48px', fontFamily: 'P', color: '#1E1420', alignItems: 'center', justifyContent: 'space-between' }}><div style={{ ...col, alignItems: 'center' }}><div style={{ display: 'flex', fontSize: 92, fontWeight: 800, lineHeight: 1 }}>Gotcha Day</div><div style={{ display: 'flex', fontSize: 38, fontWeight: 700, margin: '14px 0 28px' }}>{p.adopted_on ? day(p.adopted_on) : 'Coming soon'}</div>{pic}</div>
      <div style={{ ...col, alignItems: 'center' }}><div style={{ display: 'flex', fontSize: fit(`${Name} is home.`, 76, 44, 900), fontWeight: 800, color: '#681947' }}>{Name} is home.</div><div style={{ display: 'flex', fontSize: 32, fontWeight: 500, marginTop: 6 }}>Rescued. Loved. Officially family.</div><div style={{ display: 'flex', marginTop: 26 }}>{brand(28)}</div></div></div>
  );
  const png = await new ImageResponse(el, { width: W, height: H, fonts: await fonts }).arrayBuffer();
  const out = await sharp(Buffer.from(png)).flatten({ background: '#fff' }).jpeg({ quality: kind === 'wide' ? 80 : 88, mozjpeg: true }).toBuffer();
  return new Response(new Uint8Array(out), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=3600, s-maxage=86400' } });
}
