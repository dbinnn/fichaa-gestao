import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { annualXlsx } from "../server/exports.js";
import { annualPdf } from "../server/pdf.js";
import { monthlyChartRows, monthlyChartSvg } from "../shared/report-layout.js";
import { taxFields, reportRegime, taxSummary } from "../shared/domain.js";
const sn = "simples_nacional";
const company = {
  legal_name: "TESTE FICTÍCIO SIMPLES",
  cnpj: "11222333000181",
  internal_code: "00825",
  default_tax_regime: sn,
};
const values = {
  vendas_mercadorias: "17392.00",
  vendas_servicos: "8475.00",
  imposto_das: "1097.47",
  compras: "21446.59",
  despesas: "250.00",
  folga_caixa: "-1000.00",
};
const simpleRow = {
  month: 9,
  tax_regime: sn,
  status: "conferida",
  collaborator_name: "Fiscal Teste",
  values,
};
function pdfText(pdf: Buffer) {
  const r = spawnSync("pdftotext", ["-layout", "-", "-"], {
    input: pdf,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
test("Simples PDF/Excel: cinco categorias, despesas junto da folga, totais corretos e gráfico na segunda página", async () => {
  for (const month of [0, 9]) {
    const rows = [simpleRow];
    const pdf = await annualPdf(company, 2026, rows, month),
      text = pdfText(pdf);
    assert.equal(
      (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length,
      2,
    );
    const pages = text.split("\f");
    assert.match(pages[1], /Análise em Gráfico/);
    assert.match(pages[1], /Imposto \(DAS\)/);
    assert.ok(text.includes("3.072,94") && text.includes("2.072,94"));
    assert.match(text, /Imposto \(DAS\)/);
    assert.ok(!text.includes("CPP"));
    assert.ok(text.includes("Despesas"));
    const buffer = await annualXlsx(company, 2026, rows, month),
      book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer);
    const s = book.worksheets[0],
      h = s.getRow(1).values as string[],
      row = month ? 2 : 10;
    assert.ok(
      h.includes("Despesas") &&
        !h.includes("Débito ICMS") &&
        !h.includes("CPP patronal"),
    );
    assert.equal(s.getCell(row, h.indexOf("Imposto (DAS)")).value, 1097.47);
    assert.equal(s.getCell(row, h.indexOf("Resultado")).value, 3072.94);
    assert.equal(s.getCell(row, h.indexOf("Resultado final")).value, 2072.94);
    assert.equal(h.indexOf("Despesas"), h.indexOf("Folga de caixa") + 1);
    assert.equal(s.getCell(row, h.indexOf("Despesas")).value, 250);
    const t = book.getWorksheet("Tributos e percentuais")!;
    assert.equal(t.getCell("D15").value, "Imposto (DAS) (R$)");
    assert.equal(t.getCell("G15").value, "Imposto (DAS) (sobre vendas)");
    assert.equal(t.getCell(month ? 16 : 24, 4).value, 1097.47);
    assert.equal(t.getCell(month ? 16 : 24, 7).value, 0.0424);
    assert.equal(t.pageSetup.fitToWidth, 1);
    assert.ok(t.pageSetup.printArea?.includes("I"));
    const zip = await JSZip.loadAsync(buffer),
      chart = await zip.file("xl/charts/chart1.xml")!.async("string");
    assert.equal((chart.match(/<c:ser>/g) || []).length, 5);
    assert.ok(chart.includes("1097.47"));
    assert.ok(chart.includes("Despesas"));
  }
});
test("Simples: gráfico inclui despesas e ausência continua diferente de zero", () => {
  const rows = monthlyChartRows([simpleRow]);
  assert.equal(rows[8].incomplete, false);
  assert.equal(rows[8].values.impostos, "1097.47");
  const svg = monthlyChartSvg([simpleRow]);
  assert.ok(svg.includes("Despesas"));
  assert.equal(
    monthlyChartRows([
      { ...simpleRow, values: { ...values, despesas: null } },
    ])[8].incomplete,
    true,
  );
  assert.ok(svg.includes("Impostos: R$ 1.097,47"));
  assert.equal(
    taxSummary([{ ...simpleRow, values: { ...values, imposto_das: null } }], sn)
      .metrics[0].value,
    null,
  );
});
test("Regime da competência prevalece no PDF/Excel e ano misto não mistura cálculo do DAS com os oito tributos", async () => {
  const regular = {
    month: 10,
    tax_regime: "lucro_real",
    status: "conferida",
    values: {
      ...Object.fromEntries(taxFields.map((k) => [k, "10.00"])),
      vendas_mercadorias: "10000.00",
      vendas_servicos: "0.00",
      compras: "2000.00",
      despesas: "500.00",
      folga_caixa: "0.00",
      debito_icms: "100.00",
      debito_ipi: "0.00",
      debito_pis: "0.00",
      debito_cofins: "0.00",
      debito_iss: "0.00",
    },
  };
  const rows = [simpleRow, regular];
  assert.equal(reportRegime(company, rows), "misto");
  const summary = taxSummary(rows, "misto");
  assert.equal(summary.metrics.length, 10);
  assert.equal(
    summary.metrics.find((m) => m.key === "imposto_das")?.value,
    "1097.47",
  );
  assert.equal(
    summary.metrics.find((m) => m.key === "carga_total")?.value,
    "1177.47",
  );
  for (const month of [0, 9, 10]) {
    const text = pdfText(await annualPdf(company, 2026, rows, month));
    assert.ok(
      month === 10
        ? text.includes("CPP") && !text.includes("Imposto (DAS)")
        : text.includes("Imposto (DAS)"),
    );
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await annualXlsx(company, 2026, rows, month));
    const h = book.worksheets[0].getRow(1).values as string[];
    assert.equal(h.includes("CPP patronal"), month !== 9);
  }
});
