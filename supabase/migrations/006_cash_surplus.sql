-- Novo campo manual, sem modificar valores ou históricos já existentes.
-- Competências antigas recebem a linha somente ao salvar uma conferência aberta.
alter table competency_field_values drop constraint competency_field_values_field_key_check;
alter table competency_field_values add constraint competency_field_values_field_key_check
check (field_key in (
  'vendas_mercadorias','vendas_servicos','debito_icms','debito_ipi',
  'debito_pis','debito_cofins','debito_iss','compras','despesas',
  'icms','ipi','pis','cofins','iss','irpj','csll','cpp',
  'credito_icms','credito_ipi','credito_pis','credito_cofins','folga_caixa'
));
