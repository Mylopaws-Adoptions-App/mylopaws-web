'use client';
import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Cloudflare Turnstile for Supabase sign-in. Off until NEXT_PUBLIC_TURNSTILE_SITE_KEY is set (the site key is public).
 * Most people never see it: a tick box appears only when Cloudflare is unsure.
 * Order matters: 1) set the site key and deploy, 2) check sign-in, 3) only then turn CAPTCHA on in Supabase.
 * If the check can't load we still send the request; Supabase refuses it only when CAPTCHA is on there.
 * The same file is in lib/ and adoptions/lib/: change both.
 */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '';
const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
const QUICK_MS = 8000;     // normal wait for a token
const PERSON_MS = 90000;   // wait while someone is ticking the box

type Turnstile = { render: (el: HTMLElement, o: Record<string, unknown>) => string; reset: (id: string) => void; remove: (id: string) => void };
declare global { interface Window { turnstile?: Turnstile } }

let loading: Promise<void> | null = null;
function load(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise<void>((ok, fail) => {
    const s = document.createElement('script');
    s.src = SRC; s.async = true;
    s.onload = () => ok();
    s.onerror = () => { loading = null; s.remove(); fail(new Error('captcha script blocked')); };
    document.head.appendChild(s);
  });
  return loading;
}

/** `active`: whether the sign-in form is on screen. Render `box` inside the form; call `token()` right before each request. */
export function useCaptcha(active = true) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [asking, setAsking] = useState(false);
  const id = useRef<string | null>(null);
  const value = useRef('');
  const person = useRef(false);
  const blocked = useRef(false);

  useEffect(() => {
    if (!SITE_KEY || !active || !el) return;
    let gone = false;
    const ask = (on: boolean) => { person.current = on; setAsking(on); };
    blocked.current = false;
    load().then(() => {
      if (gone || !window.turnstile) return;
      id.current = window.turnstile.render(el, {
        sitekey: SITE_KEY, appearance: 'interaction-only', size: 'flexible', theme: 'light', action: 'sign-in',
        callback: (t: string) => { value.current = t; ask(false); },
        'expired-callback': () => { value.current = ''; },
        'error-callback': () => { value.current = ''; },
        'before-interactive-callback': () => ask(true),
        'after-interactive-callback': () => ask(false),
      });
    }).catch(() => { blocked.current = true; });
    return () => {
      gone = true; value.current = ''; ask(false);
      if (id.current) { try { window.turnstile?.remove(id.current); } catch { /* already gone */ } id.current = null; }
    };
  }, [active, el]);

  const token = useCallback(async (): Promise<string | undefined> => {
    if (!SITE_KEY) return undefined;
    const t0 = Date.now();
    while (!value.current && !blocked.current && Date.now() - t0 < (person.current ? PERSON_MS : QUICK_MS)) await new Promise((r) => setTimeout(r, 150));
    const t = value.current;
    value.current = ''; // each token works once
    if (t && id.current) window.turnstile?.reset(id.current);
    return t || undefined;
  }, []);

  const box = SITE_KEY ? (
    <div className={asking ? 'my-3' : ''}>
      {asking && <p role="status" className="mb-2 text-[13px] font-medium text-ink">Please tick the box below to continue.</p>}
      <div ref={setEl} />
    </div>
  ) : null;
  return { box, token };
}

export const CAPTCHA_MESSAGE = 'We couldn’t run our security check. Please turn off any ad blocker or VPN, refresh the page and try again.';
export const isCaptchaError = (m: string) => /captcha/i.test(m);
