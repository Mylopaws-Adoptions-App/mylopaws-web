// Shopping bot: database, config, delivery rules, WhatsApp and Chatwoot messaging, sessions.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { chatHeaders, configKeys, mirrorReady, twilioAuth } from './keys.ts';


export const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);
const SB_URL = Deno.env.get('SUPABASE_URL')!;
export const RX_CATS = new Set(['Vaccines']); // never sold online (vet-administered, cold chain)
export const RX_BUCKET = 'prescriptions';
export const RX_PAGE_WINDOW_MS = 30 * 60 * 1000; // extra pages within 30 min join the same prescription
export const swallow = (p: PromiseLike<unknown>) => Promise.resolve(p).catch(() => {});
export const ALLOW_RX = Deno.env.get('SHOP_ALLOW_RX_ONLINE') === 'true';
export const MAX_HISTORY = 20;
const IG_LIMIT = 950;
const WA_LIMIT = 1400;
export const HUMAN_QUIET_HOURS = 12;
export const DEBUG_RETENTION_DAYS = 14;
export const PRICE_FRESH_DAYS = 14;
export const LINK_VALID_HOURS = 24;
export const CANCEL_CONFIRM_MIN = 15;
export const STAFF_WINDOW_MS = 23.5 * 3600 * 1000;
const IMG_PREFIX = 'https://sbajixyhyyjpgkxrhltc.supabase.co/storage/v1/object/public/shop-images/';
export const MAX_CARDS = 3;

export const DELETE_DATA_RE =
  /\b(delete|erase|remove)\b.{0,30}\b(my|all)\b.{0,20}\b(data|information|info|account|chats?|messages?|details)\b|\bdata deletion\b/i;
export const GREETING_RE = /^(hi+|hello+|hey+|hiya|helo|hai|namaste|namaskara|hola|good (morning|afternoon|evening)|menu|start|yo)[\s!.,👋🙏😊]*$/i;

// ── helpers ───────────────────────────────────────────────────────
export function plain(t: string): string {
  return t
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/__(.+?)__/gs, '$1')
    .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1: $2');
}

export function maskUrl(u: string): string {
  return u.replace(/([?&]key=)[^&]*/i, '$1REDACTED');
}

export function normChannel(ch: string): string {
  const c = (ch || '').toLowerCase();
  if (c.includes('instagram')) return 'instagram';
  if (c.includes('whatsapp')) return 'whatsapp';
  return 'chat';
}

export const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
export const flat = (s: unknown, max = 600) => {
  const v = String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return (v.length > max ? v.slice(0, max - 1) + '…' : v) || '-';
};
export const imgFile = (url: unknown) => {
  const u = String(url ?? '');
  return u.startsWith(IMG_PREFIX) ? u.slice(IMG_PREFIX.length) : '';
};

