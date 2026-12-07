import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ExcelJS from "exceljs";
import { taxSummary, percentageOfSales, percent } from "../shared/domain.js";
import { annualXlsx } from "../server/exports.js";
const taxes = {
  icms: "1000.00",
  ipi: "0.00",
  pis: "200.00",
  cofins: "300.00",
  iss: "100.00",
  irpj: "400.00",
  csll: "500.00",
  cpp: "600.00",
};
const month = {
  values: { ...taxes, vendas_mercadorias: "10000.00", vendas_servicos: "0.00" },
};
const metric = (summary: ReturnType<typeof taxSummary>, key: string) =>
  summary.metrics.find((c) => c.key === key)!;
test("Percentuais dos oito tributos e da carga usam vendas de mercadorias + serviços", () => {
  const r = taxSummary([month]);
  assert.equal(r.sales, "10000.00");
  assert.deepEqual(
    r.metrics.map((c) => c.percentage),
    ["10.00", "0.00", "2.00", "3.00", "1.00", "4.00", "5.00", "6.00", "31.00"],
  );
  assert.equal(
    metric(
      taxSummary([{ values: { ...month.values, vendas_servicos: "5000.00" } }]),
      "icms",
    ).percentage,
    "6.67",
  );
  assert.equal(percentageOfSales("1500.00", "15000.00"), "10.00");
  assert.equal(percent("6.67"), "6,67%");
  assert.equal(percent(null), "—");
});
test("Percentuais distinguem zero, ausência de valor, saldo credor e vendas sem base positiva", () => {
  assert.equal(percentageOfSales("0.00", "10000.00"), "0.00");
  assert.equal(percentageOfSales("-300.00", "15000.00"), "-2.00");
  for (const sales of [null, undefined, "", "0.00", "-10.00"])
    assert.equal(percentageOfSales("100.00", sales), null);
  assert.equal(percentageOfSales(null, "10000.00"), null);
  const unknownSales = taxSummary([
    { values: { ...month.values, vendas_servicos: null } },
  ]);
  assert.equal(unknownSales.sales, null);
  assert.ok(unknownSales.metrics.every((c) => c.percentage === null));
  assert.equal(metric(unknownSales, "icms").value, "1000.00");
  const unknownTax = taxSummary([{ values: { ...month.values, irpj: null } }]);
  assert.equal(metric(unknownTax, "irpj").percentage, null);
  assert.equal(metric(unknownTax, "carga_total").percentage, null);
  assert.equal(metric(unknownTax, "icms").percentage, "10.00");
  assert.ok(
    taxSummary([]).metrics.every(
      (c) => c.value === null && c.percentage === null,
    ),
  );
});
test("Percentual anual usa os valores acumulados das mesmas competências, sem somar nem tirar média das taxas", () => {
  const rows = [
    month,
    {
      values: {
        ...month.values,
        vendas_mercadorias: "30000.00",
        icms: "6000.00",
      },
    },
  ];
  const annual = taxSummary(rows);
  assert.equal(annual.sales, "40000.00");
  assert.equal(metric(annual, "icms").value, "7000.00");
  assert.equal(metric(annual, "icms").percentage, "17.50");
  assert.equal(metric(annual, "carga_total").percentage, "28.00");
  const incomplete = taxSummary([
    ...rows,
    { values: { ...month.values, vendas_servicos: null } },
  ]);
  assert.equal(metric(incomplete, "icms").value, "8000.00");
  assert.equal(metric(incomplete, "icms").percentage, null);
  // A month without sales still contributes its confirmed tax to the accumulated rate.
  assert.equal(
    metric(
      taxSummary([
        month,
        { values: { ...month.values, vendas_mercadorias: "0.00" } },
      ]),
      "icms",
    ).percentage,
    "20.00",
  );
});
test("Excel mensal/anual inclui marca original e percentuais numéricos, com total ponderado", async () => {
  const company = { legal_name: "Empresa teste", cnpj: "11222333000181" };
  const rows = [
    { ...month, month: 9, status: "conferida" },
    {
      month: 10,
      status: "fechada",
      values: {
        ...month.values,
        vendas_mercadorias: "30000.00",
        icms: "6000.00",
      },
    },
  ];
  for (const selected of [0, 9]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await annualXlsx(company, 2026, rows, selected));
    const s = book.getWorksheet("Tributos e percentuais")!;
    assert.ok(s);
    const headers = s.getRow(15).values as string[];
    const c = headers.indexOf("ICMS (sobre vendas)"),
      total = headers.indexOf("Carga total (sobre vendas)");
    assert.ok(c > 0 && total > c);
    assert.equal(s.getCell(selected ? 16 : 24, c).value, 0.1);
    assert.equal(s.getCell(s.rowCount, c).value, selected ? 0.1 : 0.175);
    assert.equal(s.getCell(s.rowCount, total).value, selected ? 0.31 : 0.28);
    assert.equal(s.getColumn(c).numFmt, "0.00%;[Red]-0.00%");
    assert.equal(s.views[0].state, "frozen");
    assert.equal(s.getCell("D11").value, "Empresa teste");
    assert.equal(s.getImages().length, 1);
    const image = book.getImage(s.getImages()[0].imageId as any);
    assert.deepEqual(
      Buffer.from(image.buffer!),
      await readFile("public/marca-rocha-ficha.png"),
    );
    // Original financial detail remains present, with real numbers and text CNPJ.
    assert.equal(
      book.worksheets[0].getCell(selected ? "E2" : "E10").value,
      10000,
    );
  }
});
test("Excel mantém percentuais vazios sem vendas positivas e sem um tributo, preservando os valores em reais", async () => {
  for (const override of [
    { vendas_mercadorias: "0.00" },
    { vendas_servicos: null },
    { icms: null },
  ]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(
      await annualXlsx(
        { legal_name: "Teste", cnpj: "11222333000181" },
        2026,
        [{ month: 9, values: { ...month.values, ...override } }],
        9,
      ),
    );
    const s = book.getWorksheet("Tributos e percentuais")!;
    const h = s.getRow(15).values as string[];
    for (const row of [16, 17]) {
      assert.equal(
        s.getCell(row, h.indexOf("ICMS (sobre vendas)")).value,
        null,
      );
      assert.equal(
        s.getCell(row, h.indexOf("Carga total (sobre vendas)")).value,
        null,
      );
    }
    assert.equal(
      s.getCell(16, h.indexOf("ICMS (R$)")).value,
      override.icms === null ? null : 1000,
    );
  }
});
