import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocal } from "../server/local-parser.js";
import { normalize, combineLocalReadings } from "../server/extract.js";
import {
  fieldsFor,
  documentTypes,
  requiredTypes,
  documentFields,
  pending,
  report,
  taxSummary,
  reportRegime,
} from "../shared/domain.js";
import {
  simples,
  das,
  mercadoria,
  mercadoriaSt,
  servico,
  fechamento,
  icms,
  identity,
} from "./fixtures/simples.js";
const parse = (text: string, type = "das", regime = simples) =>
  normalize(
    parseLocal([{ text, page: 1, ocr: false }], type, regime),
    type,
    regime,
  );
const values = (r: ReturnType<typeof parse>) =>
  Object.fromEntries(r.fields.map((f) => [f.key, f.value]));
test("Simples: ICMS/DAS, quatro campos de documentos e Despesas manual; Real/Presumido preservados", () => {
  assert.deepEqual(documentTypes(simples), ["icms", "das"]);
  assert.deepEqual(requiredTypes(true, simples), ["icms", "das"]);
  assert.deepEqual(fieldsFor(simples), [
    "vendas_mercadorias",
    "vendas_servicos",
    "imposto_das",
    "compras",
    "despesas",
  ]);
  assert.deepEqual(documentFields("icms", simples), ["compras"]);
  assert.deepEqual(documentFields("cpp", simples), []);
  assert.deepEqual(
    normalize(
      parseLocal([{ text: das(), page: 1, ocr: false }], "das", simples),
      "das",
      "lucro_real",
    ).fields,
    [],
  );
  assert.deepEqual(requiredTypes(false, "lucro_real"), [
    "icms",
    "pis_cofins",
    "cpp",
  ]);
  assert.deepEqual(documentFields("das", "lucro_presumido"), []);
  const docs = requiredTypes(false, simples).map((document_type) => ({
    document_type,
    status: "conferido",
  }));
  const vals = fieldsFor(simples).map((field_key) => ({
    field_key,
    confirmed_value: "0.00",
    confirmed_at: "2026-11-17",
  }));
  assert.deepEqual(
    pending({ tax_regime: simples, ipi_applicable: true }, docs, vals),
    [],
  );
  assert.equal(pending({ tax_regime: simples }, docs, vals.slice(1)).length, 1);
});
test("DAS: usa Receita Líq. Mês por natureza e somente Total do Imposto; período não é emissão", () => {
  const r = parse(das());
  assert.equal(r.document_type, "das");
  assert.equal(r.cnpj, "11222333000181");
  assert.equal(r.month, 9);
  assert.deepEqual(values(r), {
    vendas_mercadorias: "17392.00",
    vendas_servicos: "8475.00",
    imposto_das: "1097.47",
  });
  assert.match(r.fields[0].evidence, /Receita Líq Mês/);
  assert.equal(r.fields[2].page, 1);
});
test("DAS: comércio sem serviço usa receita líquida após devolução e zero com evidência de relatório completo", () => {
  const r = parse(das(mercadoria, "Total do Imposto: 466,08*\n"));
  assert.deepEqual(values(r), {
    vendas_mercadorias: "11652.26",
    vendas_servicos: "0.00",
    imposto_das: "466.08",
  });
  assert.match(r.fields[1].evidence, /Relatório DAS completo/);
});
test("DAS: soma vários blocos de mercadorias; somente serviços não inventa mercadorias", () => {
  assert.equal(
    values(parse(das(mercadoria + mercadoriaSt + servico))).vendas_mercadorias,
    "29044.26",
  );
  assert.equal(values(parse(das(servico))).vendas_mercadorias, "0.00");
});
test("DAS: PDF incompleto, repetido e natureza desconhecida não viram receita parcial nem serviço zero", () => {
  const examples = [
    das(mercadoria, ""),
    das(mercadoria + mercadoria),
    das(mercadoria.replace("Revenda de mercadoria", "Natureza desconhecida")),
    das(mercadoria) + "Página 1 de 2",
  ];
  for (const text of examples) {
    const v = values(parse(text));
    assert.equal(v.vendas_mercadorias, null, text);
    assert.equal(v.vendas_servicos, null, text);
  }
});
test("DAS: subtotal, base, resíduo e valor de bloco não substituem total mensal ausente ou ambíguo", () => {
  for (const end of [
    "",
    "Subtotal do Imposto: 1.097,47",
    "Total do Imposto: 1.097,47\nTotal do Imposto: 1.097,47",
    "Total do Imposto: 1.O97,47",
  ])
    assert.equal(values(parse(das(mercadoria, end))).imposto_das, null);
});
test("Simples ICMS: total contábil de entradas inclui 1653, ignora saídas e mantém exatamente uma origem para Compras", () => {
  const r = parse(
    icms +
      "SAÍDAS\nTOTAIS 100.000,00 0,00 0,00 0,00 100.000,00\n004 - Total Débito do Imposto 99,00",
    "icms",
  );
  assert.deepEqual(values(r), { compras: "21446.59" });
  assert.match(r.fields[0].evidence, /primeira coluna VALORES CONTÁBEIS/);
  const regular = parse(icms, "icms", "lucro_real");
  assert.equal(regular.fields.find((f) => f.key === "compras")?.value, null);
  assert.ok(regular.fields.some((f) => f.key === "debito_icms"));
});
test("Simples ICMS: total incorreto, ausente ou primeira coluna danificada ficam pendentes", () => {
  for (const text of [
    icms.replace(/T O T A I S.*/, ""),
    icms.replace("T O T A I S 21.446,59", "T O T A I S 21.446,50"),
    icms.replace("T O T A I S 21.446,59", "T O T A I S 21.44G,59"),
    icms.replace("T O T A I S 21.446,59", "T O T A I S"),
  ])
    assert.equal(values(parse(text, "icms")).compras, null, text);
});
test("Simples: DAS e despesas manuais descontados uma vez; tributos/CPP de outro regime não entram", () => {
  const v = {
    vendas_mercadorias: "17392.00",
    vendas_servicos: "8475.00",
    imposto_das: "1097.47",
    compras: "21446.59",
    despesas: "250.00",
    debito_icms: "9999",
    cpp: "99999",
    folga_caixa: "-1000",
  };
  const r = report(v, simples);
  assert.equal(r.receita, "25867.00");
  assert.equal(r.impostos, "1097.47");
  assert.equal(r.carga_total, "1097.47");
  assert.equal(r.resultado, "3072.94");
  assert.equal(r.resultado_final, "2072.94");
  assert.equal(report({ ...v, despesas: null }, simples).resultado, null);
  assert.equal(report({ ...v, despesas: "" }, simples).resultado, null);
  assert.equal(
    report({ ...v, despesas: "0.00" }, simples).resultado,
    "3322.94",
  );
  assert.equal(report({ ...v, imposto_das: null }, simples).resultado, null);
  const t = taxSummary([{ values: v, tax_regime: simples }], simples);
  assert.equal(t.metrics.length, 1);
  assert.equal(t.metrics[0].percentage, "4.24");
  assert.equal(
    reportRegime({ default_tax_regime: "lucro_real" }, [
      { tax_regime: simples },
    ]),
    simples,
  );
});
test("DAS: leituras OCR divergentes mantêm o campo pendente", () => {
  const native = parseLocal(
    [{ text: "", page: 1, ocr: false }],
    "das",
    simples,
  );
  const a = parseLocal([{ text: das(), page: 1, ocr: true }], "das", simples);
  const b = parseLocal(
    [{ text: das().replace(/1\.097,47/g, "1.097,48"), page: 1, ocr: true }],
    "das",
    simples,
  );
  const merged = normalize(
    combineLocalReadings(native, [a, b], "das"),
    "das",
    simples,
  );
  assert.equal(values(merged).imposto_das, null);
});

