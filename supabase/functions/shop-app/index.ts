/*  shop-app: backend for the Mylopaws Shop app (www.mylopaws.app).
 *  One brain with the WhatsApp/Instagram shop-agent: same model (app_config.shop_agent_model), same sales
 *  playbook (bot_playbook), same prices (shop_products), same delivery rules (app_config.shop_delivery),
 *  same prescription rule (rx_required -> upload before paying), same order table (shop_orders).
 *
 *  Actions (POST JSON { action, ... }):
 *    config      public   delivery rules + next delivery run
 *    chat        public   "Ask Mylo" agent turn. Cart lives in the app; the agent returns cart_ops + UI cards.
 *    checkout    login    creates shop_orders row + Razorpay order (prices recomputed here)
 *    verify      public   Razorpay signature check -> paid (webhook remains the source of truth)
 *    rx_upload   login    stores a prescription (photo/PDF) in the private 'prescriptions' bucket
 *    orders      login    the customer's orders (matched on phone)
 *    cancel      login    cancel before packing; paid orders are auto-refunded when app_config.auto_refund_on_cancel
 *    search_answer public  Mylo's short answer + top picks for a search-bar query
 *    ops_list / ops_rx / ops_command   staff only: all shop orders, prescription links, status updates (via logistics-bot)
 *    ops_label / ops_weight            staff only: Delhivery label PDF link, parcel weight before packing
 *    ops_products / ops_offline_order / ops_mark_paid   admins: counter & phone sales (channel 'offline')
 *    ops_books_weeks / _week / _sku / _lock / _unlock    admins: weekly Shy Zoho Books summary (one invoice to "Mylopaws")
 *  verify_jwt is OFF; the user's Supabase JWT is checked here for login actions.
 *  Abuse limits: public.rl_hit per client IP + global daily ceilings on the AI actions (see LIMITS / GLOBAL).
 *  Env: OPENROUTER_API_KEY, RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET (shared with the other shop functions).
 */
import { db, RX_BUCKET, UUID, HANDLE, STORE, cors, r2, inr, last10, swallow, clientIp, allowed, userFrom, cfg, nextRunDate, runLabel, type Row, unitPrice, productsByHandle, cleanCart, priceCart, staffFrom, OPS_COLS, myOrders, safeEq } from './core.ts';
import { runChat, searchAnswer } from './mylo.ts';
import { internalHeaders, razorpayHmac, rzAuth } from './keys.ts';

