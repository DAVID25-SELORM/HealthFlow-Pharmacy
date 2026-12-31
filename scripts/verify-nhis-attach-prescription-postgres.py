"""Disposable container only (--network none). Verifies attach_nhis_claim_prescription_privileged.

The claims table is a small stand-in with only the columns the function touches, so this checks
the function's own rules (who may call it, never overwrite, lock, path, file rules, history rows).
Triggers on the real claims table are not part of this check.

  docker run -d --rm --name hf-attach-rx --network none -e POSTGRES_PASSWORD=x \
    public.ecr.aws/supabase/postgres:17.6.1.171
  python scripts/verify-nhis-attach-prescription-postgres.py
  docker stop hf-attach-rx
"""
import subprocess
from pathlib import Path

C = 'hf-attach-rx'
D = 'attach_rx_check'
MIGRATION = Path(__file__).resolve().parents[1] / 'supabase/migrations/20261231120000_attach_nhis_claim_prescription_privileged.sql'

ORG = '00000000-0000-0000-0000-0000000000a1'
ORG2 = '00000000-0000-0000-0000-0000000000a2'
ADMIN = '00000000-0000-0000-0000-00000000b001'
OFFICER = '00000000-0000-0000-0000-00000000b002'
SALES = '00000000-0000-0000-0000-00000000b003'
OTHER_ORG_ADMIN = '00000000-0000-0000-0000-00000000b004'
INACTIVE = '00000000-0000-0000-0000-00000000b005'


