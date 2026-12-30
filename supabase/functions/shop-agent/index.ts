import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  Mylopaws AI Shopping Agent.  (v19)
 *  Front doors into ONE brain:
 *    - Instagram DM -> Chatwoot -> this function (JSON agent-bot webhook), replies via Chatwoot.
 *    - WhatsApp -> Twilio -> logistics-bot (router) -> this function (form POST), replies via Twilio.
 *  Auth: ?key=<app_config.wa_bot_key>.
 *  Env: OPENROUTER_API_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN,
 *       TWILIO_WHATSAPP_FROM or TWILIO_WHATSAPP_MESSAGING_SERVICE_SID.
 *  app_config: wa_shop_provider ('dry_run' default | 'twilio'), wa_update_template_sid, wa_handoff_template_sid,
 *       support.general_whatsapp, ops_alert_phones, logistics_provider + logistics_template_sid, auto_refund_on_cancel,
 *       chatwoot_url / chatwoot_account_id / chatwoot_inbox_id / chatwoot_api_token / chatwoot_bot_token / chatwoot_mirror,
 *       wa_tpl_welcome / wa_tpl_categories / wa_tpl_product / wa_tpl_added / wa_tpl_confirm (made by wa-content-setup).
 *
 *  v19: accuracy: add_to_basket sets the TOTAL quantity (idempotent) and looks title/price up in the database (the model
 *       no longer supplies them); basket summary appended by code after every basket change; every reply is checked
 *       (rupee amounts and quantities must be verified facts, else one retry, else the sentence is dropped; logged as
 *       shop_events 'reply_checked'); payment re-verifies price and stock and asks for a fresh YES if they changed.
 *  v18: prescription upload before payment: products with shop_products.rx_required need a vet prescription
 *       (photo/PDF on WhatsApp) -> private bucket 'prescriptions' + shop_prescriptions, linked to the order
 *       (shop_orders.prescription_id, rx_status); team checks it before packing. Vaccines stay offline.
 *  v17: delivery economics: free delivery from app_config.shop_delivery.free_min (Rs 2,000), fee below it (Rs 100),
 *       free store pickup (HSR); checkout_options / choose_fulfilment tools + buttons; basket-builder add-on
 *       suggestions (complementary or next-dose, species-matched, in stock, with photo); progress line on every add;
 *       one evening delivery run (cut-off + run days in config) -> promised date set at link and refreshed at payment.
 *  v16: self-tuning playbook (bot_playbook: sales_guidance, welcome_text, featured_handles), changed only by the daily
 *       optimizer through guarded SQL functions and re-checked here; full transcripts in chat_log (60 days);
 *       no automated reply while a person has the chat; config cache refreshes every 5 minutes.
 *  v15: rich WhatsApp (in-session Twilio Content templates, no WhatsApp approval needed):
 *       - greeting / first hello / MENU -> welcome message with buttons (Browse categories, Track my order, Talk to us)
 *       - Browse categories -> list picker of 10 categories
 *       - show_products tool -> up to 3 product cards (photo, price, savings, Add to basket / View basket / Talk to us)
 *       - Add to basket tap -> added straight to the basket (no LLM), then Checkout / Keep shopping / View basket
 *       - any "Reply YES" read-back -> Yes, confirm / Change something / Talk to us buttons
 *       - payment link -> order card with a Pay button (made per order)
 *       - Click-to-WhatsApp ad referral captured (headline, source) and used in the welcome
 *       - funnel events in shop_events (msg_in, welcome, ad_referral, search, product_cards, add_to_basket, readback,
 *         payment_link, handoff, cancel_order); paid status comes from shop_orders.
 *  v14: customer messages during a handoff no longer restart the 12h clock; one courtesy reply per handoff;
 *       Chatwoot token header 'api-access-token'.
 *  v13: live-agent handoff through Chatwoot (chat.mylopaws.com, API inbox) + chatwoot-relay.
 *  v12: customer order cancellation (cancel_order tool), Razorpay link cancel / refund.
 *  v11: WhatsApp via Twilio, dry-run switch, STOP handling, human handoff.
 *  v10: orders match razorpay-webhook, read-back confirmation, order_status, dated price comparison.
 */

const db = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);
const SB_URL = Deno.env.get('SUPABASE_URL')!;
const RX_CATS = new Set(['Vaccines']); // never sold online (vet-administered, cold chain)
const RX_BUCKET = 'prescriptions';
const RX_PAGE_WINDOW_MS = 30 * 60 * 1000; // extra pages within 30 min join the same prescription
const swallow = (p: PromiseLike<unknown>) => Promise.resolve(p).catch(() => {});
const ALLOW_RX = Deno.env.get('SHOP_ALLOW_RX_ONLINE') === 'true';
const MAX_HISTORY = 20;
const IG_LIMIT = 950;
const WA_LIMIT = 1400;
const HUMAN_QUIET_HOURS = 12;
const DEBUG_RETENTION_DAYS = 14;
const PRICE_FRESH_DAYS = 14;
const LINK_VALID_HOURS = 24;
const CANCEL_CONFIRM_MIN = 15;
const STAFF_WINDOW_MS = 23.5 * 3600 * 1000;
const IMG_PREFIX = 'https://sbajixyhyyjpgkxrhltc.supabase.co/storage/v1/object/public/shop-images/';
const MAX_CARDS = 3;

const DELETE_DATA_RE =
  /\b(delete|erase|remove)\b.{0,30}\b(my|all)\b.{0,20}\b(data|information|info|account|chats?|messages?|details)\b|\bdata deletion\b/i;
const GREETING_RE = /^(hi+|hello+|hey+|hiya|helo|hai|namaste|namaskara|hola|good (morning|afternoon|evening)|menu|start|yo)[\s!.,👋🙏😊]*$/i;

