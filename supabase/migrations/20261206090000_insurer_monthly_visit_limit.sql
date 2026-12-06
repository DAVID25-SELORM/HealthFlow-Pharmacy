-- Some insurers allow a patient only a set number of visits in a calendar month (for example 2 or 3).
-- NULL means no monthly limit. The till counts a patient's served visit days this month from their claims.
begin;

alter table public.insurance_providers
  add column if not exists max_visits_per_month integer;

alter table public.insurance_providers drop constraint if exists insurance_providers_max_visits_per_month_check;
alter table public.insurance_providers add constraint insurance_providers_max_visits_per_month_check
  check (max_visits_per_month is null or max_visits_per_month between 1 and 31);

-- Lets the visit count find a patient's claims for one insurer in one month quickly.
create index if not exists claims_patient_insurer_month
  on public.claims(organization_id, patient_id, service_date)
  where patient_id is not null;

commit;
