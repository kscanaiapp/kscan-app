-- B42-REM-01A FIN-01: financial release protection for every VTO settlement path.
--
-- DEFECT. A paid attempt may be handed back (quota restored, row deleted) only
-- when K Scan can prove the provider never accepted the job. Three paths did
-- not enforce that in the database itself:
--   * settle_vto_generation_v2('release') refused a recorded receipt or
--     acceptance, but not an unresolved uncertainty (submit transport failure,
--     acceptance unknown) or an attempt reconciliation had already started on.
--   * the legacy v1 release_vto_generation predates the receipt columns and
--     released any in-flight row, including a v2 attempt it has no identity for.
--   * the legacy v1 reserve/complete could take over or re-settle a v2 attempt
--     (stale-lease takeover, or overwriting a terminal status), reopening a
--     paid key for a second dispatch.
-- The current Edge Function never calls the v1 RPCs (v2 since 2026-10-15), so
-- runtime enforcement rested on the caller alone.
--
-- REPAIR. Evidence of potentially billable execution -- a provider receipt, an
-- acceptance, an unresolved uncertainty, a result digest, or a started
-- reconciliation -- now makes every release path return false. The v1 RPCs
-- never act on a v2 attempt (attempt_id set) and never re-settle a terminal
-- row. service_role loses EXECUTE on the three v1 RPCs: no deployed function
-- or client calls them. The governed vto-e2e staging dry-run calls v1
-- reserve/release through `supabase db query --linked`, which executes as the
-- function owner (postgres, which holds its own EXECUTE grant) and is
-- unaffected; it only ever releases v1 rows it reserved itself.
--
-- Unchanged: every signature and return type, owner, SECURITY DEFINER,
-- search_path, the actor-scoped advisory lock, the v2 grants, the replay
-- fence (20261123183230) and legitimate non-billable release of a provably
-- pre-dispatch attempt.

create or replace function public.settle_vto_generation_v2(
  p_user_id uuid,p_idempotency_key text,p_attempt_id uuid,
  p_action text,p_provider text default null,p_result_digest text default null
) returns boolean
language plpgsql security definer set search_path = public
as $$
declare v_row public.vto_generation_requests%rowtype; v_count integer;
begin
  if p_user_id is null or p_attempt_id is null
    or p_action not in ('succeeded','failed','release','uncertain')
    or char_length(coalesce(p_idempotency_key,'')) not between 16 and 200
    then return false; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  select * into v_row from public.vto_generation_requests
    where user_id=p_user_id and idempotency_key=p_idempotency_key
      and attempt_id=p_attempt_id and status='in_flight' for update;
  if not found then return false; end if;

  if p_action='release' then
    -- Only provably pre-dispatch failures may release the attempt. Any
    -- evidence that the provider may have accepted (and billed) the job keeps
    -- it counted, whatever the caller believes.
    if v_row.provider_task_id is not null or v_row.accepted_at is not null
       or v_row.uncertainty_reason is not null or v_row.result_digest is not null
       or v_row.reconciliation_attempts > 0 then
      return false;
    end if;
    if v_row.attempts<=1 then
      delete from public.vto_generation_requests
        where id=v_row.id and attempt_id=p_attempt_id and status='in_flight';
    else
      update public.vto_generation_requests
      set attempts=attempts-1,status='failed',provider=coalesce(p_provider,provider),
        completed_at=now(),reconcile_after=null,updated_at=now()
      where id=v_row.id and attempt_id=p_attempt_id and status='in_flight';
    end if;
    return true;
  end if;

  if p_action='uncertain' then
    update public.vto_generation_requests
      set uncertainty_reason='provider_acceptance_unconfirmed',
          reconcile_after=now()+interval '5 minutes',
          updated_at=now()
      where id=v_row.id and attempt_id=p_attempt_id and status='in_flight';
    return found;
  end if;

  update public.vto_generation_requests
    set status=p_action,
      provider=coalesce(p_provider,provider),
      result_digest=case when p_action='succeeded' then p_result_digest else null end,
      completed_at=now(),reconcile_after=null,updated_at=now()
    where id=v_row.id and attempt_id=p_attempt_id and status='in_flight';
  get diagnostics v_count = row_count;
  return v_count=1;
end;
$$;

