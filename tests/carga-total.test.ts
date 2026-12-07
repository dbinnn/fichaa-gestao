import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { report, taxFields } from "../shared/domain.js";
import { annualXlsx } from "../server/exports.js";
import { normalize } from "../server/extract.js";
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
test("Carga total soma exatamente ICMS, IPI, PIS, COFINS, ISS, IRPJ, CSLL e CPP", () => {
  assert.equal(taxFields.length, 8);
  assert.equal(
    report({
      ...taxes,
      credito_icms: "99999.00",
      credito_ipi: "99999.00",
      credito_pis: "99999.00",
      credito_cofins: "99999.00",
      debito_icms: "50000.00",
    }).carga_total,
    "3100.00",
  );
  assert.equal(report({ ...taxes, icms: "-100.00" }).carga_total, "2000.00");
  assert.equal(
    report(Object.fromEntries(taxFields.map((k) => [k, "0.10"]))).carga_total,
    "0.80",
  );
});
test("Carga total mantém desconhecido e zero separados e não é deduzida duas vezes do resultado", () => {
  assert.equal(report({ ...taxes, irpj: null }).carga_total, null);
  assert.equal(report({}).carga_total, null);
  assert.equal(report({ ...taxes, irpj: "0.00" }).carga_total, "2700.00");
  const r = report({
    ...taxes,
    vendas_mercadorias: "10000.00",
    vendas_servicos: "0.00",
    compras: "2000.00",
    despesas: "500.00",
    folga_caixa: "1000.00",
    debito_icms: "0.00",
    debito_ipi: "0.00",
    debito_pis: "0.00",
    debito_cofins: "0.00",
    debito_iss: "0.00",
  });
  assert.equal(r.resultado, "7500.00");
  assert.equal(r.resultado_final, "6500.00");
});
test("Excel mensal/anual apresenta Carga total calculada e seu total, sem substituir os créditos individuais", async () => {
  const company = { legal_name: "Teste", cnpj: "11222333000181" };
  const rows = [
    { month: 9, values: { ...taxes, credito_icms: "99999.00" } },
    { month: 10, values: { ...taxes, cpp: "700.00" } },
  ];
  for (const month of [0, 9]) {
    const b = new ExcelJS.Workbook();
    await b.xlsx.load(await annualXlsx(company, 2026, rows, month));
    const ws = b.worksheets[0],
      h = ws.getRow(1).values as string[],
      c = h.indexOf("Carga total");
    assert.ok(c > 0 && h.includes("Crédito ICMS"));
    assert.equal(ws.getCell(month ? 2 : 10, c).value, 3100);
    assert.equal(ws.getCell(ws.rowCount, c).value, month ? 3100 : 6300);
  }
});
const raw = {
  cnpj: null,
  year: null,
  month: null,
  document_type: null,
  cfop_table_complete: false,
  cfop_group_checks: [],
  warnings: [],
  fields: [],
  cfops: [
    ["1101", "16317.13"],
    ["1102", "372345.26"],
    ["1403", "157091.01"],
    ["2102", "11062.40"],
    ["2403", "13719.39"],
  ].map(([cfop, value]) => ({
    cfop,
    value,
    evidence: "Linha impressa",
    page: 1,
  })),
};
test("2101 ausente é ignorado sem exigir subtotal: soma somente os cinco componentes presentes", () => {
  const r = normalize(raw, "icms", "lucro_real"),
    f = r.fields.find((f) => f.key === "compras")!;
  assert.equal(f.value, "570535.19");
  assert.doesNotMatch(f.evidence, /2101/);
  assert.ok(r.warnings.some((w) => w.includes("2101 não identificado")));
});
test("2101 presente entra na soma; linha ilegível não pode ser tratada como ausente", () => {
  for (const [value, expected] of [
    ["15.00", "570550.19"],
    [null, null],
  ] as const) {
    const r = normalize(
      {
        ...raw,
        cfops: [
          ...raw.cfops,
          { cfop: "2101", value, evidence: "Linha 2101", page: 1 },
        ],
      },
      "icms",
      "lucro_real",
    );
    assert.equal(r.fields.find((f) => f.key === "compras")?.value, expected);
  }
});
