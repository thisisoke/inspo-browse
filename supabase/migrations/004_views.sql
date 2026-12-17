-- Every AI organize/find run is kept as a "view": what was asked, what came out, and what it built on.
-- inspo_items.facets holds the *current* labels; this table is the history of how they got there.
create table if not exists public.inspo_views (
  id          uuid primary key default gen_random_uuid(),
  mode        text not null check (mode in ('organize','find')),
  instruction text not null,
  dimension   text,                                  -- organize: the facet name, e.g. 'mood'
  labels      jsonb not null default '{}',           -- organize: {"Calm": 12, "Loud": 5}
  item_count  int  not null default 0,
  assignments jsonb not null default '{}',           -- organize: snapshot {"<item id>": "Calm"}
  matches     jsonb not null default '[]',           -- find: [{"id": "...", "reason": "..."}]
  parent_id   uuid references public.inspo_views(id) on delete set null,  -- the earlier view this one refined
  recall      jsonb,                                 -- what the recall step decided: {view_id, relation, reason}
  model       text,
  created_at  timestamptz not null default now()
);
create index if not exists inspo_views_created on public.inspo_views (created_at desc);
create index if not exists inspo_views_parent on public.inspo_views (parent_id);
alter table public.inspo_views enable row level security;