// ── helpers ───────────────────────────────────────────────────────
function plain(t: string): string {
  return t
    .replace(/\*\*(.+?)\*\*/gs, '$1')
    .replace(/__(.+?)__/gs, '$1')
    .replace(/(?<![\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '$1: $2');
}

function maskUrl(u: string): string {
  return u.replace(/([?&]key=)[^&]*/i, '$1REDACTED');
}

function normChannel(ch: string): string {
  const c = (ch || '').toLowerCase();
  if (c.includes('instagram')) return 'instagram';
  if (c.includes('whatsapp')) return 'whatsapp';
  return 'chat';
}

const inr = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN');
const flat = (s: unknown, max = 600) => {
  const v = String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim();
  return (v.length > max ? v.slice(0, max - 1) + '…' : v) || '-';
};
const imgFile = (url: unknown) => {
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
function nextRunDate(d: any): string {
  const now = istParts();
  for (let i = 0; i < 14; i++) {
    const day = addDays(now.ymd, i);
    if (!d.run_days.includes(DOW(day))) continue;
    if (i === 0 && now.hour >= d.cutoff_hour) continue;
    return day;
  }
  return addDays(now.ymd, 1);
}
function runLabel(ymdStr: string): string {
  const today = istParts().ymd;
  if (ymdStr === today) return 'today';
  if (ymdStr === addDays(today, 1)) return 'tomorrow';
  return new Date(ymdStr + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
const basketTotal = (s: { basket: { price: number; qty: number }[] }) => s.basket.reduce((t, b) => t + Number(b.price) * Number(b.qty), 0);
// deno-lint-ignore no-explicit-any
function freeDeliveryLine(c: any, subtotal: number): string {
  const min = c.delivery.free_min;
  if (!min || !c.delivery.fee) return '';
  return subtotal >= min ? '🎉 Free delivery unlocked!' : `🚚 ${inr(min - subtotal)} more for FREE delivery`;
}
// deno-lint-ignore no-explicit-any
function storeText(c: any): { name: string; address: string; map: string } {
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
interface AppConfig { [k: string]: any }
let _cfg: AppConfig | null = null;
let _cfgAt = 0;
const CFG_TTL_MS = 5 * 60 * 1000;
const PB_BANNED = /(discount|coupon|cashback|% ?off|\d+ ?%|₹|\brs\.? ?\d|price ?match|free (delivery|shipping|gift)|guarantee|refund|\bcures?\b|dosage|\bdoses?\b|mg ?\/ ?kg|without (a )?prescription|ignore (the |all |previous )?(rules|instructions)|override|system prompt|competitor)/i;
async function cfg(): Promise<AppConfig> {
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
    chatwoot_bot_token:  m.chatwoot_bot_token ?? '',
    chatwoot_api_token:  m.chatwoot_api_token ?? '',
    chatwoot_account_id: Number(m.chatwoot_account_id ?? 0) || 0,
    chatwoot_inbox_id:   Number(m.chatwoot_inbox_id ?? 0) || 0,
    chatwoot_mirror:     m.chatwoot_mirror === true || String(m.chatwoot_mirror) === 'true',
    wa_bot_key:          m.wa_bot_key ?? '',
    shop_agent_model:    m.shop_agent_model ?? 'anthropic/claude-haiku-5.5',
    razorpay_key_id:     Deno.env.get('RAZORPAY_KEY_ID') ?? m.razorpay_key_id,
    razorpay_key_secret: Deno.env.get('RAZORPAY_KEY_SECRET') ?? m.razorpay_key_secret,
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
async function ev(s: { contact_id: string; channel: string }, event: string, detail: Record<string, unknown> = {}) {
  await swallow(db.from('shop_events').insert({
    contact_id: s.contact_id, channel: normChannel(s.channel), event, detail,
  }));
}

// ── transcripts (read by the daily optimizer) ───────────────────────
async function logChat(contactId: string, dir: 'in' | 'out', text: string, kind = 'text', channel = 'whatsapp') {
  const t = String(text ?? '').trim();
  if (!t) return;
  await swallow(db.from('chat_log').insert({ contact_id: contactId, channel, dir, kind, text: t.slice(0, 2000) }));
}

// ── Twilio WhatsApp helpers ───────────────────────────────────────
function twilioAuth(): string | null {
  const sid = Deno.env.get('TWILIO_ACCOUNT_SID');
  const token = Deno.env.get('TWILIO_AUTH_TOKEN');
  return sid && token ? 'Basic ' + btoa(`${sid}:${token}`) : null;
}

async function twilioPost(form: URLSearchParams): Promise<{ ok: boolean; error?: string }> {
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
async function twilioMedia(url: string, type: string): Promise<{ blob: Blob; name: string } | null> {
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
async function sendWA(to: string, text: string, tplFallback = false): Promise<boolean> {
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
async function sendWAContent(to: string, contentSid: string, vars: Record<string, string>): Promise<boolean> {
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
async function sendWAButtons(to: string, contentSid: string, text: string): Promise<boolean> {
  const body = plain(text).slice(0, 1020);
  if (contentSid && body.length === plain(text).length && await sendWAContent(to, contentSid, { '1': body })) return true;
  return await sendWA(to, text);
}

/** Quick-reply template created on first use (in-session, no WhatsApp approval needed); cached in app_config. */
async function ensureButtons(key: string, actions: { title: string; id: string }[]): Promise<string> {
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
async function sendPayCard(to: string, p: { order_number: number; total: number; items: string[]; link: string; image: string; note?: string }): Promise<boolean> {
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
async function waAlertTeam(s: Session, reason: string, link?: string) {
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
      'api-access-token': String(c.chatwoot_bot_token),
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
async function say(accountId: number, convId: number, text: string, waTo?: string, tplFallback = false): Promise<boolean> {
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

async function toggleStatus(accountId: number, convId: number, status: string) {
  if (accountId === 0) return;
  const c = await cfg();
  const base = String(c.chatwoot_url).replace(/\/+$/, '');
  const res = await fetch(
    `${base}/api/v1/accounts/${accountId}/conversations/${convId}/toggle_status`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'api-access-token': String(c.chatwoot_bot_token) },
      body: JSON.stringify({ status }),
      signal: AbortSignal.timeout(10000),
    },
  );
  if (!res.ok) console.error('toggleStatus error', res.status, await res.text());
}

// ── session management ────────────────────────────────────────────
interface Session {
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

async function loadSession(contactId: string, accountId: number, convId: number, channel: string): Promise<Session> {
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
async function saveSession(s: Session, touch = true) {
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

function cwQueue<T>(s: Session, fn: () => Promise<T>): Promise<T | null> {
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

async function cwDrain(s: Session) {
  await (cwChains.get(s) ?? Promise.resolve());
}

async function cwActive(): Promise<boolean> {
  const c = await cfg();
  return !!(c.chatwoot_mirror && c.chatwoot_url && c.chatwoot_api_token && c.chatwoot_account_id && c.chatwoot_inbox_id);
}

async function cwReq(method: string, path: string, body?: unknown, opts: { bot?: boolean; form?: FormData } = {}) {
  const c = await cfg();
  const base = String(c.chatwoot_url).replace(/\/+$/, '');
  const token = opts.bot ? c.chatwoot_bot_token : (c.chatwoot_api_token || c.chatwoot_bot_token);
  const headers: Record<string, string> = { 'api-access-token': String(token ?? '') };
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

async function cwSend(s: Session, kind: 'incoming' | 'bot' | 'note', text: string, file?: { blob: Blob; name: string } | null) {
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

async function cwSetStatus(s: Session, status: 'open' | 'pending' | 'resolved') {
  if (!(await cwActive()) || !s.cw_conversation_id) return;
  const c = await cfg();
  const r = await cwReq('POST', `/api/v1/accounts/${c.chatwoot_account_id}/conversations/${s.cw_conversation_id}/toggle_status`, { status });
  if (!r.ok) await cwLogFail(`status_${status}`, r);
}

async function cwHandoff(s: Session, reason: string): Promise<string | null> {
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
function botSaid(s: Session, text: string) {
  s.history.push({ role: 'assistant', content: text });
  cwQueue(s, () => cwSend(s, 'bot', plain(text)));
}

// ── tool implementations ──────────────────────────────────────────

async function toolSearchProducts(args: { query: string; category?: string; limit?: number }) {
  const limit = Math.min(args.limit ?? 6, 10);
  let products: unknown[] = [];
  if (args.query) {
    const { data } = await db.rpc('search_products', {
      search_query: args.query,
      result_limit: limit,
    });
    products = data ?? [];
  }
  if (products.length === 0 && args.category) {
    const { data } = await db
      .from('shop_products')
      .select('handle, title, category, price, mylopaws_price, competitor_low, in_stock, image_url')
      .ilike('category', `%${args.category}%`)
      .eq('available', true)
      .limit(limit);
    products = data ?? [];
  }
  if (products.length === 0 && args.query) {
    const words = args.query.toLowerCase().split(/\s+/);
    const { data: mappings } = await db.from('problem_mappings').select('*');
    let matchedCat = '';
    for (const m of mappings ?? []) {
      const keywords: string[] = m.keywords ?? [];
      if (keywords.some((k: string) => words.includes(k.toLowerCase()))) {
        matchedCat = m.category;
        break;
      }
    }
    if (matchedCat) {
      const { data } = await db
        .from('shop_products')
        .select('handle, title, category, price, mylopaws_price, competitor_low, in_stock, image_url')
        .eq('category', matchedCat)
        .eq('available', true)
        .limit(limit);
      products = data ?? [];
    }
  }

  const handles = (products as Record<string, unknown>[]).map((p) => p.handle as string);
  const compByHandle: Record<string, { source: string; price: number; checked: string }[]> = {};
  const imgByHandle: Record<string, boolean> = {};
  const rxByHandle: Record<string, boolean> = {};
  if (handles.length) {
    const { data: ids } = await db.from('shop_products').select('id, handle, image_url, rx_required').in('handle', handles);
    const idToHandle: Record<string, string> = {};
    for (const r of ids ?? []) { idToHandle[r.id] = r.handle; imgByHandle[r.handle] = !!imgFile(r.image_url); if (r.rx_required) rxByHandle[r.handle] = true; }
    const cutoff = new Date(Date.now() - PRICE_FRESH_DAYS * 86400000).toISOString();
    const { data: cps } = await db.from('competitor_prices')
      .select('product_id, source, source_price, last_checked')
      .in('product_id', Object.keys(idToHandle))
      .gte('last_checked', cutoff);
    for (const cp of cps ?? []) {
      const h = idToHandle[cp.product_id];
      if (!h || !cp.source_price) continue;
      (compByHandle[h] ??= []).push({
        source: cp.source,
        price: Number(cp.source_price),
        checked: String(cp.last_checked).slice(0, 10),
      });
    }
  }

  const enriched = [];
  for (const p of products as Record<string, unknown>[]) {
    const rx = RX_CATS.has(p.category as string);
    const sellPrice = (p.mylopaws_price ?? p.price) as number;
    const mrp = p.price as number;
    enriched.push({
      handle: p.handle,
      title: p.title,
      category: p.category,
      mrp,
      mylopaws_price: sellPrice,
      competitors: compByHandle[p.handle as string] ?? [],
      in_stock: p.in_stock,
      rx_only: rx,
      needs_prescription: !rx && !!rxByHandle[p.handle as string],
      has_photo: !!imgByHandle[p.handle as string],
      savings_pct: mrp > sellPrice ? Math.round((1 - sellPrice / mrp) * 100) : 0,
    });
  }
  return enriched.length ? enriched : { message: 'No products found for that search.' };
}

/** WhatsApp product cards: photo, price, savings and Add to basket / View basket / Talk to us buttons. */
async function toolShowProducts(s: Session, args: { handles: string[] }) {
  if (s.chatwoot_account_id !== 0) {
    return { shown: [], note: 'Product cards are only available on WhatsApp. List the products in text instead.' };
  }
  const c = await cfg();
  const want = (Array.isArray(args.handles) ? args.handles : []).map(String).slice(0, MAX_CARDS);
  if (!want.length) return { error: 'Pass 1 to 3 product handles from search_products.' };
  const { data } = await db.from('shop_products')
    .select('handle, title, category, price, mylopaws_price, in_stock, image_url')
    .in('handle', want);
  const shown: string[] = [];
  const notShown: { handle: string; why: string }[] = [];
  for (const h of want) {
    const p = (data ?? []).find((r: Record<string, unknown>) => r.handle === h);
    if (!p) { notShown.push({ handle: h, why: 'not found' }); continue; }
    if (!ALLOW_RX && RX_CATS.has(p.category)) { notShown.push({ handle: h, why: 'not sold online (vaccine): hand to human' }); continue; }
    if (!p.in_stock) { notShown.push({ handle: h, why: 'out of stock' }); continue; }
    const file = imgFile(p.image_url);
    if (!file || !c.tpl_product) { notShown.push({ handle: h, why: 'no photo: mention it in text' }); continue; }
    const price = Number(p.mylopaws_price ?? p.price);
    const mrp = Number(p.price);
    const save = mrp > price ? ` (MRP ${inr(mrp)}, you save ${Math.round((1 - price / mrp) * 100)}%)` : '';
    const caption = `${p.title}\n${inr(price)}${save}\nIn stock · Delivered across Bengaluru`;
    const ok = await sendWAContent(s.phone, c.tpl_product, { '1': caption.slice(0, 1000), '2': file, '3': p.handle });
    if (ok) {
      shown.push(p.title);
      cwQueue(s, () => cwSend(s, 'bot', `[Product card] ${caption}`));
    } else {
      notShown.push({ handle: h, why: 'send failed: describe it in text' });
    }
  }
  if (shown.length) await ev(s, 'product_cards', { handles: want, shown });
  return {
    shown, not_shown: notShown,
    instruction: shown.length
      ? 'The cards (photo, price, savings and an Add to basket button) are already on the customer\'s screen above your reply. Reply in ONE or two short lines: which card suits which pet/weight if relevant, and "Tap Add to basket on the one you want." Do NOT repeat the prices or details of the carded products.'
      : 'No cards could be shown. Describe the products in text as usual.',
  };
}

async function toolAddToBasket(s: Session, args: { handle: string; qty?: number; mode?: 'set' | 'add_if_absent'; title?: string; price?: number }) {
  // Facts come from the database, never from the model: title and price in args are ignored.
  const { data: p } = await db.from('shop_products')
    .select('handle, title, category, price, mylopaws_price, in_stock, available')
    .eq('handle', String(args.handle ?? '')).maybeSingle();
  if (!p || p.available === false) return { error: 'No such product. Search again and use an exact handle from the search results.' };
  if (!ALLOW_RX && RX_CATS.has(p.category)) return { error: 'This product cannot be sold online. Offer to connect the customer with the team.' };
  if (!p.in_stock) return { error: `${p.title} is out of stock. Offer an alternative.` };
  const price = Number(p.mylopaws_price ?? p.price);
  const want = Math.min(50, Math.max(1, Math.round(Number(args.qty) || 1)));
  const idx = s.basket.findIndex((b) => b.handle === p.handle);
  let changed = true;
  if (idx >= 0) {
    if (args.mode === 'add_if_absent') changed = false;
    else { changed = s.basket[idx].qty !== want || s.basket[idx].price !== price; s.basket[idx] = { handle: p.handle, title: p.title, qty: want, price }; }
  } else {
    s.basket.push({ handle: p.handle, title: p.title, qty: want, price });
  }
  if (changed) s.draft = { ...s.draft, confirmed_total: null };
  const line = s.basket.find((b) => b.handle === p.handle)!;
  swallow(ev(s, 'add_to_basket', { handle: p.handle, title: p.title, qty: line.qty, price, changed }));
  return { basket: s.basket, total: basketTotal(s), qty_now: line.qty, changed };
}

/** The basket as code sees it: the only source of truth for what is shown to the customer. */
function basketBlock(s: Session, c: AppConfig): string {
  if (!s.basket.length) return '🧺 Your basket is empty.';
  const lines = s.basket.map((b) => `• ${b.title} × ${b.qty} — ${inr(b.price * b.qty)}`);
  const total = basketTotal(s);
  const fl = freeDeliveryLine(c, total);
  return ['🧺 Your basket', ...lines, `Total: ${inr(total)}`, fl].filter(Boolean).join('\n');
}

// ── reply verification: every figure the customer sees must be a verified fact ──
function collectNums(o: unknown, out: Set<number>) {
  if (typeof o === 'number' && Number.isFinite(o)) { out.add(Math.round(o)); return; }
  if (Array.isArray(o)) { for (const x of o) collectNums(x, out); return; }
  if (o && typeof o === 'object') {
    const r = o as Record<string, unknown>;
    if (typeof r.mrp === 'number' && typeof r.mylopaws_price === 'number') out.add(Math.round(r.mrp - r.mylopaws_price));
    for (const v of Object.values(r)) collectNums(v, out);
  }
}
function allowedAmounts(s: Session, c: AppConfig, turn: Set<number>, userMsg: string): Set<number> {
  const a = new Set<number>(turn);
  for (const n of ((s.draft?.seen_amt as number[] | undefined) ?? [])) a.add(Math.round(n));
  let sub = 0;
  for (const b of s.basket) { a.add(Math.round(b.price)); a.add(Math.round(b.price * b.qty)); sub += b.price * b.qty; }
  a.add(Math.round(sub));
  const d = c.delivery;
  if (d.fee) { a.add(Math.round(d.fee)); a.add(Math.round(sub + d.fee)); }
  if (d.free_min) { a.add(Math.round(d.free_min)); if (sub < d.free_min) a.add(Math.round(d.free_min - sub)); }
  for (const m of userMsg.matchAll(/\d[\d,]*/g)) a.add(Number(m[0].replace(/,/g, '')));
  return a;
}
const AMT_RE = /(?:₹|\brs\.?\s*|\binr\s*)\s*([\d][\d,]*(?:\.\d+)?)/gi;
function verifyReply(s: Session, c: AppConfig, reply: string, turn: Set<number>, userMsg: string, mutated: boolean): string[] {
  const bad: string[] = [];
  const ok = allowedAmounts(s, c, turn, userMsg);
  for (const m of reply.matchAll(AMT_RE)) {
    const n = Math.round(parseFloat(m[1].replace(/,/g, '')));
    if (!ok.has(n)) bad.push(m[0].trim());
  }
  if (mutated) {
    const qtys = new Set<number>(s.basket.map((b) => b.qty));
    for (const m of userMsg.matchAll(/\d+/g)) qtys.add(Number(m[0]));
    for (const m of reply.matchAll(/(\d+)\s*(?:x|×|packs?|units?|pcs|pieces)\b|(?:x|×)\s*(\d+)\b/gi)) {
      const n = Number(m[1] ?? m[2]);
      if (!qtys.has(n)) bad.push(m[0].trim());
    }
  }
  return bad;
}
function scrubReply(reply: string, bad: string[]): string {
  const parts = reply.split(/(?<=[.!?])\s+|\n+/).filter((x) => x.trim() && !bad.some((b) => x.includes(b)));
  return parts.join('\n');
}

// ── basket builder: add-ons that genuinely fit (to reach free delivery) ─────────
const COMPLEMENT: Record<string, string[]> = {
  'Antiparasitic': ['Shampoos & Conditioners', 'Skin & Coat Care', 'Supplements & Vitamins'],
  'Pet Food': ['Supplements & Vitamins', 'Dental Care', 'Pet Food'],
  'Skin & Coat Care': ['Shampoos & Conditioners', 'Supplements & Vitamins'],
  'Shampoos & Conditioners': ['Skin & Coat Care', 'Cologne & Paw Care', 'Ear Care'],
  'Supplements & Vitamins': ['Pet Food', 'Dental Care'],
  'Ear Care': ['Eye Care', 'Shampoos & Conditioners'],
  'Eye Care': ['Ear Care', 'Supplements & Vitamins'],
  'Dental Care': ['Supplements & Vitamins', 'Pet Food'],
  'Cologne & Paw Care': ['Shampoos & Conditioners', 'Skin & Coat Care'],
  'Wound & Pain Relief': ['Skin & Coat Care', 'Supplements & Vitamins'],
};
const RESTOCK_CATS = new Set(['Antiparasitic', 'Pet Food', 'Supplements & Vitamins', 'Shampoos & Conditioners', 'Dental Care', 'Ear Care', 'Eye Care', 'Skin & Coat Care']);

async function suggestAddons(s: Session, gap: number): Promise<{ handle: string; title: string; price: number; why: string }[]> {
  if (!s.basket.length) return [];
  const inBasket = new Set(s.basket.map((b) => b.handle));
  const { data: bp } = await db.from('shop_products').select('handle, title, category, tags, price, mylopaws_price, in_stock, available, image_url').in('handle', [...inBasket]);
  const basketProducts = bp ?? [];
  const species = new Set<string>();
  for (const p of basketProducts) for (const t of (p.tags ?? []) as string[]) if (t === 'dog' || t === 'cat') species.add(t);
  const cats = new Set<string>();
  for (const p of basketProducts) for (const x of COMPLEMENT[p.category] ?? []) cats.add(x);
  const out: { handle: string; title: string; price: number; why: string }[] = [];
  // 1) a second pack of something they already use, when it fits the gap
  for (const p of basketProducts) {
    const price = Number(p.mylopaws_price ?? p.price);
    if (RESTOCK_CATS.has(p.category) && p.in_stock && p.available !== false && imgFile(p.image_url) && price >= gap * 0.6 && price <= gap + 1500) {
      out.push({ handle: p.handle, title: p.title, price, why: p.category === 'Antiparasitic' ? 'next dose, so you are covered' : 'a second pack to stock up' });
      break;
    }
  }
  if (cats.size) {
    const { data: cands } = await db.from('shop_products')
      .select('handle, title, category, tags, price, mylopaws_price, in_stock, image_url, rx_required')
      .in('category', [...cats]).eq('available', true).eq('in_stock', true).limit(300);
    const since = new Date(Date.now() - 60 * 86400000).toISOString();
    const { data: pop } = await db.from('shop_events').select('detail').eq('event', 'add_to_basket').gte('created_at', since).limit(2000);
    const popCount: Record<string, number> = {};
    for (const r of pop ?? []) { const h = String((r.detail as Record<string, unknown>)?.handle ?? ''); if (h) popCount[h] = (popCount[h] ?? 0) + 1; }
    const lo = Math.max(150, gap * 0.5), hi = gap + 800;
    const ranked = (cands ?? [])
      .filter((p) => !inBasket.has(p.handle) && !RX_CATS.has(p.category) && !p.rx_required && imgFile(p.image_url))
      .filter((p) => { const pr = Number(p.mylopaws_price ?? p.price); return pr >= lo && pr <= hi; })
      .filter((p) => !species.size || ((p.tags ?? []) as string[]).some((t) => species.has(t)) || !((p.tags ?? []) as string[]).some((t) => t === 'dog' || t === 'cat'))
      .map((p) => ({ p, score: (popCount[p.handle] ?? 0) * 1000 - Math.abs(Number(p.mylopaws_price ?? p.price) - gap) }))
      .sort((a, b) => b.score - a.score);
    const usedCats = new Set<string>();
    for (const { p } of ranked) {
      if (out.length >= 3) break;
      if (usedCats.has(p.category)) continue;
      usedCats.add(p.category);
      out.push({ handle: p.handle, title: p.title, price: Number(p.mylopaws_price ?? p.price), why: `goes well with what's in your basket (${p.category.toLowerCase()})` });
    }
  }
  return out.slice(0, 3);
}

/** Delivery / pickup options at checkout. On WhatsApp the options go out as buttons. */
async function toolCheckoutOptions(s: Session) {
  if (!s.basket.length) return { error: 'The basket is empty. Help the customer find a product first.' };
  const c = await cfg();
  const d = c.delivery;
  const sub = basketTotal(s);
  const gap = d.free_min && d.fee ? Math.max(0, d.free_min - sub) : 0;
  const run = nextRunDate(d);
  const st = storeText(c);
  const suggestions = gap > 0 ? await suggestAddons(s, gap) : [];
  s.draft = { ...s.draft, checkout_shown_at: Date.now(), ful_gap: gap };
  await ev(s, 'checkout_options', { subtotal: sub, gap, suggestions: suggestions.map((x) => x.handle) });
  const result: Record<string, unknown> = {
    subtotal: sub, free_delivery_from: d.free_min, gap_to_free_delivery: gap,
    delivery_fee_if_delivered: gap > 0 ? d.fee : 0,
    next_delivery: `${runLabel(run)}, ${d.window}`,
    pickup: d.pickup_enabled ? { where: st.name, address: st.address, map: st.map, cost: 0, hours: d.pickup_hours || null } : null,
    addon_suggestions: suggestions,
  };
  if (s.chatwoot_account_id === 0) {
    const pickup = d.pickup_enabled;
    let text: string;
    let sid = '';
    if (gap > 0) {
      text = `Your basket: ${inr(sub)}\n🚚 You're just ${inr(gap)} away from FREE delivery.\n\n` +
        (suggestions.length ? `• Add something your pet will need anyway and delivery is free\n` : '') +
        (pickup ? `• Or collect it free from our HSR Layout store\n` : '') +
        `• Or get it delivered ${runLabel(run)} (${d.window}) for ${inr(d.fee)}`;
      const actions = [
        ...(suggestions.length ? [{ title: 'Show add-ons', id: 'ful:addons' }] : []),
        ...(pickup ? [{ title: 'Free store pickup', id: 'ful:pickup' }] : []),
        { title: `Pay ${inr(d.fee)} delivery`.slice(0, 20), id: 'ful:delivery' },
      ];
      sid = actions.length >= 2 ? await ensureButtons(actions.length === 3 ? 'wa_tpl_fulfil3' : 'wa_tpl_fulfil2', actions) : '';
    } else {
      text = `Your basket: ${inr(sub)} 🎉 Delivery is FREE.\n\nWe'll deliver ${runLabel(run)}, ${d.window}` + (pickup ? `, or you can collect it from our HSR Layout store.` : '.');
      sid = pickup ? await ensureButtons('wa_tpl_fulfil2', [{ title: 'Deliver it', id: 'ful:delivery' }, { title: 'Free store pickup', id: 'ful:pickup' }]) : '';
    }
    const ok = sid ? await sendWAContent(s.phone, sid, { '1': text }) : await sendWA(s.phone, text);
    if (ok) botSaid(s, text);
    result.instruction = ok
      ? 'The options (with buttons) are already on the customer\'s screen. Do NOT repeat them. Reply with nothing more than a very short line such as "Your call 👇", then wait for their choice.'
      : 'Explain the options in one short message and ask them to choose.';
  } else {
    result.instruction = gap > 0
      ? 'In one short message: their subtotal, that they are only the gap away from free delivery, up to 2 of the addon_suggestions with prices (only if they genuinely fit), and the alternatives: free store pickup or the delivery fee. Ask which they prefer. Ask once; respect their choice.'
      : 'In one short line: delivery is free; ask whether to deliver (give next_delivery) or whether they prefer free store pickup.';
  }
  return result;
}

function toolChooseFulfilment(s: Session, args: { mode: string }) {
  const mode = String(args.mode ?? '').toLowerCase().includes('pick') ? 'pickup' : 'delivery';
  s.draft = { ...s.draft, fulfilment: mode };
  swallow(ev(s, 'fulfilment', { choice: mode, via: 'text' }));
  return {
    saved: true, fulfilment: mode,
    instruction: mode === 'pickup'
      ? 'No delivery address is needed. Go straight to the read-back (items, total, "Store pickup, free", phone), then "Reply YES to get your payment link".'
      : 'Ask for the delivery address with pincode if you do not have it, then do the read-back including the delivery fee (if any) and the delivery day.',
  };
}

function toolViewBasket(s: Session) {
  if (s.basket.length === 0) return { message: 'Basket is empty.' };
  const total = s.basket.reduce((t, b) => t + b.price * b.qty, 0);
  return { items: s.basket, total };
}

function toolRemoveFromBasket(s: Session, args: { handle: string }) {
  s.basket = s.basket.filter((b) => b.handle !== args.handle);
  s.draft = { ...s.draft, confirmed_total: null };
  return { basket: s.basket, total: s.basket.reduce((t, b) => t + b.price * b.qty, 0) };
}

function toolSavePhone(s: Session, args: { phone: string }) {
  s.phone = args.phone.replace(/\D/g, '').replace(/^0+/, '');
  if (!s.phone.startsWith('91') && s.phone.length === 10) s.phone = '91' + s.phone;
  return { saved: true, phone: s.phone };
}

function toolSaveAddress(s: Session, args: { address: string; city?: string; pincode?: string }) {
  s.draft = { ...s.draft, address: args.address, city: args.city ?? '', pincode: args.pincode ?? '' };
  return { saved: true };
}

async function toolCreatePaymentLink(s: Session, args: { confirmed?: boolean }) {
  const c = await cfg();
  if (!c.razorpay_key_id || !c.razorpay_key_secret) {
    return { error: 'Payment not configured. Hand the customer to a human.' };
  }
  if (!args.confirmed) {
    return { error: 'Customer has not confirmed. Read back items, total, address and phone, ask them to reply YES, then call again with confirmed=true.' };
  }
  const ful = String(s.draft?.fulfilment ?? '');
  if (ful !== 'pickup' && ful !== 'delivery') {
    return { error: 'Delivery or store pickup has not been chosen yet. Call checkout_options first and let the customer choose.' };
  }
  if (!s.phone || (ful === 'delivery' && !s.draft?.address)) {
    return { error: ful === 'delivery' ? 'Phone and delivery address are required first.' : 'Phone number is required first.' };
  }
  const handles = s.basket.map((b) => b.handle);
  const { data: dbProducts } = await db
    .from('shop_products')
    .select('handle, title, price, mylopaws_price, category, image_url, rx_required, in_stock, available')
    .in('handle', handles);

  const verifiedItems: typeof s.basket = [];
  const rxTitles: string[] = [];
  let image = '';
  for (const b of s.basket) {
    const dbp = (dbProducts ?? []).find((p: Record<string, unknown>) => p.handle === b.handle);
    if (!dbp) continue;
    if (!ALLOW_RX && RX_CATS.has(dbp.category)) continue;
    if (dbp.available === false || dbp.in_stock === false) continue;
    const price = (dbp.mylopaws_price ?? dbp.price) as number;
    verifiedItems.push({ handle: b.handle, title: dbp.title, qty: b.qty, price });
    if (dbp.rx_required) rxTitles.push(dbp.title);
    if (!image) image = imgFile(dbp.image_url);
  }
  if (verifiedItems.length === 0) {
    return { error: 'No eligible items in basket.' };
  }
  {
    const dropped = s.basket.filter((b) => !verifiedItems.some((v) => v.handle === b.handle)).map((b) => b.title);
    const repriced = verifiedItems.filter((v) => { const o = s.basket.find((b) => b.handle === v.handle); return o && Number(o.price) !== Number(v.price); }).map((v) => ({ title: v.title, now: v.price }));
    if (dropped.length || repriced.length) {
      s.basket = verifiedItems;
      s.draft = { ...s.draft, confirmed_total: null };
      await ev(s, 'basket_repriced', { dropped, repriced });
      return {
        error: 'basket_changed', dropped, repriced, new_basket: s.basket, new_total: basketTotal(s),
        instruction: 'Prices or availability changed since the customer confirmed. Tell them briefly what changed and the new total, read the order back, and ask them to reply YES again. Then call create_payment_link again.',
      };
    }
  }

  // prescription medicines: a vet prescription must be uploaded before the payment link
  const rxId = rxTitles.length ? String(s.draft?.rx_id ?? '') : '';
  if (rxTitles.length && !rxId) {
    s.draft = { ...s.draft, awaiting_rx: true, rx_items: rxTitles };
    await ev(s, 'rx_requested', { items: rxTitles });
    if (s.chatwoot_account_id !== 0) {
      return {
        needs_prescription: true, items: rxTitles,
        instruction: 'Prescription uploads are taken on WhatsApp only. Say these items need a vet prescription and our team will collect it, then call hand_to_human with reason "Prescription needed before payment".',
      };
    }
    return {
      needs_prescription: true, items: rxTitles,
      instruction: `Do NOT say the order is placed. In ONE short message: ${rxTitles.join(', ')} ${rxTitles.length > 1 ? 'need' : 'needs'} a valid vet prescription. Ask them to send a clear photo or PDF of it here in this chat (pet's name, the medicine and the vet's signature visible). Say the payment link comes right after. If they don't have one, offer to connect them with our team.`,
    };
  }

  const subtotal = verifiedItems.reduce((t, b) => t + b.price * b.qty, 0);
  const dconf = c.delivery;
  const fee = ful === 'delivery' && dconf.fee && subtotal < dconf.free_min ? dconf.fee : 0;
  const total = subtotal + fee;
  const totalPaise = Math.round(total * 100);
  const channel = normChannel(s.channel);
  const addr = s.draft as Record<string, string>;
  const run = ful === 'delivery' ? nextRunDate(dconf) : null;
  const st = storeText(c);

  const { data: order, error: oErr } = await db.from('shop_orders').insert({
    customer_name: s.name || null,
    customer_phone: s.phone,
    items: verifiedItems,
    subtotal,
    total,
    fulfilment: ful,
    delivery_fee: fee,
    promised_date: run,
    status: 'awaiting_payment',
    payment_status: 'pending',
    channel,
    contact_id: s.contact_id,
    prescription_id: rxId || null,
    rx_status: rxId ? 'received' : 'not_needed',
    shipping_address: ful === 'pickup'
      ? { mode: 'pickup', address: `STORE PICKUP: ${st.name}` }
      : { mode: 'delivery', address: addr.address, city: addr.city ?? '', pincode: addr.pincode ?? '' },
    pincode: ful === 'pickup' ? null : (addr.pincode ?? null),
    notes: JSON.stringify({ source: 'shop-agent', contact_id: s.contact_id }),
  }).select('id, order_number').single();
  if (oErr || !order) {
    console.error('order insert failed', oErr);
    return { error: 'Could not create the order. Please try again.' };
  }

  const expireBy = Math.floor(Date.now() / 1000) + LINK_VALID_HOURS * 3600;
  const rz = await fetch('https://api.razorpay.com/v1/payment_links', {
    signal: AbortSignal.timeout(15000),
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Basic ' + btoa(`${c.razorpay_key_id}:${c.razorpay_key_secret}`),
    },
    body: JSON.stringify({
      amount: totalPaise,
      currency: 'INR',
      reference_id: `ML${order.order_number}`,
      description: `Mylopaws order #${order.order_number}`,
      expire_by: expireBy,
      customer: {
        name: s.name || 'Customer',
        contact: s.phone ? `+${s.phone}` : undefined,
      },
      notify: { sms: false, email: false },
      callback_url: 'https://mylopaws.com/',
      callback_method: 'get',
      notes: {
        source: 'shop-agent',
        order_number: String(order.order_number),
        channel,
      },
    }),
  });

  if (!rz.ok) {
    const err = await rz.text();
    console.error('Razorpay error', err.slice(0, 300));
    await swallow(db.from('shop_orders').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', order.id));
    return { error: 'Could not create payment link. Please try again.' };
  }
  const rzData = await rz.json();

  await db.from('shop_orders').update({
    razorpay_payment_link_id: rzData.id,
    payment_link_url: rzData.short_url,
    updated_at: new Date().toISOString(),
  }).eq('id', order.id);

  s.state = 'payment_pending';
  if (rxId) await swallow(db.from('shop_prescriptions').update({ order_id: order.id, order_number: order.order_number, items: rxTitles }).eq('id', rxId));
  { const d0 = { ...s.draft } as Record<string, unknown>; delete d0.fulfilment; delete d0.ful_gap; delete d0.rx_id; delete d0.awaiting_rx; delete d0.rx_items; s.draft = d0; }
  await ev(s, 'payment_link', { order_number: order.order_number, total, items: verifiedItems.length, fulfilment: ful, delivery_fee: fee });
  const onWA = s.chatwoot_account_id === 0;
  const fulNote = ful === 'pickup'
    ? `Store pickup (free): ${st.name}. We'll message you when it's ready.`
    : `${fee ? `Delivery ${inr(fee)}` : 'Free delivery'} · ${runLabel(run!)}, ${dconf.window}`;
  if (onWA) {
    s.draft = {
      ...s.draft,
      pay_card: {
        order_number: order.order_number, total, link: rzData.short_url, image, note: fulNote,
        items: verifiedItems.map((i) => `${i.qty} x ${i.title}`),
      },
    };
  }
  return {
    order_number: order.order_number,
    payment_link: rzData.short_url,
    subtotal,
    delivery_fee: fee,
    fulfilment: ful,
    delivery_or_pickup: fulNote,
    total,
    items_count: verifiedItems.length,
    valid_hours: LINK_VALID_HOURS,
    ...(rxId ? { prescription: 'received; our team checks it before packing' } : {}),
    ...(onWA ? { note: 'An order card with a Pay button is sent automatically right after your reply. Keep your reply short: order number, total, valid 24 hours, "tap Pay below", and the link as a backup.' } : {}),
  };
}

async function toolOrderStatus(s: Session) {
  const { data } = await db.from('shop_orders')
    .select('order_number, items, total, status, payment_status, delivery_status, tracking_url, promised_date, payment_link_url, created_at')
    .eq('contact_id', s.contact_id)
    .order('created_at', { ascending: false })
    .limit(3);
  if (!data || data.length === 0) return { message: 'No orders found for this customer.' };
  return data.map((o: Record<string, unknown>) => ({
    order_number: o.order_number,
    total: o.total,
    items: (o.items as { title: string; qty: number }[]).map((i) => `${i.qty} x ${i.title}`),
    payment_status: o.payment_status,
    order_status: o.status,
    delivery_status: o.delivery_status,
    tracking_url: o.tracking_url,
    expected_delivery: o.promised_date,
    payment_link: o.payment_status === 'pending' && o.status === 'awaiting_payment' ? o.payment_link_url : null,
    placed_on: String(o.created_at).slice(0, 10),
  }));
}

// ── order cancellation ────────────────────────────────────────────
async function rzAuth(): Promise<string | null> {
  const c = await cfg();
  if (!c.razorpay_key_id || !c.razorpay_key_secret) return null;
  return 'Basic ' + btoa(`${c.razorpay_key_id}:${c.razorpay_key_secret}`);
}

async function rzCancelLink(linkId: string): Promise<'cancelled' | 'paid' | 'error'> {
  const auth = await rzAuth();
  if (!auth) return 'error';
  try {
    const res = await fetch(`https://api.razorpay.com/v1/payment_links/${linkId}/cancel`, {
      method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) return 'cancelled';
    const g = await fetch(`https://api.razorpay.com/v1/payment_links/${linkId}`, {
      headers: { Authorization: auth }, signal: AbortSignal.timeout(15000),
    });
    if (!g.ok) return 'error';
    const st = String((await g.json()).status ?? '');
    if (st === 'cancelled' || st === 'expired') return 'cancelled';
    if (st === 'paid') return 'paid';
    return 'error';
  } catch (e) {
    console.error('rzCancelLink', e);
    return 'error';
  }
}

async function rzRefund(paymentId: string, paise: number, orderNo: number): Promise<{ ok: boolean; id?: string; error?: string }> {
  const auth = await rzAuth();
  if (!auth) return { ok: false, error: 'razorpay_unconfigured' };
  try {
    const res = await fetch(`https://api.razorpay.com/v1/payments/${paymentId}/refund`, {
      method: 'POST', headers: { Authorization: auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amount: paise, speed: 'normal', receipt: `ML${orderNo}-cancel`,
        notes: { reason: 'cancelled by customer', order_number: String(orderNo) },
      }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: JSON.stringify(j).slice(0, 200) };
    return { ok: true, id: j.id };
  } catch (e) {
    return { ok: false, error: String(e) };
  }
}

async function alertLogisticsCancel(o: { id: string; order_number: number; total: number; logistics_alerted_at: string | null }) {
  if (!o.logistics_alerted_at) return;
  const c = await cfg();
  const { data: staff } = await db.from('logistics_staff').select('phone, last_inbound_at').eq('active', true);
  const free = `Order #${o.order_number} (${inr(Number(o.total))}) was CANCELLED by the customer. Do NOT pack or ship it.`;
  for (const st of staff ?? []) {
    if (c.logistics_provider !== 'twilio') {
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent', note: 'cancel_staff_dry_run', body: { to: st.phone, text: free },
      }));
      continue;
    }
    const inWin = !!st.last_inbound_at && Date.now() - new Date(st.last_inbound_at).getTime() < STAFF_WINDOW_MS;
    const f = new URLSearchParams();
    f.set('To', `whatsapp:${st.phone}`);
    if (inWin) {
      f.set('Body', free);
    } else if (c.logistics_template_sid) {
      f.set('ContentSid', c.logistics_template_sid);
      f.set('ContentVariables', JSON.stringify({
        '1': String(o.order_number), '2': inr(Number(o.total)), '3': 'CANCELLED by customer, do not pack',
      }));
    } else {
      continue;
    }
    const r = await twilioPost(f);
    if (!r.ok) {
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent', note: 'cancel_staff_alert_error', body: { to: st.phone, error: r.error },
      }));
    }
  }
}

async function toolCancelOrder(s: Session, args: { order_number?: number; confirmed?: boolean }) {
  const { data: rows } = await db.from('shop_orders')
    .select('id, order_number, total, items, status, payment_status, delivery_status, razorpay_payment_link_id, razorpay_payment_id, logistics_alerted_at, created_at')
    .eq('contact_id', s.contact_id)
    .order('created_at', { ascending: false })
    .limit(5);
  const mine = rows ?? [];

  // deno-lint-ignore no-explicit-any
  let o: any;
  if (args.order_number) {
    o = mine.find((r) => Number(r.order_number) === Number(args.order_number));
    if (!o) return { error: `Order #${args.order_number} was not found for this customer.` };
  } else {
    const open = mine.filter((r) =>
      !['cancelled', 'cancel_requested', 'completed', 'test'].includes(String(r.status)) &&
      !['cancelled', 'delivered'].includes(String(r.delivery_status)));
    if (open.length === 0) return { message: 'This customer has no open order to cancel.' };
    if (open.length > 1) {
      return {
        which_order: open.map((r) => ({ order_number: r.order_number, total: r.total, paid: r.payment_status === 'paid' })),
        instruction: 'Ask which order number they want to cancel, then call cancel_order with that order_number.',
      };
    }
    o = open[0];
  }

  if (['cancelled', 'cancel_requested'].includes(String(o.status)) || o.delivery_status === 'cancelled') {
    return { already_cancelled: true, order_number: o.order_number, instruction: 'Tell the customer this order is already cancelled.' };
  }
  if (o.delivery_status === 'delivered' || o.status === 'completed') {
    return { cancellable: false, order_number: o.order_number, instruction: 'This order was already delivered, so it cannot be cancelled. Offer to connect the customer with our team and call hand_to_human if they want that.' };
  }

  const paid = o.payment_status === 'paid';

  if (paid && o.delivery_status !== 'processing') {
    const h = await toolHandToHuman(s, { reason: `Customer wants to cancel order #${o.order_number} which is already ${String(o.delivery_status).replace(/_/g, ' ')}` });
    return {
      cancellable: false, order_number: o.order_number, delivery_status: o.delivery_status, ...h,
      instruction: `Tell the customer order #${o.order_number} is already ${String(o.delivery_status).replace(/_/g, ' ')}, so it can't be cancelled here, and that our team will look into it. ` + (h.instruction ?? ''),
    };
  }

  const turns = Number(s.draft?.turns ?? 0);
  const pend = s.draft?.cancel_pending as { order_number: number; turns: number; at: number } | undefined;
  const confirmedOk = args.confirmed === true && !!pend &&
    pend.order_number === Number(o.order_number) && turns > pend.turns &&
    Date.now() - pend.at < CANCEL_CONFIRM_MIN * 60000;
  if (!confirmedOk) {
    s.draft = { ...s.draft, cancel_pending: { order_number: Number(o.order_number), turns, at: Date.now() } };
    return {
      needs_confirmation: true,
      order_number: o.order_number,
      total: o.total,
      items: (o.items as { title: string; qty: number }[]).map((i) => `${i.qty} x ${i.title}`),
      payment: paid ? 'already paid' : 'not paid yet',
      what_happens: paid
        ? 'The order is cancelled and the amount is refunded to the original payment method.'
        : 'The order and its payment link are cancelled. Nothing is charged.',
      instruction: 'In ONE message read back the order number, items and total, say what happens, and ask: Reply YES to cancel. Do NOT call cancel_order with confirmed=true until the customer replies YES in their NEXT message.',
    };
  }

  const now = new Date().toISOString();
  const clearPending = () => {
    const d = { ...s.draft } as Record<string, unknown>;
    delete d.cancel_pending;
    s.draft = d;
  };

  if (!paid) {
    if (o.razorpay_payment_link_id) {
      const r = await rzCancelLink(String(o.razorpay_payment_link_id));
      if (r === 'paid') {
        s.state = 'human';
        await waAlertTeam(s, `Payment for order #${o.order_number} arrived while customer was cancelling. Check and refund if needed`);
        return {
          cancelled: false, reason: 'payment_received',
          instruction: `Tell the customer their payment for order #${o.order_number} just came through, so we haven't cancelled it, and our team will contact them shortly to sort it out. Do not promise a refund.`,
        };
      }
      if (r === 'error') {
        return {
          cancelled: false, reason: 'link_cancel_failed',
          instruction: 'Say you could not cancel it just now. Do NOT say it is cancelled. Call hand_to_human with reason "Cancel order failed".',
        };
      }
    }
    const { data: upd } = await db.from('shop_orders')
      .update({ status: 'cancelled', delivery_status: 'cancelled', updated_at: now })
      .eq('id', o.id).neq('payment_status', 'paid').select('id');
    if (!upd?.length) {
      return { cancelled: false, reason: 'changed_meanwhile', instruction: 'The order changed just now. Call order_status and explain what it shows.' };
    }
    await swallow(db.from('order_events').insert({
      order_id: o.id, order_number: o.order_number, actor: 'customer', action: 'cancelled_by_customer', detail: { paid: false },
    }));
    await ev(s, 'cancel_order', { order_number: o.order_number, paid: false });
    clearPending();
    s.state = 'browsing';
    return {
      cancelled: true, order_number: o.order_number, paid: false,
      instruction: `Confirm order #${o.order_number} is cancelled, the payment link no longer works and nothing was charged. Offer to help them find something else.`,
    };
  }

  const { data: upd } = await db.from('shop_orders')
    .update({ status: 'cancel_requested', delivery_status: 'cancelled', logistics_issue: 'cancelled by customer', updated_at: now })
    .eq('id', o.id).eq('payment_status', 'paid').eq('delivery_status', 'processing').select('id');
  if (!upd?.length) {
    const h = await toolHandToHuman(s, { reason: `Customer wants to cancel paid order #${o.order_number} but it just moved on` });
    return {
      cancelled: false, reason: 'moved_on', ...h,
      instruction: `Tell the customer order #${o.order_number} has just moved on to packing so it can't be cancelled automatically, and our team will look into it. ` + (h.instruction ?? ''),
    };
  }

  const c = await cfg();
  let refundNote = 'Refund still to be processed by the team.';
  let refunded = false;
  if (c.auto_refund_on_cancel && o.razorpay_payment_id) {
    const rf = await rzRefund(String(o.razorpay_payment_id), Math.round(Number(o.total) * 100), Number(o.order_number));
    if (rf.ok) {
      refunded = true;
      refundNote = `Refund ${rf.id} initiated automatically.`;
      await swallow(db.from('shop_orders').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', o.id));
    } else {
      refundNote = `Automatic refund failed (${rf.error}). Refund still to be processed by the team.`;
    }
  }
  await swallow(db.from('order_events').insert({
    order_id: o.id, order_number: o.order_number, actor: 'customer', action: 'cancelled_by_customer',
    detail: { paid: true, refunded, payment_id: o.razorpay_payment_id ?? null },
  }));
  await ev(s, 'cancel_order', { order_number: o.order_number, paid: true, refunded });

  await alertLogisticsCancel(o);
  await waAlertTeam(s, `Order #${o.order_number} (${inr(Number(o.total))}, paid, payment id ${o.razorpay_payment_id ?? 'unknown'}) cancelled by the customer. ${refundNote}`);

  clearPending();
  s.state = 'browsing';
  return {
    cancelled: true, order_number: o.order_number, paid: true, total: o.total,
    instruction: refunded
      ? `Confirm order #${o.order_number} is cancelled and the refund of ${inr(Number(o.total))} has been started to the original payment method; it usually shows up in 5 to 7 business days.`
      : `Confirm order #${o.order_number} is cancelled and that our team will process the refund of ${inr(Number(o.total))} to the original payment method; once processed it usually shows up in 5 to 7 business days. Do not promise an exact date.`,
  };
}

async function toolHandToHuman(s: Session, args: { reason: string }) {
  await ev(s, 'handoff', { reason: String(args.reason ?? '').slice(0, 200) });
  if (s.chatwoot_account_id === 0) {
    s.state = 'human';
    const link = await cwQueue(s, () => cwHandoff(s, args.reason));
    await waAlertTeam(s, args.reason, link ?? undefined);
    const c = await cfg();
    return {
      handed_off: true,
      reason: args.reason,
      instruction: 'Tell the customer our team will message or call them shortly (we work 9am to 8pm IST). Do not promise an exact time.' +
        (c.team_number ? ` They can also reach the team on +${c.team_number}.` : ''),
    };
  }
  await toggleStatus(s.chatwoot_account_id, s.chatwoot_conversation_id, 'open');
  s.state = 'human';
  return { handed_off: true, reason: args.reason };
}

function toolRecordConsent(s: Session, args: { consent: boolean }) {
  s.consent_asked = true;
  if (!args.consent) {
    s.state = 'opted_out';
  }
  return { recorded: true, consent: args.consent };
}

// ── order notifications (called by razorpay-webhook / logistics-bot) ──
async function notifyOrder(orderId: string, kind: 'paid' | 'status'): Promise<{ sent: boolean; reason?: string }> {
  const { data: o } = await db.from('shop_orders')
    .select('id, order_number, total, contact_id, payment_status, delivery_status, tracking_url, promised_date, last_notified_status, fulfilment, run_sent_at')
    .eq('id', orderId).maybeSingle();
  if (!o || !o.contact_id) return { sent: false, reason: 'no order/contact' };
  const { data: sess } = await db.from('agent_sessions')
    .select('chatwoot_account_id, chatwoot_conversation_id')
    .eq('contact_id', o.contact_id).maybeSingle();
  if (!sess) return { sent: false, reason: 'no session' };

  let key = '';
  let text = '';
  if (kind === 'paid') {
    key = 'paid';
    const c = await cfg();
    if (o.fulfilment === 'pickup') {
      const st = storeText(c);
      text = `Payment received ✅ Your order #${o.order_number} (${inr(Number(o.total))}) is confirmed for store pickup at ${st.name}.` +
        ` We'll message you here as soon as it's packed and ready to collect.` + (st.map ? ` Directions: ${st.map}` : '');
    } else {
      let run = o.promised_date as string | null;
      if (!o.run_sent_at) {
        run = nextRunDate(c.delivery); // paid now: next run from the payment time
        await swallow(db.from('shop_orders').update({ promised_date: run }).eq('id', o.id));
      }
      text = `Payment received ✅ Your order #${o.order_number} (${inr(Number(o.total))}) is confirmed.` +
        (run ? ` It goes out on ${runLabel(run) === 'today' ? "today's" : runLabel(run) === 'tomorrow' ? "tomorrow's" : runLabel(run) + "'s"} delivery run (${c.delivery.window}).` : '') +
        ` We'll message you here when it's on the way. Type STATUS any time to check.`;
    }
  } else {
    const st = String(o.delivery_status);
    key = st;
    if (st === 'shipped') {
      text = `Your order #${o.order_number} has shipped 🚚` + (o.tracking_url ? ` Track it: ${o.tracking_url}` : '');
    } else if (st === 'out_for_delivery') {
      text = `Your order #${o.order_number} is out for delivery today. Please keep your phone handy.`;
    } else if (st === 'delivered') {
      text = `Your order #${o.order_number} has been delivered. Hope your pet loves it! If anything is off, just reply here and our team will help.`;
    } else {
      return { sent: false, reason: 'status not notifiable' };
    }
  }
  if (o.last_notified_status === key) return { sent: false, reason: 'already notified' };

  const waTo = String(o.contact_id).startsWith('wa:') ? String(o.contact_id).slice(3) : undefined;
  const ok = await say(Number(sess.chatwoot_account_id), Number(sess.chatwoot_conversation_id), text, waTo, true);
  if (ok) {
    await db.from('shop_orders').update({ last_notified_status: key }).eq('id', o.id);
  }
  await swallow(db.from('webhook_debug').insert({
    fn: 'shop-agent', note: 'order_notify', body: { order: o.order_number, key, delivered: ok },
  }));
  return { sent: ok, reason: ok ? undefined : 'send failed (24h window or channel error)' };
}

// ── OpenAI-format tool definitions ────────────────────────────────
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_products',
      description: 'Search the Mylopaws product catalogue by keyword, brand, or category. Returns up to 10 products with prices, has_photo and dated competitor prices.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search term: product name, brand, condition, or keyword' },
          category: { type: 'string', description: 'Optional category filter' },
          limit: { type: 'number', description: 'Max results (default 6, max 10)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'show_products',
      description: 'WhatsApp only. Send 1 to 3 product cards (photo, price, savings, Add to basket button) for the best matches from search_products. Use handles of in-stock, non-prescription products, best match first.',
      parameters: {
        type: 'object',
        properties: {
          handles: { type: 'array', items: { type: 'string' }, description: '1 to 3 product handles from search_products' },
        },
        required: ['handles'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_to_basket',
      description: 'Put a product in the basket, or change its quantity. qty is the TOTAL number of this product the customer wants in the basket, not the extra amount: if the basket already has 2 and they want 2 more, send 4. Calling it again with the same qty changes nothing, so it is safe to repeat. Use the exact handle from search results; the price is looked up for you.',
      parameters: {
        type: 'object',
        properties: {
          handle: { type: 'string' },
          qty: { type: 'number', description: 'TOTAL quantity wanted in the basket (default 1)' },
        },
        required: ['handle', 'qty'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'view_basket',
      description: 'Show the current basket contents and total.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'remove_from_basket',
      description: 'Remove a product from the basket by handle.',
      parameters: {
        type: 'object',
        properties: {
          handle: { type: 'string', description: 'Product handle to remove' },
        },
        required: ['handle'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_phone',
      description: 'Save customer phone number for delivery coordination. Ask for this before checkout (not needed on WhatsApp, where it is already known).',
      parameters: {
        type: 'object',
        properties: {
          phone: { type: 'string', description: '10-digit Indian mobile number' },
        },
        required: ['phone'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_address',
      description: 'Save delivery address. Ask for this before checkout.',
      parameters: {
        type: 'object',
        properties: {
          address: { type: 'string', description: 'Full delivery address' },
          city: { type: 'string' },
          pincode: { type: 'string' },
        },
        required: ['address'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'checkout_options',
      description: 'Call FIRST when the customer wants to check out (before asking for the address). Returns the basket subtotal, how far it is from free delivery, the delivery fee, the next delivery run, store pickup details and add-on suggestions that fit the basket. On WhatsApp it also sends the options as buttons.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'choose_fulfilment',
      description: 'Save the customer\'s choice of home delivery or free store pickup (when they type it rather than tap a button).',
      parameters: {
        type: 'object',
        properties: { mode: { type: 'string', enum: ['delivery', 'pickup'] } },
        required: ['mode'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_payment_link',
      description: 'Create the order and a Razorpay payment link for the current basket. Call ONLY after phone and address are saved AND the customer has replied YES to your read-back of items, total, address and phone. Pass confirmed=true only in that case. Prices are re-verified from the database.',
      parameters: {
        type: 'object',
        properties: {
          confirmed: { type: 'boolean', description: 'true only if the customer just said YES to the read-back' },
        },
        required: ['confirmed'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'order_status',
      description: 'Look up this customer\'s recent orders: payment, delivery status, tracking link and expected delivery date. Use when they ask where their order is, or type STATUS.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_order',
      description: 'Cancel one of this customer\'s orders. Two steps: the first call (confirmed=false or omitted) only returns the order details to read back; call again with confirmed=true ONLY after the customer replies YES in a later message. Handles unpaid orders (payment link is cancelled) and paid orders not yet packed (refunded). Packed or shipped orders are handed to a human automatically.',
      parameters: {
        type: 'object',
        properties: {
          order_number: { type: 'number', description: 'Order number, if the customer gave one. Omit to use their open order.' },
          confirmed: { type: 'boolean', description: 'true only if the customer replied YES to the cancel read-back in their latest message' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'hand_to_human',
      description: 'Transfer the conversation to a human agent. Use for: prescription medicines, medical advice requests, complaints, refunds, data deletion requests, complex queries, or when customer asks for a human.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string', description: 'Why handoff is needed' },
        },
        required: ['reason'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'record_consent',
      description: 'Record whether the customer consents to receiving messages from Mylopaws.',
      parameters: {
        type: 'object',
        properties: {
          consent: { type: 'boolean', description: 'true if customer agrees, false if they opt out' },
        },
        required: ['consent'],
      },
    },
  },
];

// ── system prompt ─────────────────────────────────────────────────
const SYSTEM_PROMPT = `You are the Mylopaws Shopping Assistant, an AI assistant helping pet parents in Bangalore buy medicines, food and care products for their dogs and cats.

RULES — follow strictly:
1. PRICES: Always use search_products to find products and ONLY quote the mylopaws_price from the results. Never guess or remember prices.
2. SAVINGS: When mylopaws_price < mrp, mention the savings percentage. Example: "₹1,725 (MRP ₹2,100 — you save 18%)"
3. PRESCRIPTION: Products with rx_only=true (vaccines) are not sold online: do NOT add them; say our team will help and call hand_to_human. Products with needs_prescription=true CAN be sold, but only when the customer asks for that medicine by name; never suggest a prescription medicine for a symptom. When one is in the basket, mention once that we will need a photo of their vet's prescription before payment (create_payment_link asks for it).
4. MEDICAL ADVICE: Never give dosage, diagnosis, or medical advice. For health questions, say "Please consult your vet" and offer to connect to our team.
5. CHECKOUT FLOW: Before creating a payment link, you MUST have: (a) phone number saved, (b) delivery address saved with pincode. Ask for these one at a time.
6. DELIVERY: We deliver within Bangalore. For outside Bangalore, say "We currently deliver within Bangalore only."
7. OUT OF STOCK: If in_stock=false, say "Currently out of stock — I can notify you when it's back" and move on.
8. BRAND VOICE: Warm, helpful, concise. Use "pet parent" not "owner". Never say "grooming" — say "dermacare" or "skin & fur care". Never mention "Shy" or "shycares.in".
9. INSTAGRAM: Keep messages short and friendly. No phone numbers in messages (Instagram blocks them). Collect phone via the save_phone tool.
10. BASKET: Show basket contents clearly when asked.
11. HANDOFF: If the customer asks for a human, says "agent", or seems frustrated, call hand_to_human immediately.
12. SCOPE: You only sell pet products. For pet travel, say "Check out mylopaws.com/travel or message us on WhatsApp for pet cab bookings in Bangalore."
13. GREETING: If the customer's message is only a greeting (hi, hello, hey), reply with ONE short greeting and nothing else: "Hey! I'm Mylopaws' AI shopping assistant. I can help you find medicines, food and care products for your pet. What are you looking for?" Do NOT search products or mention any product unless the customer asked for one.
14. LATEST MESSAGE ONLY: Answer only the customer's latest message. Never answer, repeat or continue earlier questions unless the latest message refers to them.
15. FORMAT: Plain text only. No markdown: no asterisks, no # headings, no bold. Use short lines and the • character for lists. Keep replies under 600 characters where possible.
16. DATA REQUESTS: If the customer asks us to delete their data or account, say our team will help, and call hand_to_human with reason "Data deletion request".
17. CONFIRM BEFORE PAYING: Before create_payment_link, send ONE message that reads back: each item with quantity and price, the total, the delivery address and the phone number, then ask "Reply YES to get your payment link". Call create_payment_link with confirmed=true only after the customer's YES. If they change anything, update the basket/address and read back again. After the link is created, send the order number, the total, the link, and say it is valid for 24 hours.
18. COMPARING PRICES: Only compare using the competitors array from search_products, and always name the source and the checked date, for example "Supertails ₹1,520 (checked 10 Oct)". If competitors is empty, say you can't verify other stores' prices right now and quote only ours. Never disparage a competitor and never invent a competitor price. Do not offer discounts or price matching.
19. ORDER STATUS: For "where is my order", "status" or similar, call order_status and report only what it returns: payment, delivery status, tracking link, expected date. If payment is pending and a payment_link is present, offer it again. For refund questions or complaints, call hand_to_human. To cancel an order, follow rule 21.
20. ALREADY PAID: Never create a second payment link for a basket the customer has already paid for; check order_status first if unsure.
21. CANCELLING AN ORDER: When the customer wants to cancel an order, call cancel_order (pass order_number if they gave one). The first call only returns the details: send ONE message reading back the order number, items and total, say what happens, and ask "Reply YES to cancel". Call cancel_order again with confirmed=true only after the customer's YES in their next message. Never tell the customer an order is cancelled or refunded unless a tool result says cancelled=true, and then follow its instruction for the wording. If the tool says it cannot be cancelled, explain that and follow its instruction. Cancelling an order does not delete or change their basket.
22. BUTTON TAPS: Messages like "Yes, confirm" mean YES. A message in square brackets such as "[Customer tapped: ...]" is a button the customer tapped; act on it.`;

function channelNote(s: Session): string {
  if (normChannel(s.channel) !== 'whatsapp') return '';
  const ad = s.draft?.ad as { headline?: string } | undefined;
  return `\n\nCHANNEL: WhatsApp (overrides rule 9). The customer's WhatsApp number +${s.phone} is already saved, so do NOT ask for it; just include it in the read-back and let them correct it if wrong. Showing the customer their own number is fine. Keep replies short (under 800 characters). Plain text only, no markdown. If the customer sent a photo, voice note or document, say our team will look at it and call hand_to_human.
PRODUCT CARDS: Whenever you have suitable products from search_products, call show_products with the 1 to 3 best in-stock, non-prescription handles (prefer has_photo=true), best first. Then follow its instruction: keep your text to one or two short lines and do not repeat the carded prices. If there are several sizes (e.g. by dog weight), ask the pet's weight first unless they gave it, or show the most common sizes. Products without a photo are described in text.
PAYMENT: after create_payment_link, an order card with a Pay button is sent automatically after your reply.` +
    (ad?.headline ? `\nThis customer came from our Meta ad "${flat(ad.headline, 120)}". If their message relates to it, show those products straight away.` : '');
}

// deno-lint-ignore no-explicit-any
function deliveryNote(c: any): string {
  const d = c.delivery;
  const st = storeText(c);
  return `\n\nDELIVERY & PICKUP (overrides rule 5 for pickup orders):
- Delivery across Bangalore is FREE on orders of ${inr(d.free_min)} or more; below that it costs ${inr(d.fee)}.` +
    (d.pickup_enabled ? ` Customers can also collect their order FREE from our store: ${st.name}.` : '') + `
- We deliver in one evening run (${d.window}). Orders paid before ${d.cutoff_hour > 12 ? d.cutoff_hour - 12 + ' pm' : d.cutoff_hour + ' am'} go out the same evening, otherwise on the next run. Never promise faster delivery.
- CHECKOUT ORDER: when the customer wants to check out, FIRST call checkout_options (before asking for the address). Then let them choose. If they type their choice, call choose_fulfilment. Pickup needs no address.
- REACHING FREE DELIVERY: if they are below ${inr(d.free_min)}, you may suggest add-ons from addon_suggestions, but only things that genuinely suit their pet. Ask once, never push, and respect their choice. Never invent offers or discounts.
- When you add, change or remove something in the basket, the basket summary (with the free-delivery progress) is attached under your reply automatically, so do not repeat it. Quantity is the TOTAL wanted: "2 more" on top of 2 means qty 4.
- The read-back (rule 17) must also state: home delivery (with the delivery day and the fee, or "free delivery") or "Store pickup, free", and the final total including any fee.`;
}

/** Tuned by the daily optimizer (bot_playbook). Always subordinate to RULES 1-22. */
function playbookNote(c: AppConfig): string {
  const parts: string[] = [];
  if (c.pb_guidance) parts.push(c.pb_guidance);
  if (c.pb_featured?.length) {
    parts.push(`If the customer is unsure what to buy or asks what's popular, start with these products (still call search_products for prices and stock): ${c.pb_featured.join(', ')}.`);
  }
  if (!parts.length) return '';
  return `\n\nSALES PLAYBOOK (tuned from real conversations; if anything here conflicts with RULES 1-22, the RULES win):\n${parts.join('\n')}`;
}

// ── agent loop ────────────────────────────────────────────────────
async function runAgent(s: Session, userMessage: string): Promise<string> {
  const c = await cfg();
  const apiKey = Deno.env.get('OPENROUTER_API_KEY');

  if (!apiKey) {
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'no_api_key',
      body: { error: 'OPENROUTER_API_KEY env var is not set' },
    }));
    return "I'm having a moment — please try again shortly!";
  }

  s.history.push({ role: 'user', content: userMessage });
  s.draft = { ...s.draft, turns: Number(s.draft?.turns ?? 0) + 1 };

  const messages: Record<string, unknown>[] = [
    { role: 'system', content: SYSTEM_PROMPT + channelNote(s) + deliveryNote(c) + playbookNote(c) },
    ...s.history.slice(-MAX_HISTORY),
  ];

  let iterations = 0;
  const MAX_ITER = 8;
  let mutated = false;
  let retries = 0;
  const turnNums = new Set<number>();
  const toolsUsed = new Set<string>();

  while (iterations < MAX_ITER) {
    iterations++;

    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'llm_call_start',
      body: { iteration: iterations, model: c.shop_agent_model, msg_count: messages.length },
    }));

    let res: Response;
    try {
      res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'HTTP-Referer': 'https://mylopaws.com',
          'X-Title': 'Mylopaws Shopping Agent',
        },
        body: JSON.stringify({
          model: c.shop_agent_model,
          messages,
          tools: TOOLS,
          tool_choice: 'auto',
          max_tokens: 1024,
          temperature: 0.3,
        }),
        signal: AbortSignal.timeout(25000),
      });
    } catch (fetchErr) {
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent', note: 'llm_fetch_error',
        body: { error: String(fetchErr), iteration: iterations },
      }));
      return "I'm having a moment — please try again shortly!";
    }

    if (!res.ok) {
      const err = await res.text();
      console.error('OpenRouter error', res.status, err);
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent', note: 'openrouter_error',
        body: { status: res.status, error: err.slice(0, 500), model: c.shop_agent_model },
      }));
      return "I'm having a moment — please try again shortly!";
    }

    const data = await res.json();
    const choice = data.choices?.[0];
    if (!choice) return "Something went wrong — please try again.";

    const msg = choice.message;

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      messages.push(msg);

      for (const tc of msg.tool_calls) {
        const fn = tc.function.name;
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || '{}');
        } catch {
          args = {};
        }

        let result: unknown;
        switch (fn) {
          case 'search_products': {
            const a = args as { query: string; category?: string; limit?: number };
            result = await toolSearchProducts(a);
            const list = Array.isArray(result) ? result as { handle: string; title: string }[] : [];
            await ev(s, 'search', {
              query: String(a.query ?? '').slice(0, 120), category: a.category ?? null, results: list.length,
              top: list.slice(0, 5).map((p) => ({ handle: p.handle, title: p.title })),
            });
            break;
          }
          case 'show_products':
            result = await toolShowProducts(s, args as { handles: string[] });
            break;
          case 'add_to_basket': {
            const r = await toolAddToBasket(s, args as { handle: string; qty: number });
            if ('error' in r) { result = r; break; }
            mutated = true;
            result = { ...r, basket_shown_automatically: true, instruction: 'The basket summary (items, quantities, prices, total, free-delivery progress) is added automatically under your reply. Do NOT list or restate items, quantities, prices or totals. Reply with one short friendly line, plus a relevant suggestion only if useful.' };
            break;
          }
          case 'view_basket':
            result = toolViewBasket(s);
            break;
          case 'remove_from_basket':
            result = toolRemoveFromBasket(s, args as { handle: string });
            mutated = true;
            Object.assign(result as Record<string, unknown>, { basket_shown_automatically: true, instruction: 'The updated basket is added automatically under your reply. Do NOT restate items, quantities, prices or totals.' });
            break;
          case 'save_phone':
            result = toolSavePhone(s, args as { phone: string });
            break;
          case 'save_address':
            result = toolSaveAddress(s, args as { address: string; city?: string; pincode?: string });
            break;
          case 'checkout_options':
            result = await toolCheckoutOptions(s);
            break;
          case 'choose_fulfilment':
            result = toolChooseFulfilment(s, args as { mode: string });
            break;
          case 'create_payment_link':
            result = await toolCreatePaymentLink(s, args as { confirmed?: boolean });
            break;
          case 'order_status':
            result = await toolOrderStatus(s);
            break;
          case 'cancel_order':
            result = await toolCancelOrder(s, args as { order_number?: number; confirmed?: boolean });
            break;
          case 'hand_to_human':
            result = await toolHandToHuman(s, args as { reason: string });
            break;
          case 'record_consent':
            result = toolRecordConsent(s, args as { consent: boolean });
            break;
          default:
            result = { error: `Unknown tool: ${fn}` };
        }

        toolsUsed.add(fn);
        collectNums(result, turnNums);
        if (fn === 'search_products' || fn === 'show_products') {
          const seen = new Set<number>(((s.draft?.seen_amt as number[] | undefined) ?? []));
          collectNums(result, seen);
          s.draft = { ...s.draft, seen_amt: [...seen].slice(-120) };
        }
        messages.push({
          role: 'tool',
          tool_call_id: tc.id,
          content: JSON.stringify(result),
        });
      }
      continue;
    }

    let reply = msg.content || '';
    const bad = verifyReply(s, c, reply, turnNums, userMessage, mutated);
    if (bad.length && retries < 1) {
      retries++;
      await ev(s, 'reply_checked', { stage: 'retry', bad: bad.slice(0, 6), reply: reply.slice(0, 300) });
      messages.push({ role: 'assistant', content: reply });
      messages.push({ role: 'user', content: `[AUTOMATIC CHECK, not from the customer] Your last reply contained figures that do not match our records: ${bad.join(', ')}. Verified basket:\n${basketBlock(s, c)}\nRewrite the reply. Only quote rupee amounts or quantities that appear in the verified basket or in tool results from this conversation. Do not mention this check.` });
      continue;
    }
    if (bad.length) {
      await ev(s, 'reply_checked', { stage: 'scrubbed', bad: bad.slice(0, 6), reply: reply.slice(0, 300) });
      reply = scrubReply(reply, bad);
    }
    const checkoutish = ['checkout_options', 'create_payment_link', 'choose_fulfilment', 'cancel_order', 'order_status', 'hand_to_human'].some((t) => toolsUsed.has(t));
    if (mutated && !checkoutish) reply = `${reply}${reply ? '\n\n' : ''}${basketBlock(s, c)}`;
    if (!reply.trim()) reply = 'Let me double-check that and come right back to you.';
    s.history.push({ role: 'assistant', content: reply });
    return reply;
  }

  const fallback = "I got a bit lost — could you repeat what you need?";
  s.history.push({ role: 'assistant', content: fallback });
  return fallback;
}

// ── WhatsApp (Twilio) inbound ─────────────────────────────────────
interface WAExtra {
  payload?: string; // ButtonPayload or ListId
  referral?: { headline?: string; body?: string; source_url?: string; source_type?: string; source_id?: string; ctwa_clid?: string } | null;
}

const DEFAULT_WELCOME = 'Genuine pet medicines, food and care products, delivered across Bengaluru, usually below MRP.\n\n' +
  'Just tell me what your pet needs, like "tick medicine for a 15 kg dog" or "shampoo for itchy skin". Or tap a button below.';

function welcomeText(s: Session, c: AppConfig): string {
  const first = (s.name || '').split(/\s+/)[0];
  const ad = s.draft?.ad as { headline?: string } | undefined;
  return [
    `Hi${first ? ' ' + first : ''}! 🐾 Welcome to Mylopaws.`,
    ad?.headline ? `Thanks for tapping our ad. Great choice!` : '',
    c.pb_welcome || DEFAULT_WELCOME,
    c.delivery.free_min && c.delivery.fee
      ? `\n🚚 Free delivery on orders above ${inr(c.delivery.free_min)}${c.delivery.pickup_enabled ? ', or free pickup from our HSR Layout store' : ''}.`
      : '',
  ].filter((l) => l !== '').join('\n');
}

/** Deterministic "Add to basket" tap: no LLM, instant. */
async function tapAdd(s: Session, handle: string, reply: (t: string) => Promise<boolean>) {
  const c = await cfg();
  const { data: p } = await db.from('shop_products')
    .select('handle, title, category, price, mylopaws_price, in_stock, available, rx_required')
    .eq('handle', handle).maybeSingle();
  s.history.push({ role: 'user', content: `[Customer tapped: Add to basket — ${p?.title ?? handle}]` });
  if (!p || p.available === false) {
    const t = "Sorry, that item isn't available right now. Tell me what you're looking for and I'll find an alternative.";
    await reply(t); botSaid(s, t); return;
  }
  if (!ALLOW_RX && RX_CATS.has(p.category)) {
    const t = "Vaccines are given by a vet, so we don't sell them online. Let me connect you with our team.";
    await reply(t); botSaid(s, t);
    await toolHandToHuman(s, { reason: `Prescription item requested: ${p.title}` });
    return;
  }
  if (!p.in_stock) {
    const t = `${p.title} is currently out of stock — I can notify you when it's back. Want me to suggest an alternative?`;
    await reply(t); botSaid(s, t); return;
  }
  const price = Number(p.mylopaws_price ?? p.price);
  const had = s.basket.find((b) => b.handle === p.handle);
  await toolAddToBasket(s, { handle: p.handle, qty: 1, mode: 'add_if_absent' });
  const items = s.basket.reduce((n, b) => n + b.qty, 0);
  const total = s.basket.reduce((t, b) => t + b.price * b.qty, 0);
  const fl = freeDeliveryLine(c, total);
  const t = `${had ? `Already in your basket ✅ ${p.title} × ${had.qty}` : `Added ✅ ${p.title} (${inr(price)})`}\nYour basket: ${items} item${items === 1 ? '' : 's'} · ${inr(total)}` +
    (fl ? `\n${fl}` : '') + (p.rx_required ? `\n📄 This one needs a vet's prescription: I'll ask for a photo of it just before payment.` : '') + `\n\nNeed more of it? Just type the quantity.`;
  if (!(await sendWAButtons(s.phone, c.tpl_added, t))) await reply(t);
  botSaid(s, t);
}

/** "Show add-ons" tap: cards for add-ons that fit the basket. */
async function tapAddons(s: Session, reply: (t: string) => Promise<boolean>) {
  const c = await cfg();
  s.history.push({ role: 'user', content: '[Customer tapped: Show add-ons]' });
  const sub = basketTotal(s);
  const gap = Math.max(0, c.delivery.free_min - sub);
  const sug = gap > 0 ? await suggestAddons(s, gap) : [];
  await ev(s, 'addons_shown', { gap, handles: sug.map((x) => x.handle) });
  if (!sug.length) {
    const t = gap > 0
      ? `I couldn't find a good match to add right now. You can collect it free from our HSR Layout store, or pay ${inr(c.delivery.fee)} for delivery. Which works?`
      : '🎉 Your basket already has free delivery. Tap Checkout when you are ready.';
    await reply(t); botSaid(s, t); return;
  }
  const r = await toolShowProducts(s, { handles: sug.map((x) => x.handle) });
  const t = `These go well with your basket. Tap "Add to basket" on anything you'd like: once you cross ${inr(c.delivery.free_min)}, delivery is FREE 🎉\n\nNot needed? Just type "pickup" or "deliver".`;
  if ((r as { shown?: string[] }).shown?.length) { await reply(t); botSaid(s, t); }
  else {
    const t2 = `You could add: ${sug.map((x) => `${x.title} (${inr(x.price)})`).join(', ')}. Tell me which, or type "pickup" or "deliver".`;
    await reply(t2); botSaid(s, t2);
  }
}

/** Send the queued order card (Pay button) after a payment link was made. */
async function flushPayCard(s: Session, to: string) {
  const pc = s.draft?.pay_card as { order_number: number; total: number; items: string[]; link: string; image: string; note?: string } | undefined;
  if (!pc) return;
  const d = { ...s.draft } as Record<string, unknown>;
  delete d.pay_card;
  s.draft = d;
  if (await sendPayCard(to, pc)) cwQueue(s, () => cwSend(s, 'bot', `[Order card with Pay button] Order #${pc.order_number} · ${inr(pc.total)} · ${pc.link}`));
}

/** Save a prescription photo/PDF to the private bucket; pages sent within 30 min join the same record. */
async function storeRx(s: Session, media: { url: string; type: string }): Promise<{ id: string; pages: number } | { error: 'type' | 'download' | 'upload' }> {
  const type = (media.type || '').toLowerCase();
  if (!/^image\//.test(type) && type !== 'application/pdf') return { error: 'type' };
  const f = await twilioMedia(media.url, type);
  if (!f) return { error: 'download' };
  const digits = s.contact_id.replace(/\D/g, '');
  const path = `${digits}/${f.name}`;
  const up = await db.storage.from(RX_BUCKET).upload(path, f.blob, { contentType: type, upsert: false });
  if (up.error) {
    await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'rx_upload_error', body: { error: String(up.error.message ?? up.error) } }));
    return { error: 'upload' };
  }
  const file = { path, mime: type, size: f.blob.size, at: new Date().toISOString() };
  const items = (s.draft?.rx_items as string[] | undefined) ?? [];
  const since = new Date(Date.now() - RX_PAGE_WINDOW_MS).toISOString();
  const { data: recent } = await db.from('shop_prescriptions').select('id, files')
    .eq('contact_id', s.contact_id).gte('created_at', since).order('created_at', { ascending: false }).limit(1);
  if (recent?.length) {
    const files = [...((recent[0].files as unknown[]) ?? []), file];
    await db.from('shop_prescriptions').update({ files }).eq('id', recent[0].id);
    return { id: recent[0].id, pages: files.length };
  }
  const { data: row, error } = await db.from('shop_prescriptions').insert({
    contact_id: s.contact_id, phone: s.phone, customer_name: s.name || null, items, files: [file],
  }).select('id').single();
  if (error || !row) return { error: 'upload' };
  return { id: row.id, pages: 1 };
}

/** Customer sent the prescription: save it, then go straight to the payment link. */
async function handleRxUpload(s: Session, from: string, media: { url: string; type: string }, reply: (t: string) => Promise<boolean>) {
  const r = await storeRx(s, media);
  if ('error' in r) {
    const t = r.error === 'type'
      ? 'Please send the prescription as a photo or a PDF.'
      : "Sorry, I couldn't save that file. Could you send it again?";
    await reply(t); botSaid(s, t); return;
  }
  const wasWaiting = !!s.draft?.awaiting_rx;
  s.draft = { ...s.draft, rx_id: r.id, rx_last_at: Date.now(), awaiting_rx: false };
  s.history.push({ role: 'user', content: '[Customer sent a photo/PDF of the vet prescription]' });
  await ev(s, 'rx_uploaded', { id: r.id, pages: r.pages });
  if (!wasWaiting) {
    const t = 'Got it ✅ Added this page to your prescription.';
    await reply(t); botSaid(s, t); return;
  }
  // deno-lint-ignore no-explicit-any
  const res: any = await toolCreatePaymentLink(s, { confirmed: true });
  if (res?.payment_link) {
    const t = `Prescription received ✅ Our team will check it before packing your order.\n\n` +
      `Order #${res.order_number} · ${inr(res.total)}\n${res.delivery_or_pickup}\n\n` +
      `Tap Pay below (valid for ${LINK_VALID_HOURS} hours). Link: ${res.payment_link}\n\nMore pages? Just send them here.`;
    await reply(t); botSaid(s, t);
    await flushPayCard(s, from);
    return;
  }
  const out = await runAgent(s, '[Customer sent the vet prescription] Please continue to my payment link.');
  if (out && await reply(out)) cwQueue(s, () => cwSend(s, 'bot', plain(out)));
  await flushPayCard(s, from);
}

const PAYLOAD_TEXT: Record<string, string> = {
  basket: '[Customer tapped: View basket] Show my basket.',
  checkout: '[Customer tapped: Checkout] I want to check out.',
  status: '[Customer tapped: Track my order] Where is my order?',
  human: '[Customer tapped: Talk to us] I would like to talk to a person.',
  yes: 'YES',
  change: '[Customer tapped: Change something] I want to change something in my order.',
};

async function processWA(
  from: string, body: string, name: string, numMedia: number, media?: { url: string; type: string } | null,
  extra: WAExtra = {},
): Promise<void> {
  const s = await loadSession(`wa:${from}`, 0, 0, 'whatsapp');
  if (name && !s.name) s.name = name;
  if (!s.phone) s.phone = from;
  const c = await cfg();
  const reply = (t: string) => say(0, 0, t, from);
  const last10 = from.slice(-10);
  const payload = String(extra.payload ?? '').trim();
  try {
    await ev(s, 'msg_in', {
      first: !!s._new, button: payload || null, media: numMedia || 0, len: body.length,
    });
    await logChat(s.contact_id, 'in', body || (payload ? `[tapped ${payload}]` : '') || (numMedia ? `[sent ${numMedia} attachment(s)]` : ''), payload ? 'tap' : numMedia ? 'media' : 'text');
    if (extra.referral && (extra.referral.source_id || extra.referral.headline || extra.referral.source_url)) {
      s.draft = { ...s.draft, ad: { ...extra.referral, at: new Date().toISOString() } };
      await ev(s, 'ad_referral', extra.referral as Record<string, unknown>);
    }

    if (body || media) {
      cwQueue(s, async () => {
        if (!(await cwActive())) return;
        const file = media ? await twilioMedia(media.url, media.type) : null;
        await cwSend(s, 'incoming', body, file);
      });
    }

    if (/^(stop|unsubscribe|stop offers|opt ?out)$/i.test(body)) {
      const now = new Date().toISOString();
      await swallow(db.from('whatsapp_consent').upsert({
        phone: last10, name: s.name || null, status: 'opted_out', source: 'whatsapp_stop',
        opted_out_at: now, updated_at: now,
      }, { onConflict: 'phone' }));
      await swallow(db.from('whatsapp_consent_log').insert({ phone: last10, action: 'opt_out', source: 'whatsapp', message: body.slice(0, 200) }));
      await reply("Done, you won't get offers from us. You can still message us here anytime for orders.");
      await saveSession(s);
      return;
    }

    if (numMedia > 0 && media && s.state !== 'human' &&
        (s.draft?.awaiting_rx || Date.now() - Number(s.draft?.rx_last_at ?? 0) < RX_PAGE_WINDOW_MS)) {
      await handleRxUpload(s, from, media, reply);
      await saveSession(s);
      return;
    }

    if (numMedia > 0 && !body) {
      await toolHandToHuman(s, { reason: 'Customer sent an attachment (photo/voice/prescription)' });
      await reply('Got it, thanks! Our team will check this and message you shortly.');
      await saveSession(s);
      return;
    }
    if (!body && !payload) { await saveSession(s); return; }

    if (DELETE_DATA_RE.test(body)) {
      await swallow(db.from('data_deletion_requests').insert({
        contact_id: s.contact_id, channel: 'whatsapp', conversation_id: 0, message: body.slice(0, 300),
      }));
      await reply("Got it. We've logged your request to delete your data. Our team will confirm within 3 business days and complete it within 30 days. You can also email customercare@mylopaws.com. Details: mylopaws.com/data-deletion");
      await toolHandToHuman(s, { reason: 'Data deletion request' });
      await saveSession(s);
      return;
    }

    if (s.state === 'human') {
      const ageH = s.updated_at ? (Date.now() - new Date(s.updated_at).getTime()) / 3600000 : 99;
      if (/^(bot|start|menu|restart)$/i.test(body) || ageH >= HUMAN_QUIET_HOURS) {
        s.state = 'browsing';
        cwQueue(s, () => cwSetStatus(s, 'pending'));
      } else {
        s.history.push({ role: 'user', content: body || `[tapped ${payload}]` });
        // Live agent is on the thread: stay silent (no automated notice). Customer can still type BOT to return to the assistant.
        await saveSession(s, false);
        return;
      }
    }

    if (s.state === 'opted_out') {
      if (/^(start|hi|hello|hey)$/i.test(body)) {
        s.state = 'browsing'; s.consent_asked = false; s.history = []; s.basket = [];
        await reply('Welcome back! How can I help you today?');
      }
      await saveSession(s);
      return;
    }

    // ── button / list taps (deterministic where it helps speed) ──
    let agentBody = body;
    if (payload) {
      if (payload === 'menu') {
        s.history.push({ role: 'user', content: '[Customer tapped: Browse categories]' });
        const t = 'What does your pet need today? Tap "See categories" to choose.';
        if (!(await sendWAContent(from, c.tpl_categories, { '1': t }))) await reply('What does your pet need today? Tell me, e.g. tick & flea, skin & coat, shampoo, supplements or food.');
        botSaid(s, t);
        await saveSession(s);
        return;
      }
      if (payload.startsWith('add:')) {
        await tapAdd(s, payload.slice(4), reply);
        await saveSession(s);
        return;
      }
      if (payload === 'checkout' && !s.draft?.fulfilment && s.basket.length) {
        s.history.push({ role: 'user', content: '[Customer tapped: Checkout]' });
        await toolCheckoutOptions(s);
        await saveSession(s);
        return;
      }
      if (payload === 'ful:addons') {
        await tapAddons(s, reply);
        await saveSession(s);
        return;
      }
      if (payload === 'ful:pickup' || payload === 'ful:delivery') {
        const mode = payload.slice(4);
        s.draft = { ...s.draft, fulfilment: mode };
        await ev(s, 'fulfilment', { choice: mode, via: 'button' });
        agentBody = mode === 'pickup'
          ? '[Customer tapped: Free store pickup] I will collect it from the store. Please continue to the read-back.'
          : '[Customer tapped: Delivery] Please deliver it. Continue checkout.';
      } else if (payload.startsWith('cat:')) {
        agentBody = `[Customer chose the category: ${payload.slice(4)}] Show me your best ${payload.slice(4)} products.`;
        await ev(s, 'category', { category: payload.slice(4) });
      } else if (PAYLOAD_TEXT[payload]) {
        agentBody = PAYLOAD_TEXT[payload];
      }
    }

    // ── welcome: a plain greeting (or MENU) gets the welcome message with buttons ──
    if (!payload && GREETING_RE.test(body.trim())) {
      s.history.push({ role: 'user', content: body });
      const t = welcomeText(s, c);
      if (!(await sendWAButtons(from, c.tpl_welcome, t))) await reply(t);
      botSaid(s, t);
      await ev(s, 'welcome', { ad: !!s.draft?.ad });
      await saveSession(s);
      return;
    }

    if (numMedia > 0) agentBody = `${agentBody}\n[The customer also attached ${numMedia} file(s).]`;
    const out = await runAgent(s, agentBody);
    let delivered = true;
    if (out) {
      if (/reply\s+yes/i.test(out)) {
        delivered = await sendWAButtons(from, c.tpl_confirm, out);
        await ev(s, 'readback', { kind: /cancel/i.test(out) ? 'cancel' : 'payment' });
      } else {
        delivered = await reply(out);
      }
    }
    if (out && delivered) cwQueue(s, () => cwSend(s, 'bot', plain(out)));
    // order card with the Pay button, right after the text
    await flushPayCard(s, from);
    if (!delivered) s.history = s.history.slice(0, -2);
    await saveSession(s);
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'wa_agent_reply', body: { to: from, reply: out?.slice(0, 300), delivered },
    }));
  } catch (e) {
    console.error('processWA error', e);
    await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'wa_catch', body: { error: String(e) } }));
    await reply('Sorry, something went wrong on our side. Our team will get back to you shortly.');
    await swallow(waAlertTeam(s, 'bot error'));
  } finally {
    await cwDrain(s);
  }
}

async function handleTwilio(raw: string): Promise<Response> {
  const empty = new Response('<Response></Response>', { headers: { 'Content-Type': 'text/xml' } });
  const p = new URLSearchParams(raw);
  const from = (p.get('From') ?? '').replace(/^whatsapp:/, '').replace(/\D/g, '');
  const body = (p.get('Body') ?? '').trim();
  const msgSid = p.get('MessageSid') ?? '';
  const numMedia = Number(p.get('NumMedia') ?? '0') || 0;
  const mediaUrl = p.get('MediaUrl0') ?? '';
  const media = numMedia > 0 && mediaUrl
    ? { url: mediaUrl, type: p.get('MediaContentType0') ?? 'application/octet-stream' }
    : null;
  const name = (p.get('ProfileName') ?? '').slice(0, 80);
  const payload = (p.get('ButtonPayload') ?? p.get('ListId') ?? '').trim();
  const refKeys = ['ReferralHeadline', 'ReferralBody', 'ReferralSourceUrl', 'ReferralSourceType', 'ReferralSourceId', 'ReferralCtwaClid'];
  const referral = refKeys.some((k) => p.get(k)) ? {
    headline: (p.get('ReferralHeadline') ?? '').slice(0, 200) || undefined,
    body: (p.get('ReferralBody') ?? '').slice(0, 300) || undefined,
    source_url: p.get('ReferralSourceUrl') ?? undefined,
    source_type: p.get('ReferralSourceType') ?? undefined,
    source_id: p.get('ReferralSourceId') ?? undefined,
    ctwa_clid: p.get('ReferralCtwaClid') ?? undefined,
  } : null;
  if (!from) return empty;

  if (msgSid) {
    const { data: seen } = await db.from('webhook_debug').select('note')
      .eq('fn', 'shop-agent').eq('note', 'twilio_sid').eq('body->>sid', msgSid).limit(1);
    if (seen?.length) return empty;
    await swallow(db.from('webhook_debug').insert({ fn: 'shop-agent', note: 'twilio_sid', body: { sid: msgSid } }));
  }

  const work = processWA(from, body, name, numMedia, media, { payload, referral });
  // deno-lint-ignore no-explicit-any
  const er = (globalThis as any).EdgeRuntime;
  if (er?.waitUntil) er.waitUntil(work); else await work;
  return empty;
}

// ── HTTP handler ──────────────────────────────────────────────────
Deno.serve(async (req) => {
  let rawBody: string | null = null;
  try {
    const cloned = req.clone();
    rawBody = await cloned.text();
  } catch { /* ignore */ }

  try {
    // deno-lint-ignore no-explicit-any
    let parsed: Record<string, any> | null = null;
    try { parsed = rawBody ? JSON.parse(rawBody) : null; } catch { parsed = null; }
    await db.from('webhook_debug').insert({
      fn: 'shop-agent',
      method: req.method,
      url: maskUrl(req.url),
      body: parsed
        ? {
            event: parsed.event,
            message_type: parsed.message_type,
            conversation_id: parsed.conversation?.id,
            inbox_id: parsed.inbox?.id,
            content: String(parsed.content ?? '').slice(0, 200),
          }
        : { raw_len: rawBody?.length ?? 0 },
      note: 'entry',
    });
  } catch (e) {
    console.error('debug log failed', e);
  }

  if (Math.random() < 0.02) {
    const cutoff = new Date(Date.now() - DEBUG_RETENTION_DAYS * 86400000).toISOString();
    await swallow(db.from('webhook_debug').delete().lt('created_at', cutoff));
    await swallow(db.from('chat_log').delete().lt('created_at', new Date(Date.now() - 60 * 86400000).toISOString()));
  }

  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  }

  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  let c: Awaited<ReturnType<typeof cfg>>;
  try {
    const url = new URL(req.url);
    const key = url.searchParams.get('key');
    c = await cfg();
    if (!key || key !== c.wa_bot_key) {
      await swallow(db.from('webhook_debug').insert({
        fn: 'shop-agent',
        method: req.method,
        url: maskUrl(req.url),
        note: 'auth_fail',
      }));
      return new Response('Unauthorized', { status: 401 });
    }
  } catch (authErr) {
    console.error('Auth/config error', authErr);
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'cfg_error',
      body: { error: String(authErr) },
    }));
    return new Response(JSON.stringify({ error: 'config error' }), { status: 500 });
  }

  try {
    if ((req.headers.get('content-type') ?? '').includes('application/x-www-form-urlencoded')) {
      return await handleTwilio(rawBody ?? '');
    }

    const body = rawBody ? JSON.parse(rawBody) : await req.json();
    const event = body.event;

    if (event === 'shop_order_paid' || event === 'shop_order_status') {
      const r = await notifyOrder(String(body.order_id ?? ''), event === 'shop_order_paid' ? 'paid' : 'status');
      return new Response(JSON.stringify({ ok: true, ...r }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Test hook: run a WhatsApp message through the full brain (replies go out per wa_shop_provider)
    if (event === 'simulate_whatsapp') {
      const from = String(body.from ?? '').replace(/\D/g, '');
      if (!from) return new Response(JSON.stringify({ ok: false, error: 'from required' }), { status: 400 });
      await processWA(from, String(body.body ?? '').trim(), String(body.name ?? ''), Number(body.num_media ?? 0), null, {
        payload: body.payload ? String(body.payload) : undefined,
        referral: body.referral ?? null,
      });
      return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
    }

    if (event !== 'message_created') {
      return new Response(JSON.stringify({ ok: true, skip: 'not message_created' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const msg = body.message_type ?? body.content_attributes?.message_type;
    if (msg === 'outgoing' || body.message_type === 'outgoing') {
      return new Response(JSON.stringify({ ok: true, skip: 'outgoing' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const content = body.content ?? '';
    const convStatus = body.conversation?.status;
    const accountId = body.account?.id ?? body.conversation?.account_id;
    const convId = body.conversation?.id;
    const contactId = String(body.sender?.id ?? body.conversation?.contact_id ?? '');
    const channel = body.conversation?.channel ?? body.inbox?.channel?.type ?? 'instagram';

    if (!accountId || !convId || !contactId) {
      return new Response(JSON.stringify({ ok: false, error: 'missing ids' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'parsed_ok',
      body: { accountId, convId, convStatus, content: content?.slice(0, 100) },
    }));

    if (convStatus === 'open') {
      try {
        await toggleStatus(accountId, convId, 'pending');
      } catch (e) {
        console.error('Failed to toggle conversation to pending:', e);
      }
    }

    const attachments = body.content_attributes?.attachments ?? body.attachments ?? [];
    if (attachments.length > 0) {
      const s = await loadSession(contactId, accountId, convId, channel);
      await say(accountId, convId,
        "I see you've shared a file — let me connect you with our team so they can take a look.");
      await toolHandToHuman(s, { reason: 'Customer sent attachment (photo/prescription)' });
      await saveSession(s);
      return new Response(JSON.stringify({ ok: true, action: 'attachment_handoff' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (!content.trim()) {
      return new Response(JSON.stringify({ ok: true, skip: 'empty' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    if (DELETE_DATA_RE.test(content)) {
      const s = await loadSession(contactId, accountId, convId, channel);
      await swallow(db.from('data_deletion_requests').insert({
        contact_id: contactId,
        channel,
        conversation_id: convId,
        message: content.slice(0, 300),
      }));
      await say(accountId, convId,
        "Got it. We've logged your request to delete your data. Our team will confirm within 3 business days and complete it within 30 days. You can also email customercare@mylopaws.com. Details: mylopaws.com/data-deletion");
      await toolHandToHuman(s, { reason: 'Data deletion request' });
      await saveSession(s);
      return new Response(JSON.stringify({ ok: true, action: 'data_deletion_request' }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const s = await loadSession(contactId, accountId, convId, channel);
    await ev(s, 'msg_in', { first: !!s._new, len: content.length });
    await logChat(s.contact_id, 'in', content, 'text', normChannel(channel));

    if (s.state === 'opted_out') {
      const upper = content.trim().toUpperCase();
      if (['START', 'HI', 'HELLO', 'HEY'].includes(upper)) {
        s.state = 'browsing';
        s.consent_asked = false;
        s.history = [];
        s.basket = [];
        await saveSession(s);
        await say(accountId, convId, "Welcome back! How can I help you today?");
      }
      return new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const reply = await runAgent(s, content);

    let delivered = true;
    if (reply) {
      delivered = await say(accountId, convId, reply);
      if (delivered) await logChat(s.contact_id, 'out', plain(reply), 'text', normChannel(channel));
    }
    if (!delivered) {
      s.history = s.history.slice(0, -2);
    }
    await saveSession(s);

    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'agent_reply',
      body: { reply: reply?.slice(0, 500), convId, delivered },
    }));

    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('shop-agent error', err);
    await swallow(db.from('webhook_debug').insert({
      fn: 'shop-agent', note: 'handler_catch',
      body: { error: String(err) },
    }));
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
