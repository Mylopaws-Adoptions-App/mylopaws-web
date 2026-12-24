import { createClient } from 'jsr:@supabase/supabase-js@2';

/*  payments-health: are our Razorpay keys working? Internal only (x-alert-secret). Runs on cron.
 *  Never returns or logs a secret value: only names, lengths, shape checks and Razorpay's answer. The key id is public
 *  (every checkout page shows it). If Razorpay rejects the keys, queues one WhatsApp alert a day for Kush.
 */
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const E = (n: string) => Deno.env.get(n) ?? '';

async function works(id: string, sec: string): Promise<string> {
  if (!id || !sec) return 'missing';
  try {
    const r = await fetch('https://api.razorpay.com/v1/orders?count=1', { headers: { Authorization: 'Basic ' + btoa(`${id}:${sec}`) }, signal: AbortSignal.timeout(15000) });
    await r.body?.cancel();
    return r.ok ? 'ok' : `rejected (${r.status})`;
  } catch { return 'no answer'; }
}

Deno.serve(async (req) => {
  const { data: s } = await db.from('app_config').select('value').eq('key', 'ops_alert_secret').maybeSingle();
  if (!s?.value || req.headers.get('x-alert-secret') !== String(s.value)) return new Response('unauthorized', { status: 401 });
  const id = E('RAZORPAY_KEY_ID'), sec = E('RAZORPAY_KEY_SECRET'), wh = E('RAZORPAY_WEBHOOK_SECRET');
  const api = await works(id, sec);
  const names = Object.keys(Deno.env.toObject()).filter((n) => /razor|rzp/i.test(n));
  const shape = names.map((n) => { const v = E(n); return { name: n, length: v.length, spaces: v !== v.trim(), quotes: /^["']|["']$/.test(v), looks_like_key_id: /^\s*rzp_(live|test)_/.test(v) }; });
  // would another saved name work in place of the current one?
  const others: string[] = [];
  if (!api.startsWith('ok')) {
    const ids = names.filter((n) => /^rzp_/.test(E(n).trim())), secs = names.filter((n) => !/^rzp_/.test(E(n).trim()));
    for (const a of ids) for (const b of secs) if ((await works(E(a).trim(), E(b).trim())) === 'ok') others.push(`${a} + ${b}`);
  }
  if (api.startsWith('rejected') || api === 'missing') {
    const key = `keys:${new Date().toISOString().slice(0, 10)}`;
    const { data: had } = await db.from('webhook_debug').select('id').in('note', ['payment_alert', 'payment_alert_sent']).eq('body->>key', key).limit(1);
    if (!had?.length) await db.from('webhook_debug').insert({ fn: 'payments-health', note: 'payment_alert', body: { key, text: 'URGENT: Razorpay is rejecting our API keys, so customers cannot pay on the website or app. Please check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Supabase.' } });
  }
  return new Response(JSON.stringify({ api, key_id: id.trim().slice(0, 14) + '…', shape, webhook_same_as_key_secret: !!wh && wh === sec, webhook_same_as_key_id: !!wh && wh === id, working_pairs: others }), { headers: { 'Content-Type': 'application/json' } });
});
