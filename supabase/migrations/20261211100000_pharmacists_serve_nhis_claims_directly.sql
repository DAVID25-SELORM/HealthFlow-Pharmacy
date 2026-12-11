-- Owner decision: pharmacists may serve an NHIS claim directly, as Claims Officers and administrators do.
-- Only the role check inside serve_nhis_claim_direct changes; the tenant, CCC, status and quantity checks stay.
begin;
do $$
declare
  definition text;
  changed text;
begin
  select replace(pg_get_functiondef('public.serve_nhis_claim_direct(uuid)'::regprocedure), E'\r', '') into definition;
  changed := regexp_replace(
    definition,
    '''admin'', ''super_admin'', ''claims_officer''',
    '''admin'', ''super_admin'', ''claims_officer'', ''pharmacist''',
    'g');
  changed := replace(changed,
    'Only a Claims Officer or administrator can serve this claim directly.',
    'Only a pharmacist, Claims Officer or administrator can serve this claim directly.');
  if position('''pharmacist''' in definition) > 0 then
    return;
  end if;
  if changed = definition then
    raise exception 'serve_nhis_claim_direct has an unexpected role check; nothing was changed.';
  end if;
  execute changed;
end;
$$;
notify pgrst, 'reload schema';
commit;