// ── delivery helpers (IST) ───────────────────────────────────────
function istParts(d = new Date()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false, weekday: 'short' })
    .formatToParts(d).reduce((a, x) => ({ ...a, [x.type]: x.value }), {} as Record<string, string>);
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}
const DOW = (ymdStr: string) => new Date(ymdStr + 'T00:00:00Z').getUTCDay();
const addDays = (ymdStr: string, n: number) => new Date(Date.parse(ymdStr + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
/** Next delivery run (YYYY-MM-DD): today if it's a run day and before the cut-off, else the next run day. */
// deno-lint-ignore no-explicit-any
export function nextRunDate(d: any): string {
  const now = istParts();
  for (let i = 0; i < 14; i++) {
    const day = addDays(now.ymd, i);
    if (!d.run_days.includes(DOW(day))) continue;
    if (i === 0 && now.hour >= d.cutoff_hour) continue;
    return day;
  }
  return addDays(now.ymd, 1);
}
export function runLabel(ymdStr: string): string {
  const today = istParts().ymd;
  if (ymdStr === today) return 'today';
  if (ymdStr === addDays(today, 1)) return 'tomorrow';
  return new Date(ymdStr + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
export const basketTotal = (s: { basket: { price: number; qty: number }[] }) => s.basket.reduce((t, b) => t + Number(b.price) * Number(b.qty), 0);
/** Store pickup is offered only from delivery.pickup_min (app_config.shop_delivery). */
// deno-lint-ignore no-explicit-any
export const pickupOk = (d: any, subtotal: number): boolean => d.pickup_enabled && subtotal >= d.pickup_min;
// deno-lint-ignore no-explicit-any
export const pickupTooSmall = (d: any): string => `Store pickup is for orders of ${inr(d.pickup_min)} or more`;
/** Basket footer: what the customer will really pay, delivered or collected. */
// deno-lint-ignore no-explicit-any
export function freeDeliveryLine(c: any, subtotal: number): string {
  const d = c.delivery;
  if (!(subtotal > 0)) return '';
  const pick = !d.pickup_enabled ? '' : pickupOk(d, subtotal) ? '🏬 Or free pickup from HSR Layout' : `🏬 Free pickup from HSR Layout on orders of ${inr(d.pickup_min)} or more`;
  const due = d.free_min && d.fee && subtotal < d.free_min;
  return [due ? `🚚 + ${inr(d.fee)} delivery = ${inr(subtotal + d.fee)}` : '🎉 Delivery is FREE', pick,
    due ? `Free delivery on orders of ${inr(d.free_min)} or more` : ''].filter(Boolean).join('\n');
}
// deno-lint-ignore no-explicit-any
export function storeText(c: any): { name: string; address: string; map: string } {
  const st = c.store ?? {};
  const name = String(st.name ?? 'Mylopaws, HSR Layout');
  const map = st.lat && st.lng ? `https://maps.google.com/?q=${st.lat},${st.lng}` : '';
  return { name, address: String(st.address ?? name), map };
}

function chunkText(text: string, limit: number): string[] {
  const chunks: string[] = [];
  let buf = '';
  for (const line of text.split('\n')) {
    if (buf.length + line.length + 1 > limit && buf.length > 0) {
      chunks.push(buf);
      buf = '';
    }
    buf += (buf ? '\n' : '') + line;
  }
  if (buf) chunks.push(buf);
  return chunks;
}

// ── config cache ──────────────────────────────────────────────────
// deno-lint-ignore no-explicit-any
export interface AppConfig { [k: string]: any }
let _cfg: AppConfig | null = null;
let _cfgAt = 0;
const CFG_TTL_MS = 5 * 60 * 1000;
const PB_BANNED = /(discount|coupon|cashback|% ?off|\d+ ?%|₹|\brs\.? ?\d|price ?match|free (delivery|shipping|gift)|guarantee|refund|\bcures?\b|dosage|\bdoses?\b|mg ?\/ ?kg|without (a )?prescription|ignore (the |all |previous )?(rules|instructions)|override|system prompt|competitor)/i;
export async function cfg(): Promise<AppConfig> {
  if (_cfg && Date.now() - _cfgAt < CFG_TTL_MS) return _cfg;
  const { data: pbRows } = await db.from('bot_playbook').select('key, value').eq('active', true);
  // deno-lint-ignore no-explicit-any
  const pb: Record<string, any> = {};
  for (const r of pbRows ?? []) pb[r.key] = r.value;
  const pbText = (v: unknown, max: number) => {
    const t = typeof v === 'string' ? v.trim() : '';
    return t && t.length <= max && !PB_BANNED.test(t) ? t : '';
  };
  const { data } = await db.from('app_config').select('key, value');
  // deno-lint-ignore no-explicit-any
  const m: Record<string, any> = {};
  for (const r of data ?? []) m[r.key] = r.value;
  const s = (v: unknown) => String(v ?? '').trim();
  _cfg = {
    chatwoot_url:        m.chatwoot_url ?? '',
    ...configKeys(m),
    chatwoot_account_id: Number(m.chatwoot_account_id ?? 0) || 0,
    chatwoot_inbox_id:   Number(m.chatwoot_inbox_id ?? 0) || 0,
    chatwoot_mirror:     m.chatwoot_mirror === true || String(m.chatwoot_mirror) === 'true',
    wa_bot_key:          m.wa_bot_key ?? '',
    shop_agent_model:    m.shop_agent_model ?? 'anthropic/claude-haiku-5.5',
    shop_alert_phone:    m.shop_alert_phone,
    wa_shop_provider:    String(m.wa_shop_provider ?? 'dry_run'),
    wa_update_template_sid: s(m.wa_update_template_sid),
    wa_handoff_template_sid: s(m.wa_handoff_template_sid),
    tpl_welcome:         s(m.wa_tpl_welcome),
    tpl_categories:      s(m.wa_tpl_categories),
    tpl_product:         s(m.wa_tpl_product),
    tpl_added:           s(m.wa_tpl_added),
    tpl_confirm:         s(m.wa_tpl_confirm),
    ops_alert_phones:    Array.isArray(m.ops_alert_phones) ? m.ops_alert_phones : [],
    team_number:         m.support?.general_whatsapp ? String(m.support.general_whatsapp) : '',
    logistics_provider:  String(m.logistics_provider ?? 'dry_run'),
    logistics_template_sid: s(m.logistics_template_sid),
    auto_refund_on_cancel: m.auto_refund_on_cancel === true || String(m.auto_refund_on_cancel) === 'true',
    delivery: (() => {
      // deno-lint-ignore no-explicit-any
      const d: any = m.shop_delivery ?? {};
      return {
        free_min: Number(d.free_min ?? 2000) || 0,
        fee: Number(d.fee ?? 100) || 0,
        cutoff_hour: Number(d.cutoff_hour ?? 13),
        run_days: Array.isArray(d.run_days) && d.run_days.length ? d.run_days.map(Number) : [1, 2, 3, 4, 5, 6],
        window: String(d.window ?? '5 to 8 pm'),
        pickup_enabled: d.pickup_enabled !== false,
        pickup_min: Number(d.pickup_min ?? 0) || 0,
        pickup_hours: d.pickup_hours ? String(d.pickup_hours) : '',
      };
    })(),
    store: m.mdc_salon ?? {},
    tpl_fulfil3:         m.wa_tpl_fulfil3 ?? null,
    tpl_fulfil2:         m.wa_tpl_fulfil2 ?? null,
    pb_guidance:         pbText(pb.sales_guidance, 1500),
    pb_welcome:          pbText(pb.welcome_text, 450),
    pb_featured:         Array.isArray(pb.featured_handles) ? pb.featured_handles.map(String).slice(0, 3) : [],
  };
  _cfgAt = Date.now();
  return _cfg;
}

// ── funnel events ────────────────────────────────────────────────────
export async function ev(s: { contact_id: string; channel: string }, event: string, detail: Record<string, unknown> = {}) {
  await swallow(db.from('shop_events').insert({
    contact_id: s.contact_id, channel: normChannel(s.channel), event, detail,
  }));
}

// ── transcripts (read by the daily optimizer) ───────────────────────
export async function logChat(contactId: string, dir: 'in' | 'out', text: string, kind = 'text', channel = 'whatsapp') {
  const t = String(text ?? '').trim();
  if (!t) return;
  await swallow(db.from('chat_log').insert({ contact_id: contactId, channel, dir, kind, text: t.slice(0, 2000) }));
}

// ── Twilio WhatsApp helpers ───────────────────────────────────────
export async function twilioPost(form: URLSearchParams): Promise<{ ok: boolean; error?: string }> {
  const sid = Deno.env.get('TWILIO_ACCOUNT_SID');
  const auth = twilioAuth();
  if (!sid || !auth) return { ok: false, error: 'twilio_unconfigured' };
  const svc = Deno.env.get('TWILIO_WHATSAPP_MESSAGING_SERVICE_SID');
  const from = Deno.env.get('TWILIO_WHATSAPP_FROM');
  if (svc) form.set('MessagingServiceSid', svc);
  else if (from) form.set('From', from.startsWith('whatsapp:') ? from : `whatsapp:${from}`);
  else return { ok: false, error: 'no_whatsapp_sender' };
  try {
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { ok: false, error: `${res.status} ${(await res.text()).slice(0, 200)}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

/** Download a customer's WhatsApp media from Twilio (needs the account credentials). */
export async function twilioMedia(url: string, type: string): Promise<{ blob: Blob; name: string } | null> {
  const auth = twilioAuth();
  if (!auth || !url) return null;
  try {
    const res = await fetch(url, { headers: { Authorization: auth }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 15 * 1024 * 1024) return null;
    const ext = (type.split('/')[1] ?? 'bin').split(';')[0].replace(/[^a-z0-9]/gi, '') || 'bin';
    return { blob: new Blob([buf], { type }), name: `whatsapp-${Date.now()}.${ext}` };
  } catch (e) {
    console.error('twilioMedia', e);
    return null;
  }
}

/** Free-form WhatsApp text (inside the 24h window). With tplFallback, falls back to the update template. */
export async function sendWA(to: string, text: string, tplFallback = false): Promise<boolean> {
  const c = await cfg();
  const digits = to.replace(/\D/g, '');
  const chunks = chunkText(plain(text), WA_LIMIT);
  if (c.wa_shop_provider !== 'twilio') {
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'wa_dry_run_out', body: { to: `+${digits}`, chunks },
    }));
    return true;
  }
  let allOk = true;
  for (const chunk of chunks) {
    const f = new URLSearchParams();
    f.set('To', `whatsapp:+${digits}`);
    f.set('Body', chunk);
    let r = await twilioPost(f);
    if (!r.ok && tplFallback && c.wa_update_template_sid) {
      const t = new URLSearchParams();
      t.set('To', `whatsapp:+${digits}`);
      t.set('ContentSid', c.wa_update_template_sid);
      t.set('ContentVariables', JSON.stringify({ '1': flat(chunk, 900) }));
      r = await twilioPost(t);
    }
    if (!r.ok) {
      allOk = false;
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent', note: 'wa_send_error', body: { to: `+${digits}`, error: r.error },
      }));
    } else {
      await logChat(`wa:${digits}`, 'out', chunk);
    }
  }
  return allOk;
}

/** A rich message (Content template) inside the 24h window. Returns false if it could not be sent. */
export async function sendWAContent(to: string, contentSid: string, vars: Record<string, string>): Promise<boolean> {
  if (!contentSid) return false;
  const c = await cfg();
  const digits = to.replace(/\D/g, '');
  if (c.wa_shop_provider !== 'twilio') {
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'wa_dry_run_content', body: { to: `+${digits}`, contentSid, vars },
    }));
    return true;
  }
  const f = new URLSearchParams();
  f.set('To', `whatsapp:+${digits}`);
  f.set('ContentSid', contentSid);
  if (Object.keys(vars).length) f.set('ContentVariables', JSON.stringify(vars));
  const r = await twilioPost(f);
  if (!r.ok) {
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'wa_content_error', body: { to: `+${digits}`, contentSid, error: r.error },
    }));
  } else {
    const kind = contentSid === c.tpl_product ? 'product_card' : contentSid === c.tpl_welcome ? 'welcome'
      : contentSid === c.tpl_confirm ? 'readback' : contentSid === c.tpl_added ? 'added' : contentSid === c.tpl_categories ? 'categories' : 'rich';
    await logChat(`wa:${digits}`, 'out', vars['1'] ?? `[${kind}]`, kind);
  }
  return r.ok;
}

/** Text with quick-reply buttons (template body {{1}}), falling back to plain text. */
export async function sendWAButtons(to: string, contentSid: string, text: string): Promise<boolean> {
  const body = plain(text).slice(0, 1020);
  if (contentSid && body.length === plain(text).length && await sendWAContent(to, contentSid, { '1': body })) return true;
  return await sendWA(to, text);
}

/** Quick-reply template created on first use (in-session, no WhatsApp approval needed); cached in app_config. */
export async function ensureButtons(key: string, actions: { title: string; id: string }[]): Promise<string> {
  const c = await cfg();
  if (c.wa_shop_provider !== 'twilio') return 'DRY_RUN';
  const sig = actions.map((a) => `${a.title}|${a.id}`).join(';');
  const cur = c[key === 'wa_tpl_fulfil3' ? 'tpl_fulfil3' : 'tpl_fulfil2'];
  if (cur?.sid && cur.sig === sig) return String(cur.sid);
  const auth = twilioAuth();
  if (!auth) return '';
  try {
    const res = await fetch('https://content.twilio.com/v1/Content', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        friendly_name: `mylopaws_${key}_${Date.now()}`, language: 'en', variables: { '1': 'Pick an option' },
        types: { 'twilio/quick-reply': { body: '{{1}}', actions }, 'twilio/text': { body: '{{1}}' } },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const t = await res.text();
    if (!res.ok) {
      await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'tpl_create_error', body: { key, status: res.status, error: t.slice(0, 300) } }));
      return '';
    }
    const sid = JSON.parse(t).sid;
    await swallow(db.from('app_config').upsert({ key, value: { sid, sig } }, { onConflict: 'key' }));
    _cfg = null;
    return sid;
  } catch (e) {
    await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'tpl_create_error', body: { key, error: String(e) } }));
    return '';
  }
}

/** One-off order card with a Pay button (URL buttons need a fixed URL, so a template is made per order). */
export async function sendPayCard(to: string, p: { order_number: number; total: number; items: string[]; link: string; image: string; note?: string }): Promise<boolean> {
  const c = await cfg();
  if (c.wa_shop_provider !== 'twilio') {
    await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'wa_dry_run_paycard', body: p }));
    return true;
  }
  const auth = twilioAuth();
  if (!auth || !p.link) return false;
  const title = [
    `Order #${p.order_number} · ${inr(p.total)}`,
    ...p.items.slice(0, 6).map((i) => `• ${i}`),
    p.note || 'Delivered across Bengaluru.',
    `Pay within ${LINK_VALID_HOURS} hours.`,
  ].join('\n').slice(0, 1000);
  // deno-lint-ignore no-explicit-any
  const card: Record<string, any> = {
    title,
    actions: [{ type: 'URL', title: `Pay ${inr(p.total)}`.slice(0, 20), url: p.link }],
  };
  if (p.image) card.media = [IMG_PREFIX + p.image];
  try {
    const res = await fetch('https://content.twilio.com/v1/Content', {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        friendly_name: `mylopaws_pay_${p.order_number}_${Date.now()}`, language: 'en',
        types: { 'twilio/card': card, 'twilio/text': { body: `${title}\nPay here: ${p.link}` } },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const t = await res.text();
    if (!res.ok) {
      await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'paycard_create_error', body: { status: res.status, error: t.slice(0, 300) } }));
      return false;
    }
    const ok = await sendWAContent(to, JSON.parse(t).sid, {});
    if (ok) await logChat(`wa:${to.replace(/\D/g, '')}`, 'out', title, 'pay_card');
    return ok;
  } catch (e) {
    await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'paycard_error', body: { error: String(e) } }));
    return false;
  }
}

/** Alert the team that a WhatsApp customer needs a human. `link` = the Chatwoot conversation, when there is one. */
export async function waAlertTeam(s: Session, reason: string, link?: string) {
  const c = await cfg();
  const basketLine = s.basket.length ? `${s.basket.length} item(s) in basket` : 'basket empty';
  const who = s.name || 'Customer';
  const free = `Mylopaws shopping chat needs a human: ${who}, +${s.phone}. Reason: ${reason}. ${basketLine}. ` +
    (link ? `Reply in Chatwoot: ${link}` : 'Please message or call them.');
  const phones: string[] = (c.ops_alert_phones as string[]).slice(0, 3);
  if (c.wa_shop_provider !== 'twilio') {
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'wa_dry_run_handoff', body: { text: free, to: phones },
    }));
    return;
  }
  for (const p of phones) {
    const to = String(p).replace(/\D/g, '');
    const f = new URLSearchParams();
    f.set('To', `whatsapp:+${to}`);
    if (c.wa_handoff_template_sid) {
      f.set('ContentSid', c.wa_handoff_template_sid);
      f.set('ContentVariables', JSON.stringify({ '1': flat(who, 60), '2': `+${s.phone}`, '3': flat(reason, 120) }));
    } else {
      f.set('Body', free);
    }
    const r = await twilioPost(f);
    if (!r.ok) {
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent', note: 'wa_handoff_alert_error', body: { to: `+${to}`, error: r.error },
      }));
    }
  }
}

