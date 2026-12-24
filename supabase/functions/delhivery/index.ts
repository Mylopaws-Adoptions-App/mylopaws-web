/**
 * delhivery v1: Delhivery One courier for Mylopaws shop orders.
 * Auth: header x-alert-secret = app_config.ops_alert_secret.
 * Events:
 *   {event:'status'}                     settings + token present + serviceability probe
 *   {event:'check', pincode}             is this pincode serviceable (prepaid)?
 *   {event:'ship', order_id}             create shipment -> AWB -> label PDF (stored) -> book pickup
 *   {event:'label', order_id}            re-fetch label PDF for an order that already has an AWB
 *   {event:'track'}                      sweep open shipments, move delivery_status forward
 *   {event:'pickup', date, time, count}  book (or re-book) a pickup for a chosen day and time (Ops "Schedule pickup")
 * Secret: DELHIVERY_TOKEN. Settings: app_config.delhivery_settings (mode 'dry_run' | 'live').
 * COD: an offline order that is not paid yet ships as Cash on Delivery for its full total. Every other order must be paid.
 * dry_run never creates shipments or pickups; it logs the exact payload to webhook_debug.
 */
import { createClient } from 'jsr:@supabase/supabase-js@2';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const IST = 'Asia/Kolkata';
const j = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });

// deno-lint-ignore no-explicit-any
async function conf(key: string): Promise<any> {
  const { data } = await db.from('app_config').select('value').eq('key', key).maybeSingle();
  return data?.value ?? null;
}
// deno-lint-ignore no-explicit-any
async function setConf(key: string, patch: Record<string, unknown>) {
  const cur = (await conf(key)) ?? {};
  await db.from('app_config').upsert({ key, value: { ...cur, ...patch } }, { onConflict: 'key' });
}
async function debug(note: string, body: unknown) {
  try { await db.from('webhook_debug').insert({ fn: 'delhivery', note, body }); } catch (_) { /* best effort */ }
}

// deno-lint-ignore no-explicit-any
const host = (st: any) => st.env === 'staging' ? 'https://staging-express.delhivery.com' : 'https://track.delhivery.com';
const token = () => Deno.env.get('DELHIVERY_TOKEN') ?? '';
export const trackUrl = (awb: string) => `https://www.delhivery.com/track-v2/package/${awb}`;

// deno-lint-ignore no-explicit-any
async function dl(st: any, method: string, path: string, opts: { form?: string; json?: unknown } = {}): Promise<any> {
  const t = token();
  if (!t) throw new Error('delhivery_token_missing');
  const headers: Record<string, string> = { Authorization: `Token ${t}`, Accept: 'application/json' };
  let body: string | undefined;
  if (opts.form !== undefined) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = opts.form; }
  else if (opts.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opts.json); }
  const res = await fetch(host(st) + path, { method, headers, body, signal: AbortSignal.timeout(25000) });
  const text = await res.text();
  // deno-lint-ignore no-explicit-any
  let b: any; try { b = JSON.parse(text); } catch { b = { raw: text.slice(0, 500) }; }
  if (!res.ok) throw new Error(`delhivery ${res.status} ${path.split('?')[0]}: ${text.slice(0, 250)}`);
  return b;
}

const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: IST });
const hourIST = () => +new Date().toLocaleString('en-GB', { timeZone: IST, hour: '2-digit', hour12: false }) % 24;
function nextWorkday(ymd: string): string {
  const d = new Date(ymd + 'T00:00:00Z');
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0); // Delhivery doesn't pick up on Sundays
  return d.toISOString().slice(0, 10);
}

// ── serviceability ─────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
async function serviceable(st: any, pin: string, cod = false): Promise<{ ok: boolean; why?: string; raw?: unknown }> {
  const b = await dl(st, 'GET', `/c/api/pin-codes/json/?filter_codes=${encodeURIComponent(pin)}`);
  const pc = b?.delivery_codes?.[0]?.postal_code;
  if (!pc) return { ok: false, why: `pincode ${pin} not serviceable by Delhivery` };
  if (String(pc.pre_paid ?? 'Y').toUpperCase() !== 'Y') return { ok: false, why: `pincode ${pin}: prepaid delivery not available`, raw: pc };
  if (cod && String(pc.cod ?? 'N').toUpperCase() !== 'Y') return { ok: false, why: `pincode ${pin}: cash on delivery not available`, raw: pc };
  if (pc.remarks && /embargo/i.test(String(pc.remarks))) return { ok: false, why: `pincode ${pin} is under embargo`, raw: pc };
  return { ok: true, raw: { district: pc.district, state: pc.state_code, remarks: pc.remarks } };
}

