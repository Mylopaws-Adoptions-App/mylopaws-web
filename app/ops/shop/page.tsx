'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useStaff } from '@/components/OpsContext';
import { supabase, fnUrl } from '@/lib/supabase';
import { Segmented, Sheet, LoadingState } from '@/components/design';
import { toast } from '@/lib/toast';
import { inr, shopFn } from '@/lib/shop';

// Ops · Shop orders. Every shop order (app, WhatsApp, Instagram, website) in one place.
// Delivery orders ship by Delhivery: "Packed" books the shipment and makes the label when the Delhivery API is live;
// until then staff ship from the Delhivery One app and enter the AWB here ("Shipped via Delhivery").
// Status buttons run the same commands the logistics team sends on WhatsApp, so the customer
// is messaged exactly as before. Layout follows the ops-design skill: To do / Done, job cards with
// a Call | Navigate split bar, payment badge first, one primary action per card.

type Item = { title: string; qty: number; line_total?: number; digital?: boolean; kit?: boolean; size?: string | null; components?: { label: string; qty: number }[] };
type Order = {
  id: string; order_number: number; created_at: string; paid_at: string | null; customer_name: string | null; customer_phone: string | null;
  items: Item[]; total: number; delivery_fee: number; status: string; payment_status: string; delivery_status: string | null;
  fulfilment: string | null; shipping_address: Record<string, string> | null; pincode: string | null; channel: string | null;
  promised_date: string | null; tracking_url: string | null; rx_status: string | null; prescription_id: string | null;
  logistics_acked_at: string | null; logistics_issue: string | null;
  courier: string | null; awb: string | null; courier_status: string | null; courier_error: string | null; label_path: string | null; weight_g: number | null;
};
type Courier = { on: boolean; live: boolean; default_weight_g: number };

