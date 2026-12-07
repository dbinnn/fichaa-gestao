-- Simples Nacional: campo exclusivo do DAS, sem alterar valores existentes.
-- Competências abertas antigas são preparadas pela API com usuário e auditoria.
alter table competency_field_values drop constraint competency_field_values_field_key_check;
alter table competency_field_values add constraint competency_field_values_field_key_check
check (field_key in (
  'vendas_mercadorias','vendas_servicos','debito_icms','debito_ipi',
  'debito_pis','debito_cofins','debito_iss','compras','despesas',
  'icms','ipi','pis','cofins','iss','irpj','csll','cpp',
  'credito_icms','credito_ipi','credito_pis','credito_cofins','folga_caixa','imposto_das'
));
-- O fluxo próprio do Simples não depende da revisão de IPI usada nos demais.
create or replace function ensure_company_ipi_confirmed() returns trigger language plpgsql as $$
begin
  if new.tax_regime <> 'simples_nacional' and exists(select 1 from companies where id=new.company_id and ipi_review_required) then
    raise exception 'Confirme a aplicabilidade do IPI no cadastro da empresa antes de abrir a competência.';
  end if;
  return new;
end;
$$;
