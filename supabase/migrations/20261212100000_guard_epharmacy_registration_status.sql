-- A pharmacy cannot approve itself for online selling. Only a platform administrator, or the server functions
-- (which check for one), may change the e-pharmacy registration status. Existing statuses are not changed.
begin;

create or replace function public.guard_epharmacy_registration_status()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.epharmacy_license_status is distinct from old.epharmacy_license_status
     and auth.uid() is not null
     and not exists (
       select 1 from public.users
       where id = auth.uid() and is_active is distinct from false and role = 'super_admin'
     ) then
    raise exception 'Only platform administrators may change the e-pharmacy registration status.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists guard_epharmacy_registration_status on public.organizations;
create trigger guard_epharmacy_registration_status
before update on public.organizations
for each row execute function public.guard_epharmacy_registration_status();

revoke all on function public.guard_epharmacy_registration_status() from public, anon, authenticated;

commit;
