import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { fields, report, sum, manual } from "../shared/domain.js";
import { normalize } from "../server/extract.js";
import { parseLocal } from "../server/local-parser.js";
import { annualXlsx } from "../server/exports.js";

const values = {
  vendas_mercadorias: "10000.00",
  vendas_servicos: "0.00",
  debito_icms: "0.00",
  debito_ipi: "0.00",
  debito_pis: "0.00",
  debito_cofins: "0.00",
  debito_iss: "0.00",
  compras: "2000.00",
  despesas: "500.00",
  folga_caixa: "1000.00",
};
test("Folga de caixa: exemplo 7.500 − 1.000 = 6.500, zero explícito e casas decimais exatas", () => {
  assert.equal(report(values).resultado, "7500.00");
  assert.equal(report(values).resultado_final, "6500.00");
  assert.equal(
    report({ ...values, folga_caixa: "0.00" }).resultado_final,
    "7500.00",
  );
  assert.equal(
    report({ ...values, folga_caixa: "8000.00" }).resultado_final,
    "-500.00",
  );
  assert.equal(
    report({ ...values, despesas: "499.90", folga_caixa: "1000.20" })
      .resultado_final,
    "6499.90",
  );
  assert.equal(report({ ...values, folga_caixa: null }).resultado_final, null);
  assert.equal(report({ ...values, folga_caixa: "" }).resultado_final, null);
  assert.equal(report({ ...values, despesas: null }).resultado_final, null);
  assert.equal(manual("folga_caixa", "lucro_real"), true);
});
test("Excel mensal/anual: nomes, folga e resultado final coincidem; total incompleto permanece vazio", async () => {
  const rows = [
    { month: 9, status: "conferida", values },
    {
      month: 10,
      status: "em_preenchimento",
      values: { ...values, folga_caixa: null },
    },
  ];
  const company = { legal_name: "Teste", cnpj: "11222333000181" };
  for (const month of [0, 9]) {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(await annualXlsx(company, 2026, rows, month));
    const ws = book.worksheets[0],
      headers = ws.getRow(1).values as string[];
    const col = (name: string) => headers.indexOf(name);
    assert.ok(col("Total") > 0 && col("Impostos") > 0);
    assert.equal(headers.filter((v) => v === "Folga de caixa").length, 1);
    const row = month ? 2 : 10;
    assert.equal(ws.getCell(row, col("Resultado")).value, 7500);
    assert.equal(ws.getCell(row, col("Folga de caixa")).value, 1000);
    assert.equal(ws.getCell(row, col("Resultado final")).value, 6500);
    assert.equal(
      ws.getCell(ws.rowCount, col("Resultado final")).value,
      month ? 6500 : null,
    );
    if (!month) {
      assert.equal(ws.getCell(11, col("Resultado final")).value, null);
      assert.equal(ws.getCell(2, col("Folga de caixa")).value, null);
    }
  }
  assert.equal(sum([report(values).resultado_final, null]), null);
});
const header =
  "CNPJ:11222333000181\nPeríodo:01/04/2026 a 30/04/2026\nResumo Geral\nGPS\n";
const cpp = (body: string) =>
  normalize(
    parseLocal([{ page: 2, ocr: false, text: header + body }], "cpp"),
    "cpp",
    "lucro_real",
  );
const total = (r: ReturnType<typeof cpp>) =>
  r.fields.find((f) => f.key === "cpp")!;
test("CPP: RAT/FAP e quebra do rótulo não confundem alíquota, FGTS, descontos nem Total RAT auxiliar", () => {
  for (const rat of [
    "RAT Emp (RAT x FAP = 2,0000%): 926,82    FGTS Mensal: 3.534,12",
    "RAT    FAP =    %     926,82    DARF IR - Período\nEmp (RAT x 2,0000):",
    "RAT      x FAP   2,0000 % ):   926,82    IRRF Folha: 0,00\nEmp (RAT",
  ]) {
    const r = cpp(
      "Empresa Funcionários: 9.268,23\nEmpregados: 3.683,43\n" +
        rat +
        "\nTerceiros 5,80%:2.687,78\nTotal Líquido: 16.566,26\nINFORMAÇÕES AUXILIARES\nTotal RAT: 500,00",
    );
    assert.equal(total(r).value, "12882.83");
    assert.match(total(r).evidence, /RAT \(926,82\)/);
  }
});
test("CPP: RAT ausente, duplicado, negativo ou ilegível fica pendente; RAT zero precisa estar explícito", () => {
  for (const rat of [
    "",
    "RAT Emp: 926,82\nRAT Emp: 926,82",
    "RAT Emp:9Z6,82",
    "RAT Emp:-926,82",
    "RAT Emp:     FGTS: 926,82",
  ]) {
    const r = cpp("Empresa Funcionários:9.268,23\nTerceiros:2.687,78\n" + rat);
    assert.equal(total(r).value, null, rat);
  }
  assert.equal(
    total(
      cpp("Empresa Funcionários:9.268,23\nTerceiros:2.687,78\nRAT Emp:0,00"),
    ).value,
    "11956.01",
  );
});
test("Folga nunca é preenchida pela extração dos documentos", () => {
  for (const type of ["icms", "ipi", "pis_cofins", "cpp"])
    assert.ok(
      !normalize(
        {
          cnpj: null,
          year: null,
          month: null,
          document_type: null,
          cfop_table_complete: false,
          cfops: [],
          warnings: [],
          fields: [
            {
              key: "folga_caixa",
              value: "999.00",
              page: 1,
              evidence: "Texto do PDF",
            },
          ],
        },
        type,
        "lucro_real",
      ).fields.some((f) => f.key === "folga_caixa"),
    );
  assert.equal(fields.filter((k) => k === "folga_caixa").length, 1);
});
