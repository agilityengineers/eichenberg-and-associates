# Eichenberg & Associates — website

Marketing site, five persona landing pages and a private sales dashboard for Eichenberg & Associates, in one Node app. It runs on **Replit**: the Run button for development, an **Autoscale deployment** for production, and **Replit's built-in PostgreSQL** for everything the site stores. Jennifer signs in at **`/login`** with her email and password; the dashboard is where she edits the website copy, the landing pages and the sales pipeline.

## Stack and why

- **Astro 4** with the Node adapter (`output: 'server'`). Pages render on request, so a change saved in the dashboard is live on the next page load. No rebuild, no Git commit.
- **Replit PostgreSQL** (`DATABASE_URL`) holds site content, uploaded images, leads, deals, partners, subscribers, settings and dashboard logins. The schema is `db/schema.sql`; it runs on every boot and is safe to re-run.
- **Email + password sign-in** built into the app: scrypt-hashed passwords, sessions in Postgres, an httpOnly cookie, password reset by email.
- **SendGrid** for transactional email (contact notifications, acknowledgements, password resets); see [`docs/email-sendgrid.md`](docs/email-sendgrid.md). **Cloudflare Turnstile** for spam protection. **Google Analytics 4** (optional, behind a cookie banner) and **Google Search Console** verification.

## Project structure

```
.replit                      # (repo root) Run button + Autoscale deployment
site/
├─ astro.config.mjs          # Node adapter, port 5000, loads .env locally
├─ .env.example              # every environment variable (Replit: put them in Secrets)
├─ db/
│  ├─ schema.sql             # all tables; idempotent, runs on boot
│  ├─ user.ts                # npm run user:add — create a login / reset a password
│  └─ mail-test.ts           # npm run mail:test — send one test email
├─ public/images/            # logos, hero image, OG image
└─ src/
   ├─ content/               # DEFAULT copy, verbatim from the client documents.
   │                         #   Copied into Postgres on first boot; edited in the dashboard after that.
   ├─ lib/
   │  ├─ bootstrap.ts        # first boot: schema, seed content + landing pages, first admin login
   │  ├─ content.ts          # reads content from Postgres (falls back to src/content defaults)
   │  ├─ cms-schema.ts       # field definitions for every editable page/collection (drives the editor + validation)
   │  ├─ settings.ts         # dashboard settings defaults (stages, targets, tripwires, pick-lists)
   │  ├─ auth.ts, password.ts# sessions, password hashing, reset tokens
   │  ├─ feeds.ts, feed-parse.ts  # RSS/Atom/JSON Feed: fetch + cache, and the parser (post text, date, category, picture)
   │  ├─ db.ts, env.ts, mail.ts, turnstile.ts, ratelimit.ts, spam.ts, spam-rules.ts, sanitize.ts, si.ts, personas.js
   ├─ middleware.ts          # login gate, security headers (CSP/HSTS in production), legacy redirects
   ├─ layouts/               # Base (public), Landing (persona pages), Dashboard
   ├─ components/            # Header, Footer, Cta, ContactForm, FeedList, cms/ (editor fields)
   ├─ pages/                 # public routes, /login, /for/[slug], /dashboard/*, /api/*
   ├─ scripts/               # motion, go-live slider, dashboard + CMS editor behaviour
   └─ styles/global.css      # brand tokens and base styles
```

## Local development

```bash
cd site
npm install
cp .env.example .env        # set DATABASE_URL and ADMIN_EMAIL / ADMIN_PASSWORD at minimum
npm run dev                  # http://localhost:5000
```

Without `SENDGRID_API_KEY` emails are logged to the console instead of sent (a password-reset link is printed there too). Without `TURNSTILE_SECRET_KEY` the spam check is skipped. Set both in production.

## Running on Replit

The repo root has a `.replit` file, so Replit knows what to do:

- **Run** (workspace): installs packages and starts the dev server on port 5000 with live reload.
- **Deploy → Autoscale**: build `npm ci && npm run build` (type-checks first), run `npm start` (production mode, binds `0.0.0.0:$PORT`).

First-time setup:

