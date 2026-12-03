// Block or unblock a sender on the public forms. Three kinds of entry:
//  · a connection, identified by the one-way hash of its IP address (blocked_senders): taken from a stored lead
//    ("Block sender" in the Lead inbox) or computed from an address typed in Settings;
//  · an email address or a whole email domain (blocked_terms): refused whatever connection it arrives on;
//  · a phrase (blocked_terms): a submission containing it is held for review rather than refused.
// "Block sender" on a submission blocks both its connection and its email address, since spammers change one or the other.
import type { APIRoute } from 'astro';
import { isIP } from 'node:net';
import { z } from 'zod';
import { one, q } from '../../../lib/db';
import { ipHash, json } from '../../../lib/http';
import { FREEMAIL, normEmail } from '../../../lib/spam-rules';

const Body = z.object({
  leadId: z.string().uuid().optional(), ip: z.string().trim().max(60).optional(),
  kind: z.enum(['email', 'domain', 'phrase']).optional(), value: z.string().trim().max(200).optional(),
  note: z.string().trim().max(200).optional(), purge: z.boolean().optional(),
});
const addTerm = (kind: string, value: string, note: string) => q('insert into blocked_terms (kind, value, note) values ($1, $2, $3) on conflict (kind, value) do nothing', [kind, value, note || null]);

export const POST: APIRoute = async ({ request }) => {
  const b = Body.safeParse(await request.json().catch(() => null));
  if (!b.success || (!b.data.leadId && !b.data.ip && !(b.data.kind && b.data.value))) return json({ error: 'Choose a submission, or enter what to block.' }, 400);
  const note = b.data.note || '';

  if (b.data.kind && b.data.value) {
    let v = b.data.value.toLowerCase();
    if (b.data.kind === 'email') {
      if (!z.string().email().safeParse(v).success) return json({ error: 'That is not an email address. Example: name@example.com' }, 400);
      v = normEmail(v);
    } else if (b.data.kind === 'domain') {
      v = v.replace(/^.*@/, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v)) return json({ error: 'That is not a domain. Example: example.com' }, 400);
      if (FREEMAIL.includes(v)) return json({ error: `Blocking ${v} would turn away everyone who uses it. Block the single address instead.` }, 400);
    } else if (v.length < 6) return json({ error: 'Use a phrase of at least 6 characters, so it does not catch ordinary messages.' }, 400);
    await addTerm(b.data.kind, v, note);
    return json({ ok: true, removed: 0 });
  }

  let hash = '', email = '';
  if (b.data.leadId) {
    const lead = await one<{ ip_hash: string | null; name: string; email: string }>('select ip_hash, name, email from leads where id = $1', [b.data.leadId]);
    if (!lead) return json({ error: 'That submission no longer exists.' }, 404);
    hash = lead.ip_hash || ''; email = lead.email;
    const label = note || `${lead.name} <${lead.email}>`.slice(0, 200);
    if (hash) await q('insert into blocked_senders (ip_hash, note) values ($1, $2) on conflict (ip_hash) do nothing', [hash, label]);
    await addTerm('email', normEmail(email), note || ('Blocked from the Lead inbox: ' + lead.name).slice(0, 200));
  } else {
    const ip = b.data.ip!;
    if (!isIP(ip)) return json({ error: 'That is not a valid IP address. Example: 203.0.113.25' }, 400);
    hash = ipHash(ip);
    // The address itself is not stored; keep just enough of it to recognise the entry later.
    await q('insert into blocked_senders (ip_hash, note) values ($1, $2) on conflict (ip_hash) do nothing',
      [hash, note || 'Added by address ' + (ip.includes(':') ? ip.split(':').slice(0, 3).join(':') + ':…' : ip.split('.').slice(0, 2).join('.') + '.…')]);
  }
  // Optional clean-up: remove this sender's submissions that were never added to the pipeline.
  const removed = b.data.purge ? (await q("delete from leads where deal_id is null and ((ip_hash is not null and ip_hash = $1) or ($2 <> '' and lower(email) = lower($2))) returning id", [hash || null, email])).length : 0;
  return json({ ok: true, removed });
};

export const DELETE: APIRoute = async ({ request }) => {
  const b = z.union([z.object({ ip_hash: z.string().regex(/^[a-f0-9]{32}$/) }), z.object({ term: z.string().uuid() })]).safeParse(await request.json().catch(() => null));
  if (!b.success) return json({ error: 'Bad request' }, 400);
  if ('term' in b.data) await q('delete from blocked_terms where id = $1', [b.data.term]);
  else await q('delete from blocked_senders where ip_hash = $1', [b.data.ip_hash]);
  return json({ ok: true });
};
