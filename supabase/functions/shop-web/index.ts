import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  shop-web: guest checkout backend for the mylopaws.com shop (no login).
 *  Actions (POST JSON { action, ... }):
 *    config     delivery rules + next run (courier mode: ETA label, e.g. Delhivery "in 1–3 days")
 *    quote      price a cart server-side (items: [{handle, qty}] and/or [{bundle, qty}])
 *    rx_upload  store a prescription photo/PDF -> rx_id
 *    checkout   create shop_orders (channel 'web') + Razorpay order (optional coupon)
 *    verify     Razorpay signature check -> paid (webhook stays the source of truth)
 *    order      order status by id + phone (guest lookup)
 *    coupon     check a coupon code (shop_coupons; today only kind free_delivery)
 *  v7: digital products (is_digital: no address, no fee, e-book link on the order page), Adoption Kits
 *      (free delivery, ship all-India, packing list from kit_contents saved on the order line).
 *  verify_jwt is OFF. Env: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET.
 *  Abuse limits: public.rl_hit per client IP + global ceilings (see LIMITS / GLOBAL).
 */
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const RX_BUCKET = 'prescriptions';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HANDLE = /^[a-z0-9][a-z0-9-]{0,200}$/;
const MAX_QTY = 20;
const STORE = { name: 'Mylopaws store, HSR Layout', address: '764/A, 22nd Cross, Parangipalya Main Road, HSR Layout, Bengaluru' };
const COLS = 'id, handle, title, category, family, variant_label, price, mylopaws_price, image_url, in_stock, available, rx_required, is_digital';
const KIT_CAT = 'Adoption Kits';
const EBOOK_BUCKET = 'ebooks';

// deno-lint-ignore no-explicit-any
type Row = Record<string, any>;
const r2 = (n: number) => Math.round(n * 100) / 100;
const last10 = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-10);
async function swallow<T>(p: PromiseLike<T>) { try { await p; } catch (e) { console.error(e); } }

