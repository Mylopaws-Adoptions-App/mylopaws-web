'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useStaff } from '@/components/OpsContext';
import { supabase, fnUrl } from '@/lib/supabase';
import { Sheet, LoadingState } from '@/components/design';
import { toast } from '@/lib/toast';
import { inr, shopFn } from '@/lib/shop';
import { BoxIcon, ChatIcon, PhoneIcon, PinIcon, PrinterIcon, RefreshIcon, TruckIcon } from '@/components/design/nav-icons';
import { Check, Search } from '@/components/design/icons';

// Ops · Shop orders. Every shop order (app, WhatsApp, Instagram, website) in one place.
// Delivery orders ship by Delhivery: "Packed" books the shipment and makes the label when the Delhivery API is live;
// until then staff ship from the Delhivery One app and enter the AWB here ("Shipped via Delhivery").
// Status buttons run the same commands the logistics team sends on WhatsApp, so the customer
// is messaged exactly as before. Layout follows the ops-design skill: To do / Done, job cards with
// payment badge first and one primary action per card.
// Card anatomy (packing counter, one hand free): who + money → what to pack → the parcel trail with a
// plain sentence saying what happens now → ONE filled button → a 2×2 grid whose 4th button is Cancel.
// Once Delhivery has the order, the next real job is the label; delivery status then updates by itself.

type Item = { title: string; qty: number; line_total?: number; digital?: boolean; kit?: boolean; size?: string | null; components?: { label: string; qty: number }[] };
type Order = {
  id: string; order_number: number; created_at: string; paid_at: string | null; customer_name: string | null; customer_phone: string | null;
  items: Item[]; total: number; delivery_fee: number; status: string; payment_status: string; delivery_status: string | null; razorpay_payment_id?: string | null;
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
const cancelFn = <T = any,>(action: string, body: object = {}) => courierFn<T>(action, body, 'ops-cancel');
async function courierFn<T = any>(action: string, body: object = {}, fn = 'ops-courier'): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(fnUrl(fn), {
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
    if (i === 0 && now.getUTCHours() >= 15) continue; // last slot is 5 pm
    const ymd = d.toISOString().slice(0, 10);
    out.push({ ymd, label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }) });
  }
  return out;
}
const SLOTS = [{ v: '11:00', l: '11 am' }, { v: '13:00', l: '1 pm' }, { v: '15:00', l: '3 pm' }, { v: '17:00', l: '5 pm' }];
/** Time slots still open for a day (today: at least an hour from now). */
const slotsFor = (ymd: string) => {
  const now = new Date(Date.now() + 5.5 * 3600000);
  return ymd === now.toISOString().slice(0, 10) ? SLOTS.filter((t) => Number(t.v.slice(0, 2)) > now.getUTCHours() + 1) : SLOTS;
};
const prettyPickup = (d: string | null, t: string | null) => d ? `${new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}${t ? `, ${SLOTS.find((x) => t.startsWith(x.v))?.l ?? t.slice(0, 5)}` : ''}` : '';
const PAY_MODES = [{ v: 'upi', l: 'UPI' }, { v: 'cash', l: 'Cash' }, { v: 'card', l: 'Card' }, { v: 'bank', l: 'Bank transfer' }];
const isDigital = (o: Order) => o.fulfilment === 'digital';
const isPickup = (o: Order) => o.fulfilment === 'pickup';
/** Offline (counter/phone) order still to be paid: it stays in To do, since the team has to collect the money. */
const offlineDue = (o: Order) => o.channel === 'offline' && o.payment_status === 'pending';
/** Not paid yet and going by Delhivery: it ships as Cash on Delivery for the full total. */
const isCod = (o: Order) => offlineDue(o) && !isPickup(o) && !isDigital(o) && !isRapido(o);
const needsAddress = (o: Order) => o.fulfilment === 'delivery' && !(o.shipping_address?.pincode ?? o.pincode);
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
/** Delhivery has physically collected it (a label alone only makes it "Manifested"). */
const collected = (o: Order) => !/^$|manifest|not picked/i.test(o.courier_status ?? '');
/** Cancelled after paying: the money still has to go back (clears itself once Razorpay shows the refund). */
const refundDue = (o: Order) => o.payment_status === 'paid' && o.status === 'cancel_requested';

/** The parcel trail: named stops and how many are done. */
function trail(o: Order): { stops: string[]; done: number } {
  const ds = o.delivery_status ?? 'processing';
  const base = ds === 'processing' ? (o.logistics_acked_at ? 1 : 0) : 2;
  if (isPickup(o)) return { stops: ['Accepted', 'Ready', 'Collected'], done: ds === 'delivered' ? 3 : base };
  const out = isRapido(o) ? ['shipped', 'out_for_delivery'].includes(ds) : !!o.awb ? collected(o) || ds === 'out_for_delivery' : ['shipped', 'out_for_delivery'].includes(ds);
  return { stops: ['Accepted', 'Packed', isRapido(o) ? 'With rider' : 'Picked up', 'Delivered'], done: ds === 'delivered' ? 4 : out ? 3 : base };
}