create or replace function public.reserve_vto_generation(
  p_user_id         uuid,
  p_idempotency_key text,
  p_daily_limit     integer default 10,
  p_lease_minutes   integer default 5
)
returns table (
  outcome       text,     -- 'reserved' | 'duplicate' | 'quota_exceeded'
  used          integer,
  daily_limit   integer,
  prior_status  text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key      text := btrim(coalesce(p_idempotency_key, ''));
  v_limit    integer := greatest(1, least(coalesce(p_daily_limit, 10), 1000));
  v_lease    integer := greatest(1, least(coalesce(p_lease_minutes, 5), 240));
  v_existing public.vto_generation_requests;
  v_used     integer;
begin
  if p_user_id is null then
    raise exception 'user_id required' using errcode = '23502';
  end if;
  if char_length(v_key) < 16 then
    raise exception 'idempotency_key required' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  select * into v_existing
    from public.vto_generation_requests
   where user_id = p_user_id and idempotency_key = v_key;

  if found then
    -- FIN-01: a succeeded generation, a v2 attempt (it is never taken over by
    -- a stale-lease rule it does not follow), a live v1 lease, or any provider
    -- receipt/acceptance/uncertainty owns the key: never a second dispatch.
    if v_existing.status = 'succeeded'
       or (v_existing.status = 'in_flight' and v_existing.attempt_id is not null)
       or (v_existing.status = 'in_flight'
           and v_existing.updated_at > now() - make_interval(mins => v_lease))
       or v_existing.provider_task_id is not null
       or v_existing.accepted_at is not null
       or v_existing.uncertainty_reason is not null then
      select coalesce(sum(attempts), 0)::int into v_used
        from public.vto_generation_requests
       where user_id = p_user_id and usage_date = current_date;
      return query select 'duplicate'::text, v_used, v_limit, v_existing.status;
      return;
    end if;
  end if;

  select coalesce(sum(attempts), 0)::int into v_used
    from public.vto_generation_requests
   where user_id = p_user_id and usage_date = current_date;

  if v_used >= v_limit then
    return query select 'quota_exceeded'::text, v_used, v_limit,
                        coalesce(v_existing.status, null);
    return;
  end if;

  insert into public.vto_generation_requests
    (user_id, idempotency_key, status, usage_date, attempts)
  values (p_user_id, v_key, 'in_flight', current_date, 1)
  on conflict (user_id, idempotency_key) do update
    set status = 'in_flight',
        attempts = case
                     when public.vto_generation_requests.usage_date = current_date
                       then public.vto_generation_requests.attempts + 1
                     else 1
                   end,
        usage_date = current_date,
        -- A v1 reservation carries no v2 attempt identity, so no earlier v2
        -- attempt holder can settle or release it.
        attempt_id = null,
        result_digest = null,
        reconcile_after = null,
        reconciliation_attempts = 0,
        completed_at = null,
        updated_at = now();

  return query select 'reserved'::text, v_used + 1, v_limit,
                      coalesce(v_existing.status, null);
end;
$$;

create or replace function public.complete_vto_generation(
  p_user_id         uuid,
  p_idempotency_key text,
  p_status          text,
  p_provider        text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text := btrim(coalesce(p_idempotency_key, ''));
begin
  if p_user_id is null or char_length(v_key) < 16 then
    return false;
  end if;
  if p_status not in ('succeeded', 'failed') then
    return false;
  end if;

  -- FIN-01: settles only an in-flight v1 reservation. A terminal row is never
  -- re-settled, and a v2 attempt settles only through its attempt identity.
  update public.vto_generation_requests
  set status = p_status,
      provider = coalesce(p_provider, provider),
      completed_at = now(),
      updated_at = now()
  where user_id = p_user_id and idempotency_key = v_key
    and status = 'in_flight' and attempt_id is null;

  return found;
end;
$$;

create or replace function public.release_vto_generation(
  p_user_id         uuid,
  p_idempotency_key text,
  p_provider        text default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key      text := btrim(coalesce(p_idempotency_key, ''));
  v_existing public.vto_generation_requests;
begin
  if p_user_id is null or char_length(v_key) < 16 then
    return false;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  select * into v_existing
    from public.vto_generation_requests
   where user_id = p_user_id and idempotency_key = v_key
   for update;

  if not found then
    return false;
  end if;

  -- A settled generation is never un-settled.
  if v_existing.status <> 'in_flight' then
    return false;
  end if;

  -- FIN-01: this RPC has no attempt identity, so it never releases a v2
  -- attempt, and any evidence of potentially billable execution keeps the
  -- attempt counted.
  if v_existing.attempt_id is not null
     or v_existing.provider_task_id is not null or v_existing.accepted_at is not null
     or v_existing.uncertainty_reason is not null or v_existing.result_digest is not null
     or v_existing.reconciliation_attempts > 0 then
    return false;
  end if;

  if v_existing.attempts <= 1 then
    delete from public.vto_generation_requests
     where id = v_existing.id and status = 'in_flight' and attempt_id is null;
    return true;
  end if;

  update public.vto_generation_requests
     set attempts = v_existing.attempts - 1,
         status = 'failed',
         provider = coalesce(p_provider, provider),
         completed_at = now(),
         updated_at = now()
   where id = v_existing.id and status = 'in_flight' and attempt_id is null;

  return true;
end;
$$;

-- No deployed function or client calls the v1 RPCs. The owner keeps its own
-- EXECUTE grant (governed linked-SQL tooling); anon/authenticated/public never
-- had it. The v2 grants are untouched.
revoke execute on function public.reserve_vto_generation(uuid, text, integer, integer) from service_role;
revoke execute on function public.complete_vto_generation(uuid, text, text, text) from service_role;
revoke execute on function public.release_vto_generation(uuid, text, text) from service_role;
