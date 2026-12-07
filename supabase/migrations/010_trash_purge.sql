-- Purga explícita da lixeira; conserva a auditoria imutável por UUID histórico.
-- IDs de registros apagados continuam nos logs, sem FK para o cadastro removido.
alter table audit_logs drop constraint audit_logs_company_id_fkey;
alter table audit_logs drop constraint audit_logs_competency_id_fkey;

create table storage_cleanup_jobs (
  id uuid primary key default gen_random_uuid(),
  storage_path text not null unique,
  requested_by uuid not null references profiles(id),
  status text not null default 'pending' check (status in ('pending','processing','done')),
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  retry_at timestamptz not null default now(),
  locked_until timestamptz,
  claim_token uuid,
  finished_at timestamptz,
  last_error text
);
create index storage_cleanup_pending on storage_cleanup_jobs(status,retry_at);
alter table storage_cleanup_jobs enable row level security;
revoke all on storage_cleanup_jobs from anon,authenticated;

create or replace function protect_and_audit() returns trigger language plpgsql as $$
declare rowdata jsonb; beforedata jsonb; cid uuid; comp uuid; actor uuid; st competency_status; can_purge boolean;
begin
 actor:=nullif(current_setting('app.actor',true),'')::uuid;
 if actor is null or not exists(select 1 from profiles where id=actor and is_active and deleted_at is null) then raise exception 'Operação exige usuário ativo';end if;
 if TG_OP='DELETE' then
  if current_setting('app.purge_trash',true) is distinct from 'on'
     or not exists(select 1 from profiles where id=actor and role='administrador' and is_active and deleted_at is null)
     or length(trim(coalesce(current_setting('app.reason',true),'')))<10 then
    raise exception 'Exclusão definitiva exige administrador e confirmação da lixeira';
  end if;
  rowdata:=to_jsonb(OLD);
  if TG_TABLE_NAME='companies' then
    comp:=OLD.id; can_purge:=OLD.deleted_at is not null;
  elsif TG_TABLE_NAME='competencies' then
    cid:=OLD.id; comp:=OLD.company_id; can_purge:=OLD.deleted_at is not null;
  else
    if TG_TABLE_NAME='competency_document_versions' then
      select competency_id into cid from competency_documents where id=OLD.competency_document_id;
    else cid:=(rowdata->>'competency_id')::uuid;end if;
    select company_id,deleted_at is not null into comp,can_purge from competencies where id=cid;
  end if;
  if can_purge is distinct from true then raise exception 'Somente registros da lixeira podem ser apagados definitivamente';end if;
  insert into audit_logs(user_id,company_id,competency_id,entity_type,entity_id,action,old_value,new_value,reason)
    values(actor,comp,cid,TG_TABLE_NAME,(rowdata->>'id')::uuid,'DELETE',rowdata,null,current_setting('app.reason',true));
  return OLD;
 end if;
 rowdata:=to_jsonb(NEW);beforedata:=case when TG_OP='UPDATE' then to_jsonb(OLD) else null end;
 if TG_TABLE_NAME='companies' then comp:=NEW.id;
 elsif TG_TABLE_NAME='competencies' then cid:=NEW.id;comp:=NEW.company_id;
 elsif TG_TABLE_NAME='competency_document_versions' then select competency_id into cid from competency_documents where id=NEW.competency_document_id;
 else cid:=(rowdata->>'competency_id')::uuid;end if;
 if cid is not null and TG_TABLE_NAME<>'competencies' then
 select status,company_id into st,comp from competencies where id=cid for update;
 if st='fechada' then raise exception 'Reabra a competência antes de editar';end if;
 end if;
 if TG_TABLE_NAME='competencies' and TG_OP='UPDATE' and beforedata->>'status'='fechada' then
 if rowdata->>'status'<>'em_preenchimento' or nullif(trim(rowdata->>'reopen_reason'),'') is null or not exists(select 1 from profiles where id=actor and role in ('administrador','supervisor')) then raise exception 'Reabertura exige supervisor e motivo';end if;
 end if;
 if TG_TABLE_NAME='competency_field_values' and rowdata->>'source_document_version_id' is not null and not exists(select 1 from competency_document_versions v join competency_documents d on d.id=v.competency_document_id where v.id=(rowdata->>'source_document_version_id')::uuid and d.competency_id=(rowdata->>'competency_id')::uuid) then raise exception 'Documento de outra competência';end if;
 insert into audit_logs(user_id,company_id,competency_id,entity_type,entity_id,action,old_value,new_value,reason) values(actor,comp,cid,TG_TABLE_NAME,(rowdata->>'id')::uuid,TG_OP,beforedata,rowdata,nullif(current_setting('app.reason',true),''));
 return NEW;
end $$;