/** One plain sentence: what is happening with this order, or what to do. */
function nowLine(o: Order, p: PickupInfo | null): string {
  const ds = o.delivery_status ?? 'processing';
  if (cancelled(o)) return refundDue(o) ? `Cancelled. ${inr(o.total)} still has to go back to the customer.` : 'Cancelled.';
  if (delivered(o) && isCod(o) && o.awb) return `Delivered. Delhivery collected ${inr(o.total)}. Tap Mark paid once it reaches your bank.`;
  if (delivered(o)) return offlineDue(o) ? `${isPickup(o) ? 'Collected' : 'Delivered'}. Collect ${inr(o.total)}, then tap Mark paid.` : isPickup(o) ? 'Collected.' : 'Delivered.';
  if (isDigital(o)) return 'E-book only. It goes out automatically, nothing to pack.';
  if (o.rx_status === 'received') return 'Check the prescription before packing.';
  if (o.rx_status === 'rejected') return 'Prescription rejected. Call the customer, then cancel.';
  if (needsAddress(o)) return 'Add the delivery address to send this order.';
  if (ds === 'processing') return o.logistics_acked_at ? `Pack the items above.${isCod(o) ? ` Delhivery collects ${inr(o.total)} at the door.` : ''}` : 'New order. Accept it to start.';
  if (isPickup(o)) return 'Ready at the counter. The customer has been told.';
  if (isRapido(o)) return ds === 'packed' ? 'Packed. Book the Rapido, then hand it over.' : 'With the Rapido rider.';
  if (o.awb && ds === 'out_for_delivery') return 'Out for delivery with Delhivery.';
  if (o.awb && !collected(o)) {
    const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
    return p?.last_pickup_date && p.last_pickup_date >= today ? `Stick the label on. Delhivery collects ${prettyPickup(p.last_pickup_date, p.last_pickup_time)}.` : 'Stick the label on, then schedule a pickup.';
  }
  if (o.awb) return `On the way with Delhivery${o.courier_status ? ` (${o.courier_status.toLowerCase()})` : ''}. This updates by itself.`;
  if (ds === 'packed') return o.payment_status !== 'paid' ? `Packed. Next: book Delhivery COD for ${inr(o.total)}.` : 'Packed. Next: book the courier.';
  return 'On the way.';
}
const day = (ymd: string) => new Date(ymd + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** The single next step for an open order (paid, or offline pay-later). */
function next(o: Order, c: Courier | null): { cmd: string; label: string } | null {
  if (isDigital(o)) return null; // e-book: sent automatically
  if ((o.payment_status !== 'paid' && !offlineDue(o)) || closed(o) || delivered(o)) return null;
  if (o.rx_status === 'received') return null; // prescription decision comes first
  if (o.rx_status === 'rejected') return null;
  const ds = o.delivery_status ?? 'processing';
  const rapido = isRapido(o);
  if (needsAddress(o)) return null;
  // Delhivery API books + labels on "packed"; unpaid offline orders go as COD through ops-courier
  const auto = !!(c?.on && c.live) && !rapido && o.payment_status === 'paid';
  if (!o.logistics_acked_at && ds === 'processing') return { cmd: 'ok', label: 'Accept order' };
  if (isCod(o) && c?.on && c.live && ['processing', 'packed'].includes(ds)) return { cmd: '__cod', label: `Packed · book COD ${inr(o.total)}` };
  if (ds === 'processing') return { cmd: 'packed', label: isPickup(o) ? 'Packed · tell customer to collect' : auto ? 'Packed · book Delhivery + label' : 'Mark packed' };
  if (isPickup(o)) return { cmd: 'delivered', label: 'Mark collected' };
  if (rapido) return ds === 'packed' ? { cmd: 'out', label: 'Sent via Rapido' } : { cmd: 'delivered', label: 'Mark delivered' };
  if (ds === 'packed') {
    return auto ? { cmd: 'packed', label: 'Book Delhivery + label' } : { cmd: '__shipped', label: 'Shipped via Delhivery' };
  }
  return { cmd: 'delivered', label: 'Mark delivered' };
}

// Buttons: one filled 56px action per card, 50px for everything else.
const BTN = 'flex min-h-[50px] items-center justify-center gap-2 rounded-full px-3 text-center text-[15px] font-bold leading-tight transition-colors disabled:opacity-60';
const BTN_MAIN = 'flex min-h-[56px] w-full items-center justify-center gap-2.5 rounded-full px-4 text-center text-[17px] font-bold leading-tight text-white transition active:scale-[0.985] active:brightness-90 disabled:opacity-60';
const FOOT = 'flex min-h-[54px] items-center justify-center gap-2 text-[15px] font-bold text-plum active:bg-plum-soft';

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
  const [notice, setNotice] = useState<{ o: Order; text: string; title?: string } | null>(null);
  const [formText, setFormText] = useState('');
  const [err, setErr] = useState('');
  const [addrFor, setAddrFor] = useState<Order | null>(null);
  const [addr, setAddr] = useState({ line1: '', landmark: '', city: '', state: '', pincode: '', fee: '' });
  const [payFor, setPayFor] = useState<Order | null>(null);
  const [nudges, setNudges] = useState<Record<string, { nudged_at: string | null; link: string | null }>>({});
  const { me } = useStaff();
  const isAdmin = me?.role === 'admin';

  const load = useCallback(() => {
    shopFn<{ orders: Order[]; courier?: Courier }>('ops_list', { days: 45 }).then((r) => { setOrders(r.orders); setCourier(r.courier ?? null); setErr(''); }).catch((e) => setErr(e.message));
  }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  /** Book Delhivery as Cash on Delivery, then move the order to shipped (which sends the customer the tracking link). */
  const bookCod = async (o: Order) => {
    if (!confirm(`Book Delhivery COD for #${o.order_number}? They collect ${inr(o.total)} in cash or UPI from ${o.customer_name || 'the customer'}.`)) return;
    setBusy(o.id);
    try {
      const r = await courierFn<{ awb: string; cod: number; label: boolean; pickup: { date?: string; note?: string } | null }>('cod_ship', { order_id: o.id });
      const lines = [`✓ Delhivery COD booked. AWB ${r.awb}, collect ${inr(r.cod)}.`];
      if (r.pickup?.date) lines.push(`✓ Pickup ${day(r.pickup.date)}`); else if (r.pickup?.note) lines.push('✗ No pickup booked. Tap Schedule pickup.');
      try { const m = await shopFn<{ reply: string }>('ops_command', { order_number: o.order_number, command: 'shipped' }); lines.push(/customer told/i.test(m.reply) ? '✓ Customer told on WhatsApp' : '• ' + m.reply.split('\n')[0]); }
      catch (e) { lines.push(`✗ Customer not told: ${(e as Error).message}`); }
      lines.push(r.label ? 'Next: print the label.' : 'The label isn’t ready yet. Try Print label in a minute.');
      setNotice({ o: { ...o, awb: r.awb }, text: lines.join('\n'), title: 'COD booked' });
    } catch (e) { setNotice({ o, text: (e as Error).message, title: 'Delhivery COD' }); } finally { setBusy(null); load(); loadPickup(); }
  };
  const openAddress = (o: Order) => {
    const a = o.shipping_address ?? {};
    const has = o.fulfilment === 'delivery' && !needsAddress(o);
    setAddr({ line1: has ? a.line1 ?? a.address ?? '' : '', landmark: has ? a.landmark ?? '' : '', city: has ? a.city ?? '' : '', state: has ? a.state ?? '' : '', pincode: has ? a.pincode ?? o.pincode ?? '' : '', fee: String(o.delivery_fee ?? 0) });
    setAddrFor(o);
  };
  const saveAddress = async () => {
    const o = addrFor; if (!o) return;
    setBusy(o.id);
    try {
      const r = await courierFn<{ total: number; cod_ok: boolean; why: string | null }>('order_address', { order_id: o.id, line1: addr.line1, landmark: addr.landmark, city: addr.city, state: addr.state, pincode: addr.pincode, delivery_fee: addr.fee === '' ? null : Number(addr.fee) });
      setAddrFor(null);
      if (r.cod_ok) toast(`Saved. Collect ${inr(r.total)}`, 'success');
      else setNotice({ o, text: `Address saved, but Delhivery COD may not work here: ${r.why}. You can send it by Rapido, or take payment first.`, title: 'Address saved' });
      load();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const run = async (o: Order, command: string) => {
    if (command === '__cod') { bookCod(o); return; }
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
  /** Cancel → Delhivery shipment cancelled → (admin's choice) refund. Each step reports its own result. */
  const cancelOrder = async (o: Order, reason: string, alsoRefund: boolean) => {
    setForm(null); setBusy(o.id);
    const lines: string[] = [];
    try {
      const r = await shopFn<{ reply: string }>('ops_command', { order_number: o.order_number, command: `cancel ${reason}`.trim() });
      if (!/marked cancelled|is cancelled/i.test(r.reply)) { setNotice({ o, text: r.reply, title: 'Not cancelled' }); return; }
      lines.push('✓ Order cancelled');
      if (o.awb) {
        try { await cancelFn('awb_cancel', { order_id: o.id }); lines.push(`✓ Delhivery AWB ${o.awb} cancelled. Don’t hand over the parcel.`); }
        catch (e) { lines.push(`✗ ${(e as Error).message}`); }
      }
      if (alsoRefund) lines.push(await refundLine(o));
      else if (o.payment_status === 'paid') lines.push(`• Refund of ${inr(o.total)} still due. ${isAdmin ? 'It’s in the Done tab.' : 'An admin has to approve it.'}`);
      setNotice({ o, text: lines.join('\n'), title: 'Cancelled' });
    } catch (e) { setNotice({ o, text: [...lines, `✗ ${(e as Error).message}`].join('\n'), title: 'Cancel order' }); }
    finally { setBusy(null); load(); }
  };
  const refundLine = async (o: Order) => {
    try {
      const r = await cancelFn<{ already?: boolean; told?: boolean }>('refund', { order_id: o.id, amount: Number(o.total) });
      return r.already ? '✓ Already refunded' : `✓ ${inr(o.total)} refund started${r.told ? ', customer told on WhatsApp' : '. Couldn’t message the customer, please call'}`;
    } catch (e) { return `✗ ${(e as Error).message}`; }
  };
  const refundNow = async (o: Order) => {
    if (!confirm(`Refund ${inr(o.total)} to ${o.customer_name || 'the customer'} for order #${o.order_number}? This can’t be undone.`)) return;
    setBusy(o.id);
    const text = await refundLine(o);
    setNotice({ o, text, title: 'Refund' }); setBusy(null); load();
  };
  const refundedByHand = async (o: Order) => {
    if (!confirm(`Have you given ${inr(o.total)} back to ${o.customer_name || 'the customer'}?`)) return;
    setBusy(o.id);
    try { await cancelFn('refund_done', { order_id: o.id }); toast('Marked refunded', 'success'); load(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(null); }
  };
  const retryAwb = async (o: Order) => {
    setBusy(o.id);
    try { await cancelFn('awb_cancel', { order_id: o.id }); toast(`AWB ${o.awb} cancelled at Delhivery`, 'success'); }
    catch (e) { setNotice({ o, text: (e as Error).message, title: 'Delhivery' }); } finally { setBusy(null); load(); }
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
  const markDelivered = (o: Order) => {
    if (o.awb && !confirm(`Delhivery marks #${o.order_number} delivered by itself. Mark it delivered now and message the customer?`)) return;
    run(o, 'delivered');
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

  const canRefund = (o: Order) => isAdmin && o.payment_status === 'paid' && o.channel !== 'offline';
  const refundsDue = (orders ?? []).filter(refundDue).length;

  /** One order. */
  const card = (o: Order) => {
    const n = next(o, courier);
    const paid = o.payment_status === 'paid';
    const addr = isDigital(o) ? '' : addressOf(o);
    const phone = (o.customer_phone ?? '').replace(/\D/g, '').slice(-10);
    const wait = busy === o.id;
    const open = (paid || offlineDue(o)) && !closed(o) && !delivered(o) && !isDigital(o);
    const t = trail(o);
    const ship = !isPickup(o) && !isDigital(o);
    const withDelhivery = ship && !!o.awb;
    const canChoose = open && ship && !o.awb && !['shipped', 'out_for_delivery'].includes(String(o.delivery_status));
    const wa = (text: string) => `https://wa.me/91${phone}?text=${encodeURIComponent(`Hi${o.customer_name ? ' ' + o.customer_name.split(' ')[0] : ''}, this is Mylopaws${text}`)}`;
    const sheet = (kind: NonNullable<typeof form>['kind'], text = '') => { setForm({ o, kind }); setFormText(text); };
    const small = `${BTN} border-[1.5px] border-plum/25 bg-white text-plum active:bg-plum-soft`;
    const showLabel = withDelhivery && (!!o.label_path || !!courier?.live);
    const trackHref = o.tracking_url || (o.awb ? trackUrl(o.awb) : '');

    return (
      <article key={o.id} className="overflow-hidden rounded-[18px] border border-line bg-white">
        <div className="p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] font-semibold text-muted">#{o.order_number} · {CHANNEL[o.channel ?? ''] ?? o.channel ?? 'Website'} · {when(o.paid_at ?? o.created_at)}</p>
              <h2 className="mt-0.5 truncate text-[19px] font-bold leading-tight text-ink">{o.customer_name || 'Customer'}</h2>
              {phone && <p className="mt-0.5 text-[15px] tabular-nums text-body">+91 {phone.slice(0, 5)} {phone.slice(5)}</p>}
            </div>
            <div className="shrink-0 text-right">
              <p className="text-[19px] font-bold leading-tight tabular-nums text-ink">{inr(o.total)}</p>
              <span className={`mt-1.5 inline-block rounded-full border-[1.5px] px-2.5 py-0.5 text-[13px] font-bold ${refundDue(o) ? 'border-danger text-danger' : paid ? 'border-success text-success' : 'border-amber-500 text-amber-700'}`}>{refundDue(o) ? 'Refund due' : paid ? 'Paid' : o.payment_status === 'failed' ? 'Payment failed' : isCod(o) && !cancelled(o) ? 'COD' : 'Not paid'}</span>
            </div>
          </div>

          {o.status === 'review_amount_mismatch' && <p role="alert" className="mt-3 rounded-[12px] bg-danger/10 p-3 text-[14px] font-semibold text-danger">The amount paid doesn’t match this order. Check Razorpay before packing.</p>}

          {/* What to pack */}
          <ul className="mt-3 space-y-1.5 rounded-[12px] bg-surface-alt p-3 text-[15px] leading-snug text-ink">
            {(o.items ?? []).map((i, k) => (
              <li key={k}>
                <div className="flex gap-2.5"><span className="shrink-0 font-bold tabular-nums text-plum">{i.qty} ×</span><span className="font-medium">{i.title}{i.digital ? ' (e-book, sent automatically)' : ''}</span></div>
                {i.kit && i.components?.length ? (
                  <ul className="ml-1 mt-1.5 space-y-1 border-l-2 border-plum-tint pl-3 text-[14px] text-body">
                    {i.components.map((c, x) => <li key={x}>☐ {c.qty} × {c.label}</li>)}
                    <li className="text-[13px] text-muted">E-book and vet consult go out automatically.</li>
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>

          {ship && addr && <p className="mt-3 text-[14px] leading-[1.5] text-body">{addr}</p>}
          {isPickup(o) && <p className="mt-3 text-[14px] font-semibold text-plum">Customer collects from the store</p>}

          {/* Parcel trail */}
          {(open || (tab === 'todo' && !isDigital(o))) && (
            <ol className="mt-4 flex" aria-label={`Progress: ${t.done} of ${t.stops.length} steps done`}>
              {t.stops.map((label, i) => {
                const done = i < t.done, cur = i === t.done;
                return (
                  <li key={label} className="relative flex flex-1 flex-col items-center">
                    {i > 0 && <span className={`absolute right-1/2 top-[11px] h-[3px] w-full ${i <= t.done - 1 ? 'bg-plum' : 'bg-line'}`} />}
                    <span className={`relative z-[1] flex h-[25px] w-[25px] items-center justify-center rounded-full border-[2.5px] ${done ? 'border-plum bg-plum text-white' : cur ? 'border-plum bg-white' : 'border-line bg-white'}`}>
                      {done ? <Check className="h-3.5 w-3.5" strokeWidth={3.5} /> : cur ? <span className="h-2 w-2 rounded-full bg-plum" /> : null}
                    </span>
                    <span className={`mt-1.5 text-[13px] ${done ? 'font-semibold text-ink' : cur ? 'font-semibold text-plum' : 'text-muted'}`}>{label}</span>
                  </li>
                );
              })}
            </ol>
          )}
          {(paid || offlineDue(o) || closed(o)) && <p className={`mt-3 text-[15px] font-semibold leading-snug ${refundDue(o) ? 'text-danger' : 'text-ink'}`}>{nowLine(o, pickup)}</p>}
          {open && ship && o.promised_date && <p className="mt-0.5 text-[14px] text-muted">Promised by {day(o.promised_date)}</p>}
          {withDelhivery && <p className="mt-0.5 text-[14px] text-muted">AWB <span className="font-semibold tabular-nums text-body">{o.awb}</span></p>}
          {o.logistics_issue && <p className="mt-2 rounded-[12px] bg-danger/10 p-3 text-[14px] font-semibold text-danger">Issue: {o.logistics_issue}</p>}
          {open && ship && !o.awb && !isRapido(o) && o.courier_error && <p className="mt-2 rounded-[12px] bg-danger/10 p-3 text-[14px] font-semibold text-danger">Delhivery: {o.courier_error}</p>}

          {/* Cancelled: finish the courier and the refund */}
          {cancelled(o) && o.awb && (/cancel/i.test(o.courier_status ?? '')
            ? <p className="mt-0.5 text-[14px] text-muted">Delhivery shipment cancelled too.</p>
            : <div className="mt-3">
                <p className="text-[14px] font-semibold text-danger">Delhivery shipment is still active. Don’t hand over the parcel.</p>
                <button type="button" onClick={() => retryAwb(o)} disabled={wait} className={`${BTN} mt-2 w-full border-[1.5px] border-danger text-danger`}>{wait ? 'Working…' : 'Cancel it at Delhivery'}</button>
              </div>)}
          {refundDue(o) && isAdmin && (o.channel === 'offline'
            ? <button type="button" onClick={() => refundedByHand(o)} disabled={wait} className={`${BTN_MAIN} mt-4 bg-plum`}>Refunded {inr(o.total)} by hand</button>
            : <button type="button" onClick={() => refundNow(o)} disabled={wait} className={`${BTN_MAIN} mt-4 bg-plum`}>{wait ? 'Working…' : `Refund ${inr(o.total)} now`}</button>)}

          {/* Abandoned checkout */}
          {abandoned(o) && isAdmin && phone && (
            <div className="mt-4">
              <p className="text-[15px] font-semibold leading-snug text-ink">Didn’t finish paying. {nudges[o.id]?.nudged_at ? `Reminded ${when(nudges[o.id]!.nudged_at!)}.` : 'No reminder sent yet.'}</p>
              <button type="button" onClick={() => sendReminder(o)} disabled={wait} className={`${BTN_MAIN} mt-3 bg-plum`}>{wait ? 'Sending…' : nudges[o.id]?.nudged_at ? 'Send reminder again' : 'Send pay reminder'}</button>
            </div>
          )}

          {offlineDue(o) && !closed(o) && !delivered(o) && !o.awb && ship && isAdmin && (
            <button type="button" onClick={() => openAddress(o)} disabled={wait} className={needsAddress(o) ? `${BTN_MAIN} mt-4 bg-plum` : `${small} mt-4 w-full`}>{needsAddress(o) ? 'Add delivery address' : 'Edit address or amount'}</button>
          )}
          {!paid && !closed(o) && o.channel === 'offline' && isAdmin && (
            <button type="button" onClick={() => { if (o.awb && !delivered(o) && !confirm(`Delhivery will still ask for ${inr(o.total)} at the door. Mark it paid anyway?`)) return; setPayFor(o); }} disabled={wait}
              className={isCod(o) && !delivered(o) ? `${BTN} mt-2.5 w-full border-[1.5px] border-success text-success` : `${BTN_MAIN} mt-4 bg-success`}>{wait ? 'Updating…' : `Mark paid · ${inr(o.total)}`}</button>
          )}

          {canChoose && (
            <div className="mt-4">
              <p className="mb-2 text-[14px] font-semibold text-body">Send by</p>
              <div className="grid grid-cols-2 rounded-full border border-line bg-surface-alt p-1">
                {(['delhivery', 'rapido'] as const).map((k) => {
                  const on = k === 'rapido' ? isRapido(o) : !isRapido(o);
                  return (
                    <button key={k} type="button" aria-pressed={on} disabled={wait || on} onClick={() => run(o, k)}
                      className={`min-h-[46px] rounded-full text-[15px] font-bold ${on ? 'border-[1.5px] border-plum bg-white text-plum' : 'text-muted'}`}>{k === 'rapido' ? 'Rapido' : 'Delhivery'}</button>
                  );
                })}
              </div>
            </div>
          )}

          {open && (
            <div className="mt-4 space-y-2.5">
              {o.prescription_id && (o.rx_status === 'received' || o.rx_status === 'rejected') && (
                <>
                  <button type="button" onClick={() => openRx(o)} disabled={wait} className={`${BTN_MAIN} bg-plum`}>View prescription</button>
                  <div className="grid grid-cols-2 gap-2.5">
                    <button type="button" onClick={() => run(o, 'rx ok')} disabled={wait} className={`${BTN} bg-success text-white`}>Valid</button>
                    <button type="button" onClick={() => sheet('rxbad')} disabled={wait} className={`${BTN} border-[1.5px] border-danger text-danger`}>Reject</button>
                  </div>
                </>
              )}
              {withDelhivery && n ? (
                showLabel && !collected(o)
                  ? <button type="button" onClick={() => printLabel(o)} disabled={wait} className={`${BTN_MAIN} bg-plum`}><PrinterIcon className="h-[22px] w-[22px]" />{wait ? 'Opening…' : 'Print label'}</button>
                  : <a href={trackHref} target="_blank" rel="noreferrer" className={`${BTN_MAIN} bg-plum`}><BoxIcon className="h-[22px] w-[22px]" />Track parcel</a>
              ) : n && (
                <button type="button" onClick={() => run(o, n.cmd)} disabled={wait} className={`${BTN_MAIN} bg-plum`}>{wait ? 'Updating…' : n.label}</button>
              )}
              <div className="grid grid-cols-2 gap-2.5">
                {withDelhivery
                  ? (showLabel && collected(o)
                    ? <button type="button" onClick={() => printLabel(o)} disabled={wait} className={small}>Print label</button>
                    : <a href={trackHref} target="_blank" rel="noreferrer" className={small}>Track parcel</a>)
                  : ship && !isRapido(o) ? <button type="button" onClick={() => sheet('weight', String(o.weight_g ?? courier?.default_weight_g ?? 500))} className={small}>Weight: {o.weight_g ?? courier?.default_weight_g ?? 500} g</button>
                  : ship && phone ? <a href={`tel:+91${phone}`} className={small}>Call customer</a> : null}
                {ship && <button type="button" onClick={() => sheet('eta', 'tomorrow')} className={small}>Set date</button>}
                <button type="button" onClick={() => sheet('issue')} className={small}>Report issue</button>
                <button type="button" onClick={() => sheet('cancel')} className={`${BTN} border-[1.5px] border-danger/35 bg-white text-danger active:bg-danger/10`}>Cancel order</button>
              </div>
              {withDelhivery && n && <button type="button" onClick={() => markDelivered(o)} disabled={wait} className="min-h-[46px] w-full text-[15px] font-semibold text-plum underline decoration-plum/30 underline-offset-4">Already delivered? Mark it</button>}
              {ship && !o.awb && !isRapido(o) && paid && !!n && n.cmd !== '__shipped' && (
                <button type="button" onClick={() => sheet('shipped')} className="min-h-[46px] w-full text-[15px] font-semibold text-plum underline decoration-plum/30 underline-offset-4">Booked in Delhivery One? Enter AWB</button>
              )}
            </div>
          )}
        </div>

        {phone && (
          <div className={`grid divide-x divide-line border-t border-line ${ship && addr && !withDelhivery ? 'grid-cols-[1fr_1.45fr_1fr]' : 'grid-cols-2'}`}>
            <a href={`tel:+91${phone}`} className={FOOT}><PhoneIcon className="h-5 w-5" />Call</a>
            <a href={abandoned(o) ? wa(`. Your order #${o.order_number} (${inr(o.total)}) is saved but the payment didn't go through.${nudges[o.id]?.link ? ` You can pay here: ${nudges[o.id]!.link}` : ''} Can we help?`) : wa(` about your order #${o.order_number}.`)} target="_blank" rel="noreferrer" className={FOOT}><ChatIcon className="h-5 w-5" />WhatsApp</a>
            {ship && addr && !withDelhivery && <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`} target="_blank" rel="noreferrer" className={FOOT}><PinIcon className="h-5 w-5" />Map</a>}
          </div>
        )}
      </article>
    );
  };

  const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  const pickupBooked = !!pickup?.last_pickup_date && pickup.last_pickup_date >= today;
  const waiting = pickup?.waiting ?? [];
  const openPickup = () => {
    const d = pickupDays()[0]?.ymd ?? '';
    const open = slotsFor(d);
    setPDay(d); setPSlot(open.some((t) => t.v === '15:00') ? '15:00' : open[0]?.v ?? ''); setPickupOpen(true);
  };

  return (
    <div className="min-h-[100dvh] bg-surface-alt">
      <div className="mx-auto max-w-2xl px-4 pb-8 pt-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] text-ink">Shop orders</h1>
            <p className="text-[14px] text-muted">{groups.todo.length ? `${groups.todo.length} open · ${inr(todoValue)}` : 'All caught up'}</p>
          </div>
          <button type="button" onClick={load} aria-label="Refresh orders"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-line bg-white text-plum active:bg-plum-soft"><RefreshIcon className="h-[22px] w-[22px]" /></button>
        </div>

        {isAdmin && (
          <div className="mt-4 grid grid-cols-2 gap-2.5">
            <Link href="/ops/shop/new" className={`${BTN} border border-line bg-white text-plum`}>+ Offline order</Link>
            <Link href="/ops/shop/books" className={`${BTN} border border-line bg-white text-plum`}>Books summary</Link>
          </div>
        )}
        {courier && !(courier.on && courier.live) && (
          <p className="mt-3 rounded-[12px] bg-white p-3 text-[13px] text-body">Delhivery booking is off. Ship from the Delhivery One app, then tap “Shipped via Delhivery” and enter the AWB.</p>
        )}

        {courier?.on && pickup && (
          <section aria-label="Delhivery pickup" className={`mt-3 rounded-[16px] p-4 ${!pickupBooked && waiting.length ? 'bg-butter' : 'border border-line bg-white'}`}>
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-plum-soft text-plum"><TruckIcon className="h-6 w-6" /></span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] text-body">{pickupBooked ? 'Delhivery comes' : 'Delhivery pickup'}</p>
                <p className="text-[16px] font-bold leading-snug text-ink">{pickupBooked ? prettyPickup(pickup.last_pickup_date, pickup.last_pickup_time) : waiting.length ? 'Not booked yet' : 'None needed'}</p>
              </div>
              {(pickupBooked || !waiting.length) && (
                <button type="button" onClick={openPickup} className="min-h-[48px] shrink-0 rounded-full border-[1.5px] border-plum px-5 text-[15px] font-bold text-plum active:bg-plum-soft">{pickupBooked ? 'Change' : 'Schedule'}</button>
              )}
            </div>
            {waiting.length > 0 && <p className="mt-3 text-[14px] text-body"><span className="font-bold text-ink">{waiting.length} parcel{waiting.length > 1 ? 's' : ''}</span> to hand over: {waiting.map((w) => '#' + w.order_number).join(', ')}</p>}
            {!pickupBooked && waiting.length > 0 && <button type="button" onClick={openPickup} className={`${BTN_MAIN} mt-3 bg-plum`}>Schedule pickup</button>}
          </section>
        )}

        <div className="mt-5 grid grid-cols-3 rounded-full border border-line bg-white p-1" role="tablist" aria-label="Orders">
          {([['todo', 'To do', groups.todo.length], ['unpaid', 'Unpaid', groups.unpaid.length], ['done', 'Done', refundsDue]] as const).map(([v, l, n]) => (
            <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => setTab(v)}
              className={`flex min-h-[46px] items-center justify-center gap-1.5 rounded-full text-[15px] font-bold transition-colors ${tab === v ? 'bg-plum text-white' : 'text-body'}`}>
              {l}{n > 0 && <span className={`min-w-[22px] rounded-full px-1.5 text-center text-[12px] leading-[22px] ${v === 'done' ? 'bg-danger text-white' : tab === v ? 'bg-white/20' : 'bg-surface-alt'}`}>{n}</span>}
            </button>
          ))}
        </div>
        <div className="relative mt-3">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} type="search" placeholder="Order, name or phone" aria-label="Search orders"
            className="min-h-[50px] w-full rounded-full border border-line bg-white pl-12 pr-4 text-[16px] outline-none focus:border-plum" />
        </div>

        {err && orders && <p role="alert" className="mt-3 rounded-[12px] bg-danger/10 p-3 text-[14px] font-semibold text-danger">Couldn’t refresh: {err}</p>}
        {!orders && err ? (
          <div className="py-14 text-center">
            <p className="text-[15px] text-danger">{err}</p>
            <button type="button" onClick={load} className={`${BTN} mx-auto mt-4 border-[1.5px] border-plum px-8 text-plum`}>Try again</button>
          </div>
        ) : !orders ? <LoadingState label="Loading shop orders…" />
          : !shown.length ? <p className="py-16 text-center text-[15px] text-muted">{q.trim() ? `Nothing matches “${q.trim()}” here.` : tab === 'todo' ? 'Nothing to send out right now 🎉' : 'No orders here.'}</p>
          : <div className="mt-4 space-y-4">{shown.map((o) => card(o))}</div>}
      </div>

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
              <button key={d.ymd} type="button" onClick={() => { setPDay(d.ymd); const open = slotsFor(d.ymd); if (!open.some((t) => t.v === pSlot)) setPSlot(open[0]?.v ?? ''); }}
                className={`min-h-[50px] rounded-full border-[1.5px] px-5 text-[15px] font-bold ${pDay === d.ymd ? 'border-plum bg-plum text-white' : 'border-line text-body'}`}>{d.label}</button>
            ))}
          </div>
          <p className="mb-1.5 mt-4 text-[13px] font-semibold text-ink">Time (from)</p>
          <div className="flex flex-wrap gap-2">
            {slotsFor(pDay).map((t) => (
              <button key={t.v} type="button" onClick={() => setPSlot(t.v)}
                className={`min-h-[50px] rounded-full border-[1.5px] px-5 text-[15px] font-bold ${pSlot === t.v ? 'border-plum bg-plum text-white' : 'border-line text-body'}`}>{t.l}</button>
            ))}
          </div>
          <button type="button" onClick={bookPickup} disabled={pBusy || !pDay || !pSlot}
            className={`${BTN_MAIN} mt-5 bg-plum`}>{pBusy ? 'Booking…' : 'Book pickup'}</button>
          <p className="mt-3 text-[13px] text-muted">One pickup a day covers all parcels. If a pickup is already booked for that day, Delhivery keeps that one.</p>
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

      <Sheet open={!!notice} onClose={() => setNotice(null)} title={notice ? `${notice.title ?? 'Delhivery'} · #${notice.o.order_number}` : ''}>
        {notice && (
          <div className="pb-2">
            <p className="whitespace-pre-line break-words text-[14px] leading-[1.5] text-body">{notice.text.replace(/https:\/\/\S+/g, '').replace(/Print the label:\s*\n/, '').trim()}</p>
            {(!notice.title || notice.title === 'COD booked') && /AWB \d+/.test(notice.text) && (
              <button type="button" onClick={() => printLabel(notice.o)} className="mt-3 min-h-[50px] w-full rounded-full bg-plum text-[15px] font-bold text-white">Print label</button>
            )}
          </div>
        )}
      </Sheet>

      <Sheet open={!!addrFor} onClose={() => setAddrFor(null)} title={addrFor ? `Delivery address · #${addrFor.order_number}` : ''}>
        {addrFor && (
          <form className="space-y-3 pb-2" onSubmit={(e) => { e.preventDefault(); saveAddress(); }}>
            {([['line1', 'Flat, building, street, area', 'street-address'], ['landmark', 'Landmark (optional)', 'off'], ['pincode', 'Pincode', 'postal-code'], ['city', 'City', 'address-level2'], ['state', 'State', 'address-level1'], ['fee', 'Delivery charge in ₹ (0 if free)', 'off']] as const).map(([k, l, ac]) => (
              <label key={k} className="block">
                <span className="mb-1 block text-[14px] font-semibold text-body">{l}</span>
                <input value={addr[k]} onChange={(e) => setAddr({ ...addr, [k]: e.target.value })} autoComplete={ac} inputMode={k === 'pincode' ? 'numeric' : k === 'fee' ? 'decimal' : undefined}
                  className="min-h-[50px] w-full rounded-input border border-line bg-surface-alt px-4 text-[16px] outline-none focus:border-plum" />
              </label>
            ))}
            <p className="text-[15px] font-bold text-ink">Delhivery collects {inr(Number(addrFor.total) - Number(addrFor.delivery_fee ?? 0) + (Number(addr.fee) || 0))}</p>
            <button type="submit" disabled={busy === addrFor.id} className={`${BTN_MAIN} bg-plum`}>{busy === addrFor.id ? 'Saving…' : 'Save address'}</button>
          </form>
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
            if (form.kind === 'cancel') { cancelOrder(form.o, t, canRefund(form.o)); return; }
            if (form.kind === 'shipped' && !t) { toast('Enter the AWB number from the Delhivery label', 'error'); return; }
            const cmd = form.kind === 'issue' ? `issue ${t}` : form.kind === 'eta' ? `eta ${t}` : form.kind === 'rxbad' ? `rx bad ${t}` : `shipped ${t}`;
            if ((form.kind === 'issue' || form.kind === 'eta') && !t) return;
            run(form.o, cmd.trim()); setForm(null);
          }}>
            <p className="mb-2 text-[13px] text-muted">{({
              cancel: 'Why is it cancelled?',
              issue: 'What went wrong? The team is alerted; the customer is not messaged.',
              eta: 'e.g. tomorrow, 28/10 or 28 Oct. The customer is told the new date.',
              rxbad: 'Reason. The team is alerted to call the customer.',
              shipped: 'Create the order in the Delhivery One app, print and stick its label, then enter the AWB number (or the tracking link). The customer gets the tracking link on WhatsApp.',
              weight: 'Weigh the packed parcel and enter grams. Delhivery charges by weight, so this keeps the booking accurate.',
            } as const)[form.kind]}</p>
            {form.kind === 'cancel' && (
              <ul className="mb-3 list-disc space-y-1 rounded-[12px] bg-danger/10 py-3 pl-7 pr-3 text-[14px] font-semibold text-danger">
                {form.o.awb && <li>Delhivery AWB {form.o.awb} is cancelled too. Don’t hand over the parcel.</li>}
                {form.o.payment_status === 'paid' && <li>{canRefund(form.o) ? `${inr(form.o.total)} goes back to the customer, and they’re told on WhatsApp. This can’t be undone.` : form.o.channel === 'offline' ? `Give ${inr(form.o.total)} back by hand.` : `An admin has to approve the ${inr(form.o.total)} refund.`}</li>}
                {form.o.payment_status !== 'paid' && !form.o.awb && <li>This can’t be undone.</li>}
              </ul>
            )}
            <input value={formText} onChange={(e) => setFormText(form.kind === 'shipped' ? e.target.value.trim() : e.target.value)} autoFocus aria-label="Details"
              inputMode={form.kind === 'weight' ? 'numeric' : undefined} placeholder={form.kind === 'shipped' ? 'AWB e.g. 4636091290703' : form.kind === 'weight' ? 'grams, e.g. 450' : undefined}
              className="min-h-[52px] w-full rounded-input border border-line bg-surface-alt px-4 text-[16px] outline-none focus:border-plum" />
            <button type="submit" className={`${BTN_MAIN} mt-3 ${form.kind === 'cancel' || form.kind === 'rxbad' ? 'bg-danger' : 'bg-plum'}`}>{form.kind === 'cancel' ? (canRefund(form.o) ? `Cancel and refund ${inr(form.o.total)}` : 'Cancel this order') : form.kind === 'rxbad' ? 'Reject prescription' : 'Save'}</button>
            {form.kind === 'cancel' && canRefund(form.o) && (
              <button type="button" onClick={() => cancelOrder(form.o, formText.trim(), false)} className={`${BTN} mt-2.5 w-full border-[1.5px] border-line text-body`}>Cancel only, refund later</button>
            )}
          </form>
        )}
      </Sheet>
    </div>
  );
}
