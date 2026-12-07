-- Store the origin of an unconfirmed previous-month prefill. Existing money,
-- confirmations, documents and audit entries are unchanged.
alter table competency_field_values add column carry_forward jsonb;
alter table competency_field_values add constraint carry_forward_object
  check (carry_forward is null or jsonb_typeof(carry_forward) = 'object');
