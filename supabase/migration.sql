-- Telegram Force-Sub & Password-Protected File Vault Bot Schema
-- All tables are prefixed with `tg_` to avoid conflicts with existing tables.
-- RLS is enabled with NO anon/authenticated policies (server uses service_role key only).

-- 1. Force-subscribe channels & groups (applied dynamically to ALL old & new links)
create table if not exists public.tg_channels (
  id bigint generated always as identity primary key,
  chat_id bigint not null unique,
  title text not null,
  username text,
  invite_link text not null,
  chat_type text not null check (chat_type in ('channel', 'group', 'supergroup')),
  join_mode text not null default 'normal' check (join_mode in ('normal', 'request')),
  is_active boolean not null default true,
  added_at timestamptz not null default now()
);

create table if not exists public.tg_join_requests (
  chat_id bigint not null,
  user_id bigint not null,
  requested_at timestamptz not null default now(),
  primary key (chat_id, user_id)
);

create index if not exists idx_tg_channels_active
  on public.tg_channels (added_at asc)
  where is_active = true;

-- 2. Generated links (password-protected or open)
create table if not exists public.tg_links (
  id bigint generated always as identity primary key,
  token text not null unique,
  has_password boolean not null default false,
  password_hash text,
  password_salt text,
  status text not null default 'draft' check (status in ('draft', 'active')),
  item_count integer not null default 0,
  access_count bigint not null default 0,
  created_by bigint not null,
  created_at timestamptz not null default now(),
  constraint tg_links_password_check check (
    (has_password = false and password_hash is null and password_salt is null)
    or
    (has_password = true and password_hash is not null and password_salt is not null)
  )
);

create index if not exists idx_tg_links_active_created
  on public.tg_links (created_at desc)
  where status = 'active';

create index if not exists idx_tg_links_creator_status
  on public.tg_links (created_by, status);

-- 3. Ordered messages/files belonging to each link
-- Uses Telegram copyMessage (source_chat_id + source_message_id) for instant 400MB+ delivery
-- and zero "Forwarded from" headers — never downloads/uploads files!
create table if not exists public.tg_link_items (
  id bigint generated always as identity primary key,
  link_id bigint not null references public.tg_links(id) on delete cascade,
  order_index integer not null,
  source_chat_id bigint not null,
  source_message_id bigint not null,
  msg_type text not null default 'other',
  file_id text,
  file_name text,
  file_size bigint,
  caption_preview text,
  created_at timestamptz not null default now(),
  unique (link_id, order_index)
);

create index if not exists idx_tg_link_items_link_order
  on public.tg_link_items (link_id, order_index asc);

-- 4. Persistent FSM state for admin & user flows (serverless-safe)
create table if not exists public.tg_user_states (
  user_id bigint primary key,
  state text not null,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- 5. Brute-force / rate-limit tracking per (user, link)
create table if not exists public.tg_password_attempts (
  user_id bigint not null,
  link_id bigint not null references public.tg_links(id) on delete cascade,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (user_id, link_id)
);

-- 6. Auto-delete queue (messages deleted automatically after 15 minutes)
create table if not exists public.tg_scheduled_deletions (
  id bigint generated always as identity primary key,
  chat_id bigint not null,
  message_id bigint not null,
  delete_at timestamptz not null,
  deleted boolean not null default false,
  attempts integer not null default 0,
  created_at timestamptz not null default now()
);

create index if not exists idx_tg_scheduled_deletions_due
  on public.tg_scheduled_deletions (delete_at asc)
  where deleted = false;

-- 7. Tiny key-value meta table (used to throttle opportunistic cleanup)
create table if not exists public.tg_meta (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- 8. Additional Admins (Owner = ADMIN_ID env var; can add/remove/toggle ON-OFF)
create table if not exists public.tg_admins (
  user_id bigint primary key,
  label text,
  is_active boolean not null default true,
  added_by bigint not null,
  added_at timestamptz not null default now()
);

create index if not exists idx_tg_admins_active
  on public.tg_admins (user_id)
  where is_active = true;

-- Enable Row Level Security (deny-all for anon/authenticated; backend uses service_role)
alter table public.tg_channels enable row level security;
alter table public.tg_links enable row level security;
alter table public.tg_link_items enable row level security;
alter table public.tg_user_states enable row level security;
alter table public.tg_password_attempts enable row level security;
alter table public.tg_scheduled_deletions enable row level security;
alter table public.tg_meta enable row level security;
alter table public.tg_admins enable row level security;
alter table public.tg_join_requests enable row level security;

-- Helper function to atomically add an item to a draft link in exact arrival order
create or replace function public.tg_add_link_item(
  p_link_id bigint,
  p_source_chat_id bigint,
  p_source_message_id bigint,
  p_msg_type text,
  p_file_id text default null,
  p_file_name text default null,
  p_file_size bigint default null,
  p_caption_preview text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_next_order integer;
begin
  -- Serialize concurrent inserts for the same link (e.g., albums/forwarded batches)
  perform 1 from public.tg_links where id = p_link_id for update;

  select coalesce(max(order_index), 0) + 1
    into v_next_order
    from public.tg_link_items
    where link_id = p_link_id;

  insert into public.tg_link_items (
    link_id,
    order_index,
    source_chat_id,
    source_message_id,
    msg_type,
    file_id,
    file_name,
    file_size,
    caption_preview
  ) values (
    p_link_id,
    v_next_order,
    p_source_chat_id,
    p_source_message_id,
    p_msg_type,
    p_file_id,
    p_file_name,
    p_file_size,
    p_caption_preview
  );

  update public.tg_links
     set item_count = v_next_order
   where id = p_link_id;

  return v_next_order;
end;
$$;

-- Helper function to atomically increment link access count
create or replace function public.tg_increment_link_access(p_link_id bigint)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.tg_links
     set access_count = access_count + 1
   where id = p_link_id;
$$;

-- Lock down RPC execution so anon/authenticated cannot invoke them directly
revoke all on function public.tg_add_link_item(bigint, bigint, bigint, text, text, text, bigint, text) from public, anon, authenticated;
revoke all on function public.tg_increment_link_access(bigint) from public, anon, authenticated;
