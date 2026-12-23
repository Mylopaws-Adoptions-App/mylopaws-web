import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  shop-payments: safety net + cart recovery for unpaid shop orders (website / app checkouts that never paid).
 *  Internal (x-alert-secret = app_config.ops_alert_secret):
 *    {event:'reconcile', days?, fix?}  asks Razorpay about every unpaid shop order with a Razorpay order or payment link.
 *                                      Captured / paid ones are reported; with fix=true they are marked paid (amount checked),
 *                                      which fires the normal paid flow (logistics, invoice). Runs on cron with fix=true.
 *    {event:'nudge_sweep', dry?}       one WhatsApp reminder per abandoned checkout, 45 min to 24 h after it was created:
 *                                      a fresh Razorpay Payment Link + the approved update template. Skips test orders,
 *                                      opted-out numbers, and customers who paid another order since.
 *  Admins (Authorization: Bearer <staff JWT>, staff.role = 'admin'):
 *    {action:'nudge', order_id, dry?}  send (or preview) the reminder for one order now, whatever its age.
 *  v3: reconcile also covers Travel / Dermacare bookings and closes refunded cancellations; problems go to Kush on WhatsApp
 *      (webhook_debug note 'payment_alert'); reminders only 9 am to 9 pm, never when Razorpay already has the money,
 *      one per customer per day, and never with an expired link.
 *  app_config.cart_nudge: { enabled: bool, min_minutes: 45, max_hours: 24 }.
 */

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;