def command(db=D):
    return ['docker', 'exec', '-i', C, 'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db]


def sql(q, ok=True, db=D, expect=None):
    r = subprocess.run(command(db), input=q, text=True, capture_output=True, timeout=60)
    if ok and r.returncode:
        raise AssertionError(r.stderr)
    if not ok:
        assert r.returncode, 'Expected rejection for: ' + q[:100]
        if expect:
            assert expect.lower() in r.stderr.lower(), f'Expected "{expect}" in: {r.stderr}'
    return r.stdout.strip() if ok else r.stderr


def claim(n):
    return f'00000000-0000-0000-0000-0000000c{n:04d}'


def call(user, claim_id, path, name='NOV_0001.pdf', ftype='application/pdf', size=400000, expected=None, ok=True, expect=None):
    current = sql("select updated_at from public.nhis_claims where id = '%s';" % claim_id)
    exp = "'%s'::timestamptz" % (expected or current)
    uid = "set request.jwt.claim.sub = '%s';" % user if user else "reset request.jwt.claim.sub;"
    return sql(f"""
set role authenticated;
{uid}
select public.attach_nhis_claim_prescription_privileged(
  '{claim_id}', '{path}', '{name}', '{ftype}', {size}, {exp});
""", ok=ok, expect=expect)


sql('drop database if exists ' + D + ';', db='postgres')
sql('create database ' + D + ';', db='postgres')
sql("""
create schema if not exists auth;
create schema if not exists storage;
create or replace function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
end $$;
create table public.organizations (id uuid primary key);
create table public.users (
  id uuid primary key, organization_id uuid, role text, assigned_roles text[] default '{}', is_active boolean default true);
create function public.user_organization_id() returns uuid language sql stable security definer as
  $$ select organization_id from public.users where id = auth.uid() $$;
create table public.nhis_claims (
  id uuid primary key, organization_id uuid not null, status text, updated_at timestamptz not null default now(),
  prescription_file_path text, prescription_file_url text, prescription_file_name text,
  prescription_file_type text, prescription_file_size bigint, prescription_document_type text,
  prescription_verified boolean not null default false, prescription_verified_by uuid,
  prescription_verified_at timestamptz, claimit_attachment_base64 text);
create table public.nhis_claim_corrections (
  id uuid primary key default gen_random_uuid(), claim_id uuid not null, organization_id uuid not null,
  actor_user_id uuid not null, actor_role text not null, field_name text not null,
  previous_value jsonb, new_value jsonb, reason text not null, created_at timestamptz not null default now());
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text);
grant usage on schema auth, storage to authenticated, anon;
grant execute on function auth.uid() to authenticated, anon;
grant execute on function public.user_organization_id() to authenticated, anon;
grant select on storage.objects to authenticated;
insert into public.organizations values ('%(o1)s'), ('%(o2)s');
insert into public.users (id, organization_id, role, assigned_roles, is_active) values
  ('%(admin)s', '%(o1)s', 'admin', '{}', true),
  ('%(officer)s', '%(o1)s', 'cashier', '{claims_officer}', true),
  ('%(sales)s', '%(o1)s', 'salesperson', '{}', true),
  ('%(other)s', '%(o2)s', 'admin', '{}', true),
  ('%(inactive)s', '%(o1)s', 'admin', '{}', false);
""" % dict(o1=ORG, o2=ORG2, admin=ADMIN, officer=OFFICER, sales=SALES, other=OTHER_ORG_ADMIN, inactive=INACTIVE))

sql(MIGRATION.read_text(encoding='utf-8'))

# Seven claims, each with a stored file at the right place (except claim 6).
rows = []
for n in range(1, 10):
    status = "'submitted'" if n == 7 else "'served'"
    rows.append(f"('{claim(n)}', '{ORG}', {status}, now() - interval '1 hour')")
sql('insert into public.nhis_claims (id, organization_id, status, updated_at) values ' + ','.join(rows) + ';')
sql(f"update public.nhis_claims set prescription_file_path = 'old/path.pdf' where id = '{claim(8)}';")
sql(f"update public.nhis_claims set claimit_attachment_base64 = 'AAAA' where id = '{claim(9)}';")
for n in (1, 2, 3, 4, 5, 7, 8, 9):
    sql(f"insert into storage.objects (bucket_id, name) values ('nhis-prescriptions', '{ORG}/2026-11/{claim(n)}/f.pdf');")


def path(n):
    return f'{ORG}/2026-11/{claim(n)}/f.pdf'


# 1. Success as Admin.
before = sql(f"select updated_at from public.nhis_claims where id = '{claim(1)}';")
out = call(ADMIN, claim(1), path(1))
assert '"audit_rows": 6' in out, out
row = sql(f"select prescription_file_path, prescription_file_name, prescription_file_type, prescription_file_size, "
          f"prescription_document_type, prescription_verified, prescription_verified_by, "
          f"(prescription_verified_at is not null), (updated_at > '{before}') "
          f"from public.nhis_claims where id = '{claim(1)}';")
assert row == f'{path(1)}|NOV_0001.pdf|application/pdf|400000|prescription|t|{ADMIN}|t|t', row
assert sql(f"select count(*) from public.nhis_claim_corrections where claim_id = '{claim(1)}' and actor_user_id = '{ADMIN}';") == '6'
assert sql("select count(*) from public.nhis_claims where claimit_attachment_base64 is not null and id = '%s';" % claim(1)) == '0'

# 2. Second attach on the same claim never overwrites (even with the new, correct lock value).
call(ADMIN, claim(1), path(1), ok=False, expect='already has an attachment')
# 2b. Existing file path / existing base64 copy also refuse.
call(ADMIN, claim(8), path(8), ok=False, expect='already has an attachment')
call(ADMIN, claim(9), path(9), ok=False, expect='already has an attachment')

# 3. Stale lock value.
call(ADMIN, claim(2), path(2), expected='2000-01-01 00:00:00+00', ok=False, expect='modified by another user')

# 4. Claims officer through assigned roles is allowed; salesperson, inactive, other org, no user are not.
call(OFFICER, claim(2), path(2))
call(SALES, claim(3), path(3), ok=False, expect='Only an Admin or Claims Officer')
call(INACTIVE, claim(3), path(3), ok=False, expect='Only an Admin or Claims Officer')
call(OTHER_ORG_ADMIN, claim(3), path(3), ok=False, expect='not found or access denied')
call(None, claim(3), path(3), ok=False, expect='Authentication is required')

# 5. Path rules: another claim's folder, another organization's folder, traversal, missing object (claim 6).
call(ADMIN, claim(3), path(4), ok=False, expect='does not belong to this claim')
call(ADMIN, claim(3), f'{ORG2}/2026-11/{claim(3)}/f.pdf', ok=False, expect='does not belong to this claim')
call(ADMIN, claim(3), f'{ORG}/2026-11/../{claim(3)}/f.pdf', ok=False, expect='Invalid prescription file path')
call(ADMIN, claim(6), path(6), ok=False, expect='not found in storage')

# 6. File rules.
call(ADMIN, claim(3), path(3), ftype='application/zip', ok=False, expect='PDF, JPEG or PNG')
call(ADMIN, claim(3), path(3), size=3 * 1024 * 1024 + 1, ok=False, expect='between 1 byte and 3 MB')
call(ADMIN, claim(3), path(3), size=0, ok=False, expect='between 1 byte and 3 MB')

# 7. Submitted claim is refused.
call(ADMIN, claim(7), path(7), ok=False, expect='already been externally submitted')

# 8. Failed attempts left no trace on those claims.
assert sql(f"select count(*) from public.nhis_claims where id in ('{claim(3)}','{claim(6)}','{claim(7)}') and prescription_file_path is not null;") == '0'
assert sql(f"select count(*) from public.nhis_claim_corrections where claim_id in ('{claim(3)}','{claim(6)}','{claim(7)}');") == '0'

# 9. Anonymous users cannot run it; signed-in users can.
assert sql("select has_function_privilege('anon', 'public.attach_nhis_claim_prescription_privileged(uuid,text,text,text,bigint,timestamptz)', 'execute');") == 'f'
assert sql("select has_function_privilege('authenticated', 'public.attach_nhis_claim_prescription_privileged(uuid,text,text,text,bigint,timestamptz)', 'execute');") == 't'

print('attach_nhis_claim_prescription_privileged: all checks passed')