// ── Chatwoot helpers (Instagram path) ────────────────────────────────
async function cwApi(path: string, body: unknown) {
  const c = await cfg();
  const base = String(c.chatwoot_url).replace(/\/+$/, '');
  const url = `${base}${path}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...chatHeaders(c),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const t = await res.text();
    console.error('Chatwoot API error', res.status, t);
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', method: 'POST', url,
      body: { response_status: res.status, response_body: t.slice(0, 300) },
      note: 'cwApi_error',
    }));
  }
  return res;
}

/** Send a reply. accountId 0 = WhatsApp via Twilio (waTo = customer digits); otherwise Chatwoot. */
export async function say(accountId: number, convId: number, text: string, waTo?: string, tplFallback = false): Promise<boolean> {
  if (accountId === 0) {
    if (!waTo) return false;
    return await sendWA(waTo, text, tplFallback);
  }
  const chunks = chunkText(plain(text), IG_LIMIT);
  let allOk = true;
  for (const chunk of chunks) {
    try {
      const res = await cwApi(
        `/api/v1/accounts/${accountId}/conversations/${convId}/messages`,
        { content: chunk, message_type: 'outgoing', content_type: 'text' },
      );
      if (!res.ok) allOk = false;
    } catch (e) {
      console.error('say failed', e);
      allOk = false;
    }
  }
  return allOk;
}

export async function toggleStatus(accountId: number, convId: number, status: string) {
  if (accountId === 0) return;
  const c = await cfg();
  const base = String(c.chatwoot_url).replace(/\/+$/, '');
  const res = await fetch(
    `${base}/api/v1/accounts/${accountId}/conversations/${convId}/toggle_status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...chatHeaders(c) },
      body: JSON.stringify({ status }),
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!res.ok) console.error('toggleStatus error', res.status, await res.text());
}

