import type pg from "pg";
import {
  matchCompanyName,
  normalizeCompanyCode,
  usesCompanyName,
} from "../shared/company-identity.js";
// Compare against every live registration so abbreviations/aliases shared by
// clients do not silently identify the wrong company or branch.
export async function companyNameContext(
  db: Pick<pg.PoolClient, "query">,
  result: any,
  expected: any,
) {
  if (!usesCompanyName(result, expected)) return expected;
  const companies = (
    await db.query(
      "select id,cnpj,legal_name,trade_name,internal_code from companies where deleted_at is null",
    )
  ).rows;
  const selected = companies.find((c) =>
    expected.company_id
      ? c.id === expected.company_id
      : c.cnpj === expected.cnpj,
  );
  if (selected)
    expected = {
      ...expected,
      legal_name: selected.legal_name,
      trade_name: selected.trade_name,
      internal_code: selected.internal_code,
      cnpj: selected.cnpj,
    };
  const match = matchCompanyName(
    result.company_name,
    expected,
    result.company_code,
  );
  const candidates = companies.flatMap((c) => {
    const m = matchCompanyName(result.company_name, c, result.company_code);
    return m ? [{ company: c, match: m }] : [];
  });
  const others = candidates.filter((c) => c.company.id !== selected?.id);
  const stronger = !!match && others.some((c) => c.match.rank > match.rank);
  const ambiguous = !!match && others.some((c) => c.match.rank >= match.rank);
  const code = normalizeCompanyCode(result.company_code);
  const codeOwners = companies.filter(
    (c) => code && normalizeCompanyCode(c.internal_code) === code,
  );
  return {
    ...expected,
    company_name_match: match,
    company_name_ambiguous: ambiguous,
    company_identity_conflict: stronger
      ? "O nome lido no DAS corresponde mais diretamente ao cadastro de outra empresa. Confira o PDF e o código antes de preencher."
      : ambiguous && code && codeOwners.length !== 1
        ? "O nome e o código abreviados não distinguem uma única empresa no cadastro. Confira a identificação do DAS."
        : null,
  };
}
