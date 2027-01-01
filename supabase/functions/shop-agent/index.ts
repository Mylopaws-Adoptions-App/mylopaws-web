/* Mylopaws shopping bot (v20). WhatsApp: Twilio -> logistics-bot -> wa-front -> here (form POST). Instagram: Chatwoot -> here (JSON).
 * Auth: ?key=<app_config.wa_bot_key>. Modules: core, tools, orders, prompt, keys. Older version notes: git history.
 * v20: basket shows the delivery charge; store pickup only from app_config.shop_delivery.pickup_min. */
import { db, RX_CATS, RX_BUCKET, RX_PAGE_WINDOW_MS, swallow, ALLOW_RX, MAX_HISTORY, HUMAN_QUIET_HOURS, DEBUG_RETENTION_DAYS, LINK_VALID_HOURS, DELETE_DATA_RE, GREETING_RE, plain, maskUrl, normChannel, inr, basketTotal, pickupOk, pickupTooSmall, freeDeliveryLine, type AppConfig, cfg, ev, logChat, twilioMedia, sendWAContent, sendWAButtons, sendPayCard, waAlertTeam, say, toggleStatus, type Session, loadSession, saveSession, cwQueue, cwDrain, cwActive, cwSend, cwSetStatus, botSaid } from './core.ts';
import { toolSearchProducts, toolShowProducts, toolAddToBasket, basketBlock, collectNums, verifyReply, scrubReply, suggestAddons, toolCheckoutOptions, toolChooseFulfilment, toolViewBasket, toolRemoveFromBasket, toolSavePhone, toolSaveAddress, toolCreatePaymentLink } from './tools.ts';
import { toolOrderStatus, toolCancelOrder, toolHandToHuman, toolRecordConsent, notifyOrder } from './orders.ts';
import { TOOLS, SYSTEM_PROMPT, channelNote, deliveryNote, playbookNote } from './prompt.ts';
import { aiAuth } from './keys.ts';

// ── agent loop ────────────────────────────────────────────────────
async function runAgent(s: Session, userMessage: string): Promise<string> {
  const c = await cfg();
  const ai = aiAuth();

  if (!ai) {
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
          Authorization: ai,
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
            result = await toolViewBasket(s);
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
            result = await toolChooseFulfilment(s, args as { mode: string });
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
    if ((mutated || (toolsUsed.has('view_basket') && s.basket.length)) && !checkoutish) reply = `${reply}${reply ? '\n\n' : ''}${basketBlock(s, c)}`;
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
      ? `\n🚚 Free delivery on orders above ${inr(c.delivery.free_min)}${c.delivery.pickup_enabled ? `, or free pickup from our HSR Layout store${c.delivery.pickup_min ? ` from ${inr(c.delivery.pickup_min)}` : ''}` : ''}.`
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
      ? `I couldn't find a good match to add right now. ${pickupOk(c.delivery, sub) ? `You can collect it free from our HSR Layout store, or pay ${inr(c.delivery.fee)} for delivery. Which works?` : `We can deliver it for ${inr(c.delivery.fee)}. Shall we go ahead?`}`
      : '🎉 Your basket already has free delivery. Tap Checkout when you are ready.';
    await reply(t); botSaid(s, t); return;
  }
  const r = await toolShowProducts(s, { handles: sug.map((x) => x.handle) });
  const t = `These go well with your basket. Tap "Add to basket" on anything you'd like: once you cross ${inr(c.delivery.free_min)}, delivery is FREE 🎉\n\nNot needed? Just type ${pickupOk(c.delivery, sub) ? '"pickup" or ' : ''}"deliver".`;
  if ((r as { shown?: string[] }).shown?.length) { await reply(t); botSaid(s, t); }
  else {
    const t2 = `You could add: ${sug.map((x) => `${x.title} (${inr(x.price)})`).join(', ')}. Tell me which, or type ${pickupOk(c.delivery, sub) ? '"pickup" or ' : ''}"deliver".`;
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
        if (mode === 'pickup' && !pickupOk(c.delivery, basketTotal(s))) { // an old button, or the basket shrank
          s.history.push({ role: 'user', content: '[Customer tapped: Free store pickup]' });
          s.draft = { ...s.draft, fulfilment: null };
          await reply(c.delivery.pickup_enabled ? `${pickupTooSmall(c.delivery)}.` : 'Store pickup is not available right now.');
          await toolCheckoutOptions(s);
          await saveSession(s);
          return;
        }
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
