// Everything in the shop app backend that touches credentials. Values live only in Supabase secrets and app_config, never here.
// deno-lint-ignore-file no-explicit-any
export const aiAuth = (): string | null => { const k = Deno.env.get('OPENROUTER_API_KEY'); return k ? `Bearer ${k}` : null; };
export const rzAuth = () => 'Basic ' + btoa(`${Deno.env.get('RAZORPAY_KEY_ID')}:${Deno.env.get('RAZORPAY_KEY_SECRET')}`);
/** HMAC-SHA256 (hex) of msg with the Razorpay key secret: what Razorpay signs a checkout payment with. */
export async function razorpayHmac(msg: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(Deno.env.get('RAZORPAY_KEY_SECRET')!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** The signed-in customer's or staff member's session token. */
export const sessionToken = (req: Request) => (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
/** Headers for calling our own logistics functions. */
export const internalHeaders = async (db: any): Promise<Record<string, string>> => ({
  'Content-Type': 'application/json',
  'x-alert-secret': String((await db.from('app_config').select('value').eq('key', 'ops_alert_secret').maybeSingle()).data?.value ?? ''),
});
