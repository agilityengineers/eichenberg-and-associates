// Shared spam checks for the public form endpoints (contact, landing-page leads, newsletter).
// Everything here is stored in Postgres, so it holds across restarts and across Autoscale instances,
// unlike the in-memory limiter in ratelimit.ts.
//
// Two layers. refuse() turns away a blocked address or one over the daily limit before anything else runs.
// screen() then looks at the submission itself (lib/spam-rules.ts plus the checks below that need the database or DNS)
// and, when it looks automated, HOLDS it: it is stored for review, but nobody is emailed and nothing reaches the pipeline.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { resolve4, resolve6, resolveMx } from 'node:dns/promises';
import { dbConfigured, one, q } from './db';
import { env, isProd } from './env';
import { ipHash, json, sameOrigin } from './http';
import { HOLD_AT, assess, emailDomain, normEmail } from './spam-rules';

/** Submissions one address may store in 24 hours before the forms stop accepting more from it. */
export const DAILY_LIMIT = 5;
/** Held submissions are deleted after this many days. */
export const HELD_DAYS = 30;
/** Most held submissions stored in 24 hours. Past this, a flood is dropped instead of filling the database. */
const HELD_PER_DAY = 200;
const REFUSED = 'We could not accept this submission.';

export const turnstileOn = () => !!env('PUBLIC_TURNSTILE_SITE_KEY') && !!env('TURNSTILE_SECRET_KEY');

let warned = false;
/** Returns a refusal Response when this sender is blocked or over the daily limit; null when the request may go on. */
export async function refuse(ip: string, table: 'leads' | 'none' = 'leads'): Promise<Response | null> {
  if (isProd() && !turnstileOn() && !warned) { warned = true; console.warn('[spam] Turnstile is not fully configured (PUBLIC_TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY): the captcha is OFF.'); }
  if (!ip || !dbConfigured()) return null;
  const hash = ipHash(ip);
  try {
    if (await one('select 1 from blocked_senders where ip_hash = $1', [hash])) return json({ error: REFUSED }, 403);
    if (table === 'leads') {
      const r = await one<{ n: number }>("select count(*)::int as n from leads where ip_hash = $1 and created_at > now() - interval '24 hours'", [hash]);
      if ((r?.n || 0) >= DAILY_LIMIT) return json({ error: 'Too many requests. Try again tomorrow.' }, 429);
    }
  } catch (e) { console.error('[spam] check failed', (e as Error).message); }   // never take the forms down over a failed lookup
  return null;
}

export const blockedSenders = () => q<{ ip_hash: string; note: string | null; created_at: Date }>('select ip_hash, note, created_at from blocked_senders order by created_at desc');
export type BlockedTerm = { id: string; kind: 'email' | 'domain' | 'phrase'; value: string; note: string | null; created_at: Date };
export const blockedTerms = () => q<BlockedTerm>('select id, kind, value, note, created_at from blocked_terms order by kind, value');
export const heldCount = async () => (await one<{ n: number }>('select count(*)::int as n from leads where held'))?.n || 0;

// ---------- Form token ----------
// Each form asks for a signed timestamp when its page loads and sends it back with the submission. It shows the page's
// own script ran, and how long the visitor took. The signing key lives in the database so every Autoscale instance agrees.
let secret: Promise<string> | null = null;
const formSecret = () => (secret ||= (async () => {
  const fresh = randomBytes(32).toString('hex');
  if (!dbConfigured()) return fresh;
  try {
    await q("insert into settings (key, data) values ('form_secret', $1) on conflict do nothing", [JSON.stringify(fresh)]);
    return String((await one<{ data: string }>("select data from settings where key = 'form_secret'"))?.data || fresh);
  } catch (e) { console.error('[spam] form secret', (e as Error).message); secret = null; return fresh; }
})());
const sign = (ts: string, key: string) => createHmac('sha256', key).update('ft:' + ts).digest('hex').slice(0, 32);
export async function issueFormToken() { const ts = Date.now().toString(36); return ts + '.' + sign(ts, await formSecret()); }
/** Milliseconds since the token was issued; null when it is missing, forged or more than a day old. */
export async function formTokenAge(token: unknown): Promise<number | null> {
  const [ts, sig] = String(token || '').split('.'); if (!ts || !sig) return null;
  const want = sign(ts, await formSecret());
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const age = Date.now() - parseInt(ts, 36);
  return age >= 0 && age < 864e5 ? age : null;
}

