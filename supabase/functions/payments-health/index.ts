import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  payments-health: are our Razorpay keys working? Internal only (x-alert-secret). Runs on cron.
 *  Never returns or logs a secret value: only names, lengths, shape checks and Razorpay's answer. The key id is public
 *  (every checkout page shows it). WhatsApp alerts for Kush (one a day each):
 *    keys   only when Razorpay answers 401/403, twice in a row 15 s apart (a real key problem)
 *    down   only when Razorpay itself is failing (5xx / no answer) in two runs in a row, i.e. for 15+ minutes
 */
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const E = (n: string) => Deno.env.get(n) ?? '';

async function works(id: string, sec: string): Promise<string> {
  if (!id || !sec) return 'missing';
  try {
    const r = await fetch('https://api.razorpay.com/v1/orders?count=1', { headers: { Authorization: 'Basic ' + btoa(`${id}:${sec}`) }, signal: AbortSignal.timeout(15000) });
    await r.body?.cancel();
    return r.ok ? 'ok' : r.status === 401 || r.status === 403 ? `rejected (${r.status})` : `razorpay_error (${r.status})`;
  } catch { return 'razorpay_error (no answer)'; }
}

Deno.serve(async (req) => {
  const { data: s } = await db.from('app_config').select('value').eq('key', 'ops_alert_secret').maybeSingle();
  if (!s?.value || req.headers.get('x-alert-secret') !== String(s.value)) return new Response('unauthorized', { status: 401 });
  const id = E('RAZORPAY_KEY_ID'), sec = E('RAZORPAY_KEY_SECRET'), wh = E('RAZORPAY_WEBHOOK_SECRET');
  // Read-only: {event:'recent', days} lists captured payments and where each came from. No names, last 4 of the phone only.
  const reqBody = await req.clone().json().catch(() => ({}));
  if (reqBody.event === 'recent') {
    const auth = { Authorization: 'Basic ' + btoa(`${id}:${sec}`) };
    const from = Math.floor(Date.now() / 1000) - Math.max(1, Math.min(30, Number(reqBody.days ?? 7))) * 86400;
    // deno-lint-ignore no-explicit-any
    const get = async (path: string): Promise<any> => { const r = await fetch(`https://api.razorpay.com/v1${path}`, { headers: auth, signal: AbortSignal.timeout(15000) }); const j = await r.json().catch(() => ({})); return r.ok ? j : { failed: r.status, why: j?.error?.description }; };
    // deno-lint-ignore no-explicit-any
    const all: any[] = [];
    let failed = null;
    for (let skip = 0; skip < 500; skip += 100) { const j = await get(`/payments?from=${from}&count=100&skip=${skip}`); if (j.failed) { failed = j; break; } all.push(...(j.items ?? [])); if ((j.items ?? []).length < 100) break; }
    const out = [];
    for (const p of all.filter((x) => x.status === 'captured' || x.status === 'authorized' || x.status === 'refunded')) {
      let qr = null;
      if (!p.order_id) { const q = await get(`/payments/qr_codes?payment_id=${p.id}`); qr = q.failed ? q : (q.items ?? []).map((x: Record<string, unknown>) => ({ id: x.id, name: x.name, usage: x.usage, description: x.description })); }
      out.push({ id: p.id, at: p.created_at, rs: p.amount / 100, status: p.status, method: p.method, order: p.order_id, invoice: p.invoice_id, description: p.description, note_keys: Object.keys(p.notes ?? {}), order_type: p.notes?.order_type ?? null, phone4: String(p.contact ?? '').slice(-4), qr });
    }
    return new Response(JSON.stringify({ total: all.length, failed, out }), { headers: { 'Content-Type': 'application/json' } });
  }

  // Read-only: {event:'wa_message', sid} says which of our WhatsApp numbers a Twilio message used, and its delivery status.
  if (reqBody.event === 'wa_message' && /^(SM|MM)[0-9a-f]{32}$/.test(String(reqBody.sid ?? ''))) {
    const ac = E('TWILIO_ACCOUNT_SID');
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${ac}/Messages/${reqBody.sid}.json`, { headers: { Authorization: 'Basic ' + btoa(`${ac}:${E('TWILIO_AUTH_TOKEN')}`) }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    return new Response(JSON.stringify({ wa_message: r.status, from: j.from, to: j.to, direction: j.direction, status: j.status, sent: j.date_sent }), { headers: { 'Content-Type': 'application/json' } });
  }

  let api = await works(id, sec);
  if (api !== 'ok' && api !== 'missing') { await new Promise((r) => setTimeout(r, 15000)); api = await works(id, sec); }
  const names = Object.keys(Deno.env.toObject()).filter((n) => /razor|rzp/i.test(n));
  const shape = names.map((n) => { const v = E(n); return { name: n, length: v.length, spaces: v !== v.trim(), quotes: /^["']|["']$/.test(v), looks_like_key_id: /^\s*rzp_(live|test)_/.test(v) }; });
  // would another saved name work in place of the current one?
  const others: string[] = [];
  if (api.startsWith('rejected')) {
    const ids = names.filter((n) => /^rzp_/.test(E(n).trim())), secs = names.filter((n) => !/^rzp_/.test(E(n).trim()));
    for (const a of ids) for (const b of secs) if ((await works(E(a).trim(), E(b).trim())) === 'ok') others.push(`${a} + ${b}`);
  }
  const day = new Date().toISOString().slice(0, 10);
  const alertOnce = async (key: string, text: string) => {
    const { data: had } = await db.from('webhook_debug').select('id').in('note', ['payment_alert', 'payment_alert_sent']).eq('body->>key', key).limit(1);
    if (!had?.length) await db.from('webhook_debug').insert({ fn: 'payments-health', note: 'payment_alert', body: { key, text } });
  };
  if (api.startsWith('rejected') || api === 'missing') {
    await alertOnce(`keys:${day}`, 'URGENT: Razorpay is rejecting our API keys, so customers cannot pay on the website or app. Please check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Supabase.');
  } else if (api.startsWith('razorpay_error')) {
    const { data: before } = await db.from('webhook_debug').select('id').eq('fn', 'payments-health').eq('note', 'razorpay_down').gte('created_at', new Date(Date.now() - 20 * 60000).toISOString()).limit(1);
    await db.from('webhook_debug').insert({ fn: 'payments-health', note: 'razorpay_down', body: { api } });
    if (before?.length) await alertOnce(`down:${day}`, 'Razorpay itself has had an outage for the last 15 minutes, so some customers may not be able to pay. Our keys are fine and there is nothing for you to change. status.razorpay.com has updates.');
  }
  return new Response(JSON.stringify({ api, key_id: id.trim().slice(0, 14) + '…', shape, webhook_same_as_key_secret: !!wh && wh === sec, webhook_same_as_key_id: !!wh && wh === id, working_pairs: others }), { headers: { 'Content-Type': 'application/json' } });
});
