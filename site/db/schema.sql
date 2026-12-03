-- Eichenberg & Associates — Postgres schema (Replit built-in database or any Postgres 13+).
-- Idempotent: the app runs this on boot, and `npm run db:setup` runs it by hand.

-- Accounts for /login. Every user is an administrator of the dashboard and the website content.
create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  name text not null default '',
  password_hash text not null,
  created_at timestamptz not null default now(),
  last_login_at timestamptz
);
create unique index if not exists users_email_key on users (lower(email));

create table if not exists sessions (
  id text primary key,                         -- sha256 of the cookie token; the token itself is never stored
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists sessions_user_idx on sessions (user_id);

create table if not exists password_resets (
  id text primary key,                         -- sha256 of the emailed token
  user_id uuid not null references users(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);

-- Website copy. One row per page/settings file or collection entry (services, situations, team, testimonials, insights, custom pages).
create table if not exists content (
  collection text not null,
  slug text not null,
  data jsonb not null default '{}',
  body text not null default '',               -- Markdown body (service detail, bio, insight post)
  updated_at timestamptz not null default now(),
  primary key (collection, slug)
);

-- Uploaded files (hero image, portrait, lead-magnet PDFs). Stored in the database because Replit deployments have no persistent disk.
create table if not exists media (
  id uuid primary key default gen_random_uuid(),
  filename text not null,
  mime text not null,
  size int not null,
  bytes bytea not null,
  created_at timestamptz not null default now()
);

-- Dashboard settings (stages, measures, tripwires, pick-lists…): one JSON document.
create table if not exists settings (
  key text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists landing_pages (
  slug text primary key,                       -- operations | sponsor-90-days | pmo | integration | si-partners
  persona text not null,                       -- internal name — never rendered publicly
  eyebrow text not null, frame text not null, headline text not null, situation text not null,
  awareness text, goals jsonb not null default '[]', pains jsonb not null default '[]',
  messages jsonb not null default '[]',        -- [{label,text}]
  offer jsonb not null default '{}',           -- {name,detail,price}
  show_price boolean not null default true,
  cta text not null default 'Start a conversation',
  magnet_title text, magnet_url text,
  booking_url text,
  published boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table landing_pages add column if not exists hero_image text;   -- per-page hero photo (/images/… or /media/…); empty = the default office photo

create table if not exists form_questions (
  id uuid primary key default gen_random_uuid(),
  page_slug text not null references landing_pages(slug) on delete cascade,
  step smallint not null default 2,            -- 1 = about you (fixed), 2 = situation (editable)
  position int not null default 0,
  key text not null,
  label text not null,
  type text not null check (type in ('text','textarea','email','number','date','select','radio')),
  options jsonb,
  required boolean not null default false,
  locked boolean not null default false,
  unique (page_slug, key)
);

create table if not exists partners (
  id uuid primary key default gen_random_uuid(),
  firm text not null, platform text, contact text, email text,
  status smallint not null default 0,          -- 0 contacted, 1 meeting, 2 active
  last_touch date, next_step text, notes text,
  created_at timestamptz not null default now()
);

create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  page_slug text,                              -- landing page slug; null for the contact form
  name text not null, email text not null, company text, title text,
  answers jsonb not null default '{}',
  grid text check (grid in ('nn','nd','ln','ld')),
  grid_result text,
  source text not null default 'landing',      -- landing | contact
  ip_hash text, user_agent text,
  deal_id uuid
);

create table if not exists deals (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  company text not null, contact text, lead_id uuid references leads(id) on delete set null,
  stage smallint not null default 0,   -- index into Settings → pipeline stages
  offer text, fee_estimate numeric, go_live text, source text,
  partner_id uuid references partners(id) on delete set null, grid text,
  next_step text, next_due date,
  bd_hours numeric not null default 0,
  notes text, updated_at timestamptz not null default now()
);
-- Contact-form submissions from SI partners go to the partner tracker instead of the pipeline; this links the two.
alter table leads add column if not exists partner_id uuid references partners(id) on delete set null;
-- Sales process (November 2026): stages are now editable in Settings, so the fixed 0–4 range is gone; deals can be
-- closed with a reason instead of deleted, and carry the gate ticks, captured answers and stakeholder map.
alter table deals drop constraint if exists deals_stage_check;
alter table deals add column if not exists status text not null default 'open';        -- open | not_fit | referred | later | lost
alter table deals add column if not exists closed_note text;
alter table deals add column if not exists referred_to text;
alter table deals add column if not exists revisit_on date;
alter table deals add column if not exists closed_at timestamptz;
alter table deals add column if not exists gate jsonb not null default '{}';           -- { gate check id: true }
alter table deals add column if not exists capture jsonb not null default '{}';        -- { capture field id: text }
alter table deals add column if not exists stakeholders jsonb not null default '[]';   -- [{ who, feels, role, drives, needs }]
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'leads_deal_fk') then
    alter table leads add constraint leads_deal_fk foreign key (deal_id) references deals(id) on delete set null;
  end if;
end $$;

create table if not exists activities (            -- business-development time log (feeds the BD-hours KPI and tripwire)
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  deal_id uuid references deals(id) on delete set null, partner_id uuid references partners(id) on delete set null,
  kind text not null default 'bd', hours numeric not null default 0, note text
);

create table if not exists subscribers (
  id uuid primary key default gen_random_uuid(),
  email text not null, created_at timestamptz not null default now(),
  source text, in_profile text not null default 'unknown'   -- in | out | unknown | partner
);
create unique index if not exists subscribers_email_key on subscribers (lower(email));

create table if not exists content_items (
  id uuid primary key default gen_random_uuid(),
  month date not null, title text not null, status smallint not null default 0,   -- 0 drafting, 1 published, 2 cut & scheduled
  cuts int not null default 6, cuts_done int not null default 0, newsletter text, url text
);

-- Senders blocked from the public forms (Dashboard → Settings → Spam protection, or "Block sender" in the Lead inbox).
-- Only the one-way hash of the IP address is kept, the same hash stored with each lead.
create table if not exists blocked_senders (
  ip_hash text primary key,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists leads_ip_hash_idx on leads (ip_hash, created_at);

-- Calls booked through Calendly (kept in step by the webhook at /api/calendly/webhook and by Settings → Calendly → Sync now).
create table if not exists bookings (
  id uuid primary key default gen_random_uuid(),
  invitee_uri text not null unique,             -- Calendly's id for this person on this call; makes repeat deliveries harmless
  event_uri text, event_name text,
  start_at timestamptz, end_at timestamptz,
  status text not null default 'active',        -- active | canceled
  name text, email text,
  join_url text, reschedule_url text, cancel_url text,
  deal_id uuid references deals(id) on delete cascade, lead_id uuid references leads(id) on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists bookings_deal_idx on bookings (deal_id);
create index if not exists bookings_start_idx on bookings (start_at);

-- Spam screening (December 2026). A submission that looks automated is still stored, but held: nobody is emailed and
-- nothing is added to the pipeline until it is released from Lead inbox → Held for review. Held rows are removed after 30 days.
alter table leads add column if not exists held boolean not null default false;
alter table leads add column if not exists held_reasons jsonb not null default '[]';   -- plain-English reasons, shown in the inbox
create index if not exists leads_email_idx on leads (lower(email), created_at);
-- Blocked email addresses, whole email domains, and phrases (Dashboard → Settings → Spam protection).
create table if not exists blocked_terms (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('email','domain','phrase')),
  value text not null,                          -- stored lower-case; an email is stored in its normalised spelling
  note text,
  created_at timestamptz not null default now()
);
create unique index if not exists blocked_terms_key on blocked_terms (kind, value);
