import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  wa-front: front desk for customer WhatsApp messages. Twilio -> logistics-bot -> THIS -> shop-agent (the shopping bot).
 *  Why: shop-agent only sees orders placed inside that chat (contact_id wa:...). Website, app and offline orders sit in the same
 *  shop_orders table with another contact_id, so it told a paying website customer "no orders found" (order #32, Dec 2026).
 *  Here orders are found by the sender's WhatsApp number (verified by WhatsApp):
 *    - order status / "I have paid" questions: answered from the order record.
 *    - "cancel my order": handed to the team, never cancelled or refunded automatically.
 *    - everything else: passed to shop-agent unchanged, with the order record added to its memory.
 *  Customers with only WhatsApp orders, or none, go straight through. Any error here also goes straight through.
 *  Switch / rollback: app_config.logistics_passthrough_url (this function, or shop-agent directly). Auth: ?key=<wa_bot_key>.
 */
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const DAY = 86400000;
const NOTE = '[Order record from Mylopaws, not typed by the customer]';
const inr = (n: unknown) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
const xml = (inner = '') => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${inner}</Response>`, { headers: { 'Content-Type': 'text/xml' } });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function intent(body: string, payload: string, numbers: number[]): 'status' | 'cancel' | null {
  const t = body.toLowerCase().replace(/[^\p{L}\p{N}#\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (payload) return payload === 'status' ? 'status' : null;
  const names = numbers.some((n) => new RegExp(`(#|order (no |number )?#?)${n}\\b`).test(t));
  if (/\bcancel(led|ling)?\b/.test(t) && (names || /\b(order|it|this|delivery)\b/.test(t) || t === 'cancel')) return 'cancel';
  const what = '(order|delivery|parcel|package|courier)', ask = '(where|when|status|track|tracking|kab|kahan|update|reach|arrive|arriving|coming|received|delivered)';
  if (names || /^(status|track|tracking)$/.test(t)) return 'status';
  if (new RegExp(`\\b${ask}\\b.*\\b${what}\\b|\\b${what}\\b.*\\b${ask}\\b`).test(t)) return 'status';
  if (/\bmy (order|parcel|package)\b/.test(t)) return 'status';
  if (/\b(i|have|already|just) (have |already |just )*paid\b|\bpayment (is |has been )?(done|made|completed|complete|successful)\b/.test(t)) return 'status';
  return null;
}

const itemsOf = (o: Row) => (Array.isArray(o.items) ? o.items : []).map((i: Row) => `${i.qty} x ${i.title}`).join(', ').slice(0, 200);
const isUnpaid = (o: Row) => o.payment_status !== 'paid' && o.status === 'awaiting_payment';
const isCancelled = (o: Row) => ['cancelled', 'cancel_requested'].includes(o.status) || o.delivery_status === 'cancelled';
const isDone = (o: Row) => o.delivery_status === 'delivered' || o.status === 'completed';

function where(o: Row): string {
  if (isCancelled(o)) return 'This order is cancelled.' + (o.payment_status === 'paid' ? ' Our team can confirm the refund.' : '');
  if (o.fulfilment === 'digital') return 'This is a digital item, sent on WhatsApp or email after payment.';
  const pickup = o.fulfilment === 'pickup';
  if (isDone(o)) return pickup ? 'Collected.' : 'Delivered.';
  if (isUnpaid(o)) return pickup ? 'Set for store pickup, once paid.' : 'We send it out once it is paid.';
  if (pickup) return "Store pickup from our HSR Layout store. We'll message you here when it's ready to collect.";
  const st = String(o.delivery_status);
  if (st === 'shipped') return 'Shipped.' + (o.tracking_url ? ` Track it: ${o.tracking_url}` : '');
  if (st === 'out_for_delivery') return 'Out for delivery. Please keep your phone handy.';
  const today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  const day = o.promised_date && o.promised_date >= today ? ` Expected ${new Date(o.promised_date + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}.` : '';
  return (st === 'packed' ? 'Packed and ready to go out.' : 'Being prepared for delivery.') + day;
}
function money(o: Row): string {
  if (isCancelled(o)) return '';
  if (o.payment_status === 'paid') return 'Payment: received ✅';
  if (o.channel === 'offline') return 'Payment: our team will collect it.';
  return "Payment: we haven't received it yet." + (isUnpaid(o) && o.payment_link_url ? ` Pay here: ${o.payment_link_url}` : '') + " Just paid? It shows here within a few minutes.";
}
const card = (o: Row) => [`Order #${o.order_number}: ${itemsOf(o)} (${inr(o.total)})`, money(o), where(o)].filter(Boolean).join('\n');

export function statusReply(orders: Row[]): string {
  const live = orders.filter((o) => !isCancelled(o) && !isDone(o));
  const show = (live.length ? live : orders).slice(0, 2);
  const pickup = show.some((o) => o.fulfilment === 'pickup' && !isCancelled(o) && !isDone(o));
  return show.map(card).join('\n\n') + (pickup ? '\n\nWanted home delivery instead, or need help? Reply "talk to a person".' : '\n\nNeed help with it? Reply "talk to a person".');
}
export function memoryNote(orders: Row[]): string {
  return `${NOTE} This customer's orders from our website, app or team: ` + orders.filter((o) => !String(o.contact_id ?? '').startsWith('wa:')).slice(0, 3).map((o) => card(o).replace(/\n/g, ' ')).join(' | ') +
    ' The order_status and cancel_order tools cannot see these orders, so rely on this record. Never sell the customer the same item again as if they had not ordered it. For changes, cancellation, refunds or home delivery of a pickup order, call hand_to_human.';
}

async function findOrders(from: string): Promise<Row[]> {
  const p = from.slice(-10);
  if (!/^91[6-9]\d{9}$/.test(from)) return [];
  const { data, error } = await db.from('shop_orders')
    .select('order_number, contact_id, items, total, status, payment_status, delivery_status, fulfilment, channel, tracking_url, promised_date, payment_link_url, created_at')
    .in('customer_phone', [p, '91' + p, '+91' + p]).neq('status', 'test')
    .gte('created_at', new Date(Date.now() - 60 * DAY).toISOString()).order('created_at', { ascending: false }).limit(10);
  if (error) throw new Error(error.message);
  // an unpaid checkout older than 10 days is no longer "their order"
  return (data ?? []).filter((o: Row) => !(isUnpaid(o) && Date.now() - Date.parse(o.created_at) > 10 * DAY));
}

/** Returns a finished reply, or null to pass the message to shop-agent. */
async function frontDesk(form: URLSearchParams): Promise<Response | null> {
  const from = (form.get('From') ?? '').replace(/\D/g, '');
  const body = (form.get('Body') ?? '').trim();
  const payload = (form.get('ButtonPayload') ?? form.get('ListId') ?? '').trim();
  const orders = await findOrders(from);
  if (!orders.some((o) => !String(o.contact_id ?? '').startsWith('wa:'))) return null;

  const cid = `wa:${from}`;
  const { data: s } = await db.from('agent_sessions').select('state, history, draft').eq('contact_id', cid).maybeSingle();
  if (s?.state === 'human' || s?.state === 'opted_out') return null; // a person has this chat, or they left
  const history: Row[] = Array.isArray(s?.history) ? s!.history : [];
  const media = Number(form.get('NumMedia') ?? '0') > 0;
  const want = media || s?.draft?.cancel_pending ? null : intent(body, payload, orders.map((o) => Number(o.order_number)));

  if (!want) {
    const note = memoryNote(orders);
    if (s && !history.some((h) => h.content === note)) {
      await db.from('agent_sessions').update({ history: [...history.filter((h) => !String(h.content).startsWith(NOTE)), { role: 'user', content: note }].slice(-20) }).eq('contact_id', cid);
    }
    return null;
  }
  // a cancellation for an order placed in this chat is shop-agent's own flow
  const open = orders.filter((o) => !isCancelled(o) && !isDone(o));
  if (want === 'cancel' && !open.some((o) => !String(o.contact_id ?? '').startsWith('wa:'))) return null;

  const sid = form.get('MessageSid') ?? '';
  if (sid) {
    const { data: seen } = await db.from('webhook_debug').select('id').eq('fn', 'wa-front').eq('body->>sid', sid).limit(1);
    if (seen?.length) return xml();
  }
  const reply = want === 'status' ? statusReply(orders)
    : `I've found your order${open.length > 1 ? 's' : ''} ${open.slice(0, 3).map((o) => '#' + o.order_number).join(', ')} and passed your cancellation request to our team. They'll confirm it with you here (we work 9am to 8pm).`;
  const now = new Date().toISOString();
  const hist = [...history, { role: 'user', content: body || '[Customer tapped: Track my order]' }, { role: 'assistant', content: reply }].slice(-20);
  if (!s) await db.from('agent_sessions').upsert({ contact_id: cid, channel: 'whatsapp', name: (form.get('ProfileName') ?? '').slice(0, 80), phone: from, chatwoot_account_id: 0, chatwoot_conversation_id: 0 }, { onConflict: 'contact_id' });
  // state 'human' makes the database alert the team (trigger agent_sessions_handoff_alert)
  const { error } = await db.from('agent_sessions').update({ history: hist, updated_at: now, ...(want === 'cancel' ? { state: 'human' } : {}) }).eq('contact_id', cid);
  if (error) throw new Error(error.message);
  await db.from('chat_log').insert([
    { contact_id: cid, channel: 'whatsapp', dir: 'in', kind: payload ? 'tap' : 'text', text: (body || `[tapped ${payload}]`).slice(0, 2000) },
    { contact_id: cid, channel: 'whatsapp', dir: 'out', kind: 'text', text: reply },
  ]);
  await db.from('webhook_debug').insert({ fn: 'wa-front', note: want, body: { sid, orders: orders.map((o) => o.order_number).slice(0, 5) } });
  return xml(`<Message>${esc(reply)}</Message>`);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('ok');
  const key = new URL(req.url).searchParams.get('key') ?? '';
  const raw = await req.text();
  const ctype = req.headers.get('content-type') ?? '';
  try {
    const { data } = await db.from('app_config').select('value').eq('key', 'wa_bot_key').maybeSingle();
    if (!key || key !== data?.value) return new Response('Unauthorized', { status: 401 });
    if (ctype.includes('application/x-www-form-urlencoded')) {
      const done = await frontDesk(new URLSearchParams(raw));
      if (done) return done;
    }
  } catch (e) {
    console.error('wa-front', e);
    try { await db.from('webhook_debug').insert({ fn: 'wa-front', note: 'error', body: { message: String((e as Error)?.message ?? e).slice(0, 300) } }); } catch { /* best effort */ }
  }
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/shop-agent?key=${encodeURIComponent(key)}`, {
    method: 'POST', headers: { 'Content-Type': ctype }, body: raw,
  });
  return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': r.headers.get('content-type') ?? 'text/xml' } });
});
