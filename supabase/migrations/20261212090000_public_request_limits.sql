-- Limits how often one visitor can call the public sign-up and customer order actions.
-- Only the edge functions (service role) can use it. Keys arrive already hashed, so no raw
-- address or email is stored. Counts are kept per time window and old windows are cleaned up.
begin;

create table if not exists public.public_request_limits (
  bucket text not null,
  key_hash text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, key_hash, window_start)
);

alter table public.public_request_limits enable row level security;
revoke all on table public.public_request_limits from public, anon, authenticated;

create or replace function public.consume_public_rate_limit(
  p_bucket text,
  p_key_hash text,
  p_max integer,
  p_window_seconds integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  window_begin timestamptz;
  used integer;
begin
  if coalesce(p_bucket, '') = '' or coalesce(p_key_hash, '') = '' or p_max < 1 or p_window_seconds < 1 then
    raise exception 'Invalid rate limit request.';
  end if;

  window_begin := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);

  insert into public.public_request_limits as limits (bucket, key_hash, window_start, hits)
  values (p_bucket, p_key_hash, window_begin, 1)
  on conflict (bucket, key_hash, window_start)
  do update set hits = limits.hits + 1
  returning hits into used;

  if random() < 0.02 then
    delete from public.public_request_limits where window_start < now() - interval '2 days';
  end if;

  return used <= p_max;
end;
$$;

revoke all on function public.consume_public_rate_limit(text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_public_rate_limit(text, text, integer, integer) to service_role;

commit;
