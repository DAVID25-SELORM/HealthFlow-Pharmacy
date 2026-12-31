-- Narrow, audited "attach a scanned prescription" action for NHIS claims.
--
-- Why: attaching a prescription through the full privileged correction re-saves the whole claim
-- (medicines and services too). For bulk attaching of scanned prescriptions that is slow and
-- needlessly risky. This function changes ONLY the attachment fields of one claim.
--
-- Rules (all enforced here, not only in the app):
--   * signed-in, active Admin or Claims Officer of the claim's own organization;
--   * optimistic lock: p_expected_updated_at must equal the claim's current updated_at;
--   * never overwrites: refuses a claim that already has any attachment;
--   * refuses a claim that was already submitted / paid / approved / accepted;
--   * the file must already exist in the nhis-prescriptions bucket, under
--     <organization id>/.../<claim id>/..., be a PDF/JPEG/PNG and be 1 byte to 3 MB;
--   * marks the attachment as a verified prescription, recording the signed-in user and time
--     (the caller states they checked it; the tool never ticks this on its own);
--   * writes one history row per changed field in nhis_claim_corrections.
-- It does NOT write the base64 CLAIM-it copy: exports build their link from the stored file path.
--
-- Rollback: drop function public.attach_nhis_claim_prescription_privileged(uuid, text, text, text, bigint, timestamptz);

create or replace function public.attach_nhis_claim_prescription_privileged(
  p_claim_id uuid,
  p_file_path text,
  p_file_name text,
  p_file_type text,
  p_file_size bigint,
  p_expected_updated_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid := auth.uid();
  v_actor_role text;
  v_claim public.nhis_claims%rowtype;
  v_now timestamptz := clock_timestamp();
  v_reason constant text := 'Scanned prescription attached and verified';
  v_audit_count integer := 0;
  v_path text := nullif(btrim(coalesce(p_file_path, '')), '');
  v_name text := nullif(btrim(coalesce(p_file_name, '')), '');
  v_type text := lower(nullif(btrim(coalesce(p_file_type, '')), ''));
begin
  if v_actor_id is null then
    raise exception 'Authentication is required.' using errcode = '42501';
  end if;
  if p_expected_updated_at is null then
    raise exception 'Expected updated_at is required.' using errcode = '22023';
  end if;
  if v_path is null or v_name is null or v_type is null or p_file_size is null then
    raise exception 'File path, name, type and size are required.' using errcode = '22023';
  end if;
  if v_type not in ('application/pdf', 'image/jpeg', 'image/png') then
    raise exception 'The prescription file must be a PDF, JPEG or PNG.' using errcode = '22023';
  end if;
  if p_file_size < 1 or p_file_size > 3 * 1024 * 1024 then
    raise exception 'The prescription file must be between 1 byte and 3 MB.' using errcode = '22023';
  end if;
  if v_path = 'null' or v_path = 'undefined' or position('..' in v_path) > 0 then
    raise exception 'Invalid prescription file path.' using errcode = '22023';
  end if;

  select case
    when u.role = 'admin' or 'admin' = any(u.assigned_roles) then 'admin'
    when u.role = 'claims_officer' or 'claims_officer' = any(u.assigned_roles) then 'claims_officer'
    else null
  end
  into v_actor_role
  from public.users u
  where u.id = v_actor_id and u.is_active = true;

  if v_actor_role is null then
    raise exception 'Only an Admin or Claims Officer can attach a prescription to a claim.' using errcode = '42501';
  end if;

  select * into v_claim
  from public.nhis_claims c
  where c.id = p_claim_id
    and c.organization_id = public.user_organization_id()
    and exists (
      select 1 from public.users u
      where u.id = v_actor_id and u.is_active = true
        and u.organization_id = c.organization_id
    )
  for update;

  if not found then
    raise exception 'NHIS claim not found or access denied.' using errcode = '42501';
  end if;
  if v_claim.updated_at is distinct from p_expected_updated_at then
    raise exception 'This claim was modified by another user. Reload the latest version before saving.'
      using errcode = '40001';
  end if;
  if lower(coalesce(v_claim.status, '')) in ('submitted', 'paid', 'approved', 'accepted') then
    raise exception 'This claim has already been externally submitted or finalized and cannot be changed.'
      using errcode = '55000';
  end if;
  if nullif(btrim(coalesce(v_claim.prescription_file_path, '')), '') is not null
     or nullif(btrim(coalesce(v_claim.prescription_file_url, '')), '') is not null
     or nullif(btrim(coalesce(v_claim.claimit_attachment_base64, '')), '') is not null then
    raise exception 'This claim already has an attachment. It was not replaced.' using errcode = '55000';
  end if;

  -- The path must sit under this claim's own folder: <organization>/.../<claim>/<file>
  if v_path not like (v_claim.organization_id::text || '/%/' || v_claim.id::text || '/%') then
    raise exception 'The prescription file path does not belong to this claim.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'nhis-prescriptions' and o.name = v_path
  ) then
    raise exception 'The prescription file was not found in storage. Upload it first.' using errcode = '22023';
  end if;

  update public.nhis_claims set
    prescription_file_path = v_path,
    prescription_file_name = v_name,
    prescription_file_type = v_type,
    prescription_file_size = p_file_size,
    prescription_document_type = 'prescription',
    prescription_verified = true,
    prescription_verified_by = v_actor_id,
    prescription_verified_at = v_now,
    updated_at = v_now
  where id = v_claim.id;

  insert into public.nhis_claim_corrections (
    claim_id, organization_id, actor_user_id, actor_role, field_name, previous_value, new_value, reason
  )
  select v_claim.id, v_claim.organization_id, v_actor_id, v_actor_role, f.field_name, f.previous_value, f.new_value, v_reason
  from (values
    ('prescription_file_path', to_jsonb(v_claim.prescription_file_path), to_jsonb(v_path)),
    ('prescription_file_name', to_jsonb(v_claim.prescription_file_name), to_jsonb(v_name)),
    ('prescription_file_type', to_jsonb(v_claim.prescription_file_type), to_jsonb(v_type)),
    ('prescription_file_size', to_jsonb(v_claim.prescription_file_size), to_jsonb(p_file_size)),
    ('prescription_document_type', to_jsonb(v_claim.prescription_document_type), to_jsonb('prescription'::text)),
    ('prescription_verified', to_jsonb(v_claim.prescription_verified), to_jsonb(true))
  ) as f(field_name, previous_value, new_value)
  where f.previous_value is distinct from f.new_value;
  get diagnostics v_audit_count = row_count;

  return jsonb_build_object(
    'claim_id', v_claim.id,
    'updated_at', v_now,
    'audit_rows', v_audit_count
  );
end;
$$;

revoke all on function public.attach_nhis_claim_prescription_privileged(uuid, text, text, text, bigint, timestamptz)
  from public, anon;
grant execute on function public.attach_nhis_claim_prescription_privileged(uuid, text, text, text, bigint, timestamptz)
  to authenticated;

comment on function public.attach_nhis_claim_prescription_privileged(uuid, text, text, text, bigint, timestamptz) is
  'Attaches one already-uploaded scanned prescription to an NHIS claim that has no attachment. Admin/Claims Officer only, optimistic lock, history rows written, never overwrites.';
