import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  ops-cancel: finishes a cancelled shop order.
 *  Internal (x-alert-secret; DB trigger shop_orders_cancel_awb):
 *    {event:'awb_cancel', order_id}        cancel the Delhivery shipment of a cancelled order
 *  Staff (Authorization: Bearer <staff JWT>):
 *    {action:'awb_cancel', order_id}       same, any active staff
 *    {action:'refund', order_id, amount}   ADMIN ONLY: refund the full Razorpay payment and tell the customer.
 *                                          amount (rupees) is what the admin saw on the button and must match exactly.
 *    {action:'refund_done', order_id}      ADMIN ONLY: offline order, money given back by hand
 *  Both steps are safe to repeat: Razorpay is asked what is already refunded, Delhivery is asked for the live status.
 */
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const COLS = 'id, order_number, customer_name, customer_phone, total, status, payment_status, delivery_status, awb, courier, courier_status, razorpay_payment_id, channel';

function cors(req: Request) {
  const o = req.headers.get('origin') ?? '';
  const ok = /^https:\/\/(www\.)?mylopaws\.app$/.test(o) || /^http:\/\/localhost:\d+$/.test(o);
  return { 'Access-Control-Allow-Origin': ok ? o : 'https://www.mylopaws.app', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
}
async function conf(key: string): Promise<any> { // deno-lint-ignore-line no-explicit-any
  return (await db.from('app_config').select('value').eq('key', key).maybeSingle()).data?.value ?? null;
}
async function event(o: Row, actor: string, action: string, detail: Row) {
  try { await db.from('order_events').insert({ order_id: o.id, order_number: o.order_number, actor, action, detail }); } catch { /* best effort */ }
}
const isCancelled = (o: Row) => o.delivery_status === 'cancelled' || ['cancelled', 'cancel_requested'].includes(o.status);

// ── Delhivery ──
async function dl(method: string, path: string, body?: unknown): Promise<Row> {
  const st = (await conf('delhivery_settings')) ?? {};
  if (st.mode !== 'live') throw new Error('Delhivery is in test mode');
  const r = await fetch((st.env === 'staging' ? 'https://staging-express.delhivery.com' : 'https://track.delhivery.com') + path, {
    method, signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Token ${Deno.env.get('DELHIVERY_TOKEN') ?? ''}`, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j: Row; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 400) }; }
  if (!r.ok) throw new Error(`Delhivery ${r.status}: ${text.slice(0, 200)}`);
  return j;
}
async function liveStatus(awb: string): Promise<string> {
  const b = await dl('GET', `/api/v1/packages/json/?waybill=${encodeURIComponent(awb)}`);
  return String(b?.ShipmentData?.[0]?.Shipment?.Status?.Status ?? '');
}
async function cancelAwb(o: Row, actor: string): Promise<Row> {
  if (!o.awb || o.courier !== 'delhivery') return { ok: true, note: 'no_awb' };
  if (!isCancelled(o)) return { ok: false, error: 'The order is not cancelled' };
  if (/cancel/i.test(o.courier_status ?? '')) return { ok: true, note: 'already' };
  try {
    const res = await dl('POST', '/api/p/edit', { waybill: String(o.awb), cancellation: 'true' });
    const said = JSON.stringify(res);
    const live = await liveStatus(o.awb).catch(() => '');
    const okReply = res.status === true || String(res.status).toLowerCase() === 'true' || String(res.status).toLowerCase() === 'success';
    const ok = okReply || /cancel/i.test(live);
    await db.from('webhook_debug').insert({ fn: 'ops-cancel', note: ok ? 'awb_cancelled' : 'awb_cancel_failed', body: { order: o.order_number, awb: o.awb, res, live } });
    if (!ok) throw new Error(String(res.error ?? res.remark ?? res.message ?? said).slice(0, 200));
    await db.from('shop_orders').update({ courier_status: 'Cancelled', courier_error: null, updated_at: new Date().toISOString() }).eq('id', o.id);
    await event(o, actor, 'awb_cancelled', { awb: o.awb, live });
    return { ok: true, live };
  } catch (e) {
    const why = String((e as Error).message ?? e).slice(0, 200);
    await db.from('shop_orders').update({ courier_error: `AWB not cancelled: ${why}` }).eq('id', o.id);
    await event(o, actor, 'awb_cancel_failed', { awb: o.awb, why });
    return { ok: false, error: why };
  }
}

// ── Razorpay ──
async function rz(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Row> {
  const r = await fetch(`https://api.razorpay.com/v1${path}`, {
    method, signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Basic ' + btoa(`${Deno.env.get('RAZORPAY_KEY_ID')}:${Deno.env.get('RAZORPAY_KEY_SECRET')}`), 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.error?.description ?? `Razorpay ${r.status}`);
  return j;
}
async function tell(o: Row, text: string): Promise<boolean> {
  try {
    const p = String(o.customer_phone ?? '').replace(/\D/g, '').slice(-10);
    const sid = Deno.env.get('TWILIO_ACCOUNT_SID'), tok = Deno.env.get('TWILIO_AUTH_TOKEN'), tpl = String((await conf('wa_update_template_sid')) ?? '').trim();
    if (p.length !== 10 || !sid || !tok || !tpl) return false;
    const f = new URLSearchParams({ To: `whatsapp:+91${p}`, ContentSid: tpl, ContentVariables: JSON.stringify({ '1': text }) });
    const svc = Deno.env.get('TWILIO_WHATSAPP_MESSAGING_SERVICE_SID'), from = Deno.env.get('TWILIO_WHATSAPP_FROM');
    if (svc) f.set('MessagingServiceSid', svc); else if (from) f.set('From', from.startsWith('whatsapp:') ? from : `whatsapp:${from}`); else return false;
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: 'Basic ' + btoa(`${sid}:${tok}`), 'Content-Type': 'application/x-www-form-urlencoded' }, body: f.toString() });
    return r.ok;
  } catch { return false; }
}
async function refund(o: Row, amount: number, by: string): Promise<Row> {
  if (o.payment_status !== 'paid') return { error: 'This order was never paid' };
  if (o.status === 'cancelled') return { ok: true, already: true };
  if (o.status !== 'cancel_requested') return { error: 'Cancel the order first' };
  if (!o.razorpay_payment_id) return { error: 'Not paid through Razorpay. Give the money back by hand, then tap Refunded by hand.' };
  const p = await rz('GET', `/payments/${o.razorpay_payment_id}`);
  const left = Number(p.amount) - Number(p.amount_refunded ?? 0);
  const close = () => db.from('shop_orders').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', o.id).eq('status', 'cancel_requested');
  if (left <= 0) { await close(); return { ok: true, already: true }; }
  if (left !== Math.round(amount * 100)) return { error: `Razorpay shows ₹${left / 100} left to refund, not ₹${amount}. Please check it in Razorpay.` };
  const r = await rz('POST', `/payments/${o.razorpay_payment_id}/refund`,
    { amount: left, speed: 'normal', notes: { order_number: String(o.order_number), reason: 'order cancelled', by } },
    { 'X-Refund-Idempotency': `shop-${o.id}` });
  await close();
  await event(o, `ops:${by}`, 'refunded', { refund_id: r.id, amount, status: r.status });
  const first = String(o.customer_name ?? '').split(' ')[0] || 'there';
  const told = await tell(o, `Hi ${first}, your order #${o.order_number} is cancelled and your refund of Rs ${amount} has been started. It reaches your original payment method in 5 to 7 working days. Questions? Just reply here.`);
  await event(o, 'system', told ? 'customer_notified' : 'customer_unreachable', { key: 'refunded' });
  return { ok: true, refund_id: r.id, amount, told };
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  try {
    const body = await req.json().catch(() => ({}));
    const id = String(body.order_id ?? '');
    const secret = String((await conf('ops_alert_secret')) ?? '');
    const internal = !!secret && req.headers.get('x-alert-secret') === secret;
    let st: Row | null = null;
    if (!internal) {
      const tok = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      const { data: u } = tok ? await db.auth.getUser(tok) : { data: null };
      if (u?.user?.id) st = (await db.from('staff').select('name, role').eq('auth_user_id', u.user.id).eq('active', true).maybeSingle()).data;
      if (!st) return json({ error: 'Staff only' }, 403);
    }
    if (!UUID.test(id)) return json({ error: 'bad order' }, 400);
    if (internal && body.wait === true) await new Promise((r) => setTimeout(r, 15000)); // the Ops screen usually does it first
    const { data: o } = await db.from('shop_orders').select(COLS).eq('id', id).maybeSingle();
    if (!o) return json({ error: 'Order not found' }, 404);

    if ((internal ? body.event : body.action) === 'awb_cancel') {
      const r = await cancelAwb(o, internal ? 'system' : `ops:${st!.name}`);
      return json(r.ok ? r : { error: `Delhivery didn't cancel AWB ${o.awb}: ${r.error}. Cancel it in the Delhivery One app.` }, r.ok ? 200 : 502);
    }
    if (internal || st!.role !== 'admin') return json({ error: 'Only an admin can refund' }, 403);
    if (body.action === 'refund') {
      try { const r = await refund(o, Number(body.amount), st!.name); return json(r, r.error ? 409 : 200); }
      catch (e) { return json({ error: `Refund not made: ${String((e as Error).message).slice(0, 200)}` }, 502); }
    }
    if (body.action === 'refund_done') {
      if (o.razorpay_payment_id) return json({ error: 'This was paid through Razorpay. Use the refund button.' }, 409);
      await db.from('shop_orders').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', o.id).eq('status', 'cancel_requested');
      await event(o, `ops:${st!.name}`, 'refunded_by_hand', { amount: Number(o.total) });
      return json({ ok: true });
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('ops-cancel', e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
