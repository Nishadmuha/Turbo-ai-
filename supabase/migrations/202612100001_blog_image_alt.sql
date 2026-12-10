-- Compatibility for installations using the optional Supabase CMS provider.
alter table public.cms_entries
  add column if not exists hero_image_alt text not null default '';
