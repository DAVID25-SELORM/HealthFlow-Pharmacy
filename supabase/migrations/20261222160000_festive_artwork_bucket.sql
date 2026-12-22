-- Public picture folder for festive artwork. Anyone can see the pictures (the sign-in page needs them); only platform administrators can add or remove.
begin;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('festive-artwork','festive-artwork',true,524288,array['image/png','image/jpeg','image/webp','image/svg+xml'])
on conflict (id) do update set public = true, file_size_limit = 524288,
  allowed_mime_types = array['image/png','image/jpeg','image/webp','image/svg+xml'];

drop policy if exists festive_artwork_read on storage.objects;
create policy festive_artwork_read on storage.objects for select to anon, authenticated using (bucket_id = 'festive-artwork');
drop policy if exists festive_artwork_write on storage.objects;
create policy festive_artwork_write on storage.objects for insert to authenticated
  with check (bucket_id = 'festive-artwork' and public.festive_is_admin());
drop policy if exists festive_artwork_update on storage.objects;
create policy festive_artwork_update on storage.objects for update to authenticated
  using (bucket_id = 'festive-artwork' and public.festive_is_admin()) with check (bucket_id = 'festive-artwork' and public.festive_is_admin());
drop policy if exists festive_artwork_delete on storage.objects;
create policy festive_artwork_delete on storage.objects for delete to authenticated
  using (bucket_id = 'festive-artwork' and public.festive_is_admin());
commit;
