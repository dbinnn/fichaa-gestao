import type { PdfPage } from "./local-pdf.js";
export type PeriodEvidence = {
  label: string;
  text: string;
  page: number;
  source: "text" | "ocr" | "ai";
  start_date: string | null;
  end_date: string | null;
  year: number | null;
  month: number | null;
};
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const monthNames = [
  "janeiro",
  "fevereiro",
  "marco",
  "abril",
  "maio",
  "junho",
  "julho",
  "agosto",
  "setembro",
  "outubro",
  "novembro",
  "dezembro",
];
const otherField =
  /\b(?:data\s+(?:(?:de|da)\s+)?(?:emissao|impressao|vencimento|pagamento)|emissao|impressao|gerad[oa](?:\s+em)?|vencimento|pagamento|pagar\s+(?:ate|em)|pagina)\b/;
const periodLabel =
  /\b(periodo(?:\s+(?:de\s+)?apura[cg]ao)?|apura[cg]ao|competencia|pa)\b\s*\)?\s*:?\s*/g;
type DateToken = {
  year: number;
  month: number;
  day: number | null;
  date: string | null;
  length: number;
  valid: boolean;
};
function token(s: string): DateToken | null {
  let m = s.match(
    /^(\d{1,2})\s*([/.-])\s*(\d{1,2})\s*\2\s*(\d{4})(?!\d|[/.-])/,
  );
  let day: number | null = null,
    month: number,
    year: number,
    length: number;
  if (m) {
    day = +m[1];
    month = +m[3];
    year = +m[4];
    length = m[0].length;
  } else if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?!\d|[/.-])/))) {
    year = +m[1];
    month = +m[2];
    day = +m[3];
    length = m[0].length;
  } else if ((m = s.match(/^(\d{1,2})\s*[/.-]\s*(\d{4})(?!\d|[/.-])/))) {
    month = +m[1];
    year = +m[2];
    length = m[0].length;
  } else if (
    (m = s.match(
      /^(janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\s*(?:[/.-]|de)\s*(\d{4})(?!\d)/,
    ))
  ) {
    month = monthNames.indexOf(m[1]) + 1;
    year = +m[2];
    length = m[0].length;
  } else return null;
  const validMonth = month >= 1 && month <= 12 && year >= 1900 && year <= 2200;
  const d = day === null ? null : new Date(Date.UTC(year, month - 1, day));
  const valid =
    validMonth &&
    (day === null ||
      (day > 0 &&
        d!.getUTCFullYear() === year &&
        d!.getUTCMonth() === month - 1 &&
        d!.getUTCDate() === day));
  return {
    year,
    month,
    day,
    date:
      day === null
        ? null
        : `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
    length,
    valid,
  };
}
function value(raw: string) {
  const s = fold(raw).trim(),
    first = token(s);
  if (!first) return null;
  const rest = s.slice(first.length);
  // A dash between table columns is not a date range unless another date follows.
  const connector = rest.match(/^\s*(?:(?:a|ate|ao)\b\s*|[-–—]\s*(?=\d))/);
  const last = connector ? token(rest.slice(connector[0].length)) : null;
  const used =
    first.length + (connector ? connector[0].length + (last?.length || 0) : 0);
  if (!first.valid || (last && !last.valid))
    return {
      first,
      last,
      used,
      error:
        "O campo de período contém uma data inválida. Confira o documento.",
    };
  if (connector && !last)
    return {
      first,
      last,
      used,
      error:
        "O fim do período não pôde ser identificado. Confira o intervalo impresso.",
    };
  if (last && (first.month !== last.month || first.year !== last.year))
    return {
      first,
      last,
      used,
      error:
        "O período informado abrange mais de uma competência. Confira o intervalo antes de preencher.",
    };
  if (last && first.date && last.date && first.date > last.date)
    return {
      first,
      last,
      used,
      error:
        "O início do período está depois do fim. Confira as datas impressas.",
    };
  return { first, last, used, error: null };
}
export function readDocumentPeriod(
  pages: Pick<PdfPage, "text" | "page" | "ocr">[],
) {
  const evidence: PeriodEvidence[] = [],
    issues: string[] = [];
  for (const page of pages) {
    const rows = page.text.split(/\r?\n/);
    for (let i = 0; i < rows.length; i++) {
      const original = rows[i],
        line = fold(original);
      for (const match of line.matchAll(new RegExp(periodLabel.source, "g"))) {
        const label = match[1],
          after = line.slice(match.index! + match[0].length),
          prefix = line.slice(0, match.index);
        // Payroll auxiliary periods are unrelated to the monthly assessment period.
        if (
          /^(?:de\s+)?(?:ferias|aquisitivo|pagamento|rescisao|admissao|trabalhado)\b/.test(
            after.trim(),
          )
        )
          continue;
        const punctuation = /[():]/.test(match[0]);
        const specific =
          label.includes("apuracao") || label.includes("apuragao");
        const leading = /^[\s|*\-]*$/.test(prefix);
        if (label === "pa" && !/:/.test(match[0]) && !leading) continue;
        if (!punctuation && !specific && !leading && !value(after)) continue;
        let candidate = original.slice(match.index! + match[0].length);
        const boundary = fold(candidate).search(otherField);
        const columnEnd =
          boundary >= 0 ? match.index! + match[0].length + boundary : null;
        if (boundary >= 0) candidate = candidate.slice(0, boundary);
        candidate = candidate.replace(/^[\s|:]+/, "");
        // A header row may put its value on the next physical row, as on the DARF.
        if (!candidate.trim()) {
          const nextRow = rows[i + 1],
            next = nextRow?.trim(),
            position = nextRow?.search(/\S/);
          if (
            next &&
            position !== undefined &&
            position >= 0 &&
            (columnEnd === null || position < columnEnd) &&
            value(next)
          )
            candidate = next;
        }
        const parsed = value(candidate);
        if (!parsed) continue;
        if (parsed.error) issues.push(`Página ${page.page}: ${parsed.error}`);
        evidence.push({
          label: original.slice(match.index!, match.index! + match[1].length),
          text:
            original.slice(match.index!, match.index! + match[1].length) +
            ": " +
            candidate.slice(0, parsed.used).trim(),
          page: page.page,
          source: page.ocr ? "ocr" : "text",
          start_date: parsed.first.date,
          end_date: parsed.last?.date ?? null,
          year: parsed.error ? null : parsed.first.year,
          month: parsed.error ? null : parsed.first.month,
        });
      }
    }
  }
  const periods = [
    ...new Set(
      evidence
        .filter((e) => e.month && e.year)
        .map((e) => e.year + "/" + e.month),
    ),
  ];
  if (periods.length > 1)
    issues.push(
      "O PDF contém campos de período/competência conflitantes. Confira as páginas de origem.",
    );
  const chosen =
    periods.length === 1 && !issues.length
      ? periods[0].split("/").map(Number)
      : null;
  return {
    year: chosen?.[0] ?? null,
    month: chosen?.[1] ?? null,
    evidence,
    issues: [...new Set(issues)],
  };
}
