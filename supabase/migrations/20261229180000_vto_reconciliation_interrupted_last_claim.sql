-- B42-AM06 FIN-02: an interrupted sixth claim is escalated instead of stranded.
-- Requires 20261221190500_vto_reconciliation_escalation.
--
-- DEFECT. Escalation at the claim limit happens only in record_vto_reconciliation_v2.
-- If the worker stops, or that call fails, after the sixth claim, the attempt has used
-- every claim and is not escalated: no pass can claim it again and nothing reports it.
--
-- REPAIR. claim_vto_reconciliation_v2 first escalates attempts whose claims are spent
-- and whose last backoff (160 minutes) has passed. It never settles, releases, polls or
-- changes quota. Signature, owner, grants, locking, limit, claim count and backoff are
-- unchanged, and the claim itself is the same statement.

create or replace function public.claim_vto_reconciliation_v2(p_limit integer default 20)
returns table(
  user_id uuid,idempotency_key text,attempt_id uuid,
  provider_task_id text,uncertainty_reason text,reconciliation_attempts integer
)
language plpgsql security definer set search_path = public
as $$
begin
  update public.vto_generation_requests r
    set reconciliation_escalated_at=now(),
        reconcile_after=null,
        uncertainty_reason=case
          when r.uncertainty_reason is null and r.provider_task_id is null
            then 'reconciliation_no_receipt' else r.uncertainty_reason end,
        updated_at=now()
  where r.id in (
    select s.id from public.vto_generation_requests s
    where s.status='in_flight' and s.reconcile_after<=now()
      and s.reconciliation_attempts>=6
      and s.reconciliation_escalated_at is null
      and s.attempt_id is not null
    order by s.reconcile_after
    limit 50
    for update skip locked
  );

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
