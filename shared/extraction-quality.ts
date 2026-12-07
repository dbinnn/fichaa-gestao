import { documentFields, labels } from "./domain.js";
export interface ExtractionQuality {
  state: "complete" | "partial" | "empty";
  expected: number;
  extracted: number;
  missing_fields: string[];
  message: string;
}
export function extractionQuality(
  raw: any,
  type: string,
  regime: string,
): ExtractionQuality {
  const keys = documentFields(type, regime);
  const missing = keys.filter((key) => {
    const field = raw?.fields?.find((f: any) => f.key === key);
    return (
      !field ||
      field.value === null ||
      field.value === undefined ||
      !/^-?\d+(?:\.\d{1,2})?$/.test(String(field.value)) ||
      !field.evidence?.trim()
    );
  });
  const extracted = keys.length - missing.length;
  const state =
    extracted === 0 ? "empty" : missing.length ? "partial" : "complete";
  const message =
    state === "empty"
      ? "Nenhum valor foi extraído. Reprocesse o PDF completo ou confira os campos manualmente."
      : state === "partial"
        ? `Leitura parcial: ${extracted}/${keys.length} valores extraídos. Não identificado: ${missing.map((k) => labels[k] || k).join(", ")}.`
        : `Leitura concluída: ${extracted}/${keys.length} valores extraídos; falta conferência manual.`;
  return {
    state,
    expected: keys.length,
    extracted,
    missing_fields: missing,
    message,
  };
}
export function documentExtractionQuality(
  doc: any,
  regime: string,
): ExtractionQuality | null {
  if (!doc) return null;
  if (doc.extraction_quality) return doc.extraction_quality;
  const raw = doc.raw_extracted_data;
  return raw ? extractionQuality(raw, doc.document_type, regime) : null;
}
