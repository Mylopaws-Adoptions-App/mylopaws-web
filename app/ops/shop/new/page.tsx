'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Field, SelectChip } from '@/components/design';
import { OPS_NAV_OFFSET } from '@/components/ops/OpsTabBar';
import { toast } from '@/lib/toast';
import { inr, shopFn } from '@/lib/shop';

// Ops · Create offline order. Counter and phone sales go into the same shop_orders table (channel 'offline'),
// so they get the customer invoice, the e-book/kit extras, logistics (pickup/delivery) and the weekly Books summary.
// Handed over at the counter = closed at once, no logistics alerts. Prices default to the shop price and can be edited.

type Product = { handle: string; title: string; category: string; price: number; mrp: number; rx: boolean; digital: boolean; in_stock: boolean; pack_size: string | null };
type Line = Product & { qty: number; unit: string };
type Mode = 'handover' | 'pickup' | 'delivery';
const PAY: { v: string; l: string }[] = [{ v: 'upi', l: 'UPI' }, { v: 'cash', l: 'Cash' }, { v: 'card', l: 'Card' }, { v: 'bank', l: 'Bank transfer' }];

export default function NewOfflineOrder() {
  const router = useRouter();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Product[]>([]);
  const [searching, setSearching] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [mode, setMode] = useState<Mode>('handover');
  const [line1, setLine1] = useState('');
  const [landmark, setLandmark] = useState('');
  const [pincode, setPincode] = useState('');
  const [fee, setFee] = useState('0');
  const [partner, setPartner] = useState<'rapido' | 'delhivery'>('rapido');
  const [paid, setPaid] = useState(true);
  const [payMode, setPayMode] = useState('upi');
  const [rxChecked, setRxChecked] = useState(false);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setFound([]); return; }
    const my = ++seq.current;
    setSearching(true);
    const timer = setTimeout(() => {
      shopFn<{ products: Product[] }>('ops_products', { q: t })
        .then((r) => { if (my === seq.current) setFound(r.products); })
        .catch((e) => toast(e.message, 'error'))
        .finally(() => { if (my === seq.current) setSearching(false); });
    }, 300);
    return () => clearTimeout(timer);
  }, [q]);

  const add = (p: Product) => {
    setLines((ls) => ls.some((l) => l.handle === p.handle) ? ls.map((l) => l.handle === p.handle ? { ...l, qty: l.qty + 1 } : l) : [...ls, { ...p, qty: 1, unit: String(p.price) }]);
    setQ(''); setFound([]);
  };
  const setLine = (h: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.handle === h ? { ...l, ...patch } : l)));
  const remove = (h: string) => setLines((ls) => ls.filter((l) => l.handle !== h));

  const unitOf = (l: Line) => Number(l.unit);
  const subtotal = useMemo(() => Math.round(lines.reduce((t, l) => t + (Number.isFinite(unitOf(l)) ? unitOf(l) : 0) * l.qty, 0) * 100) / 100, [lines]);
  const deliveryFee = mode === 'delivery' ? Math.max(0, Number(fee) || 0) : 0;
  const total = Math.round((subtotal + deliveryFee) * 100) / 100;
  const needsRx = lines.some((l) => l.rx);
  const phone10 = phone.replace(/\D/g, '').slice(-10);

  const problems: string[] = [];
  if (!lines.length) problems.push('Add at least one product');
  if (lines.some((l) => !(unitOf(l) >= 0) || l.unit.trim() === '')) problems.push('Check the prices');
  if (name.trim().length < 2) problems.push('Customer name');
  if (!/^[6-9]\d{9}$/.test(phone10)) problems.push('10-digit mobile number');
  if (mode === 'delivery' && (line1.trim().length < 8 || !/^56\d{4}$/.test(pincode))) problems.push('Delivery address and pincode');
  if (needsRx && !rxChecked) problems.push('Tick “Prescription checked”');

  const submit = async () => {
    if (problems.length) { toast(`Missing: ${problems.join(', ')}`, 'error'); return; }
    setSaving(true);
    try {
      const r = await shopFn<{ order_number: number; total: number }>('ops_offline_order', {
        name: name.trim(), phone: phone10, email: email.trim(), fulfilment: mode, paid, pay_mode: paid ? payMode : null,
        items: lines.map((l) => ({ handle: l.handle, qty: l.qty, price: unitOf(l) })),
        delivery_fee: deliveryFee, courier: mode === 'delivery' ? partner : null, address: mode === 'delivery' ? { line1, landmark, pincode } : null, rx_checked: rxChecked, note,
      });
      toast(`Order #${r.order_number} created · ${inr(r.total)}`, 'success');
      router.replace('/ops/shop');
    } catch (e) { toast((e as Error).message, 'error'); } finally { setSaving(false); }
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pb-28 pt-4">
      <Link href="/ops/shop" className="inline-flex min-h-[44px] items-center text-[15px] font-bold text-plum">← Shop orders</Link>
      <h1 className="mt-1 text-[22px] font-bold text-ink">New offline order</h1>
      <p className="text-[13px] text-muted">For counter or phone sales. The customer gets their invoice on WhatsApp, and the order joins the weekly Books summary.</p>

      {/* 1 · Products */}
      <h2 className="mt-5 text-[15px] font-bold text-ink">1 · Products</h2>
      <div className="relative mt-2">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product name" aria-label="Search products"
          className="min-h-[48px] w-full rounded-input border border-line bg-surface-alt px-4 text-[15px] outline-none focus:border-plum" />
        {(found.length > 0 || (searching && q.trim().length >= 2)) && (
          <ul className="absolute z-20 mt-1 max-h-[320px] w-full overflow-auto rounded-[12px] border border-line bg-white shadow-lg">
            {searching && !found.length && <li className="px-4 py-3 text-[13px] text-muted">Searching…</li>}
            {found.map((p) => (
              <li key={p.handle}>
                <button type="button" onClick={() => add(p)} className="flex w-full items-start justify-between gap-3 px-4 py-3 text-left hover:bg-surface-alt">
                  <span className="min-w-0 text-[14px] text-ink">{p.title}
                    <span className="block text-[12px] text-muted">{p.category}{p.pack_size ? ` · ${p.pack_size}` : ''}{p.rx ? ' · Rx' : ''}{!p.in_stock ? ' · marked out of stock online' : ''}</span>
                  </span>
                  <span className="shrink-0 text-[14px] font-bold text-ink">{inr(p.price)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {lines.length > 0 && (
        <div className="mt-3 space-y-2">
          {lines.map((l) => (
            <div key={l.handle} className="rounded-[12px] border border-line bg-white p-3">
              <div className="flex items-start justify-between gap-2">
                <p className="text-[14px] font-semibold text-ink">{l.title}{l.rx && <span className="ml-1 rounded-full bg-danger/10 px-2 text-[11px] font-bold text-danger">Rx</span>}</p>
                <button type="button" onClick={() => remove(l.handle)} className="min-h-[44px] rounded-full border-[1.5px] border-danger px-4 text-[14px] font-bold text-danger" aria-label={`Remove ${l.title}`}>Remove</button>
              </div>
              <div className="mt-2 flex items-center gap-3">
                <div className="flex items-center rounded-full border border-line">
                  <button type="button" onClick={() => setLine(l.handle, { qty: Math.max(1, l.qty - 1) })} className="h-12 w-12 text-[22px] font-bold text-plum" aria-label="Less">−</button>
                  <span className="w-8 text-center text-[15px] font-bold">{l.qty}</span>
                  <button type="button" onClick={() => setLine(l.handle, { qty: Math.min(200, l.qty + 1) })} className="h-12 w-12 text-[22px] font-bold text-plum" aria-label="More">+</button>
                </div>
                <label className="flex items-center gap-1 text-[13px] text-muted">₹
                  <input value={l.unit} onChange={(e) => setLine(l.handle, { unit: e.target.value.replace(/[^\d.]/g, '') })} inputMode="decimal" aria-label="Price each"
                    className="h-10 w-24 rounded-input border border-line bg-surface-alt px-2 text-[15px] text-ink outline-none focus:border-plum" /> each
                </label>
                <span className="ml-auto text-[15px] font-bold text-ink">{inr((Number(l.unit) || 0) * l.qty)}</span>
              </div>
              {Number(l.unit) !== l.price && <p className="mt-1 text-[12px] text-muted">Shop price {inr(l.price)}</p>}
            </div>
          ))}
        </div>
      )}

      {/* 2 · Customer */}
      <h2 className="mt-6 text-[15px] font-bold text-ink">2 · Customer</h2>
      <div className="mt-2">
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <Field label="Mobile (WhatsApp, for the invoice)" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="98xxxxxxxx" />
        <Field label="Email (optional)" value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" />
      </div>

      {/* 3 · Handover */}
      <h2 className="mt-4 text-[15px] font-bold text-ink">3 · How they get it</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        <SelectChip label="Handed over now" selected={mode === 'handover'} onClick={() => setMode('handover')} />
        <SelectChip label="Store pickup later" selected={mode === 'pickup'} onClick={() => setMode('pickup')} />
        <SelectChip label="Delivery" selected={mode === 'delivery'} onClick={() => setMode('delivery')} />
      </div>
      <p className="mt-2 text-[12px] text-muted">{mode === 'handover' ? 'Closed straight away. No logistics alerts.' : mode === 'pickup' ? 'Shows in Shop orders → To do until it is collected.' : 'Goes to the logistics team like a website order.'}</p>
      {mode === 'delivery' && (
        <div className="mt-3">
          <Field label="Address" value={line1} onChange={(e) => setLine1(e.target.value)} />
          <Field label="Landmark (optional)" value={landmark} onChange={(e) => setLandmark(e.target.value)} />
          <Field label="Pincode" value={pincode} onChange={(e) => setPincode(e.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" />
          <Field label="Delivery charge (₹)" value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ''))} inputMode="decimal" />
          <p className="mb-2 text-[13px] font-medium text-muted">Deliver by</p>
          <div className="flex flex-wrap gap-2">
            <SelectChip label="Rapido (we book it)" selected={partner === 'rapido'} onClick={() => setPartner('rapido')} />
            <SelectChip label="Delhivery courier" selected={partner === 'delhivery'} onClick={() => setPartner('delhivery')} />
          </div>
          <p className="mt-2 text-[12px] text-muted">{partner === 'rapido' ? 'Mark it “Sent via Rapido” when the rider leaves, then “Delivered”. Payment can be collected after delivery.' : 'Delhivery books the courier and label when packed. It ships paid orders only.'}</p>
        </div>
      )}

      {/* 4 · Payment */}
      <h2 className="mt-4 text-[15px] font-bold text-ink">4 · Payment</h2>
      <div className="mt-2 flex flex-wrap gap-2">
        <SelectChip label="Paid" selected={paid} onClick={() => setPaid(true)} />
        <SelectChip label="Not paid yet" selected={!paid} onClick={() => setPaid(false)} />
      </div>
      {paid ? (
        <div className="mt-2 flex flex-wrap gap-2">
          {PAY.map((p) => <SelectChip key={p.v} label={p.l} selected={payMode === p.v} onClick={() => setPayMode(p.v)} />)}
        </div>
      ) : <p className="mt-2 text-[12px] text-muted">It shows in Shop orders → To do as “Not paid”, and logistics can still pack and deliver it (by Rapido). Tap “Mark paid” when the money comes in, even after delivery; the invoice goes out then.</p>}

      {needsRx && (
        <label className="mt-4 flex items-start gap-3 rounded-[12px] border border-danger/40 bg-danger/5 p-3 text-[14px] text-ink">
          <input type="checkbox" checked={rxChecked} onChange={(e) => setRxChecked(e.target.checked)} className="mt-1 h-5 w-5 accent-[#6B1A47]" />
          <span>Prescription checked: I have seen a valid vet prescription for the Rx item(s).</span>
        </label>
      )}

      <Field label="Note (optional, staff only)" value={note} onChange={(e) => setNote(e.target.value)} className="mt-4" />

      {/* Sticky total + create */}
      <div className="fixed inset-x-0 z-30 border-t border-line bg-white px-4 py-3" style={{ bottom: OPS_NAV_OFFSET }}>
        <div className="mx-auto flex max-w-2xl items-center gap-3">
          <div className="min-w-0">
            <p className="text-[18px] font-bold text-ink">{inr(total)}</p>
            <p className="truncate text-[12px] text-muted">{lines.reduce((t, l) => t + l.qty, 0)} items{deliveryFee ? ` · incl. delivery ${inr(deliveryFee)}` : ''}</p>
          </div>
          <button type="button" onClick={submit} disabled={saving}
            className="ml-auto min-h-[50px] rounded-full bg-plum px-6 text-[15px] font-bold text-white disabled:opacity-60">
            {saving ? 'Creating…' : 'Create order'}
          </button>
        </div>
      </div>
    </div>
  );
}
