-- B42-REM-01A FIN-02: bounded, evidence-based reconciliation of unresolved VTO attempts.
-- Requires 20261221190000_vto_financial_release_guard.
--
-- DEFECT. 20261016001500 created the reconciliation claim
-- (claim_vto_reconciliation_v2) but nothing records what a reconciliation
-- pass learned, nothing escalates an attempt that cannot be resolved, and an
-- attempt that exhausts its claims stays in flight silently.
--
-- REPAIR, reusing the existing authorities only:
--   * claim_vto_reconciliation_v2 keeps its signature, bound (<= 50), row
--     locking (FOR UPDATE SKIP LOCKED) and six-claim limit; it now backs off
--     exponentially (5, 10, 20, 40, 80, 160 minutes) and never claims an
--     escalated attempt.
--   * record_vto_reconciliation_v2 (new, service-only) records the evidence a
--     pass gathered and escalates when the evidence can never resolve the
--     attempt (no provider receipt, an anomalous receipt) or the claim limit
--     is reached. It never changes status, attempts, quota or a receipt, and
--     never releases anything: an escalated attempt without a receipt is
--     marked uncertain, which FIN-01 makes unreleasable.
--   * Settlement stays with settle_vto_generation_v2 ('succeeded'/'failed',
--     attempt-scoped compare-and-set), the same authority customer recovery
--     uses, so a reconciler and a customer recovery can never both settle.
-- No new ledger, no new settlement authority, no provider dispatch, no
-- schedule: invoking the reconciler is a separate, authorized activation.

alter table public.vto_generation_requests
  add column if not exists reconciliation_last_outcome text,
  add column if not exists last_reconciled_at timestamptz,
  add column if not exists reconciliation_escalated_at timestamptz;

alter table public.vto_generation_requests
  drop constraint if exists vto_generation_requests_reconciliation_outcome;
alter table public.vto_generation_requests
  add constraint vto_generation_requests_reconciliation_outcome check (
    reconciliation_last_outcome is null or reconciliation_last_outcome in (
      'still_processing','provider_unavailable','no_receipt','anomalous_receipt',
      'settled_succeeded','settled_failed'));

create index if not exists vto_reconcile_escalated_v2
  on public.vto_generation_requests (reconciliation_escalated_at)
  where status = 'in_flight' and reconciliation_escalated_at is not null;

create or replace function public.claim_vto_reconciliation_v2(p_limit integer default 20)
returns table(
  user_id uuid,idempotency_key text,attempt_id uuid,
  provider_task_id text,uncertainty_reason text,reconciliation_attempts integer
)
language plpgsql security definer set search_path = public
as $$
begin
  return query
  with due as (
    select r.id from public.vto_generation_requests r
    where r.status='in_flight' and r.reconcile_after<=now()
      and r.reconciliation_attempts<6
      and r.reconciliation_escalated_at is null
      and r.attempt_id is not null
    order by r.reconcile_after
    limit greatest(1,least(coalesce(p_limit,20),50))
    for update skip locked
  ), claimed as (
    update public.vto_generation_requests r
      set reconciliation_attempts=r.reconciliation_attempts+1,
          reconcile_after=now()+make_interval(
            mins => least(240, 5 * power(2, r.reconciliation_attempts)::integer)),
          updated_at=now()
    from due where r.id=due.id
    returning r.user_id,r.idempotency_key,r.attempt_id,
      r.provider_task_id,r.uncertainty_reason,r.reconciliation_attempts
  )
  select c.user_id,c.idempotency_key,c.attempt_id,c.provider_task_id,
    c.uncertainty_reason,c.reconciliation_attempts from claimed c;
end;
$$;

-- Returns 'pending' | 'escalated' | 'recorded' | 'not_found' | 'invalid'.
create or replace function public.record_vto_reconciliation_v2(
  p_user_id uuid,p_idempotency_key text,p_attempt_id uuid,p_outcome text
) returns text
language plpgsql security definer set search_path = public
as $$
declare v_row public.vto_generation_requests%rowtype; v_escalate boolean;
begin
  if p_user_id is null or p_attempt_id is null
    or char_length(coalesce(p_idempotency_key,'')) not between 16 and 200
    or p_outcome is null or p_outcome not in (
      'still_processing','provider_unavailable','no_receipt','anomalous_receipt',
      'settled_succeeded','settled_failed')
    then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));
  select * into v_row from public.vto_generation_requests
    where user_id=p_user_id and idempotency_key=p_idempotency_key
      and attempt_id=p_attempt_id for update;
  if not found then return 'not_found'; end if;

  -- Audit of a settlement the reconciler itself made: terminal rows only.
  if p_outcome in ('settled_succeeded','settled_failed') then
    if v_row.status <> substr(p_outcome, 9) then return 'not_found'; end if;
    update public.vto_generation_requests
      set reconciliation_last_outcome=p_outcome, last_reconciled_at=now()
      where id=v_row.id;
    return 'recorded';
  end if;

  if v_row.status <> 'in_flight' then return 'not_found'; end if;
  v_escalate := p_outcome in ('no_receipt','anomalous_receipt')
    or v_row.reconciliation_attempts >= 6;
  update public.vto_generation_requests
    set reconciliation_last_outcome=p_outcome,
        last_reconciled_at=now(),
        uncertainty_reason=case
          when uncertainty_reason is null and provider_task_id is null
            then 'reconciliation_no_receipt' else uncertainty_reason end,
        reconciliation_escalated_at=case
          when v_escalate then coalesce(reconciliation_escalated_at, now())
          else reconciliation_escalated_at end,
        reconcile_after=case when v_escalate then null else reconcile_after end,
        updated_at=now()
    where id=v_row.id and status='in_flight';
  return case when v_escalate then 'escalated' else 'pending' end;
end;
$$;

revoke all on function public.record_vto_reconciliation_v2(uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.record_vto_reconciliation_v2(uuid,text,uuid,text) to service_role;
