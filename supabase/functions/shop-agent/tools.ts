// Shopping bot tools: search, product cards, basket, add-ons, checkout, payment link.
import { db, RX_CATS, swallow, ALLOW_RX, PRICE_FRESH_DAYS, LINK_VALID_HOURS, MAX_CARDS, normChannel, inr, imgFile, nextRunDate, runLabel, basketTotal, pickupOk, pickupTooSmall, freeDeliveryLine, storeText, type AppConfig, cfg, ev, sendWA, sendWAContent, ensureButtons, say, type Session, cwQueue, cwSend, botSaid } from './core.ts';
import { razorpayAuth } from './keys.ts';

// ── tool implementations ──────────────────────────────────────────

export async function toolSearchProducts(args: { query: string; category?: string; limit?: number }) {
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
export async function toolShowProducts(s: Session, args: { handles: string[] }) {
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

export async function toolAddToBasket(s: Session, args: { handle: string; qty?: number; mode?: 'set' | 'add_if_absent'; title?: string; price?: number }) {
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
export function basketBlock(s: Session, c: AppConfig): string {
  if (!s.basket.length) return '🧺 Your basket is empty.';
  const lines = s.basket.map((b) => `• ${b.title} × ${b.qty} — ${inr(b.price * b.qty)}`);
  const total = basketTotal(s);
  const fl = freeDeliveryLine(c, total);
  return ['🧺 Your basket', ...lines, `Items total: ${inr(total)}`, fl].filter(Boolean).join('\n');
}

// ── reply verification: every figure the customer sees must be a verified fact ──
export function collectNums(o: unknown, out: Set<number>) {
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
  if (d.pickup_min) { a.add(Math.round(d.pickup_min)); if (sub < d.pickup_min) a.add(Math.round(d.pickup_min - sub)); }
  for (const m of userMsg.matchAll(/\d[\d,]*/g)) a.add(Number(m[0].replace(/,/g, '')));
  return a;
}
const AMT_RE = /(?:₹|\brs\.?\s*|\binr\s*)\s*([\d][\d,]*(?:\.\d+)?)/gi;
export function verifyReply(s: Session, c: AppConfig, reply: string, turn: Set<number>, userMsg: string, mutated: boolean): string[] {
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
export function scrubReply(reply: string, bad: string[]): string {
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

export async function suggestAddons(s: Session, gap: number): Promise<{ handle: string; title: string; price: number; why: string }[]> {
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
export async function toolCheckoutOptions(s: Session) {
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
    total_if_delivered: sub + (gap > 0 ? d.fee : 0),
    pickup: pickupOk(d, sub) ? { where: st.name, address: st.address, map: st.map, cost: 0, hours: d.pickup_hours || null } : null,
    ...(d.pickup_enabled && !pickupOk(d, sub) ? { pickup_not_available: `${pickupTooSmall(d)}. This basket is ${inr(d.pickup_min - sub)} short. Do not offer pickup for it.` } : {}),
    addon_suggestions: suggestions,
  };
  if (s.chatwoot_account_id === 0) {
    const pickup = pickupOk(d, sub);
    let text: string;
    let sid = '';
    if (gap > 0) {
      text = `Your basket: ${inr(sub)}\n🚚 You're just ${inr(gap)} away from FREE delivery.\n\n` +
        (suggestions.length ? `• Add something your pet will need anyway and delivery is free\n` : '') +
        (pickup ? `• Or collect it free from our HSR Layout store\n` : '') +
        `• ${suggestions.length || pickup ? 'Or get' : 'Get'} it delivered ${runLabel(run)} (${d.window}) for ${inr(d.fee)}: ${inr(sub + d.fee)} in all` +
        (d.pickup_enabled && !pickup ? `\n\nFree pickup from our HSR Layout store is for orders of ${inr(d.pickup_min)} or more.` : '');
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
      ? 'In one short message: their subtotal, that the delivery fee and total_if_delivered, that they are only the gap away from free delivery, up to 2 of the addon_suggestions with prices (only if they genuinely fit), and free store pickup only if pickup is not null. Ask which they prefer. Ask once; respect their choice.'
      : 'In one short line: delivery is free; ask whether to deliver (give next_delivery) or, only if pickup is not null, whether they prefer free store pickup.';
  }
  return result;
}

export async function toolChooseFulfilment(s: Session, args: { mode: string }) {
  const mode = String(args.mode ?? '').toLowerCase().includes('pick') ? 'pickup' : 'delivery';
  const d = (await cfg()).delivery;
  if (mode === 'pickup' && !pickupOk(d, basketTotal(s))) {
    return { error: d.pickup_enabled ? `${pickupTooSmall(d)}. Tell the customer they can add ${inr(d.pickup_min - basketTotal(s))} more, or have it delivered for ${inr(d.fee)} (${inr(basketTotal(s) + d.fee)} in all). Ask which they prefer.` : 'Store pickup is not available. Offer delivery.' };
  }
  s.draft = { ...s.draft, fulfilment: mode };
  swallow(ev(s, 'fulfilment', { choice: mode, via: 'text' }));
  return {
    saved: true, fulfilment: mode,
    instruction: mode === 'pickup'
      ? 'No delivery address is needed. Go straight to the read-back (items, total, "Store pickup, free", phone), then "Reply YES to get your payment link".'
      : 'Ask for the delivery address with pincode if you do not have it, then do the read-back including the delivery fee (if any) and the delivery day.',
  };
}

export async function toolViewBasket(s: Session) {
  if (s.basket.length === 0) return { message: 'Basket is empty.' };
  const d = (await cfg()).delivery;
  const total = basketTotal(s);
  const fee = d.free_min && d.fee && total < d.free_min ? d.fee : 0;
  return {
    items: s.basket, items_total: total, delivery_fee: fee, total_if_delivered: total + fee,
    store_pickup: pickupOk(d, total) ? 'free' : `not available: ${pickupTooSmall(d)}`,
    instruction: 'The basket summary with the delivery charge is attached under your reply automatically. Do not repeat the items or totals; add one short line at most.',
  };
}

export function toolRemoveFromBasket(s: Session, args: { handle: string }) {
  s.basket = s.basket.filter((b) => b.handle !== args.handle);
  s.draft = { ...s.draft, confirmed_total: null };
  return { basket: s.basket, total: s.basket.reduce((t, b) => t + b.price * b.qty, 0) };
}

export function toolSavePhone(s: Session, args: { phone: string }) {
  s.phone = args.phone.replace(/\D/g, '').replace(/^0+/, '');
  if (!s.phone.startsWith('91') && s.phone.length === 10) s.phone = '91' + s.phone;
  return { saved: true, phone: s.phone };
}

export function toolSaveAddress(s: Session, args: { address: string; city?: string; pincode?: string }) {
  s.draft = { ...s.draft, address: args.address, city: args.city ?? '', pincode: args.pincode ?? '' };
  return { saved: true };
}

export async function toolCreatePaymentLink(s: Session, args: { confirmed?: boolean }) {
  const c = await cfg();
  const payAuth = razorpayAuth(c);
  if (!payAuth) {
    return { error: 'Payment not configured. Hand the customer to a human.' };
  }
  if (!args.confirmed) {
    return { error: 'Customer has not confirmed. Read back items, total, address and phone, ask them to reply YES, then call again with confirmed=true.' };
  }
  const ful = String(s.draft?.fulfilment ?? '');
  if (ful !== 'pickup' && ful !== 'delivery') {
    return { error: 'Delivery or store pickup has not been chosen yet. Call checkout_options first and let the customer choose.' };
  }
  if (ful === 'pickup' && !pickupOk(c.delivery, basketTotal(s))) {
    s.draft = { ...s.draft, fulfilment: null };
    return { error: `${pickupTooSmall(c.delivery)}. No payment link was made. Call checkout_options and let the customer choose again.` };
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
  if (ful === 'pickup' && !pickupOk(dconf, subtotal)) {
    s.draft = { ...s.draft, fulfilment: null };
    return { error: `${pickupTooSmall(dconf)}. No payment link was made. Call checkout_options and let the customer choose again.` };
  }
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
      Authorization: payAuth,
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
