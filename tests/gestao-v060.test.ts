import { test } from "node:test";
import assert from "node:assert/strict";
import { Decimal } from "decimal.js";
import ExcelJS from "exceljs";
import { parseLocal } from "../server/local-parser.js";
import { normalize, combineLocalReadings } from "../server/extract.js";
import { selectFocusedConfirmation } from "../server/focused-check.js";
import { confirmOcrNumbers } from "../server/ocr-layout.js";
import { report } from "../shared/domain.js";
import { annualXlsx } from "../server/exports.js";
const header =
  "CNPJ:11222333000181\nPeríodo:01/10/2026 a 31/10/2026\nRegistro de Apuração do ICMS\n";
const group1 = [
  ["1101", "16317.13"],
  ["1102", "372345.26"],
  ["1253", "16533.16"],
  ["1403", "157091.01"],
  ["1407", "1641.43"],
  ["1556", "24000.32"],
  ["1653", "4649.38"],
  ["1908", "12650.00"],
  ["1910", "2037.16"],
  ["1949", "981.38"],
];
const group2 = [
  ["2102", "11062.40"],
  ["2403", "13719.39"],
  ["2556", "1243.59"],
  ["2910", "213.14"],
  ["2949", "2.09"],
];
const textGroup = (rows: string[][], total?: string, label = "") =>
  rows.map(([c, v]) => c + " " + v.replace(".", ",")).join("\n") +
  "\n" +
  label +
  (
    total ?? rows.reduce((n, [, v]) => n.plus(v), new Decimal(0)).toFixed(2)
  ).replace(".", ",");
const raw = (g2 = group2, total?: string) =>
  parseLocal(
    [
      {
        page: 1,
        ocr: false,
        text:
          header +
          textGroup(group1) +
          "\n" +
          textGroup(g2, total) +
          "\n004 - Total Débito do Imposto Po 63.569,24",
      },
    ],
    "icms",
  );
const value = (r: ReturnType<typeof normalize>, key: string) =>
  r.fields.find((f) => f.key === key)?.value;
