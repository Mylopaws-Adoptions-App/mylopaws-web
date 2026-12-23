import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  ops-courier: Delhivery pickup scheduling for the Ops Shop tab (any active staff).
 *    {action:'pickup_status'}               booked pickup + parcels waiting for Delhivery (AWB made, not yet picked up)
 *    {action:'pickup_book', date, time}     book a Delhivery pickup at the store for that day and time (via the delhivery fn)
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
    const { data: st } = uid ? await db.from('staff').select('name').eq('auth_user_id', uid).eq('active', true).maybeSingle() : { data: null };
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
    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('ops-courier', e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