1. **Import** the GitHub repo into Replit.
2. **Add the database:** open the *Database* tool and create a PostgreSQL database. Replit adds `DATABASE_URL` to the workspace for you.
3. **Secrets** (padlock icon): add at least `ADMIN_EMAIL`, `ADMIN_PASSWORD` (10+ characters), `ADMIN_NAME`, `PUBLIC_SITE_URL`. Add the SendGrid, Turnstile, Calendly and newsletter variables when you have them (table below).
4. Press **Run**. On first boot the app creates the tables, copies the default copy into the database, seeds the five landing pages and their questions, and creates the first login from `ADMIN_EMAIL` / `ADMIN_PASSWORD`. Open `/login` and sign in.
5. **Publish:** *Deploy → Autoscale*. Make sure the deployment has the same Secrets. The deployed app uses its **own production database**, so first boot happens again there: it seeds content and creates the admin login from the deployment's `ADMIN_*` secrets.
6. **Custom domain:** *Deployments → Settings → Link a domain*, then add the DNS records Replit shows at the domain registrar. Set `PUBLIC_SITE_URL` to `https://eichenbergassociates.com`.

The workspace preview pane shows the site inside an iframe. Sign-in works there in Chrome; if a browser blocks it, open the dev URL in its own tab.

### Logins

- After the first sign-in, change the password in **Dashboard → Settings → Change your password**. `ADMIN_PASSWORD` is only read when no logins exist, so it can then be removed from Secrets.
- Add or remove other people in **Dashboard → Settings → Who can sign in**.
- **Forgot password** on `/login` emails a one-hour, single-use link (needs SendGrid). Without it the link is printed in the deployment logs.
- From the Replit Shell, `npm run user:add -- email@example.com 'a-long-password' 'Full Name'` creates a login or resets a password **in the workspace database**. For the production database, use the dashboard.

