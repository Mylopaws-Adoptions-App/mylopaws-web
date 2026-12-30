import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  razorpay-webhook: the source of truth for payment. Verifies X-Razorpay-Signature (HMAC-SHA256 of the raw body),
 *  then marks the payments row and the order. verify_jwt is OFF: the signature is the auth.
 *  Events: payment.captured, payment.failed, payment_link.paid.
 *  v24: a late "failed" can never undo a paid booking; a database error returns 500 so Razorpay retries;
 *       every event (and every bad signature) is logged in webhook_debug; double payments and payments on
 *       cancelled orders are queued as note 'payment_alert' (shop-payments sends those to Kush on WhatsApp).
 *  v34: a Payment Link has its own Razorpay order id, so payment.captured for a link did not match the shop order and
 *       waited for the 15-minute check (orders #25, #32). Now matched through the link itself (findByLink).
 */
const ORDER_TABLE: Record<string, string> = { travel: 'orders', dermacare: 'dermacare_orders' };
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

async function hmacHex(secret: string, body: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function log(note: string, body: unknown) {
  try { await db.from('webhook_debug').insert({ fn: 'razorpay-webhook', note, body }); } catch { /* best effort */ }
}
/** Queue a WhatsApp alert for Kush, once per key. */
async function alert(key: string, text: string) {
  try {
    const { data } = await db.from('webhook_debug').select('note').in('note', ['payment_alert', 'payment_alert_sent']).eq('body->>key', key).limit(1);
    if (!data?.length) await log('payment_alert', { key, text });
  } catch { /* best effort */ }
}
// deno-lint-ignore no-explicit-any
function must<T extends { error: any }>(r: T): T { if (r.error) throw new Error(r.error.message ?? String(r.error)); return r; }

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

/** Mark a shop order paid. Returns true when this call changed it. */
async function payShop(so: Row, paymentId: string | null, paise: number, extra: Row = {}): Promise<boolean> {
  if (so.payment_status === 'paid') {
    if (paymentId && so.razorpay_payment_id && so.razorpay_payment_id !== paymentId) {
      await alert(`double:${paymentId}`, `Order #${so.order_number} was paid TWICE (second payment ${paymentId}, Rs ${paise / 100}). Please check and refund the extra one in Razorpay.`);
    }
    return false;
  }
  const now = new Date().toISOString();
  const amountOk = Math.round(Number(so.total) * 100) === paise;
  const { data } = must(await db.from('shop_orders').update({
    payment_status: 'paid', status: amountOk ? 'confirmed' : 'review_amount_mismatch', razorpay_payment_id: paymentId, paid_at: now, updated_at: now, ...extra,
  }).eq('id', so.id).neq('payment_status', 'paid').select('id'));
  if (!data?.length) return false;
  if (!amountOk) await alert(`amount:${so.id}`, `Order #${so.order_number}: customer paid Rs ${paise / 100} but the order total is Rs ${so.total}. Please check before packing.`);
  if (so.delivery_status === 'cancelled' || so.status === 'cancelled') await alert(`cancelled:${so.id}`, `Order #${so.order_number} was already cancelled, but the customer has now paid Rs ${paise / 100}. Reopen it or refund.`);
  return true;
}
/** The customer paid through a Payment Link: find the shop order that link belongs to. Never throws (the 15-minute check is the backup). */
async function findByLink(pay: Row): Promise<Row | null> {
  try {
    const noted = String(pay.notes?.shop_order_id ?? '');
    if (/^[0-9a-f-]{36}$/i.test(noted)) {
      const { data } = must(await db.from('shop_orders').select(SHOP).eq('id', noted).maybeSingle());
      if (data) return data;
    }
    // same amount, has a link, recent: ask Razorpay which link this payment belongs to
    const { data: rows } = must(await db.from('shop_orders').select(`${SHOP}, razorpay_payment_link_id`).not('razorpay_payment_link_id', 'is', null)
      .eq('total', Number(pay.amount) / 100).gte('created_at', new Date(Date.now() - 60 * 86400000).toISOString()).order('created_at', { ascending: false }).limit(10));
    const auth = 'Basic ' + btoa(`${Deno.env.get('RAZORPAY_KEY_ID')}:${Deno.env.get('RAZORPAY_KEY_SECRET')}`);
    for (const o of (rows ?? []) as Row[]) {
      const r = await fetch(`https://api.razorpay.com/v1/payment_links/${o.razorpay_payment_link_id}`, { headers: { Authorization: auth }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) { await log('link_lookup_error', { payment: pay.id, order: o.order_number, http: r.status }); continue; }
      const pl: Row = await r.json();
      if ((pl.order_id && pl.order_id === pay.order_id) || (pl.payments ?? []).some((x: Row) => x.payment_id === pay.id)) return o;
    }
  } catch (e) { await log('link_lookup_error', { payment: pay.id, message: String((e as Error)?.message ?? e).slice(0, 200) }); }
  return null;
}

/** Orders placed in chat get their "payment received" message from the bot. */
async function confirmInChat(so: Row) {
  if (!['whatsapp', 'instagram', 'chat'].includes(String(so.channel))) return;
  try {
    const { data: k } = await db.from('app_config').select('value').eq('key', 'wa_bot_key').maybeSingle();
    if (!k?.value) return;
    const fn = (so.contact_id || so.channel === 'instagram' || so.channel === 'chat') ? 'shop-agent' : 'wa-bot';
    await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/${fn}?key=${encodeURIComponent(String(k.value))}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event: 'shop_order_paid', order_id: so.id }),
    });
  } catch (e) { console.error('chat confirm failed', e); }
}
const SHOP = 'id, order_number, total, status, payment_status, delivery_status, razorpay_payment_id, channel, contact_id';

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return new Response('ok');
  const raw = await req.text();
  const secret = Deno.env.get('RAZORPAY_WEBHOOK_SECRET') ?? '';
  const signature = req.headers.get('x-razorpay-signature') ?? '';
  if (!secret || !safeEq(signature, await hmacHex(secret, raw))) {
    if (signature) {
      await log('bad_signature', { event_id: req.headers.get('x-razorpay-event-id'), secret_set: !!secret });
      if (req.headers.get('x-razorpay-event-id')) await alert(`badsig:${new Date().toISOString().slice(0, 10)}`, 'Razorpay is calling our webhook but the webhook secret does not match. Payments are still caught by the 15-minute check. Please re-enter the same secret in Razorpay and Supabase.');
    }
    return new Response('bad signature', { status: 401 });
  }
  try {
    const event = JSON.parse(raw);
    const pay: Row | undefined = event.payload?.payment?.entity;
    await log(String(event.event), { payment: pay?.id ?? null, order: pay?.order_id ?? null, amount: pay?.amount ?? null, link: event.payload?.payment_link?.entity?.id ?? null });

    if (event.event === 'payment_link.paid') {
      const pl: Row | undefined = event.payload?.payment_link?.entity;
      if (!pl?.id) return new Response('ok');
      let { data: so } = must(await db.from('shop_orders').select(SHOP).eq('razorpay_payment_link_id', pl.id).maybeSingle());
      // an older reminder link that was since replaced still carries the order id in its notes
      if (!so && pl.notes?.shop_order_id) so = must(await db.from('shop_orders').select(SHOP).eq('id', pl.notes.shop_order_id).maybeSingle()).data;
      if (so && await payShop(so, pay?.id ?? null, Number(pl.amount_paid ?? pay?.amount), { razorpay_order_id: pay?.order_id ?? pl.order_id ?? null })) await confirmInChat(so);
      return new Response('ok');
    }

    if ((event.event === 'payment.captured' || event.event === 'payment.failed') && pay?.order_id) {
      const paid = event.event === 'payment.captured';
      const now = new Date().toISOString();
      const { data: row } = must(await db.from('payments').select('customer_id, order_type, order_id, amount, status').eq('razorpay_order_id', pay.order_id).maybeSingle());

      if (row) {
        if (row.status === 'paid' || row.status === 'refunded') return new Response('ok'); // already settled: a late "failed" must not undo it
        must(await db.from('payments').update({ razorpay_payment_id: pay.id, status: paid ? 'paid' : 'failed', updated_at: now }).eq('razorpay_order_id', pay.order_id).not('status', 'in', '(paid,refunded)'));
        const table = ORDER_TABLE[row.order_type];
        if (table) must(await db.from(table).update({ payment_status: paid ? 'paid' : 'failed' }).eq('id', row.order_id).neq('payment_status', 'paid'));
        if (paid && row.customer_id) {
          try {
            const { data: tokens } = await db.from('push_tokens').select('expo_token').eq('user_id', row.customer_id);
            if (tokens?.length) {
              await fetch('https://exp.host/--/api/v2/push/send', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(tokens.map((t: Row) => ({ to: t.expo_token, title: 'Payment received 🐾', body: `₹${row.amount} received for your ${row.order_type} booking #${row.order_id}. We're on it!` }))),
              });
            }
          } catch (e) { console.error('push failed', e); }
        }
        return new Response('ok');
      }

      const { data: so } = must(await db.from('shop_orders').select(SHOP).eq('razorpay_order_id', pay.order_id).maybeSingle());
      const viaLink = !so && paid ? await findByLink(pay) : null;
      if (viaLink) {
        if (await payShop(viaLink, pay.id, Number(pay.amount), { razorpay_order_id: pay.order_id })) await confirmInChat(viaLink);
      } else if (so && paid) await payShop(so, pay.id, Number(pay.amount));
      else if (so) must(await db.from('shop_orders').update({ payment_status: 'failed', updated_at: now }).eq('id', so.id).neq('payment_status', 'paid'));
    }
    return new Response('ok');
  } catch (e) {
    console.error('razorpay-webhook', e);
    await log('error', { message: String((e as Error)?.message ?? e).slice(0, 300) });
    return new Response('error', { status: 500 }); // Razorpay retries
  }
});