// ── shipment payload ───────────────────────────────────────────
// deno-lint-ignore no-explicit-any
const isCod = (o: any) => o.channel === 'offline' && o.payment_status === 'pending';
// deno-lint-ignore no-explicit-any
function buildShipment(st: any, o: any, inv: any) {
  const a = (o.shipping_address ?? {}) as Record<string, string>;
  const pin = String(a.pincode ?? o.pincode ?? '').replace(/\D/g, '');
  const phone = String(o.customer_phone ?? '').replace(/\D/g, '').slice(-10);
  // deno-lint-ignore no-explicit-any
  const items: any[] = Array.isArray(o.items) ? o.items : [];
  const qty = items.reduce((t, i) => t + Number(i.qty ?? 1), 0) || 1;
  const desc = items.map((i) => `${i.qty ?? 1} x ${i.title}`).join(', ').slice(0, 200) || 'Pet care products';
  const addr = [a.address ?? a.line1, a.line2, a.landmark ? `Landmark: ${a.landmark}` : ''].filter(Boolean).join(', ');
  const box = st.box_cm ?? { l: 22, b: 16, h: 8 };
  return {
    name: o.customer_name || 'Customer',
    add: addr,
    pin,
    city: a.city || 'Bengaluru',
    state: a.state || (pin.startsWith('56') || pin.startsWith('57') || pin.startsWith('58') || pin.startsWith('59') ? 'Karnataka' : ''),
    country: 'India',
    phone,
    order: `MYL-${o.order_number}`,
    payment_mode: isCod(o) ? 'COD' : 'Prepaid',
    cod_amount: isCod(o) ? String(Number(o.total)) : '0',
    total_amount: String(Number(o.total)),
    order_date: String(o.paid_at ?? o.created_at).slice(0, 19).replace('T', ' '),
    products_desc: desc,
    quantity: String(qty),
    seller_name: st.seller_name ?? 'Mylopaws',
    seller_inv: inv?.zoho_invoice_number ?? '',
    weight: String(Number(o.weight_g ?? st.default_weight_g ?? 500)), // grams
    shipment_length: String(box.l), shipment_width: String(box.b), shipment_height: String(box.h), // cm
    shipping_mode: st.shipping_mode ?? 'Surface',
    address_type: 'home',
    waybill: '',
  };
}

// deno-lint-ignore no-explicit-any
function validate(s: any): string[] {
  const p: string[] = [];
  if (!/^\d{6}$/.test(s.pin)) p.push('pincode missing or invalid');
  if (!/^\d{10}$/.test(s.phone)) p.push('customer phone missing');
  if (!s.add || s.add.length < 10) p.push('address too short');
  return p;
}

// ── label ──────────────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
async function fetchLabel(st: any, o: any): Promise<{ path: string; url: string }> {
  const size = st.label_size === 'A4' ? 'A4' : '4R';
  const b = await dl(st, 'GET', `/api/p/packing_slip?wbns=${encodeURIComponent(o.awb)}&pdf=true&pdf_size=${size}`);
  const link = b?.packages?.[0]?.pdf_download_link ?? b?.pdf_download_link;
  if (!link) throw new Error('label_link_missing: ' + JSON.stringify(b).slice(0, 200));
  const res = await fetch(link, { signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`label_download ${res.status}`);
  const pdf = new Uint8Array(await res.arrayBuffer());
  const path = `${o.order_number}/${o.awb}-${size}.pdf`;
  const up = await db.storage.from('labels').upload(path, pdf, { contentType: 'application/pdf', upsert: true });
  if (up.error) throw new Error('label_store_failed: ' + up.error.message);
  await db.from('shop_orders').update({ label_path: path }).eq('id', o.id);
  const { data: s } = await db.storage.from('labels').createSignedUrl(path, 7 * 86400);
  return { path, url: s?.signedUrl ?? '' };
}

// ── pickup (one per day) ───────────────────────────────────────
// deno-lint-ignore no-explicit-any
async function ensurePickup(st: any): Promise<{ date: string; booked: boolean; note?: string }> {
  const today = todayIST();
  let date = hourIST() >= Number(st.pickup_cutoff_hour ?? 13) ? nextWorkday(today) : today;
  if (new Date(date + 'T00:00:00Z').getUTCDay() === 0) date = nextWorkday(date);
  if (st.last_pickup_date && st.last_pickup_date >= date) return { date: st.last_pickup_date, booked: false, note: 'already booked' };
  try {
    await dl(st, 'POST', '/fm/request/new/', { json: { pickup_time: st.pickup_time ?? '15:00:00', pickup_date: date, pickup_location: st.pickup_location, expected_package_count: 1 } });
    await setConf('delhivery_settings', { last_pickup_date: date });
    return { date, booked: true };
  } catch (e) {
    const msg = String((e as Error).message);
    // an existing request for that date counts as booked
    if (/already|exist|duplicate/i.test(msg)) { await setConf('delhivery_settings', { last_pickup_date: date }); return { date, booked: false, note: 'existing request' }; }
    return { date, booked: false, note: 'pickup_failed: ' + msg.slice(0, 150) };
  }
}

// deno-lint-ignore no-explicit-any
async function bookPickup(st: any, date: string, time: string, count: number): Promise<{ ok: boolean; date: string; time: string; note?: string; error?: string }> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < todayIST()) return { ok: false, date, time, error: 'Pick today or a later date' };
  if (!/^\d{2}:\d{2}(:\d{2})?$/.test(time)) return { ok: false, date, time, error: 'Pick a time' };
  const t = time.length === 5 ? time + ':00' : time;
  if (st.mode !== 'live') {
    await db.from('webhook_debug').insert({ fn: 'delhivery', note: 'dry_run_pickup', body: { date, time: t, count } });
    return { ok: true, date, time: t, note: 'dry_run' };
  }
  try {
    await dl(st, 'POST', '/fm/request/new/', { json: { pickup_time: t, pickup_date: date, pickup_location: st.pickup_location, expected_package_count: Math.max(1, Math.min(50, count)) } });
    await setConf('delhivery_settings', { last_pickup_date: date, last_pickup_time: t });
    return { ok: true, date, time: t };
  } catch (e) {
    const msg = String((e as Error).message);
    if (/already|exist|duplicate/i.test(msg)) {
      await setConf('delhivery_settings', { last_pickup_date: date });
      return { ok: true, date, time: t, note: 'A pickup was already booked for that day; Delhivery will collect all ready parcels.' };
    }
    return { ok: false, date, time: t, error: msg.slice(0, 200) };
  }
}