## Configuration

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection. Added automatically by Replit's database tool. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | First dashboard login, created on first boot when no logins exist. |
| `PUBLIC_SITE_URL` | Canonical URL, sitemap, Open Graph tags. |
| `PUBLIC_TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile (dash.cloudflare.com → Turnstile). Add the Replit and custom domains to the widget. |
| `SENDGRID_API_KEY`, `CONTACT_FROM_EMAIL`, `CONTACT_FROM_NAME`, `CONTACT_REPLY_TO`, `CONTACT_TO_EMAIL` | Email delivery through SendGrid. Step-by-step setup and testing: [`docs/email-sendgrid.md`](docs/email-sendgrid.md). Check it at *Dashboard → Settings → Email delivery → Send test*. `SENDGRID_SANDBOX=true` validates without delivering (workspace only). `RESEND_API_KEY` is a fallback used only when there is no SendGrid key. |
| `NEWSLETTER_PROVIDER` | `none`, `buttondown` (+`BUTTONDOWN_API_KEY`), `sendgrid` (+ optional `SENDGRID_LIST_ID`; the key needs Marketing access) or `resend-audience` (+`RESEND_AUDIENCE_ID`). Subscribers are always stored in the dashboard too. |
| `CALENDLY_URL` | Default booking link for the landing pages, used when they're first seeded. Edit per page in the dashboard after that. |
| `PUBLIC_GA_MEASUREMENT_ID` | Google Analytics 4 measurement ID (`G-…`) or Tag Manager container ID (`GTM-…`). Optional; see *Analytics and Search Console* below. |
| `GOOGLE_SITE_VERIFICATION` | Search Console “HTML tag” verification code. Optional; not needed with DNS verification. |

All variables are read when the server handles a request, so changing a Secret needs only a restart, not a rebuild.

## Editing content

**Everything a visitor reads is editable at `/dashboard` → *Website content* — no code.** Changes are live as soon as you save.

- **Site-wide:** firm details, navigation and footer, homepage hero (headline — wrap the teal words in asterisks, e.g. `Will they be *ready?*` — rotating lines, background image, tint), the go-live slider (the scale runs from kickoff on the left to go-live + 90 days on the right), the "Who can lead it / who can do it" grid, the closing call to action, the Insights feed sources.
- **Pages:** every headline, paragraph, button and list on Home, Services, Who we serve, For SI partners, About, Insights, Contact, the landing-page form labels and the 404 page. Each page is one form, grouped by section in page order. Lists have add, remove and reorder controls.
- **Collections:** Services, Who-we-serve situations, Team, Testimonials, Insights posts, and **Custom pages** (page builder with Hero, Text, Two columns, Bullets, Pull quote, Image and Call to action blocks; appears at `/p/<slug>` and in the sitemap when published).
- **Images:** upload in any image field. Files are stored in the database (Autoscale has no persistent disk) and served from `/media/…`. Keep images ≤ 1600px wide, WebP or JPEG.
- **Pricing:** each service has a price and a *Show price* switch. Prices stay hidden until it's on.
- **Insights feed (RSS):** feed sources (any RSS/Atom URL — for a WordPress blog, the site address followed by `/feed` — or an rss.app .xml/.json URL; the blog at blog.eichenbergassociates.com is set up by default), how many posts the Insights page shows, whether to show each post's picture, the “Read the post” link text, and the home-page section. The Insights page features the newest post full-width and lists the rest three across; every card links straight to the post's own page. Posts from enabled feeds merge with the site's own Insights posts, newest first; each post's picture comes from the feed (featured image, enclosure or the first image in the post). The *Feed check* at the top of that page shows whether each feed loads and how many posts carry a picture; a feed that stops responding keeps showing its last good copy. Feeds are fetched on the server and cached (default 30 minutes).

Privacy and Terms are code files (`src/pages/privacy.astro`, `terms.astro`) so legal-reviewed wording can't be changed by accident. Ask a developer to update them.

`src/content/` holds the original copy. It is copied into the database once; editing a file there afterwards does not change the live site (the dashboard copy wins). A brand-new page or setting file added there is picked up on the next boot.

When the client changes wording after launch, change the default **and** add the old → new pair to the copy updates at the end of `src/lib/bootstrap.ts`. On every boot each pair is applied only while the stored text still equals the old wording, so a site that was edited in the dashboard keeps its edits and a site that still shows the original wording picks up the new one. The boot log lists what was applied (`[boot] copy update: …`).

## Analytics and Search Console

Both are set at *Dashboard → Website content → Site-wide → Google Analytics & Search Console*, or as Replit Secrets (`PUBLIC_GA_MEASUREMENT_ID`, `GOOGLE_SITE_VERIFICATION`). A value saved in the dashboard wins over the Secret; with neither, nothing is loaded.

- **Google Analytics 4:** paste the measurement ID (`G-…`) or a Google Tag Manager container ID (`GTM-…`; the default is the firm's container, and the GA4 tag is then configured inside Tag Manager). The tag loads on the public site and the landing pages, never on `/login` or the dashboard. It runs in Consent Mode: a banner asks before analytics cookies are set, the choice is kept in the browser, and the footer's cookie settings link reopens it. Advertising signals are always off. The banner wording is editable on the same page.
- **Events:** `generate_lead` when the contact form (`form: contact`) or a landing-page form (`form: landing`, with `landing_page` and `grid`) is sent, and `sign_up` for the newsletter. Mark `generate_lead` as a key event in GA. With a Tag Manager container these arrive as dataLayer events of the same names: add a Custom Event trigger and a GA4 event tag for each. Calendly bookings happen inside Calendly's frame; connect Google Analytics in Calendly's own integrations to see them.
- **Search Console:** verify the domain with the DNS record Google gives you (covers the blog subdomain too, no setting needed), or choose the “HTML tag” method and paste the code. Then submit `/sitemap.xml` and link Search Console to the GA property.
- The Privacy Policy (`src/pages/privacy.astro`) describes Google Analytics and the cookie choice; keep the two in step.

## Persona landing pages + sales dashboard

**Unlisted process page:** `/process` is an animated walk through “How we’ll decide together”. It is not in the menu, footer or sitemap and carries `noindex`; share the link. Its text is edited at Dashboard → Website content, and its booking button uses the Calendly link set on the Contact page.

Five unlisted campaign pages at `/for/<slug>` (`operations`, `sponsor-90-days`, `pmo`, `integration`, `si-partners`), each with a 4-step guided form (about you → situation → the "who can lead it / who can do it" grid → outcome + Calendly + lead magnet). Copy and questions are seeded from `src/lib/personas.js` and edited in the dashboard. Each page can have its own hero photo (*Dashboard → Landing pages → Hero background image*; `public/images/hero-operations.jpg`, `hero-pmo.jpg` and `hero-integration.jpg` are the defaults, the other two pages use the home-page photo).

Dashboard views: **Overview** (Today list, KPIs, measures vs targets, learning questions, tripwires, log BD time), **Lead inbox**, **Pipeline** (the sales process: stages, gates, call guides, capture fields and card contents are all edited in Settings; deals close with a reason instead of being deleted; the deal page carries the stage call guide, gate checklist and stakeholder map), **Form builder**, **Systems Integrator (SI) partners**, **Landing pages** (copy, fee toggle, magnet, Calendly URL, publish), **Subscribers**, **Content calendar**, **Website content**, and **Settings** (stage names and questions, measures and targets, tripwire rules, the KPI "Kept" figure, pick-lists for offers/sources/situations, who can sign in).

**Calendly sync:** booked, moved and canceled calls update the matching deal (see `docs/calendly-sync.md`). Needs `CALENDLY_TOKEN` and `CALENDLY_WEBHOOK_SIGNING_KEY` in Secrets, then Settings → Calendly → Connect.

Every landing-form submission inserts a lead **and** a first-stage deal. Contact-form submissions do the same, except “I'm an SI partner”, which is added to the SI partner tracker instead of the pipeline. Each submission emails Jennifer, and sends the acknowledgement + lead magnet link to the sender. The wording of both acknowledgement emails (contact form and landing form) is edited at *Website content → Site-wide → Acknowledgement emails* (`src/content/settings/emails.json`); `{name}`, `{first}`, `{window}`, `{site}`, `{guide}` and `{booking}` are filled in at send time and every inserted value is HTML-escaped. Server validation reads the live question list, so required questions can't be bypassed. Contact-form submissions land in the Lead inbox too. The Contact page shows the same Calendly booking link beside the form and embeds the calendar after a message is sent (*Website content → Contact → Book a call*).

## Motion

**Editing records:** double-click a pipeline card, an inbox submission or an SI partner row (or use its Edit / Open link) to open and change it. Submissions keep the visitor's answers as sent; only the contact details can be corrected.

All motion is CSS keyframes plus a small script (`src/scripts/motion.ts`): scroll-reveal via IntersectionObserver, a top progress bar, count-ups. Home has three small interactive pieces in plain TypeScript: the rotating hero line, the "Where is your go-live?" slider (highlights the matching offer), and the "Who can lead it / who can do it" grid. Everything respects `prefers-reduced-motion`.

## Security notes

Server-side validation (zod) and sanitisation on every input; honeypot + Turnstile + per-IP rate limiting + submission screening on public forms (see *Spam protection* below); passwords hashed with scrypt; sessions stored server-side and revocable; dashboard writes refused unless they come from the site's own origin; CSP, HSTS and frame headers in production; no secrets in client code (only `PUBLIC_*` values reach the browser). The short-window rate limiter is in memory per instance; behind it, `src/lib/spam.ts` enforces a database-backed limit (5 stored submissions per address in 24 hours) and a block list of senders, managed at Dashboard → Settings → Spam protection and with “Block sender” in the Lead inbox. That panel also shows whether Turnstile is actually on: without both Turnstile keys the captcha is skipped.

## Accessibility & SEO

Semantic landmarks, skip link, visible focus rings, labelled form fields with inline errors and `aria-live` status, 4.5:1+ text contrast. Per-page titles/descriptions, canonical, Open Graph, `sitemap.xml`, `robots.txt`, and JSON-LD (`ProfessionalService`, `Service`, `Person`, `Article`). Landing pages, `/login` and the dashboard are `noindex`.

## Spam protection

The public forms (contact, landing pages, newsletter) are defended in layers. Each catches what the one before lets through:

1. **Honeypot.** A hidden field only a script fills in. A submission with it filled is thanked and thrown away.
2. **Blocked senders and the daily limit** (`lib/spam.ts → refuse`). A blocked connection is refused, and one connection may store 5 submissions in 24 hours.
3. **Cloudflare Turnstile.** Confirms a browser is on the other end. *Dashboard → Settings → Spam protection* shows whether it is on.
4. **Screening** (`lib/spam-rules.ts`, `lib/spam.ts → screen`). Looks at the submission itself: a web address in the name field, the same text pasted into every field, sent in under 3 seconds, sent from outside the site, links through a shortener, a throwaway inbox, the same message arriving under different addresses, a third message from one address in a day, or a blocked phrase. A submission that trips these is **held, not deleted**: it is stored under *Lead inbox → Held for review* with the reasons, and nobody is emailed and no deal is opened. “Not spam” moves it to the inbox. Held submissions are deleted after 30 days, and booking a call releases one automatically.
5. **Blocked email addresses, domains and phrases** (*Settings → Spam protection*, or “Block sender” in the Lead inbox, which blocks both the connection and the email address). Addresses and domains are refused; a phrase holds the submission for review.
6. **Email domain check.** An address whose domain does not exist is sent back to the visitor to correct. The check stands down whenever DNS is slow or unreliable, so it never turns a real person away.

The thank-you email is never sent for a held submission and goes out at most once per address per day, so the forms cannot be used to send mail to strangers.

To tune the rules, edit the point values in `lib/spam-rules.ts` (`HOLD_AT` points holds a submission). The rules are pure functions with no database or network, so they are easy to run on their own.
