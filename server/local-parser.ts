import { Decimal } from "decimal.js";
import type { Extraction } from "./extract.js";
import type { PdfPage } from "./local-pdf.js";
import { sum, cnpjValid, labels, isSimples } from "../shared/domain.js";
import { pdfAmounts, normalizeOcrDecimals } from "./pdf-money.js";
import { readDocumentPeriod } from "./document-period.js";
import { validCfopGroup } from "./cfop-groups.js";
import {
  isDasText,
  parseDas,
  parseSimplesPurchases,
} from "./simples-parser.js";
import { readDocumentCompany } from "./document-company.js";
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
const amounts = pdfAmounts;
export function parseLocal(
  pages: PdfPage[],
  requested: string,
  regime = "",
  nativePages: PdfPage[] = [],
): Extraction {
  let decimalFixes = 0;
  const lines = pages
    .flatMap((p) =>
      p.text.split(/\r?\n/).map((text, index) => {
        if (p.ocr) {
          const normalized = normalizeOcrDecimals(text);
          text = normalized.text;
          decimalFixes += normalized.changes;
        }
        return {
          text: text.trim(),
          f: fold(text.trim()).replace(/\s+/g, " "),
          page: p.page,
          reliable: !p.ocr || (p.lineConfidence?.[index] ?? 100) >= 60,
          cells: p.lineTokens?.[index]?.flatMap((token, i, words) => {
            if (token.text.includes("%") || /^%/.test(words[i + 1]?.text || ""))
              return [];
            const values = amounts(normalizeOcrDecimals(token.text).text);
            return values.length === 1
              ? [
                  {
                    value: values[0],
                    confidence: token.confidence,
                    reviewed: !!token.reviewed,
                  },
                ]
              : [];
          }),
        };
      }),
    )
    .filter((l) => l.text);
  const all = lines.map((l) => l.f).join("\n");
  const cn = [
    ...all.matchAll(
      /cnpj(?:\/cpf)?\s*:?\s*(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/g,
    ),
  ].map((m) => m[1].replace(/\D/g, ""));
  const documentPeriod = readDocumentPeriod(pages);
  const darf =
    /documento de arrecadacao/.test(all) &&
    /previdenciaria empresa|cp patronal/.test(all);
  const summary = /resumo (?:geral|da folha)/.test(all);
  const gpsStart = lines.findIndex((l) => /^\*?\s*g\s*p\s*s\b/.test(l.f));
  const gps =
    summary &&
    gpsStart >= 0 &&
    lines.some((l) => /^empresa funcionarios\s*:/.test(l.f));
  const kind = isDasText(all)
    ? "das"
    : /(?:registro|demonstrativo) de apura.{1,3}o (?:do |de )?icms/.test(all)
      ? "icms"
      : /(?:registro|demonstrativo) de apura.{1,3}o (?:do |de )?ipi/.test(all)
        ? "ipi"
        : /planilha de lucro presumido\s*\/\s*real|apuracao (?:de )?pis (?:e |\/)?cofins/.test(
              all,
            )
          ? "pis_cofins"
          : darf || (summary && (/dctf\s*web/.test(all) || gps))
            ? "cpp"
            : null;
  const result: Extraction = {
    ...(kind === "das"
      ? {
          ...readDocumentCompany(pages),
          cnpj_present: /\bcnpj\b/.test(all) || cn.length > 0,
        }
      : {}),
    cnpj: new Set(cn).size === 1 && cnpjValid(cn[0]) ? cn[0] : null,
    year: documentPeriod.year,
    month: documentPeriod.month,
    document_type: kind,
    cfop_table_complete: false,
    cfops: [],
    fields: [],
    warnings: [],
    identity_issues: [...documentPeriod.issues],
    period_evidence: documentPeriod.evidence,
  };
  if (new Set(cn).size > 1)
    result.identity_issues!.push(
      "O PDF contém mais de um CNPJ ou leituras conflitantes da identificação. Confira as páginas.",
    );
  if (pages.some((p) => p.focused_confirmations))
    result.warnings.push(
      "Totais e valores com baixa legibilidade foram relidos por trecho e conferidos antes do preenchimento.",
    );
  if (pages.some((p) => p.ocr))
    result.warnings.push(
      "PDF lido por OCR local. Confira cada valor e a página de origem antes de confirmar.",
    );
  if (decimalFixes)
    result.warnings.push(
      "OCR: separadores decimais com ponto foram normalizados para duas casas. Confira os valores na página original.",
    );
  if (kind !== requested) {
    result.warnings.push(
      "Modelo não reconhecido para este tipo. Nenhum valor foi inferido; confira manualmente.",
    );
    return result;
  }
  if (kind === "das" || (kind === "icms" && isSimples(regime))) {
    const parsed =
      kind === "das"
        ? parseDas(pages, nativePages)
        : parseSimplesPurchases(pages);
    return {
      ...result,
      fields: parsed.fields,
      warnings: [...result.warnings, ...parsed.warnings],
    };
  }
  const readable = (line: (typeof lines)[number], value: string | null) =>
    value !== null &&
    (line.cells === undefined
      ? line.reliable
      : (line.cells.find((c) => new Decimal(c.value).eq(value))?.confidence ??
          0) >= 60);
  function put(key: string, matches: typeof lines, abs = false) {
    if (
      matches.length === 1 &&
      amounts(matches[0].text).length === 1 &&
      !readable(matches[0], amounts(matches[0].text)[0])
    )
      result.warnings.push(
        `${labels[key] || key}: número com baixa legibilidade na página ${matches[0].page}. Confira a origem antes de preencher.`,
      );
    const valid =
      matches.length === 1 &&
      amounts(matches[0].text).length === 1 &&
      readable(matches[0], amounts(matches[0].text)[0]);
    const value = valid ? amounts(matches[0].text)[0] : null;
    const cells =
      value !== null
        ? matches[0].cells?.filter((c) => new Decimal(c.value).eq(value))
        : undefined;
    result.fields.push({
      key,
      value:
        value !== null && abs ? new Decimal(value).abs().toFixed(2) : value,
      evidence: matches.map((l) => l.text).join(" | ") || "Não identificado",
      page: matches.length === 1 ? matches[0].page : null,
      ...(cells?.length === 1 && cells[0].reviewed
        ? { verified_by_crop: true }
        : {}),
    });
  }
  if (kind === "cpp" && darf) {
    const revenueRows = lines
      .filter((l) => /^\d{4}\s/.test(l.f))
      .map((l) => ({
        ...l,
        code: l.f.slice(0, 4),
        value: readable(l, amounts(l.text)[0] ?? null)
          ? amounts(l.text)[0]
          : null,
      }));
    const totalLines = lines.filter((l) => /^totais\s/.test(l.f));
    const total =
      totalLines.length === 1 &&
      readable(totalLines[0], amounts(totalLines[0].text)[0] ?? null)
        ? amounts(totalLines[0].text)[0]
        : null;
    const valid =
      revenueRows.length > 0 &&
      revenueRows.every((l) => l.value !== null) &&
      new Set(revenueRows.map((l) => l.code)).size === revenueRows.length &&
      total &&
      sum(revenueRows.map((l) => l.value)) === new Decimal(total).toFixed(2);
    const employer = revenueRows.filter(
      (l) =>
        l.code === "1138" &&
        lines
          .slice(
            lines.indexOf(lines.find((x) => x.text === l.text)!),
            lines.indexOf(lines.find((x) => x.text === l.text)!) + 4,
          )
          .some((x) => /cp patronal.*empregad/.test(x.f)),
    );
    const third = revenueRows.filter((l) =>
      /contribui.{1,3}o.*terceir|cide.*terceir/.test(l.f),
    );
    const rat = revenueRows.filter(
      (l) => l.code === "1646" && /risco ambiental|gilrat/.test(l.f),
    );
    result.fields.push({
      key: "empresa_empregados_avulso",
      value: valid && employer.length === 1 ? employer[0].value : null,
      evidence: employer.map((l) => l.text).join(" | ") || "Não identificado",
      page: employer[0]?.page ?? null,
    });
    result.fields.push({
      key: "terceiros",
      value: valid && third.length ? sum(third.map((l) => l.value)) : null,
      evidence: third.map((l) => l.text).join(" + ") || "Não identificado",
      page: third[0]?.page ?? null,
    });
    result.fields.push({
      key: "rat",
      value: valid && rat.length === 1 ? rat[0].value : null,
      evidence: rat.map((l) => l.text).join(" | ") || "RAT não identificado",
      page: rat[0]?.page ?? null,
    });
    if (!valid)
      result.warnings.push(
        "A composição do DARF não foi validada contra o total impresso. Confira os componentes manualmente.",
      );
    result.warnings.push(
      "CPP = empresa empregados/avulsos + terceiros + RAT (GILRAT ajustado). Valores descontados dos segurados não entram nesta composição.",
    );
  }
  if (kind === "cpp" && !darf) {
    // Recognize the two explicit report layouts, retaining the employer column.
    const start = gps
      ? gpsStart
      : lines.findIndex((l) => /dctf\s*web/.test(l.f));
    const end = lines.findIndex(
      (l, i) => i > start && /informa.{1,4}es auxiliares/.test(l.f),
    );
    const block = lines.slice(start, end < 0 ? undefined : end);
    // Layout columns may put FGTS and DARF on the same row: retain first column.
    const col = block.map((l) => ({
      ...l,
      text: l.text
        .split(/\s*\|\s*/)[0]
        .split(/\s{3,}/)
        .slice(0, 2)
        .join(" "),
    }));
    put(
      "empresa_empregados_avulso",
      col.filter((l) =>
        gps
          ? /^empresa funcionarios\s*:/.test(l.f)
          : /^empresa empregados\/avulso\s*:/.test(l.f),
      ),
    );
    put(
      "terceiros",
      col.filter((l) =>
        gps
          ? /^terceiros(?:\s+\d+(?:[,.]\d+)?\s*%)?\s*:/.test(l.f)
          : /^terceiros\s*:/.test(l.f),
      ),
    );
    // Ignore Total RAT in the auxiliary tables and the RAT/FAP percentage.
    // Only the employer RAT line inside the contribution block supplies its amount.
    put(
      "rat",
      block
        .filter((l) => /^rat\b/.test(l.f))
        .map((l) => ({
          ...l,
          // RAT/FAP labels contain large internal gaps. Keep them with their value,
          // cutting only at a real neighbouring column, instead of at the gaps.
          text: l.text.split(
            /\s*\|\s*|\b(?:fgts|darf|irrf|base de c[aá]lc|c[aá]lculo|cr[eé]dito do trabalhador)\b/i,
          )[0],
        })),
    );
    if (gps)
      result.warnings.push(
        "Quadro GPS do Resumo Geral: CPP = Empresa Funcionários + Terceiros + RAT. Descontos dos empregados, FGTS e Total Líquido não entram na soma. O próprio relatório informa que os valores podem diferir do eSocial; confira a apuração correspondente.",
      );
  }
  if (kind === "icms") {
    for (const l of lines) {
      const m = l.text.match(/^([123567]\.?\d{3})\s+(.+)$/);
      if (m) {
        const first = m[2].match(
          /^(-?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})(?:\s|$)/,
        );
        result.cfops.push({
          cfop: m[1].replace(".", ""),
          value:
            first && readable(l, first[1].replace(/\./g, "").replace(",", "."))
              ? first[1].replace(/\./g, "").replace(",", ".")
              : null,
          evidence: `Página ${l.page}: ${l.text}`,
          page: l.page,
        });
      }
    }
    // The reports also print subtotals after 1xxx, 2xxx, etc. A missing 2101
    // can be proved by a complete 2xxx group even if the sales table is unreadable.
    result.cfop_group_checks = [];
    type CfopPrefix = NonNullable<
      Extraction["cfop_group_checks"]
    >[number]["prefix"];
    let group: { prefix: CfopPrefix; codes: string[] } | null = null;
    for (const line of lines) {
      const code = line.text.match(/^([123567]\.?\d{3})\s/);
      if (code) {
        const cfop = code[1].replace(".", ""),
          prefix = cfop[0] as CfopPrefix;
        if (!group || group.prefix !== prefix) group = { prefix, codes: [] };
        group.codes.push(cfop);
        continue;
      }
      if (!group) continue;
      if (/^(?:004|010|012)\s|^debito do imposto/.test(line.f)) {
        group = null;
        continue;
      }
      const subtotal =
        /^(?:totais|total(?:\s+(?:geral|do grupo|grupo|das? entradas|dos? cfops))?)\s*[:\-]?\s+\d|^-?(?:\d[\d.]*),\d{2}(?:\s|$)/i.test(
          line.text,
        );
      if (!subtotal) continue;
      const total = amounts(line.text)[0] ?? null;
      if (total !== null && readable(line, total)) {
        const check = {
          prefix: group.prefix,
          total,
          cfops: group.codes,
          evidence: `Página ${line.page}: ${line.text}`,
          page: line.page,
        };
        if (
          validCfopGroup(check, result.cfops) &&
          !result.cfop_group_checks.some((c) => c.prefix === check.prefix)
        )
          result.cfop_group_checks.push(check);
      }
      group = null;
    }
    // Some layouts print a single total for all entry prefixes. Validate that
    // table without depending on the separate sales table being legible.
    const entries = result.cfops.filter((c) => /^[123]/.test(c.cfop));
    const lastEntry = lines.reduce(
      (last, l, i) => (/^[123]\.?\d{3}\s/.test(l.text) ? i : last),
      -1,
    );
    const entryEnd = lines.findIndex(
      (l, i) =>
        i > lastEntry &&
        (/^[567]\.?\d{3}\s/.test(l.text) ||
          /^(?:004|010|012)\s|^debito do imposto/.test(l.f)),
    );
    if (
      entries.length &&
      entries.every((c) => c.value !== null) &&
      new Set(entries.map((c) => c.cfop)).size === entries.length
    ) {
      const total = sum(entries.map((c) => c.value));
      const printed = lines.find(
        (l, i) =>
          i > lastEntry &&
          (entryEnd < 0 || i < entryEnd) &&
          /^(?:totais|total(?:\s+(?:geral|das? entradas))?)\s*[:\-]?\s+\d|^-?(?:\d[\d.]*),\d{2}(?:\s|$)/i.test(
            l.text,
          ) &&
          amounts(l.text)[0] === total &&
          readable(l, total),
      );
      if (printed)
        for (const prefix of ["1", "2", "3"] as const) {
          const subset = entries.filter((c) => c.cfop.startsWith(prefix));
          if (
            !subset.length ||
            result.cfop_group_checks.some((c) => c.prefix === prefix)
          )
            continue;
          result.cfop_group_checks.push({
            prefix,
            total: sum(subset.map((c) => c.value))!,
            cfops: subset.map((c) => c.cfop),
            page: printed.page,
            evidence: `Página ${printed.page}: entradas conferidas pelo total ${total}; grupo ${prefix}xxx conferido nesta composição. ${printed.text}`,
          });
        }
    }
    // Missing codes are zero only with a complete table or a reconciled prefix.
    const entry = lines.findIndex((l) => /^entradas\b/.test(l.f));
    const exit = lines.findIndex((l) => /^saidas\b/.test(l.f));
    const endTable = lines.findIndex(
      (l, i) => i > exit && /debito do imposto/.test(l.f),
    );
    const complete = (block: typeof lines) => {
      const totals = block.filter((l) => /^totais\s/.test(l.f));
      const cfops = block.filter((l) => /^[123567]\.?\d{3}\s/.test(l.text));
      const values = cfops.map((l) => {
        const m = l.text.match(/^[123567]\.?\d{3}\s+(-?[\d.]+,\d{2})(?:\s|$)/);
        return m && readable(l, m[1].replace(/\./g, "").replace(",", "."))
          ? m[1].replace(/\./g, "").replace(",", ".")
          : null;
      });
      return (
        totals.length === 1 &&
        values.length > 0 &&
        values.every((v) => v !== null) &&
        sum(values) === amounts(totals[0].text)[0]
      );
    };
    result.cfop_table_complete =
      entry >= 0 &&
      exit > entry &&
      endTable > exit &&
      complete(lines.slice(entry, exit)) &&
      complete(lines.slice(exit, endTable));
    put(
      "debito_icms",
      lines.filter((l) => /^004\s*(?:[-–—]\s*)?total\s+debito/.test(l.f)),
    );
    put(
      "credito_icms",
      lines.filter((l) => /^010\s*(?:[-–—]\s*)?total\s+credito/.test(l.f)),
      true,
    );
    const finals = lines.filter((l) => /^012\s*(?:[-–—]\s*)?total\b/.test(l.f));
    // Some print-to-PDF layouts position the final amount on the preceding line.
    const resolved = finals.map((l) => {
      if (amounts(l.text).length) return l;
      const prev = lines[lines.indexOf(l) - 1];
      return prev && /^-?[\d.,]+$/.test(prev.text) && prev.page === l.page
        ? {
            ...l,
            text: l.text + " " + prev.text,
            reliable: l.reliable && prev.reliable,
            cells: prev.cells,
          }
        : l;
    });
    put("icms", resolved);
  }
  if (kind === "ipi") {
    put(
      "debito_ipi",
      lines.filter((l) =>
        /^(?:004\s*[-–]\s*)?total (?:de )?debitos?(?: do imposto)?\s/.test(l.f),
      ),
    );
    put(
      "credito_ipi",
      lines.filter((l) =>
        /^(?:010\s*[-–]\s*)?total (?:de )?creditos?(?: do imposto)?\s/.test(
          l.f,
        ),
      ),
      true,
    );
    const payable = lines.filter((l) =>
      /^(?:ipi |imposto )?(?:a recolher|a pagar|saldo devedor)\s/.test(l.f),
    );
    const credit = lines.filter((l) =>
      /^(?:ipi )?saldo credor(?: para o periodo seguinte)?\s/.test(l.f),
    );
    if (payable.length === 1 && credit.length === 0) put("ipi", payable);
    else if (credit.length === 1 && payable.length === 0) {
      put("ipi", credit);
      const f = result.fields.find((f) => f.key === "ipi")!;
      if (f.value !== null)
        f.value = new Decimal(f.value).abs().negated().toFixed(2);
    }
    result.warnings.push(
      "IPI: leitor por rótulos explícitos. Modelo sem correspondência permanece para preenchimento manual.",
    );
  }
  if (kind === "pis_cofins") {
    const revenueStart = lines.findIndex((l) =>
      /^receitas\s*[-–]\s*(?:irpj|imposto de renda)/.test(l.f),
    );
    const revenueEnd = lines.findIndex(
      (l, i) => i > revenueStart && /^bases para/.test(l.f),
    );
    const revenue =
      revenueStart >= 0 && revenueEnd > revenueStart
        ? lines.slice(revenueStart + 1, revenueEnd)
        : [];
    put(
      "vendas_mercadorias",
      revenue.filter((l) => /^vendas\s/.test(l.f)),
    );
    const serviceRows = revenue.filter((l) =>
      /^(?:servicos|prestacao de servicos|receita(?:s)? de servicos|vendas de servicos)\s*[:\s]/.test(
        l.f,
      ),
    );
    put("vendas_servicos", serviceRows);
    if (!serviceRows.length && revenue.length) {
      const field = result.fields.find((f) => f.key === "vendas_servicos")!;
      field.evidence =
        "Não consta linha separada de receita de serviços no bloco Receitas - IRPJ. Confirme na conferência se o valor é zero ou se há outro documento de serviços.";
      field.page = lines[revenueStart].page;
    }
    put(
      "irpj",
      lines.filter((l) => /^irpj a recolher\s/.test(l.f)),
    );
    put(
      "csll",
      lines.filter((l) =>
        /^(?:contribui.{1,3}o social|csll) a recolher\s/.test(l.f),
      ),
    );
    for (const tax of ["pis", "cofins"]) {
      put(
        tax,
        lines.filter((l) =>
          new RegExp(`^${tax} saldo credor/devedor\\s`).test(l.f),
        ),
      );
      const starts = lines
        .map((l, i) =>
          new RegExp(`^imposto bruto\\s*-\\s*${tax}$`).test(l.f) ? i : -1,
        )
        .filter((i) => i >= 0);
      const start = starts.length === 1 ? starts[0] : -1;
      const end = lines.findIndex(
        (l, i) => i > start && /^sub total do imposto/.test(l.f),
      );
      const rows =
        start >= 0 && end > start
          ? lines.slice(start + 1, end).filter((l) => /^sobre cst:/.test(l.f))
          : [];
      for (const side of ["debito", "credito"]) {
        const selected = rows.filter((l) => {
          const code = Number(l.f.match(/cst:\s*(\d+)/)?.[1]);
          return side === "debito"
            ? code >= 1 && code < 50
            : code >= 50 && code <= 66;
        });
        const vals = selected.map((l) =>
          amounts(l.text).length === 1 && readable(l, amounts(l.text)[0])
            ? new Decimal(amounts(l.text)[0]).abs().toFixed(2)
            : null,
        );
        result.fields.push({
          key: side + "_" + tax,
          value: selected.length ? sum(vals) : null,
          evidence:
            selected.map((l) => `Página ${l.page}: ${l.text}`).join(" | ") ||
            "Não identificado",
          page: selected[0]?.page ?? null,
        });
        if (vals.includes(null))
          result.warnings.push(
            `${side} ${tax.toUpperCase()}: há linha CST sem valor legível. Não foi considerada zero; informe o total após conferir.`,
          );
      }
    }
    result.warnings.push(
      "Saldos finais são os impressos no documento; não foram recalculados a partir dos subtotais.",
    );
  }
  return result;
}
