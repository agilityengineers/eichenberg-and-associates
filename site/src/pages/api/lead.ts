import type { APIRoute } from 'astro';
import { z } from 'zod';
import { dbConfigured, one, q, tx } from '../../lib/db';
import { setting } from '../../lib/content';
import { rateLimit } from '../../lib/ratelimit';
import { clean, escapeHtml } from '../../lib/sanitize';
import { verifyTurnstile } from '../../lib/turnstile';
import { sendMail } from '../../lib/mail';
import { fillText, paragraph } from '../../lib/email-template';
import { env, siteUrl } from '../../lib/env';
import { clientIp, ipHash, json } from '../../lib/http';
import { refuse, screen } from '../../lib/spam';
import { getSettings } from '../../lib/settings';

type Q = { key: string; label: string; type: string; required: boolean; options: string[] | null; step: number };

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!dbConfigured()) return json({ error: 'Lead storage is not configured.' }, 503);
  const ip = clientIp(request, clientAddress);
  if (!rateLimit('lead:' + ip, 5).ok) return json({ error: 'Too many requests. Try again in a few minutes.' }, 429);
  const fd = await request.formData(); if (fd.get('website')) return json({ ok: true });
  const refused = await refuse(ip); if (refused) return refused; // blocked sender, or over the daily limit
  if (!(await verifyTurnstile(fd.get('cf-turnstile-response') as string | null, ip)).ok) return json({ error: 'Spam check failed. Please try again.' }, 400);

  const slug = clean(fd.get('page_slug'), 60);
  const page = await one('select slug, eyebrow, magnet_title, magnet_url, booking_url from landing_pages where slug = $1 and published', [slug]);
  if (!page) return json({ error: 'Unknown page.' }, 400);
  const qs = await q<Q>('select key, label, type, required, options, step from form_questions where page_slug = $1 order by step, position', [slug]);
  const grid = await setting('grid'); const cell = (grid.cells || []).find((c: any) => c.id === fd.get('grid'));

  // Validate against the live question list, so the Form builder's "required" is enforced here too.
  const base = z.object({ name: z.string().min(1).max(120), email: z.string().email().max(200), company: z.string().max(160), title: z.string().max(120) });
  const parsed = base.safeParse({ name: clean(fd.get('name'), 120), email: clean(fd.get('email'), 200), company: clean(fd.get('company'), 160), title: clean(fd.get('title'), 120) });
  if (!parsed.success || !cell) return json({ error: 'Please check the required fields.' }, 400);
  const d = parsed.data;
  const missing: string[] = []; const answers: Record<string, string> = {};
  for (const x of qs) {
    const v = clean(fd.get(x.key), x.type === 'textarea' ? 4000 : 300);
    if (x.required && !v) missing.push(x.label);
    if (x.step === 1) continue;                                   // name/email/company/title are stored in their own columns
    if ((x.type === 'select' || x.type === 'radio') && v && !(x.options || []).includes(v)) return json({ error: 'Invalid option.' }, 400);
    if (x.type === 'email' && v && !z.string().email().safeParse(v).success) return json({ error: `Check “${x.label}”.` }, 400);
    if (v) answers[x.key] = v;
  }
  if (missing.length) return json({ error: 'Missing: ' + missing.join(', ') }, 400);
  const agent = request.headers.get('user-agent')?.slice(0, 200) || null;

  // Screening, as on the contact form: what looks automated is kept for review (Lead inbox → Held for review) with no deal,
  // no subscriber entry and no emails. The sender sees the usual last step either way.
  const check = await screen(request, { name: d.name, email: d.email, company: d.company, title: d.title, texts: Object.values(answers) }, fd.get('ft'));
  if (check.refuse) return check.refuse;
  if (check.badEmail) return json({ error: 'Please check the required fields.' }, 400);
  if (check.held) {
    let heldId: string | undefined;
    if (!check.drop) {
      try { heldId = (await one<{ id: string }>("insert into leads (page_slug, name, email, company, title, answers, grid, grid_result, source, ip_hash, user_agent, held, held_reasons) values ($1,$2,$3,$4,$5,$6,$7,$8,'landing',$9,$10,true,$11) returning id",
        [slug, d.name, d.email, d.company, d.title, JSON.stringify(answers), cell.id, cell.result, ipHash(ip), agent, JSON.stringify(check.reasons)]))?.id; } catch (e) { console.error('[lead] could not store held submission', e); }
    }
    return json({ ok: true, id: heldId });
  }

  // Every submission opens a deal in the first stage of the sales process, so nothing is lost before the first call.
  const firstStage = (await getSettings()).stages[0].name;
  const leadId = await tx(async (c) => {
    const lead = (await c.query("insert into leads (page_slug, name, email, company, title, answers, grid, grid_result, source, ip_hash, user_agent) values ($1,$2,$3,$4,$5,$6,$7,$8,'landing',$9,$10) returning id",
      [slug, d.name, d.email, d.company, d.title, JSON.stringify(answers), cell.id, cell.result, ipHash(ip), agent])).rows[0];
    const deal = (await c.query("insert into deals (company, contact, lead_id, stage, grid, source, next_step, next_due) values ($1,$2,$3,0,$4,'Content',$5, current_date + 5) returning id",
      [d.company || d.name, d.name + (d.title ? ', ' + d.title : ''), lead.id, cell.id, firstStage + ' call'])).rows[0];
    await c.query('update leads set deal_id = $1 where id = $2', [deal.id, lead.id]);
    if (page.magnet_title) await c.query("insert into subscribers (email, source) values ($1, $2) on conflict (lower(email)) do nothing", [d.email, page.magnet_title]);
    return lead.id as string;
  });

  const site = await setting('site'); const to = env('CONTACT_TO_EMAIL', site.email);
  const rows = [['Page', page.eyebrow], ['Name', d.name], ['Email', d.email], ['Company', d.company], ['Title', d.title], ['Grid', cell.result], ...Object.entries(answers).map(([k, v]) => [qs.find((x) => x.key === k)?.label || k, v])];
  try {
    await sendMail({ to, replyTo: d.email, category: 'lead-notify', subject: `New lead — ${page.eyebrow} — ${d.name}`, html: `<h2 style="font-family:Georgia,serif">${escapeHtml(cell.result)}</h2><table cellpadding="6">${rows.map(([k, v]) => `<tr><td><b>${escapeHtml(k)}</b></td><td>${escapeHtml(v || '—')}</td></tr>`).join('')}</table><p><a href="${siteUrl()}/dashboard/inbox">Open in the dashboard</a></p>` });
    const em = await setting('emails'); const l = em.lead || {};
    const guideUrl = page.magnet_url ? (page.magnet_url.startsWith('/') ? siteUrl() + page.magnet_url : page.magnet_url) : '';
    const guideTitle = page.magnet_title || l.guideFallback || '';
    const vars = { name: d.name, first: d.name.split(' ')[0], window: site.responseWindow || 'two business days', site: site.name, guideTitle, guideUrl, bookingUrl: page.booking_url || '' };
    const links = { guide: { href: guideUrl, text: guideTitle }, booking: { href: page.booking_url || '', text: l.bookingLabel || '' } };
    // One thank-you per address per day: a repeat sender is still stored and announced above, but is not written to again.
    const sent = (await q<{ n: number }>("select count(*)::int as n from leads where lower(email) = lower($1) and created_at > now() - interval '24 hours'", [d.email]))[0]?.n || 0;
    if (sent <= 1) await sendMail({ to: d.email, category: 'lead-ack', subject: fillText(l.subject, vars), html: paragraph(l.thanks, vars, links) + (guideUrl ? paragraph(l.guide, vars, links) : '') + (page.booking_url ? paragraph(l.booking, vars, links) : '') + paragraph(em.signoff, vars, links) });
  } catch (e) { console.error('[lead] email', e); }
  return json({ ok: true, id: leadId });
};
