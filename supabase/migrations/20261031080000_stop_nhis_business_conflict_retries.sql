-- Business conflicts require a fresh user review, never a transaction retry.
-- Preserve the deployed function bodies, security settings and grants.
begin;
do $patch$
declare
  signature text;
  definition text;
  old_code text := 'errcode = ''40001''';
  new_code text := 'errcode = ''PT409''';
begin
  foreach signature in array array[
    'public.correct_nhis_claim_privileged(uuid,jsonb,jsonb,jsonb,text,timestamptz)',
    'public.record_nhis_cxf_export(uuid[],jsonb,text,text)',
    'public.repair_nhis_claim_medicine_durations(jsonb)'
  ] loop
    definition := pg_get_functiondef(signature::regprocedure);
    if (length(definition)-length(replace(definition,old_code,'')))/length(old_code) = 1 then
      execute replace(definition,old_code,new_code);
    elsif position(old_code in definition) = 0 and position(new_code in definition) > 0 then
      null; -- Already applied.
    else
      raise exception 'Unexpected conflict definition in %; inspect before applying.', signature;
    end if;
  end loop;
end $patch$;
notify pgrst, 'reload schema';
commit;
