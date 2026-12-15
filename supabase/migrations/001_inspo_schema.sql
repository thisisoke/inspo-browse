-- Inspo Browse schema. All tables are prefixed inspo_ so they coexist with other LabDB experiments.
-- RLS is ON with no policies: the anon/publishable key can touch nothing.
-- Every read/write goes through the `inspo-api` edge function, which uses the service role.

create table if not exists public.inspo_themes (
  id         text primary key,
  label      text not null,
  keywords   text[] not null default '{}',
  position   int  not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.inspo_items (
  id            uuid primary key default gen_random_uuid(),
  source        text not null check (source in ('x','threads','like','instagram','pinterest','link','upload','audio')),
  external_id   text,                       -- stable platform id, used to dedupe re-imports
  url           text,
  title         text,
  body          text not null default '',
  author_name   text,
  author_handle text,
  lang          text,
  links         jsonb not null default '[]',
  quoted        jsonb,
  posted_at     timestamptz,                -- when the original was published
  saved_at      timestamptz not null default now(),
  -- current categorization (full history lives in inspo_category_history)
  theme_id      text references public.inspo_themes(id) on update cascade on delete set null,
  tags          text[] not null default '{}',
  summary       text,
  categorized_by text,                      -- 'rules' | 'ai' | 'manual'
  categorized_at timestamptz,
  created_at    timestamptz not null default now()
);
-- Plain unique index (not partial) so ON CONFLICT (source, external_id) works; NULLs stay distinct.
create unique index if not exists inspo_items_dedupe on public.inspo_items (source, external_id);
create index if not exists inspo_items_saved on public.inspo_items (saved_at desc);
create index if not exists inspo_items_theme on public.inspo_items (theme_id);

create table if not exists public.inspo_media (
  id           uuid primary key default gen_random_uuid(),
  item_id      uuid not null references public.inspo_items(id) on delete cascade,
  position     int  not null default 0,
  type         text not null default 'photo' check (type in ('photo','video','gif','audio')),
  storage_path text,                        -- path inside the private `inspo` bucket
  remote_url   text,                        -- hotlinked original, if not copied to storage
  poster_path  text,
  poster_url   text,                        -- remote still for hotlinked video
  width        int,
  height       int,
  alt          text,
  mime         text,
  bytes        bigint,
  duration_s   numeric
);
create index if not exists inspo_media_item on public.inspo_media (item_id, position);

create table if not exists public.inspo_audio (
  item_id     uuid primary key references public.inspo_items(id) on delete cascade,
  status      text not null default 'uploaded' check (status in ('uploaded','transcribing','done','needs_key','error')),
  duration_s  numeric,
  peaks       jsonb,                        -- ~200 normalized amplitude values for the waveform
  language    text,
  transcript  text,
  segments    jsonb not null default '[]', -- [{start,end,text}]
  notes       jsonb not null default '[]',  -- ideas pulled out of the transcript: [{at,text}]
  provider    text,
  error       text,
  updated_at  timestamptz not null default now()
);

create table if not exists public.inspo_category_history (
  id         bigserial primary key,
  item_id    uuid not null references public.inspo_items(id) on delete cascade,
  theme_id   text,
  tags       text[],
  summary    text,
  method     text not null,                 -- 'rules' | 'ai' | 'manual'
  model      text,
  note       text,                          -- e.g. "recategorized by hand: by mood"
  created_at timestamptz not null default now()
);
create index if not exists inspo_hist_item on public.inspo_category_history (item_id, created_at desc);

-- One call to recategorize an item and keep the audit trail.
create or replace function public.inspo_set_category(
  p_item uuid, p_theme text, p_tags text[] default null, p_summary text default null,
  p_method text default 'manual', p_model text default null, p_note text default null)
returns void language plpgsql set search_path = public as $$
begin
  if p_theme is not null then
    insert into public.inspo_themes (id, label) values (p_theme, initcap(replace(p_theme,'-',' ')))
    on conflict (id) do nothing;
  end if;
  update public.inspo_items set
    theme_id = coalesce(p_theme, theme_id),
    tags = coalesce(p_tags, tags),
    summary = coalesce(p_summary, summary),
    categorized_by = p_method, categorized_at = now()
  where id = p_item;
  insert into public.inspo_category_history (item_id, theme_id, tags, summary, method, model, note)
  values (p_item, p_theme, p_tags, p_summary, p_method, p_model, p_note);
end $$;

alter table public.inspo_themes enable row level security;
alter table public.inspo_items enable row level security;
alter table public.inspo_media enable row level security;
alter table public.inspo_audio enable row level security;
alter table public.inspo_category_history enable row level security;

insert into storage.buckets (id, name, public, file_size_limit)
values ('inspo', 'inspo', false, 52428800)
on conflict (id) do nothing;
