// @vitest-environment node
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('returns non-retryable conflicts while preserving success, security and grants', async () => {
  const db = new PGlite()
  try {
    await db.exec('create role authenticated')
    const signatures = [
      ['correct_nhis_claim_privileged', 'uuid,jsonb,jsonb,jsonb,text,timestamptz', "null,null,null,null,null,null"],
      ['record_nhis_cxf_export', 'uuid[],jsonb,text,text', 'null,null,null,null'],
      ['repair_nhis_claim_medicine_durations', 'jsonb', 'null'],
    ]
    for (const [name, args] of signatures) {
      await db.exec(`create function public.${name}(${args}) returns text language plpgsql security definer set search_path=public,pg_catalog as $$
        begin
          if $1 is null then raise exception 'Reviewed data changed' using errcode = '40001'; end if;
          return 'unchanged success';
        end $$;
        revoke all on function public.${name}(${args}) from public;
        grant execute on function public.${name}(${args}) to authenticated;`)
    }
    const before = (await db.query("select proname,proacl,prosecdef,proconfig from pg_proc where proname in ('correct_nhis_claim_privileged','record_nhis_cxf_export','repair_nhis_claim_medicine_durations') order by proname")).rows
    const migration = readFileSync('supabase/migrations/20261031080000_stop_nhis_business_conflict_retries.sql','utf8')
    await db.exec(migration)
    await db.exec(migration)
    for (const [name, , args] of signatures) {
      await expect(db.query(`select public.${name}(${args})`)).rejects.toMatchObject({ code: 'PT409', message: 'Reviewed data changed' })
    }
    expect((await db.query("select public.repair_nhis_claim_medicine_durations('{}') as result")).rows[0].result).toBe('unchanged success')
    expect((await db.query("select proname,proacl,prosecdef,proconfig from pg_proc where proname in ('correct_nhis_claim_privileged','record_nhis_cxf_export','repair_nhis_claim_medicine_durations') order by proname")).rows).toEqual(before)
  } finally { await db.close() }
}, 30000)
