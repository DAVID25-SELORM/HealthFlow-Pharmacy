-- SALES-001: how to take each medicine, as the seller entered it at the till, kept with the sale so the
-- Medicine Instructions slip can be printed again.
--
-- A table of its own, so the sale, stock and payment functions are not changed. The app works without it: sales
-- save as before, and only reprinting instructions for an earlier cloud sale is unavailable.
begin;

create table if not exists public.sale_medicine_instructions (
  sale_id uuid primary key references public.sales(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  lines jsonb not null,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  constraint sale_medicine_instructions_lines_shape check (
    jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 100 and pg_column_size(lines) <= 65536
  )
);

alter table public.sale_medicine_instructions enable row level security;

-- Reading and adding follow the sale itself: the subquery runs under the sales rules for the signed-in person, so
-- another pharmacy's sale, or another branch's for branch staff, is not there to match.
drop policy if exists sale_medicine_instructions_read on public.sale_medicine_instructions;
create policy sale_medicine_instructions_read on public.sale_medicine_instructions
  for select to authenticated
  using (
    organization_id = public.user_organization_id()
    and exists (
      select 1 from public.sales s
      where s.id = sale_medicine_instructions.sale_id
        and s.organization_id = sale_medicine_instructions.organization_id
    )
  );

drop policy if exists sale_medicine_instructions_add on public.sale_medicine_instructions;
create policy sale_medicine_instructions_add on public.sale_medicine_instructions
  for insert to authenticated
  with check (
    organization_id = public.user_organization_id()
    and created_by = auth.uid()
    and exists (
      select 1 from public.sales s
      where s.id = sale_medicine_instructions.sale_id
        and s.organization_id = sale_medicine_instructions.organization_id
    )
  );

-- Written once with the sale. Nobody changes or removes them from the app; they go when the sale goes.
revoke all on public.sale_medicine_instructions from public, anon, authenticated;
grant select, insert on public.sale_medicine_instructions to authenticated;

notify pgrst, 'reload schema';
commit;
