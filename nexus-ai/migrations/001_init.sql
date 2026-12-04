-- NEXUS AI initial schema. Runs on Supabase Postgres or any PostgreSQL 14+.
-- Business data is protected by row-level security (RLS): the app switches to the
-- restricted role "nexus_app" inside every user request and sets app.user_id, so a
-- query can only ever see rows belonging to the signed-in user.

create extension if not exists pgcrypto;

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'nexus_app') then
    create role nexus_app nologin;
  end if;
end $$;
-- the connecting (migration) user must be able to SET ROLE nexus_app
do $$ begin execute format('grant nexus_app to %I', current_user); exception when others then null; end $$;

create or replace function nexus_uid() returns uuid language sql stable as $$
  select nullif(current_setting('app.user_id', true), '')::uuid
$$;

-- ---------- auth (server-only, accessed by the owner role, never via nexus_app) ----------
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null unique,
  password_hash text not null,
  name text not null default '',
  plan text not null default 'free',          -- reserved for future subscription plans
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  user_agent text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on sessions(user_id);

create table oauth_states (
  state text primary key,
  user_id uuid not null references users(id) on delete cascade,
  provider text not null,
  created_at timestamptz not null default now()
);

-- ---------- profile & settings ----------
create table profiles (
  user_id uuid primary key references users(id) on delete cascade,
  display_name text not null default '',
  headline text not null default '',
  bio text not null default '',
  services jsonb not null default '[]',        -- [{name, description}]
  interests text[] not null default '{}',
  achievements jsonb not null default '[]',    -- [{title, detail, url}]  (only what the user enters)
  past_work jsonb not null default '[]',       -- [{client, project, description, url}]
  rates_policy text not null default '',       -- what the AI may say about pricing
  tone_notes text not null default '',
  signature text not null default '',
  booking_url text not null default '',
  website text not null default '',
  x_handle text not null default '',
  telegram_handle text not null default '',
  updated_at timestamptz not null default now()
);

create table portfolio_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null,
  description text not null default '',
  url text not null default '',
  kind text not null default 'link',           -- link | video | article | file
  file_name text, file_mime text, file_size int, file_data bytea,
  approved_for_sharing boolean not null default true,
  created_at timestamptz not null default now()
);
create index on portfolio_items(user_id);

create table settings (
  user_id uuid primary key references users(id) on delete cascade,
  outreach_mode text not null default 'approval' check (outreach_mode in ('manual','approval','automation')),
  emergency_stop boolean not null default false,
  daily_send_limit int not null default 15 check (daily_send_limit between 0 and 500),
  min_score_to_pitch int not null default 60 check (min_score_to_pitch between 0 and 100),
  send_window_start text not null default '09:00',
  send_window_end text not null default '18:00',
  send_days int[] not null default '{1,2,3,4,5}', -- ISO weekday 1=Mon .. 7=Sun, Africa/Lagos
  followup_interval_days int not null default 4 check (followup_interval_days between 1 and 60),
  max_followups int not null default 2 check (max_followups between 0 and 5),
  automation_disclosure text not null default 'This follow-up was sent by my assistant, NEXUS AI. Reply "stop" and I won''t contact you again.',
  scoring_weights jsonb not null default '{}',
  priority_thresholds jsonb not null default '{"high":75,"medium":55,"low":35}',
  ai_model text not null default '',
  job_feeds text[] not null default '{}',        -- RSS feeds of Web3 job boards (empty = defaults)
  timezone text not null default 'Africa/Lagos',
  updated_at timestamptz not null default now()
);

create table integrations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  provider text not null,                      -- anthropic | openai_compat | tavily | brave | gmail | whatsapp | telegram | x
  status text not null default 'disconnected', -- connected | disconnected | error | pending
  account_label text not null default '',
  config jsonb not null default '{}',          -- non-secret settings
  secrets_enc text,                            -- AES-256-GCM encrypted JSON
  last_error text,
  last_checked_at timestamptz,
  connected_at timestamptz,
  unique (user_id, provider)
);

-- ---------- prospects ----------
create table projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  dedupe_key text not null,
  website text, domain text, x_handle text,
  chains text[] not null default '{}',
  category text, stage text,
  description text not null default '',
  status text not null default 'discovered' check (status in ('discovered','researching','qualified','pitch_generated','awaiting_approval','contacted','replied','interested','negotiating','meeting_scheduled','client_acquired','rejected','opted_out')),
  score int, priority text check (priority in ('high','medium','low','not_qualified')),
  score_breakdown jsonb not null default '[]',
  scored_at timestamptz,
  discovered_via text not null default 'manual',
  notes text not null default '',
  last_contacted_at timestamptz,
  next_followup_at timestamptz,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index on projects(user_id, status);
create index on projects(user_id, score desc);

create table evidence (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  kind text not null,                          -- funding | listing | launch | hiring | announcement | content | contact | social | search
  title text not null,
  summary text not null default '',
  source_url text,
  source_name text not null default '',
  published_at timestamptz,
  observed_at timestamptz not null default now(),
  expires_at timestamptz,
  verified boolean not null default true,      -- true = taken directly from the source
  unique (project_id, kind, source_url, title)
);
create index on evidence(project_id);

