'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { LoadingState } from '@/components/design';
import { OPS_NAV_OFFSET } from '@/components/ops/OpsTabBar';
import { toast } from '@/lib/toast';
import { supabase, fnUrl } from '@/lib/supabase';
import { inr } from '@/lib/shop';

// Ops · Chats. The WhatsApp shopping bot's conversations (replaces the old Chatwoot inbox).
// Reply from the Mylopaws number: a normal message inside WhatsApp's 24 h window, the approved
// update template after it. Replying (or "Take over") pauses the bot for that customer; "Hand back to bot"
// resumes it. The bot also resumes by itself after 12 h without a team message, or if the customer types BOT.

type Chat = { contact_id: string; phone: string; name: string | null; last_at: string; last_dir: string; last_kind: string; last_text: string; count: number; waiting: boolean; human: boolean; in_window: boolean; orders: number };
type Msg = { id: number; created_at: string; dir: 'in' | 'out'; kind: string; text: string };
type Thread = {
  contact_id: string; phone: string; name: string | null; human: boolean; human_since: string | null; taken_by: string | null;
  in_window: boolean; window_ends: string | null; basket: { title: string; qty: number; price: number }[];
  orders: { order_number: number; created_at: string; total: number; payment_status: string; delivery_status: string | null; status: string }[];
  messages: Msg[];
};

async function chatFn<T = any>(action: string, body: object = {}): Promise<T> {
  const { data: { session } } = await supabase.auth.getSession();
  const res = await fetch(fnUrl('ops-chat'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}) },
    body: JSON.stringify({ action, ...body }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
  return j as T;
}

const ago = (iso: string) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return 'now';
  if (m < 60) return `${m}m`;
  if (m < 24 * 60) return `${Math.round(m / 60)}h`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};
const time = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const pretty = (t: string) => t.replace(/^\[tapped (.+)\]$/, '👆 $1').replace(/^\[sent (\d+) attachment\(s\)\]$/, '📎 Sent $1 photo/file (open WhatsApp on the business phone to see it)');

