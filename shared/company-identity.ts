// Keep the printed name for evidence. Matching rules below handle abbreviations
// separately and the server checks them against the other company registrations.
export function normalizeCompanyName(value: unknown) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}
export function normalizeCompanyCode(value: unknown) {
  const text = String(value ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .replace(/\s+/g, "");
  return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, "") : text;
}

export type CompanyNameMatch = {
  method:
    "nome_exato" | "nome_equivalente" | "nome_abreviado" | "codigo_e_nome";
  reference: string;
  rank: number;
};

const abbreviations: Record<string, string> = {
  COM: "COMERCIO",
  COML: "COMERCIO",
  COMERC: "COMERCIO",
  COMERCIAL: "COMERCIO",
  IND: "INDUSTRIA",
  INDUSTRIAL: "INDUSTRIA",
  SERV: "SERVICOS",
  SERVICO: "SERVICOS",
  DIST: "DISTRIBUICAO",
  DISTRIB: "DISTRIBUICAO",
  DISTRIBUIDORA: "DISTRIBUICAO",
  TRANSP: "TRANSPORTES",
  TRANSPORTE: "TRANSPORTES",
  IMP: "IMPORTACAO",
  EXP: "EXPORTACAO",
  TEC: "TECNOLOGIA",
};
const genericWords = new Set([
  "COMERCIO",
  "INDUSTRIA",
  "SERVICOS",
  "DISTRIBUICAO",
  "TRANSPORTES",
  "IMPORTACAO",
  "EXPORTACAO",
  "TECNOLOGIA",
  "CONTABIL",
  "CONTABILIDADE",
  "PRODUTOS",
  "REPRESENTACOES",
  "MATERIAIS",
  "LTDA",
  "SA",
  "ME",
  "EPP",
]);
function nameTokens(value: unknown): string[] {
  let name = normalizeCompanyName(value);
  // Only legal-form suffixes are removed, never a person's surname or a brand.
  let previous;
  do {
    previous = name;
    name = name.replace(
      /\s+(?:LTDA|LIMITADA|EIRELI|SLU|S A|SA|ME|EPP|MEI|EI)$/,
      "",
    );
  } while (name !== previous);
  return name
    .split(" ")
    .filter((t) => t && !/^(?:DE|DA|DO|DAS|DOS|E)$/.test(t))
    .map((t) => abbreviations[t] ?? t);
}
function sameToken(a: string, b: string) {
  if (a === b) return true;
  if (/^\d+$/.test(a) || /^\d+$/.test(b)) return false;
  const short = a.length < b.length ? a : b;
  const long = a.length < b.length ? b : a;
  // Initials and literal abbreviations are supported; misspelled full names
  // are not silently rewritten using a fuzzy character-distance score.
  return (short.length === 1 || short.length >= 3) && long.startsWith(short);
}
export function matchCompanyName(
  found: unknown,
  company: {
    legal_name?: string;
    trade_name?: string | null;
    internal_code?: string;
  },
  printedCode?: unknown,
): CompanyNameMatch | null {
  const name = normalizeCompanyName(found);
  if (!name) return null;
  const code = normalizeCompanyCode(printedCode);
  const sameCode =
    !!code && code === normalizeCompanyCode(company.internal_code);
  const tokens = nameTokens(found);
  let best: CompanyNameMatch | null = null;
  for (const reference of [company.legal_name, company.trade_name]) {
    if (!reference) continue;
    const wanted = normalizeCompanyName(reference),
      expectedTokens = nameTokens(reference);
    let match: CompanyNameMatch | null = null;
    if (name === wanted) match = { method: "nome_exato", reference, rank: 4 };
    else if (tokens.length && tokens.join(" ") === expectedTokens.join(" "))
      match = { method: "nome_equivalente", reference, rank: 3 };
    else if (
      tokens.length >= 2 &&
      tokens.length === expectedTokens.length &&
      tokens.every((t, i) => sameToken(t, expectedTokens[i])) &&
      tokens.some(
        (t, i) =>
          t === expectedTokens[i] && t.length >= 4 && !genericWords.has(t),
      )
    )
      match = { method: "nome_abreviado", reference, rank: 2 };
    else if (sameCode) {
      const anchors = [
        ...new Set(
          tokens.filter(
            (t) =>
              t.length >= 4 &&
              !genericWords.has(t) &&
              expectedTokens.includes(t) &&
              /[A-Z]/.test(t),
          ),
        ),
      ];
      // A shortened/internal display name may have additional or omitted words.
      // Two name anchors plus the printed code distinguish a multiword alias.
      // A one-word brand/nickname must itself match, together with the code.
      const shortName =
        tokens.length === 1
          ? tokens[0]
          : expectedTokens.length === 1
            ? expectedTokens[0]
            : null;
      const matchesShortName =
        !!shortName &&
        shortName.length >= 3 &&
        /[A-Z]/.test(shortName) &&
        !genericWords.has(shortName) &&
        tokens.includes(shortName) &&
        expectedTokens.includes(shortName);
      if (anchors.length >= 2 || matchesShortName)
        match = { method: "codigo_e_nome", reference, rank: 1 };
    }
    if (match && (!best || match.rank > best.rank)) best = match;
  }
  return best;
}

export const companyMatchLabel: Record<CompanyNameMatch["method"], string> = {
  nome_exato: "Nome cadastrado ou nome fantasia",
  nome_equivalente: "Nome equivalente, com diferenças de apresentação",
  nome_abreviado: "Abreviação do nome cadastrado ou nome fantasia",
  codigo_e_nome: "Código da empresa e partes correspondentes do nome",
};
export function usesCompanyName(result: any, expected: any) {
  return (
    expected.document_type === "das" &&
    expected.tax_regime === "simples_nacional" &&
    !result.cnpj &&
    result.cnpj_present === false
  );
}