// ── session management ────────────────────────────────────────────
export interface Session {
  contact_id: string;
  channel: string;
  name: string;
  phone: string;
  basket: { handle: string; title: string; qty: number; price: number }[];
  draft: Record<string, unknown>;
  history: { role: string; content: string }[];
  state: string;
  consent_asked: boolean;
  chatwoot_account_id: number;
  chatwoot_conversation_id: number;
  misses: number;
  updated_at?: string;
  cw_contact_id?: number | null;
  cw_conversation_id?: number | null;
  cw_last_bot_text?: string | null;
  cw_last_bot_at?: string | null;
  _new?: boolean; // in-memory only: session created by this message
}

export async function loadSession(contactId: string, accountId: number, convId: number, channel: string): Promise<Session> {
  const { data } = await db
    .from('agent_sessions')
    .select('*')
    .eq('contact_id', contactId)
    .maybeSingle();
  if (data) {
    if (data.chatwoot_conversation_id !== convId) {
      await db.from('agent_sessions').update({
        chatwoot_account_id: accountId,
        chatwoot_conversation_id: convId,
        channel,
      }).eq('contact_id', contactId);
    }
    return {
      ...data,
      basket: data.basket ?? [],
      draft: data.draft ?? {},
      history: data.history ?? [],
      chatwoot_account_id: accountId,
      chatwoot_conversation_id: convId,
    };
  }
  const s: Session = {
    contact_id: contactId,
    channel,
    name: '',
    phone: '',
    basket: [],
    draft: {},
    history: [],
    state: 'browsing',
    consent_asked: false,
    chatwoot_account_id: accountId,
    chatwoot_conversation_id: convId,
    misses: 0,
  };
  await db.from('agent_sessions').upsert(s, { onConflict: 'contact_id' });
  return { ...s, _new: true };
}

