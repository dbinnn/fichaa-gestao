import {
  matchCompanyName,
  normalizeCompanyCode,
  usesCompanyName,
} from "./company-identity.js";
import { automaticSupplement } from "./carry-forward.js";
import { Decimal } from "decimal.js";
export function identityIssues(result: any, expected: any): string[] {
  const out: string[] = [];
  const got = result.cnpj?.replace(/\D/g, "");
  if (usesCompanyName(result, expected)) {
    const match = matchCompanyName(
      result.company_name,
      expected,
      result.company_code,
    );
    if (!result.company_name || !expected.legal_name)
      out.push(
        "Nome da empresa: não identificado com segurança no cabeçalho do DAS. Reprocesse o PDF completo ou confira a identificação.",
      );
    else if (!match)
      out.push(
        `Nome da empresa: esperado ${expected.legal_name}; encontrado ${result.company_name}. Confira o código e o nome fantasia/nome no DAS no cadastro da empresa.`,
      );
    out.push(...(result.company_name_issues || []));
    const code = normalizeCompanyCode(result.company_code),
      wantedCode = normalizeCompanyCode(expected.internal_code);
    if (code && wantedCode && code !== wantedCode)
      out.push(
        `Código da empresa: esperado ${expected.internal_code}; encontrado ${result.company_code}.`,
      );
    if (
      expected.company_name_ambiguous &&
      (!code || !wantedCode || code !== wantedCode)
    )
      out.push(
        "O mesmo nome está cadastrado para mais de uma empresa. Confira o CNPJ ou o código impresso no DAS antes de preencher.",
      );
    if (expected.company_identity_conflict)
      out.push(expected.company_identity_conflict);
  } else if (got !== expected.cnpj)
    out.push(
      `CNPJ: esperado ${expected.cnpj}; encontrado ${got || "não identificado"}.`,
    );
  if (result.year !== expected.year || result.month !== expected.month)
    out.push(
      `Competência: esperada ${String(expected.month).padStart(2, "0")}/${expected.year}; encontrada ${result.month && result.year ? String(result.month).padStart(2, "0") + "/" + result.year : "não identificada"}.`,
    );
  if (result.document_type !== expected.document_type)
    out.push(
      `Tipo: esperado ${expected.document_type}; encontrado ${result.document_type || "modelo não reconhecido"}.`,
    );
  return out;
}
export function preserveValue(
  field: any,
  snapshotUpdatedAt: string | undefined,
) {
  if (automaticSupplement(field)) return false;
  return (
    !!field.is_manual_override ||
    !!field.confirmed_at ||
    !snapshotUpdatedAt ||
    new Date(field.updated_at).toISOString() !==
      new Date(snapshotUpdatedAt).toISOString()
  );
}
export function variation(
  current: string | null | undefined,
  previous: string | null | undefined,
) {
  if (current == null || previous == null)
    return { difference: null, percent: null };
  const difference = new Decimal(current).minus(previous);
  return {
    difference: difference.toFixed(2),
    percent: new Decimal(previous).isZero()
      ? null
      : difference.div(new Decimal(previous).abs()).times(100).toFixed(2),
  };
}
