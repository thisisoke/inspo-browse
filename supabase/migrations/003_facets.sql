-- Extra dimensions of organization beyond `theme_id`, e.g. {"mood":"calm","palette":"warm neutrals"}.
alter table public.inspo_items add column if not exists facets jsonb not null default '{}';

create or replace function public.inspo_set_facets(p_dimension text, p_assignments jsonb)
returns int language plpgsql set search_path = public as $$
declare n int;
begin
  update public.inspo_items i
     set facets = i.facets || jsonb_build_object(p_dimension, a.label)
    from jsonb_to_recordset(p_assignments) as a(id uuid, label text)
   where i.id = a.id;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.inspo_drop_facet(p_dimension text)
returns int language plpgsql set search_path = public as $$
declare n int;
begin
  update public.inspo_items set facets = facets - p_dimension where facets ? p_dimension;
  get diagnostics n = row_count;
  return n;
end $$;
