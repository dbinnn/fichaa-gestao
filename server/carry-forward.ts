import type pg from "pg";
import { carryFields, previousPeriod } from "../shared/carry-forward.js";
export async function copyPreviousValues(
  db: Pick<pg.PoolClient, "query">,
  actor: string,
  c: any,
  selection?: string[],
) {
  const period = previousPeriod(c.year, c.month);
  const allowed = carryFields(c.tax_regime, c.ipi_applicable);
  const keys = selection
    ? allowed.filter((k) => selection.includes(k))
    : allowed;
  const result = {
    copied: [] as string[],
    previous: period,
    source_competency_id: null as string | null,
  };
  if (!keys.length || ["fechada", "conferida"].includes(c.status))
    return result;
  const source = (
    await db.query(
      `select p.id,p.tax_regime,f.field_key,f.confirmed_value,f.confirmed_at
     from competencies p join companies co on co.id=p.company_id
     join competency_field_values f on f.competency_id=p.id
     where p.company_id=$1 and p.year=$2 and p.month=$3 and p.tax_regime=$4
       and p.deleted_at is null and co.deleted_at is null
       and f.field_key=any($5::text[]) and f.confirmed_value is not null
       and f.confirmed_at is not null and not f.has_suggestion`,
      [c.company_id, period.year, period.month, c.tax_regime, keys],
    )
  ).rows;
  for (const field of source) {
    const origin = {
      competency_id: field.id,
      ...period,
      field_key: field.field_key,
      source_confirmed_at: field.confirmed_at,
      copied_by: actor,
    };
    const written = await db.query(
      `insert into competency_field_values(competency_id,field_key,source_type,confirmed_value,carry_forward,evidence)
       values($1,$2,'manual',$3,$4,$5)
       on conflict(competency_id,field_key) do update set
         confirmed_value=excluded.confirmed_value,source_type='manual',carry_forward=excluded.carry_forward,
         source_document_version_id=null,evidence=excluded.evidence,updated_at=now()
       where competency_field_values.confirmed_value is null
         and competency_field_values.extracted_value is null
         and competency_field_values.confirmed_at is null
         and not competency_field_values.is_manual_override
         and not competency_field_values.has_suggestion
       returning field_key`,
      [
        c.id,
        field.field_key,
        field.confirmed_value,
        origin,
        `Copiado de ${String(period.month).padStart(2, "0")}/${period.year}. Valor anterior conferido; revise e salve a conferência deste mês.`,
      ],
    );
    if (written.rows.length) {
      result.copied.push(field.field_key);
      result.source_competency_id = field.id;
    }
  }
  return result;
}