// ── ship one order ─────────────────────────────────────────────
const COLS = 'id, order_number, customer_name, customer_phone, items, total, shipping_address, pincode, fulfilment, channel, status, payment_status, delivery_status, paid_at, created_at, courier, awb, label_path, weight_g';

// deno-lint-ignore no-explicit-any
async function ship(st: any, orderId: string): Promise<any> {
  const { data: o } = await db.from('shop_orders').select(COLS).eq('id', orderId).maybeSingle();
  if (!o) return { ok: false, error: 'order_not_found' };
  if (o.payment_status !== 'paid' && !isCod(o)) return { ok: false, error: 'not_paid' };
  if (o.delivery_status === 'cancelled' || ['cancelled', 'cancel_requested'].includes(o.status)) return { ok: false, error: 'order_cancelled' };
  if (isCod(o) && !(Number(o.total) > 0)) return { ok: false, error: 'cod_amount_missing' };
  if (o.fulfilment === 'pickup') return { ok: false, error: 'store_pickup_order' };
  if (o.awb) {
    // already shipped: just hand back the label
    let url = '';
    if (o.label_path) url = (await db.storage.from('labels').createSignedUrl(o.label_path, 7 * 86400)).data?.signedUrl ?? '';
    else if (st.mode === 'live' && token()) url = (await fetchLabel(st, o)).url;
    return { ok: true, awb: o.awb, label_url: url, tracking_url: trackUrl(o.awb), already: true };
  }
  const { data: inv } = await db.from('shop_invoices').select('zoho_invoice_number').eq('order_id', o.id).maybeSingle();
  const s = buildShipment(st, o, inv);
  const problems = validate(s);
  if (problems.length) {
    await db.from('shop_orders').update({ courier_error: problems.join('; ') }).eq('id', o.id);
    return { ok: false, error: 'bad_address', problems };
  }
  const payload = { shipments: [s], pickup_location: { name: st.pickup_location } };

  const live = st.mode === 'live';
  if (!live || !token()) {
    let svc: unknown = 'not checked (no token)';
    if (token()) { try { svc = await serviceable(st, s.pin); } catch (e) { svc = String(e); } }
    await debug('ship_dry_run', { order: o.order_number, serviceable: svc, payload });
    return { ok: false, dry_run: true, reason: !token() ? 'no DELHIVERY_TOKEN yet' : 'mode is dry_run', serviceable: svc, payload };
  }

  const svc = await serviceable(st, s.pin, isCod(o));
  if (!svc.ok) {
    await db.from('shop_orders').update({ courier_error: svc.why }).eq('id', o.id);
    return { ok: false, error: 'not_serviceable', why: svc.why };
  }

  const form = 'format=json&data=' + encodeURIComponent(JSON.stringify(payload));
  const res = await dl(st, 'POST', '/api/cmu/create.json', { form });
  const pkg = res?.packages?.[0];
  const awb = pkg?.waybill;
  if (!res?.success || !awb || String(pkg?.status ?? '').toLowerCase() === 'fail') {
    const why = [res?.rmk, ...(pkg?.remarks ?? [])].filter(Boolean).join(' | ') || JSON.stringify(res).slice(0, 250);
    await db.from('shop_orders').update({ courier_error: 'create_failed: ' + why }).eq('id', o.id);
    await debug('ship_failed', { order: o.order_number, res });
    return { ok: false, error: 'create_failed', why };
  }
  const now = new Date().toISOString();
  await db.from('shop_orders').update({
    courier: 'delhivery', awb, courier_status: 'Manifested', courier_error: null, tracking_url: trackUrl(awb), updated_at: now,
  }).eq('id', o.id);
  await db.from('order_events').insert({ order_id: o.id, order_number: o.order_number, actor: 'delhivery', action: 'manifested', detail: { awb, mode: s.payment_mode, cod: Number(s.cod_amount) } }).then(() => {}, () => {});

  let label = { path: '', url: '' }; let labelErr = '';
  try { label = await fetchLabel(st, { ...o, awb }); } catch (e) { labelErr = String((e as Error).message).slice(0, 200); }
  const pickup = await ensurePickup(st);
  return { ok: true, awb, cod: isCod(o) ? Number(o.total) : 0, tracking_url: trackUrl(awb), label_url: label.url, label_error: labelErr || undefined, pickup };
}