function cors(req: Request) {
  const o = req.headers.get('origin') ?? '';
  const ok = /^https:\/\/(www\.)?mylopaws\.app$/.test(o) || /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/localhost:\d+$/.test(o);
  return { 'Access-Control-Allow-Origin': ok ? o : 'https://www.mylopaws.app', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
}
async function conf(key: string): Promise<Row | string | null> {
  const { data } = await db.from('app_config').select('value').eq('key', key).maybeSingle();
  return data?.value ?? null;
}
const rzAuth = () => 'Basic ' + btoa(`${Deno.env.get('RAZORPAY_KEY_ID')}:${Deno.env.get('RAZORPAY_KEY_SECRET')}`);
async function rz(method: string, path: string, body?: unknown): Promise<Row> {
  const r = await fetch(`https://api.razorpay.com/v1${path}`, {
    method, signal: AbortSignal.timeout(15000),
    headers: { Authorization: rzAuth(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`razorpay ${r.status}: ${j?.error?.description ?? JSON.stringify(j).slice(0, 150)}`);
  return j;
}
const inr = (n: number) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
const last10 = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-10);

// ── reconcile ──
async function reconcile(days: number, fix: boolean) {
  const since = new Date(Date.now() - days * 86400000).toISOString();
  const { data: rows } = await db.from('shop_orders').select('id, order_number, total, status, payment_status, razorpay_order_id, razorpay_payment_link_id, channel, created_at')
    .neq('payment_status', 'paid').neq('status', 'test').gte('created_at', since).order('created_at', { ascending: false }).limit(100);
  const report: Row[] = [];
  for (const o of rows ?? []) {
    const r: Row = { order: o.order_number, total: Number(o.total), status: o.status, payment_status: o.payment_status };
    try {
      const payments: Row[] = [];
      if (o.razorpay_order_id && String(o.razorpay_order_id).startsWith('order_')) {
        const p = await rz('GET', `/orders/${o.razorpay_order_id}/payments`);
        payments.push(...(p.items ?? []));
        const ord = await rz('GET', `/orders/${o.razorpay_order_id}`);
        r.rzp_order = { status: ord.status, attempts: ord.attempts, amount_paid: ord.amount_paid };
      }
      if (o.razorpay_payment_link_id) {
        const pl = await rz('GET', `/payment_links/${o.razorpay_payment_link_id}`);
        r.link = { status: pl.status, amount_paid: pl.amount_paid };
        for (const pp of pl.payments ?? []) if (!payments.some((x) => x.id === pp.payment_id)) payments.push({ id: pp.payment_id, status: pp.status, amount: pp.amount });
      }
      r.attempts = payments.map((p) => ({ id: p.id, status: p.status, amount: Number(p.amount) / 100, method: p.method ?? null, error: p.error_description ?? null }));
      const cap = payments.find((p) => p.status === 'captured');
      const authOnly = payments.find((p) => p.status === 'authorized');
      r.verdict = cap ? 'PAID AT RAZORPAY, NOT IN OUR SYSTEM' : authOnly ? 'AUTHORIZED, NOT CAPTURED' : payments.length ? 'tried, not paid' : 'never tried to pay';
      if (cap && fix) {
        const now = new Date().toISOString();
        const amountOk = Math.round(Number(o.total) * 100) === Number(cap.amount);
        const { data: upd } = await db.from('shop_orders').update({ payment_status: 'paid', status: amountOk ? 'confirmed' : 'review_amount_mismatch', razorpay_payment_id: cap.id, paid_at: now, updated_at: now })
          .eq('id', o.id).neq('payment_status', 'paid').select('id');
        r.fixed = !!upd?.length;
        await db.from('webhook_debug').insert({ fn: 'shop-payments', note: 'reconcile_fixed', body: { order: o.order_number, payment: cap.id, amountOk } });
      }
    } catch (e) { r.error = String((e as Error).message ?? e).slice(0, 200); }
    report.push(r);
  }
  // Travel / Dermacare bookings: same check, keyed on the payments table
  const { data: books } = await db.from('payments').select('id, order_type, order_id, amount, status, razorpay_order_id')
    .in('status', ['created', 'failed']).not('razorpay_order_id', 'is', null).gte('created_at', since).order('created_at', { ascending: false }).limit(100);
  for (const b of books ?? []) {
    const table = ({ travel: 'orders', dermacare: 'dermacare_orders' } as Record<string, string>)[b.order_type];
    const r: Row = { order: `${b.order_type} ${b.order_id}`, total: Number(b.amount), payment_status: b.status };
    try {
      const items = ((await rz('GET', `/orders/${b.razorpay_order_id}/payments`)).items ?? []) as Row[];
      const cap = items.find((p) => p.status === 'captured');
      r.verdict = cap ? 'PAID AT RAZORPAY, NOT IN OUR SYSTEM' : items.some((p) => p.status === 'authorized') ? 'AUTHORIZED, NOT CAPTURED' : items.length ? 'tried, not paid' : 'never tried to pay';
      if (cap && fix && table) {
        const a = await db.from('payments').update({ razorpay_payment_id: cap.id, status: 'paid', updated_at: new Date().toISOString() }).eq('id', b.id).in('status', ['created', 'failed']);
        const u = await db.from(table).update({ payment_status: 'paid' }).eq('id', b.order_id).select('id, status, payment_status').maybeSingle();
        r.fixed = !a.error && u.data?.payment_status === 'paid';
        await alertOnce(`booking:${b.id}`, `${b.order_type} booking #${b.order_id}: Rs ${b.amount} was paid but not recorded. ${r.fixed ? 'Fixed now, it is on the Ops board.' : 'Automatic fix failed, please check.'}${u.data?.status === 'cancelled' ? ' Note: this booking is cancelled, so a refund may be due.' : ''}`);
      }
    } catch (e) { r.error = String((e as Error).message ?? e).slice(0, 200); }
    report.push(r);
  }
  // Cancelled but paid shop orders: once Razorpay shows the full refund, close them
  const { data: refs } = await db.from('shop_orders').select('id, order_number, total, razorpay_payment_id').eq('payment_status', 'paid').eq('status', 'cancel_requested').not('razorpay_payment_id', 'is', null).limit(50);
  const refunds: Row[] = [];
  for (const o of refs ?? []) {
    try {
      const p = await rz('GET', `/payments/${o.razorpay_payment_id}`);
      const done = Number(p.amount_refunded ?? 0) >= Number(p.amount);
      refunds.push({ order: o.order_number, total: Number(o.total), refunded: Number(p.amount_refunded ?? 0) / 100, done });
      if (done && fix) await db.from('shop_orders').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', o.id).eq('status', 'cancel_requested');
    } catch (e) { refunds.push({ order: o.order_number, error: String((e as Error).message).slice(0, 150) }); }
  }
  for (const r of report) if (String(r.verdict ?? '').startsWith('AUTHORIZED')) await alertOnce(`auth:${r.order}`, `Order ${r.order}: Rs ${r.total} is held at Razorpay but not captured. Open Razorpay and capture it, or it goes back to the customer.`);
  const alerts = fix ? await sendAlerts() : 0;
  const bad = report.filter((r) => String(r.verdict ?? '').startsWith('PAID') || String(r.verdict ?? '').startsWith('AUTHORIZED'));
  if (bad.length) await db.from('webhook_debug').insert({ fn: 'shop-payments', note: 'reconcile_alert', body: { bad } });
  return { checked: report.length, problems: bad.length, alerts, refunds, report };
}

// ── alerts to Kush ──
async function alertOnce(key: string, text: string) {
  const { data } = await db.from('webhook_debug').select('note').in('note', ['payment_alert', 'payment_alert_sent']).eq('body->>key', key).limit(1);
  if (!data?.length) await db.from('webhook_debug').insert({ fn: 'shop-payments', note: 'payment_alert', body: { key, text } });
}
async function sendAlerts(): Promise<number> {
  const { data } = await db.from('webhook_debug').select('id, body').eq('note', 'payment_alert').gte('created_at', new Date(Date.now() - 2 * 86400000).toISOString()).limit(5);
  const phones = await conf('logistics_escalation_phones');
  let n = 0;
  for (const a of data ?? []) {
    let ok = false;
    for (const p of (Array.isArray(phones) ? phones : []).slice(0, 2)) ok = (await sendWA(last10(p), String(a.body?.text ?? ''))).ok || ok;
    if (ok) { n++; await db.from('webhook_debug').update({ note: 'payment_alert_sent' }).eq('id', a.id); }
  }
  return n;
}
const istHour = () => new Date(Date.now() + 5.5 * 3600000).getUTCHours();

// ── cart reminder ──
async function sendWA(phone10: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const sid = Deno.env.get('TWILIO_ACCOUNT_SID'), tok = Deno.env.get('TWILIO_AUTH_TOKEN');
  const tpl = String((await conf('wa_update_template_sid')) ?? '').trim();
  if (!sid || !tok || !tpl) return { ok: false, error: 'whatsapp_unconfigured' };
  const f = new URLSearchParams();
  f.set('To', `whatsapp:+91${phone10}`);
  const svc = Deno.env.get('TWILIO_WHATSAPP_MESSAGING_SERVICE_SID'), from = Deno.env.get('TWILIO_WHATSAPP_FROM');
  if (svc) f.set('MessagingServiceSid', svc); else if (from) f.set('From', from.startsWith('whatsapp:') ? from : `whatsapp:${from}`); else return { ok: false, error: 'no_sender' };
  // Checkout customers have not messaged us, so this always goes as the approved update template ("Mylopaws order update: {{1}}").
  f.set('ContentSid', tpl);
  f.set('ContentVariables', JSON.stringify({ '1': text.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').slice(0, 900) }));
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Basic ' + btoa(`${sid}:${tok}`), 'Content-Type': 'application/x-www-form-urlencoded' }, body: f.toString(),
  });
  if (r.ok) return { ok: true };
  const j = await r.json().catch(() => ({}));
  return { ok: false, error: String(j.message ?? r.status).slice(0, 200) };
}

async function nudgeOne(o: Row, dry: boolean, by: string): Promise<Row> {
  const phone = last10(o.customer_phone);
  if (!/^[6-9]\d{9}$/.test(phone)) return { order: o.order_number, skipped: 'no valid phone' };
  if (o.payment_status === 'paid' || ['cancelled', 'cancel_requested', 'test', 'completed'].includes(o.status)) return { order: o.order_number, skipped: `order is ${o.status}/${o.payment_status}` };
  const { data: opt } = await db.from('whatsapp_consent').select('status').eq('phone', phone).maybeSingle();
  if (opt?.status === 'opted_out') return { order: o.order_number, skipped: 'customer opted out of WhatsApp' };
  const { data: later } = await db.from('shop_orders').select('order_number').like('customer_phone', `%${phone}`).eq('payment_status', 'paid').gt('created_at', o.created_at).limit(1);
  if (later?.length) return { order: o.order_number, skipped: `paid a later order #${later[0].order_number}` };
  if (by === 'auto') {
    const { data: recent } = await db.from('shop_orders').select('order_number').like('customer_phone', `%${phone}`).neq('id', o.id).gte('cart_nudged_at', new Date(Date.now() - 86400000).toISOString()).limit(1);
    if (recent?.length) return { order: o.order_number, skipped: `already reminded today about #${recent[0].order_number}` };
  }
  // Never ask someone to pay again when Razorpay already has (or is holding) their money
  if (String(o.razorpay_order_id ?? '').startsWith('order_')) {
    const p = await rz('GET', `/orders/${o.razorpay_order_id}/payments`);
    if ((p.items ?? []).some((x: Row) => ['captured', 'authorized'].includes(x.status))) return { order: o.order_number, skipped: 'Razorpay already has a payment for this order; it will be marked paid within 15 minutes' };
  }
  // deno-lint-ignore no-explicit-any
  const items = (Array.isArray(o.items) ? o.items : []).map((i: any) => `${i.qty} x ${i.title}`).join(', ');
  const short = items.length > 120 ? items.slice(0, 117) + '...' : items;
  const name = String(o.customer_name ?? '').split(' ')[0] || 'there';
  let link = o.payment_link_url as string | null;
  if (link && o.razorpay_payment_link_id) {
    const pl = await rz('GET', `/payment_links/${o.razorpay_payment_link_id}`);
    if (pl.status === 'paid') return { order: o.order_number, skipped: 'the payment link is already paid; it will be marked paid within 15 minutes' };
    if (pl.status !== 'created') link = null; // expired or cancelled: make a fresh one
  }
  const textFor = (url: string) => `hi ${name}, your order #${o.order_number} (${short}, ${inr(o.total)}) is saved, but the payment didn't go through. Complete it securely here: ${url} . Questions? Just reply to this message.`;
  if (dry) return { order: o.order_number, to: `+91${phone}`, would_send: textFor(link ?? '<new Razorpay payment link>') };
  if (!link) {
    const pl = await rz('POST', '/payment_links', {
      amount: Math.round(Number(o.total) * 100), currency: 'INR', accept_partial: false,
      description: `Mylopaws order #${o.order_number}`, reference_id: `shop_${o.order_number}_r${Date.now().toString(36)}`,
      customer: { name: o.customer_name ?? undefined, contact: `+91${phone}` },
      notify: { sms: false, email: false }, reminder_enable: false,
      expire_by: Math.floor(Date.now() / 1000) + 7 * 86400,
      notes: { order_type: 'shop', shop_order_id: o.id, order_number: String(o.order_number), source: 'cart_reminder' },
    });
    link = pl.short_url;
    await db.from('shop_orders').update({ razorpay_payment_link_id: pl.id, payment_link_url: link, updated_at: new Date().toISOString() }).eq('id', o.id);
  }
  const s = await sendWA(phone, textFor(link!));
  await db.from('shop_orders').update({ cart_nudged_at: new Date().toISOString() }).eq('id', o.id);
  await db.from('shop_events').insert({ contact_id: `wa:91${phone}`, channel: o.channel, event: 'cart_reminder', detail: { order_number: o.order_number, total: Number(o.total), by, ok: s.ok, error: s.error ?? null } });
  if (s.ok) await db.from('chat_log').insert({ contact_id: `wa:91${phone}`, channel: 'whatsapp', dir: 'out', kind: 'cart_reminder', text: textFor(link!) });
  return { order: o.order_number, to: `+91${phone}`, sent: s.ok, error: s.error ?? null, link };
}

const ORDER_COLS = 'id, order_number, created_at, customer_name, customer_phone, items, total, status, payment_status, channel, payment_link_url, razorpay_order_id, razorpay_payment_link_id, cart_nudged_at';

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  try {
    const body = await req.json().catch(() => ({}));
    const secret = String((await conf('ops_alert_secret')) ?? '');
    const internal = !!secret && req.headers.get('x-alert-secret') === secret;

    if (internal && body.event === 'reconcile') return json(await reconcile(Math.max(1, Math.min(60, Number(body.days ?? 7))), body.fix === true));

    if (internal && body.event === 'nudge_sweep') {
      const cfg = ((await conf('cart_nudge')) ?? {}) as Row;
      if (cfg.enabled !== true && body.dry !== true) return json({ skipped: 'cart_nudge disabled' });
      if (istHour() < 9 || istHour() >= 21) return json({ skipped: 'quiet hours' });
      const minM = Number(cfg.min_minutes ?? 45), maxH = Number(cfg.max_hours ?? 24);
      const { data: rows } = await db.from('shop_orders').select(ORDER_COLS)
        .in('channel', ['web', 'app']).in('payment_status', ['pending', 'failed']).eq('status', 'awaiting_payment').is('cart_nudged_at', null)
        .lte('created_at', new Date(Date.now() - minM * 60000).toISOString()).gte('created_at', new Date(Date.now() - maxH * 3600000).toISOString())
        .order('created_at').limit(10);
      const out: Row[] = [];
      for (const o of rows ?? []) {
        try { out.push(await nudgeOne(o, body.dry === true, 'auto')); } catch (e) { out.push({ order: o.order_number, error: String((e as Error).message).slice(0, 200) }); }
      }
      return json({ checked: rows?.length ?? 0, out });
    }

    // admins
    const tok = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = tok ? await db.auth.getUser(tok) : { data: null };
    const uid = u?.user?.id;
    const { data: st } = uid ? await db.from('staff').select('name, role').eq('auth_user_id', uid).eq('active', true).maybeSingle() : { data: null };
    const isInternal = internal && body.action === 'nudge';
    if (!isInternal && (!st || st.role !== 'admin')) return json({ error: 'Admins only' }, 403);
    if (body.action === 'nudge_status') {
      const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((x: string) => UUID.test(x)).slice(0, 100);
      if (!ids.length) return json({ status: {} });
      const { data } = await db.from('shop_orders').select('id, cart_nudged_at, payment_link_url').in('id', ids);
      return json({ status: Object.fromEntries((data ?? []).map((r: Row) => [r.id, { nudged_at: r.cart_nudged_at, link: r.payment_link_url }])) });
    }
    if (body.action === 'nudge') {
      const id = String(body.order_id ?? '');
      if (!UUID.test(id)) return json({ error: 'bad order' }, 400);
      const { data: o } = await db.from('shop_orders').select(ORDER_COLS).eq('id', id).maybeSingle();
      if (!o) return json({ error: 'Order not found' }, 404);
      const r = await nudgeOne(o, body.dry === true, st?.name ?? 'ops');
      if (r.skipped) return json({ error: `Not sent: ${r.skipped}` }, 409);
      if (r.sent === false) return json({ error: `WhatsApp didn't accept it: ${r.error}` }, 502);
      return json(r);
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('shop-payments error', e);
    return json({ error: String((e as Error)?.message ?? e).slice(0, 200) }, 500);
  }
});
