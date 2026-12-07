import { Decimal } from "decimal.js";
import {
  fieldsFor,
  documentFields,
  requiredTypes,
  labels,
  groups,
  report,
} from "../shared/domain.js";
import { extractionQuality } from "../shared/extraction-quality.js";
import { resolvedSupplement, usableMoney } from "./automatic-fill.js";
import { carryFields } from "../shared/carry-forward.js";
export function automaticIssues(c: any, docs: any[], values: any[]): string[] {
  const issues: string[] = [];
  const needed = requiredTypes(c.ipi_applicable, c.tax_regime, docs);
  for (const type of needed) {
    const doc = docs.find((d) => d.document_type === type);
    if (!doc?.current_version_id) {
      issues.push("PDF obrigatório ausente: " + type.toUpperCase());
      continue;
    }
    if (
      ["queued", "running"].includes(doc.job_status) ||
      doc.status === "processando"
    ) {
      issues.push("Leitura em andamento: " + type.toUpperCase());
      continue;
    }
    if (
      !["aguardando_conferencia", "conferido"].includes(doc.status) ||
      ["error", "cancelled"].includes(doc.job_status)
    )
      issues.push("Documento exige revisão: " + type.toUpperCase());
    const raw = doc.raw_extracted_data;
    if (!raw) {
      issues.push("Sem resultado de leitura: " + type.toUpperCase());
      continue;
    }
    if (
      raw.validation_issues?.length ||
      raw.identity_issues?.length ||
      raw.company_name_issues?.length
    )
      issues.push(
        "Identificação ou competência divergente: " + type.toUpperCase(),
      );
    const quality = extractionQuality(raw, type, c.tax_regime);
    const missing = quality.missing_fields.filter(
      (key) =>
        !resolvedSupplement(
          c,
          values.find((f) => f.field_key === key),
        ),
    );
    if (missing.length)
      issues.push(
        type.toUpperCase() +
          ": extração incompleta (" +
          missing.map((k) => labels[k] || k).join(", ") +
          ")",
      );
    if (!/^local-(?:text|checked)/.test(raw.reader || ""))
      issues.push(
        type.toUpperCase() +
          ": leitura sem verificação local suficiente para salvar automaticamente",
      );
    if (
      (raw.warnings || []).some(
        (w: string) =>
          /diverg|nao concordam|não concordam|cnpjs diferentes|competencias diferentes|competências diferentes|sem concordancia|sem concordância|conflit/i.test(
            w,
          ) ||
          (/n[uú]mero n[aã]o foi confirmado/i.test(w) &&
            !quality.missing_fields.some(
              (key) =>
                w.startsWith((labels[key] || key) + ":") &&
                resolvedSupplement(
                  c,
                  values.find((f) => f.field_key === key),
                ),
            )),
      )
    )
      issues.push(
        type.toUpperCase() + ": leituras conflitantes; exige revisão",
      );
    for (const key of documentFields(type, c.tax_regime)) {
      const current = values.find((f) => f.field_key === key),
        extracted = raw.fields?.find((f: any) => f.key === key);
      if (
        !current ||
        current.confirmed_value == null ||
        !usableMoney(extracted?.value) ||
        !extracted?.evidence?.trim()
      )
        continue;
      if (
        !current.confirmed_at &&
        (!current.source_document_version_id ||
          current.source_document_version_id !== doc.current_version_id ||
          !/^-?\d+(?:\.\d{1,2})?$/.test(String(extracted.value)) ||
          !new Decimal(current.confirmed_value).eq(extracted.value))
      )
        issues.push(
          labels[key] + ": valor atual não corresponde ao PDF vigente",
        );
    }
  }
  const allowedCarry = carryFields(c.tax_regime, c.ipi_applicable);
  const keys = [...new Set([...fieldsFor(c.tax_regime), "folga_caixa"])];
  for (const key of keys) {
    const f = values.find((v) => v.field_key === key);
    if (!c.ipi_applicable && groups.ipi.includes(key)) continue;
    if (
      !f ||
      f.confirmed_value == null ||
      !/^-?\d{1,14}(?:\.\d{1,2})?$/.test(String(f.confirmed_value))
    ) {
      issues.push("Valor ausente: " + labels[key]);
      continue;
    }
    if (f.has_suggestion) {
      issues.push("Sugestão pendente: " + labels[key]);
      continue;
    }
    if (
      key.startsWith("credito_") &&
      new Decimal(f.confirmed_value).isNegative()
    )
      issues.push("Crédito negativo: " + labels[key]);
    if (f.confirmed_at) continue;
    const fromDoc = docs.some(
      (d) =>
        needed.includes(d.document_type) &&
        d.current_version_id === f.source_document_version_id &&
        documentFields(d.document_type, c.tax_regime).includes(key),
    );
    const fromPrevious =
      f.carry_forward &&
      allowedCarry.includes(key) &&
      f.carry_forward.source_confirmed_at;
    if (!fromDoc && !fromPrevious && !resolvedSupplement(c, f))
      issues.push("Origem ainda não confirmada: " + labels[key]);
  }
  const byKey = Object.fromEntries(
    values.map((f) => [f.field_key, f.confirmed_value]),
  );
  const calc = report(byKey, c.tax_regime);
  if (calc.resultado_final == null)
    issues.push(
      "Resultado final incompleto: confira receitas, impostos, compras, despesas e folga de caixa",
    );
  return [...new Set(issues)];
}
export function archivedValueIssues(c: any, values: any[]) {
  const keys = [...new Set([...fieldsFor(c.tax_regime), "folga_caixa"])];
  return keys
    .filter(
      (k) =>
        (c.ipi_applicable || !groups.ipi.includes(k)) &&
        !values.some(
          (f) =>
            f.field_key === k &&
            f.confirmed_value != null &&
            f.confirmed_at &&
            !f.has_suggestion,
        ),
    )
    .map((k) => "Valor não confirmado: " + labels[k]);
}
