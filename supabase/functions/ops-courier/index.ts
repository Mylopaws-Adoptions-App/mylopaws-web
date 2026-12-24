import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  ops-courier: Delhivery pickup scheduling for the Ops Shop tab (any active staff).
 *    {action:'pickup_status'}               booked pickup + parcels waiting for Delhivery (AWB made, not yet picked up)
 *    {action:'pickup_book', date, time}     book a Delhivery pickup at the store for that day and time (via the delhivery fn)
 *    {action:'cod_ship', order_id}          unpaid offline order: book Delhivery as Cash on Delivery for the order total
 *    {action:'order_address', order_id, line1, landmark, city, state, pincode, delivery_fee}
 *                                           ADMIN ONLY: set the address and delivery charge of an unpaid offline order
 */
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const PICKED = /picked|in transit|dispatched|out for delivery|delivered|rto|returned|pending/i;

function cors(req: Request) {
  const o = req.headers.get('origin') ?? '';
  const ok = /^https:\/\/(www\.)?mylopaws\.app$/.test(o) || /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/localhost:\d+$/.test(o);
  return { 'Access-Control-Allow-Origin': ok ? o : 'https://www.mylopaws.app', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS', Vary: 'Origin' };
}
// deno-lint-ignore no-explicit-any
async function conf(key: string): Promise<any> {
  const { data } = await db.from('app_config').select('value').eq('key', key).maybeSingle();
  return data?.value ?? null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// deno-lint-ignore no-explicit-any
async function callDelhivery(payload: unknown): Promise<any> {
  const secret = String((await conf('ops_alert_secret')) ?? '');
  const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/delhivery`, {
    method: 'POST', signal: AbortSignal.timeout(90000), headers: { 'Content-Type': 'application/json', 'x-alert-secret': secret }, body: JSON.stringify(payload),
  });
  return await r.json().catch(() => ({ error: `no answer (${r.status})` }));
}

async function waiting() {
  const { data } = await db.from('shop_orders').select('order_number, customer_name, awb, courier_status, label_path')
    .not('awb', 'is', null).eq('delivery_status', 'shipped').neq('status', 'test').order('order_number').limit(50);
  return (data ?? []).filter((o) => /not picked/i.test(String(o.courier_status ?? '')) || !PICKED.test(String(o.courier_status ?? '')))
    .map((o) => ({ order_number: o.order_number, customer_name: o.customer_name, awb: o.awb, label: !!o.label_path }));
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  try {
    const body = await req.json().catch(() => ({}));
    const tok = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: u } = tok ? await db.auth.getUser(tok) : { data: null };
    const uid = u?.user?.id;
    const { data: st } = uid ? await db.from('staff').select('name, role').eq('auth_user_id', uid).eq('active', true).maybeSingle() : { data: null };
    if (!st) return json({ error: 'Staff only' }, 403);
    const ds = (await conf('delhivery_settings')) ?? {};

    if (body.action === 'pickup_status') {
      return json({ last_pickup_date: ds.last_pickup_date ?? null, last_pickup_time: (ds.last_pickup_time_for === ds.last_pickup_date ? ds.last_pickup_time : null) ?? ds.pickup_time ?? '15:00:00', location: ds.pickup_location ?? null, live: ds.mode === 'live', waiting: await waiting() });
    }
    if (body.action === 'pickup_book') {
      const list = await waiting();
      const secret = String((await conf('ops_alert_secret')) ?? '');
      const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/delhivery`, {
        method: 'POST', signal: AbortSignal.timeout(45000),
        headers: { 'Content-Type': 'application/json', 'x-alert-secret': secret },
        body: JSON.stringify({ event: 'pickup', date: String(body.date ?? ''), time: String(body.time ?? ''), count: Math.max(1, list.length) }),
      });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) return json({ error: `Delhivery didn't book it: ${j.error ?? r.status}. You can book it in the Delhivery One app.` }, 502);
      // remember which day this time belongs to (automatic pickups use the default time)
      const cur = (await conf('delhivery_settings')) ?? {};
      if (!j.note) await db.from('app_config').update({ value: { ...cur, last_pickup_time: j.time, last_pickup_time_for: j.date } }).eq('key', 'delhivery_settings');
      await db.from('webhook_debug').insert({ fn: 'ops-courier', note: 'pickup_booked', body: { by: st.name, date: j.date, time: j.time, parcels: list.length, note: j.note ?? null } });
      return json({ ok: true, date: j.date, time: j.time, note: j.note ?? null, parcels: list.length });
    }
    if (body.action === 'cod_ship' || body.action === 'order_address') {
      const id = String(body.order_id ?? '');
      if (!UUID.test(id)) return json({ error: 'bad order' }, 400);
      const { data: o } = await db.from('shop_orders').select('id, order_number, channel, status, payment_status, delivery_status, fulfilment, subtotal, total, awb, courier').eq('id', id).maybeSingle();
      if (!o) return json({ error: 'Order not found' }, 404);
      if (o.channel !== 'offline' || o.payment_status !== 'pending') return json({ error: 'Only for offline orders that are not paid yet' }, 409);
      if (o.delivery_status === 'cancelled' || ['cancelled', 'cancel_requested', 'completed'].includes(o.status)) return json({ error: 'This order is closed' }, 409);
      if (o.awb) return json({ error: `Already booked with Delhivery (AWB ${o.awb})` }, 409);
      const event = (action: string, detail: unknown) => db.from('order_events').insert({ order_id: o.id, order_number: o.order_number, actor: `ops:${st.name}`, action, detail }).then(() => {}, () => {});

      if (body.action === 'order_address') {
        if (st.role !== 'admin') return json({ error: 'Only an admin can change the address or amount' }, 403);
        const t = (v: unknown, n: number) => String(v ?? '').trim().slice(0, n);
        const line1 = t(body.line1, 300), landmark = t(body.landmark, 120), city = t(body.city, 80), state = t(body.state, 60), pin = String(body.pincode ?? '').replace(/\D/g, '');
        const fee = Math.round(Number(body.delivery_fee) * 100) / 100;
        if (line1.length < 10) return json({ error: 'Enter the full address' }, 400);
        if (!/^[1-9]\d{5}$/.test(pin)) return json({ error: 'Enter a valid 6-digit pincode' }, 400);
        if (city.length < 2) return json({ error: 'Enter the city' }, 400);
        if (state.length < 2) return json({ error: 'Enter the state' }, 400);
        if (!(fee >= 0 && fee <= 5000)) return json({ error: 'Enter the delivery charge (0 if free)' }, 400);
        const total = Math.round((Number(o.subtotal) + fee) * 100) / 100;
        const { error } = await db.from('shop_orders').update({
          fulfilment: 'delivery', shipping_address: { mode: 'delivery', address: line1, landmark, city, state, pincode: pin }, pincode: pin, delivery_fee: fee, total, courier_error: null, updated_at: new Date().toISOString(),
        }).eq('id', o.id).is('awb', null).eq('payment_status', 'pending');
        if (error) throw error;
        await event('address_set', { pincode: pin, delivery_fee: fee, total });
        const svc = await callDelhivery({ event: 'check', pincode: pin, cod: true }).catch(() => null);
        return json({ ok: true, total, cod_ok: svc?.ok === true, why: svc?.ok ? null : svc?.why ?? svc?.error ?? 'could not check' });
      }

      if (o.fulfilment !== 'delivery') return json({ error: 'Add the delivery address first' }, 409);
      if (o.courier === 'rapido') return json({ error: 'This order is set to go by Rapido' }, 409);
      const r = await callDelhivery({ event: 'ship', order_id: o.id });
      if (!r.ok) return json({ error: `Delhivery didn't book it: ${r.why ?? (r.problems ?? []).join(', ') ?? ''}${r.why || r.problems ? '' : r.error ?? 'unknown error'}` }, 502);
      await event('cod_booked', { awb: r.awb, cod: r.cod });
      return json({ ok: true, awb: r.awb, cod: r.cod, pickup: r.pickup ?? null, label: !!r.label_url });
    }
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('ops-courier', e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
