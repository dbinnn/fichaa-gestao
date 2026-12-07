-- Ciclo de acessos sem apagar os perfis referenciados no histórico fiscal.
alter table profiles
  add column version integer not null default 1,
  add column deleted_at timestamptz,
  add column deleted_by uuid references profiles(id),
  add column delete_reason text,
  add column auth_deleted_at timestamptz;
alter table profiles add constraint profiles_deleted_inactive check (deleted_at is null or not is_active);
alter table profiles add constraint profiles_auth_deleted_consistent check (auth_deleted_at is null or deleted_at is not null);
alter table profiles drop constraint profiles_email_key;
create unique index profiles_live_email on profiles(lower(email)) where deleted_at is null;
create or replace function active_fiscal_user() returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from profiles where id=auth.uid() and is_active and deleted_at is null)
$$;
