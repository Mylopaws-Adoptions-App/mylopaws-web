'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Sheet, LoadingState } from '@/components/design';
import { toast } from '@/lib/toast';
import { inr, shopFn } from '@/lib/shop';

// Ops · Books summary. One Shy Zoho Books invoice to the customer "Mylopaws" per week (Mon–Sun, IST),
// covering every paid shop order of that week from all channels. Lines are grouped by product and price,
// matched to the Books item by SKU. Download the CSV, import it in Zoho Books, then mark the week invoiced.

type Line = { handle: string; title: string; rate: number; qty: number; amount: number; books_sku: string | null; books_item_name: string | null; hsn: string | null; gst_rate: number | null; digital: boolean; category: string | null };
type Ord = { id: string; order_number: number; paid_at: string; channel: string | null; customer_name: string | null; total: number; delivery_fee: number };
type Week = {
  week_start: string; lines: Line[]; orders: Ord[]; goods_total: number; delivery_total: number; orders_total: number;
  invoiced: { books_ref: string; invoiced_at: string; invoiced_by: string | null; total: number } | null; changed_after_invoice: boolean;
};
type WeekRow = { week_start: string; orders: number; total: number; invoiced: { books_ref: string; invoiced_at: string; total: number } | null };

const CUSTOMER = 'Mylopaws';
const addDays = (ymd: string, n: number) => { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const short = (ymd: string) => new Date(ymd + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const range = (ws: string) => `${short(ws)} – ${short(addDays(ws, 6))}`;
const todayIST = () => new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
const csvCell = (v: unknown) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** Free e-books (₹0, digital) are not stock and are left off the Books invoice. */
const billable = (l: Line) => !(l.digital && Number(l.amount) === 0);

export default function BooksSummary() {
  const [weeks, setWeeks] = useState<WeekRow[] | null>(null);
  const [sel, setSel] = useState<string>('');
  const [wk, setWk] = useState<Week | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [withDelivery, setWithDelivery] = useState(true);
  const [showOrders, setShowOrders] = useState(false);
  const [skuFor, setSkuFor] = useState<Line | null>(null);
  const [sku, setSku] = useState('');
  const [itemName, setItemName] = useState('');
  const [lockOpen, setLockOpen] = useState(false);
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);

  const loadWeeks = useCallback(() => {
    shopFn<{ weeks: WeekRow[] }>('ops_books_weeks', { weeks: 12 }).then((r) => {
      setWeeks(r.weeks);
      // default: the latest finished week (last Monday–Sunday)
      setSel((s) => s || (r.weeks[1]?.week_start ?? r.weeks[0]?.week_start ?? ''));
    }).catch((e) => setErr(e.message));
  }, []);
  const loadWeek = useCallback((w: string) => {
    if (!w) return;
    setLoading(true);
    shopFn<Week>('ops_books_week', { week_start: w }).then((r) => { setWk(r); setErr(''); }).catch((e) => setErr(e.message)).finally(() => setLoading(false));
  }, []);
  useEffect(() => { loadWeeks(); }, [loadWeeks]);
  useEffect(() => { loadWeek(sel); }, [sel, loadWeek]);

  const lines = (wk?.lines ?? []).filter(billable);
  const unmatched = lines.filter((l) => !l.books_sku);
  const weekOver = !!sel && addDays(sel, 7) <= todayIST();
  const csvTotal = Math.round(((wk?.goods_total ?? 0) - (wk?.lines ?? []).filter((l) => !billable(l)).reduce((t, l) => t + Number(l.amount), 0) + (withDelivery ? wk?.delivery_total ?? 0 : 0)) * 100) / 100;

  const downloadCsv = () => {
    if (!wk) return;
    const date = addDays(wk.week_start, 6);
    const refNo = `MYL-W${wk.week_start}`;
    const nums = wk.orders.map((o) => `#${o.order_number}`).join(' ');
    const head = ['Invoice Date', 'Reference Number', 'Invoice Status', 'Customer Name', 'Item Name', 'SKU', 'Item Desc', 'Quantity', 'Item Price', 'Is Inclusive Tax', 'HSN/SAC', 'Notes'];
    const rows = lines.map((l) => [date, refNo, 'Draft', CUSTOMER, l.books_item_name || l.title, l.books_sku ?? '', l.books_item_name ? l.title : '', l.qty, l.rate.toFixed(2), 'true', l.hsn ?? '', '']);
    if (withDelivery && wk.delivery_total > 0) rows.push([date, refNo, 'Draft', CUSTOMER, 'Delivery charges', '', 'Mylopaws shop delivery', 1, wk.delivery_total.toFixed(2), 'true', '996812', '']);
    if (rows.length) rows[0][11] = `Mylopaws B2C sales ${range(wk.week_start)} (${wk.orders.length} orders: ${nums})`;
    const csv = [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\n');
    const url = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = `mylopaws-books-${wk.week_start}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const saveSku = async () => {
    if (!skuFor) return;
    setBusy(true);
    try {
      await shopFn('ops_books_sku', { handle: skuFor.handle, sku: sku.trim(), item_name: itemName.trim() });
      toast('Books item saved for this product', 'success'); setSkuFor(null); loadWeek(sel);
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const lock = async () => {
    setBusy(true);
    try {
      await shopFn('ops_books_lock', { week_start: sel, books_ref: ref.trim() });
      toast('Week marked as invoiced', 'success'); setLockOpen(false); loadWeek(sel); loadWeeks();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const unlock = async () => {
    if (!confirm('Undo "invoiced" for this week? Do this only if the Books invoice was deleted or needs redoing.')) return;
    setBusy(true);
    try { await shopFn('ops_books_unlock', { week_start: sel }); loadWeek(sel); loadWeeks(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto max-w-2xl px-4 pb-6 pt-4">
      <Link href="/ops/shop" className="inline-flex min-h-[44px] items-center text-[15px] font-bold text-plum">← Shop orders</Link>
      <h1 className="mt-1 text-[22px] font-bold text-ink">Books summary</h1>
      <p className="text-[13px] text-muted">One weekly invoice to “{CUSTOMER}” in Shy Zoho Books, for every paid order of the week (website, app, WhatsApp, offline).</p>

      {/* Week picker */}
      <div className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1">
        {!weeks ? <LoadingState label="Loading weeks…" /> : weeks.map((w) => (
          <button key={w.week_start} type="button" onClick={() => setSel(w.week_start)}
            className={`shrink-0 min-h-[56px] rounded-[12px] border-[1.5px] px-4 py-2.5 text-left ${sel === w.week_start ? 'border-plum bg-plum-soft' : 'border-line bg-white'}`}>
            <span className="block text-[13px] font-bold text-ink">{range(w.week_start)}</span>
            <span className="block text-[12px] text-muted">{w.orders} orders · {inr(w.total)}</span>
            <span className={`mt-0.5 block text-[11px] font-bold ${w.invoiced ? 'text-success' : w.orders ? 'text-amber-600' : 'text-muted'}`}>
              {w.invoiced ? `✓ ${w.invoiced.books_ref}` : w.orders ? (addDays(w.week_start, 7) <= todayIST() ? 'To invoice' : 'Week running') : '—'}
            </span>
          </button>
        ))}
      </div>

      {err ? <p className="mt-6 text-center text-[14px] text-danger">{err}</p>
        : loading || !wk ? <LoadingState label="Loading week…" />
        : !wk.orders.length ? <p className="py-14 text-center text-[14px] text-muted">No paid orders in {range(wk.week_start)}.</p>
        : (
          <div className="mt-4">
            {wk.invoiced && (
              <div className={`rounded-[12px] p-3 text-[13px] ${wk.changed_after_invoice ? 'bg-danger/10 text-danger' : 'bg-success/10 text-success'}`}>
                <p className="font-bold">{wk.changed_after_invoice ? '⚠ Orders changed after this week was invoiced' : '✓ Invoiced in Books'}: {wk.invoiced.books_ref}</p>
                <p className="mt-0.5 text-body">
                  {new Date(wk.invoiced.invoiced_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}{wk.invoiced.invoiced_by ? ` by ${wk.invoiced.invoiced_by}` : ''} · {inr(wk.invoiced.total)}
                  {wk.changed_after_invoice ? ` → now ${inr(wk.orders_total)}. Fix the Books invoice (or add a credit note), then mark invoiced again.` : ''}
                </p>
                <button type="button" onClick={unlock} disabled={busy} className="mt-2 min-h-[44px] rounded-full border-[1.5px] border-plum px-4 text-[14px] font-bold text-plum">Undo invoiced</button>
              </div>
            )}
            {!weekOver && <p className="mt-2 rounded-[12px] bg-amber-50 p-3 text-[13px] text-amber-700">This week is still running. Invoice it after Sunday.</p>}

            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-[12px] bg-surface-alt p-2"><p className="text-[12px] text-muted">Orders</p><p className="text-[17px] font-bold text-ink">{wk.orders.length}</p></div>
              <div className="rounded-[12px] bg-surface-alt p-2"><p className="text-[12px] text-muted">Products</p><p className="text-[17px] font-bold text-ink">{inr(wk.goods_total)}</p></div>
              <div className="rounded-[12px] bg-surface-alt p-2"><p className="text-[12px] text-muted">Delivery</p><p className="text-[17px] font-bold text-ink">{inr(wk.delivery_total)}</p></div>
            </div>

            {unmatched.length > 0 && (
              <p className="mt-3 rounded-[12px] border border-amber-400 bg-amber-50 p-3 text-[13px] text-amber-800">
                {unmatched.length} product{unmatched.length > 1 ? 's have' : ' has'} no Books SKU yet. Tap <b>Set SKU</b> once per product; it is remembered for every week after.
              </p>
            )}

            <h2 className="mt-4 text-[15px] font-bold text-ink">Invoice lines</h2>
            <ul className="mt-2 divide-y divide-line rounded-[12px] border border-line bg-white">
              {lines.map((l) => (
                <li key={`${l.handle}-${l.rate}`} className="p-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-[14px] text-ink">{l.books_item_name || l.title}</p>
                    <p className="shrink-0 text-[14px] font-bold text-ink">{inr(l.amount)}</p>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-3 text-[12px]">
                    <span className="text-muted">{l.qty} × {inr(l.rate)}</span>
                    <button type="button" onClick={() => { setSkuFor(l); setSku(l.books_sku ?? ''); setItemName(l.books_item_name ?? ''); }}
                      className={`min-h-[44px] rounded-full border-[1.5px] px-4 text-[14px] font-bold ${l.books_sku ? 'border-success text-success' : 'border-amber-500 text-amber-700'}`}>
                      {l.books_sku ? `SKU ${l.books_sku} ✎` : 'Set SKU'}
                    </button>
                  </div>
                </li>
              ))}
              {wk.delivery_total > 0 && (
                <li className="flex items-center justify-between gap-3 p-3">
                  <label className="flex items-center gap-2 text-[14px] text-ink">
                    <input type="checkbox" checked={withDelivery} onChange={(e) => setWithDelivery(e.target.checked)} className="h-5 w-5 accent-[#6B1A47]" />
                    Delivery charges (SAC 996812)
                  </label>
                  <span className="text-[14px] font-bold text-ink">{inr(wk.delivery_total)}</span>
                </li>
              )}
            </ul>
            <p className="mt-2 text-right text-[14px] font-bold text-ink">Invoice total {inr(csvTotal)}</p>
            {(wk.lines ?? []).some((l) => !billable(l)) && <p className="text-right text-[12px] text-muted">Free e-books are left out (not stock).</p>}

            <div className="mt-4 space-y-2">
              <button type="button" onClick={downloadCsv}
                className="flex min-h-[50px] w-full items-center justify-center rounded-full bg-plum text-[15px] font-bold text-white">
                Download CSV for Zoho Books
              </button>
              {!wk.invoiced && (
                <button type="button" onClick={() => { setRef(''); setLockOpen(true); }} disabled={!weekOver}
                  className="flex min-h-[48px] w-full items-center justify-center rounded-full border-[1.5px] border-plum text-[15px] font-bold text-plum disabled:opacity-40">
                  Mark week as invoiced
                </button>
              )}
              <p className="text-[12px] leading-[1.5] text-muted">
                In Zoho Books: Sales → Invoices → ⋯ → Import Invoices → upload the CSV. Match the fields and choose to use the item&apos;s tax (GST comes from your Books items).
                Check the total is {inr(csvTotal)}, then mark the week as invoiced here.
              </p>
            </div>

            <button type="button" onClick={() => setShowOrders((v) => !v)} className="mt-5 flex min-h-[48px] w-full items-center justify-center rounded-full border-[1.5px] border-line text-[15px] font-bold text-plum">
              {showOrders ? 'Hide' : 'Show'} the {wk.orders.length} orders
            </button>
            {showOrders && (
              <ul className="mt-2 divide-y divide-line rounded-[12px] border border-line bg-white text-[13px]">
                {wk.orders.map((o) => (
                  <li key={o.id} className="flex items-center justify-between gap-3 p-3">
                    <span className="min-w-0 text-body">#{o.order_number} · {o.customer_name || 'Customer'} <span className="text-muted">· {o.channel ?? 'web'} · {new Date(o.paid_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span></span>
                    <span className="shrink-0 font-semibold text-ink">{inr(o.total)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

      <Sheet open={!!skuFor} onClose={() => setSkuFor(null)} title="Books item for this product">
        {skuFor && (
          <form className="pb-2" onSubmit={(e) => { e.preventDefault(); saveSku(); }}>
            <p className="mb-3 text-[13px] text-muted">{skuFor.title}</p>
            <label className="mb-1.5 block text-[13px] font-medium text-muted">SKU in Shy Zoho Books</label>
            <input value={sku} onChange={(e) => setSku(e.target.value)} autoFocus aria-label="SKU"
              className="min-h-[48px] w-full rounded-input border border-line bg-surface-alt px-4 text-[15px] outline-none focus:border-plum" />
            <label className="mb-1.5 mt-3 block text-[13px] font-medium text-muted">Item name in Books (optional, if it differs)</label>
            <input value={itemName} onChange={(e) => setItemName(e.target.value)} aria-label="Books item name"
              className="min-h-[48px] w-full rounded-input border border-line bg-surface-alt px-4 text-[15px] outline-none focus:border-plum" />
            <button type="submit" disabled={busy} className="mt-4 min-h-[50px] w-full rounded-full bg-plum text-[15px] font-bold text-white disabled:opacity-60">Save</button>
          </form>
        )}
      </Sheet>

      <Sheet open={lockOpen} onClose={() => setLockOpen(false)} title={`Invoiced · ${sel ? range(sel) : ''}`}>
        <form className="pb-2" onSubmit={(e) => { e.preventDefault(); lock(); }}>
          <p className="mb-2 text-[13px] text-muted">Enter the invoice number Zoho Books gave this week&apos;s invoice. The week is then locked, and you&apos;ll be warned if any of its orders change later.</p>
          <input value={ref} onChange={(e) => setRef(e.target.value)} autoFocus placeholder="e.g. INV-000245" aria-label="Books invoice number"
            className="min-h-[48px] w-full rounded-input border border-line bg-surface-alt px-4 text-[15px] outline-none focus:border-plum" />
          <button type="submit" disabled={busy || ref.trim().length < 2} className="mt-3 min-h-[50px] w-full rounded-full bg-plum text-[15px] font-bold text-white disabled:opacity-60">Mark invoiced</button>
        </form>
      </Sheet>
    </div>
  );
}
