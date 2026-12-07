-- Keep the origin of user-authorized zero/previous-month supplements separate
-- from PDF extraction. Existing values, confirmations and history are unchanged.
alter table competency_field_values add column automatic_fill jsonb
  check (automatic_fill is null or
    (jsonb_typeof(automatic_fill)='object' and coalesce(automatic_fill->>'kind' in ('zero','previous_month'),false)));
