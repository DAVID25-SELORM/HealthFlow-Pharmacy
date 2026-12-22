-- More occasions: a "set weekday of a month" rule (Mother's Day, Father's Day, Farmers' Day) and a reminder flag for dates an admin must confirm.
begin;

alter table public.festive_celebrations drop constraint if exists festive_celebrations_rule_type_check;
alter table public.festive_celebrations add constraint festive_celebrations_rule_type_check
  check (rule_type in ('fixed','easter','dated','weekday'));
alter table public.festive_celebrations
  add column if not exists weekday int check (weekday between 0 and 6),
  add column if not exists nth int check (nth in (1,2,3,4,-1)),
  add column if not exists needs_confirmation boolean not null default false;
alter table public.festive_celebrations drop constraint if exists festive_celebrations_weekday_rule;
alter table public.festive_celebrations add constraint festive_celebrations_weekday_rule
  check (rule_type <> 'weekday' or (month is not null and weekday is not null and nth is not null));

insert into public.festive_celebrations
 (slug, name, description, theme, rule_type, month, day, weekday, nth, start_offset_days, end_offset_days, start_date, end_date,
  greeting_title, greeting_message, display_mode, priority, needs_confirmation)
values
 ('valentines_day','Valentine''s Day','14 February','valentines','fixed',2,14,null,null,-1,0,null,null,
  'Happy Valentine''s Day!','Wishing you and your team a day full of care and kindness. Thank you for choosing HealthFlow.','once',30,false),
 ('world_health_day','World Health Day','7 April','health_day','fixed',4,7,null,null,0,0,null,null,
  'Happy World Health Day!','Thank you for keeping your community healthy every single day.','once',30,false),
 ('international_nurses_day','International Nurses Day','12 May','health_day','fixed',5,12,null,null,0,0,null,null,
  'Happy International Nurses Day!','Thank you to every nurse for the care, patience and dedication you bring to your patients.','once',30,false),
 ('world_pharmacists_day','World Pharmacists Day','25 September','health_day','fixed',9,25,null,null,0,0,null,null,
  'Happy World Pharmacists Day!','Thank you to every pharmacist for the care and expertise you bring to your community.','once',30,false),
 ('mothers_day','Mother''s Day','Second Sunday of May','mothers_day','weekday',5,null,0,2,-1,0,null,null,
  'Happy Mother''s Day!','Wishing every mother a day of love and appreciation. Thank you for all you do.','once',40,false),
 ('fathers_day','Father''s Day','Third Sunday of June','fathers_day','weekday',6,null,0,3,-1,0,null,null,
  'Happy Father''s Day!','Wishing every father a day of joy and appreciation. Thank you for all you do.','once',40,false),
 ('republic_day','Republic Day','1 July','independence_day','fixed',7,1,null,null,0,0,null,null,
  'Happy Republic Day, Ghana!','Proud of our nation and the progress we build together.','once',70,false),
 ('founders_day','Founders'' Day','4 August','independence_day','fixed',8,4,null,null,0,0,null,null,
  'Happy Founders'' Day, Ghana!','Honouring the leaders who laid the foundation for our nation.','once',70,false),
 ('farmers_day','National Farmers'' Day','First Friday of December','generic','weekday',12,null,5,1,0,0,null,null,
  'Happy Farmers'' Day!','Thank you to the farmers who feed our nation and keep our communities healthy.','once',40,false),
 ('eid_al_fitr_2027','Eid al-Fitr 2027','Expected date. Confirm after the moon sighting.','eid','dated',null,null,null,null,0,0,'2027-03-09','2027-03-10',
  'Eid Mubarak!','Wishing you and your loved ones peace, joy and blessings. Thank you for being part of HealthFlow.','once',45,true),
 ('eid_al_adha_2027','Eid al-Adha 2027','Expected date. Confirm after the moon sighting.','eid','dated',null,null,null,null,0,0,'2027-05-16','2027-05-17',
  'Eid al-Adha Mubarak!','Wishing you and your loved ones peace, joy and blessings. Thank you for being part of HealthFlow.','once',45,true)
on conflict (slug) do nothing;

notify pgrst, 'reload schema';
commit;
