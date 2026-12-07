import type pg from "pg";
import { Decimal } from "decimal.js";
import {
  carryFields,
  pendingCarry,
  previousPeriod,
} from "../shared/carry-forward.js";
import { documentFields, requiredTypes, labels } from "../shared/domain.js";

export function usableMoney(value: unknown) {
  return value != null && /^-?\d{1,16}(?:\.\d{1,2})?$/.test(String(value));
}
export function resolvedSupplement(c: any, field: any) {
  return (
    !!field &&
    carryFields(c.tax_regime, c.ipi_applicable).includes(field.field_key) &&
    usableMoney(field.confirmed_value) &&
    !field.has_suggestion &&
    (!!field.confirmed_at ||
      field.source_type === "manual" ||
      field.automatic_fill?.kind === "previous_month" ||
      (field.automatic_fill?.kind === "zero" &&
        new Decimal(field.confirmed_value).isZero()) ||
      !!field.carry_forward?.source_confirmed_at)
  );
}
// Stage fills without writing: a blocked document must not silently change money
// or leave behind a value without the competency's version being incremented.
export async function planAutomaticFill(
  db: Pick<pg.PoolClient, "query">,
  actor: string,
  c: any,
  docs: any[],
  values: any[],
) {
  const allowed = carryFields(c.tax_regime, c.ipi_applicable),
    period = previousPeriod(c.year, c.month);
  const candidates = allowed.filter((key) => {
    const field = values.find((f) => f.field_key === key);
    return (
      !field?.has_suggestion &&
      (field?.confirmed_value == null || pendingCarry(field))
    );
  });
  const summary = {
    zero: [] as string[],
    copied: [] as string[],
    document: [] as string[],
  };
  if (!candidates.length) return { values, fills: [] as any[], summary };
  const previous = (
    await db.query(
      `select p.id,f.field_key,f.confirmed_value,f.confirmed_at,f.updated_at
    from competencies p join competency_field_values f on f.competency_id=p.id
    where p.company_id=$1 and p.year=$2 and p.month=$3 and p.tax_regime=$4 and p.deleted_at is null
      and f.field_key=any($5::text[]) and f.confirmed_value is not null and not f.has_suggestion
    order by f.field_key for share of p,f`,
      [c.company_id, period.year, period.month, c.tax_regime, candidates],
    )
  ).rows;
  const needed = requiredTypes(c.ipi_applicable, c.tax_regime, docs),
    fills: any[] = [];
  const filled = values.map((f) => ({ ...f }));
  for (const key of candidates) {
    const current = values.find((f) => f.field_key === key) || {
      field_key: key,
    };
    const doc = docs.find(
      (d) =>
        needed.includes(d.document_type) &&
        d.current_version_id &&
        documentFields(d.document_type, c.tax_regime).includes(key) &&
        d.raw_extracted_data?.fields?.some(
          (f: any) =>
            f.key === key && usableMoney(f.value) && f.evidence?.trim(),
        ),
    );
    const field = doc?.raw_extracted_data.fields.find(
      (f: any) => f.key === key,
    );
    const source = previous.find(
      (f) => f.field_key === key && usableMoney(f.confirmed_value),
    );
    const origin = source
      ? {
          competency_id: source.id,
          ...period,
          field_key: key,
          source_confirmed_at: source.confirmed_at,
          source_updated_at: source.updated_at,
          source_value: String(source.confirmed_value),
          copied_by: actor,
        }
      : null;
    const kind = doc ? "document" : source ? "copied" : "zero";
    const value = String(field?.value ?? source?.confirmed_value ?? "0.00");
    const evidence = doc
      ? field.evidence
      : source
        ? `Copiado automaticamente de ${String(period.month).padStart(2, "0")}/${period.year}: ${labels[key]}. Valor salvo no mês anterior; pode ser ajustado manualmente.`
        : `Zero automático: sem valor atual e sem valor salvo no mês anterior para ${labels[key]}. Preenchimento autorizado; pode ser ajustado manualmente.`;
    const next = {
      ...current,
      confirmed_value: value,
      source_type: doc
        ? doc.document_type
        : source
          ? "automatic_previous"
          : "automatic_zero",
      source_document_version_id: doc?.current_version_id ?? null,
      extracted_value: doc ? value : (current.extracted_value ?? null),
      confirmed_at: null,
      confirmed_by: null,
      confirmation_method: null,
      is_manual_override: false,
      has_suggestion: false,
      evidence,
      carry_forward: doc ? null : origin,
      automatic_fill: doc
        ? null
        : source
          ? { kind: "previous_month", ...origin }
          : {
              kind: "zero",
              previous: period,
              reason: "Sem valor salvo disponível no mês anterior",
              filled_by: actor,
            },
    };
    const index = filled.findIndex((f) => f.field_key === key);
    if (index < 0) filled.push(next);
    else filled[index] = next;
    fills.push(next);
    summary[kind].push(key);
  }
  return { values: filled, fills, summary };
}
export async function applyAutomaticFill(
  db: Pick<pg.PoolClient, "query">,
  c: any,
  fills: any[],
) {
  for (const field of fills)
    await db.query(
      `insert into competency_field_values
    (competency_id,field_key,source_type,confirmed_value,source_document_version_id,extracted_value,evidence,carry_forward,automatic_fill)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9)
    on conflict(competency_id,field_key) do update set confirmed_value=excluded.confirmed_value,source_type=excluded.source_type,
      source_document_version_id=excluded.source_document_version_id,extracted_value=excluded.extracted_value,evidence=excluded.evidence,
      carry_forward=excluded.carry_forward,automatic_fill=excluded.automatic_fill,confirmed_at=null,confirmed_by=null,confirmation_method=null,is_manual_override=false,updated_at=now()`,
      [
        c.id,
        field.field_key,
        field.source_type,
        field.confirmed_value,
        field.source_document_version_id,
        field.extracted_value,
        field.evidence,
        field.carry_forward,
        field.automatic_fill,
      ],
    );
}
