-- Festive Experience Engine: a shared calendar of celebrations. Display only; touches no pharmacy, claims or patient data.
begin;

create table if not exists public.festive_celebrations (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9_]+$'),
  name text not null check (length(btrim(name)) between 1 and 80),
  description text,
  theme text not null default 'generic' check (theme ~ '^[a-z0-9_]+$'),
  -- fixed: same month/day every year. easter: moves with Easter Sunday. dated: exact dates an admin enters (Eid, custom).
  rule_type text not null check (rule_type in ('fixed','easter','dated')),
  month int check (month between 1 and 12),
  day int check (day between 1 and 31),
  start_offset_days int not null default 0 check (start_offset_days between -60 and 0),
  end_offset_days int not null default 0 check (end_offset_days between 0 and 60),
  start_date date,
  end_date date,
  greeting_title text not null check (length(btrim(greeting_title)) between 1 and 120),
  greeting_message text not null check (length(btrim(greeting_message)) between 1 and 400),
  display_mode text not null default 'once' check (display_mode in ('once','every_visit')),
  priority int not null default 0 check (priority between 0 and 100),
  artwork_url text,
  is_enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (rule_type <> 'fixed' or (month is not null and day is not null)),
  check (rule_type <> 'dated' or (start_date is not null and end_date is not null and end_date >= start_date))
);

-- One row only: the master switch and the manual overrides. Overrides expire on their own.
create table if not exists public.festive_settings (
  id int primary key default 1 check (id = 1),
  auto_enabled boolean not null default true,
  time_zone text not null default 'Africa/Accra',
  force_celebration_id uuid references public.festive_celebrations(id) on delete set null,
  force_until timestamptz,
  suppress_until timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.festive_settings (id) values (1) on conflict do nothing;

create or replace function public.festive_is_admin() returns boolean
language sql stable security definer set search_path = public, pg_catalog as $$
  select exists (select 1 from public.users where id = auth.uid() and is_active = true and role = 'super_admin')
$$;
revoke all on function public.festive_is_admin() from public, anon;
grant execute on function public.festive_is_admin() to authenticated;

alter table public.festive_celebrations enable row level security;
alter table public.festive_settings enable row level security;

-- Greetings are public (the sign-in page shows them); only platform administrators change them.
create policy festive_celebrations_read on public.festive_celebrations for select to anon, authenticated using (true);
create policy festive_celebrations_write on public.festive_celebrations for all to authenticated
  using (public.festive_is_admin()) with check (public.festive_is_admin());
create policy festive_settings_read on public.festive_settings for select to anon, authenticated using (true);
create policy festive_settings_write on public.festive_settings for update to authenticated
  using (public.festive_is_admin()) with check (public.festive_is_admin());

grant select on public.festive_celebrations, public.festive_settings to anon, authenticated;
grant insert, update, delete on public.festive_celebrations to authenticated;
grant update on public.festive_settings to authenticated;

insert into public.festive_celebrations
 (slug, name, description, theme, rule_type, month, day, start_offset_days, end_offset_days, greeting_title, greeting_message, display_mode, priority)
values
 ('christmas','Christmas','Christmas season','christmas','fixed',12,25,-7,2,
  'Merry Christmas!','HealthFlow wishes you and your team a joyful festive season. Thank you for being part of our journey.','once',50),
 ('new_year','New Year','New Year celebration','new_year','fixed',1,1,-2,3,
  'Happy New Year!','Thank you for growing with HealthFlow. Here''s to another year of better healthcare management.','once',60),
 ('easter','Easter','Good Friday to Easter Monday','easter','easter',null,null,-2,1,
  'Happy Easter!','May this season bring renewed hope, peace and joy. Thank you for choosing HealthFlow.','once',50),
 ('ghana_independence_day','Ghana Independence Day','6 March','independence_day','fixed',3,6,-2,1,
  'Happy Independence Day, Ghana!','Celebrating our freedom, unity and progress.','once',70)
on conflict (slug) do nothing;

notify pgrst, 'reload schema';
commit;
