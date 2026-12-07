import type pg from "pg";
export async function reportRows(
  db: Pick<pg.Pool, "query">,
  company: string,
  year: number,
) {
  return (
    await db.query(
      `select c.*,current_state.validation_method, p.full_name collaborator_name,
    coalesce((select jsonb_object_agg(f.field_key,f.automatic_fill) from competency_field_values f where f.competency_id=c.id and f.automatic_fill is not null),'{}'::jsonb) automatic_fills,
    coalesce(editor.user_id,creator.user_id) collaborator_id,
    case when editor.user_id is not null then 'conferencia' when creator.user_id is not null then 'abertura' else 'nao_informado' end collaborator_source
    from vw_monthly_ficha_gestao c
    join competencies current_state on current_state.id=c.id
    left join lateral (select f.confirmed_by user_id from competency_field_values f
      where f.competency_id=c.id and f.confirmed_by is not null and f.confirmed_at is not null and f.source_type<>'system'
      order by f.confirmed_at desc,f.updated_at desc,f.id limit 1) editor on true
    left join lateral (select a.user_id from audit_logs a where a.competency_id=c.id and a.entity_type='competencies' and a.entity_id=c.id and a.action='INSERT' order by a.created_at,a.id limit 1) creator on true
    left join profiles p on p.id=coalesce(editor.user_id,creator.user_id)
    where c.company_id=$1 and c.year=$2 order by c.month`,
      [company, year],
    )
  ).rows;
}