test("Compras: 2101 ausente fica fora da soma dos cinco CFOPs existentes", () => {
  const r = raw(),
    n = normalize(r, "icms", "lucro_real");
  assert.equal(
    r.cfops.some((c) => c.cfop === "2101"),
    false,
  );
  assert.equal(r.cfop_table_complete, false);
  assert.deepEqual(
    r.cfop_group_checks?.map((g) => g.prefix),
    ["1", "2"],
  );
  assert.equal(value(n, "compras"), "570535.19");
  assert.doesNotMatch(
    n.fields.find((f) => f.key === "compras")!.evidence,
    /2101/,
  );
  assert.equal(value(n, "debito_icms"), "63569.24");
});
test("Compras: grupo incompleto, subtotal ilegível ou CFOP reconhecido sem valor não autoriza ausência zero", () => {
  for (const r of [raw(group2.slice(1), "26240.61")])
    assert.equal(value(normalize(r, "icms", "lucro_real"), "compras"), null);
  const missing = raw();
  missing.cfops.push({ cfop: "2101", value: null, evidence: "Linha ilegível" });
  assert.equal(
    value(normalize(missing, "icms", "lucro_real"), "compras"),
    null,
  );
});
test("Compras: 2101 continua sendo somado quando consta no documento", () => {
  const r = normalize(
    raw([["2101", "15.00"], ...group2]),
    "icms",
    "lucro_real",
  );
  assert.equal(value(r, "compras"), "570550.19");
});
test("Entradas com total único conferido dispensam uma tabela de saídas legível", () => {
  const rows = [...group1, ...group2];
  const r = parseLocal(
    [
      {
        page: 1,
        ocr: false,
        text:
          header +
          textGroup(rows, undefined, "Totais ") +
          "\n004 - Total Débito 63.569,24",
      },
    ],
    "icms",
  );
  assert.ok(r.cfop_group_checks?.some((c) => c.prefix === "2"));
  assert.equal(
    value(normalize(r, "icms", "lucro_real"), "compras"),
    "570535.19",
  );
});
test("OCR: ausência de CFOP requer inventários iguais e subtotal conferido nas duas leituras", () => {
  const r = raw(),
    empty = {
      ...r,
      fields: [],
      cfops: [],
      cfop_group_checks: [],
      cfop_table_complete: false,
    };
  assert.equal(
    value(
      normalize(
        combineLocalReadings(empty, [r, r], "icms"),
        "icms",
        "lucro_real",
      ),
      "compras",
    ),
    "570535.19",
  );
  const bad = structuredClone(r);
  bad.cfop_group_checks = [];
  assert.equal(
    value(
      normalize(
        combineLocalReadings(empty, [r, bad], "icms"),
        "icms",
        "lucro_real",
      ),
      "compras",
    ),
    "570535.19",
  );
  const mismatch = structuredClone(r);
  mismatch.cfops.push({
    cfop: "2101",
    value: "15.00",
    evidence: "Outro inventário",
  });
  assert.equal(
    value(
      normalize(
        combineLocalReadings(empty, [r, mismatch], "icms"),
        "icms",
        "lucro_real",
      ),
      "compras",
    ),
    null,
  );
});
test("ICMS: leitura da página + dois recortes distintos confirmam número inteiro mesmo com confiança lexical baixa", async () => {
  const reads = [
    { source: "600-8", value: "63569.24", confidence: 0 },
    { source: "600-13", value: "63569.24", confidence: 20 },
  ];
  const proof = selectFocusedConfirmation("63569.24", 95, reads);
  assert.equal(proof?.independent_matches, 2);
  const w = {
    text: "63.569,24",
    left: 10,
    top: 10,
    width: 100,
    height: 20,
    confidence: 95,
  };
  const checked = await confirmOcrNumbers([w], async () => proof, 12, true);
  // Mark as a total row, so the high-confidence value is selected for a crop.
  const row = [
    { ...w, text: "004", width: 20, left: 0 },
    { ...w, text: "Total", width: 30, left: 30 },
    { ...w, left: 100 },
  ];
  const confirmed = await confirmOcrNumbers(row, async () => proof, 12, true);
  assert.equal(checked.confirmed, 0);
  assert.equal(confirmed.confirmed, 1);
  assert.equal(
    confirmed.words.at(-1)?.confidence,
    95,
    "Confiança não é inventada ou reduzida",
  );
});
test("Recortes: duplicar uma configuração, apenas um número ou conflito não prova o valor", () => {
  const a = { source: "600-8", value: "63569.24", confidence: 0 };
  for (const list of [
    [a],
    [a, a],
    [a, { ...a, source: "600-13", value: "63569.25", confidence: 99 }],
  ])
    assert.equal(selectFocusedConfirmation("63569.24", 95, list), null);
  assert.equal(
    selectFocusedConfirmation("63569.24", 30, [a, { ...a, source: "600-13" }]),
    null,
  );
  assert.equal(
    selectFocusedConfirmation("63569.24", 30, [{ ...a, confidence: 90 }])
      ?.value,
    "63569.24",
  );
});
const financial = {
  vendas_mercadorias: "142187.55",
  vendas_servicos: "0.00",
  debito_icms: "0.00",
  debito_ipi: "0.00",
  debito_pis: "0.00",
  debito_cofins: "0.00",
  debito_iss: "0.00",
  compras: "0.00",
  despesas: "0.00",
  folga_caixa: "-4230.12",
};
test("Folga negativa sempre desconta: 142.187,55 − |−4.230,12| = 137.957,43 sem mudar o dado salvo", () => {
  assert.equal(report(financial).resultado_final, "137957.43");
  assert.equal(report(financial).folga_descontada, "4230.12");
  assert.equal(financial.folga_caixa, "-4230.12");
  assert.equal(
    report({ ...financial, folga_caixa: "4230.12" }).resultado_final,
    "137957.43",
  );
  assert.equal(
    report({ ...financial, vendas_mercadorias: "-100.00" }).resultado_final,
    "-4330.12",
  );
});
test("Excel: folga considerada é positiva e total anual não cancela folgas com sinais diferentes", async () => {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(
    await annualXlsx({ legal_name: "Teste", cnpj: "11222333000181" }, 2026, [
      { month: 9, values: financial },
      { month: 10, values: { ...financial, folga_caixa: "100.00" } },
    ]),
  );
  const ws = book.worksheets[0],
    headers = ws.getRow(1).values as string[],
    c = (label: string) => headers.indexOf(label);
  assert.equal(ws.getCell(10, c("Folga de caixa")).value, 4230.12);
  assert.equal(ws.getCell(10, c("Resultado final")).value, 137957.43);
  assert.equal(ws.getCell(14, c("Folga de caixa")).value, 4330.12);
  assert.equal(ws.getCell(14, c("Resultado final")).value, 280044.98);
});
