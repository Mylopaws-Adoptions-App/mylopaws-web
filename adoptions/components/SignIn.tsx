'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { track } from '@vercel/analytics';
import { supabase } from '@/lib/supabase';
import { useCaptcha, isCaptchaError, CAPTCHA_MESSAGE } from '@/lib/captcha';
import { Button, Field, Problem } from './ui';

export default function SignIn() {
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [wait, setWait] = useState(0);
  const captcha = useCaptcha();
  const e164 = `+91${phone}`;
  useEffect(() => { if (wait <= 0) return; const t = setTimeout(() => setWait((w) => w - 1), 1000); return () => clearTimeout(t); }, [wait]);

  const send = async () => {
    if (!/^[6-9]\d{9}$/.test(phone)) return setErr('Enter a valid 10-digit mobile number.');
    setBusy(true); setErr('');
    const { error } = await supabase.auth.signInWithOtp({ phone: e164, options: { captchaToken: await captcha.token() } });
    setBusy(false);
    if (error) return setErr(isCaptchaError(error.message) ? CAPTCHA_MESSAGE : /rate|seconds|many/i.test(error.message) ? 'Too many tries. Please wait a minute and try again.' : 'We couldn’t send the code. Please check the number and try again.');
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
    <>
        <form onSubmit={submit} noValidate>
          <h2 className="mb-1 text-[24px] font-extrabold text-ink">{step === 'phone' ? 'Your mobile number' : 'Enter the code'}</h2>
          <p className="mb-5 text-[15px]">{step === 'phone' ? 'We’ll text you a one-time code. Use the number that’s on your WhatsApp, because adopters will write to you there.' : <>Sent to +91 {phone}. <button type="button" className="min-h-[44px] font-semibold text-plum underline" onClick={() => { setStep('phone'); setErr(''); }}>Change number</button></>}</p>
          {step === 'phone'
            ? <Field key="p" label="Mobile number (+91)" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="98765 43210" maxLength={18} value={phone} onChange={(e) => { const d = e.target.value.replace(/\D/g, ''); setPhone((d.length > 10 ? d.replace(/^(91|0)/, '') : d).slice(0, 10)); setErr(''); }} />
            : <Field key="c" label="6-digit code" type="tel" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, '')); setErr(''); }} />}
          {captcha.box}
          <Problem>{err}</Problem>
          <Button type="submit" busy={busy}>{busy ? 'Please wait…' : step === 'phone' ? 'Get code' : 'Continue'}</Button>
          {step === 'code' && <button type="button" disabled={wait > 0 || busy} onClick={send} className="mt-2 min-h-[48px] w-full text-[15px] font-semibold text-plum disabled:text-muted">{wait > 0 ? `Send again in ${wait}s` : 'Send the code again'}</button>}
        </form>
      <p className="mt-5 text-[14px] leading-relaxed">By continuing, you agree to the <a className="font-semibold text-plum underline" href="/rules">adoption rules</a> and <a className="font-semibold text-plum underline" href="/privacy">how we use your details</a>. Your number is never shown on a pet’s page.</p>
    </>
  );
}
