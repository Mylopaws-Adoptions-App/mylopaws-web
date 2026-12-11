'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { rupees } from '@/lib/types';
import { getLandingPrices, LANDING_PRICE_FALLBACK } from '@/lib/pricing';
import { PillButton, Photo, Logo, Icons } from '@/components/design';
import PhoneAuthSheet from '@/components/PhoneAuthSheet';

// Pre-login landing — the first FB/IG ad impression. Conversion goal: understand Mylopaws in
// seconds and tap ONE primary CTA to sign in / sign up. Structure (UI/UX Pro Max "Social-Proof +
// Trust"): wordmark → typographic hero + CTA above the fold → photo band → live price hooks /
// service cards → trust points → repeat CTA → policy links + staff entry. Prices are
// sourced LIVE (see lib/pricing) so the marketing numbers never drift from checkout.
export default function Login() {
  const router = useRouter();

  // Every CTA (hero button, service cards, repeat button) opens the passwordless phone+OTP sheet.
  const [authOpen, setAuthOpen] = useState(false);
  const openAuth = () => setAuthOpen(true);

  // Live price hooks — seed with the current live values so the numbers paint instantly (no CLS),
  // then reconcile with the DB in case the owner changes a price later.
  const [prices, setPrices] = useState(LANDING_PRICE_FALLBACK);

  // Where to go after sign-in: ?next= (same-site paths only), else the home screen.
  const nextPath = () => {
    const n = new URLSearchParams(window.location.search).get('next') || '/';
    return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/login') ? n : '/';
  };

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { if (data.session) router.replace(nextPath()); });
    getLandingPrices().then(setPrices).catch(() => {});
  }, [router]);

  const services = [
    { emoji: '✨', name: 'Dermacare grooming', tag: 'Medicated skin & coat therapy, at home', price: `from ${rupees(prices.fullServiceFrom)}`, cls: 'bg-plum text-white', priceCls: 'bg-butter text-plum' },
    // Travel shows no price (the team quotes on WhatsApp) and needs no advance.
    { emoji: '🚗', name: 'Pet Cab', tag: 'Pet-friendly, live-tracked rides across Bangalore', price: 'No advance', cls: 'bg-mint text-ink', priceCls: 'bg-plum text-white' },
    { emoji: '🛍️', name: 'Mylopaws Shopping', tag: 'Pet medicines & care, delivered across Bangalore', price: 'Ask Mylo', cls: 'bg-butter text-ink', priceCls: 'bg-white text-plum' },
    { emoji: '🐱', name: 'Mylopaws Homes', tag: 'Vetted, cats-only home boarding', price: 'Now booking', cls: 'border border-line bg-white text-ink', priceCls: 'bg-plum-soft text-plum' },
  ];

  return (
    <main className="mx-auto flex min-h-screen max-w-[480px] flex-col bg-white px-5 pb-8 pt-[calc(1.75rem+env(safe-area-inset-top))]">
      {/* Brand — logo on the left, wordmark title beside it */}
      <div className="flex items-center gap-2.5">
        <Logo boxClassName="h-11 w-11" priority />
        <span className="text-[24px] font-extrabold tracking-[-0.5px] text-plum">Mylopaws</span>
      </div>

      {/* Hero — bold typographic lead so the CTA + price hooks stay above the fold on a 375px phone */}
      <h1 className="mt-6 text-[34px] font-extrabold leading-[1.12] tracking-[-0.6px] text-ink">
        Everything your furbaby needs — <span className="text-plum">in one app.</span>
      </h1>
      <p className="mt-3 text-[15px] leading-[1.55] text-body">
        Grooming, pet cabs, home boarding &amp; pet shopping across Bengaluru — for pawparents who want the best for their paw-children.
      </p>

      <div className="mt-6">
        <PillButton onClick={openAuth}>Get started</PillButton>
      </div>
      <div className="mt-3 flex items-center justify-center gap-1.5 text-[13px] font-semibold text-body">
        <span className="text-[15px]">★</span> 4.9 · Loved by 2,000+ pawparents in Bengaluru
      </div>

      {/* Warm accent band — the pet photo, demoted so it supports the hero rather than pushing the CTA down */}
      <Photo srcKey="loginHero" alt="A happy pawfamily with their pet" priority
        className="mt-6 h-[148px] w-full" overlay="from-black/25 via-transparent to-transparent" />

      {/* Live price hooks as scannable service cards — tapping any card starts sign-in, same as "Get started". */}
      <section className="mt-7 space-y-3">
        {services.map((s) => (
          <button key={s.name} type="button" onClick={openAuth}
            className={`flex w-full items-center gap-3 rounded-card p-4 text-left shadow-card transition active:scale-[0.99] ${s.cls}`}>
            <span className="text-[26px] leading-none" aria-hidden>{s.emoji}</span>
            <div className="min-w-0 flex-1">
              <p className="text-[16px] font-bold">{s.name}</p>
              <p className={`text-[12.5px] leading-[1.4] ${s.cls.includes('text-white') ? 'text-white/85' : 'text-muted'}`}>{s.tag}</p>
            </div>
            <span className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-extrabold ${s.priceCls}`}>{s.price}</span>
          </button>
        ))}
      </section>

      {/* Trust points — why this, before the repeat CTA */}
      <section className="mt-7 rounded-card bg-surface-alt p-5">
        <h2 className="text-[15px] font-bold text-plum">Why pawparents pick Mylopaws</h2>
        <ul className="mt-3 space-y-2">
          {[
            'Medicated Virbac grooming protocols — therapy, not just a wash',
            'Live-tracked, pet-friendly cabs — like Uber, but for paws',
            'Vetted, cats-only boarding homes you can trust',
            'Genuine pet medicines & care from a licensed pet pharmacy',
          ].map((t) => (
            <li key={t} className="flex items-start gap-2 text-[13.5px] leading-[1.5] text-body">
              <Icons.Check className="mt-0.5 h-4 w-4 shrink-0 text-success" /> {t}
            </li>
          ))}
        </ul>
      </section>

      {/* Repeat primary CTA after the social proof */}
      <div className="mt-7">
        <PillButton onClick={openAuth}>Get started</PillButton>

        <p className="mt-4 text-center text-[12px] leading-[1.5] text-muted">
          By continuing you agree to our{' '}
          <Link href="/terms" className="font-medium text-plum underline underline-offset-2">Terms</Link> and{' '}
          <Link href="/privacy" className="font-medium text-plum underline underline-offset-2">Privacy Policy</Link>.
        </p>
      </div>

      {/* Policy links + discreet staff entry point (kept intact, visually subordinate to the CTA). */}
      <div className="mt-auto pt-6">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[12px] font-medium text-muted">
          <Link href="/terms" className="underline decoration-line underline-offset-4">Terms &amp; Conditions</Link>
          <span aria-hidden>·</span>
          <Link href="/privacy" className="underline decoration-line underline-offset-4">Privacy Policy</Link>
          <span aria-hidden>·</span>
          <Link href="/cancellation" className="underline decoration-line underline-offset-4">Cancellation Policy</Link>
        </div>
        <Link href="/ops/login"
          className="mt-3 block text-center text-[12px] font-medium text-muted underline decoration-line underline-offset-4">
          Staff? Admin login
        </Link>
      </div>

      <PhoneAuthSheet open={authOpen} onClose={() => setAuthOpen(false)} onVerified={() => router.replace(nextPath())} />
    </main>
  );
}
