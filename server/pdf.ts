import PDFDocument from "pdfkit";
import {
  money,
  percent,
  report,
  sum,
  taxSummary,
  isSimples,
  reportRegime,
} from "../shared/domain.js";
import {
  reportHeader,
  chartGeometry,
  chartSeriesFor,
  chartAxisMoney,
} from "../shared/report-layout.js";
export function annualPdf(
  company: any,
  year: number,
  rows: any[],
  month = 0,
  options: { generatedAt?: string } = {},
) {
  const yearRows = rows;
  rows = month ? rows.filter((r) => r.month === month) : rows;
  const regime = reportRegime(company, rows);
  const simple = isSimples(regime);
  const compactReport = !simple;
  const chartRegime = reportRegime(company, yearRows);
  const chartSeries = chartSeriesFor(chartRegime);
  const identity = reportHeader(company, year, yearRows, month);
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin: 24,
    info: {
      Title: `Ficha Gestão ${company.legal_name} ${year}`,
      ...(options.generatedAt
        ? {
            CreationDate: new Date(options.generatedAt),
            ModDate: new Date(options.generatedAt),
          }
        : {}),
    },
  });
  doc.font("assets/fonts/DejaVuSans.ttf");
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (x) => chunks.push(x));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  const title = (text: string) => {
    const brandWidth = compactReport ? 520 : 780;
    const brandHeight = (brandWidth * 131) / 871;
    const brandTop = compactReport ? 8 : 12;
    doc.image(
      "public/marca-rocha-ficha.png",
      30 + (780 - brandWidth) / 2,
      brandTop,
      { width: brandWidth },
    );
    let y = brandTop + brandHeight;
    const cell = (
      x: number,
      top: number,
      width: number,
      height: number,
      value: string,
      fill: string,
      color = "#132d38",
      size = 7,
    ) => {
      doc.rect(x, top, width, height).fillAndStroke(fill, "#263c49");
      doc
        .fillColor(color)
        .fontSize(size)
        .text(value, x + 3, top + 3, {
          width: width - 6,
          height: height - 4,
          align: "center",
          ellipsis: true,
        });
    };
    const formHeight = compactReport ? 14 : 18;
    cell(
      30,
      y,
      600,
      formHeight,
      "FICHA GESTÃO",
      "#00888b",
      "white",
      compactReport ? 8 : 9,
    );
    cell(630, y, 180, formHeight, identity.formCode, "#00888b", "white", 7);
    y += formHeight;
    const leftWidth = 430,
      labelWidth = 78;
    for (const [label, value, height] of [
      ["APELIDO", identity.code, compactReport ? 12 : 14],
      ["CNPJ", identity.cnpj, compactReport ? 12 : 14],
      ["RAZÃO SOCIAL", identity.name, compactReport ? 24 : 32],
    ] as const) {
      cell(30, y, labelWidth, height, label, "#40576c", "white", 6);
      cell(
        30 + labelWidth,
        y,
        leftWidth - labelWidth,
        height,
        value,
        label === "APELIDO" ? "#ed7d31" : "white",
        undefined,
        label === "RAZÃO SOCIAL" ? 6.5 : 7,
      );
      y += height;
    }
    const metaTop = brandTop + brandHeight + formHeight;
    for (const [x, width, label, value] of [
      [460, 200, "COLABORADOR", identity.collaborator],
      [660, 150, "COMPETÊNCIA", identity.period],
    ] as const) {
      const labelHeight = compactReport ? 11 : 13;
      cell(x, metaTop, width, labelHeight, label, "#40576c", "white", 6);
      cell(
        x,
        metaTop + labelHeight,
        width,
        compactReport ? 37 : 47,
        value,
        "white",
        undefined,
        7,
      );
    }
    doc.x = 30;
    doc.y = y + (compactReport ? 4 : 6);
    doc
      .fillColor("#173e35")
      .fontSize(compactReport ? 10 : 11)
      .text(text);
    doc.moveDown(compactReport ? 0.25 : 0.4);
  };
  title(
    month
      ? "Ficha Gestão • quadro da competência"
      : "Ficha Gestão • quadro anual",
  );
  doc
    .fontSize(compactReport ? 7 : 8)
    .text(
      rows.some((r) => r.validation_method === "automatic")
        ? "Valores em R$. Validação automática registrada. Não confirmadas: PRELIMINARES (*). Ausência de valor: —."
        : "Valores em R$. Competências não confirmadas são PRELIMINARES (*). Ausência de valor: —.",
    );
  const fills = rows.flatMap((r) =>
    Object.values(r.automatic_fills || {}),
  ) as any[];
  if (fills.length)
    doc
      .fontSize(compactReport ? 6.5 : 7)
      .text(
        `Complementos automáticos: ${fills.filter((f) => f.kind === "zero").length} campo(s) com zero; ${fills.filter((f) => f.kind === "previous_month").length} copiado(s) do mês anterior. Origem registrada no sistema.`,
      );
  doc.moveDown(compactReport ? 0.25 : 0.5);
  const table = (
    headers: string[],
    data: string[][],
    widths = headers.map(() => 780 / headers.length),
  ) => {
    let y = doc.y;
    const rowHeight = compactReport ? (month ? 17 : 15) : 20;
    const row = (cells: string[], head = false) => {
      doc.fontSize(7.5);
      if (head) doc.rect(30, y, 780, rowHeight).fill("#173e35");
      let x = 30;
      cells.forEach((v, i) => {
        const width = widths[i];
        doc.fontSize(7.5);
        let size = 7.5;
        while (doc.widthOfString(v) > width - 8 && size > 5) {
          size -= 0.5;
          doc.fontSize(size);
        }
        doc
          .fillColor(head ? "white" : "#202d29")
          .text(v, x + 4, y + (compactReport ? 3.5 : 6), {
            width: width - 8,
            align: i ? "right" : "left",
            lineBreak: false,
          });
        x += width;
      });
      y += rowHeight;
      doc.strokeColor("#d7e1dc").moveTo(30, y).lineTo(810, y).stroke();
    };
    row(headers, true);
    data.forEach((r) => row(r));
    doc.x = 30;
    doc.y = y + (compactReport ? 5 : 9);
  };
  const months = Array.from({ length: 12 }, (_, i) => {
    const r = rows.find((x) => x.month === i + 1);
    const v = r?.values || {};
    const a = report(v, r?.tax_regime || regime);
    return [
      String(i + 1).padStart(2, "0") +
        (r && !["conferida", "fechada"].includes(r.status) ? " *" : ""),
      money(v.vendas_mercadorias),
      money(v.vendas_servicos),
      money(a.receita),
      money(a.impostos),
      money(v.compras),
      money(a.resultado),
      money(a.folga_descontada),
      money(v.despesas),
      money(a.resultado_final),
    ];
  }).filter((_r, i) => !month || i + 1 === month);
  const totals = [
    "vendas_mercadorias",
    "vendas_servicos",
    "receita",
    "impostos",
    "compras",
    "resultado",
    "folga_caixa",
    "despesas",
    "resultado_final",
  ].map((k) =>
    money(
      rows.length
        ? sum(
            rows.map((r) =>
              k === "folga_caixa"
                ? report(r.values, r.tax_regime || regime).folga_descontada
                : k in report(r.values, r.tax_regime || regime)
                  ? (report(r.values, r.tax_regime || regime) as any)[k]
                  : r.values[k],
            ),
          )
        : null,
    ),
  );
  months.push(["TOTAL*", ...totals]);
  table(
    [
      "Mês",
      "Vendas",
      "Serviços",
      "Total",
      "Impostos",
      "Compras",
      "Resultado",
      "Folga de caixa",
      "Despesas",
      "Resultado final",
    ],
    months,
  );
  doc
    .fontSize(compactReport ? 6.8 : 8)
    .text(
      "* Total das competências existentes; campo ausente em mês existente impede seu total.",
    );
  doc
    .fontSize(compactReport ? 7 : 8)
    .text(
      "Resultado = Total - Impostos - Compras - Despesas. Resultado final = Resultado - valor absoluto da folga de caixa. Despesas são descontadas uma vez. Campo ausente mantém o resultado não informado.",
    );
  function drawChart(
    left: number,
    top: number,
    width = 780,
    geometryWidth = 1080,
    geometryHeight = 420,
    compact = false,
  ) {
    const g = chartGeometry(
        yearRows,
        geometryWidth,
        geometryHeight,
        chartRegime,
        compact,
      ),
      scale = width / g.width,
      chartTop = top;
    doc.save().translate(left, chartTop).scale(scale);
    for (const t of g.ticks) {
      doc
        .strokeColor("#dce4e8")
        .lineWidth(1)
        .moveTo(g.left, t.y)
        .lineTo(g.width - g.right, t.y)
        .stroke();
      doc
        .fillColor("#52636d")
        .fontSize(compact ? 9 : 10)
        .text(chartAxisMoney(t.value), 0, t.y - 4, {
          width: g.left - 10,
          align: "right",
          lineBreak: false,
        });
    }
    doc
      .strokeColor("#91a5b0")
      .moveTo(g.left, g.zero)
      .lineTo(g.width - g.right, g.zero)
      .stroke();
    for (const b of g.bars) {
      for (const s of b.segments)
        if (s.height) doc.rect(s.x, s.y, s.width, s.height).fill("#" + s.color);
      if (compact) {
        doc
          .fontSize(10)
          .fillColor("#52636d")
          .text(
            b.label.slice(0, 3) + (b.incomplete ? " *" : ""),
            b.center - 27,
            g.height - g.bottom + 9,
            { width: 54, align: "center", lineBreak: false },
          );
      } else {
        doc
          .save()
          .translate(b.center, g.height - g.bottom + 18)
          .rotate(-42)
          .fontSize(10)
          .fillColor("#52636d")
          .text(b.label + (b.incomplete ? " *" : ""), -95, 0, {
            width: 95,
            align: "right",
            lineBreak: false,
          })
          .restore();
      }
    }
    chartSeries.forEach((s, i) => {
      const legendX = compact
        ? g.left + (i * (g.width - g.left - g.right)) / chartSeries.length
        : 240 + i * 142;
      doc.rect(legendX, g.height - 17, 10, 10).fill("#" + s.color);
      doc
        .fontSize(compact ? 10 : 11)
        .fillColor("#52636d")
        .text(s.label, legendX + 15, g.height - 19, {
          width: 110,
          lineBreak: false,
        });
    });
    doc.restore();
    return chartTop + g.height * scale;
  }
  const chartNote =
    "Valores em R$. Meses sem lançamento ficam sem barras. * Dados incompletos: apenas valores informados. A pilha não representa um resultado financeiro.";
  function compactChart() {
    doc.x = 30;
    doc
      .fillColor("#173e35")
      .fontSize(9.5)
      .text(`Análise em Gráfico • evolução mensal de ${year}`);
    let top = doc.y + 3;
    let available = doc.page.height - 24 - top - 16;
    if (available < 105) {
      doc.addPage();
      title(`Análise em Gráfico • evolução mensal de ${year}`);
      top = doc.y + 3;
      available = doc.page.height - 24 - top - 16;
    }
    const height = Math.min(360, (available * 1080) / 780);
    doc.y = drawChart(30, top, 780, 1080, height, true) + 3;
    doc.x = 30;
    doc.fontSize(6.4).fillColor("#52636d").text(chartNote, { width: 780 });
  }
  // The annual summary has room for its graph; the tax detail occupies page 2.
  if (compactReport && !month) compactChart();
  const monthsTax = Array.from({ length: 12 }, (_, i) => {
    const r = rows.find((x) => x.month === i + 1);
    return {
      month:
        String(i + 1).padStart(2, "0") +
        (r && !["conferida", "fechada"].includes(r.status) ? " *" : ""),
      summary: taxSummary(r ? [r] : [], regime),
    };
  }).filter((_r, i) => !month || i + 1 === month);
  const totalTax = taxSummary(rows, regime);
  if (simple || !month) {
    doc.addPage();
    title(
      simple
        ? "Ficha Gestão • Simples Nacional • imposto e percentual"
        : "Ficha Gestão • tributos e percentuais",
    );
  } else {
    doc.x = 30;
    doc.moveDown(0.3);
    doc.fillColor("#173e35").fontSize(9.5).text("Tributos e percentuais");
  }
  doc
    .fontSize(compactReport ? 6.8 : 8)
    .text(
      "Base: vendas de mercadorias + serviços. Sobre vendas = tributo ÷ vendas × 100. Valores em R$.",
    );
  doc.moveDown(compactReport ? 0.25 : 0.5);
  const sideChart = simple && !month;
  const taxWidth = sideChart ? 280 : 780;
  const columns = totalTax.metrics;
  const monthWidth = 28,
    groupWidth = (taxWidth - monthWidth) / columns.length;
  const valueWidth = groupWidth * 0.64,
    percentWidth = groupWidth - valueWidth;
  let taxY = doc.y;
  const taxTop = taxY;
  const taxHeadTop = compactReport ? 14 : 16;
  const taxHeadBottom = compactReport ? 20 : 23;
  const taxHeaderHeight = taxHeadTop + taxHeadBottom;
  const taxRowHeight = compactReport ? 16 : 18;
  function heading(
    x: number,
    y: number,
    width: number,
    height: number,
    text: string,
    size = simple ? 7.5 : 6.6,
  ) {
    doc.rect(x, y, width, height).fillAndStroke("#173e35", "#d7e1dc");
    doc
      .fillColor("white")
      .fontSize(size)
      .text(text, x + 2, y + 4, {
        width: width - 4,
        height: height - 5,
        align: "center",
      });
  }
  doc.lineWidth(0.4);
  heading(30, taxY, monthWidth, taxHeaderHeight, "Mês");
  columns.forEach((c, i) => {
    const x = 30 + monthWidth + i * groupWidth;
    heading(x, taxY, groupWidth, taxHeadTop, c.label, simple ? 8.5 : 7);
    heading(
      x,
      taxY + taxHeadTop,
      valueWidth,
      taxHeadBottom,
      "Valor (R$)",
      simple ? 7.5 : 6,
    );
    heading(
      x + valueWidth,
      taxY + taxHeadTop,
      percentWidth,
      taxHeadBottom,
      "Sobre\nvendas",
      simple ? 7.5 : 6,
    );
  });
  taxY += taxHeaderHeight;
  const taxRows = [
    ...monthsTax.map((r) => ({
      month: r.month,
      summary: r.summary,
      total: false,
    })),
    { month: "TOTAL*", summary: totalTax, total: true },
  ];
  function amount(text: string, x: number, width: number, first = false) {
    let size = simple ? (first ? 6.5 : 8.5) : first ? 5.8 : 6.4;
    doc.fontSize(size);
    while (doc.widthOfString(text) > width - 4 && size > 4) {
      size -= 0.25;
      doc.fontSize(size);
    }
    doc.fillColor("#202d29").text(text, x + 2, taxY + (compactReport ? 4 : 5), {
      width: width - 4,
      align: first ? "left" : "right",
      lineBreak: false,
    });
  }
  for (const r of taxRows) {
    if (r.total) doc.rect(30, taxY, taxWidth, taxRowHeight).fill("#e7f1eb");
    amount(r.month, 30, monthWidth, true);
    r.summary.metrics.forEach((c, i) => {
      const x = 30 + monthWidth + i * groupWidth;
      if (!r.total)
        doc
          .rect(x + valueWidth, taxY, percentWidth, taxRowHeight)
          .fill("#f2f8f6");
      amount(money(c.value), x, valueWidth);
      amount(percent(c.percentage), x + valueWidth, percentWidth);
      doc
        .strokeColor("#d7e1dc")
        .moveTo(x + groupWidth, taxY)
        .lineTo(x + groupWidth, taxY + taxRowHeight)
        .stroke();
    });
    taxY += taxRowHeight;
    doc
      .strokeColor("#d7e1dc")
      .moveTo(30, taxY)
      .lineTo(30 + taxWidth, taxY)
      .stroke();
  }
  doc.x = 30;
  if (sideChart) {
    doc
      .fillColor("#173e35")
      .fontSize(10)
      .text(`Análise em Gráfico • evolução mensal de ${year}`, 330, taxTop, {
        width: 480,
      });
    const bottom = drawChart(330, doc.y + 5, 480, 800, 390, true);
    doc.x = 30;
    doc.y = Math.max(taxY, bottom) + 9;
  } else doc.y = taxY + 9;
  doc
    .fontSize(simple ? 6.5 : 6.4)
    .text(
      "* Totais das competências existentes. Sobre vendas no total usa tributos e vendas acumulados; não é média dos percentuais mensais. Sem vendas positivas ou com dado ausente: —.",
    );
  doc.moveDown(compactReport ? 0.2 : 0.4);
  doc.text(
    simple
      ? "Simples Nacional: imposto = Total do Imposto do DAS. Resultado = mercadorias + serviços - imposto - compras - despesas. Despesas são manuais e descontadas uma vez; a folga é descontada no Resultado final."
      : regime === "misto"
        ? "Ano com regimes diferentes: cada competência conserva sua regra. No Simples, a carga é o DAS; nos demais, a soma dos oito tributos."
        : "Carga total = ICMS + IPI + PIS + COFINS + ISS + IRPJ + CSLL + CPP. Saldos credores mantêm o sinal.",
  );
  doc.moveDown(compactReport ? 0.2 : 0.4);
  doc.text(
    "ROCHA CONTÁBIL    RESPONSÁVEL: __________________    SUPERVISOR: __________________    CLIENTE: __________________",
  );
  if (!simple) {
    if (month) compactChart();
  } else if (!sideChart) {
    doc.moveDown(0.5);
    doc
      .fillColor("#173e35")
      .fontSize(10)
      .text(`Análise em Gráfico • evolução mensal de ${year}`);
    const top = doc.y + 4;
    const available = doc.page.height - 24 - top - 28;
    const height = Math.min(420, (available * 1080) / 780);
    doc.y = drawChart(30, top, 780, 1080, height, true) + 6;
  }
  if (simple) {
    doc.x = 30;
    doc.fontSize(6.5).fillColor("#52636d").text(chartNote);
  }
  doc.end();
  return done;
}
