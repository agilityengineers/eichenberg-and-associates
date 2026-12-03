// Screening rules for the public forms. Pure functions: no database and no network, so they can be run on their own.
// Each rule adds points and a plain-English reason; HOLD_AT points holds the submission for review in the Lead inbox
// instead of emailing it and adding it to the pipeline. Nothing here deletes anything: a wrong call is one click to undo.

export type Submission = {
  name: string; email: string; company?: string; title?: string;
  /** Free-text answers (the contact message, landing-page answers). */
  texts?: string[];
  /** Milliseconds between the form loading and being sent; null = the form's script never ran; undefined = this form is not timed. */
  ageMs?: number | null;
  /** False when the request did not come from a page on this site. */
  sameSite?: boolean;
};
export type Verdict = { points: number; reasons: string[] };

export const HOLD_AT = 3;
/** A person cannot read and fill in a form faster than this. */
export const MIN_FILL_MS = 3000;

/** Providers anyone can sign up with. Blocking one of these as a whole domain would block real people. */
export const FREEMAIL = ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com'];
/** Throwaway inboxes: nobody reachable is behind one. */
const DISPOSABLE = ['mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'sharklasers.com', 'grr.la', 'yopmail.com', '10minutemail.com', 'tempmail.com', 'temp-mail.org', 'tempmailo.com', 'trashmail.com',
  'getnada.com', 'dispostable.com', 'maildrop.cc', 'throwawaymail.com', 'fakeinbox.com', 'mailnesia.com', 'mintemail.com', 'moakt.com', 'emailondeck.com', 'tempr.email', 'discard.email', 'mohmal.com', 'burnermail.io', 'spamgourmet.com'];
/** Link shorteners and free one-page hosts: they hide where a link goes, and real inquiries do not use them. */
const HIDDEN_LINK = /\b(telegra\.ph|t\.me|bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy|is\.gd|goo\.su|clck\.ru|wa\.me|shorturl\.at|t\.co|ow\.ly|rebrand\.ly|linktr\.ee)\//i;
const LINK = /(https?:\/\/|www\.)[^\s]+/gi;

export const emailDomain = (email: string) => email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase();
/** One spelling per mailbox, so a.b+x@gmail.com and ab@googlemail.com are recognised as the same sender. */
export function normEmail(email: string) {
  const e = email.trim().toLowerCase(); const at = e.lastIndexOf('@'); if (at < 1) return e;
  let local = e.slice(0, at).split('+')[0], domain = e.slice(at + 1);
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') local = local.replace(/\./g, '');
  return local + '@' + domain;
}
const flat = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

export function assess(s: Submission): Verdict {
  const reasons: string[] = []; let points = 0;
  const add = (n: number, why: string) => { points += n; reasons.push(why); };
  const texts = (s.texts || []).filter(Boolean), all = texts.join('\n');

  if (s.sameSite === false) add(HOLD_AT, 'Sent from outside the website, not from the form.');
  if (s.ageMs === null) add(2, 'The form’s own script did not run, which is typical of automated senders.');
  else if (typeof s.ageMs === 'number' && s.ageMs < MIN_FILL_MS) add(HOLD_AT, 'Filled in and sent in under 3 seconds.');

  // A name is never a web address. Company and title can mention a site ("Booking.com"), so only a full link counts there.
  if (/(:\/\/|www\.|\.[a-z]{2,}\/)/i.test(s.name)) add(HOLD_AT, 'The name field contains a web address.');
  if ([s.company, s.title].some((v) => /https?:\/\//i.test(v || ''))) add(2, 'The company or title field contains a link.');

  // The same sentence pasted into field after field.
  const seen = new Map<string, number>();
  for (const v of [s.name, s.company || '', s.title || '', ...texts].map(flat).filter((v) => v.length >= 12)) seen.set(v, (seen.get(v) || 0) + 1);
  if ([...seen.values()].some((n) => n >= 3) || (flat(s.name).length >= 12 && texts.map(flat).includes(flat(s.name)))) add(HOLD_AT, 'The same text was pasted into several fields.');

  const links = all.match(LINK) || [];
  if (HIDDEN_LINK.test(all)) add(HOLD_AT, 'The message links through a shortener or a free one-page host.');
  else if (links.length >= 3) add(HOLD_AT, `The message contains ${links.length} links.`);
  else if (links.length) add(1, 'The message contains a link.');

  const letters = all.replace(/[^a-z]/gi, '');
  if (letters.length >= 40 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.7) add(2, 'The message is written almost entirely in capitals.');
  if (/\$\s?(\d{1,3}(,\d{3}){2,}|\d{7,})/.test(all) && /\b(per|a|every)\s+(day|week|month)\b|\bearn|\bprofit|passive income/i.test(all)) add(2, 'The message promises large sums of money.');

  if (DISPOSABLE.includes(emailDomain(s.email))) add(HOLD_AT, 'The email address is a throwaway inbox.');
  return { points, reasons };
}
