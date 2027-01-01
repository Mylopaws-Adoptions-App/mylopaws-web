// Everything in the shopping bot that touches credentials. Values live only in Supabase secrets and app_config, never here.
// deno-lint-ignore-file no-explicit-any
const basic = (user: string, pass: string) => 'Basic ' + btoa(`${user}:${pass}`);

/** Credential fields of the bot's config, from app_config rows (Razorpay prefers the Supabase secrets). */
export const configKeys = (m: any) => ({
  chatwoot_bot_token: m.chatwoot_bot_token ?? '',
  chatwoot_api_token: m.chatwoot_api_token ?? '',
  razorpay_key_id: Deno.env.get('RAZORPAY_KEY_ID') ?? m.razorpay_key_id,
  razorpay_key_secret: Deno.env.get('RAZORPAY_KEY_SECRET') ?? m.razorpay_key_secret,
});
export const razorpayAuth = (c: any): string | null => c.razorpay_key_id && c.razorpay_key_secret ? basic(c.razorpay_key_id, c.razorpay_key_secret) : null;
export function twilioAuth(): string | null {
  const sid = Deno.env.get('TWILIO_ACCOUNT_SID');
  const token = Deno.env.get('TWILIO_AUTH_TOKEN');
  return sid && token ? basic(sid, token) : null;
}
export const aiAuth = (): string | null => { const k = Deno.env.get('OPENROUTER_API_KEY'); return k ? `Bearer ${k}` : null; };
export const mirrorReady = (c: any): boolean => !!(c.chatwoot_mirror && c.chatwoot_url && c.chatwoot_api_token && c.chatwoot_account_id && c.chatwoot_inbox_id);
export const chatHeaders = (c: any, bot = true): Record<string, string> => ({ 'api-access-token': String((bot ? c.chatwoot_bot_token : (c.chatwoot_api_token || c.chatwoot_bot_token)) ?? '') });