create table research_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  signals jsonb not null default '{}',         -- deterministic facts extracted from sources
  report jsonb not null default '{}',          -- AI synthesis: fields with status verified|assumption|unknown + sources
  sources jsonb not null default '[]',         -- [{url, title, fetched_at, ok}]
  ai_model text,
  created_at timestamptz not null default now()
);
create index on research_reports(project_id, created_at desc);

create table contacts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  name text not null default '',
  role text not null default '',
  email text, x_handle text, telegram_username text, telegram_chat_id bigint,
  whatsapp_number text, whatsapp_opt_in boolean not null default false,
  link_code text unique,                       -- used to link a Telegram chat via /start <code>
  source_url text,
  is_business_contact boolean not null default true,
  opted_out boolean not null default false,
  opted_out_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index on contacts(user_id, project_id);
create index on contacts(user_id, lower(email));

create table opt_outs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  channel text not null,                       -- email | telegram | whatsapp | x | any
  address text not null,                       -- normalised address / handle / chat id / domain
  reason text not null default '',
  created_at timestamptz not null default now(),
  unique (user_id, channel, address)
);

-- ---------- outreach ----------
create table campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  goal text not null default '',
  channel text not null default 'email',
  status text not null default 'active' check (status in ('active','paused','completed')),
  created_at timestamptz not null default now()
);

create table conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  channel text not null,
  external_thread_id text,
  subject text not null default '',
  last_message_at timestamptz not null default now(),
  last_classification text,
  unread boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, channel, external_thread_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  contact_id uuid references contacts(id) on delete set null,
  campaign_id uuid references campaigns(id) on delete set null,
  conversation_id uuid references conversations(id) on delete set null,
  reply_to_message_id uuid references messages(id) on delete set null,
  channel text not null check (channel in ('email','telegram','whatsapp','x','proposal')),
  direction text not null check (direction in ('out','in')),
  kind text not null default 'pitch' check (kind in ('pitch','followup','reply','proposal','inbound')),
  status text not null check (status in ('draft','awaiting_approval','approved','sending','sent','failed','rejected','received','manual_sent')),
  followup_number int not null default 0,
  subject text not null default '',
  body text not null default '',
  to_address text,
  template_name text,                          -- WhatsApp approved template
  ai_generated boolean not null default false,
  auto_sent boolean not null default false,
  classification text,
  classification_reason text,
  review_notes text not null default '',            -- automatic quality checks shown to the user before approval
  external_id text,
  rfc_message_id text,                         -- email Message-ID header, for threading replies
  error text,
  approved_at timestamptz,
  sent_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on messages(user_id, status);
create index on messages(user_id, project_id);
create unique index messages_inbound_unique on messages(user_id, channel, external_id) where direction = 'in' and external_id is not null;

-- ---------- AI command center & jobs ----------
create table commands (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  text text not null,
  status text not null default 'planning' check (status in ('planning','needs_clarification','running','completed','failed','cancelled')),
  plan jsonb,
  clarification text,
  summary text,
  campaign_id uuid references campaigns(id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create table tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  command_id uuid references commands(id) on delete cascade,
  schedule_id uuid,
  type text not null,
  status text not null default 'queued' check (status in ('queued','running','succeeded','failed','cancelled')),
  params jsonb not null default '{}',
  result jsonb,
  progress int not null default 0,
  progress_note text not null default '',
  error text,
  attempts int not null default 0,
  max_attempts int not null default 2,
  run_after timestamptz not null default now(),
  locked_at timestamptz, locked_by text,
  created_at timestamptz not null default now(),
  started_at timestamptz, finished_at timestamptz
);
create index tasks_queue on tasks(status, run_after);
create index on tasks(user_id, created_at desc);

create table schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  task_type text not null,
  cron text not null,
  timezone text not null default 'Africa/Lagos',
  params jsonb not null default '{}',
  enabled boolean not null default true,
  last_run_at timestamptz,
  next_run_at timestamptz,
  created_at timestamptz not null default now()
);

create table activity_log (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  actor text not null default 'system',        -- user | ai | worker | system
  action text not null,
  entity_type text, entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index on activity_log(user_id, created_at desc);

create table ai_usage (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  provider text not null, model text not null, purpose text not null,
  input_tokens int not null default 0, output_tokens int not null default 0,
  cost_usd numeric(10,5) not null default 0,
  created_at timestamptz not null default now()
);
create index on ai_usage(user_id, created_at desc);

create table telegram_updates_state (
  user_id uuid primary key references users(id) on delete cascade,
  last_update_id bigint not null default 0
);

-- ---------- row-level security ----------
do $$
declare t text;
begin
  foreach t in array array['profiles','portfolio_items','settings','integrations','projects','evidence','research_reports','contacts','opt_outs','campaigns','conversations','messages','commands','tasks','schedules','activity_log','ai_usage','telegram_updates_state']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy %I on %I to nexus_app using (user_id = nexus_uid()) with check (user_id = nexus_uid())', t || '_owner', t);
    execute format('grant select, insert, update, delete on %I to nexus_app', t);
  end loop;
end $$;
grant usage on schema public to nexus_app;
grant usage, select on all sequences in schema public to nexus_app;
grant execute on function nexus_uid() to nexus_app;