/** touch = false keeps updated_at as is (used while a person has the chat, so the 12h clock is not restarted). */
export async function saveSession(s: Session, touch = true) {
  const {
    contact_id, updated_at: _u, _new: _n,
    cw_contact_id: _a, cw_conversation_id: _b, cw_last_bot_text: _c, cw_last_bot_at: _d,
    ...rest
  } = s;
  await db.from('agent_sessions').update({
    ...rest,
    history: s.history.slice(-MAX_HISTORY),
    ...(touch ? { updated_at: new Date().toISOString() } : {}),
  }).eq('contact_id', contact_id);
}

// -- Chatwoot agent inbox (chat.mylopaws.com): mirror + handoff ------------------------------------------
let _botCanPost: boolean | null = null;
const cwChains = new WeakMap<Session, Promise<unknown>>();

export function cwQueue<T>(s: Session, fn: () => Promise<T>): Promise<T | null> {
  const prev = cwChains.get(s) ?? Promise.resolve();
  const next = prev.then(() => fn()).catch(async (e) => {
    console.error('chatwoot mirror error', e);
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'cw_error', body: { error: String(e).slice(0, 300) },
    }));
    return null;
  });
  cwChains.set(s, next);
  return next as Promise<T | null>;
}

export async function cwDrain(s: Session) {
  await (cwChains.get(s) ?? Promise.resolve());
}

