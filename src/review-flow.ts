import { documentExtractionQuality } from "../shared/extraction-quality";
import { Decimal } from "decimal.js";
import { groups, requiredTypes } from "../shared/domain";
export interface SavedValue {
  key: string;
  value: string | null;
  notes?: string;
}
export function readingState(
  detail: any,
): "waiting" | "ready" | "review" | "issues" {
  const c = detail.competency;
  const docs = requiredTypes(
    c.ipi_applicable,
    c.tax_regime,
    detail.documents,
  ).map((type) => detail.documents.find((d: any) => d.document_type === type));
  if (
    docs.some(
      (d: any) =>
        d &&
        (["queued", "running"].includes(d.job?.status) ||
          d.status === "processando"),
    )
  )
    return "waiting";
  return docs.every(
    (d: any) =>
      d?.current_version_id &&
      ["aguardando_conferencia", "conferido"].includes(d.status) &&
      !["error", "cancelled"].includes(d.job?.status),
  )
    ? docs.some(
        (d: any) =>
          d.status !== "conferido" &&
          documentExtractionQuality(d, c.tax_regime)?.state &&
          documentExtractionQuality(d, c.tax_regime)?.state !== "complete",
      )
      ? "review"
      : "ready"
    : "issues";
}
function sameMoney(actual: unknown, expected: string | null) {
  if (actual == null || expected == null)
    return actual == null && expected == null;
  try {
    return new Decimal(String(actual)).equals(expected);
  } catch {
    return false;
  }
}
// Check the committed rows and the exact report row before reporting success.
export async function verifySavedValues(
  api: (route: string, options?: RequestInit) => Promise<any>,
  competency: any,
  expected: SavedValue[],
) {
  const [detail, annual] = await Promise.all([
    api("/competencies/" + competency.id, { cache: "no-store" }),
    api(`/reports/${competency.company_id}/${competency.year}`, {
      cache: "no-store",
    }),
  ]);
  const row = annual.months?.find(
    (m: any) => m.id === competency.id && m.month === competency.month,
  );
  if (detail.competency.id !== competency.id || !row)
    throw Error(
      "Não foi possível confirmar esta competência na ficha. Seus valores continuam na tela; atualize antes de tentar novamente.",
    );
  for (const value of expected) {
    if (!competency.ipi_applicable && groups.ipi.includes(value.key)) continue;
    const saved = detail.values.find((f: any) => f.field_key === value.key);
    if (
      !saved ||
      !sameMoney(saved.confirmed_value, value.value) ||
      (value.value !== null && !saved.confirmed_at) ||
      !sameMoney(row.values?.[value.key], value.value)
    )
      throw Error(
        "A ficha ainda não corresponde aos valores enviados. Seus valores foram mantidos na tela para conferir; atualize a competência antes de salvar novamente.",
      );
  }
  return { detail, annual };
}
