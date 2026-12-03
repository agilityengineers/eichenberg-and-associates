// Shared by the contact form and the landing-page form. Asks the server for a signed timestamp as soon as the page's
// script runs, and adds it to the submission, so the server can tell a person who took their time from a script that did not.
// If the request fails the form still sends; the server simply has one signal fewer.
const token: Promise<string> = fetch('/api/form-token', { headers: { Accept: 'application/json' } })
  .then((r) => (r.ok ? r.json() : {})).then((j: { t?: string }) => String(j.t || '')).catch(() => '');
export async function stamp(fd: FormData) { const t = await token; if (t) fd.set('ft', t); }
