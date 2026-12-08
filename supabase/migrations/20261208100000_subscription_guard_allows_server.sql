-- Tenant Admin saves a facility through the tenant-signup server function, which first checks
-- that the caller is an active platform administrator and then writes with the server key.
-- The server key carries no signed-in user, so guard_subscription_metadata refused every
-- change to tier, plan, billing status, notes and payment dates made from Tenant Admin.
--
-- The guard now also accepts the server. Signed-in users are treated exactly as before:
-- only a platform administrator may change these details.
begin;

create or replace function public.guard_subscription_metadata()
returns trigger language plpgsql security definer set search_path = public, pg_catalog
as $$
begin
  if (new.billing_status is distinct from old.billing_status
      or new.plan_code is distinct from old.plan_code
      or new.subscription_tier is distinct from old.subscription_tier
      or new.trial_ends_at is distinct from old.trial_ends_at
      or new.subscription_ends_at is distinct from old.subscription_ends_at
      or new.manual_grace_until is distinct from old.manual_grace_until
      or new.subscription_grace_days is distinct from old.subscription_grace_days
      or new.subscription_restricted_at is distinct from old.subscription_restricted_at
      or new.subscription_suspended_at is distinct from old.subscription_suspended_at
      or new.last_payment_at is distinct from old.last_payment_at
      or new.next_payment_due_at is distinct from old.next_payment_due_at
      or new.billing_notes is distinct from old.billing_notes)
     and coalesce(auth.role(), '') <> 'service_role'
     and not exists (select 1 from public.users where id = auth.uid()
       and is_active is distinct from false and role = 'super_admin') then
    raise exception 'Only platform administrators may change subscription details.' using errcode = '42501';
  end if;
  return new;
end $$;

commit;