// ---------- Can this domain receive mail? ----------
const mail = new Map<string, { ok: boolean; at: number }>();
const gone = (e: unknown) => ['ENOTFOUND', 'ENODATA'].includes((e as { code?: string })?.code || '');
/** A resolver that cannot find a domain everybody knows cannot be trusted when it says another one does not exist. */
let resolver: { ok: boolean; at: number } | null = null;
async function resolverWorks() {
  if (resolver && Date.now() - resolver.at < 600e3) return resolver.ok;
  let ok = false; try { ok = (await resolveMx('gmail.com')).length > 0; } catch { /* stays false */ }
  resolver = { ok, at: Date.now() };
  if (!ok) console.warn('[spam] DNS lookups are not working here; the email-domain check is skipped.');
  return ok;
}
/** False only when a working resolver says plainly that the domain does not exist or takes no mail. Any doubt (a slow, failed or untrustworthy lookup) counts as fine. */
export async function mailable(domain: string): Promise<boolean> {
  const hit = mail.get(domain); if (hit && Date.now() - hit.at < 3600e3) return hit.ok;
  const look = async () => {
    try { const mx = await resolveMx(domain); if (mx.length) return mx.some((r) => !!r.exchange && r.exchange !== '.') || !(await resolverWorks()); } catch (e) { if (!gone(e)) return true; }
    for (const address of [() => resolve4(domain), () => resolve6(domain)]) { try { if ((await address()).length) return true; } catch (e) { if (!gone(e)) return true; } }
    return !(await resolverWorks());
  };
  const ok = await Promise.race([look(), new Promise<boolean>((done) => setTimeout(() => done(true), 2500))]);
  if (mail.size > 500) mail.clear();
  mail.set(domain, { ok, at: Date.now() });
  return ok;
}

// ---------- Screening ----------
export type Screened = {
  /** Blocked email address or domain: answer with this and stop. */
  refuse?: Response;
  /** The email domain does not exist: ask the visitor to check the address. */
  badEmail?: boolean;
  /** Looks automated: store it held, send no email, open no deal. */
  held: boolean;
  /** Held, and today's quota of held submissions is already full: do not store it at all. */
  drop: boolean;
  reasons: string[];
};
type Fields = { name: string; email: string; company?: string; title?: string; texts?: string[] };

/** `token` is the form's `ft` field; pass undefined for a form that is not timed (the newsletter box). */
export async function screen(request: Request, f: Fields, token?: unknown): Promise<Screened> {
  const email = f.email.trim().toLowerCase(), domain = emailDomain(email);
  const v = assess({ ...f, sameSite: sameOrigin(request), ageMs: token === undefined ? undefined : await formTokenAge(token) });
  let { points } = v; const reasons = [...v.reasons];
  const add = (n: number, why: string) => { points += n; reasons.push(why); };

  if (!(await mailable(domain))) return { badEmail: true, held: false, drop: false, reasons };
  let drop = false;
  if (dbConfigured()) {
    try {
      const hay = [f.name, f.company, f.title, ...(f.texts || [])].filter(Boolean).join('\n').toLowerCase();
      for (const t of await blockedTerms()) {
        if (t.kind === 'email' && t.value === normEmail(email)) return { refuse: json({ error: REFUSED }, 403), held: false, drop: false, reasons };
        if (t.kind === 'domain' && (domain === t.value || domain.endsWith('.' + t.value))) return { refuse: json({ error: REFUSED }, 403), held: false, drop: false, reasons };
        if (t.kind === 'phrase' && hay.includes(t.value)) add(HOLD_AT, `Contains the blocked phrase “${t.value}”.`);
      }
      if (await one('select 1 from leads where held and lower(email) = $1 limit 1', [email])) add(HOLD_AT, 'An earlier message from this email address is being held.');
      const today = await one<{ n: number }>("select count(*)::int as n from leads where lower(email) = $1 and created_at > now() - interval '24 hours'", [email]);
      if ((today?.n || 0) >= 2) add(HOLD_AT, 'Third or later message from this email address in a day.');
      // The same long message arriving under different addresses is a mailing, not a person.
      const longest = (f.texts || []).reduce((a, b) => (b.length > a.length ? b : a), '');
      if (longest.length >= 40 && await one("select 1 from leads l where lower(l.email) <> $1 and l.created_at > now() - interval '30 days' and exists (select 1 from jsonb_each_text(l.answers) a where a.value = $2) limit 1", [email, longest]))
        add(HOLD_AT, 'The same message has already arrived from a different email address.');
      if (points >= HOLD_AT) {
        drop = ((await one<{ n: number }>("select count(*)::int as n from leads where held and created_at > now() - interval '24 hours'"))?.n || 0) >= HELD_PER_DAY;
        q(`delete from leads where held and deal_id is null and partner_id is null and created_at < now() - interval '${HELD_DAYS} days'`).catch(() => {});
      }
    } catch (e) { console.error('[spam] screening lookup failed', (e as Error).message); }   // the rules that need no database still apply
  }
  const held = points >= HOLD_AT;
  if (held) console.warn('[spam] held', domain, '|', reasons.join(' '));
  return { held, drop, reasons };
}
