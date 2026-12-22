-- B42-RECOVERY-02: attribute ownerless media to a deleted account by its folder.
--
-- NOT APPLIED. 20260916130553 excluded every object with owner IS NULL because it
-- could not be proven to belong to a deleted account. The object's own path can
-- prove it: the app writes user media only to {userId}/{folder}/{file}, in the
-- four folders the account-deletion registry already purges for that user.
--
-- An ownerless object is now listed only when ALL of these hold:
--   * its first path segment is a UUID with no auth.users row;
--   * it sits directly in scans, inspirations, saved-scans or closet;
--   * it is at least 30 days old (the published deletion window);
--   * nothing references it (reference check unchanged).
-- Everything else ownerless stays out of scope. One rule is also tightened: an
-- object inside a LIVE account's folder is never listed, whoever uploaded it.
--
-- Read-only, service_role only, same signature. It lists; it never deletes.

create or replace function public.list_orphan_owner_media(
  p_bucket text,
  p_limit  integer default 100,
  p_after  text default null
)
returns table (
  object_name  text,
  size_bytes   bigint,
  owner_prefix text,
  created_at   timestamptz
)
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_limit integer := greatest(1, least(coalesce(p_limit, 100), 1000));
begin
  if p_bucket is distinct from 'style-library-images' then
    raise exception 'bucket not sweepable: %', coalesce(p_bucket, '(null)')
      using errcode = '22023';
  end if;

  return query
  with referenced as (
    select s.storage_path as ref from public.saved_scans s where s.storage_path is not null
    union all select s.image_uri from public.saved_scans s where s.image_uri is not null
    union all select li.storage_path from public.look_items li where li.storage_path is not null
    union all select li.image_url from public.look_items li where li.image_url is not null
    union all select dri.storage_path from public.dressing_room_items dri where dri.storage_path is not null
    union all select dri.image_url from public.dressing_room_items dri where dri.image_url is not null
    union all select ii.storage_path from public.inspiration_items ii where ii.storage_path is not null
    union all select odi.storage_path from public.outfit_decision_option_items odi where odi.storage_path is not null
    union all select odi.image_url from public.outfit_decision_option_items odi where odi.image_url is not null
    union all select dr.cover_image_url from public.dressing_rooms dr where dr.cover_image_url is not null
    union all select l.cover_image_url from public.looks l where l.cover_image_url is not null
    union all select wui.image_uri from public.wardrobe_utility_items wui where wui.image_uri is not null
  )
  select
    o.name::text,
    coalesce((o.metadata->>'size')::bigint, 0),
    left(coalesce(o.owner::text, lower(split_part(o.name, '/', 1))), 8),
    o.created_at
  from storage.objects o
  where o.bucket_id = p_bucket
    -- A recorded owner that still exists always protects the object.
    and not exists (select 1 from auth.users u where u.id = o.owner)
    -- So does a live account whose own folder holds it, whoever uploaded it.
    and not exists (
      select 1 from auth.users u
      where u.id::text = lower(split_part(o.name, '/', 1))
    )
    and (
      o.owner is not null
      or (
        o.name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(scans|inspirations|saved-scans|closet)/[^/]+$'
        and o.created_at < now() - interval '30 days'
      )
    )
    and (p_after is null or o.name > p_after)
    and not exists (
      select 1 from referenced r
      where r.ref = o.name or r.ref like '%' || o.name
    )
  order by o.name
  limit v_limit;
end;
$function$;

revoke execute on function public.list_orphan_owner_media(text,integer,text) from public;
revoke execute on function public.list_orphan_owner_media(text,integer,text) from anon;
revoke execute on function public.list_orphan_owner_media(text,integer,text) from authenticated;
grant  execute on function public.list_orphan_owner_media(text,integer,text) to service_role;

-- Post-condition: the function must not be client-reachable.
do $verify$
declare v_oid oid := to_regprocedure('public.list_orphan_owner_media(text,integer,text)');
begin
  if v_oid is null then
    raise exception 'list_orphan_owner_media was not created';
  end if;
  if has_function_privilege('anon', v_oid, 'EXECUTE')
     or has_function_privilege('authenticated', v_oid, 'EXECUTE')
     or has_function_privilege('public', v_oid, 'EXECUTE') then
    raise exception 'list_orphan_owner_media is client-executable';
  end if;
  if not has_function_privilege('service_role', v_oid, 'EXECUTE') then
    raise exception 'list_orphan_owner_media lost service_role EXECUTE';
  end if;
end
$verify$;