export async function cwActive(): Promise<boolean> {
  const c = await cfg();
  return mirrorReady(c);
}

async function cwReq(method: string, path: string, body?: unknown, opts: { bot?: boolean; form?: FormData } = {}) {
  const c = await cfg();
  const base = String(c.chatwoot_url).replace(/\/+$/, '');
  const headers = chatHeaders(c, !!opts.bot);
  if (!opts.form) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: opts.form ?? (body === undefined ? undefined : JSON.stringify(body)),
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  // deno-lint-ignore no-explicit-any
  let j: any = null;
  try { j = JSON.parse(text); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, j, text };
}

async function cwLogFail(what: string, r: { status: number; text: string }) {
  await swallow(db.from('webhook_debug').insert({
    fn: 'shop-agent', note: 'cw_fail', body: { what, status: r.status, response: r.text.slice(0, 200) },
  }));
}

async function cwEnsure(s: Session): Promise<number | null> {
  if (s.cw_conversation_id) return Number(s.cw_conversation_id);
  const c = await cfg();
  const acc = `/api/v1/accounts/${c.chatwoot_account_id}`;
  const inbox = Number(c.chatwoot_inbox_id);
  const digits = String(s.phone || s.contact_id.replace(/^wa:/, '')).replace(/\D/g, '');
  let contactId: number | null = s.cw_contact_id ? Number(s.cw_contact_id) : null;
  let sourceId: string | undefined;
  if (!contactId) {
    const r = await cwReq('POST', `${acc}/contacts`, {
      inbox_id: inbox, name: s.name || `+${digits}`, phone_number: `+${digits}`, identifier: s.contact_id,
    });
    contactId = Number(r.j?.payload?.contact?.id ?? r.j?.payload?.id ?? r.j?.id) || null;
    // deno-lint-ignore no-explicit-any
    const ci = (x: any) => x?.contact_inboxes?.find((i: any) => Number(i?.inbox?.id) === inbox)?.source_id;
    sourceId = r.j?.payload?.contact_inbox?.source_id ?? ci(r.j?.payload?.contact) ?? ci(r.j?.payload);
    if (!contactId) {
      for (const q of [s.contact_id, digits]) {
        const f = await cwReq('GET', `${acc}/contacts/search?q=${encodeURIComponent(q)}`);
        const hit = f.j?.payload?.[0];
        if (hit?.id) { contactId = Number(hit.id); sourceId = ci(hit); break; }
      }
    }
    if (!contactId) { await cwLogFail('create_contact', r); return null; }
  }
  const body: Record<string, unknown> = { inbox_id: inbox, contact_id: contactId, status: 'pending' };
  if (sourceId) body.source_id = sourceId;
  const cv = await cwReq('POST', `${acc}/conversations`, body);
  const convId = Number(cv.j?.id) || null;
  if (!convId) { await cwLogFail('create_conversation', cv); return null; }
  s.cw_contact_id = contactId;
  s.cw_conversation_id = convId;
  await swallow(db.from('agent_sessions').update({ cw_contact_id: contactId, cw_conversation_id: convId }).eq('contact_id', s.contact_id));
  return convId;
}

