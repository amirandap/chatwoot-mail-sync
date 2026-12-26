-- Chatwoot Mail Sync — initial schema (spec §5)
-- Phase 1A/B/C scope: mailboxes, threads, messages, sync_events.

create extension if not exists pgcrypto;

create table mailboxes (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'gmail',
  external_account_id text not null,
  email_address text not null,
  chatwoot_account_id integer not null,
  chatwoot_inbox_id integer not null,
  gmail_history_id text,
  -- AES-256-GCM ciphertext (packages/core/src/security/encryption.ts), never plaintext (spec §19/§44).
  encrypted_refresh_token text,
  watch_expiration timestamptz,
  status text not null default 'pending' check (status in ('pending', 'active', 'paused', 'error')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, external_account_id)
);

create table threads (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references mailboxes (id) on delete cascade,
  provider_thread_id text not null,
  chatwoot_conversation_id integer not null,
  first_message_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (mailbox_id, provider_thread_id),
  unique (mailbox_id, chatwoot_conversation_id)
);

create table messages (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid not null references mailboxes (id) on delete cascade,
  thread_id uuid references threads (id) on delete set null,

  provider_message_id text,
  provider_thread_id text,

  rfc_message_id text,
  in_reply_to text,
  references_header text[] not null default '{}',

  chatwoot_message_id integer,

  -- Inbound only: who to reply to. Populated from Reply-To if present,
  -- else From (spec §53). Needed so Chatwoot->Gmail sends (spec §7) know
  -- the recipient without a live Gmail round-trip.
  reply_to_email text,
  reply_to_name text,

  direction text not null check (direction in ('inbound', 'outbound')),
  origin text not null check (origin in ('gmail', 'chatwoot', 'bridge')),
  sync_status text not null default 'pending' check (sync_status in ('pending', 'sending', 'synced', 'failed')),

  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  unique (mailbox_id, provider_message_id)
);

-- Level 1/2/3 thread matching (spec §10) both need fast lookups scoped to a mailbox.
create index messages_mailbox_rfc_message_id_idx on messages (mailbox_id, rfc_message_id);
create index messages_thread_id_idx on messages (thread_id);
create index messages_chatwoot_message_id_idx on messages (mailbox_id, chatwoot_message_id);

create table sync_events (
  id uuid primary key default gen_random_uuid(),
  mailbox_id uuid references mailboxes (id) on delete cascade,
  provider text not null,
  event_type text not null,
  external_event_id text not null,
  payload_hash text,
  status text not null default 'pending' check (status in ('pending', 'processing', 'processed', 'failed', 'dead_letter')),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz,

  unique (external_event_id)
);

create index sync_events_status_idx on sync_events (status);