function cors(req: Request) {
  const o = req.headers.get('origin') ?? '';
  const ok = /^https:\/\/(www\.)?mylopaws\.com$/.test(o) || /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/localhost:\d+$/.test(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : 'https://mylopaws.com',
    'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

// deno-lint-ignore no-explicit-any
async function cfg(): Promise<any> {
  const { data } = await db.from('app_config').select('key, value').in('key', ['shop_delivery', 'support']);
  const m: Row = {};
  for (const r of data ?? []) m[r.key] = r.value;
  const d = m.shop_delivery ?? {};
  ETA_LABEL = d.eta_label ? String(d.eta_label) : '';
  return {
    delivery: {
      fee: Number(d.fee ?? 100), free_min: Number(d.free_min ?? 3000),
      window: ETA_LABEL ? `by ${String(d.courier ?? 'Delhivery')} courier` : String(d.window ?? '5 to 8 pm'),
      run_days: Array.isArray(d.run_days) ? d.run_days : [1, 2, 3, 4, 5, 6], cutoff_hour: Number(d.cutoff_hour ?? 13),
      pickup_enabled: d.pickup_enabled !== false, pickup_min: Number(d.pickup_min ?? 0) || 0,
      eta_label: ETA_LABEL || null, eta_max_days: Number(d.eta_max_days ?? 3), courier: String(d.courier ?? 'Delhivery'),
    },
    support: String(m.support?.general_whatsapp ?? '919071091699'),
  };
}

function istParts(d = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false })
    .formatToParts(d).reduce((a, x) => ({ ...a, [x.type]: x.value }), {} as Record<string, string>);
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}
const DOW = (y: string) => new Date(y + 'T00:00:00Z').getUTCDay();
const addDays = (y: string, n: number) => new Date(Date.parse(y + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
// Courier mode (shop_delivery.eta_label, e.g. Delhivery "in 1–3 days"): ETA wording; promised date = latest ETA (skips Sundays).
let ETA_LABEL = '';
// deno-lint-ignore no-explicit-any
function nextRunDate(d: any): string {
  const now = istParts();
  if (d.eta_label) {
    let day = now.ymd, left = Number(d.eta_max_days ?? 3);
    while (left > 0) { day = addDays(day, 1); if (DOW(day) !== 0) left--; }
    return day;
  }
  for (let i = 0; i < 14; i++) {
    const day = addDays(now.ymd, i);
    if (!d.run_days.includes(DOW(day))) continue;
    if (i === 0 && now.hour >= d.cutoff_hour) continue;
    return day;
  }
  return addDays(now.ymd, 1);
}
function runLabel(y: string): string {
  if (ETA_LABEL) return ETA_LABEL;
  const today = istParts().ymd;
  if (y === today) return 'today';
  if (y === addDays(today, 1)) return 'tomorrow';
  return new Date(y + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

const unitPrice = (p: Row) => (p.mylopaws_price != null ? Number(p.mylopaws_price) : (p.price != null ? Number(p.price) : 0));

type CartLine = { handle?: string; bundle?: string; qty: number };
function cleanCart(raw: unknown): CartLine[] {
  const out: CartLine[] = [];
  const seen = new Set<string>();
  for (const it of Array.isArray(raw) ? raw.slice(0, 40) : []) {
    const q = Math.min(MAX_QTY, Math.floor(Number((it as Row)?.qty)));
    if (!(q >= 1)) continue;
    const h = String((it as Row)?.handle ?? ''), b = String((it as Row)?.bundle ?? '');
    const key = b ? 'b:' + b : 'h:' + h;
    if (seen.has(key)) continue;
    if (b && HANDLE.test(b)) { seen.add(key); out.push({ bundle: b, qty: q }); }
    else if (!b && HANDLE.test(h)) { seen.add(key); out.push({ handle: h, qty: q }); }
  }
  return out;
}

// deno-lint-ignore no-explicit-any
async function priceCart(cart: CartLine[], c: any) {
  const bundleSlugs = cart.filter((l) => l.bundle).map((l) => l.bundle!);
  const bundles = new Map<string, Row>();
  const bItems: Row[] = [];
  if (bundleSlugs.length) {
    const { data: bs } = await db.from('shop_bundles').select('slug, title, discount_pct, active').in('slug', bundleSlugs).eq('active', true);
    for (const b of bs ?? []) bundles.set(b.slug, b);
    const { data: bi } = await db.from('shop_bundle_items').select('bundle_slug, handle, qty').in('bundle_slug', [...bundles.keys()]);
    bItems.push(...(bi ?? []));
  }
  const handles = new Set<string>(cart.filter((l) => l.handle).map((l) => l.handle!));
  for (const i of bItems) handles.add(i.handle);
  const { data: prods } = handles.size ? await db.from('shop_products').select(COLS).in('handle', [...handles]) : { data: [] };
  const map = new Map<string, Row>((prods ?? []).map((p: Row) => [p.handle, p]));

  const raw: { p: Row; qty: number; bundle?: string; disc: number }[] = [];
  let missing = 0;
  for (const l of cart) {
    if (l.handle) { const p = map.get(l.handle); if (p) raw.push({ p, qty: l.qty, disc: 0 }); else missing++; }
    else if (l.bundle) {
      const b = bundles.get(l.bundle);
      const its = bItems.filter((i) => i.bundle_slug === l.bundle);
      if (!b || !its.length) { missing++; continue; }
      for (const i of its) { const p = map.get(i.handle); if (p) raw.push({ p, qty: l.qty * Number(i.qty ?? 1), bundle: l.bundle, disc: Number(b.discount_pct ?? 0) }); else missing++; }
    }
  }
  const lines = raw.map((x) => {
    const mrp = x.p.price != null ? Number(x.p.price) : 0;
    const base = unitPrice(x.p);
    const price = x.disc ? r2(base * (1 - x.disc / 100)) : base;
    return {
      id: x.p.id, handle: x.p.handle, title: x.p.title, category: x.p.category, image_url: x.p.image_url ?? null,
      price, mrp, qty: x.qty, line_total: r2(price * x.qty), bundle: x.bundle ?? null,
      in_stock: x.p.available !== false && x.p.in_stock !== false, rx: !!x.p.rx_required, vaccine: x.p.category === 'Vaccines',
      digital: !!x.p.is_digital, kit: x.p.category === KIT_CAT, family: x.p.family ?? null, size: x.p.variant_label ?? null,
      components: [] as { label: string; qty: number }[],
    };
  });
  // kits: physical packing list (digital parts and the vet-consult bonus are delivered separately)
  const kitFams = [...new Set(lines.filter((l) => l.kit && l.family).map((l) => l.family as string))];
  if (kitFams.length) {
    const { data: kc } = await db.from('kit_contents').select('kit_family, label, qty, size, sort, digital, bonus').in('kit_family', kitFams).order('sort');
    for (const l of lines) if (l.kit) l.components = (kc ?? []).filter((k: Row) => k.kit_family === l.family && !k.digital && !k.bonus && (k.size == null || k.size === l.size)).map((k: Row) => ({ label: k.label, qty: Number(k.qty ?? 1) * l.qty }));
  }
  const subtotal = r2(lines.reduce((t, l) => t + l.line_total, 0));
  const d = c.delivery;
  const digitalOnly = lines.length > 0 && lines.every((l) => l.digital);
  const hasKit = lines.some((l) => l.kit);
  // Kits ship free (and carry the rest of the order with them); digital items never cost delivery.
  const shipBase = r2(lines.filter((l) => !l.digital).reduce((t, l) => t + l.line_total, 0));
  const feeDue = !digitalOnly && !hasKit && shipBase > 0 && shipBase < d.free_min;
  return {
    lines, subtotal, missing,
    delivery_fee: feeDue ? d.fee : 0,
    free_delivery_gap: feeDue ? r2(d.free_min - shipBase) : 0,
    needs_rx: lines.some((l) => l.rx),
    digital_only: digitalOnly, has_kit: hasKit, has_digital: lines.some((l) => l.digital),
    // only kits and e-books ship outside Bangalore (courier); everything else stays on the Bangalore run
    all_india: lines.length > 0 && lines.every((l) => l.kit || l.digital),
  };
}

// ── coupons (shop_coupons, service role only) ──
async function findCoupon(raw: unknown): Promise<{ ok: true; code: string; kind: string; label: string } | { ok: false; error: string }> {
  const code = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!code) return { ok: false, error: 'Please enter a coupon code' };
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) return { ok: false, error: 'That coupon code is not valid' };
  const { data: cp } = await db.from('shop_coupons').select('code, kind, label, active, max_uses, expires_at').eq('code', code).maybeSingle();
  if (!cp || !cp.active) return { ok: false, error: 'That coupon code is not valid' };
  if (cp.expires_at && Date.parse(cp.expires_at) < Date.now()) return { ok: false, error: 'That coupon code has expired' };
  if (cp.max_uses != null) {
    const { count } = await db.from('shop_orders').select('id', { count: 'exact', head: true }).eq('coupon_code', code).eq('payment_status', 'paid');
    if ((count ?? 0) >= cp.max_uses) return { ok: false, error: 'That coupon code has been fully used' };
  }
  return { ok: true, code: cp.code, kind: cp.kind, label: cp.label };
}

const rzAuth = () => 'Basic ' + btoa(`${Deno.env.get('RAZORPAY_KEY_ID')}:${Deno.env.get('RAZORPAY_KEY_SECRET')}`);
async function hmacHex(secret: string, msg: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const clip = (v: unknown, n: number) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };

// ── abuse limits (per client IP, plus a global ceiling) ──
const clientIp = (req: Request) => (req.headers.get('cf-connecting-ip') || (req.headers.get('x-forwarded-for') ?? '').split(',')[0] || req.headers.get('x-real-ip') || 'unknown').trim().slice(0, 64);
const LIMITS: Record<string, [number, number]> = { checkout: [8, 600], rx_upload: [6, 3600], verify: [30, 600], order: [300, 600], quote: [240, 600], config: [240, 600], coupon: [20, 600] };
const GLOBAL: Record<string, [number, number]> = { checkout: [300, 3600], rx_upload: [200, 3600] };
async function allowed(action: string, ip: string): Promise<boolean> {
  try {
    const l = LIMITS[action] ?? [120, 600];
    const { data: ok } = await db.rpc('rl_hit', { p_key: `web:${action}:${ip}`, p_limit: l[0], p_window_sec: l[1] });
    if (ok === false) return false;
    const g = GLOBAL[action];
    if (g) { const { data: gok } = await db.rpc('rl_hit', { p_key: `web:${action}:all`, p_limit: g[0], p_window_sec: g[1] }); if (gok === false) return false; }
    return true;
  } catch { return true; } // never block real customers because the limiter itself failed
}

Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? '');
    if (!(await allowed(action, clientIp(req)))) return json({ error: 'Too many requests. Please wait a few minutes and try again, or order on WhatsApp.', code: 'rate_limited' }, 429);
    const c = await cfg();

    if (action === 'config') {
      const run = nextRunDate(c.delivery);
      return json({ delivery: c.delivery, next_run: run, next_run_label: runLabel(run), store: STORE, support_whatsapp: c.support });
    }

    if (action === 'coupon') {
      const cp = await findCoupon(body.code);
      return cp.ok ? json(cp) : json({ error: cp.error, code: 'bad_coupon' }, 400);
    }

    if (action === 'quote') {
      return json(await priceCart(cleanCart(body.items), c));
    }

    if (action === 'rx_upload') {
      const phone = last10(body.phone);
      if (!/^[6-9]\d{9}$/.test(phone)) return json({ error: 'Please enter a valid 10-digit mobile number first' }, 400);
      const mime = String(body.mime ?? '');
      if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) return json({ error: 'Please upload a photo or PDF' }, 400);
      let bytes: Uint8Array;
      try { bytes = Uint8Array.from(atob(String(body.file_b64 ?? '')), (ch) => ch.charCodeAt(0)); } catch { return json({ error: 'Could not read the file' }, 400); }
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) return json({ error: 'File must be under 8 MB' }, 400);
      const ext = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1];
      const path = `web/${phone}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
      const up = await db.storage.from(RX_BUCKET).upload(path, bytes, { contentType: mime });
      if (up.error) { console.error(up.error); return json({ error: 'Upload failed, please try again' }, 500); }
      const items = Array.isArray(body.items) ? body.items.map(String).slice(0, 20) : [];
      const { data: rx, error } = await db.from('shop_prescriptions').insert({
        contact_id: `web:${phone}`, phone, customer_name: clip(body.name, 100),
        items, files: [{ path, type: mime }], status: 'received',
      }).select('id').single();
      if (error) throw error;
      await swallow(db.from('shop_events').insert({ contact_id: `web:${phone}`, channel: 'web', event: 'rx_upload', detail: {} }));
      return json({ rx_id: rx.id });
    }

    if (action === 'checkout') {
      const name = String(body.name ?? '').trim().slice(0, 100);
      if (name.length < 2) return json({ error: 'Please enter your name' }, 400);
      const phone = last10(body.phone);
      if (!/^[6-9]\d{9}$/.test(phone)) return json({ error: 'Please enter a valid 10-digit mobile number' }, 400);
      const email = clip(body.email, 150);
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'That email address does not look right' }, 400);
      const cart = cleanCart(body.items);
      if (!cart.length) return json({ error: 'Your cart is empty' }, 400);
      const priced = await priceCart(cart, c);
      const ful = priced.digital_only ? 'digital' : body.fulfilment === 'pickup' && c.delivery.pickup_enabled ? 'pickup' : 'delivery';
      const a = body.address ?? {};
      const line1 = String(a.line1 ?? '').trim().slice(0, 300);
      const landmark = String(a.landmark ?? '').trim().slice(0, 120);
      const pincode = String(a.pincode ?? '').replace(/\D/g, '');
      const blr = /^56\d{4}$/.test(pincode);
      const city = blr ? 'Bengaluru' : String(a.city ?? '').trim().slice(0, 80);
      const state = String(a.state ?? '').trim().slice(0, 60);
      if (ful === 'delivery') {
        if (line1.length < 8) return json({ error: 'Please enter your full delivery address' }, 400);
        if (priced.all_india) {
          if (!/^[1-9]\d{5}$/.test(pincode)) return json({ error: 'Please enter a valid 6-digit pincode.' }, 400);
          if (!blr && city.length < 2) return json({ error: 'Please enter your city', code: 'city_required' }, 400);
        } else if (!blr) {
          return json({ error: priced.has_kit ? 'Outside Bangalore we can ship the Adoption Kits and the e-book only. Please order the other items separately.' : 'We deliver within Bangalore only. Please check the pincode.', code: 'pincode' }, 400);
        }
      }
      if (priced.missing > 0 || !priced.lines.length) return json({ error: 'Some items are no longer available. Please review your cart.', code: 'changed' }, 409);
      if (ful === 'pickup' && priced.subtotal < c.delivery.pickup_min) return json({ error: `Store pickup is for orders of ₹${c.delivery.pickup_min} or more. Please choose delivery, or add a little more.`, code: 'pickup_min' }, 400);
      for (const l of priced.lines) {
        if (!l.in_stock) return json({ error: `${l.title} is out of stock`, code: 'out_of_stock', handle: l.handle }, 409);
        if (l.vaccine) return json({ error: `${l.title} can't be ordered online. Our team can help on WhatsApp.`, code: 'vaccine', handle: l.handle }, 409);
        if (!(l.price > 0)) return json({ error: `${l.title} is unavailable right now`, handle: l.handle }, 409);
      }
      let rxId: string | null = null;
      if (priced.needs_rx) {
        rxId = String(body.rx_id ?? '');
        if (!UUID.test(rxId)) return json({ error: 'Please upload your vet prescription', code: 'rx_required' }, 400);
        const { data: rx } = await db.from('shop_prescriptions').select('id, phone, order_id').eq('id', rxId).maybeSingle();
        if (!rx || last10(rx.phone) !== phone || rx.order_id) return json({ error: 'Please upload your vet prescription again', code: 'rx_required' }, 400);
      }
      let coupon: string | null = null, freeShip = false;
      if (String(body.coupon ?? '').trim()) {
        const cp = await findCoupon(body.coupon);
        if (!cp.ok) return json({ error: cp.error, code: 'bad_coupon' }, 400);
        coupon = cp.code; freeShip = cp.kind === 'free_delivery';
      }
      const fee = ful === 'delivery' && !freeShip ? priced.delivery_fee : 0;
      const total = r2(priced.subtotal + fee);
      const run = ful === 'delivery' && blr ? nextRunDate(c.delivery) : null;
      const items = priced.lines.map((l) => ({ id: l.id, handle: l.handle, title: l.title, qty: l.qty, price: l.price, unit_price: l.price, mrp: l.mrp, line_total: l.line_total, rx: l.rx, bundle: l.bundle,
        ...(l.digital ? { digital: true } : {}), ...(l.kit ? { kit: true, size: l.size, components: l.components } : {}) }));
      const u = body.utm && typeof body.utm === 'object' ? body.utm as Row : {};
      const utm: Row = {};
      for (const k of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content']) if (u[k]) utm[k] = String(u[k]).slice(0, 120);
      const sid = UUID.test(String(body.sid ?? '')) ? String(body.sid) : crypto.randomUUID();

      // customers (guest record, keyed on phone)
      await swallow((async () => {
        const { data: ex } = await db.from('customers').select('id').eq('phone_number', phone).limit(1).maybeSingle();
        if (!ex) await db.from('customers').insert({ name, email, phone_number: phone, city: ful === 'delivery' ? city || null : null });
        else await db.from('customers').update({ name, ...(email ? { email } : {}) }).eq('id', ex.id);
      })());

      const { data: order, error: oe } = await db.from('shop_orders').insert({
        customer_name: name, customer_phone: phone, customer_email: email,
        items, subtotal: priced.subtotal, total, delivery_fee: fee, fulfilment: ful, promised_date: run,
        status: 'awaiting_payment', payment_status: 'pending', channel: 'web', contact_id: `web:${sid}`, coupon_code: coupon,
        prescription_id: rxId, rx_status: rxId ? 'received' : 'not_needed',
        shipping_address: ful === 'digital' ? { mode: 'digital', address: 'E-BOOK ONLY: nothing to ship' } : ful === 'pickup' ? { mode: 'pickup', address: `STORE PICKUP: ${STORE.name}` } : { mode: 'delivery', address: line1, landmark, city, ...(state ? { state } : {}), pincode, ...(blr ? {} : { courier: true }) },
        pincode: ful === 'delivery' ? pincode : null,
        notes: JSON.stringify({ source: 'shop-web', ...(coupon ? { coupon, delivery_fee_waived: ful === 'delivery' && freeShip ? priced.delivery_fee : 0 } : {}) }),
        utm: Object.keys(utm).length ? utm : null, gclid: clip(body.gclid, 200), fbp: clip(body.fbp, 120), fbc: clip(body.fbc, 200),
        client_ip: clip(clientIp(req), 60), client_ua: clip(req.headers.get('user-agent'), 300),
        marketing_consent: body.marketing_consent === true,
        // e-book-only orders have nothing to pack: keep them out of the logistics alerts (ebook-delivery marks them delivered)
        ...(ful === 'digital' ? { logistics_alerted_at: new Date().toISOString(), logistics_acked_at: new Date().toISOString() } : {}),
      }).select('id, order_number').single();
      if (oe || !order) throw oe ?? new Error('order insert failed');
      if (rxId) await swallow(db.from('shop_prescriptions').update({ order_id: order.id, order_number: order.order_number, customer_name: name }).eq('id', rxId));

      const rzRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', Authorization: rzAuth() },
        body: JSON.stringify({ amount: Math.round(total * 100), currency: 'INR', receipt: `shop_${order.order_number}`, notes: { order_type: 'shop', shop_order_id: order.id, order_number: String(order.order_number), channel: 'web' } }),
      });
      const rz = await rzRes.json().catch(() => ({}));
      if (!rzRes.ok || !rz.id) {
        console.error('razorpay', rz);
        await db.from('shop_orders').update({ status: 'cancelled', payment_status: 'failed', updated_at: new Date().toISOString() }).eq('id', order.id);
        return json({ error: 'Payment gateway is unavailable. Please try again in a minute.' }, 502);
      }
      await db.from('shop_orders').update({ razorpay_order_id: rz.id, updated_at: new Date().toISOString() }).eq('id', order.id);
      await swallow(db.from('shop_events').insert({ contact_id: `web:${sid}`, channel: 'web', event: 'checkout', detail: { order_number: order.order_number, total, fulfilment: ful, coupon } }));
      return json({
        order_id: order.id, order_number: order.order_number, razorpay_order_id: rz.id, key_id: Deno.env.get('RAZORPAY_KEY_ID'),
        amount: total, amount_paise: Math.round(total * 100), subtotal: priced.subtotal, delivery_fee: fee, coupon,
        promised_date: run, promised_label: run ? runLabel(run) : ful === 'delivery' ? 'Ships in 1 to 2 days by courier' : null, digital: priced.has_digital, prefill: { name, contact: '+91' + phone, email: email ?? '' },
        items: priced.lines.map((l) => ({ id: l.handle, name: l.title, price: l.price, qty: l.qty, category: l.category })),
      });
    }

    if (action === 'verify') {
      const oid = String(body.razorpay_order_id ?? ''), pid = String(body.razorpay_payment_id ?? ''), sig = String(body.razorpay_signature ?? '');
      if (!oid || !pid || !sig) return json({ error: 'missing fields' }, 400);
      const expected = await hmacHex(Deno.env.get('RAZORPAY_KEY_SECRET')!, `${oid}|${pid}`);
      if (!safeEq(expected, sig)) return json({ error: 'Payment could not be verified' }, 400);
      const { data: o } = await db.from('shop_orders').select('id, order_number, total, payment_status').eq('razorpay_order_id', oid).maybeSingle();
      if (!o) return json({ error: 'Order not found' }, 404);
      if (o.payment_status !== 'paid') {
        const now = new Date().toISOString();
        await db.from('shop_orders').update({ payment_status: 'paid', status: 'confirmed', razorpay_payment_id: pid, paid_at: now, updated_at: now }).eq('id', o.id).neq('payment_status', 'paid');
      }
      return json({ ok: true, order_id: o.id, order_number: o.order_number, total: Number(o.total) });
    }

    if (action === 'order') {
      const id = String(body.order_id ?? '');
      const phone = last10(body.phone);
      if (!UUID.test(id) || phone.length !== 10) return json({ error: 'Order not found' }, 404);
      const { data: o } = await db.from('shop_orders')
        .select('id, order_number, created_at, items, subtotal, delivery_fee, total, status, payment_status, delivery_status, fulfilment, promised_date, tracking_url, rx_status, customer_phone, customer_name, coupon_code')
        .eq('id', id).maybeSingle();
      if (!o || last10(o.customer_phone) !== phone) return json({ error: 'Order not found' }, 404);
      const { customer_phone: _p, ...safe } = o;
      let ebook: Row | null = null;
      if (o.payment_status === 'paid') {
        const { data: ed } = await db.from('ebook_deliveries').select('status, stamped_path, link_count').eq('order_id', o.id).maybeSingle();
        if (ed?.status === 'ready' && ed.stamped_path) {
          const { data: s } = await db.storage.from(EBOOK_BUCKET).createSignedUrl(ed.stamped_path, 24 * 3600, { download: `Pawprints-of-Love-Mylopaws-${o.order_number}.pdf` });
          if (s?.signedUrl) {
            ebook = { status: 'ready', url: s.signedUrl, expires_hours: 24 };
            await swallow(db.from('ebook_deliveries').update({ link_count: Number(ed.link_count ?? 0) + 1, last_link_at: new Date().toISOString() }).eq('order_id', o.id));
          }
        } else if (ed) ebook = { status: ed.status === 'failed' ? 'delayed' : 'preparing' };
        else if ((o.items ?? []).some((i: Row) => i.digital || i.kit)) ebook = { status: 'preparing' };
      }
      return json({ order: safe, ebook, support_whatsapp: c.support });
    }

    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('shop-web error', e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});