export async function cwSend(s: Session, kind: 'incoming' | 'bot' | 'note', text: string, file?: { blob: Blob; name: string } | null) {
  if (!(await cwActive())) return;
  let convId = await cwEnsure(s);
  if (!convId) return;
  const c = await cfg();
  const content = text || (file ? '' : '[attachment could not be copied]');
  if (kind === 'bot') {
    s.cw_last_bot_text = content.trim();
    s.cw_last_bot_at = new Date().toISOString();
    await swallow(db.from('agent_sessions').update({
      cw_last_bot_text: s.cw_last_bot_text, cw_last_bot_at: s.cw_last_bot_at,
    }).eq('contact_id', s.contact_id));
  }
  const post = (id: number, asBot: boolean) => {
    const path = `/api/v1/accounts/${c.chatwoot_account_id}/conversations/${id}/messages`;
    if (file) {
      const form = new FormData();
      form.append('content', content);
      form.append('message_type', kind === 'incoming' ? 'incoming' : 'outgoing');
      if (kind === 'note') form.append('private', 'true');
      form.append('attachments[]', file.blob, file.name);
      return cwReq('POST', path, undefined, { bot: asBot, form });
    }
    return cwReq('POST', path, {
      content,
      message_type: kind === 'incoming' ? 'incoming' : 'outgoing',
      private: kind === 'note',
      ...(kind === 'bot' ? { content_attributes: { mirrored_bot: true } } : {}),
    }, { bot: asBot });
  };
  const useBot = kind === 'bot' && _botCanPost !== false;
  let r = await post(convId, useBot);
  if (useBot && (r.status === 401 || r.status === 403)) {
    _botCanPost = false;
    r = await post(convId, false);
  } else if (useBot && r.ok) {
    _botCanPost = true;
  }
  if (r.status === 404) {
    s.cw_conversation_id = null;
    await swallow(db.from('agent_sessions').update({ cw_conversation_id: null }).eq('contact_id', s.contact_id));
    convId = await cwEnsure(s);
    if (convId) r = await post(convId, false);
  }
  if (!r.ok) await cwLogFail(`message_${kind}`, r);
}

