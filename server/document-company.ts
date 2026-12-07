import { dasRevenueHeading } from "./das-labels.js";
import type { PdfPage } from "./local-pdf.js";
import {
  normalizeCompanyName,
  normalizeCompanyCode,
} from "../shared/company-identity.js";
export type CompanyEvidence = {
  name: string;
  code: string | null;
  text: string;
  page: number;
  source: "text" | "ocr";
  reliable: boolean;
};
export type CompanyReading = {
  company_name: string | null;
  company_code: string | null;
  company_name_evidence: CompanyEvidence[];
  company_name_issues: string[];
};
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
function nameParts(value: string, explicit = false) {
  let text = value.replace(/^[\s:|\-–—]+/, "").trim();
  // This footer can be flattened onto the company line by pdftotext/OCR.
  // Remove the known software credit only after another name; do not split
  // legitimate company names at generic words such as "Tecnologia".
  const software = text.search(
    /\bAlterdata\s+(?:Tecnologia\s+em\s+Inform[aá]tica|Software)\b/i,
  );
  if (software > 0) text = text.slice(0, software).replace(/[\s|\-–—]+$/, "");
  const end = text.search(
    /\s+(?:cnpj(?:\/cpf)?|inscri[çc][aã]o|per[ií]odo|compet[eê]ncia|emiss[aã]o|p[aá]gina)\s*:/i,
  );
  if (end >= 0) text = text.slice(0, end).trim();
  const prefix = text.match(/^(\d[\d./-]{0,19})\s+[-–—|:]\s+(.+)$/u);
  const rest = prefix ? prefix[2] : text;
  const suffix = rest.match(/\s*\(\s*(\d[\d./-]{0,19})\s*\)\s*$/u);
  const code = prefix?.[1] ?? suffix?.[1] ?? null;
  const codeConflict = !!(
    prefix &&
    suffix &&
    normalizeCompanyCode(prefix[1]) !== normalizeCompanyCode(suffix[1])
  );
  const name = (suffix ? rest.slice(0, suffix.index) : rest)
    .replace(/[\s|]+$/, "")
    .trim();
  const normalized = normalizeCompanyName(name);
  const identified = explicit || !!code;
  const valid =
    normalized.length >= (identified ? 2 : 6) &&
    /[A-Z]/.test(normalized) &&
    normalized.split(" ").length >= (identified ? 1 : 2) &&
    !/^(?:LTDA|ME|EPP|EIRELI|SLU|S A|SA)$/.test(normalized) &&
    !/^(?:CONFERENCIA|CONFERENCIAS|APURACAO|SIMPLES NACIONAL|ALTERDATA|RECEITA|VALOR|PERIODO|TOTAL DO IMPOSTO|REC BRUTA|ANEXO|CNPJ|INSCRICAO|EMISSAO|PAGINA)\b/.test(
      normalized,
    ) &&
    !/\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\b\d{2}:\d{2}\b/.test(name);
  return valid ? { name, code, codeConflict } : null;
}
export function readDocumentCompany(pages: PdfPage[]): CompanyReading {
  const explicit: CompanyEvidence[] = [],
    coded: CompanyEvidence[] = [],
    plain: CompanyEvidence[] = [];
  let conflictingCodes = false;
  for (const page of pages) {
    const rows = page.text.split(/\r?\n/);
    const first = rows.findIndex(
      (l) =>
        dasRevenueHeading.test(fold(l)) ||
        /^\s*(?:anexo\s+\d|rec\s*bruta)/i.test(fold(l)),
    );
    const limit = first < 0 ? Math.min(rows.length, 22) : Math.min(first, 22);
    const printedCodes = rows.slice(0, limit).flatMap((row, index) => {
      const m = row
        .trim()
        .match(
          /^(?:c[oó]digo(?:\s+da\s+empresa)?|c[oó]d\.?|apelido)\s*:\s*([\p{L}\d./-]+)\s*$/iu,
        );
      if (!m) return [];
      const tokens = page.lineTokens?.[index]?.filter(
        (w) =>
          normalizeCompanyCode(normalizeCompanyName(w.text)) ===
          normalizeCompanyCode(m[1]),
      );
      const reliable =
        !page.ocr ||
        (tokens
          ? tokens.length > 0 && tokens.every((w) => w.confidence >= 60)
          : (page.lineConfidence?.[index] ?? 100) >= 60);
      return [{ code: m[1], text: row.trim(), reliable }];
    });
    if (new Set(printedCodes.map((c) => normalizeCompanyCode(c.code))).size > 1)
      conflictingCodes = true;
    for (let index = 0; index < limit; index++) {
      const raw = rows[index],
        line = raw.trim(),
        f = fold(line);
      if (!line) continue;
      let value: string | undefined,
        label = false,
        next = false;
      const named = line.match(
        /^(?:e[mn]\s*presa|raz[aã]o\s+social|contribuinte)\s*(?::|\s(?=\d))\s*(.*)$/i,
      );
      if (named) {
        label = true;
        value = named[1];
        if (!value.trim()) {
          value = rows[index + 1]?.trim();
          next = true;
        }
      }
      const numberPrefix = /^\d[\d./-]{0,19}\s+[-–—|:]\s+\p{L}/u.test(line);
      if (!value && numberPrefix) value = line;
      // Unlabelled headers are accepted only as one distinct candidate before
      // the report body, with a legal-form suffix. Office/software titles do not qualify.
      const unlabelled =
        !value &&
        (/\b(?:ltda\.?|eireli|s\.?a\.?|s\/a|slu|me|epp)\s*$/i.test(line) ||
          /\(\s*\d[\d./-]{0,19}\s*\)/.test(line)) &&
        !/[=:]|\b(?:receita|base|imposto|calculo|valor)\b/.test(f);
      if (unlabelled) value = line;
      if (!value) continue;
      const parts = nameParts(value, label);
      if (!parts) continue;
      if (
        parts.codeConflict ||
        (parts.code &&
          printedCodes.some(
            (c) =>
              normalizeCompanyCode(c.code) !== normalizeCompanyCode(parts.code),
          ))
      )
        conflictingCodes = true;
      const nameIndex = next ? index + 1 : index;
      const words = page.lineTokens?.[nameIndex];
      const softwareIndex = words?.findIndex(
        (w, i) =>
          normalizeCompanyName(w.text) === "ALTERDATA" &&
          /^ALTERDATA (?:TECNOLOGIA EM INFORMATICA|SOFTWARE)\b/.test(
            normalizeCompanyName(
              words
                .slice(i)
                .map((token) => token.text)
                .join(" "),
            ),
          ),
      );
      const headerWords =
        softwareIndex != null && softwareIndex > 0
          ? words?.slice(0, softwareIndex)
          : words;
      const names = new Set(normalizeCompanyName(parts.name).split(" "));
      const relevant = headerWords?.filter((w) =>
        normalizeCompanyName(w.text)
          .split(" ")
          .some(
            (t) =>
              names.has(t) ||
              (!!parts.code &&
                normalizeCompanyCode(t) === normalizeCompanyCode(parts.code)),
          ),
      );
      const reliable =
        !page.ocr ||
        ((relevant
          ? relevant.length > 0 && relevant.every((w) => w.confidence >= 60)
          : (page.lineConfidence?.[nameIndex] ?? 100) >= 60) &&
          printedCodes.every((c) => c.reliable));
      const item: CompanyEvidence = {
        name: parts.name,
        code: parts.code ?? printedCodes[0]?.code ?? null,
        text:
          (next ? line + " " + value : raw.trim()) +
          (!parts.code && printedCodes.length
            ? " | " + printedCodes[0].text
            : ""),
        page: page.page,
        source: page.ocr ? "ocr" : "text",
        reliable,
      };
      (label ? explicit : numberPrefix ? coded : plain).push(item);
    }
  }
  const evidence = explicit.length ? explicit : coded.length ? coded : plain;
  const names = [...new Set(evidence.map((e) => normalizeCompanyName(e.name)))];
  const reliable = evidence.length > 0 && evidence.every((e) => e.reliable);
  const codes = [
    ...new Set(
      evidence.map((e) => normalizeCompanyCode(e.code)).filter(Boolean),
    ),
  ];
  const issues = [];
  if (names.length > 1)
    issues.push(
      "O cabeçalho do DAS contém nomes de empresas diferentes. Confira o documento completo.",
    );
  if (evidence.length && !reliable)
    issues.push(
      "O nome da empresa no DAS não foi lido com segurança. Confira o cabeçalho.",
    );
  if (codes.length > 1 || conflictingCodes)
    issues.push("O cabeçalho do DAS contém códigos de empresa diferentes.");
  return {
    company_name:
      names.length === 1 && reliable && !issues.length
        ? evidence[0].name
        : null,
    company_code:
      codes.length === 1 && !issues.length
        ? (evidence.find((e) => e.code)?.code ?? null)
        : null,
    company_name_evidence: evidence,
    company_name_issues: issues,
  };
}
export function combineDocumentCompanies(
  native: CompanyReading,
  variants: CompanyReading[],
): CompanyReading {
  const evidence = [
    ...native.company_name_evidence,
    ...variants.flatMap((v) => v.company_name_evidence),
  ];
  const known = variants.filter((v) => v.company_name);
  const agrees =
    variants.length >= 2 &&
    known.length === variants.length &&
    known.every(
      (v) =>
        normalizeCompanyName(v.company_name) ===
        normalizeCompanyName(known[0].company_name),
    );
  const chosen = native.company_name ? native : agrees ? known[0] : null;
  const issues = [...native.company_name_issues];
  if (
    native.company_name &&
    agrees &&
    normalizeCompanyName(native.company_name) !==
      normalizeCompanyName(known[0].company_name)
  )
    issues.push(
      "O texto original e as duas leituras de imagem divergem no nome da empresa do DAS.",
    );
  if (!chosen && known.length)
    issues.push(
      "As leituras de imagem não confirmaram o mesmo nome de empresa. Confira o cabeçalho do DAS.",
    );
  let code = chosen?.company_code ?? null;
  if (!native.company_name && agrees) {
    const codes = variants.map((v) => normalizeCompanyCode(v.company_code));
    code = codes.every((c) => c && c === codes[0])
      ? known[0].company_code
      : null;
    if (new Set(codes.filter(Boolean)).size > 1)
      issues.push("As leituras do DAS divergem no código da empresa.");
  }
  return {
    company_name: issues.length ? null : (chosen?.company_name ?? null),
    company_code: issues.length ? null : code,
    company_name_evidence: evidence,
    company_name_issues: issues,
  };
}
