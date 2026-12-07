import { Decimal } from "decimal.js";
import type { Extraction } from "./extract.js";
import type { PdfPage } from "./local-pdf.js";
import { sum } from "../shared/domain.js";
import { pdfAmounts, normalizeOcrDecimals } from "./pdf-money.js";
import {
  dasTotalLabel,
  dasCentralizedHeading,
  dasRevenueHeading,
  dasNetHeader,
  dasNetSpan,
} from "./das-labels.js";
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
function documentLines(pages: PdfPage[]) {
  return pages
    .flatMap((p) =>
      p.text.split(/\r?\n/).map((raw, index) => {
        const text = p.ocr ? normalizeOcrDecimals(raw).text : raw;
        return {
          text: text.trim(),
          rawText: text,
          f: fold(text),
          page: p.page,
          ocr: p.ocr,
          confidence: p.lineConfidence?.[index] ?? 100,
          tokens: p.lineTokens?.[index],
          values: pdfAmounts(text),
        };
      }),
    )
    .filter((l) => l.text);
}
type Line = ReturnType<typeof documentLines>[number];
function reliable(line: Line, index: number) {
  if (!line.ocr) return true;
  if (!line.tokens) return line.confidence >= 60;
  const cells = line.tokens.flatMap((t, i, words) =>
    t.text.includes("%") || /^%/.test(words[i + 1]?.text || "")
      ? []
      : pdfAmounts(normalizeOcrDecimals(t.text).text).map((value) => ({
          ...t,
          value,
        })),
  );
  return (
    cells.length === line.values.length &&
    cells[index]?.value === line.values[index] &&
    cells[index].confidence >= 60
  );
}
function reviewed(line: Line, index: number) {
  if (!line.ocr || !line.tokens) return false;
  const cells = line.tokens.filter(
    (t) =>
      pdfAmounts(normalizeOcrDecimals(t.text).text).length === 1 &&
      !t.text.includes("%"),
  );
  return cells.length === line.values.length && !!cells[index]?.reviewed;
}
export function isDasText(text: string) {
  const f = fold(text);
  return (
    /conferencias?\s+(?:(?:do|de)\s+)?das\b/.test(f) ||
    (/\breceita\s*:\s*\d{3}\b/.test(f) &&
      dasNetHeader.test(f) &&
      /(?:valor\s+do\s+imposto|total\s+do\s+imposto)/.test(f))
  );
}
type CurrencyCell = {
  value: string | null;
  text: string;
  reliable: boolean;
  reviewed: boolean;
  left: number;
  right: number;
};
function currencyCells(line: Line): CurrencyCell[] {
  if (line.tokens) {
    return line.tokens
      .filter(
        (t, i, words) =>
          /[\d][.,]/.test(t.text) &&
          !t.text.includes("%") &&
          !/^%/.test(words[i + 1]?.text || ""),
      )
      .map((t) => {
        const values = pdfAmounts(normalizeOcrDecimals(t.text).text);
        return {
          value: values.length === 1 ? values[0] : null,
          text: t.text,
          reliable: t.confidence >= 60,
          reviewed: !!t.reviewed,
          left: t.left ?? NaN,
          right: (t.left ?? NaN) + (t.width ?? NaN),
        };
      });
  }
  // Retain invalid tokens in their cells. An unreadable monofásico column
  // cannot shift another amount into the Receita Líq. Mês column.
  let parts = [...line.rawText.matchAll(/\S(?:.*?\S)?(?=\s{2,}|$)/g)];
  if (parts.length < 4) parts = [...line.rawText.matchAll(/\S+/g)];
  return parts
    .filter((m) => /[\d][.,]/.test(m[0]) && !m[0].includes("%"))
    .map((m) => {
      const values = pdfAmounts(m[0]);
      return {
        value: values.length === 1 ? values[0] : null,
        text: m[0],
        reliable: !line.ocr || line.confidence >= 60,
        reviewed: false,
        left: m.index!,
        right: m.index! + m[0].length,
      };
    });
}
function netCell(
  header: Line,
  row: Line,
  columns: number,
): CurrencyCell | undefined {
  const cells = currencyCells(row);
  if (cells.length === columns) return cells[3];
  if (
    header.tokens?.every(
      (t) => Number.isFinite(t.left) && Number.isFinite(t.width),
    ) &&
    row.tokens?.every(
      (t) => Number.isFinite(t.left) && Number.isFinite(t.width),
    )
  ) {
    const tokens = header.tokens,
      range = dasNetSpan(tokens);
    const span = range ? tokens.slice(range.start, range.end) : [];
    if (range) {
      const first = span[0].left!,
        last = span.at(-1)!;
      const end = last.left! + last.width!,
        previous = tokens[range.start - 1],
        next = tokens[range.end];
      const low = previous
        ? (previous.left! + previous.width! + first) / 2
        : first - 10;
      const high = next ? (end + next.left!) / 2 : end + (end - first) / 2;
      const match = cells.filter(
        (c) => (c.left + c.right) / 2 > low && (c.left + c.right) / 2 < high,
      );
      return match.length === 1 ? match[0] : undefined;
    }
  }
  // A complete row has an explicit fourth cell even if another monetary token
  // is damaged. Never take the tail of a number or recalculate the net amount.
  return cells.length === columns ? cells[3] : undefined;
}
function finalDas(lines: Line[], requireCentralized = false) {
  const centralized = lines.flatMap((line, index) =>
    dasCentralizedHeading.test(line.f) ? [{ line, index }] : [],
  );
  if (centralized.length > 1 || (requireCentralized && !centralized.length))
    return {
      line: undefined as Line | undefined,
      value: null as string | null,
      proof: false,
      count: centralized.length,
    };
  const context = centralized[0];
  if (context) {
    const tail = lines.slice(context.index + 1);
    const boundary = tail.findIndex(
      (l) =>
        dasRevenueHeading.test(l.f) ||
        /^(?:valores\s+no\s+mercado|pis\s*\/\s*cofins\s+monofasico|resumo\s+da\s+apuracao|detalhamento\s+da\s+apuracao)\b/.test(
          l.f,
        ),
    );
    lines = boundary < 0 ? tail : tail.slice(0, boundary);
  }
  const evidenceLine = (line: Line): Line =>
    context ? { ...line, text: context.line.text + " | " + line.text } : line;
  // Reports repeat Total do Imposto for each market. Only the explicitly
  // identified centralized closing can override those intermediate summaries.
  // Without that closing context, multiple totals remain ambiguous.
  const headings = lines.flatMap((line, index) =>
    dasTotalLabel.test(line.f) ? [{ line, index }] : [],
  );
  if (headings.length !== 1)
    return {
      line: undefined as Line | undefined,
      value: null as string | null,
      proof: false,
      count: headings.length,
    };
  const { line, index } = headings[0];
  const after = line.text.replace(dasTotalLabel, "").trim();
  if (
    line.values.length === 1 &&
    reliable(line, 0) &&
    new Decimal(line.values[0]).gte(0)
  )
    return {
      line: evidenceLine(line),
      value: line.values[0],
      proof: reviewed(line, 0),
      count: 1,
    };
  if (!after || /^(?:r\s*\$)?\s*[:|_*.-]*$/i.test(after)) {
    // Print drivers can put the bold amount immediately before/after its label.
    const candidates = [lines[index + 1], lines[index - 1]].filter(
      (l): l is Line =>
        !!l &&
        l.page === line.page &&
        /^(?:r\s*\$\s*)?-?[\d.,]+\s*\*?$/i.test(l.text),
    );
    if (
      candidates.length === 1 &&
      candidates[0].values.length === 1 &&
      reliable(candidates[0], 0) &&
      new Decimal(candidates[0].values[0]).gte(0)
    ) {
      const amount = candidates[0];
      return {
        line: evidenceLine({
          ...amount,
          text: line.text + " | " + amount.text,
        }),
        value: amount.values[0],
        proof: reviewed(amount, 0),
        count: 1,
      };
    }
  }
  return { line: evidenceLine(line), value: null, proof: false, count: 1 };
}
// Read only the final Total do Imposto, never a per-receita Valor do Imposto.
export function parseDas(
  pages: PdfPage[],
  nativePages: PdfPage[] = [],
): Pick<Extraction, "fields" | "warnings"> {
  const lines = documentLines(pages),
    warnings: string[] = [];
  const nativeLines = documentLines(nativePages.filter((p) => !p.ocr));
  const centralized = [...lines, ...nativeLines].some((l) =>
    dasCentralizedHeading.test(l.f),
  );
  const original = finalDas(nativeLines, centralized);
  const own = finalDas(lines, centralized);
  // Hybrid PDFs may have raster tables and a native-text final total.
  const resolved = !own.count
    ? original
    : own.count === 1 &&
        own.value === null &&
        own.line?.values.length === 0 &&
        original.value !== null
      ? original
      : own;
  const finalLine = resolved.line,
    tax = resolved.value;
  const starts = lines.flatMap((l, i) =>
    dasRevenueHeading.test(l.f) ? [i] : [],
  );
  const blocks = starts.map((start, i) => {
    const end = starts[i + 1] ?? lines.length;
    const block = lines.slice(start, end),
      heading = block[0];
    const code = heading.f.match(dasRevenueHeading)![1];
    let header = block.findIndex((l) => dasNetHeader.test(l.f));
    if (header < 0)
      header = block.findIndex(
        (l, i) =>
          /(?:receita|rec\.?)\s*li[qg](?:uida)?\.?/.test(l.f) &&
          dasNetHeader.test(l.f + " " + (block[i + 1]?.f || "")),
      );
    const description = block
      .slice(0, header < 0 ? 6 : header)
      .map((l) => l.f)
      .join(" ");
    const goods = /(?:re)?venda\s+de\s+mercadoria/.test(description);
    const services = /presta[cg][ad][o0]\s+(?:de\s+)?servi(?:[cg]|¢g?)o/.test(
      description,
    );
    const model061 =
      code === "061" &&
      /anexo\s*[:.-]?\s*3\b/.test(description) &&
      !goods &&
      (!heading.ocr ||
        !heading.tokens ||
        heading.tokens
          .filter((t) => t.text.includes(code))
          .every((t) => t.confidence >= 80));
    const inconsistent =
      code === "061" && goods && /anexo\s*[:.-]?\s*3\b/.test(description);
    const kind =
      inconsistent || (goods && services)
        ? null
        : services
          ? "vendas_servicos"
          : goods
            ? "vendas_mercadorias"
            : model061
              ? "vendas_servicos"
              : null;
    const headerText =
      header >= 0
        ? block
            .slice(header, header + 2)
            .map((l) => l.f)
            .join(" ")
        : "";
    const columns =
      4 +
      (/isento|icms\s*\/\s*iss/.test(headerText) ? 1 : 0) +
      (/monofad?sico/.test(headerText) ? 1 : 0);
    let row: Line | undefined, selected: CurrencyCell | undefined;
    if (header >= 0) {
      for (const l of block.slice(header + 1, header + 6)) {
        if (
          /apura[cg]ao|base\s+(?:abaixo|de)|valor\s+do\s+imposto|aliquota/.test(
            l.f,
          ) ||
          dasTotalLabel.test(l.f)
        )
          break;
        if (currencyCells(l).length >= 3) {
          row = l;
          selected = netCell(block[header], l, columns);
          break;
        }
      }
    }
    const first = row ? currencyCells(row).slice(0, 3) : [];
    const balanced =
      !selected || selected.value === null
        ? false
        : row &&
            currencyCells(row).length === columns &&
            first.length === 3 &&
            first.every((c) => c.value !== null && c.reliable)
          ? new Decimal(first[0].value!)
              .minus(first[1].value!)
              .minus(first[2].value!)
              .eq(selected.value)
          : true;
    const value =
      selected?.reliable &&
      selected.value !== null &&
      selected.value !== undefined &&
      new Decimal(selected.value).gte(0) &&
      balanced
        ? selected.value
        : null;
    if (model061 && !services)
      warnings.push(
        "DAS: Receita 061 classificada como serviços pelo código e Anexo 3 do modelo apresentado. Confira a descrição no PDF.",
      );
    if (!kind)
      warnings.push(
        `DAS: natureza da Receita ${code} não reconhecida. Confira mercadorias e serviços manualmente.`,
      );
    if (value === null)
      warnings.push(
        `DAS: Receita Líq. Mês da Receita ${code} não foi identificada com segurança ou não confere com receita bruta, saldo credor e devoluções.`,
      );
    return {
      code,
      kind,
      value,
      page: row?.page ?? heading.page,
      reviewed: !!selected?.reviewed,
      evidence: `${heading.text} — Página ${heading.page}: ${header >= 0 ? block[header].text : "Receita Líq. Mês não identificada"} | ${row?.text || "Valor não identificado"}`,
    };
  });
  const pageMarks = [
    ...lines,
    ...documentLines(nativePages.filter((p) => !p.ocr)),
  ].flatMap((l) =>
    [...l.f.matchAll(/pagina\s+(\d+)\s+(?:de|\/)\s*(\d+)/g)].map((m) => ({
      page: +m[1],
      total: +m[2],
    })),
  );
  const pagesComplete =
    pages.length > 0 &&
    pages.every((p) => p.text.trim()) &&
    (!pageMarks.length ||
      (pageMarks.every((m) => m.total === pages.length) &&
        new Set(pageMarks.map((m) => m.page)).size === pages.length &&
        pageMarks.every((m) => m.page >= 1 && m.page <= pages.length)));
  const unique = new Set(blocks.map((b) => b.code)).size === blocks.length;
  const noMovement =
    blocks.length === 0 &&
    tax !== null &&
    new Decimal(tax).isZero() &&
    lines.some((l) => /\bsem movimento\b|\bnao houve receitas?\b/.test(l.f));
  const complete =
    (!!finalLine || centralized) &&
    (blocks.length > 0 || noMovement) &&
    pagesComplete &&
    unique &&
    blocks.every((b) => b.kind);
  if (!unique)
    warnings.push(
      "DAS: há códigos de Receita repetidos. Os blocos não foram somados automaticamente.",
    );
  if (!complete)
    warnings.push(
      "DAS: relatório incompleto ou com bloco de receita pendente. Receitas não foram somadas parcialmente e ausência de serviços não foi convertida em zero.",
    );
  if (tax === null)
    warnings.push(
      "DAS: Total do Imposto não identificado com segurança. Valor do Imposto de um bloco não substitui o total mensal.",
    );
  const fields: Extraction["fields"] = [
    "vendas_mercadorias",
    "vendas_servicos",
  ].map((key) => {
    const selected = blocks.filter((b) => b.kind === key);
    return {
      key,
      value: complete
        ? selected.length
          ? sum(selected.map((b) => b.value))
          : "0.00"
        : null,
      evidence: selected.length
        ? `Soma da Receita Líq. Mês: ${selected.map((b) => b.evidence).join(" + ")}${complete ? "" : " | Relatório incompleto: conferir a soma integral."}`
        : complete
          ? `Relatório DAS completo${noMovement ? ", expressamente sem movimento" : ""}, ${finalLine ? "com Total do Imposto na página " + finalLine.page : "com fechamento de apuração centralizada"}: nenhum bloco de ${key === "vendas_servicos" ? "prestação de serviços" : "venda de mercadorias"}; valor zero para conferência.`
          : "Não identificado: ausência de bloco em leitura incompleta não comprova receita zero.",
      page: selected[0]?.page ?? finalLine?.page ?? null,
      ...(complete && selected.length && selected.every((b) => b.reviewed)
        ? { verified_by_crop: true }
        : {}),
    };
  });
  fields.push({
    key: "imposto_das",
    value: tax,
    evidence: finalLine
      ? `Página ${finalLine.page}: ${finalLine.text}`
      : "Total do Imposto não identificado",
    page: finalLine?.page ?? null,
    ...(tax !== null && resolved.proof ? { verified_by_crop: true } : {}),
  });
  return { fields, warnings };
}
export function parseSimplesPurchases(
  pages: PdfPage[],
): Pick<Extraction, "fields" | "warnings"> {
  const lines = documentLines(pages),
    warnings: string[] = [];
  const start = lines.findIndex((l) =>
    /^[-|\s]*e\s*n\s*t\s*r\s*a\s*d\s*a\s*s\b/.test(l.f),
  );
  const end = lines.findIndex(
    (l, i) =>
      i > start &&
      (/^[-|\s]*s\s*a\s*i\s*d\s*a\s*s\b/.test(l.f) ||
        /^(?:004|010|012)\s*[-–—]|^debito do imposto/.test(l.f)),
  );
  const block =
    start >= 0 ? lines.slice(start + 1, end < 0 ? undefined : end) : [];
  const header = block
    .slice(0, 14)
    .map((l) => l.f)
    .join(" ");
  const layout =
    /valores/.test(header) &&
    /contabeis/.test(header) &&
    /base\s+de\s+calculo/.test(header) &&
    /outras/.test(header);
  const totals = block.filter((l) =>
    /^(?:t\s*o\s*t\s*a\s*i\s*s|total(?:\s+(?:geral|das?\s+entradas))?)\b/.test(
      l.f,
    ),
  );
  const grand = totals.filter((l) =>
    /^total\s+(?:geral|das?\s+entradas)\b/.test(l.f),
  );
  const candidates = grand.length ? grand : totals;
  const line = candidates.length === 1 ? candidates[0] : undefined;
  // Alterdata columns: accounting, base, tax, exempt, others. A missing first
  // cell must not shift an ICMS base or another numeric column into Compras.
  let value =
    layout && line?.values.length === 5 && reliable(line, 0)
      ? line.values[0]
      : null;
  const entries = block.filter((l) => /^[123]\.?\d{3}\s/.test(l.text));
  const known = entries.map((l) =>
    l.values.length === 5 && reliable(l, 0) ? l.values[0] : null,
  );
  if (
    value !== null &&
    entries.length &&
    known.every((v) => v !== null) &&
    !new Decimal(value).eq(sum(known)!)
  ) {
    value = null;
    warnings.push(
      "ICMS Simples: Total de Entradas diverge da composição contábil legível. Confira a página original.",
    );
  }
  if (value === null)
    warnings.push(
      "ICMS Simples: total de Entradas / Valores Contábeis não identificado com segurança. Não foi aplicada a lista de CFOPs do Lucro Real/Presumido.",
    );
  return {
    fields: [
      {
        key: "compras",
        value,
        evidence: line
          ? `Total de ENTRADAS, primeira coluna VALORES CONTÁBEIS — Página ${line.page}: ${line.text}`
          : "Total de Entradas / Valores Contábeis não identificado",
        page: line?.page ?? null,
        ...(value !== null && reviewed(line!, 0)
          ? { verified_by_crop: true }
          : {}),
      },
    ],
    warnings,
  };
}