// ── handler ──────────────────────────────────────────────────────
Deno.serve(async (req) => {
  const h = cors(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  const json = (d: unknown, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  try {
    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? '');
    if (!(await allowed(action, clientIp(req)))) return json({ error: 'Too many requests. Please wait a few minutes and try again.', code: 'rate_limited' }, 429);
    const c = await cfg();
    const user = await userFrom(req);
    const needUser = () => (user && /^\d{10}$/.test(user.phone) ? null : json({ error: 'Please sign in with your phone number', code: 'signin' }, 401));

    if (action === 'config') {
      const run = nextRunDate(c.delivery);
      return json({ delivery: c.delivery, next_run: run, next_run_label: runLabel(run), store: STORE, support_whatsapp: c.support });
    }

    if (action === 'chat') {
      const r = await runChat(body, user, c);
      return json(r.data, r.status);
    }

    if (action === 'quote') {
      const priced = await priceCart(cleanCart(body.items), c);
      return json(priced);
    }

    if (action === 'search_answer') {
      const r = await searchAnswer(body, c);
      return json(r.data, r.status);
    }

    // ── Admin-only: offline (counter / phone) orders and the weekly Shy Books summary ──
    if (action.startsWith('ops_offline') || action === 'ops_products' || action === 'ops_mark_paid' || action.startsWith('ops_books')) {
      const st = await staffFrom(user);
      if (!st || st.role !== 'admin') return json({ error: 'Admins only' }, 403);
      const PAY_MODES = ['cash', 'upi', 'card', 'bank', 'other'];

      if (action === 'ops_products') {
        const q = String(body.q ?? '').replace(/[%_,()]/g, ' ').trim().slice(0, 60);
        let qb = db.from('shop_products').select('id, handle, title, category, price, mylopaws_price, rx_required, is_digital, in_stock, pack_size, books_sku')
          .eq('available', true).order('title').limit(25);
        for (const w of q.split(/\s+/).filter((x) => x.length > 1).slice(0, 4)) qb = qb.ilike('title', `%${w}%`);
        const { data, error } = await qb;
        if (error) throw error;
        return json({ products: (data ?? []).map((p: Row) => ({ handle: p.handle, title: p.title, category: p.category, price: unitPrice(p), mrp: Number(p.price),
          rx: !!p.rx_required, digital: !!p.is_digital, in_stock: p.in_stock !== false, pack_size: p.pack_size ?? null, books_sku: p.books_sku ?? null })) });
      }

      if (action === 'ops_offline_order') {
        const name = String(body.name ?? '').trim().slice(0, 100);
        const phone = last10(body.phone);
        const email = String(body.email ?? '').trim().slice(0, 120);
        if (name.length < 2) return json({ error: 'Enter the customer name' }, 400);
        if (!/^[6-9]\d{9}$/.test(phone)) return json({ error: 'Enter a valid 10-digit mobile number' }, 400);
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: 'Email looks wrong' }, 400);
        const mode = ['handover', 'pickup', 'delivery'].includes(body.fulfilment) ? String(body.fulfilment) : '';
        if (!mode) return json({ error: 'Choose how the customer gets the order' }, 400);
        const paid = body.paid === true;
        const payMode = paid ? String(body.pay_mode ?? '') : '';
        if (paid && !PAY_MODES.includes(payMode)) return json({ error: 'Choose how the customer paid' }, 400);
        const raw = Array.isArray(body.items) ? body.items.slice(0, 40) : [];
        const qtyOf = new Map<string, { qty: number; price: number | null }>();
        for (const it of raw) {
          const hnd = String(it?.handle ?? ''); const q = Math.floor(Number(it?.qty));
          const pr = it?.price === null || it?.price === undefined || it?.price === '' ? null : Number(it.price);
          if (!HANDLE.test(hnd) || !(q >= 1 && q <= 200)) return json({ error: 'Check the item quantities' }, 400);
          if (pr !== null && !(pr >= 0 && pr <= 200000)) return json({ error: 'Check the item prices' }, 400);
          qtyOf.set(hnd, { qty: q, price: pr });
        }
        if (!qtyOf.size) return json({ error: 'Add at least one product' }, 400);
        const map = await productsByHandle([...qtyOf.keys()]);
        const items: Row[] = [];
        let needsRx = false;
        for (const [hnd, v] of qtyOf) {
          const p = map.get(hnd);
          if (!p) return json({ error: `Product not found: ${hnd}` }, 400);
          const unit = r2(v.price ?? unitPrice(p));
          needsRx = needsRx || !!p.rx_required;
          items.push({ id: p.id, handle: p.handle, title: p.title, qty: v.qty, price: unit, unit_price: unit, mrp: Number(p.price), line_total: r2(unit * v.qty), rx: !!p.rx_required });
        }
        if (needsRx && body.rx_checked !== true) return json({ error: 'This order has a prescription medicine. Tick "Prescription checked" after seeing the vet prescription.', code: 'rx_required' }, 400);
        const subtotal = r2(items.reduce((t, l) => t + l.line_total, 0));
        const fee = mode === 'delivery' ? r2(Math.max(0, Math.min(5000, Number(body.delivery_fee ?? 0) || 0))) : 0;
        const total = r2(subtotal + fee);
        let address: Row | null = null; let pincode: string | null = null;
        if (mode === 'delivery') {
          const a = body.address ?? {};
          const line1 = String(a.line1 ?? '').trim().slice(0, 300);
          pincode = String(a.pincode ?? '').replace(/\D/g, '');
          if (line1.length < 8) return json({ error: 'Enter the full delivery address' }, 400);
          if (!/^5[6]\d{4}$/.test(pincode)) return json({ error: 'Enter a Bangalore pincode (56xxxx)' }, 400);
          address = { mode: 'delivery', address: line1, landmark: String(a.landmark ?? '').trim().slice(0, 120), city: 'Bengaluru', pincode };
        } else {
          address = { mode: 'pickup', address: mode === 'handover' ? `HANDED OVER AT STORE: ${STORE.name}` : `STORE PICKUP: ${STORE.name}` };
        }
        const now = new Date().toISOString();
        const handed = mode === 'handover';
        const { data: order, error } = await db.from('shop_orders').insert({
          customer_name: name, customer_phone: phone, customer_email: email || null,
          items, subtotal, delivery_fee: fee, total,
          fulfilment: mode === 'delivery' ? 'delivery' : 'pickup',
          promised_date: mode === 'delivery' ? nextRunDate(c.delivery) : null,
          status: paid ? (handed ? 'completed' : 'confirmed') : 'awaiting_payment',
          payment_status: paid ? 'paid' : 'pending', paid_at: paid ? now : null,
          delivery_status: handed ? 'delivered' : 'processing', delivered_at: handed ? now : null,
          // handed over at the counter: nothing for logistics to do, so no logistics/ops alerts
          logistics_alerted_at: handed ? now : null, logistics_acked_at: handed ? now : null, sms_alerted_at: handed ? now : null,
          channel: 'offline', contact_id: `offline:${phone}`,
          courier: mode === 'delivery' && body.courier === 'rapido' ? 'rapido' : null,
          rx_status: needsRx ? 'verified' : 'not_needed',
          shipping_address: address, pincode,
          notes: JSON.stringify({ source: 'ops-offline', by: st.name, pay_mode: payMode || null, note: String(body.note ?? '').slice(0, 300) || null }),
        }).select('id, order_number, total').single();
        if (error || !order) throw error ?? new Error('order insert failed');
        await swallow(db.from('shop_events').insert({ contact_id: `offline:${phone}`, channel: 'offline', event: 'offline_order', detail: { order_number: order.order_number, total, by: st.name, paid, mode } }));
        return json({ ok: true, order_number: order.order_number, id: order.id, total: order.total });
      }

      if (action === 'ops_mark_paid') {
        const id = String(body.order_id ?? '');
        const payMode = String(body.pay_mode ?? '');
        if (!UUID.test(id) || !PAY_MODES.includes(payMode)) return json({ error: 'Choose how the customer paid' }, 400);
        const { data: o } = await db.from('shop_orders').select('channel, payment_status, notes, delivery_status').eq('id', id).maybeSingle();
        if (!o) return json({ error: 'Order not found' }, 404);
        if (o.channel !== 'offline') return json({ error: 'Only offline orders can be marked paid here. Online orders are paid through Razorpay.' }, 400);
        if (o.payment_status === 'paid') return json({ ok: true });
        let notes: Row = {}; try { notes = JSON.parse(o.notes || '{}'); } catch { /* keep */ }
        const now = new Date().toISOString();
        await db.from('shop_orders').update({ payment_status: 'paid', paid_at: now, updated_at: now,
          status: o.delivery_status === 'delivered' ? 'completed' : 'confirmed',
          notes: JSON.stringify({ ...notes, pay_mode: payMode, marked_paid_by: st.name }) }).eq('id', id).neq('payment_status', 'paid');
        return json({ ok: true });
      }

      const WEEK = /^\d{4}-\d{2}-\d{2}$/;
      const isMonday = (d: string) => WEEK.test(d) && new Date(d + 'T00:00:00Z').getUTCDay() === 1;
      if (action === 'ops_books_weeks') {
        const { data, error } = await db.rpc('books_weeks_overview', { p_weeks: Math.max(1, Math.min(52, Number(body.weeks ?? 12))) });
        if (error) throw error;
        return json({ weeks: data ?? [] });
      }
      if (action === 'ops_books_week') {
        const w = String(body.week_start ?? '');
        if (!isMonday(w)) return json({ error: 'Pick a week (Monday)' }, 400);
        const { data, error } = await db.rpc('books_week_summary', { p_week: w });
        if (error) throw error;
        return json(data);
      }
      if (action === 'ops_books_sku') {
        const hnd = String(body.handle ?? '');
        const sku = String(body.sku ?? '').trim().slice(0, 80);
        const nm = String(body.item_name ?? '').trim().slice(0, 200);
        if (!HANDLE.test(hnd)) return json({ error: 'bad product' }, 400);
        const { data, error } = await db.from('shop_products').update({ books_sku: sku || null, books_item_name: nm || null }).eq('handle', hnd).select('handle');
        if (error) throw error;
        if (!data?.length) return json({ error: 'Product not found' }, 404);
        return json({ ok: true });
      }
      if (action === 'ops_books_lock') {
        const w = String(body.week_start ?? '');
        const ref = String(body.books_ref ?? '').trim().slice(0, 60);
        if (!isMonday(w)) return json({ error: 'Pick a week (Monday)' }, 400);
        if (ref.length < 2) return json({ error: 'Enter the Shy Books invoice number' }, 400);
        const { data: sum, error } = await db.rpc('books_week_summary', { p_week: w });
        if (error) throw error;
        if (!(sum?.orders ?? []).length) return json({ error: 'No paid orders in this week' }, 400);
        const ids = (sum.orders as Row[]).map((o) => o.id);
        const { error: e2 } = await db.from('books_weeks').upsert({ week_start: w, books_ref: ref, invoiced_at: new Date().toISOString(), invoiced_by: st.name,
          order_ids: ids, total: sum.orders_total, lines: sum.lines }, { onConflict: 'week_start' });
        if (e2) throw e2;
        return json({ ok: true });
      }
      if (action === 'ops_books_unlock') {
        const w = String(body.week_start ?? '');
        if (!isMonday(w)) return json({ error: 'Pick a week (Monday)' }, 400);
        await db.from('books_weeks').delete().eq('week_start', w);
        return json({ ok: true });
      }
      return json({ error: 'unknown action' }, 400);
    }

    if (action === 'ops_list' || action === 'ops_command' || action === 'ops_rx' || action === 'ops_label' || action === 'ops_weight') {
      const st = await staffFrom(user);
      if (!st) return json({ error: 'Staff only' }, 403);
      if (action === 'ops_list') {
        const days = Math.max(1, Math.min(90, Number(body.days ?? 30)));
        const { data, error } = await db.from('shop_orders').select(OPS_COLS)
          .gte('created_at', new Date(Date.now() - days * 86400000).toISOString())
          .neq('status', 'test').order('created_at', { ascending: false }).limit(300);
        if (error) throw error;
        const dsv = ((await db.from('app_config').select('value').eq('key', 'delhivery_settings').maybeSingle()).data?.value ?? {}) as Record<string, unknown>;
        return json({ orders: data ?? [], me: st.name, courier: { on: dsv.courier_for === 'all_delivery', live: dsv.mode === 'live', default_weight_g: Number(dsv.default_weight_g ?? 500) } });
      }
      if (action === 'ops_weight') {
        const id = String(body.order_id ?? '');
        const g = Math.round(Number(body.weight_g));
        if (!UUID.test(id) || !(g >= 50 && g <= 30000)) return json({ error: 'Weight must be between 50 g and 30 kg' }, 400);
        const { data: o } = await db.from('shop_orders').select('awb').eq('id', id).maybeSingle();
        if (!o) return json({ error: 'bad order' }, 400);
        if (o.awb) return json({ error: 'Already booked with Delhivery. Change the weight in the Delhivery One app.' }, 409);
        await db.from('shop_orders').update({ weight_g: g }).eq('id', id);
        return json({ ok: true, weight_g: g });
      }
      if (action === 'ops_label') {
        const id = String(body.order_id ?? '');
        if (!UUID.test(id)) return json({ error: 'bad order' }, 400);
        const { data: o } = await db.from('shop_orders').select('awb, label_path').eq('id', id).maybeSingle();
        if (!o?.awb) return json({ error: 'No Delhivery shipment yet. Mark it packed first.' }, 400);
        let path = o.label_path as string | null;
        if (!path) {
          const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/delhivery`, {
            method: 'POST', signal: AbortSignal.timeout(45000),
            headers: await internalHeaders(db),
            body: JSON.stringify({ event: 'label', order_id: id }),
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok || !j.path) return json({ error: `Couldn't get the label (${j.error ?? r.status}). Print it from the Delhivery One app: AWB ${o.awb}.` }, 502);
          path = j.path;
        }
        const { data: s3 } = await db.storage.from('labels').createSignedUrl(path!, 3600);
        if (!s3?.signedUrl) return json({ error: 'Label link failed' }, 502);
        return json({ url: s3.signedUrl, awb: o.awb });
      }
      if (action === 'ops_rx') {
        const id = String(body.order_id ?? '');
        if (!UUID.test(id)) return json({ error: 'bad order' }, 400);
        const { data: o } = await db.from('shop_orders').select('prescription_id').eq('id', id).maybeSingle();
        if (!o?.prescription_id) return json({ files: [] });
        const { data: rx } = await db.from('shop_prescriptions').select('files, status, note').eq('id', o.prescription_id).maybeSingle();
        const files: { url: string; type: string }[] = [];
        for (const f of ((rx?.files ?? []) as { path: string; type?: string }[]).slice(0, 6)) {
          const { data: s2 } = await db.storage.from(RX_BUCKET).createSignedUrl(f.path, 3600);
          if (s2?.signedUrl) files.push({ url: s2.signedUrl, type: f.type ?? '' });
        }
        return json({ files, status: rx?.status ?? null, note: rx?.note ?? null });
      }
      // ops_command: same commands the logistics team sends on WhatsApp, run by the logistics bot (customer gets told)
      const num = Math.floor(Number(body.order_number));
      const cmd = String(body.command ?? '').trim().toLowerCase();
      const ok = /^(ok|packed|label|out|delivered|rapido|delhivery|rx ok|rx bad( .{0,200})?|eta [a-z0-9\/\- ]{1,20}|shipped( \S{1,300})?|issue .{1,300}|cancel( .{0,300})?)$/.test(cmd);
      if (!(num > 0) || !ok) return json({ error: 'bad command' }, 400);
      const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/logistics-bot`, {
        method: 'POST', signal: AbortSignal.timeout(90000),
        headers: await internalHeaders(db),
        body: JSON.stringify({ event: 'ops_command', actor: st.name, body: `${num} ${String(body.command ?? '').trim()}` }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return json({ error: j.error ?? 'Update failed' }, 502);
      return json({ reply: j.reply ?? 'Done' });
    }

    if (action === 'rx_upload') {
      const bad = needUser(); if (bad) return bad;
      const mime = String(body.mime ?? '');
      if (!/^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/.test(mime)) return json({ error: 'Please upload a photo or PDF' }, 400);
      const b64 = String(body.file_b64 ?? '');
      let bytes: Uint8Array;
      try { bytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)); } catch { return json({ error: 'Could not read the file' }, 400); }
      if (!bytes.length || bytes.length > 8 * 1024 * 1024) return json({ error: 'File must be under 8 MB' }, 400);
      const ext = mime === 'application/pdf' ? 'pdf' : mime.split('/')[1];
      const path = `app/${user!.phone}/${Date.now()}.${ext}`;
      const up = await db.storage.from(RX_BUCKET).upload(path, bytes, { contentType: mime });
      if (up.error) { console.error(up.error); return json({ error: 'Upload failed, please try again' }, 500); }
      const items = Array.isArray(body.items) ? body.items.map(String).slice(0, 20) : [];
      const { data: rx, error } = await db.from('shop_prescriptions').insert({
        contact_id: `app:${user!.id}`, phone: user!.phone, customer_name: String(body.name ?? '').slice(0, 100) || null,
        items, files: [{ path, type: mime }], status: 'received',
      }).select('id').single();
      if (error) throw error;
      return json({ rx_id: rx.id });
    }

    if (action === 'checkout') {
      const bad = needUser(); if (bad) return bad;
      const name = String(body.name ?? '').trim().slice(0, 100);
      if (name.length < 2) return json({ error: 'Please enter your name' }, 400);
      const ful = body.fulfilment === 'pickup' && c.delivery.pickup_enabled ? 'pickup' : 'delivery';
      const a = body.address ?? {};
      const line1 = String(a.line1 ?? '').trim().slice(0, 300);
      const landmark = String(a.landmark ?? '').trim().slice(0, 120);
      const pincode = String(a.pincode ?? '').replace(/\D/g, '');
      if (ful === 'delivery') {
        if (line1.length < 8) return json({ error: 'Please enter your full delivery address' }, 400);
        if (!/^5[6]\d{4}$/.test(pincode)) return json({ error: 'We deliver within Bangalore only. Please check the pincode.' }, 400);
      }
      const cart = cleanCart(body.items);
      if (!cart.length) return json({ error: 'Your cart is empty' }, 400);
      const priced = await priceCart(cart, c);
      if (priced.lines.length !== cart.length) return json({ error: 'Some items are no longer available. Please review your cart.', code: 'changed' }, 409);
      if (ful === 'pickup' && priced.subtotal < c.delivery.pickup_min) return json({ error: `Store pickup is for orders of ${inr(c.delivery.pickup_min)} or more. Please choose home delivery, or add a little more.`, code: 'pickup_min' }, 400);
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
        if (!rx || last10(rx.phone) !== user!.phone || rx.order_id) return json({ error: 'Please upload your vet prescription again', code: 'rx_required' }, 400);
      }
      const fee = ful === 'delivery' ? priced.delivery_fee : 0;
      const total = r2(priced.subtotal + fee);
      const run = ful === 'delivery' ? nextRunDate(c.delivery) : null;
      const items = priced.lines.map((l) => ({ id: l.id, handle: l.handle, title: l.title, qty: l.qty, price: l.price, unit_price: l.price, mrp: l.mrp, line_total: l.line_total, rx: l.rx }));

      await swallow(db.from('customers').update({ name }).eq('id', user!.id).is('name', null));
      const { data: order, error: oe } = await db.from('shop_orders').insert({
        customer_name: name, customer_phone: user!.phone, customer_email: null,
        items, subtotal: priced.subtotal, total, delivery_fee: fee, fulfilment: ful, promised_date: run,
        status: 'awaiting_payment', payment_status: 'pending', channel: 'app', contact_id: `app:${user!.id}`,
        prescription_id: rxId, rx_status: rxId ? 'received' : 'not_needed',
        shipping_address: ful === 'pickup' ? { mode: 'pickup', address: `STORE PICKUP: ${STORE.name}` } : { mode: 'delivery', address: line1, landmark, city: 'Bengaluru', pincode },
        pincode: ful === 'pickup' ? null : pincode,
        notes: JSON.stringify({ source: 'shop-app', user_id: user!.id }),
      }).select('id, order_number').single();
      if (oe || !order) throw oe ?? new Error('order insert failed');
      if (rxId) await swallow(db.from('shop_prescriptions').update({ order_id: order.id, order_number: order.order_number, customer_name: name }).eq('id', rxId));

      const rzRes = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', Authorization: rzAuth() },
        body: JSON.stringify({ amount: Math.round(total * 100), currency: 'INR', receipt: `shop_${order.order_number}`, notes: { order_type: 'shop', shop_order_id: order.id, order_number: String(order.order_number), channel: 'app' } }),
      });
      const rz = await rzRes.json().catch(() => ({}));
      if (!rzRes.ok || !rz.id) {
        console.error('razorpay', rz);
        await db.from('shop_orders').update({ status: 'cancelled', payment_status: 'failed', updated_at: new Date().toISOString() }).eq('id', order.id);
        return json({ error: 'Payment gateway is unavailable. Please try again in a minute.' }, 502);
      }
      await db.from('shop_orders').update({ razorpay_order_id: rz.id, updated_at: new Date().toISOString() }).eq('id', order.id);
      await swallow(db.from('shop_events').insert({ contact_id: `app:${user!.id}`, channel: 'app', event: 'checkout', detail: { order_number: order.order_number, total, fulfilment: ful } }));
      return json({
        order_id: order.id, order_number: order.order_number, razorpay_order_id: rz.id, key_id: Deno.env.get('RAZORPAY_KEY_ID'),
        amount: total, amount_paise: Math.round(total * 100), subtotal: priced.subtotal, delivery_fee: fee,
        promised_date: run, promised_label: run ? runLabel(run) : null, prefill: { name, contact: '+91' + user!.phone },
      });
    }

    if (action === 'verify') {
      const oid = String(body.razorpay_order_id ?? ''), pid = String(body.razorpay_payment_id ?? ''), sig = String(body.razorpay_signature ?? '');
      if (!oid || !pid || !sig) return json({ error: 'missing fields' }, 400);
      const expected = await razorpayHmac(`${oid}|${pid}`);
      if (!safeEq(expected, sig)) return json({ error: 'Payment could not be verified' }, 400);
      const { data: o } = await db.from('shop_orders').select('id, order_number, total, payment_status').eq('razorpay_order_id', oid).maybeSingle();
      if (!o) return json({ error: 'Order not found' }, 404);
      if (o.payment_status !== 'paid') {
        const now = new Date().toISOString();
        await db.from('shop_orders').update({ payment_status: 'paid', status: 'confirmed', razorpay_payment_id: pid, paid_at: now, updated_at: now }).eq('id', o.id).neq('payment_status', 'paid');
      }
      return json({ ok: true, order_id: o.id, order_number: o.order_number });
    }

    if (action === 'orders') {
      const bad = needUser(); if (bad) return bad;
      const orders = await myOrders(user!.phone, 30);
      return json({ orders: orders.map((o) => ({ ...o, can_cancel: canCancel(o) })) });
    }

    if (action === 'cancel') {
      const bad = needUser(); if (bad) return bad;
      const id = String(body.order_id ?? '');
      if (!UUID.test(id)) return json({ error: 'bad order' }, 400);
      const { data: o } = await db.from('shop_orders').select('id, order_number, customer_phone, total, items, status, payment_status, delivery_status, razorpay_payment_id, logistics_alerted_at, logistics_acked_at').eq('id', id).maybeSingle();
      if (!o || last10(o.customer_phone) !== user!.phone) return json({ error: 'Order not found' }, 404);
      if (!canCancel(o)) return json({ error: 'This order is already being packed, so it can\'t be cancelled here. Our team can help on WhatsApp.', code: 'too_late', support_whatsapp: c.support }, 409);
      const now = new Date().toISOString();
      if (o.payment_status !== 'paid') {
        const { data: upd } = await db.from('shop_orders').update({ status: 'cancelled', delivery_status: 'cancelled', updated_at: now }).eq('id', o.id).neq('payment_status', 'paid').select('id');
        if (!upd?.length) return json({ error: 'The order just changed. Please refresh.' }, 409);
        await swallow(db.from('order_events').insert({ order_id: o.id, order_number: o.order_number, actor: 'customer', action: 'cancelled_by_customer', detail: { paid: false, channel: 'app' } }));
        return json({ cancelled: true, refunded: false, paid: false });
      }
      const { data: upd } = await db.from('shop_orders')
        .update({ status: 'cancel_requested', delivery_status: 'cancelled', logistics_issue: 'cancelled by customer (app)', updated_at: now })
        .eq('id', o.id).eq('payment_status', 'paid').is('logistics_alerted_at', null).select('id');
      if (!upd?.length) return json({ error: 'This order is already being packed. Our team can help on WhatsApp.', code: 'too_late', support_whatsapp: c.support }, 409);
      let refunded = false;
      if (c.auto_refund && o.razorpay_payment_id) {
        const rf = await fetch(`https://api.razorpay.com/v1/payments/${o.razorpay_payment_id}/refund`, {
          method: 'POST', signal: AbortSignal.timeout(15000), headers: { Authorization: rzAuth(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ amount: Math.round(Number(o.total) * 100), speed: 'normal', receipt: `ML${o.order_number}-cancel`, notes: { reason: 'cancelled by customer (app)', order_number: String(o.order_number) } }),
        }).catch(() => null);
        if (rf?.ok) { refunded = true; await swallow(db.from('shop_orders').update({ status: 'cancelled', updated_at: new Date().toISOString() }).eq('id', o.id)); }
      }
      await swallow(db.from('order_events').insert({ order_id: o.id, order_number: o.order_number, actor: 'customer', action: 'cancelled_by_customer', detail: { paid: true, refunded, channel: 'app' } }));
      return json({ cancelled: true, refunded, paid: true });
    }

    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('shop-app error', e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});

function canCancel(o: Row) {
  if (['cancelled', 'cancel_requested', 'completed', 'test', 'review_amount_mismatch'].includes(String(o.status))) return false;
  if (['cancelled', 'delivered', 'shipped', 'out_for_delivery'].includes(String(o.delivery_status))) return false;
  if (o.payment_status === 'paid') return !o.logistics_alerted_at;
  return o.status === 'awaiting_payment' || o.status === 'pending';
}
