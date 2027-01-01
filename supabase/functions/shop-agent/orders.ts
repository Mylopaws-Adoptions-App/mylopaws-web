// Shopping bot tools: order status, cancellation and refunds, hand-off, order notifications.
import { db, swallow, CANCEL_CONFIRM_MIN, STAFF_WINDOW_MS, inr, nextRunDate, runLabel, storeText, cfg, ev, twilioPost, waAlertTeam, say, toggleStatus, type Session, cwQueue, cwHandoff } from './core.ts';
import { razorpayAuth } from './keys.ts';

export async function toolOrderStatus(s: Session) {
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
  return razorpayAuth(await cfg());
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

export async function toolCancelOrder(s: Session, args: { order_number?: number; confirmed?: boolean }) {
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

export async function toolHandToHuman(s: Session, args: { reason: string }) {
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

export function toolRecordConsent(s: Session, args: { consent: boolean }) {
  s.consent_asked = true;
  if (!args.consent) {
    s.state = 'opted_out';
  }
  return { recorded: true, consent: args.consent };
}

// ── order notifications (called by razorpay-webhook / logistics-bot) ──
export async function notifyOrder(orderId: string, kind: 'paid' | 'status'): Promise<{ sent: boolean; reason?: string }> {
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
