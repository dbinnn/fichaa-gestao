-- Aplicabilidade do IPI ausente nas planilhas não equivale a não aplicável.
alter table companies add column ipi_review_required boolean not null default false;
alter table companies add column import_source jsonb;
alter table companies add constraint companies_ipi_pending_consistent check (not (ipi_review_required and has_ipi));

create function ensure_company_ipi_confirmed() returns trigger language plpgsql as $$
begin
  if exists(select 1 from companies where id=new.company_id and ipi_review_required) then
    raise exception 'Confirme a aplicabilidade do IPI no cadastro da empresa antes de abrir a competência.';
  end if;
  return new;
end;
$$;
create trigger competency_company_ipi_confirmed before insert on competencies
for each row execute function ensure_company_ipi_confirmed();
