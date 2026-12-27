'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { track } from '@vercel/analytics';
import { supabase } from '@/lib/supabase';
import { Button, Field, Paw, Problem } from './ui';

export default function SignIn() {
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [wait, setWait] = useState(0);
  const e164 = `+91${phone}`;
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait((w) => w - 1), 1000); return () => clearTimeout(t); }, [wait]);

  const send = async () => {
    if (!/^[6-9]\d{9}$/.test(phone)) return setErr('Enter a valid 10-digit mobile number.');
    setBusy(true); setErr('');
    const { error } = await supabase.auth.signInWithOtp({ phone: e164 });
    setBusy(false);
    if (error) return setErr(/rate|seconds|many/i.test(error.message) ? 'Too many tries. Please wait a minute and try again.' : 'We couldn’t send the code. Please check the number and try again.');
    track('otp_sent'); setCode(''); setStep('code'); setWait(30);
  };
  const verify = async () => {
    if (!/^\d{6}$/.test(code)) return setErr('Enter the 6-digit code.');
    setBusy(true); setErr('');
    const { error } = await supabase.auth.verifyOtp({ phone: e164, token: code, type: 'sms' });
    setBusy(false);
    if (error) return setErr('That code is wrong or has expired. Please try again.');
    track('signed_in');
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void (step === 'phone' ? send() : verify()); };

  return (
    <div className="mx-auto min-h-screen max-w-[480px] bg-plum">
      <header className="px-5 pb-10 pt-[calc(1.5rem+env(safe-area-inset-top))] text-white">
        <p className="flex items-center gap-2 text-[17px] font-bold"><Paw className="h-6 w-6 text-mint" /> Pet File <span className="font-medium text-white/80">by Mylopaws</span></p>
        <h1 className="mt-7 text-[34px] font-extrabold leading-[1.12] tracking-[-0.6px]">Every pet record, on your phone.</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-white/90">Vaccination cards, prescriptions, lab reports and bills. Take a photo once, and find it when the vet asks.</p>
      </header>
      <main className="-mt-4 min-h-[60vh] rounded-t-sheet bg-white px-5 pb-12 pt-7">
        <form onSubmit={submit} noValidate>
          <h2 className="mb-1 text-[20px] font-bold text-ink">{step === 'phone' ? 'Create your account or sign in' : 'Enter the code'}</h2>
          <p className="mb-5 text-[15px]">{step === 'phone' ? 'We’ll text you a one-time code. There is no password.' : <>Sent to +91 {phone}. <button type="button" className="min-h-[44px] font-semibold text-plum underline" onClick={() => { setStep('phone'); setErr(''); }}>Change number</button></>}</p>
          {step === 'phone'
            ? <Field key="p" label="Mobile number (+91)" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" maxLength={18} value={phone} onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); setPhone((d.length > 10 ? d.replace(/^(91|0)/, '') : d).slice(0, 10)); setErr(''); }} />
            : <Field key="c" label="6-digit code" type="tel" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '')); setErr(''); }} />}
          <Problem>{err}</Problem>
          <Button type="submit" busy={busy}>{busy ? 'Please wait…' : step === 'phone' ? 'Get code' : 'Continue'}</Button>
          {step === 'code' && <button type="button" disabled={wait > 0 || busy} onClick={send} className="mt-2 min-h-[48px] w-full text-[15px] font-semibold text-plum disabled:text-muted">{wait > 0 ? `Send again in ${wait}s` : 'Send the code again'}</button>}
        </form>
        <p className="mt-5 text-[14px] leading-relaxed">By continuing, you agree to the <a className="font-semibold text-plum underline" href="https://www.mylopaws.app/terms">Terms</a> and <a className="font-semibold text-plum underline" href="/privacy">how we keep your files private</a>. If you already use Mylopaws, the same number opens the same account.</p>
      </main>
    </div>
  );
}