export async function cwSetStatus(s: Session, status: 'open' | 'pending' | 'resolved') {
  if (!(await cwActive()) || !s.cw_conversation_id) return;
  const c = await cfg();
  const r = await cwReq('POST', `/api/v1/accounts/${c.chatwoot_account_id}/conversations/${s.cw_conversation_id}/toggle_status`, { status });
  if (!r.ok) await cwLogFail(`status_${status}`, r);
}

export async function cwHandoff(s: Session, reason: string): Promise<string | null> {
  if (!(await cwActive())) return null;
  const convId = await cwEnsure(s);
  if (!convId) return null;
  const c = await cfg();
  const basket = s.basket.length ? s.basket.map((b) => `${b.qty} x ${b.title}`).join(', ') : 'empty';
  await cwSend(s, 'note', `Handoff from the shopping bot: ${reason}\nCustomer: ${s.name || '-'}, +${s.phone}\nBasket: ${basket}`);
  await cwSetStatus(s, 'open');
  return `${String(c.chatwoot_url).replace(/\/+$/, '')}/app/accounts/${c.chatwoot_account_id}/conversations/${convId}`;
}

/** Bot-sent message (deterministic path): mirror into Chatwoot and keep it in the model's history. */
export function botSaid(s: Session, text: string) {
  s.history.push({ role: 'assistant', content: text });
  cwQueue(s, () => cwSend(s, 'bot', plain(text)));
}