test("DAS: receita ilegível fica pendente sem bloquear natureza ausente comprovada; PDF híbrido conserva o total original", () => {
  const text = das(
    mercadoria.replace("11.652,26        0,00", "11.65Z,26        0,00"),
  );
  const r = values(parse(text));
  assert.equal(r.vendas_mercadorias, null);
  assert.equal(r.vendas_servicos, "0.00");
  const image = [
    { text: das(mercadoria, "Totaldo in posto: 466 08"), page: 1, ocr: true },
  ];
  const native = [
    {
      text: identity + "CONFERENCIAS DAS\nTotal do Imposto: 466,08",
      page: 1,
      ocr: false,
    },
  ];
  const mixed = normalize(
    parseLocal(image, "das", simples, native),
    "das",
    simples,
  );
  assert.equal(values(mixed).vendas_mercadorias, "11652.26");
  assert.equal(values(mixed).imposto_das, "466.08");
});

test("DAS sem movimento: zero exige declaração explícita; imposto zero sozinho não comprova receita zero", () => {
  assert.deepEqual(
    values(parse(das("SEM MOVIMENTO\n", "Total do Imposto: 0,00"))),
    {
      vendas_mercadorias: "0.00",
      vendas_servicos: "0.00",
      imposto_das: "0.00",
    },
  );
  assert.equal(
    values(parse(das("", "Total do Imposto: 0,00"))).vendas_mercadorias,
    null,
  );
});

test("OCR Simples: releitura isola a quarta coluna Receita Líq. Mês e os totais, sem usar a primeira receita ou subtotal por bloco", async () => {
  const { confirmOcrNumbers } = await import("../server/ocr-layout.js");
  const w = (text: string, left: number, top: number) => ({
    text,
    left,
    top,
    width: Math.max(15, text.length * 8),
    height: 20,
    confidence: 95,
  });
  const words = [
    w("Receita", 300, 10),
    w("Liq", 365, 10),
    w("Mes", 400, 10),
    w("11.723,96", 10, 50),
    w("0,00", 120, 50),
    w("71,70", 200, 50),
    w("11.652,26", 330, 50),
    w("0,00", 470, 50),
    w("Valor", 10, 90),
    w("do", 70, 90),
    w("Imposto:", 100, 90),
    w("466,08", 300, 90),
    w("Total", 10, 130),
    w("do", 70, 130),
    w("Imposto:", 100, 130),
    w("466,08", 300, 130),
  ];
  const calls: string[] = [];
  const result = await confirmOcrNumbers(
    words,
    async (cell) => {
      calls.push(cell.text);
      return {
        value: cell.text.replace(/\./g, "").replace(",", "."),
        confidence: 95,
      };
    },
    12,
    true,
  );
  assert.deepEqual(calls, ["11.652,26", "466,08"]);
  assert.equal(result.confirmed, 2);
});
