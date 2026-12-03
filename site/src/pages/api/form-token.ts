// Hands a form its signed timestamp when the page loads (lib/spam.ts → Form token). No personal data, never cached.
import type { APIRoute } from 'astro';
import { rateLimit } from '../../lib/ratelimit';
import { clientIp, json } from '../../lib/http';
import { issueFormToken } from '../../lib/spam';

export const GET: APIRoute = async ({ request, clientAddress }) => {
  if (!rateLimit('ft:' + clientIp(request, clientAddress), 60).ok) return json({ error: 'Too many requests.' }, 429);
  return json({ t: await issueFormToken() });
};