export default function Chats() {
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [th, setTh] = useState<Thread | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const loadList = useCallback(() => {
    chatFn<{ chats: Chat[] }>('list').then((r) => { setChats(r.chats); setErr(''); }).catch((e) => setErr(e.message));
  }, []);
  const loadThread = useCallback((cid: string) => {
    chatFn<Thread>('thread', { contact_id: cid }).then(setTh).catch((e) => toast(e.message, 'error'));
  }, []);
  useEffect(() => { loadList(); const t = setInterval(loadList, 30000); return () => clearInterval(t); }, [loadList]);
  useEffect(() => {
    if (!open) { setTh(null); return; }
    loadThread(open);
    const t = setInterval(() => loadThread(open), 15000);
    return () => clearInterval(t);
  }, [open, loadThread]);
  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [th?.messages.length]);

  const send = async () => {
    if (!th || !text.trim()) return;
    setBusy(true);
    try {
      const r = await chatFn<{ via: string }>('send', { contact_id: th.contact_id, text: text.trim() });
      toast(r.via === 'template' ? 'Sent as the update template (24 h window closed)' : 'Sent', 'success');
      setText(''); loadThread(th.contact_id); loadList();
    } catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };
  const setPaused = async (paused: boolean) => {
    if (!th) return;
    setBusy(true);
    try { await chatFn('pause', { contact_id: th.contact_id, paused }); toast(paused ? 'You have the chat. The bot is paused.' : 'Handed back to the bot', 'success'); loadThread(th.contact_id); loadList(); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  };

  if (open) {
    return (
      <div className="mx-auto flex max-w-2xl flex-col px-4 pt-3" style={{ paddingBottom: `calc(${OPS_NAV_OFFSET} + 150px)` }}>
        <button type="button" onClick={() => setOpen(null)} className="self-start inline-flex min-h-[44px] items-center text-[15px] font-bold text-plum">← All chats</button>
        {!th ? <LoadingState label="Loading chat…" /> : (
          <>
            <div className="mt-1 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="truncate text-[20px] font-bold text-ink">{th.name || `+91 ${th.phone}`}</h1>
                <p className="text-[12px] text-muted">+91 {th.phone} · {th.in_window ? `can reply freely until ${time(th.window_ends!)}` : 'outside 24 h window: replies go as the update template'}</p>
              </div>
              <a href={`tel:+91${th.phone}`} className="flex min-h-[44px] shrink-0 items-center rounded-full border-[1.5px] border-plum px-4 text-[14px] font-bold text-plum">📞 Call</a>
            </div>

            <div className={`mt-3 flex items-center justify-between gap-3 rounded-[12px] p-3 text-[13px] ${th.human ? 'bg-amber-50 text-amber-800' : 'bg-success/10 text-success'}`}>
              <span className="font-semibold">{th.human ? `👤 ${th.taken_by ? th.taken_by + ' has' : 'A person has'} the chat. The bot is paused.` : '🤖 The bot is replying.'}</span>
              <button type="button" disabled={busy} onClick={() => setPaused(!th.human)} className="min-h-[44px] shrink-0 rounded-full bg-white px-4 text-[14px] font-bold text-plum shadow-sm">
                {th.human ? 'Hand back to bot' : 'Take over'}
              </button>
            </div>

            {(th.orders.length > 0 || th.basket.length > 0) && (
              <div className="mt-2 flex flex-wrap gap-2 text-[12px]">
                {th.orders.map((o) => (
                  <Link key={o.order_number} href="/ops/shop" className="inline-flex min-h-[36px] items-center rounded-full bg-surface-alt px-3 text-[13px] text-body">
                    #{o.order_number} · {inr(o.total)} · {o.payment_status === 'paid' ? (o.delivery_status ?? 'paid').replace(/_/g, ' ') : o.payment_status}
                  </Link>
                ))}
                {th.basket.length > 0 && <span className="rounded-full bg-plum-soft px-2.5 py-1 text-plum">Basket: {th.basket.map((b) => `${b.qty}× ${b.title}`).join(', ').slice(0, 80)}</span>}
              </div>
            )}

            <div className="mt-3 space-y-2">
              {th.messages.map((m) => m.kind === 'note' ? (
                <p key={m.id} className="text-center text-[11px] text-muted">{m.text} · {time(m.created_at)}</p>
              ) : (
                <div key={m.id} className={`flex ${m.dir === 'in' ? 'justify-start' : 'justify-end'}`}>
                  <div className={`max-w-[85%] whitespace-pre-wrap rounded-[14px] px-3 py-2 text-[14px] ${m.dir === 'in' ? 'border border-line bg-white text-ink' : m.kind === 'agent' ? 'bg-plum text-white' : 'bg-surface-alt text-body'}`}>
                    {m.dir === 'out' && m.kind !== 'agent' && <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-wide text-muted">{m.kind === 'cart_reminder' ? 'Pay reminder' : `Bot${m.kind !== 'text' ? ` · ${m.kind.replace(/_/g, ' ')}` : ''}`}</span>}
                    {pretty(m.text)}
                    <span className={`mt-1 block text-right text-[10px] ${m.kind === 'agent' ? 'text-white/70' : 'text-muted'}`}>{time(m.created_at)}</span>
                  </div>
                </div>
              ))}
              <div ref={endRef} />
            </div>
          </>
        )}

        {th && (
          <div className="fixed inset-x-0 z-30 border-t border-line bg-white px-4 py-3" style={{ bottom: OPS_NAV_OFFSET }}>
            <div className="mx-auto max-w-2xl">
              {!th.in_window && <p className="mb-1 text-[11px] text-amber-700">24 h window closed: your text goes inside the approved “Mylopaws order update” template.</p>}
              <div className="flex items-end gap-2">
                <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1200} placeholder="Type a reply…" aria-label="Reply"
                  className="min-h-[48px] flex-1 resize-none rounded-[14px] border border-line bg-surface-alt px-3 py-2 text-[15px] outline-none focus:border-plum" />
                <button type="button" onClick={send} disabled={busy || !text.trim()}
                  className="min-h-[48px] rounded-full bg-plum px-5 text-[15px] font-bold text-white disabled:opacity-50">{busy ? '…' : 'Send'}</button>
              </div>
              <p className="mt-1 text-[11px] text-muted">Sending pauses the bot for this customer. It resumes after 12 h, or when you hand it back.</p>
            </div>
          </div>
        )}
      </div>
    );
  }

  const waiting = (chats ?? []).filter((c) => c.human || c.waiting).length;
  return (
    <div className="mx-auto max-w-2xl px-4 pb-6 pt-4">
      <h1 className="text-[22px] font-bold text-ink">Chats</h1>
      <p className="text-[13px] text-muted">WhatsApp shopping chats, last 30 days{chats ? ` · ${waiting} need${waiting === 1 ? 's' : ''} attention` : ''}</p>
      {err ? <p className="mt-6 text-center text-[14px] text-danger">{err}</p>
        : !chats ? <LoadingState label="Loading chats…" />
        : !chats.length ? <p className="py-16 text-center text-[14px] text-muted">No chats in the last 30 days.</p>
        : (
          <ul className="mt-4 divide-y divide-line rounded-[14px] border border-line bg-white">
            {chats.map((c) => (
              <li key={c.contact_id}>
                <button type="button" onClick={() => setOpen(c.contact_id)} className="flex w-full items-start gap-3 p-3 text-left">
                  <span className={`mt-1 h-2.5 w-2.5 shrink-0 rounded-full ${c.human ? 'bg-amber-500' : c.waiting ? 'bg-plum' : 'bg-transparent'}`} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-[15px] font-bold text-ink">{c.name || `+91 ${c.phone}`}</span>
                      <span className="shrink-0 text-[12px] text-muted">{ago(c.last_at)}</span>
                    </span>
                    <span className="block truncate text-[13px] text-body">{c.last_dir === 'out' ? (c.last_kind === 'agent' ? 'You: ' : 'Bot: ') : ''}{pretty(c.last_text)}</span>
                    <span className="mt-0.5 flex flex-wrap gap-1.5 text-[11px] font-semibold">
                      {c.human && <span className="rounded-full bg-amber-100 px-2 text-amber-800">Person handling · bot paused</span>}
                      {c.waiting && !c.human && <span className="rounded-full bg-plum-soft px-2 text-plum">Customer wrote last</span>}
                      {c.orders > 0 && <span className="rounded-full bg-surface-alt px-2 text-body">{c.orders} order{c.orders > 1 ? 's' : ''}</span>}
                      {!c.in_window && <span className="rounded-full bg-surface-alt px-2 text-muted">24 h window closed</span>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}
