-- Lets a pharmacy choose to export its NHIS claims without prescription files.
-- Off by default, so every existing pharmacy keeps today's behaviour until an admin
-- or pharmacist switches it on in Settings. Purely additive.
begin;

alter table public.nhia_configuration
  add column if not exists export_without_prescription_attachments boolean not null default false;

comment on column public.nhia_configuration.export_without_prescription_attachments is
  'When true, NHIS claim exports leave prescription files out and do not require them.';

commit;
