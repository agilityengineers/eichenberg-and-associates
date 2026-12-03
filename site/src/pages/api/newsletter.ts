import type { APIRoute } from 'astro';
import { z } from 'zod';
import { rateLimit } from '../../lib/ratelimit';
import { clean } from '../../lib/sanitize';
import { dbConfigured, q } from '../../lib/db';
import { env } from '../../lib/env';
import { clientIp, json } from '../../lib/http';
import { verifyTurnstile } from '../../lib/turnstile';
import { refuse, screen } from '../../lib/spam';

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const ip = clientIp(request, clientAddress);
  if (!rateLimit('nl:' + ip, 5).ok) return json({ error: 'Too many requests.' }, 429);
  const fd = await request.formData(); if (fd.get('website')) return json({ ok: true });
  const refused = await refuse(ip, 'none'); if (refused) return refused; // blocked sender
  if (!(await verifyTurnstile(fd.get('cf-turnstile-response') as string | null, ip)).ok) return json({ error: 'Spam check failed. Please try again.' }, 400);
  const parsed = z.string().email().max(200).safeParse(clean(fd.get('email'), 200));
  if (!parsed.success) return json({ error: 'Enter a valid email.' }, 400);
  const email = parsed.data;
  // Blocked addresses and domains are refused; an address whose domain does not exist is sent back to be corrected; anything
  // else that looks automated (sent from outside the site, a throwaway inbox) is thanked and not stored.
  const check = await screen(request, { name: '', email });
  if (check.refuse) return check.refuse;
  if (check.badEmail) return json({ error: 'Enter a valid email.' }, 400);
  if (check.held) return json({ ok: true });
  // Subscribers list in the dashboard.
  if (dbConfigured()) await q("insert into subscribers (email, source) values ($1, 'Insights page') on conflict (lower(email)) do nothing", [email]).catch((e) => console.error('[newsletter] store', e.message));
  // Optional: also add to the email provider that sends the newsletter.
  const provider = env('NEWSLETTER_PROVIDER', 'none');
  try {
    if (provider === 'buttondown') {
      const r = await fetch('https://api.buttondown.email/v1/subscribers', { method: 'POST', headers: { Authorization: `Token ${env('BUTTONDOWN_API_KEY')}`, 'content-type': 'application/json' }, body: JSON.stringify({ email_address: email, tags: ['website'] }) });
      if (!r.ok && r.status !== 400) throw new Error('provider ' + r.status);
    } else if (provider === 'sendgrid') {
      // SendGrid Marketing Contacts (needs a key with Marketing access). Optional SENDGRID_LIST_ID adds them to a list.
      const list = env('SENDGRID_LIST_ID');
      const r = await fetch('https://api.sendgrid.com/v3/marketing/contacts', { method: 'PUT', headers: { Authorization: `Bearer ${env('SENDGRID_API_KEY')}`, 'content-type': 'application/json' }, body: JSON.stringify({ ...(list ? { list_ids: [list] } : {}), contacts: [{ email }] }) });
      if (!r.ok) throw new Error('provider ' + r.status);
    } else if (provider === 'resend-audience') {
      const r = await fetch(`https://api.resend.com/audiences/${encodeURIComponent(env('RESEND_AUDIENCE_ID'))}/contacts`, { method: 'POST', headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
      if (!r.ok) throw new Error('provider ' + r.status);
    }
  } catch (e) { console.error('[newsletter]', e); if (!dbConfigured()) return json({ error: 'Could not subscribe right now.' }, 502); }
  return json({ ok: true });
};
