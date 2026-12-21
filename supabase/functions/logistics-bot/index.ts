import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  Mylopaws Logistics Bot (v12: Delhivery courier. When app_config.delhivery_settings.courier_for = 'all_delivery',
 *  "<no> packed" on a delivery order creates the Delhivery shipment, sends the label PDF to staff, books the pickup
 *  and tells the customer it's shipped with tracking. "<no> label" resends the label. {event:'courier_sync'} pulls
 *  Delhivery tracking and moves orders to out for delivery / delivered. The evening run is off in courier mode.
 *  v11: website shop orders (channel 'web') get WhatsApp updates like app orders.
 *  v10: ops board commands via {event:'ops_command', actor, body}; Shop app orders (channel 'app') get WhatsApp updates on the order phone, incl. a paid confirmation.
 *  v6: prescription check before packing; v5: store pickup + batched evening delivery run)
 *
 *  Loop:  order paid → (DB trigger) → new_order → WhatsApp to logistics staff (Vijay)
 *         Vijay replies "123 shipped <link>" etc. → order updated → customer told on their channel.
 *  Inputs: internal JSON events (x-alert-secret = app_config.ops_alert_secret): new_order, sweep, run, run_preview, simulate_inbound, ops_command, courier_sync; Twilio WhatsApp inbound webhook (X-Twilio-Signature).
 *  Provider (app_config.logistics_provider): 'dry_run' | 'twilio'. Staff allowlist: table logistics_staff (active = true).
 */

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const db = createClient(SB_URL, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const SELF_URL = `${SB_URL}/functions/v1/logistics-bot`;
const IST = 'Asia/Kolkata';
const WINDOW_MS = 23.5 * 3600 * 1000;
const ACK_REMIND_AFTER_MIN = 60;
const REMIND_EVERY_MIN = 120;
const MAX_REMINDERS = 3;

const swallow = (p: PromiseLike<unknown>) => Promise.resolve(p).catch(() => {});
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const inr = (n: number) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');

// ── config ────────────────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
async function conf(key: string): Promise<any> {
  const { data } = await db.from('app_config').select('value').eq('key', key).maybeSingle();
  return data?.value;
}

// ── courier (Delhivery) ───────────────────────────────────────────
async function courierOn(): Promise<boolean> {
  const st = (await conf('delhivery_settings')) ?? {};
  return st.courier_for === 'all_delivery';
}
// deno-lint-ignore no-explicit-any
async function callDelhivery(body: Record<string, unknown>): Promise<any> {
  const secret = String((await conf('ops_alert_secret')) ?? '');
  try {
    const res = await fetch(`${SB_URL}/functions/v1/delhivery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-alert-secret': secret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
    return await res.json().catch(() => ({ ok: false, error: `delhivery fn ${res.status}` }));
  } catch (e) {
    return { ok: false, error: 'delhivery fn unreachable: ' + String((e as Error)?.message ?? e).slice(0, 150) };
  }
}
const PORTAL_STEPS = 'Delhivery One app: Orders → Create order → Print label → Add pickup';

// ── phones ────────────────────────────────────────────────────────
function e164(raw: string): string {
  const d = String(raw ?? '').replace(/^whatsapp:/, '').replace(/\D/g, '');
  if (d.length === 10) return '+91' + d;
  if (d.length === 12 && d.startsWith('91')) return '+' + d;
  return d ? '+' + d : '';
}

// ── dates ─────────────────────────────────────────────────────────
function todayIST(): Date {
  const s = new Date().toLocaleDateString('en-CA', { timeZone: IST }); // YYYY-MM-DD
  return new Date(s + 'T00:00:00Z');
}
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
function parseDate(s: string): string | null {
  const t = s.trim().toLowerCase();
  const base = todayIST();
  if (!t) return null;
  if (t === 'today') return ymd(base);
  if (t === 'tomorrow' || t === 'tmrw' || t === 'tom') return ymd(new Date(base.getTime() + 86400000));
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return ymd(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
  m = t.match(/^(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?$/);
  let day: number, mon: number, yr: number | undefined;
  if (m) { day = +m[1]; mon = +m[2] - 1; yr = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : undefined; }
  else {
    m = t.match(/^(\d{1,2})\s*([a-z]{3})[a-z]*$/) || t.match(/^([a-z]{3})[a-z]*\s*(\d{1,2})$/);
    if (!m) return null;
    const [a, b] = /^\d/.test(m[1]) ? [m[1], m[2]] : [m[2], m[1]];
    day = +a; mon = MONTHS.indexOf(b.slice(0, 3)); if (mon < 0) return null;
  }
  if (day < 1 || day > 31 || mon < 0 || mon > 11) return null;
  let d = new Date(Date.UTC(yr ?? base.getUTCFullYear(), mon, day));
  if (!yr && d < base) d = new Date(Date.UTC(base.getUTCFullYear() + 1, mon, day));
  return ymd(d);
}
const prettyDate = (s: string) =>
  new Date(s + 'T00:00:00Z').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
const hourIST = () => +new Date().toLocaleString('en-GB', { timeZone: IST, hour: '2-digit', hour12: false }) % 24;

// ── sending to staff (WhatsApp) ───────────────────────────────────
type SendResult = { ok: boolean; status: string; error?: string };

async function logMsg(row: Record<string, unknown>) {
  await swallow(db.from('logistics_messages').insert(row));
}

async function twilioPost(form: URLSearchParams): Promise<{ ok: boolean; sid?: string; error?: string }> {
  const sid = Deno.env.get('TWILIO_ACCOUNT_SID');
  const token = Deno.env.get('TWILIO_AUTH_TOKEN');
  if (!sid || !token) return { ok: false, error: 'twilio_unconfigured' };
  const svc = Deno.env.get('TWILIO_WHATSAPP_MESSAGING_SERVICE_SID');
  const from = Deno.env.get('TWILIO_WHATSAPP_FROM');
  if (svc) form.set('MessagingServiceSid', svc);
  else if (from) form.set('From', from.startsWith('whatsapp:') ? from : `whatsapp:${from}`);
  else return { ok: false, error: 'no_whatsapp_sender' };
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa(`${sid}:${token}`), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(15000),
  });
  const t = await res.text();
  if (!res.ok) return { ok: false, error: `${res.status} ${t.slice(0, 200)}` };
  try { return { ok: true, sid: JSON.parse(t).sid }; } catch { return { ok: true }; }
}

/** Free-form text to a staff member (works inside their 24h window). Optional media (e.g. label PDF). */
async function sendText(phone: string, body: string, orderId?: string, mediaUrl?: string): Promise<SendResult> {
  const provider = String((await conf('logistics_provider')) ?? 'dry_run');
  if (provider !== 'twilio') {
    await logMsg({ direction: 'out', phone, body: body + (mediaUrl ? ' [media]' : ''), provider, status: 'dry_run', order_id: orderId ?? null });
    return { ok: true, status: 'dry_run' };
  }
  const f = new URLSearchParams();
  f.set('To', `whatsapp:${phone}`);
  f.set('Body', body.slice(0, 1500));
  if (mediaUrl) f.set('MediaUrl', mediaUrl);
  const r = await twilioPost(f);
  await logMsg({ direction: 'out', phone, body: body + (mediaUrl ? ' [media]' : ''), provider, provider_sid: r.sid ?? null, status: r.ok ? 'sent' : 'failed', error: r.error ?? null, order_id: orderId ?? null });
  return { ok: r.ok, status: r.ok ? 'sent' : 'failed', error: r.error };
}

/** Template message (works any time; needed outside the 24h window). */
async function sendTemplate(phone: string, vars: Record<string, string>, summary: string, orderId?: string): Promise<SendResult> {
  const provider = String((await conf('logistics_provider')) ?? 'dry_run');
  const tpl = String((await conf('logistics_template_sid')) ?? '').trim();
  if (provider !== 'twilio') {
    await logMsg({ direction: 'out', phone, body: `[template ${tpl || 'none'}] ${summary}`, provider, status: 'dry_run', order_id: orderId ?? null });
    return { ok: true, status: 'dry_run' };
  }
  if (!tpl) return { ok: false, status: 'failed', error: 'no_template' };
  const f = new URLSearchParams();
  f.set('To', `whatsapp:${phone}`);
  f.set('ContentSid', tpl);
  f.set('ContentVariables', JSON.stringify(vars));
  const r = await twilioPost(f);
  await logMsg({ direction: 'out', phone, body: `[template] ${summary}`, provider, provider_sid: r.sid ?? null, status: r.ok ? 'sent' : 'failed', error: r.error ?? null, order_id: orderId ?? null });
  return { ok: r.ok, status: r.ok ? 'sent' : 'failed', error: r.error };
}

/** Is this number inside WhatsApp's 24 h customer-service window (they messaged us in the last ~22 h)?
 *  Twilio accepts free-form messages outside the window and only fails them later (63016), so we must decide
 *  up front: inside → free-form text; outside → an approved template. */
async function inWaWindow(phone: string): Promise<boolean> {
  const d = phone.replace(/\D/g, '');
  if (!d) return false;
  const cutoff = Date.now() - 22 * 3600000;
  const { data: c } = await db.from('chat_log').select('created_at').in('contact_id', [`wa:${d}`, `wa:+${d}`]).eq('dir', 'in')
    .order('created_at', { ascending: false }).limit(1);
  if (c?.[0] && new Date(c[0].created_at).getTime() > cutoff) return true;
  const { data: st } = await db.from('logistics_staff').select('last_inbound_at').eq('phone', '+' + d).maybeSingle();
  return !!st?.last_inbound_at && new Date(st.last_inbound_at).getTime() > cutoff;
}

/** Customer update over WhatsApp: free-form inside the 24 h window, else the update template (app_config.wa_update_template_sid, body "Mylopaws order update: {{1}}"). */
async function sendCustomerWA(phone: string, text: string, orderId?: string): Promise<SendResult> {
  const provider = String((await conf('logistics_provider')) ?? 'dry_run');
  const tpl = String((await conf('wa_update_template_sid')) ?? '').trim();
  if (provider !== 'twilio' || !tpl || await inWaWindow(phone)) return await sendText(phone, text, orderId);
  const f = new URLSearchParams();
  f.set('To', `whatsapp:${phone}`);
  f.set('ContentSid', tpl);
  f.set('ContentVariables', JSON.stringify({ '1': text.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim().slice(0, 900) }));
  const t = await twilioPost(f);
  await logMsg({ direction: 'out', phone, body: `[update template] ${text.slice(0, 200)}`, provider: 'twilio', provider_sid: t.sid ?? null, status: t.ok ? 'sent' : 'failed', error: t.error ?? null, order_id: orderId ?? null });
  return { ok: t.ok, status: t.ok ? 'sent' : 'failed', error: t.error };
}

async function staffList() {
  const { data } = await db.from('logistics_staff').select('phone, name, last_inbound_at').eq('active', true);
  return data ?? [];
}
const inWindow = (s: { last_inbound_at: string | null }) =>
  !!s.last_inbound_at && Date.now() - new Date(s.last_inbound_at).getTime() < WINDOW_MS;

// ── store + delivery settings ─────────────────────────────────────
async function store(): Promise<{ name: string; address: string; map: string; lat?: number; lng?: number }> {
  const st = (await conf('mdc_salon')) ?? {};
  const name = String(st.name ?? 'Mylopaws, HSR Layout');
  return { name, address: String(st.address ?? name), map: st.lat && st.lng ? `https://maps.google.com/?q=${st.lat},${st.lng}` : '', lat: st.lat, lng: st.lng };
}
async function deliverySettings() {
  const d = (await conf('shop_delivery')) ?? {};
  return {
    cutoff_hour: Number(d.cutoff_hour ?? 13),
    run_days: Array.isArray(d.run_days) && d.run_days.length ? d.run_days.map(Number) : [1, 2, 3, 4, 5, 6],
    window: String(d.window ?? '5 to 8 pm'),
  };
}

// ── orders ────────────────────────────────────────────────────────
const ORDER_COLS = 'id, order_number, customer_name, customer_phone, items, total, delivery_fee, fulfilment, shipping_address, pincode, channel, contact_id, status, payment_status, delivery_status, tracking_url, promised_date, paid_at, created_at, logistics_alerted_at, logistics_acked_at, logistics_reminders, last_notified_status, run_sent_at, prescription_id, rx_status, courier, awb';

async function orderByNumber(n: number) {
  const { data } = await db.from('shop_orders').select(ORDER_COLS).eq('order_number', n).maybeSingle();
  return data;
}

// deno-lint-ignore no-explicit-any
const isPickup = (o: any) => o.fulfilment === 'pickup';

// deno-lint-ignore no-explicit-any
function addressText(o: any): string {
  const a = (o.shipping_address ?? {}) as Record<string, string>;
  return [a.line1 ?? a.address, a.line2, a.landmark, a.city, a.pincode ?? o.pincode].filter(Boolean).join(', ');
}

// deno-lint-ignore no-explicit-any
function orderCard(o: any, courier = false): string {
  // deno-lint-ignore no-explicit-any
  const items = Array.isArray(o.items) ? o.items.map((i: any) => `• ${i.qty} x ${i.title}`).join('\n') : '';
  const phone = o.customer_phone ? e164(o.customer_phone) : '-';
  return [
    `Order #${o.order_number} · ${inr(o.total)} · ${o.payment_status === 'paid' ? 'PAID' : 'NOT PAID YET (collect on delivery)'}`,
    items,
    Number(o.delivery_fee) > 0 ? `Delivery fee paid: ${inr(o.delivery_fee)}` : '',
    `Customer: ${o.customer_name || '-'} · ${phone}`,
    isPickup(o) ? 'STORE PICKUP: customer collects from the store. Pack it and reply "<no> packed" when ready.' : `Deliver to: ${addressText(o) || '-'}`,
    !isPickup(o) && o.courier === 'rapido' ? `GOES BY RAPIDO: pack it, book the Rapido, reply "${o.order_number} out" when the rider leaves, then "${o.order_number} delivered".` : '',
    !isPickup(o) && courier ? `SHIPS BY DELHIVERY: pack it, reply "${o.order_number} packed" and I'll send the label to print.` : '',
    o.awb ? `Delhivery AWB: ${o.awb}` : '',
    `Came in via: ${o.channel}`,
    !isPickup(o) && !courier && o.promised_date ? `Delivery run: ${prettyDate(o.promised_date)}` : '',
    `Now: ${String(o.delivery_status).replace(/_/g, ' ')}`,
  ].filter(Boolean).join('\n');
}

/** Prescription line for the team: a 7-day private link to each page, and how to sign it off. */
// deno-lint-ignore no-explicit-any
async function rxBlock(o: any): Promise<string> {
  if (!o.prescription_id || o.rx_status === 'not_needed') return '';
  if (o.rx_status === 'verified') return 'Prescription: checked ✅';
  if (o.rx_status === 'rejected') return 'Prescription: REJECTED ❌ (do not pack)';
  const { data: rx } = await db.from('shop_prescriptions').select('files').eq('id', o.prescription_id).maybeSingle();
  const files = ((rx?.files ?? []) as { path: string }[]);
  const links: string[] = [];
  for (const f of files.slice(0, 5)) {
    const { data } = await db.storage.from('prescriptions').createSignedUrl(f.path, 7 * 86400);
    if (data?.signedUrl) links.push(data.signedUrl);
  }
  return [
    `⚠️ PRESCRIPTION: check it before packing (${files.length} page${files.length === 1 ? '' : 's'}):`,
    ...links.map((l, i) => `${i + 1}. ${l}`),
    `Reply "${o.order_number} rx ok" if it's valid, or "${o.order_number} rx bad <reason>".`,
  ].join('\n');
}

function commandHelp(n: number | string = '123'): string {
  return [
    'Reply with the order number and an update:',
    `${n} ok  (got it)`,
    `${n} rx ok  /  ${n} rx bad <reason>  (prescription orders: check before packing)`,
    `${n} packed  (delivery orders: I create the Delhivery label; pickup orders: tells the customer it's ready)`,
    `${n} label  (send the Delhivery label again)`,
    `${n} rapido  (send by Rapido instead of Delhivery; then ${n} out, ${n} delivered)  /  ${n} delhivery  (back to Delhivery)`,
    `${n} eta tomorrow  (or 15/10)`,
    `${n} shipped <Delhivery AWB or tracking link>`,
    `${n} out  (out for delivery)`,
    `${n} delivered  (or collected, for pickups)`,
    `${n} issue <what went wrong>`,
    `${n} cancel <reason>`,
    'Also: RUN for today\'s delivery run, LIST for open orders, HELP for this list.',
  ].join('\n');
}

// deno-lint-ignore no-explicit-any
async function event(o: any, actor: string, action: string, detail: Record<string, unknown> = {}) {
  await swallow(db.from('order_events').insert({ order_id: o.id, order_number: o.order_number, actor, action, detail }));
}

// ── customer notifications ────────────────────────────────────────
async function chatwootSay(accountId: number, convId: number, text: string): Promise<boolean> {
  const base = String((await conf('chatwoot_url')) ?? '').replace(/\/+$/, '');
  const token = String((await conf('chatwoot_bot_token')) ?? '');
  if (!base || !token) return false;
  try {
    const res = await fetch(`${base}/api/v1/accounts/${accountId}/conversations/${convId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-access-token': token },
      body: JSON.stringify({ content: text, message_type: 'outgoing', content_type: 'text' }),
      signal: AbortSignal.timeout(15000),
    });
    return res.ok;
  } catch { return false; }
}

/** Sends `text` to the customer on the channel they ordered from. Dedupes on `key`. */
// deno-lint-ignore no-explicit-any
async function notifyCustomer(o: any, key: string, text: string): Promise<{ sent: boolean; why?: string }> {
  if (o.last_notified_status === key) return { sent: false, why: 'already sent' };
  let sent = false; let why = '';
  if (o.channel === 'instagram' || o.channel === 'chat') {
    const { data: s } = await db.from('agent_sessions').select('chatwoot_account_id, chatwoot_conversation_id').eq('contact_id', o.contact_id ?? '').maybeSingle();
    if (s?.chatwoot_conversation_id) sent = await chatwootSay(s.chatwoot_account_id, s.chatwoot_conversation_id, text);
    if (!sent) why = s ? 'Instagram message failed (24h window closed or inbox offline)' : 'no chat found';
  } else if (o.channel === 'whatsapp' && String(o.contact_id ?? '').startsWith('wa:')) {
    // WhatsApp via Twilio (shop-agent): free-form inside the 24h window, update template outside it
    const r = await sendCustomerWA('+' + String(o.contact_id).slice(3), text, o.id);
    sent = r.ok;
    if (!sent) why = 'WhatsApp message failed (24h window closed and no update template set up)';
  } else if (o.channel === 'whatsapp') {
    const phone = String(o.customer_phone ?? '').replace(/\D/g, '').slice(-10);
    const { data: s } = await db.from('wa_sessions').select('chatwoot_account_id, chatwoot_conversation_id').eq('phone', phone).maybeSingle();
    if (s?.chatwoot_conversation_id) sent = await chatwootSay(s.chatwoot_account_id, s.chatwoot_conversation_id, text);
    if (!sent) why = s ? 'WhatsApp message failed (24h window closed or inbox offline)' : 'no chat found';
  } else if (o.channel === 'app' || o.channel === 'web' || o.channel === 'offline') {
    // Mylopaws Shop app, website shop, or an offline (counter/phone) order: WhatsApp to the order phone
    // Mylopaws Shop app (www.mylopaws.app) or the website shop (mylopaws.com): WhatsApp to the order phone
    const d = String(o.customer_phone ?? '').replace(/\D/g, '').slice(-10);
    if (d.length === 10) {
      const r = await sendCustomerWA('+91' + d, text, o.id);
      sent = r.ok;
      if (!sent) why = 'WhatsApp message failed (no update template set up)';
    } else why = 'no phone on the order';
  } else {
    why = 'website order, no chat channel';
  }
  if (sent) {
    await db.from('shop_orders').update({ last_notified_status: key }).eq('id', o.id);
    await event(o, 'system', 'customer_notified', { key });
  } else {
    await event(o, 'system', 'customer_unreachable', { key, why });
  }
  return { sent, why };
}

// ── new order → staff ─────────────────────────────────────────────
async function handleNewOrder(orderId: string) {
  const { data: o } = await db.from('shop_orders').select(ORDER_COLS).eq('id', orderId).maybeSingle();
  if (!o) return { skipped: 'not_found' };
  const payLater = o.channel === 'offline' && o.payment_status === 'pending';
  if (o.payment_status !== 'paid' && !payLater) return { skipped: 'not_paid' };
  if (o.logistics_alerted_at) return { skipped: 'already_alerted' };
  if (['delivered', 'cancelled'].includes(String(o.delivery_status))) return { skipped: 'already_closed' };
  // claim it first so a retried trigger cannot double-alert
  const { data: claimed } = await db.from('shop_orders')
    .update({ logistics_alerted_at: new Date().toISOString() })
    .eq('id', o.id).is('logistics_alerted_at', null).select('id');
  if (!claimed?.length) return { skipped: 'already_alerted' };

  const courier = await courierOn();
  const staff = await staffList();
  if (!staff.length) {
    await event(o, 'system', 'alert_failed', { why: 'no active logistics staff' });
    return { skipped: 'no_staff' };
  }
  const heading = (isPickup(o) ? 'New STORE PICKUP order (customer collects)' : (courier ? 'New order to ship by Delhivery' : 'New order for the delivery run'))
    + (payLater ? `\nNOT PAID YET: collect ${inr(o.total)} (UPI/cash). Delhivery ships paid orders only; for pay-on-delivery reply "${o.order_number} rapido".` : '');
  const rxText = await rxBlock(o);
  const results: unknown[] = [];
  for (const st of staff) {
    let r: SendResult;
    if (inWindow(st)) {
      r = await sendText(st.phone, `${heading}\n\n${orderCard(o, courier)}${rxText ? `\n\n${rxText}` : ''}\n\n${commandHelp(o.order_number)}`, o.id);
    } else {
      // deno-lint-ignore no-explicit-any
      const area = String(o.pincode ?? (o.shipping_address as any)?.pincode ?? 'Bengaluru');
      const what = (payLater ? 'NOT PAID, collect on delivery; ' : '') + (isPickup(o) ? 'store pickup, please pack and keep ready' : courier ? `ship by Delhivery (${area}), pack and reply packed for the label` : `new order for the delivery run (${area})`) + (rxText ? '. PRESCRIPTION to check' : '');
      r = await sendTemplate(st.phone, { '1': String(o.order_number), '2': inr(o.total), '3': what },
        `New order #${o.order_number} (${inr(o.total)}, ${what}). Reply ${o.order_number} for details.`, o.id);
    }
    results.push({ to: st.name, ...r });
  }
  await event(o, 'system', 'alerted', { results });
  if (o.channel === 'app' || o.channel === 'web') {
    const when = isPickup(o) ? `We'll message you when it's ready to collect from our HSR Layout store.`
      : courier ? `We'll pack it and ship it by Delhivery, and send you the tracking link here.`
      : (o.promised_date ? `It's on our ${prettyDate(o.promised_date)} evening delivery run.` : `We'll message you when it's on the way.`);
    const tail = o.channel === 'web' ? ' Questions? Just reply here.' : ' Track it at www.mylopaws.app/orders';
    await notifyCustomer(o, 'paid', `Thanks! Your Mylopaws order #${o.order_number} (${inr(o.total)}) is confirmed. ${when}` + (o.rx_status === 'received' ? ' Our team will check your prescription before packing.' : '') + tail);
  }
  return { ok: true, results };
}

// ── delivery run sheet ────────────────────────────────────────────
/** Paid delivery orders not yet out, due on or before today (or with no date): packing list + stops + route. */
async function runSheet() {
  const today = ymd(todayIST());
  const { data } = await db.from('shop_orders').select(ORDER_COLS)
    .eq('payment_status', 'paid').eq('fulfilment', 'delivery')
    .in('delivery_status', ['processing', 'packed'])
    .or(`promised_date.is.null,promised_date.lte.${today}`)
    .order('pincode', { ascending: true, nullsFirst: false })
    .limit(40);
  const rows = data ?? [];
  const { data: pk } = await db.from('shop_orders').select('order_number, customer_name, delivery_status')
    .eq('payment_status', 'paid').eq('fulfilment', 'pickup').in('delivery_status', ['processing', 'packed']).limit(20);
  const pickups = pk ?? [];
  if (!rows.length) {
    return { count: 0, total: 0, ids: [] as string[], first: 0,
      text: `No deliveries due for today's run.` + (pickups.length ? `\nPickups waiting: ${pickups.map((p) => `#${p.order_number} (${String(p.delivery_status).replace(/_/g, ' ')})`).join(', ')}` : '') };
  }
  const pack: Record<string, number> = {};
  for (const o of rows) for (const i of (Array.isArray(o.items) ? o.items : [])) pack[i.title] = (pack[i.title] ?? 0) + Number(i.qty ?? 1);
  const st = await store();
  const stops = rows.map((o, i) => {
    // deno-lint-ignore no-explicit-any
    const items = (Array.isArray(o.items) ? o.items : []).map((x: any) => `${x.qty} x ${x.title}`).join(', ');
    return `${i + 1}. #${o.order_number}${o.rx_status === 'received' ? ' ⚠️ Rx NOT CHECKED' : ''} · ${o.customer_name || '-'} · ${o.customer_phone ? e164(o.customer_phone) : '-'}\n   ${addressText(o) || '-'}\n   ${items}`;
  });
  const addrs = rows.map((o) => addressText(o)).filter(Boolean);
  let route = '';
  if (addrs.length && st.lat && st.lng) {
    const dest = addrs[addrs.length - 1];
    const way = addrs.slice(0, -1).slice(0, 9);
    route = `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${st.lat},${st.lng}&destination=${encodeURIComponent(dest)}` +
      (way.length ? `&waypoints=${encodeURIComponent(way.join('|'))}` : '');
  }
  const total = rows.reduce((t, o) => t + Number(o.total), 0);
  const text = [
    `Today's delivery run: ${rows.length} order${rows.length === 1 ? '' : 's'} (${inr(total)})`,
    '',
    'PACK:',
    ...Object.entries(pack).map(([t, q]) => `• ${q} x ${t}`),
    '',
    'STOPS (by pincode):',
    ...stops,
    route ? `\nRoute from the store: ${route}` : '',
    pickups.length ? `\nPickups waiting at the store: ${pickups.map((p) => `#${p.order_number}`).join(', ')}` : '',
    '',
    `Reply "<order> out" when you leave and "<order> delivered" after each drop.`,
  ].filter((l) => l !== undefined).join('\n');
  return { count: rows.length, total, ids: rows.map((o) => o.id as string), first: rows[0].order_number as number, text };
}

/** Called hourly by pg_cron: at the cut-off hour on a run day, send the run sheet once. Off in courier mode. */
async function runEvent(force = false) {
  if (!force && await courierOn()) return { skipped: 'courier_mode' };
  const d = await deliverySettings();
  const today = ymd(todayIST());
  const dow = new Date(today + 'T00:00:00Z').getUTCDay();
  if (!force) {
    if (!d.run_days.includes(dow)) return { skipped: 'not_a_run_day' };
    if (hourIST() !== d.cutoff_hour) return { skipped: 'not_cutoff_hour' };
    const last = await conf('delivery_last_run');
    if (last === today) return { skipped: 'already_sent_today' };
  }
  const sheet = await runSheet();
  await swallow(db.from('app_config').upsert({ key: 'delivery_last_run', value: today }, { onConflict: 'key' }));
  if (!sheet.count) return { ok: true, sent: false, why: 'no deliveries' };
  const staff = await staffList();
  const results: unknown[] = [];
  for (const s of staff) {
    const r = inWindow(s)
      ? await sendText(s.phone, sheet.text)
      : await sendTemplate(s.phone, { '1': String(sheet.first), '2': inr(sheet.total), '3': `today's delivery run has ${sheet.count} order${sheet.count === 1 ? '' : 's'}. Reply RUN for the packing list and route` },
        `Run sheet: ${sheet.count} orders`);
    results.push({ to: s.name, ...r });
  }
  const now = new Date().toISOString();
  await db.from('shop_orders').update({ run_sent_at: now, promised_date: today }).in('id', sheet.ids);
  return { ok: true, sent: true, orders: sheet.count, results };
}

// ── staff commands ────────────────────────────────────────────────
const ACTIONS: Record<string, string> = {
  ok: 'ack', ack: 'ack', seen: 'ack', got: 'ack', noted: 'ack', yes: 'ack', accept: 'ack', accepted: 'ack',
  packed: 'packed', pack: 'packed', ready: 'packed',
  label: 'label', labels: 'label', awb: 'label', print: 'label',
  eta: 'eta', date: 'eta', by: 'eta',
  shipped: 'shipped', ship: 'shipped', dispatched: 'shipped', dispatch: 'shipped', sent: 'shipped', picked: 'shipped',
  out: 'out_for_delivery', ofd: 'out_for_delivery', outfordelivery: 'out_for_delivery', delivering: 'out_for_delivery',
  delivered: 'delivered', done: 'delivered', complete: 'delivered', completed: 'delivered', collected: 'delivered',
  issue: 'issue', problem: 'issue', delay: 'issue', delayed: 'issue',
  cancel: 'cancel', cancelled: 'cancel', canceled: 'cancel',
  details: 'details', info: 'details', show: 'details',
  rx: 'rx', prescription: 'rx',
  rapido: 'rapido', local: 'rapido', delhivery: 'delhivery', courier: 'delhivery',
};
const RANK: Record<string, number> = { processing: 0, packed: 1, shipped: 2, out_for_delivery: 3, delivered: 4, cancelled: 5 };

async function openOrders() {
  const { data } = await db.from('shop_orders')
    .select('order_number, total, delivery_status, promised_date, pincode, fulfilment, awb')
    .eq('payment_status', 'paid')
    .not('delivery_status', 'in', '(delivered,cancelled)')
    .order('order_number', { ascending: true })
    .limit(20);
  return data ?? [];
}

/** Delivery order packed in courier mode: create the Delhivery shipment, send the label, mark shipped, tell the customer. */
// deno-lint-ignore no-explicit-any
async function shipByCourier(o: any, phone: string, actor: string): Promise<string> {
  const num = o.order_number;
  const r = await callDelhivery({ event: 'ship', order_id: o.id });
  if (r?.dry_run) {
    await event(o, 'delhivery', 'ship_dry_run', { reason: r.reason });
    return `#${num} marked packed. Delhivery is still in test mode (${r.reason}), so I can't make the label yet.\nFor now: ${PORTAL_STEPS}. Then reply "${num} shipped <tracking link>".`;
  }
  if (!r?.ok || !r.awb) {
    const why = r?.why ?? (r?.problems ? r.problems.join('; ') : r?.error ?? 'unknown error');
    await event(o, 'delhivery', 'ship_failed', { why });
    await escalate(`Delhivery couldn't ship order #${num}: ${why}`);
    return `#${num} marked packed, but Delhivery refused it: ${why}.\nKush has been told. Meanwhile: ${PORTAL_STEPS}, then reply "${num} shipped <tracking link>".`;
  }
  const now = new Date().toISOString();
  const { data: upd } = await db.from('shop_orders').update({ delivery_status: 'shipped', shipped_at: now, tracking_url: r.tracking_url, updated_at: now })
    .eq('id', o.id).in('delivery_status', ['processing', 'packed']).select('id');
  if (upd?.length) await event(o, actor, 'shipped', { awb: r.awb, tracking_url: r.tracking_url, pickup: r.pickup ?? null });
  if (r.label_url && phone.startsWith('+')) await sendText(phone, `Label for #${num} (AWB ${r.awb})`, o.id, r.label_url).catch(() => null);
  const pickupLine = r.pickup?.date ? `Delhivery pickup: ${prettyDate(r.pickup.date)}${r.pickup.note?.startsWith('pickup_failed') ? ' (booking failed, book it in the Delhivery One app)' : ''}.` : '';
  const c = r.already ? { sent: false, why: 'already sent' } : await notifyCustomer({ ...o, tracking_url: r.tracking_url }, 'shipped',
    `Good news! Your Mylopaws order #${num} has been packed and handed to Delhivery. Track it here: ${r.tracking_url}`);
  return [
    `#${num} is booked with Delhivery. AWB ${r.awb}.`,
    r.label_url ? `Print the label: ${r.label_url}` : `Label couldn't be fetched (${r.label_error ?? 'unknown'}). Reply "${num} label" to try again, or print it from the Delhivery One app.`,
    'Stick it flat on the parcel and keep the parcel ready at the counter.',
    pickupLine,
    c.sent ? 'Customer told, with tracking.' : customerFallback(o, c.why).trim(),
  ].filter(Boolean).join('\n');
}

async function handleStaffMessage(phone: string, body: string): Promise<string> {
  const text = String(body ?? '').trim();
  const t = text.toLowerCase();

  if (!t || /^(help|\?|hi|hello|hey|menu|commands)$/.test(t)) return commandHelp();

  if (/^(run|run sheet|today|route)$/.test(t)) return (await runSheet()).text;

  if (/^(list|open|orders|pending)$/.test(t)) {
    const rows = await openOrders();
    if (!rows.length) return 'No open orders right now.';
    // deno-lint-ignore no-explicit-any
    return 'Open orders:\n' + rows.map((r: any) =>
      `#${r.order_number} · ${inr(r.total)} · ${r.fulfilment === 'pickup' ? 'PICKUP · ' : ''}${String(r.delivery_status).replace(/_/g, ' ')}` +
      (r.awb ? ` · AWB ${r.awb}` : '') +
      (r.fulfilment !== 'pickup' && r.promised_date ? ` · run ${prettyDate(r.promised_date)}` : '') + (r.pincode ? ` · ${r.pincode}` : '')).join('\n') +
      '\n\nSend the order number for full details, or RUN for today\'s delivery run.';
  }

  // "<number> <action> <rest>"  |  "<action> <rest>" when exactly one order is open
  const m = text.match(/^#?\s*(\d{1,7})\b\s*([a-zA-Z\-]*)\s*(.*)$/s);
  let num: number | null = null, word = '', rest = '';
  if (m) { num = +m[1]; word = m[2].toLowerCase().replace(/-/g, ''); rest = m[3].trim(); }
  else {
    const m2 = text.match(/^([a-zA-Z\-]+)\s*(.*)$/s);
    if (!m2) return `Sorry, I didn't get that.\n\n${commandHelp()}`;
    word = m2[1].toLowerCase().replace(/-/g, ''); rest = m2[2].trim();
    const open = await openOrders();
    if (open.length !== 1) return `Please start with the order number, e.g. "${open[0]?.order_number ?? 123} ${word}".`;
    num = open[0].order_number;
  }
  // "out for delivery" typed in full
  if (word === 'out' && /^for\s+delivery/i.test(rest)) rest = rest.replace(/^for\s+delivery\s*/i, '');

  const action = word ? ACTIONS[word] : 'details';
  if (!action) return `I don't know "${word}".\n\n${commandHelp(num ?? 123)}`;

  const o = await orderByNumber(num!);
  if (!o) return `I can't find order #${num}. Send LIST to see open orders.`;
  // Offline (counter/phone) orders may be delivered first and paid later; every other order must be paid.
  const payLater = o.channel === 'offline' && o.payment_status === 'pending' && o.status !== 'cancelled';
  if (o.payment_status !== 'paid' && !payLater) return `Order #${num} isn't paid yet (${o.payment_status}). Nothing to deliver.`;

  // Per order: Delhivery (courier mode) unless the team chose Rapido / local delivery for it
  const rapido = o.courier === 'rapido';
  const courier = (await courierOn()) && !rapido;
  const now = new Date().toISOString();
  const actor = phone;
  const ack = async () => {
    if (!o.logistics_acked_at) {
      await db.from('shop_orders').update({ logistics_acked_at: now }).eq('id', o.id);
      await event(o, actor, 'acked');
    }
  };

  if (action === 'details') { await ack(); const rxt = await rxBlock(o); return `${orderCard(o, courier)}${rxt ? `\n\n${rxt}` : ''}\n\n${commandHelp(o.order_number)}`; }
  if (action === 'ack') {
    await ack();
    if (isPickup(o)) return `Thanks. Order #${num} is a store pickup. Reply "${num} packed" when it's ready and the customer will be told to collect it.`;
    if (courier) return `Thanks. Order #${num} ships by Delhivery. Pack it and reply "${num} packed" for the label.`;
    return `Thanks. Order #${num} is with you.${o.promised_date ? ` It's on the ${prettyDate(o.promised_date)} run.` : ` When will it reach? Reply "${num} eta tomorrow" or a date.`}`;
  }

  if (action === 'label') {
    if (isPickup(o)) return `#${num} is a store pickup, no courier label needed.`;
    if (!o.awb) return `#${num} has no Delhivery shipment yet. Reply "${num} packed" once it's packed.`;
    const r = await callDelhivery({ event: 'ship', order_id: o.id });
    if (r?.label_url) { if (phone.startsWith('+')) await sendText(phone, `Label for #${num} (AWB ${o.awb})`, o.id, r.label_url).catch(() => null); return `Label for #${num} (AWB ${o.awb}): ${r.label_url}`; }
    return `Couldn't fetch the label for #${num} (${r?.error ?? r?.label_error ?? 'unknown'}). Print it from the Delhivery One app: search AWB ${o.awb}.`;
  }

  if (o.delivery_status === 'delivered' && action !== 'issue') return `Order #${num} is already marked ${isPickup(o) ? 'collected' : 'delivered'}. If something is wrong, send "${num} issue <details>".`;
  if (o.delivery_status === 'cancelled' && action !== 'issue') return `Order #${num} is cancelled.`;

  await ack();

  if (action === 'rapido' || action === 'delhivery') {
    if (isPickup(o)) return `#${num} is a store pickup, no delivery partner needed.`;
    if (o.awb) return `#${num} is already booked with Delhivery (AWB ${o.awb}). Cancel that AWB in the Delhivery One app first, then reply "${num} issue switch to Rapido".`;
    await db.from('shop_orders').update({ courier: action === 'rapido' ? 'rapido' : null, courier_error: null, courier_status: null, updated_at: now }).eq('id', o.id);
    await event(o, actor, action === 'rapido' ? 'courier_rapido' : 'courier_delhivery');
    return action === 'rapido'
      ? `#${num} goes by Rapido. Pack it, book the Rapido, then reply "${num} out" when the rider leaves and "${num} delivered" once it reaches.`
      : `#${num} goes by Delhivery. Pack it and reply "${num} packed" for the label.` + (payLater ? ' Note: Delhivery only ships paid orders, so mark it paid first.' : '');
  }

  if (action === 'rx') {
    if (!o.prescription_id) return `Order #${num} has no prescription attached.`;
    const ok = /^(ok|okay|valid|good|fine|yes|verified|checked)\b/i.test(rest);
    const bad = /^(bad|no|invalid|wrong|reject|rejected|fake|expired)\b/i.test(rest);
    if (!ok && !bad) return `Reply "${num} rx ok" if the prescription is valid, or "${num} rx bad <reason>".`;
    const reason = rest.replace(/^\S+\s*/, '');
    await db.from('shop_orders').update({ rx_status: ok ? 'verified' : 'rejected', updated_at: now }).eq('id', o.id);
    await swallow(db.from('shop_prescriptions').update({ status: ok ? 'verified' : 'rejected', checked_by: actor, checked_at: now, note: reason || null }).eq('id', o.prescription_id));
    await event(o, actor, ok ? 'rx_verified' : 'rx_rejected', { note: reason });
    if (ok) return `Prescription for #${num} marked valid ✅ Go ahead and pack.`;
    await escalate(`Prescription REJECTED on order #${num}: ${reason || '(no reason)'}. Call the customer; cancel and refund if needed.`);
    return `Prescription for #${num} marked rejected. Don't pack it. Kush/the team has been alerted to call the customer and refund if needed.`;
  }

  if (o.rx_status === 'received' && ['packed', 'shipped', 'out_for_delivery', 'delivered'].includes(action)) {
    return `Order #${num} has a prescription that hasn't been checked yet. Check it first, then reply "${num} rx ok".\n\n${await rxBlock(o)}`;
  }
  if (o.rx_status === 'rejected' && ['packed', 'shipped', 'out_for_delivery', 'delivered'].includes(action)) {
    return `Order #${num}'s prescription was rejected, so it shouldn't go out. If that was a mistake, reply "${num} rx ok".`;
  }

  if (action === 'eta') {
    const d = parseDate(rest);
    if (!d) return `Which date? e.g. "${num} eta tomorrow" or "${num} eta 15/10".`;
    await db.from('shop_orders').update({ promised_date: d, updated_at: now }).eq('id', o.id);
    await event(o, actor, 'eta', { date: d });
    const c = await notifyCustomer({ ...o, promised_date: d }, `eta:${d}`,
      `Update on your Mylopaws order #${num}: it should reach you by ${prettyDate(d)}. We'll message you when it's on the way.`);
    return `Saved: #${num} by ${prettyDate(d)}.` + (c.sent ? ' Customer told.' : customerFallback(o, c.why));
  }

  if (action === 'issue') {
    await db.from('shop_orders').update({ logistics_issue: rest || 'issue reported', updated_at: now }).eq('id', o.id);
    await event(o, actor, 'issue', { note: rest });
    await escalate(`Logistics issue on order #${num}: ${rest || '(no details)'}`);
    return `Noted the issue on #${num}. Kush/the team has been alerted. The customer has not been messaged.`;
  }

  if (action === 'cancel') {
    await db.from('shop_orders').update({ delivery_status: 'cancelled', status: 'cancel_requested', logistics_issue: rest || 'cancelled by logistics', updated_at: now }).eq('id', o.id);
    await event(o, actor, 'cancelled', { reason: rest });
    await escalate(`Order #${num} cancelled by logistics: ${rest || '(no reason)'}. Refund and customer message needed.${o.awb ? ` Also cancel Delhivery AWB ${o.awb} in the Delhivery One app.` : ''}`);
    return `#${num} marked cancelled. The team will refund and message the customer.` + (o.awb ? ` Don't hand the parcel to Delhivery (AWB ${o.awb}).` : '');
  }

  // status moves
  const status = action; // packed | shipped | out_for_delivery | delivered
  if ((RANK[status] ?? 0) < (RANK[o.delivery_status] ?? 0)) {
    return `#${num} is already ${String(o.delivery_status).replace(/_/g, ' ')}. Send "${num} issue <details>" if that's wrong.`;
  }
  const patch: Record<string, unknown> = { delivery_status: status, updated_at: now };
  let eta: string | null = null;
  if (status === 'shipped') {
    patch.shipped_at = now;
    const url = rest.match(/https?:\/\/\S+/)?.[0];
    if (url) patch.tracking_url = url;
    // Delhivery AWB typed on its own, or inside a Delhivery tracking link: save it so tracking sync picks it up
    const awbM = (url && /delhivery\.com/i.test(url) ? url.match(/(\d{10,16})/) : null) ?? rest.replace(/https?:\/\/\S+/, '').trim().match(/^(\d{10,16})\b/);
    if (awbM && !o.awb) {
      patch.awb = awbM[1]; patch.courier = 'delhivery'; patch.courier_status = 'Manifested';
      if (!url) patch.tracking_url = `https://www.delhivery.com/track-v2/package/${awbM[1]}`;
    }
    const leftover = rest.replace(/https?:\/\/\S+/, '').replace(/^\d{10,16}\b/, '').replace(/^\s*eta\s*/i, '').trim();
    eta = leftover ? parseDate(leftover) : null;
    if (eta) patch.promised_date = eta;
  }
  if (status === 'delivered') { patch.delivered_at = now; patch.status = payLater ? 'awaiting_payment' : 'completed'; }
  // only move forward, even if two updates arrive at once
  const allowed = Object.keys(RANK).filter((k) => k !== 'cancelled' && RANK[k] <= RANK[status]);
  const { data: upd } = await db.from('shop_orders').update(patch).eq('id', o.id).in('delivery_status', allowed).select('id');
  if (!upd?.length) return `#${num} was updated by another message just now. Send "${num}" to see where it stands.`;
  await event(o, actor, status, { tracking_url: patch.tracking_url ?? null, eta });

  const o2 = { ...o, ...patch };
  const promised = (o2.promised_date as string | null) ? ` It should reach you by ${prettyDate(o2.promised_date as string)}.` : '';
  let msg = '';
  if (isPickup(o2)) {
    const st = await store();
    if (status === 'packed') msg = `Your Mylopaws order #${num} is packed and ready to collect from ${st.name}.` + (st.map ? ` Directions: ${st.map}` : '') + ` Just show this message at the counter.`;
    else if (status === 'delivered') msg = `Thanks for collecting your Mylopaws order #${num}! Hope your pet loves it. If anything isn't right, just reply here.`;
    else return `#${num} marked ${status.replace(/_/g, ' ')}. (Pickup order: the customer is told when you mark it packed.)`;
    const c = await notifyCustomer(o2, status, msg);
    return `#${num} marked ${status === 'delivered' ? 'collected' : 'ready for pickup'}.` + (c.sent ? ' Customer told.' : customerFallback(o2, c.why));
  }
  if (status === 'packed') {
    if (courier && payLater) return `#${num} marked packed. It isn't paid yet, and Delhivery only ships paid orders: mark it paid to book Delhivery, or reply "${num} rapido" to send it by Rapido.`;
    if (courier) return await shipByCourier(o2, phone, actor);
    return `#${num} marked packed.`; // customers aren't messaged for packing
  }
  if (status === 'shipped') msg = `Good news! Your Mylopaws order #${num} is on its way.${promised}` + (o2.tracking_url ? ` Track it here: ${o2.tracking_url}` : '');
  if (status === 'out_for_delivery') msg = rapido ? `Your Mylopaws order #${num} is on its way with a Rapido rider and should reach you shortly. Please keep your phone handy.` : `Your Mylopaws order #${num} is out for delivery today. Please keep your phone handy.`;
  if (status === 'delivered') msg = `Your Mylopaws order #${num} has been delivered. Hope your pet loves it! If anything isn't right, just reply here and our team will help.`;
  const c = await notifyCustomer(o2, status, msg);
  return `#${num} marked ${status.replace(/_/g, ' ')}.` + (c.sent ? ' Customer told.' : customerFallback(o2, c.why));
}

// deno-lint-ignore no-explicit-any
function customerFallback(o: any, why?: string): string {
  if (why === 'already sent') return ' (Customer was already told.)';
  const phone = o.customer_phone ? e164(o.customer_phone) : null;
  return ` Couldn't message the customer (${why ?? 'unknown'}).` + (phone ? ` Please call or SMS them: ${phone}` : '');
}

async function escalate(text: string) {
  // app_config.logistics_escalation_phones, else ops_alert_phones; never the logistics staff themselves
  const v = (await conf('logistics_escalation_phones')) ?? (await conf('ops_alert_phones'));
  const staff = new Set((await staffList()).map((s) => s.phone));
  const phones = (Array.isArray(v) ? v : []).map((p: string) => e164(p)).filter((p: string) => p && !staff.has(p));
  // Ops numbers are rarely inside their 24 h window, so outside it the escalation goes as the update template.
  for (const p of phones.slice(0, 3)) await sendCustomerWA(p, text);
}

// ── Delhivery tracking → order status (pg_cron) ───────────────────
async function courierSync() {
  const r = await callDelhivery({ event: 'track' });
  if (!r?.ok) return { skipped: r?.skipped ?? r?.error ?? 'track_failed' };
  const applied: unknown[] = [];
  // deno-lint-ignore no-explicit-any
  for (const ch of (r.changes ?? []) as any[]) {
    let body = '';
    if (ch.mapped === 'out_for_delivery') body = `${ch.order_number} out`;
    else if (ch.mapped === 'delivered') body = `${ch.order_number} delivered`;
    else if (ch.mapped === 'issue') body = `${ch.order_number} issue Delhivery status: ${ch.status}`;
    else continue; // 'shipped' is set when the label is made
    applied.push({ order: ch.order_number, status: ch.status, reply: await handleStaffMessage('delhivery', body) });
  }
  return { ok: true, checked: r.checked, applied };
}

// ── reminders (pg_cron) ───────────────────────────────────────────────
async function sweep() {
  const h = hourIST();
  if (h < 8 || h >= 21) return { skipped: 'quiet_hours' };
  const staff = await staffList();
  if (!staff.length) return { skipped: 'no_staff' };
  const courier = await courierOn();
  const now = Date.now();
  const { data: rows } = await db.from('shop_orders').select(ORDER_COLS + ', logistics_reminded_at')
    .eq('payment_status', 'paid')
    .not('delivery_status', 'in', '(delivered,cancelled)')
    .not('logistics_alerted_at', 'is', null)
    .limit(50);
  const today = ymd(todayIST());
  // deno-lint-ignore no-explicit-any
  const due: { o: any; why: string }[] = [];
  for (const o of rows ?? []) {
    const last = o.logistics_reminded_at ? new Date(o.logistics_reminded_at).getTime() : 0;
    if (now - last < REMIND_EVERY_MIN * 60000) continue;
    if (courier && o.awb) continue; // Delhivery has it; tracking sync updates status
    if (!o.logistics_acked_at && now - new Date(o.logistics_alerted_at).getTime() > ACK_REMIND_AFTER_MIN * 60000 && o.logistics_reminders < MAX_REMINDERS) {
      due.push({ o, why: 'not acknowledged yet' });
    } else if (courier && o.fulfilment !== 'pickup' && o.delivery_status !== 'shipped' && now - new Date(o.paid_at ?? o.created_at).getTime() > 4 * 3600000 && o.logistics_reminders < MAX_REMINDERS) {
      due.push({ o, why: 'not packed for Delhivery yet' });
    } else if (!courier && o.logistics_acked_at && o.fulfilment !== 'pickup' && !o.promised_date && o.logistics_reminders < MAX_REMINDERS) {
      due.push({ o, why: 'no delivery date yet' });
    } else if (o.fulfilment === 'pickup' && o.delivery_status === 'processing' && now - new Date(o.paid_at ?? o.created_at).getTime() > 3 * 3600000 && o.logistics_reminders < MAX_REMINDERS) {
      due.push({ o, why: 'pickup not packed yet' });
    } else if (!courier && o.fulfilment !== 'pickup' && o.promised_date && o.promised_date < today && last < new Date(today + 'T00:00:00+05:30').getTime()) {
      due.push({ o, why: `was due ${prettyDate(o.promised_date)}` });
    }
  }
  if (!due.length) return { ok: true, reminded: 0 };
  const lines = due.map(({ o, why }) => `#${o.order_number} · ${inr(o.total)} · ${why}`).join('\n');
  const text = `Reminder: these orders need an update\n${lines}\n\nReply e.g. "${due[0].o.order_number} ok", "${due[0].o.order_number} packed" or "${due[0].o.order_number} delivered".`;
  for (const st of staff) {
    if (inWindow(st)) await sendText(st.phone, text);
    else {
      const o = due[0].o;
      await sendTemplate(st.phone, { '1': String(o.order_number), '2': inr(o.total), '3': due.length > 1 ? `${due.length} orders need an update` : `needs an update (${due[0].why})` }, `Reminder: ${due.length} order(s) need an update`);
    }
  }
  const nowIso = new Date().toISOString();
  for (const { o } of due) {
    await db.from('shop_orders').update({ logistics_reminded_at: nowIso, logistics_reminders: (o.logistics_reminders ?? 0) + 1 }).eq('id', o.id);
  }
  if (due.some(d => d.o.logistics_reminders + 1 >= MAX_REMINDERS && !d.o.logistics_acked_at)) {
    await escalate(`Logistics hasn't acknowledged: ${due.filter(d => !d.o.logistics_acked_at).map(d => '#' + d.o.order_number).join(', ')}`);
  }
  return { ok: true, reminded: due.length };
}

// ── Twilio signature ──────────────────────────────────────────────
async function twilioValid(req: Request, params: URLSearchParams): Promise<boolean> {
  const token = Deno.env.get('TWILIO_AUTH_TOKEN');
  const sig = req.headers.get('x-twilio-signature');
  if (!token || !sig) return false;
  const u = new URL(req.url);
  const url = SELF_URL + u.search;
  const keys = [...new Set([...params.keys()])].sort();
  let data = url;
  for (const k of keys) for (const v of params.getAll(k)) data += k + v;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(token), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
  const expected = btoa(String.fromCharCode(...mac));
  return expected === sig;
}

async function inboundFromStaff(fromRaw: string, body: string): Promise<string | null> {
  const phone = e164(fromRaw);
  const { data: st } = await db.from('logistics_staff').select('phone, name, active').eq('phone', phone).maybeSingle();
  await logMsg({ direction: 'in', phone, body: st?.active ? String(body ?? '').slice(0, 1000) : '[non-staff message, not logged]', provider: 'inbound', status: st?.active ? 'staff' : 'ignored' });
  if (!st?.active) return null; // not on the allowlist: ignore silently
  await db.from('logistics_staff').update({ last_inbound_at: new Date().toISOString() }).eq('phone', phone);
  let reply: string;
  try { reply = await handleStaffMessage(phone, body); }
  catch (e) { console.error('staff message error', e); reply = 'Sorry, something went wrong. Please try again or message Kush.'; }
  await sendText(phone, reply);
  return reply;
}

// ── HTTP ──────────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('ok');
  const ctype = req.headers.get('content-type') ?? '';
  try {
    // Twilio inbound WhatsApp
    if (ctype.includes('application/x-www-form-urlencoded')) {
      const raw = await req.text();
      const params = new URLSearchParams(raw);
      if (!(await twilioValid(req, params))) return new Response('forbidden', { status: 403 });
      const reply = await inboundFromStaff(params.get('From') ?? '', params.get('Body') ?? '');
      if (reply === null) {
        // Not logistics staff: this number is shared, so hand the message to its previous webhook unchanged.
        const pass = String((await conf('logistics_passthrough_url')) ?? '').trim();
        if (pass) {
          try {
            const fwd = await fetch(pass, {
              method: 'POST',
              headers: { 'Content-Type': ctype, 'X-Twilio-Signature': req.headers.get('x-twilio-signature') ?? '' },
              body: raw,
              signal: AbortSignal.timeout(12000),
            });
            const t = await fwd.text();
            return new Response(t, { status: fwd.status, headers: { 'Content-Type': fwd.headers.get('content-type') ?? 'text/xml' } });
          } catch (e) { console.error('passthrough failed', e); }
        }
      }
      return new Response('<Response></Response>', { headers: { 'Content-Type': 'text/xml' } });
    }

    // Internal events
    const secret = String((await conf('ops_alert_secret')) ?? '');
    if (!secret || req.headers.get('x-alert-secret') !== secret) return json({ error: 'unauthorized' }, 401);
    const ev = await req.json();
    if (ev.event === 'new_order') return json(await handleNewOrder(String(ev.order_id)));
    if (ev.event === 'sweep') return json(await sweep());
    if (ev.event === 'run') return json(await runEvent(ev.force === true));
    if (ev.event === 'run_preview') return json(await runSheet());
    if (ev.event === 'courier_sync') return json(await courierSync());
    if (ev.event === 'ops_command') {
      const actor = 'ops:' + String(ev.actor ?? 'staff').slice(0, 60);
      return json({ reply: await handleStaffMessage(actor, String(ev.body ?? '')) });
    }
    if (ev.event === 'simulate_inbound') return json({ reply: await inboundFromStaff(String(ev.from), String(ev.body ?? '')) });
    return json({ error: 'unknown event' }, 400);
  } catch (e) {
    console.error('logistics-bot error', e);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});