// ── tracking sweep ─────────────────────────────────────────────
// Delhivery Status.Status -> our delivery_status
function mapStatus(status: string, type: string): string | null {
  const s = status.toLowerCase(), t = type.toUpperCase();
  if (s === 'delivered' && t === 'DL') return 'delivered';
  if (s.includes('dispatched') || s.includes('out for delivery')) return 'out_for_delivery';
  if (t === 'RT' || s.startsWith('rto') || s.includes('return')) return 'issue';
  if (s.includes('in transit') || s.includes('pending') || s.includes('picked')) return 'shipped';
  return null;
}

// deno-lint-ignore no-explicit-any
async function track(st: any) {
  if (!token()) return { skipped: 'no_token' };
  const { data: rows } = await db.from('shop_orders').select('id, order_number, awb, delivery_status, courier_status')
    .eq('courier', 'delhivery').not('awb', 'is', null).not('delivery_status', 'in', '(delivered,cancelled)').limit(50);
  if (!rows?.length) return { ok: true, checked: 0 };
  const b = await dl(st, 'GET', `/api/v1/packages/json/?waybill=${rows.map((r) => r.awb).join(',')}`);
  // deno-lint-ignore no-explicit-any
  const byAwb = new Map<string, any>((b?.ShipmentData ?? []).map((x: any) => [String(x?.Shipment?.AWB), x.Shipment]));
  const changes: unknown[] = [];
  const now = new Date().toISOString();
  for (const r of rows) {
    const sh = byAwb.get(String(r.awb));
    if (!sh) continue;
    const status = String(sh?.Status?.Status ?? ''), type = String(sh?.Status?.StatusType ?? '');
    const mapped = mapStatus(status, type);
    await db.from('shop_orders').update({ courier_status: status, courier_checked_at: now }).eq('id', r.id);
    if (!mapped || status === r.courier_status) continue;
    changes.push({ order_id: r.id, order_number: r.order_number, status, mapped, from: r.delivery_status });
  }
  return { ok: true, checked: rows.length, changes };
}

Deno.serve(async (req: Request) => {
  try {
    const secret = String((await conf('ops_alert_secret')) ?? '');
    if (!secret || req.headers.get('x-alert-secret') !== secret) return j({ error: 'unauthorized' }, 401);
    const ev = await req.json().catch(() => ({}));
    const st = (await conf('delhivery_settings')) ?? {};
    if (ev.event === 'status') {
      let probe: unknown = 'no token';
      if (token()) { try { probe = await serviceable(st, '560102'); } catch (e) { probe = String((e as Error).message); } }
      return j({ mode: st.mode, env: st.env, pickup_location: st.pickup_location, label_size: st.label_size, token: !!token(), probe_560102: probe, last_pickup_date: st.last_pickup_date });
    }
    if (ev.event === 'check') return j(token() ? await serviceable(st, String(ev.pincode ?? ''), ev.cod === true) : { error: 'no token' });
    if (ev.event === 'ship') return j(await ship(st, String(ev.order_id)));
    if (ev.event === 'label') {
      const { data: o } = await db.from('shop_orders').select(COLS).eq('id', String(ev.order_id)).maybeSingle();
      if (!o?.awb) return j({ error: 'no_awb' }, 400);
      return j(await fetchLabel(st, o));
    }
    if (ev.event === 'track') return j(await track(st));
    if (ev.event === 'pickup') return j(await bookPickup(st, String(ev.date ?? ''), String(ev.time ?? ''), Number(ev.count ?? 1)));
    return j({ error: 'unknown event' }, 400);
  } catch (e) {
    return j({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

