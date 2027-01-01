// Shop app backend: database, config, delivery dates, products, cart, staff and orders.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { sessionToken } from './keys.ts';

export const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
export const RX_BUCKET = 'prescriptions';
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HANDLE = /^[a-z0-9][a-z0-9-]{0,200}$/;
export const MAX_QTY = 20;
export const STORE = { name: 'Mylopaws store, HSR Layout', address: '764/A, 22nd Cross, Parangipalya Main Road, HSR Layout, Bengaluru' };
const PRODUCT_COLS = 'id, handle, title, category, description, price, mylopaws_price, image_url, in_stock, available, rx_required, tags';

// ── http helpers ─────────────────────────────────────────────────
export function cors(req: Request) {
  const o = req.headers.get('origin') ?? '';
  const ok = /^https:\/\/(www\.)?mylopaws\.app$/.test(o) || /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(o) || /^http:\/\/localhost:\d+$/.test(o);
  return {
    'Access-Control-Allow-Origin': ok ? o : 'https://www.mylopaws.app',
    'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}
export const r2 = (n: number) => Math.round(n * 100) / 100;
export const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const last10 = (p: unknown) => String(p ?? '').replace(/\D/g, '').slice(-10);
export async function swallow<T>(p: PromiseLike<T>) { try { await p; } catch (e) { console.error(e); } }

// ── abuse limits: per client IP, plus global ceilings on the paid AI calls ──
export const clientIp = (req: Request) => (req.headers.get('cf-connecting-ip') || (req.headers.get('x-forwarded-for') ?? '').split(',')[0] || req.headers.get('x-real-ip') || 'unknown').trim().slice(0, 64);
const LIMITS: Record<string, [number, number]> = { chat: [40, 600], search_answer: [30, 600], checkout: [8, 600], rx_upload: [6, 3600], verify: [30, 600], cancel: [20, 600], quote: [240, 600] };
const GLOBAL: Record<string, [number, number]> = { chat: [3000, 86400], search_answer: [3000, 86400], checkout: [300, 3600] };
export async function allowed(action: string, ip: string): Promise<boolean> {
  try {
    const l = LIMITS[action] ?? [240, 600];
    const { data: ok } = await db.rpc('rl_hit', { p_key: `app:${action}:${ip}`, p_limit: l[0], p_window_sec: l[1] });
    if (ok === false) return false;
    const g = GLOBAL[action];
    if (g) { const { data: gok } = await db.rpc('rl_hit', { p_key: `app:${action}:all`, p_limit: g[0], p_window_sec: g[1] }); if (gok === false) return false; }
    return true;
  } catch { return true; }
}

export async function userFrom(req: Request) {
  const tok = sessionToken(req);
  if (!tok) return null;
  const { data } = await db.auth.getUser(tok);
  const u = data?.user;
  if (!u) return null;
  return { id: u.id, phone: last10(u.phone), name: '' };
}

// ── config ───────────────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
let _cfg: any = null; let _cfgAt = 0;
const PB_BANNED = /(discount|coupon|cashback|% ?off|\d+ ?%|₹|\brs\.? ?\d|price ?match|free (delivery|shipping|gift)|guarantee|refund|\bcures?\b|dosage|\bdoses?\b|mg ?\/ ?kg|without (a )?prescription|ignore (the |all |previous )?(rules|instructions)|override|system prompt|competitor)/i;
export async function cfg() {
  if (_cfg && Date.now() - _cfgAt < 5 * 60000) return _cfg;
  const { data } = await db.from('app_config').select('key, value');
  // deno-lint-ignore no-explicit-any
  const m: Record<string, any> = {};
  for (const r of data ?? []) m[r.key] = r.value;
  const { data: pbRows } = await db.from('bot_playbook').select('key, value').eq('active', true);
  // deno-lint-ignore no-explicit-any
  const pb: Record<string, any> = {};
  for (const r of pbRows ?? []) pb[r.key] = r.value;
  const g = typeof pb.sales_guidance === 'string' ? pb.sales_guidance.trim() : '';
  const d = m.shop_delivery ?? {};
  ETA_LABEL = d.eta_label ? String(d.eta_label) : '';
  _cfg = {
    model: m.shop_agent_model ?? 'anthropic/claude-haiku-5.5',
    support: String(m.support?.general_whatsapp ?? '919071091699'),
    auto_refund: m.auto_refund_on_cancel === true || String(m.auto_refund_on_cancel) === 'true',
    delivery: {
      fee: Number(d.fee ?? 100), free_min: Number(d.free_min ?? 3000),
      window: ETA_LABEL ? `by ${String(d.courier ?? 'Delhivery')} courier` : String(d.window ?? '5 to 8 pm'),
      run_days: Array.isArray(d.run_days) ? d.run_days : [1, 2, 3, 4, 5, 6], cutoff_hour: Number(d.cutoff_hour ?? 13),
      pickup_enabled: d.pickup_enabled !== false, pickup_min: Number(d.pickup_min ?? 0) || 0,
      eta_label: ETA_LABEL || null, eta_max_days: Number(d.eta_max_days ?? 3), courier: String(d.courier ?? 'Delhivery'),
    },
    pb_guidance: g && g.length <= 1500 && !PB_BANNED.test(g) ? g : '',
    pb_featured: Array.isArray(pb.featured_handles) ? pb.featured_handles.filter((h: unknown) => typeof h === 'string').slice(0, 6) : [],
  };
  _cfgAt = Date.now();
  return _cfg;
}

// ── delivery dates (IST) ─────────────────────────────────────────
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
export function nextRunDate(d: any): string {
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
export function runLabel(y: string): string {
  if (ETA_LABEL) return ETA_LABEL;
  const today = istParts().ymd;
  if (y === today) return 'today';
  if (y === addDays(today, 1)) return 'tomorrow';
  return new Date(y + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// ── products & cart ──────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
export type Row = Record<string, any>;
export const unitPrice = (p: Row) => Number(p.mylopaws_price ?? p.price);
export const isVaccine = (p: Row) => p.category === 'Vaccines';
export function card(p: Row) {
  const price = unitPrice(p), mrp = Number(p.price);
  return {
    id: p.id, handle: p.handle, title: p.title, category: p.category, image_url: p.image_url ?? null,
    price, mrp, save_pct: mrp > price ? Math.round((1 - price / mrp) * 100) : 0,
    in_stock: p.available !== false && p.in_stock !== false, rx: !!p.rx_required, vaccine: isVaccine(p),
  };
}
export async function productsByHandle(handles: string[]): Promise<Map<string, Row>> {
  const hs = [...new Set(handles.filter((h) => HANDLE.test(h)))].slice(0, 40);
  if (!hs.length) return new Map();
  const { data } = await db.from('shop_products').select(PRODUCT_COLS).in('handle', hs);
  return new Map((data ?? []).map((p: Row) => [p.handle, p]));
}
export type CartLine = { handle: string; qty: number };
export function cleanCart(raw: unknown): CartLine[] {
  const out = new Map<string, number>();
  for (const it of Array.isArray(raw) ? raw.slice(0, 40) : []) {
    const h = String((it as Row)?.handle ?? '');
    const q = Math.floor(Number((it as Row)?.qty));
    if (HANDLE.test(h) && q >= 1) out.set(h, Math.min(MAX_QTY, q));
  }
  return [...out].map(([handle, qty]) => ({ handle, qty }));
}
// deno-lint-ignore no-explicit-any
export async function priceCart(cart: CartLine[], c: any) {
  const map = await productsByHandle(cart.map((l) => l.handle));
  const lines = cart.filter((l) => map.has(l.handle)).map((l) => {
    const p = map.get(l.handle)!;
    return { ...card(p), qty: l.qty, line_total: r2(unitPrice(p) * l.qty) };
  });
  const subtotal = r2(lines.reduce((t, l) => t + l.line_total, 0));
  const d = c.delivery;
  return {
    lines, subtotal,
    delivery_fee: subtotal > 0 && subtotal < d.free_min ? d.fee : 0,
    free_delivery_gap: subtotal < d.free_min ? r2(d.free_min - subtotal) : 0,
    needs_rx: lines.some((l) => l.rx),
  };
}

export async function searchProducts(query: string, category?: string, limit = 6): Promise<Row[]> {
  limit = Math.max(1, Math.min(limit, 10));
  let rows: Row[] = [];
  if (query) {
    const { data } = await db.rpc('search_products', { search_query: query, result_limit: limit });
    rows = (data ?? []) as Row[];
  }
  if (!rows.length && category) {
    const { data } = await db.from('shop_products').select(PRODUCT_COLS).ilike('category', `%${category}%`).eq('available', true).limit(limit);
    rows = data ?? [];
  }
  if (!rows.length && query) {
    const words = query.toLowerCase().split(/\W+/).filter(Boolean);
    const { data: maps } = await db.from('problem_mappings').select('keywords, category, priority').order('priority', { ascending: false });
    const hit = (maps ?? []).find((m: Row) => (m.keywords ?? []).some((k: string) => words.includes(String(k).toLowerCase())));
    if (hit) {
      const { data } = await db.from('shop_products').select(PRODUCT_COLS).eq('category', hit.category).eq('available', true).limit(limit);
      rows = data ?? [];
    }
  }
  if (!rows.length && query) {
    const w = query.replace(/[%_,()]/g, ' ').trim().split(/\s+/).filter((x) => x.length > 2).slice(0, 3);
    if (w.length) {
      const { data } = await db.from('shop_products').select(PRODUCT_COLS).or(w.map((x) => `title.ilike.%${x}%`).join(',')).eq('available', true).limit(limit);
      rows = data ?? [];
    }
  }
  return rows;
}

// ── ops board (staff only) ──
export async function staffFrom(user: { id: string } | null) {
  if (!user) return null;
  const { data } = await db.from('staff').select('id, name, role').eq('auth_user_id', user.id).eq('active', true).maybeSingle();
  return data;
}
export const OPS_COLS = 'id, order_number, created_at, paid_at, customer_name, customer_phone, items, subtotal, delivery_fee, total, status, payment_status, delivery_status, fulfilment, shipping_address, pincode, channel, promised_date, tracking_url, rx_status, prescription_id, logistics_alerted_at, logistics_acked_at, logistics_issue, shipped_at, delivered_at, courier, awb, courier_status, courier_error, label_path, weight_g';

export async function myOrders(phone: string, limit = 20) {
  if (!/^\d{10}$/.test(phone)) return [];
  const { data } = await db.from('shop_orders')
    .select('id, order_number, created_at, items, subtotal, delivery_fee, total, status, payment_status, delivery_status, fulfilment, promised_date, tracking_url, shipped_at, delivered_at, rx_status, logistics_acked_at, logistics_alerted_at')
    .like('customer_phone', `%${phone}`)
    .not('status', 'eq', 'test')
    .order('created_at', { ascending: false }).limit(limit);
  return (data ?? []) as Row[];
}

// ── razorpay ─────────────────────────────────────────────────────
export function safeEq(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
