import ExcelJS from "exceljs";
import {
  reportHeader,
  monthlyChartRows,
  chartSeriesFor,
} from "../shared/report-layout.js";
import { withAnnualChart } from "./xlsx-chart.js";
function brandedHeader(
  b: ExcelJS.Workbook,
  s: ExcelJS.Worksheet,
  company: any,
  year: number,
  rows: any[],
  month: number,
) {
  const h = reportHeader(company, year, rows, month);
  const brandWidth = Array.from(
    { length: 9 },
    (_, i) => (s.getColumn(i + 1).width || 18) * 7 + 5,
  ).reduce((a, b) => a + b, 0);
  const brandHeight = (brandWidth * 131) / 871;
  for (let r = 1; r <= 7; r++) s.getRow(r).height = (brandHeight * 0.75) / 7;
  const image = b.addImage({
    filename: "public/marca-rocha-ficha.png",
    extension: "png",
  });
  s.addImage(image, {
    tl: { col: 0, row: 0 },
    ext: { width: brandWidth, height: brandHeight },
  });
  function cell(
    range: string,
    value: string,
    fill: string,
    color = "FF132D38",
    bold = true,
  ) {
    s.mergeCells(range);
    const c = s.getCell(range.split(":")[0]);
    c.value = value;
    c.numFmt = "@";
    c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
    c.font = { name: "Arial", size: 10, bold, color: { argb: color } };
    c.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
    c.border = {
      bottom: { style: "thin", color: { argb: "FF253E4B" } },
      top: { style: "thin", color: { argb: "FF253E4B" } },
      left: { style: "thin", color: { argb: "FF253E4B" } },
      right: { style: "thin", color: { argb: "FF253E4B" } },
    };
  }
  cell("A8:G8", "FICHA GESTÃO", "FF00888B", "FFFFFFFF");
  cell("H8:I8", h.formCode, "FF00888B", "FFFFFFFF");
  cell("A9:C9", "APELIDO", "FF40576C", "FFFFFFFF");
  cell("D9:G9", h.code, "FFED7D31");
  cell("H9:I9", "COLABORADOR", "FF40576C", "FFFFFFFF");
  cell("A10:C10", "CNPJ", "FF40576C", "FFFFFFFF");
  cell("D10:G10", h.cnpj, "FFFFFFFF");
  cell("H10:I11", h.collaborator, "FFFFFFFF");
  cell("A11:C11", "RAZÃO SOCIAL", "FF40576C", "FFFFFFFF");
  cell("D11:G11", h.name, "FFFFFFFF");
  cell("A12:C12", "COMPETÊNCIA", "FF40576C", "FFFFFFFF");
  cell("D12:I12", h.period, "FFFFFFFF");
  for (let r = 8; r <= 12; r++) s.getRow(r).height = r === 11 ? 32 : 23;
}
import {
  fields,
  fieldsFor,
  isSimples,
  reportRegime,
  taxColumnsFor,
  labels,
  report,
  sum,
  taxSummary,
} from "../shared/domain.js";
function sheet(
  book: ExcelJS.Workbook,
  name: string,
  cols: { header: string; key: string; width?: number }[],
) {
  const ws = book.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: 1 }],
  });
  ws.columns = cols.map((c) => ({ ...c, width: c.width || 22 }));
  ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  ws.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF214F40" },
  };
  ws.getRow(1).height = 28;
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: cols.length },
  };
  return ws;
}
export async function companiesXlsx(rows: any[]) {
  const b = new ExcelJS.Workbook();
  b.creator = "Rocha Contábil";
  const ws = sheet(b, "Empresas", [
    { header: "Código", key: "internal_code" },
    { header: "Razão social", key: "legal_name", width: 46 },
    { header: "Nome fantasia", key: "trade_name", width: 36 },
    { header: "CNPJ", key: "cnpj" },
    { header: "Regime", key: "default_tax_regime" },
    { header: "Responsável", key: "responsible_name", width: 32 },
    { header: "Supervisor", key: "supervisor_name", width: 32 },
    { header: "IPI", key: "ipi" },
    { header: "Situação", key: "active" },
  ]);
  for (const r of rows)
    ws.addRow({
      ...r,
      cnpj: String(r.cnpj),
      internal_code: String(r.internal_code),
      ipi: r.ipi_review_required
        ? "A confirmar"
        : r.has_ipi
          ? "Sim"
          : "Não se aplica",
      active: r.is_active ? "Ativa" : "Inativa",
    });
  return Buffer.from(await b.xlsx.writeBuffer());
}
export async function annualXlsx(
  company: any,
  year: number,
  rows: any[],
  month = 0,
) {
  const b = new ExcelJS.Workbook();
  b.creator = "Rocha Contábil";
  const selected = month ? rows.filter((r) => r.month === month) : rows;
  const regime = reportRegime(company, selected);
  const simple = isSimples(regime);
  const reportFields =
    regime === "misto" ? [...fields, "imposto_das"] : fieldsFor(regime);
  const chartRegime = reportRegime(company, rows);
  const chartSeries = chartSeriesFor(chartRegime);
  const ws = sheet(b, "Ficha Gestão", [
    { header: "Empresa", key: "company", width: 40 },
    { header: "CNPJ", key: "cnpj" },
    { header: "Competência", key: "period" },
    { header: "Status", key: "status" },
    ...reportFields
      .filter(
        (k) =>
          k !== "folga_caixa" &&
          k !== "despesas" &&
          (!simple || k !== "imposto_das"),
      )
      .map((k) => ({ header: labels[k], key: k })),
    { header: "Total", key: "receita" },
    { header: simple ? "Imposto (DAS)" : "Impostos", key: "impostos" },
    { header: "Resultado", key: "resultado" },
    { header: "Folga de caixa", key: "folga_caixa" },
    { header: "Despesas", key: "despesas" },
    { header: "Resultado final", key: "resultado_final" },
    { header: "Carga total", key: "carga_total" },
  ]);
  const num = (v: any) => (v == null ? null : Number(v));
  for (let m = 1; m <= 12; m++) {
    if (month && m !== month) continue;
    const row = selected.find((r) => r.month === m);
    const values = row?.values || {};
    const calc = report(values, row?.tax_regime || regime);
    const line: any = {
      company: company.legal_name,
      cnpj: company.cnpj,
      period: String(m).padStart(2, "0") + "/" + year,
      status: row?.status || "Não iniciado",
    };
    for (const key of [...reportFields, "folga_caixa"])
      line[key] = num(values[key]);
    line.folga_caixa = num(calc.folga_descontada);
    for (const key of [
      "receita",
      "impostos",
      "resultado",
      "resultado_final",
      "carga_total",
    ] as const)
      line[key] = num(calc[key]);
    ws.addRow(line);
  }
  const total: any = {
    company: "Total informado (campos ausentes deixam total vazio)",
  };
  for (const key of [...reportFields, "folga_caixa"])
    total[key] = selected.length
      ? num(
          sum(
            selected.map((r) =>
              key === "folga_caixa"
                ? report(r.values, r.tax_regime || regime).folga_descontada
                : r.values[key],
            ),
          ),
        )
      : null;
  for (const key of [
    "receita",
    "impostos",
    "resultado",
    "resultado_final",
    "carga_total",
  ] as const)
    total[key] = selected.length
      ? num(
          sum(
            selected.map((r) => report(r.values, r.tax_regime || regime)[key]),
          ),
        )
      : null;
  const t = ws.addRow(total);
  t.font = { bold: true };
  for (let i = 5; i <= ws.columnCount; i++)
    ws.getColumn(i).numFmt = "#,##0.00;[Red]-#,##0.00";
  const info = b.addWorksheet("Leia-me");
  info.getColumn(1).width = 110;
  info.addRows([
    [company.legal_name + " — " + year],
    [
      "Valores em reais. Vazio significa não identificado, não iniciado ou total incompleto.",
    ],
    [
      "Meses excluídos ficam fora desta exportação. Campos vazios não são convertidos em zero.",
    ],
    [
      "Status diferente de fechada indica informação preliminar. Confira os documentos.",
    ],
    [
      "Resultado gerencial segue a fórmula do aplicativo; não substitui demonstrações contábeis.",
    ],
    [
      "Resultado final = resultado − valor absoluto da folga de caixa. A ficha apresenta a folga como valor a descontar, mesmo se digitada negativa. Folga vazia deixa o resultado final vazio; confirme zero quando não houver folga.",
    ],
    [
      simple
        ? "Simples: receitas extraídas da Receita Líq. Mês de cada natureza no DAS; imposto = Total do Imposto. Compras = total contábil de Entradas no ICMS. Despesas são preenchidas manualmente na Conferência."
        : "CPP = empresa empregados/avulsos (ou funcionários) + terceiros + RAT.",
    ],
    [
      simple
        ? "Simples: Resultado = vendas de mercadorias + serviços - DAS - compras - despesas. Despesas são descontadas uma vez. Resultado final = Resultado - valor absoluto da folga de caixa."
        : "Carga total = ICMS + IPI + PIS + COFINS + ISS + IRPJ + CSLL + CPP. Usa os valores confirmados de cada tributo; campo ausente mantém o total não informado.",
    ],
    [
      "Na aba Tributos e percentuais: percentual = tributo / vendas totais (mercadorias + serviços). O total usa tributos e vendas acumulados das mesmas competências existentes, sem somar ou tirar média dos percentuais mensais. Vendas ausentes, zeradas ou negativas deixam o percentual vazio.",
    ],
  ]);
  const taxes = b.addWorksheet("Tributos e percentuais", {
    views: [{ state: "frozen", ySplit: 15, xSplit: 1, showGridLines: false }],
    pageSetup: {
      orientation: "landscape",
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 1,
    },
  });
  const columns = [
    { header: "Competência", key: "period", width: 15 },
    { header: "Situação", key: "status", width: 24 },
    { header: "Vendas totais (R$)", key: "sales", width: 23 },
    ...taxColumnsFor(regime).flatMap((c) => [
      { header: `${c.label} (R$)`, key: c.key, width: 21 },
      {
        header: `${c.label} (sobre vendas)`,
        key: c.key + "_percentual",
        width: 19,
      },
    ]),
  ];
  if (simple) {
    const percentage = columns.pop()!;
    columns.push(
      { header: "", key: "das_padding_1", width: 12 },
      { header: "", key: "das_padding_2", width: 12 },
      percentage,
      { header: "", key: "percent_padding_1", width: 12 },
      { header: "", key: "percent_padding_2", width: 12 },
    );
  }
  taxes.columns = columns.map(({ key, width }) => ({ key, width }));
  taxes.mergeCells(14, 1, 14, columns.length);
  taxes.getCell("A14").value =
    "% sobre vendas = tributo ÷ (mercadorias + serviços). Total calculado sobre os valores acumulados. Percentual vazio indica base não positiva ou dado ausente.";
  taxes.getRow(14).height = 24;
  const header = taxes.getRow(15);
  header.values = columns.map((c) => c.header);
  header.height = 32;
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF214F40" },
  };
  header.alignment = { vertical: "middle", wrapText: true };
  taxes.autoFilter = {
    from: { row: 15, column: 1 },
    to: { row: 15, column: columns.length },
  };
  function taxLine(
    summary: ReturnType<typeof taxSummary>,
    period: string,
    status: string,
  ) {
    const line: Record<string, string | number | null> = {
      period,
      status,
      sales: num(summary.sales),
    };
    for (const c of summary.metrics) {
      line[c.key] = num(c.value);
      line[c.key + "_percentual"] =
        c.percentage == null ? null : Number(c.percentage) / 100;
    }
    return line;
  }
  for (let m = 1; m <= 12; m++) {
    if (month && m !== month) continue;
    const row = selected.find((r) => r.month === m);
    taxes.addRow(
      taxLine(
        taxSummary(row ? [row] : [], regime),
        `${String(m).padStart(2, "0")}/${year}`,
        row?.status || "Não iniciado",
      ),
    );
  }
  const taxTotal = taxes.addRow(
    taxLine(
      taxSummary(selected, regime),
      "Total informado",
      "Competências existentes",
    ),
  );
  taxTotal.font = { bold: true };
  taxTotal.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFE7F1EB" },
  };
  for (let i = 3; i <= columns.length; i++) {
    const percentage = columns[i - 1].key.endsWith("_percentual");
    const column = taxes.getColumn(i);
    column.numFmt = percentage
      ? "0.00%;[Red]-0.00%"
      : "#,##0.00;[Red]-#,##0.00";
    column.alignment = { horizontal: "right", vertical: "middle" };
    if (percentage)
      for (let r = 16; r < taxTotal.number; r++) {
        taxes.getCell(r, i).fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF2F8F6" },
        };
      }
  }
  for (let r = 16; r <= taxTotal.number; r++) taxes.getRow(r).height = 24;
  if (simple) {
    for (let r = 15; r <= taxTotal.number; r++) {
      taxes.mergeCells(r, 4, r, 6);
      taxes.mergeCells(r, 7, r, 9);
    }
    taxes.autoFilter = {
      from: { row: 15, column: 1 },
      to: { row: 15, column: 3 },
    };
  }
  header.alignment = {
    horizontal: "center",
    vertical: "middle",
    wrapText: true,
  };
  taxes.getCell("A14").alignment = { horizontal: "left", vertical: "middle" };
  brandedHeader(b, taxes, company, year, rows, month);
  taxes.pageSetup.printArea = `A1:${taxes.getColumn(columns.length).letter}${taxTotal.number}`;
  const graph = b.addWorksheet("Análise em gráfico", {
    views: [{ showGridLines: false }],
    pageSetup: {
      orientation: "landscape",
      paperSize: 9,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 2,
    },
  });
  for (let c = 1; c <= 9; c++) graph.getColumn(c).width = c === 7 ? 28 : 18;
  brandedHeader(b, graph, company, year, rows, month);
  graph.mergeCells("A34:I34");
  graph.getCell("A34").value =
    `Evolução mensal de ${year}. Valores ausentes permanecem vazios. Gráfico com as categorias do regime; a pilha não representa o resultado financeiro.`;
  graph.getRow(34).height = 28;
  graph.getCell("A34").alignment = { wrapText: true };
  graph.getRow(36).values = [
    "Mês",
    ...chartSeries.map((s) => s.label),
    "Colaborador",
    "Situação",
  ];
  graph.getRow(36).font = { bold: true, color: { argb: "FFFFFFFF" } };
  graph.getRow(36).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF214F40" },
  };
  for (const r of monthlyChartRows(rows, chartRegime)) {
    const info = rows.find((m) => m.month === r.month);
    graph.addRow([
      r.label,
      ...chartSeries.map((s) => num(r.values[s.key])),
      info?.collaborator_name || "",
      !r.exists
        ? "Sem lançamento"
        : r.incomplete
          ? "Incompleto"
          : info.status || "Informado",
    ]);
  }
  for (let c = 2; c <= chartSeries.length + 1; c++)
    for (let r = 37; r <= 48; r++)
      graph.getCell(r, c).numFmt = "#,##0.00;[Red]-#,##0.00";
  graph.pageSetup.printArea = "A1:I48";
  return withAnnualChart(
    Buffer.from(await b.xlsx.writeBuffer()),
    graph.id,
    rows,
    chartRegime,
  );
}
