'use client';
import { useEffect, useId, useRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Footer as SiteFooter, Header } from './Site';

const Svg = ({ d, className = 'h-6 w-6' }: { d: string; className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden><path d={d} /></svg>
);
export const Back = () => <Svg d="M15 18l-6-6 6-6" className="h-5 w-5" />;
export const Next = () => <Svg d="M9 18l6-6-6-6" className="h-5 w-5" />;
export const Close = () => <Svg d="M18 6L6 18M6 6l12 12" />;
export const Doc = () => <Svg d="M14 3H6a1 1 0 00-1 1v16a1 1 0 001 1h12a1 1 0 001-1V8zM14 3v5h5M9 13h6M9 17h4" />;
export const Picture = () => <Svg d="M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01" />;
export { Paw } from './Site';

export function Button({ children, onClick, busy, disabled, type = 'button', kind = 'primary' }: { children: ReactNode; onClick?: () => void; busy?: boolean; disabled?: boolean; type?: 'button' | 'submit'; kind?: 'primary' | 'secondary' | 'danger' }) {
  return <button type={type} onClick={onClick} disabled={disabled || busy} aria-busy={busy || undefined} className={`btn btn-full ${{ primary: 'btn-primary', secondary: 'btn-ghost', danger: 'btn-danger' }[kind]}`}>{children}</button>;
}
export const Field = ({ label, hint, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string }) => {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label><input id={id} aria-describedby={hint ? `${id}h` : undefined} {...p} />{hint && <span id={`${id}h`} className="hint">{hint}</span>}</div>;
};
export function Chips<T extends string>({ label, options, value, onChange }: { label: string; options: { id: T; label: string }[]; value: T | null; onChange: (v: T) => void }) {
  return (
    <fieldset className="mb-[18px]"><legend className="legend">{label}</legend>
      <div className="flex flex-wrap gap-2">{options.map((o) => <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)} className="chip">{o.label}</button>)}</div>
    </fieldset>
  );
}
export const Problem = ({ children }: { children: ReactNode }) => (children ? <p role="alert" className="notice err mb-4 font-semibold">{children}</p> : null);

/** Page frame in the mylopaws.com format: white header, tinted title area, content, then either an action bar or the footer. */
export function Shell({ title, sub, eyebrow = 'Mylopaws Adoptions', onBack, footer, children }: { title: ReactNode; sub?: ReactNode; eyebrow?: string; onBack?: () => void; footer?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-[100dvh] flex-col"><Header />
      <main className="flex-1">
        <section className="page-hero slim" style={{ ['--acc' as string]: 'var(--mint)', ['--acc-50' as string]: 'var(--mag-50)' }}><div className="wrap narrow" style={{ width: 'min(680px, 100% - 32px)' }}>
          {onBack && <button type="button" onClick={onBack} className="-ml-2 mb-2 flex min-h-[44px] items-center gap-1 px-2 text-[14px] font-semibold text-muted"><Back /> Back</button>}
          <div className="eyebrow">{eyebrow}</div><h1 className="break-words">{title}</h1>{sub && <p className="lead">{sub}</p>}
        </div></section>
        <div className="narrow pb-14 pt-8">{children}</div>
      </main>
      {footer ? <div className="cta-bar"><div className="narrow">{footer}</div></div> : <SiteFooter />}
    </div>
  );
}
/** Full-height panel for forms and the viewer. Native dialog: focus stays inside, Escape closes. */
export function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal(); document.body.style.overflow = 'hidden'; return () => { document.body.style.overflow = ''; }; }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }} className="fixed inset-0 m-0 mx-auto h-[100dvh] max-h-none w-full max-w-[680px] overflow-y-auto bg-white p-0 text-body backdrop:bg-black/40">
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

export const Area = ({ label, hint, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label: string; hint?: string }) => {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label>{hint && <span id={`${id}h`} className="hint -mt-1">{hint}</span>}<textarea id={id} aria-describedby={hint ? `${id}h` : undefined} {...p} /></div>;
};
export const Tick = ({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) => (
  <label className="mb-3 flex min-h-[48px] cursor-pointer items-start gap-3 text-[14px] leading-relaxed"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 h-6 w-6 shrink-0 accent-plum" /><span>{children}</span></label>
);
