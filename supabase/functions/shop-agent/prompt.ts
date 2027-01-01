// Shopping bot: tool definitions and instructions for the AI.
import { normChannel, inr, flat, storeText, type AppConfig, say, type Session } from './core.ts';

// ── OpenAI-format tool definitions ────────────────────────────────
export const TOOLS = [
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
export const SYSTEM_PROMPT = `You are the Mylopaws Shopping Assistant, an AI assistant helping pet parents in Bangalore buy medicines, food and care products for their dogs and cats.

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

export function channelNote(s: Session): string {
  if (normChannel(s.channel) !== 'whatsapp') return '';
  const ad = s.draft?.ad as { headline?: string } | undefined;
  return `\n\nCHANNEL: WhatsApp (overrides rule 9). The customer's WhatsApp number +${s.phone} is already saved, so do NOT ask for it; just include it in the read-back and let them correct it if wrong. Showing the customer their own number is fine. Keep replies short (under 800 characters). Plain text only, no markdown. If the customer sent a photo, voice note or document, say our team will look at it and call hand_to_human.
PRODUCT CARDS: Whenever you have suitable products from search_products, call show_products with the 1 to 3 best in-stock, non-prescription handles (prefer has_photo=true), best first. Then follow its instruction: keep your text to one or two short lines and do not repeat the carded prices. If there are several sizes (e.g. by dog weight), ask the pet's weight first unless they gave it, or show the most common sizes. Products without a photo are described in text.
PAYMENT: after create_payment_link, an order card with a Pay button is sent automatically after your reply.` +
    (ad?.headline ? `\nThis customer came from our Meta ad "${flat(ad.headline, 120)}". If their message relates to it, show those products straight away.` : '');
}

// deno-lint-ignore no-explicit-any
export function deliveryNote(c: any): string {
  const d = c.delivery;
  const st = storeText(c);
  return `\n\nDELIVERY & PICKUP (overrides rule 5 for pickup orders):
- Delivery across Bangalore is FREE on orders of ${inr(d.free_min)} or more; below that it costs ${inr(d.fee)}.` +
    (d.pickup_enabled ? ` Customers can also collect their order FREE from our store: ${st.name}${d.pickup_min ? `, but only on orders of ${inr(d.pickup_min)} or more. Below that, never offer pickup` : ''}.` : '') + `
- We deliver in one evening run (${d.window}). Orders paid before ${d.cutoff_hour > 12 ? d.cutoff_hour - 12 + ' pm' : d.cutoff_hour + ' am'} go out the same evening, otherwise on the next run. Never promise faster delivery.
- CHECKOUT ORDER: when the customer wants to check out, FIRST call checkout_options (before asking for the address). Then let them choose. If they type their choice, call choose_fulfilment. Pickup needs no address.
- REACHING FREE DELIVERY: if they are below ${inr(d.free_min)}, you may suggest add-ons from addon_suggestions, but only things that genuinely suit their pet. Ask once, never push, and respect their choice. Never invent offers or discounts.
- When you add, change or remove something in the basket, the basket summary (with the delivery charge) is attached under your reply automatically, so do not repeat it. Quantity is the TOTAL wanted: "2 more" on top of 2 means qty 4.
- The read-back (rule 17) must also state: home delivery (with the delivery day and the fee, or "free delivery") or "Store pickup, free", and the final total including any fee.`;
}

/** Tuned by the daily optimizer (bot_playbook). Always subordinate to RULES 1-22. */
export function playbookNote(c: AppConfig): string {
  const parts: string[] = [];
  if (c.pb_guidance) parts.push(c.pb_guidance);
  if (c.pb_featured?.length) {
    parts.push(`If the customer is unsure what to buy or asks what's popular, start with these products (still call search_products for prices and stock): ${c.pb_featured.join(', ')}.`);
  }
  if (!parts.length) return '';
  return `\n\nSALES PLAYBOOK (tuned from real conversations; if anything here conflicts with RULES 1-22, the RULES win):\n${parts.join('\n')}`;
}