const CHANNEL: Record<string, string> = { app: 'App', whatsapp: 'WhatsApp', instagram: 'Instagram', chat: 'Chat', web: 'Website', offline: 'Offline' };
/** Abandoned checkout: a website/app order whose payment never completed. */
const abandoned = (o: Order) => o.payment_status !== 'paid' && o.channel !== 'offline' && !['cancelled', 'cancel_requested', 'completed', 'test'].includes(o.status);
async function payFn<T = any>(action: string, body: object = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(fnUrl('shop-payments'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    body: JSON.stringify({ action, ...body }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
  return j as T;
}
type PickupInfo = { last_pickup_date: string | null; last_pickup_time: string | null; location: string | null; live: boolean; waiting: { order_number: number; customer_name: string | null; awb: string; label: boolean }[] };
async function courierFn<T = any>(action: string, body: object = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(fnUrl('ops-courier'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    body: JSON.stringify({ action, ...body }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
  return j as T;
}
/** Next pickup days: today (before 4 pm), then the following working days (Delhivery doesn't collect on Sundays). */
function pickupDays(): { ymd: string; label: string }[] {
  const out: { ymd: string; label: string }[] = [];
  const now = new Date(Date.now() + 5.5 * 3600000);
  for (let i = 0; out.length < 3 && i < 6; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + i));
    if (d.getUTCDay() === 0) continue;
    if (i === 0 && now.getUTCHours() >= 16) continue;
    const ymd = d.toISOString().slice(0, 10);
    out.push({ ymd, label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) });
  }
  return out;
}
const SLOTS = [{ v: '11:00', l: '11 am' }, { v: '13:00', l: '1 pm' }, { v: '15:00', l: '3 pm' }, { v: '17:00', l: '5 pm' }];
const prettyPickup = (d: string | null, t: string | null) => d ? `${new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}${t ? `, ${SLOTS.find((x) => t.startsWith(x.v))?.l ?? t.slice(0, 5)}` : ''}` : '';
const PAY_MODES = [{ v: 'upi', l: 'UPI' }, { v: 'cash', l: 'Cash' }, { v: 'card', l: 'Card' }, { v: 'bank', l: 'Bank transfer' }];
const isPickup = (o: Order) => o.fulfilment === 'pickup';
/** Offline (counter/phone) order still to be paid: it stays in To do, since the team has to collect the money. */
const offlineDue = (o: Order) => o.channel === 'offline' && o.payment_status === 'pending';
const cancelled = (o: Order) => o.delivery_status === 'cancelled' || ['cancelled', 'cancel_requested'].includes(o.status);
/** Finished: delivered/cancelled, except an offline order delivered before payment, which stays open until it is paid. */
const closed = (o: Order) => cancelled(o) || ((o.delivery_status === 'delivered' || o.status === 'completed') && !offlineDue(o));
const delivered = (o: Order) => o.delivery_status === 'delivered';
const isRapido = (o: Order) => o.courier === 'rapido';
const addressOf = (o: Order) => {
  const a = o.shipping_address ?? {};
  return [a.line1 ?? a.address, a.line2, a.landmark, a.city, a.pincode ?? o.pincode].filter(Boolean).join(', ');
};
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const trackUrl = (awb: string) => `https://www.delhivery.com/track-v2/package/${awb}`;
const day = (ymd: string) => new Date(ymd + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** The single next step for an open order (paid, or offline pay-later). */
function next(o: Order, c: Courier | null): { cmd: string; label: string } | null {
  if ((o.payment_status !== 'paid' && !offlineDue(o)) || closed(o) || delivered(o)) return null;
  if (o.rx_status === 'received') return null; // prescription decision comes first
  if (o.rx_status === 'rejected') return null;
  const ds = o.delivery_status ?? 'processing';
  const rapido = isRapido(o);
  // Delhivery API books + labels on "packed"; it ships paid orders only
  const auto = !!(c?.on && c.live) && !rapido && o.payment_status === 'paid';
  if (!o.logistics_acked_at && ds === 'processing') return { cmd: 'ok', label: 'Accept order' };
  if (ds === 'processing') return { cmd: 'packed', label: isPickup(o) ? 'Packed · tell customer to collect' : auto ? 'Packed · book Delhivery + label' : 'Mark packed' };
  if (isPickup(o)) return { cmd: 'delivered', label: 'Mark collected' };
  if (rapido) return ds === 'packed' ? { cmd: 'out', label: 'Sent via Rapido' } : { cmd: 'delivered', label: 'Mark delivered' };
  if (ds === 'packed') {
    if (o.payment_status !== 'paid') return null; // Delhivery needs payment first: Mark paid, or switch to Rapido
    return auto ? { cmd: 'packed', label: 'Book Delhivery + label' } : { cmd: '__shipped', label: 'Shipped via Delhivery' };
  }
  return { cmd: 'delivered', label: 'Mark delivered' };
}

export default function ShopOrders() {
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [tab, setTab] = useState<'todo' | 'unpaid' | 'done'>('todo');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [rx, setRx] = useState<{ o: Order; files: { url: string; type: string }[] } | null>(null);
  const [form, setForm] = useState<{ o: Order; kind: 'cancel' | 'issue' | 'eta' | 'rxbad' | 'shipped' | 'weight' } | null>(null);
  const [courier, setCourier] = useState<Courier | null>(null);
  const [pickup, setPickup] = useState<PickupInfo | null>(null);
  const [pickupOpen, setPickupOpen] = useState(false);
  const [pDay, setPDay] = useState('');
  const [pSlot, setPSlot] = useState('15:00');
  const [pBusy, setPBusy] = useState(false);
  const [notice, setNotice] = useState<{ o: Order; text: string } | null>(null);
  const [formText, setFormText] = useState('');
  const [err, setErr] = useState('');
  const [payFor, setPayFor] = useState<Order | null>(null);
  const [nudges, setNudges] = useState<Record<string, { nudged_at: string | null; link: string | null }>>({});
  const { me } = useStaff();
  const isAdmin = me?.role === 'admin';

  const load = useCallback(() => {
    shopFn<{ orders: Order[]; courier?: Courier }>('ops_list', { days: 45 }).then((r) => { setOrders(r.orders); setCourier(r.courier ?? null); setErr(''); }).catch((e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  const run = async (o: Order, command: string) => {
    if (command === '__shipped') { setForm({ o, kind: 'shipped' }); setFormText(''); return; }
    setBusy(o.id);
    try {
      const r = await shopFn<{ reply: string }>('ops_command', { order_number: o.order_number, command });
      // Delhivery replies carry steps (label link, pickup date, fallback); show them in full
      if (!isPickup(o) && (command === 'packed' || command === 'label') && /delhivery/i.test(r.reply)) setNotice({ o, text: r.reply });
      else toast(r.reply.split('\n')[0].slice(0, 140), 'success');
      load();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const printLabel = async (o: Order) => {
    const w = window.open('', '_blank'); // open now so the browser doesn't block it after the wait
    setBusy(o.id);
    try {
      const r = await shopFn<{ url: string }>('ops_label', { order_id: o.id });
      if (w) w.location.href = r.url; else window.location.href = r.url;
    } catch (e) { w?.close(); toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const saveWeight = async (o: Order, grams: number) => {
    setBusy(o.id);
    try { await shopFn('ops_weight', { order_id: o.id, weight_g: grams }); toast(`Weight saved: ${grams} g`, 'success'); load(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  useEffect(() => {
    if (!isAdmin) return;
    const ids = (orders ?? []).filter(abandoned).map((o) => o.id);
    if (!ids.length) return;
    payFn<{ status: Record<string, { nudged_at: string | null; link: string | null }> }>('nudge_status', { ids }).then((r) => setNudges(r.status)).catch(() => {});
  }, [orders, isAdmin]);
  const loadPickup = useCallback(() => { courierFn<PickupInfo>('pickup_status').then(setPickup).catch(() => {}); }, []);
  useEffect(() => { if (courier?.on) loadPickup(); }, [courier?.on, orders, loadPickup]);
  const bookPickup = async () => {
    if (!pDay) { toast('Pick a day', 'error'); return; }
    setPBusy(true);
    try {
      const r = await courierFn<{ date: string; time: string; note: string | null; parcels: number }>('pickup_book', { date: pDay, time: pSlot });
      toast(r.note === 'dry_run' ? 'Delhivery is in test mode: pickup not really booked' : `Delhivery pickup booked: ${prettyPickup(r.date, r.time)}${r.note ? ` (${r.note})` : ''}`, r.note === 'dry_run' ? 'info' : 'success');
      setPickupOpen(false); loadPickup();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setPBusy(false); }
  };
  const sendReminder = async (o: Order) => {
    if (!confirm(`Send ${o.customer_name || 'the customer'} a WhatsApp reminder with a payment link for order #${o.order_number} (${inr(o.total)})?`)) return;
    setBusy(o.id);
    try {
      const r = await payFn<{ link: string }>('nudge', { order_id: o.id });
      toast(`Reminder sent to ${o.customer_name || 'customer'} on WhatsApp`, 'success');
      setNudges((n) => ({ ...n, [o.id]: { nudged_at: new Date().toISOString(), link: r.link } }));
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const markPaid = async (o: Order, payMode: string) => {
    setBusy(o.id); setPayFor(null);
    try { await shopFn('ops_mark_paid', { order_id: o.id, pay_mode: payMode }); toast(`#${o.order_number} marked paid · invoice goes out on WhatsApp`, 'success'); load(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const openRx = async (o: Order) => {
    setBusy(o.id);
    try { const r = await shopFn<{ files: { url: string; type: string }[] }>('ops_rx', { order_id: o.id }); setRx({ o, files: r.files }); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };

  const groups = useMemo(() => {
    const list = (orders ?? []).filter((o) => {
      const t = q.trim().toLowerCase();
      return !t || String(o.order_number).includes(t) || (o.customer_name ?? '').toLowerCase().includes(t) || (o.customer_phone ?? '').includes(t);
    });
    return {
      todo: list.filter((o) => (o.payment_status === 'paid' || offlineDue(o)) && !closed(o)).sort((a, b) => a.order_number - b.order_number),
      unpaid: list.filter((o) => o.payment_status !== 'paid' && !offlineDue(o) && !closed(o)),
      done: list.filter((o) => closed(o)),
    };
  }, [orders, q]);

  const shown = groups[tab];
  const todoValue = groups.todo.reduce((t, o) => t + Number(o.total), 0);

  return (
    <div className="mx-auto max-w-2xl px-4 pb-6 pt-4">
      <div className="flex items-baseline justify-between">
        <h1 className="text-[22px] font-bold text-ink">Shop orders</h1>
        <button type="button" onClick={load} className="min-h-[44px] rounded-full border-[1.5px] border-line px-4 text-[14px] font-bold text-plum">↻ Refresh</button>
      </div>
      <p className="text-[13px] text-muted">{groups.todo.length} to fulfil · {inr(todoValue)} · all channels</p>
      {isAdmin && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Link href="/ops/shop/new" className="flex min-h-[52px] items-center justify-center rounded-full bg-plum text-[15px] font-bold text-white">+ Offline order</Link>
          <Link href="/ops/shop/books" className="flex min-h-[52px] items-center justify-center rounded-full border-[1.5px] border-plum text-[15px] font-bold text-plum">Books summary</Link>
        </div>
      )}
      <p className="mt-1 text-[12px] font-semibold text-plum">
        {courier?.on && courier.live ? 'Delhivery: live · “Packed” books the courier and makes the label'
          : 'Delhivery: ship from the Delhivery One app, then tap “Shipped via Delhivery” and enter the AWB'}
      </p>

      {courier?.on && pickup && (
        <div className="mt-3 rounded-[14px] border border-line bg-white p-4">
          <div className="min-w-0 text-[14px]">
            <p className="font-bold text-ink">🚚 Delhivery pickup{pickup.last_pickup_date && pickup.last_pickup_date >= new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10) ? `: ${prettyPickup(pickup.last_pickup_date, pickup.last_pickup_time)}` : ': none booked'}</p>
            <p className="text-muted">{pickup.waiting.length ? `${pickup.waiting.length} parcel${pickup.waiting.length > 1 ? 's' : ''} waiting: ${pickup.waiting.map((w) => '#' + w.order_number).join(', ')}` : 'No parcels waiting for Delhivery'}</p>
          </div>
          <button type="button" onClick={() => { setPDay(pickupDays()[0]?.ymd ?? ''); setPickupOpen(true); }}
            className="mt-3 flex min-h-[52px] w-full items-center justify-center rounded-full bg-plum text-[15px] font-bold text-white">🚚 Schedule pickup</button>
        </div>
      )}

      <div className="mt-3"><Segmented value={tab} onChange={(v) => setTab(v as typeof tab)} options={[
        { value: 'todo', label: `To do (${groups.todo.length})` },
        { value: 'unpaid', label: `Unpaid (${groups.unpaid.length})` },
        { value: 'done', label: 'Done' },
      ]} /></div>
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search order #, name or phone" aria-label="Search orders"
        className="mt-3 min-h-[48px] w-full rounded-input border border-line bg-surface-alt px-4 text-[15px] outline-none focus:border-plum" />

      {err ? <p className="mt-6 text-center text-[14px] text-danger">{err}</p>
        : !orders ? <LoadingState label="Loading shop orders…" />
        : !shown.length ? <p className="py-16 text-center text-[14px] text-muted">{tab === 'todo' ? 'Nothing to fulfil right now 🎉' : 'No orders here.'}</p>
        : (
          <div className="mt-4 space-y-3">
            {shown.map((o) => {
              const n = next(o, courier);
              const paid = o.payment_status === 'paid';
              const addr = addressOf(o);
              const phone = (o.customer_phone ?? '').replace(/\D/g, '').slice(-10);
              return (
                <article key={o.id} className="overflow-hidden rounded-[14px] border border-line bg-white">
                  <div className="p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full border-[1.5px] px-3 py-1 text-[12px] font-bold ${paid ? 'border-success text-success' : 'border-amber-500 text-amber-600'}`}>{paid ? 'Paid' : o.payment_status === 'failed' ? 'Payment failed' : 'Not paid'}</span>
                      <span className="rounded-full bg-surface-alt px-3 py-1 text-[12px] font-semibold text-body">{CHANNEL[o.channel ?? ''] ?? o.channel ?? 'Website'}</span>
                      {isPickup(o) && <span className="rounded-full bg-plum-soft px-3 py-1 text-[12px] font-bold text-plum">STORE PICKUP</span>}
                      {o.rx_status === 'received' && <span className="rounded-full bg-danger/10 px-3 py-1 text-[12px] font-bold text-danger">Rx to check</span>}
                      {o.rx_status === 'verified' && <span className="rounded-full bg-success/10 px-3 py-1 text-[12px] font-bold text-success">Rx ✓</span>}
                      {o.rx_status === 'rejected' && <span className="rounded-full bg-danger/10 px-3 py-1 text-[12px] font-bold text-danger">Rx rejected</span>}
                    </div>
                    <div className="mt-2 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[16px] font-bold text-ink">#{o.order_number} · {o.customer_name || 'Customer'}</p>
                        {phone && <p className="text-[13px] font-semibold text-body">+91 {phone.slice(0, 5)} {phone.slice(5)}</p>}
                        <p className="text-[12px] text-muted">{when(o.paid_at ?? o.created_at)}{!isPickup(o) && o.promised_date && !closed(o) ? ` · due ${day(o.promised_date)}` : ''}</p>
                      </div>
                      <p className="shrink-0 text-[18px] font-bold text-ink">{inr(o.total)}</p>
                    </div>
                    {!isPickup(o) && addr && <p className="mt-1 text-[13px] leading-[1.45] text-body">{addr}</p>}
                    <ul className="mt-2 text-[13px] text-body">
                      {(o.items ?? []).map((i, k) => (
                        <li key={k}>• {i.qty} × {i.title}{i.digital ? ' (e-book, sent automatically)' : ''}
                          {i.kit && i.components?.length ? (
                            <ul className="ml-4 mt-1 text-[12px] text-muted">
                              <li className="font-semibold text-body">Pack in this kit box:</li>
                              {i.components.map((c, n) => <li key={n}>☐ {c.qty} × {c.label}</li>)}
                              <li>Free e-book and vet consult go out automatically.</li>
                            </ul>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                    {Number(o.delivery_fee) > 0 && <p className="text-[12px] text-muted">Includes delivery {inr(o.delivery_fee)}</p>}
                    {o.logistics_issue && <p className="mt-1 text-[12px] font-semibold text-danger">Issue: {o.logistics_issue}</p>}
                    {!isPickup(o) && o.awb && (
                      <p className="mt-1 text-[12px] text-body">
                        Delhivery AWB <span className="font-bold">{o.awb}</span>{o.courier_status ? ` · ${o.courier_status}` : ''}
                        <a href={o.tracking_url || trackUrl(o.awb)} target="_blank" rel="noreferrer" className="mt-2 flex min-h-[44px] w-full items-center justify-center rounded-full border-[1.5px] border-plum text-[14px] font-bold text-plum">📦 Track parcel</a>
                      </p>
                    )}
                    {!isPickup(o) && !o.awb && !isRapido(o) && o.courier_error && !closed(o) && <p className="mt-1 text-[12px] font-semibold text-danger">Delhivery: {o.courier_error}</p>}
                    {!isPickup(o) && !o.awb && !isRapido(o) && !closed(o) && paid && <p className="mt-1 text-[12px] text-muted">Parcel weight: {o.weight_g ?? courier?.default_weight_g ?? 500} g{o.weight_g ? '' : ' (default)'}</p>}
                    <p className="mt-1 text-[12px] font-semibold text-plum">Now: {closed(o) ? (o.delivery_status === 'delivered' ? (isPickup(o) ? 'collected' : 'delivered') : 'cancelled') : delivered(o) ? `${isPickup(o) ? 'collected' : 'delivered'} · payment due` : String(o.delivery_status ?? 'processing').replace(/_/g, ' ')}{!isPickup(o) && isRapido(o) ? ' · by Rapido' : ''}</p>
                    {!isPickup(o) && !o.awb && !closed(o) && !delivered(o) && (paid || offlineDue(o)) && !['shipped', 'out_for_delivery'].includes(String(o.delivery_status)) && (
                      <div className="mt-3">
                        <p className="mb-1.5 text-[13px] font-semibold text-muted">Deliver by</p>
                        <div className="grid grid-cols-2 gap-2">
                        {(['delhivery', 'rapido'] as const).map((k) => {
                          const on = k === 'rapido' ? isRapido(o) : !isRapido(o);
                          return (
                            <button key={k} type="button" disabled={busy === o.id || on} onClick={() => run(o, k)}
                              className={`min-h-[48px] rounded-full border-[1.5px] text-[15px] font-bold ${on ? 'border-plum bg-plum text-white' : 'border-line text-body'}`}>
                              {k === 'rapido' ? 'Rapido' : 'Delhivery'}
                            </button>
                          );
                        })}
                        </div>
                      </div>
                    )}

                    {abandoned(o) && isAdmin && phone && (
                      <div className="mt-3 rounded-[12px] bg-amber-50 p-3">
                        <p className="text-[12px] text-amber-800">
                          Checkout started, payment not completed.{' '}
                          {nudges[o.id]?.nudged_at ? `Reminder sent ${when(nudges[o.id]!.nudged_at!)}.` : 'No reminder sent yet.'}
                        </p>
                        <div className="mt-2 grid grid-cols-2 gap-2">
                          <button type="button" onClick={() => sendReminder(o)} disabled={busy === o.id}
                            className="min-h-[48px] rounded-full bg-plum text-[14px] font-bold text-white disabled:opacity-60">
                            {busy === o.id ? 'Sending…' : nudges[o.id]?.nudged_at ? 'Send again' : 'Send pay reminder'}
                          </button>
                          <a href={`https://wa.me/91${phone}?text=${encodeURIComponent(`Hi${o.customer_name ? ' ' + o.customer_name.split(' ')[0] : ''}, this is Mylopaws. Your order #${o.order_number} (${inr(o.total)}) is saved but the payment didn't go through.${nudges[o.id]?.link ? ` You can pay here: ${nudges[o.id]!.link}` : ''} Can we help?`)}`}
                            target="_blank" rel="noreferrer" className="flex min-h-[48px] items-center justify-center rounded-full border-[1.5px] border-plum text-[14px] font-bold text-plum">
                            💬 WhatsApp myself
                          </a>
                        </div>
                      </div>
                    )}
                    {!paid && !closed(o) && o.channel === 'offline' && isAdmin && (
                      <button type="button" onClick={() => setPayFor(o)} disabled={busy === o.id}
                        className="mt-3 flex min-h-[52px] w-full items-center justify-center rounded-full bg-success text-[16px] font-bold text-white disabled:opacity-60">
                        {busy === o.id ? 'Updating…' : `Mark paid · ${inr(o.total)}`}
                      </button>
                    )}
                    {offlineDue(o) && !closed(o) && (
                      <p className="mt-2 text-[12px] font-semibold text-amber-700">
                        {delivered(o)
                          ? `Delivered, payment due. Collect ${inr(o.total)}, then tap Mark paid; the invoice goes out then.`
                          : `Not paid yet. You can ${isPickup(o) ? 'hand it over' : 'send it by Rapido'} and collect ${inr(o.total)} later, then tap Mark paid.${isPickup(o) ? '' : ' Delhivery ships paid orders only.'}`}
                      </p>
                    )}
                    {/* Action stack */}
                    {(paid || offlineDue(o)) && !closed(o) && !delivered(o) && (
                      <div className="mt-3 space-y-2">
                        {o.prescription_id && (o.rx_status === 'received' || o.rx_status === 'rejected') && (
                          <>
                            <button type="button" onClick={() => openRx(o)} disabled={busy === o.id} className="flex min-h-[48px] w-full items-center justify-center rounded-full border-[1.5px] border-plum text-[15px] font-bold text-plum">View prescription</button>
                            <div className="grid grid-cols-2 gap-2">
                              <button type="button" onClick={() => run(o, 'rx ok')} disabled={busy === o.id} className="min-h-[48px] rounded-full bg-success text-[15px] font-bold text-white">Rx valid ✓</button>
                              <button type="button" onClick={() => { setForm({ o, kind: 'rxbad' }); setFormText(''); }} className="min-h-[48px] rounded-full border-[1.5px] border-danger text-[15px] font-bold text-danger">Reject Rx</button>
                            </div>
                          </>
                        )}
                        {n && (
                          <button type="button" onClick={() => run(o, n.cmd)} disabled={busy === o.id}
                            className="flex min-h-[54px] w-full items-center justify-center rounded-full bg-plum text-[16px] font-bold text-white disabled:opacity-60">
                            {busy === o.id ? 'Updating…' : n.label}
                          </button>
                        )}
                        <div className="grid grid-cols-2 gap-2 pt-1 text-[14px] font-bold">
                          {!isPickup(o) && o.awb && (o.label_path || courier?.live) && <button type="button" onClick={() => printLabel(o)} disabled={busy === o.id} className="min-h-[48px] rounded-full border-[1.5px] border-plum text-plum">Print label</button>}
                          {!isPickup(o) && !o.awb && !isRapido(o) && <button type="button" onClick={() => { setForm({ o, kind: 'weight' }); setFormText(String(o.weight_g ?? courier?.default_weight_g ?? 500)); }} className="min-h-[48px] rounded-full border-[1.5px] border-plum text-plum">Set weight</button>}
                          {!isPickup(o) && !o.awb && !isRapido(o) && paid && n?.cmd !== '__shipped' && <button type="button" onClick={() => { setForm({ o, kind: 'shipped' }); setFormText(''); }} className="min-h-[48px] rounded-full border-[1.5px] border-plum text-plum">Shipped via Delhivery</button>}
                          {!isPickup(o) && <button type="button" onClick={() => { setForm({ o, kind: 'eta' }); setFormText('tomorrow'); }} className="min-h-[48px] rounded-full border-[1.5px] border-plum text-plum">Set date</button>}
                          <button type="button" onClick={() => { setForm({ o, kind: 'issue' }); setFormText(''); }} className="min-h-[48px] rounded-full border-[1.5px] border-plum text-plum">Report issue</button>
                          <button type="button" onClick={() => { setForm({ o, kind: 'cancel' }); setFormText(''); }} className="col-span-2 min-h-[44px] text-[14px] font-semibold text-danger">Cancel order</button>
                        </div>
                      </div>
                    )}
                  </div>
                  {/* Split action bar: Call | Navigate */}
                  <div className="grid grid-cols-2 border-t border-line">
                    {phone ? <a href={`tel:+91${phone}`} className="flex min-h-[54px] items-center justify-center gap-1 text-[15px] font-bold text-plum">📞 Call</a> : <span />}
                    {!isPickup(o) && addr
                      ? <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`} target="_blank" rel="noreferrer" className="flex min-h-[54px] items-center justify-center gap-1 bg-plum text-[15px] font-bold text-white">▲ Navigate</a>
                      : phone ? <a href={`https://wa.me/91${phone}?text=${encodeURIComponent(`Hi${o.customer_name ? ' ' + o.customer_name.split(' ')[0] : ''}, this is Mylopaws about your order #${o.order_number}.`)}`} target="_blank" rel="noreferrer" className="flex min-h-[54px] items-center justify-center gap-1 bg-plum text-[15px] font-bold text-white">💬 WhatsApp</a> : <span />}
                  </div>
                </article>
              );
            })}
          </div>
        )}

      <Sheet open={!!rx} onClose={() => setRx(null)} title={rx ? `Prescription · #${rx.o.order_number}` : ''}>
        {rx && (rx.files.length ? (
          <div className="space-y-3 pb-2">
            {rx.files.map((f, i) => f.type.startsWith('image/')
              // eslint-disable-next-line @next/next/no-img-element
              ? <a key={i} href={f.url} target="_blank" rel="noreferrer"><img src={f.url} alt={`Prescription page ${i + 1}`} className="w-full rounded-card border border-line" /></a>
              : <a key={i} href={f.url} target="_blank" rel="noreferrer" className="block rounded-card border border-line p-3 text-[14px] font-semibold text-plum">Open page {i + 1} (PDF)</a>)}
            <p className="text-[12px] text-muted">Check the pet’s name, the medicine and the vet’s signature. Links expire in an hour.</p>
          </div>
        ) : <p className="pb-4 text-[14px] text-muted">No file found for this order.</p>)}
      </Sheet>

      <Sheet open={pickupOpen} onClose={() => setPickupOpen(false)} title="Schedule Delhivery pickup">
        <div className="pb-2">
          <p className="mb-3 text-[13px] text-muted">Delhivery comes to {pickup?.location ?? 'the store'} and collects every labelled parcel{pickup?.waiting.length ? ` (${pickup.waiting.length} waiting now)` : ''}. Keep the parcels at the counter with labels stuck on.</p>
          <p className="mb-1.5 text-[13px] font-semibold text-ink">Day</p>
          <div className="flex flex-wrap gap-2">
            {pickupDays().map((d) => (
              <button key={d.ymd} type="button" onClick={() => setPDay(d.ymd)}
                className={`min-h-[44px] rounded-full border-[1.5px] px-4 text-[14px] font-bold ${pDay === d.ymd ? 'border-plum bg-plum text-white' : 'border-line text-body'}`}>{d.label}</button>
            ))}
          </div>
          <p className="mb-1.5 mt-4 text-[13px] font-semibold text-ink">Time (from)</p>
          <div className="flex flex-wrap gap-2">
            {SLOTS.map((t) => (
              <button key={t.v} type="button" onClick={() => setPSlot(t.v)}
                className={`min-h-[44px] rounded-full border-[1.5px] px-4 text-[14px] font-bold ${pSlot === t.v ? 'border-plum bg-plum text-white' : 'border-line text-body'}`}>{t.l}</button>
            ))}
          </div>
          <button type="button" onClick={bookPickup} disabled={pBusy || !pDay}
            className="mt-5 min-h-[50px] w-full rounded-full bg-plum text-[15px] font-bold text-white disabled:opacity-60">{pBusy ? 'Booking…' : 'Book pickup'}</button>
          <p className="mt-2 text-[11px] text-muted">One pickup a day covers all parcels. If a pickup is already booked for that day, Delhivery keeps that one.</p>
        </div>
      </Sheet>

      <Sheet open={!!payFor} onClose={() => setPayFor(null)} title={payFor ? `Mark paid · #${payFor.order_number} · ${inr(payFor.total)}` : ''}>
        {payFor && (
          <div className="pb-2">
            <p className="mb-3 text-[13px] text-muted">How did the customer pay? Their invoice then goes out on WhatsApp.</p>
            <div className="grid grid-cols-2 gap-2">
              {PAY_MODES.map((m) => (
                <button key={m.v} type="button" onClick={() => markPaid(payFor, m.v)} className="min-h-[48px] rounded-full border-[1.5px] border-plum text-[15px] font-bold text-plum">{m.l}</button>
              ))}
            </div>
          </div>
        )}
      </Sheet>

      <Sheet open={!!notice} onClose={() => setNotice(null)} title={notice ? `Delhivery · #${notice.o.order_number}` : ''}>
        {notice && (
          <div className="pb-2">
            <p className="whitespace-pre-line break-words text-[14px] leading-[1.5] text-body">{notice.text.replace(/https:\/\/\S+/g, '').replace(/Print the label:\s*\n/, '').trim()}</p>
            {/AWB \d+/.test(notice.text) && (
              <button type="button" onClick={() => printLabel(notice.o)} className="mt-3 min-h-[50px] w-full rounded-full bg-plum text-[15px] font-bold text-white">Print label</button>
            )}
          </div>
        )}
      </Sheet>

      <Sheet open={!!form} onClose={() => setForm(null)} title={form ? ({ cancel: 'Cancel order', issue: 'Report an issue', eta: 'Delivery date', rxbad: 'Reject prescription', shipped: 'Shipped via Delhivery', weight: 'Parcel weight' } as const)[form.kind] + ` · #${form.o.order_number}` : ''}>
        {form && (
          <form className="pb-2" onSubmit={(e) => {
            e.preventDefault();
            const t = formText.trim();
            if (form.kind === 'weight') {
              const g = Math.round(Number(t));
              if (!(g >= 50 && g <= 30000)) { toast('Enter grams between 50 and 30000', 'error'); return; }
              saveWeight(form.o, g); setForm(null); return;
            }
            if (form.kind === 'shipped' && !t) { toast('Enter the AWB number from the Delhivery label', 'error'); return; }
            const cmd = form.kind === 'cancel' ? `cancel ${t}` : form.kind === 'issue' ? `issue ${t}` : form.kind === 'eta' ? `eta ${t}` : form.kind === 'rxbad' ? `rx bad ${t}` : `shipped ${t}`;
            if ((form.kind === 'issue' || form.kind === 'eta') && !t) return;
            run(form.o, cmd.trim()); setForm(null);
          }}>
            <p className="mb-2 text-[13px] text-muted">{({
              cancel: 'Reason (the team is alerted to refund and message the customer).',
              issue: 'What went wrong? The team is alerted; the customer is not messaged.',
              eta: 'e.g. tomorrow, 28/10 or 28 Oct. The customer is told the new date.',
              rxbad: 'Reason. The team is alerted to call the customer.',
              shipped: 'Create the order in the Delhivery One app, print and stick its label, then enter the AWB number (or the tracking link). The customer gets the tracking link on WhatsApp.',
              weight: 'Weigh the packed parcel and enter grams. Delhivery charges by weight, so this keeps the booking accurate.',
            } as const)[form.kind]}</p>
            <input value={formText} onChange={(e) => setFormText(form.kind === 'shipped' ? e.target.value.trim() : e.target.value)} autoFocus aria-label="Details"
              inputMode={form.kind === 'weight' ? 'numeric' : undefined} placeholder={form.kind === 'shipped' ? 'AWB e.g. 4636091290703' : form.kind === 'weight' ? 'grams, e.g. 450' : undefined}
              className="min-h-[48px] w-full rounded-input border border-line bg-surface-alt px-4 text-[15px] outline-none focus:border-plum" />
            <button type="submit" className={`mt-3 min-h-[50px] w-full rounded-full text-[15px] font-bold text-white ${form.kind === 'cancel' || form.kind === 'rxbad' ? 'bg-danger' : 'bg-plum'}`}>Confirm</button>
          </form>
        )}
      </Sheet>
    </div>
  );
}
