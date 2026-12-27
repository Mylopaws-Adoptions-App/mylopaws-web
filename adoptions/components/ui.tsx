'use client';
import { useEffect, useRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';

const Svg = ({ d, className = 'h-6 w-6' }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden><path d={d} /></svg>
);
export const Back = () => <Svg d="M15 18l-6-6 6-6" />;
export const Next = () => <Svg d="M9 18l6-6-6-6" className="h-5 w-5" />;
export const Close = () => <Svg d="M18 6L6 18M6 6l12 12" />;
export const Doc = () => <Svg d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8zM14 3v5h5M9 13h6M9 17h4" />;
export const Picture = () => <Svg d="M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01" />;
export const Paw = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
    <ellipse cx="5" cy="11" rx="2" ry="2.7" /><ellipse cx="9.2" cy="6.4" rx="2" ry="2.8" /><ellipse cx="14.8" cy="6.4" rx="2" ry="2.8" /><ellipse cx="19" cy="11" rx="2" ry="2.7" />
    <path d="M12 11.5c-3 0-6 3.300-6 6 0 1.900 1.400 2.800 3 2.800 1.200 0 2-.5 3-.5s1.800.5 3 .5c1.600 0 3-.9 3-2.800 0-2.700-3-6-6-6z" />
  </svg>
);

export function Button({ children, onClick, busy, disabled, type = 'button', kind = 'primary' }: { children: ReactNode; onClick?: () => void; busy?: boolean; disabled?: boolean; type?: 'button' | 'submit'; kind?: 'primary' | 'secondary' | 'danger' }) {
  const off = disabled || busy;
  const look = off ? 'bg-[#DEDEDE] text-[#6B6B6B]' : { primary: 'bg-plum text-white active:bg-plum-dark', secondary: 'border-[1.5px] border-plum bg-white text-plum active:bg-plum-soft', danger: 'border-[1.5px] border-danger bg-white text-[#C93238]' }[kind];
  return <button type={type} onClick={onClick} disabled={off} aria-busy={busy || undefined} className={`min-h-[54px] w-full rounded-btn px-6 text-[16px] font-bold transition active:scale-[0.98] ${look}`}>{children}</button>;
}
const box = 'min-h-[52px] w-full rounded-input border border-line bg-alt px-4 text-[16px] text-ink placeholder:text-muted focus:border-plum';
export const Field = ({ label, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string }) => (
  <label className="mb-4 block"><span className="mb-1.5 block text-[14px] font-medium text-body">{label}</span><input {...p} className={box} /></label>
);
export function Chips<T extends string>({ label, options, value, onChange }: { label: string; options: { id: T; label: string }[]; value: T | null; onChange: (v: T) => void }) {
  return (
    <fieldset className="mb-4"><legend className="mb-1.5 text-[14px] font-medium text-body">{label}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)} className={`min-h-[48px] rounded-full px-5 text-[15px] font-semibold ${value === o.id ? 'bg-ink text-white' : 'border border-line bg-white text-body'}`}>{o.label}</button>)}
      </div>
    </fieldset>
  );
}
export const Problem = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className="mb-4 rounded-input bg-[#FDECEC] px-4 py-3 text-[14px] font-medium text-[#A8232A]">{children}</p> : null);

/** Signature Mylopaws layout: plum header, white sheet over it. */
export function Shell({ title, sub, onBack, action, footer, children }: { title: string; sub?: string; onBack?: () => void; action?: ReactNode; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-[100dvh] max-w-[480px] flex-col bg-plum">
      <header className="px-5 pb-9 pt-[calc(1rem+env(safe-area-inset-top))] text-white">
        <div className="mb-3 flex min-h-[48px] items-center justify-between">
          {onBack ? <button type="button" onClick={onBack} aria-label="Go back" className="-ml-3 flex h-12 w-12 items-center justify-center"><Back /></button>
            : <a href="/" className="flex min-h-[48px] items-center gap-2 text-[17px] font-bold"><Paw className="h-6 w-6 text-mint" /> Mylopaws <span className="font-medium text-white/80">Adoptions</span></a>}
          {action}
        </div>
        <h1 className="break-words text-[32px] font-extrabold leading-tight tracking-[-0.5px]">{title}</h1>
        {sub && <p className="mt-1 text-[15px] text-white/90">{sub}</p>}
      </header>
      <main className={`-mt-4 flex-1 rounded-t-sheet bg-white px-5 pt-7 ${footer ? 'pb-36' : 'pb-12'}`}>{children}</main>
      {footer && <div className="fixed bottom-0 left-1/2 z-20 w-full max-w-[480px] -translate-x-1/2 border-t border-line bg-white px-5 pb-[calc(12px+env(safe-area-inset-bottom))] pt-3">{footer}</div>}
    </div>
  );
}
/** Full-height panel for forms and the viewer. Native dialog: focus stays inside, Escape closes. */
export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = ''; }; }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} className="fixed inset-0 m-0 mx-auto h-[100dvh] max-h-none w-full max-w-[480px] overflow-y-auto bg-white p-0 text-body backdrop:bg-black/40">
      <div className="rise min-h-full px-5 pb-10 pt-[calc(0.75rem+env(safe-area-inset-top))]">
        <div className="mb-4 flex min-h-[48px] items-center justify-between gap-3">
          <h2 className="min-w-0 break-words text-[22px] font-bold text-ink">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-3 flex h-12 w-12 shrink-0 items-center justify-center text-ink"><Close /></button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export const Loading = () => <div role="status" className="space-y-3"><span className="sr-only">Loading</span>{[0, 1, 2].map((i) => <div key={i} className="h-20 rounded-card bg-[#EEEEEE]" />)}</div>;

export const Area = ({ label, hint, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string }) => (
  <label className="mb-4 block"><span className="mb-1.5 block text-[14px] font-medium text-body">{label}</span>{hint && <span className="-mt-1 mb-2 block text-[13px] text-muted">{hint}</span>}<textarea {...p} className={`${box} py-3 leading-relaxed`} /></label>
);
export const Tick = ({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) => (
  <label className="mb-3 flex min-h-[48px] cursor-pointer items-start gap-3 text-[14px] leading-relaxed"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0 accent-plum" /><span>{children}</span></label>
);
