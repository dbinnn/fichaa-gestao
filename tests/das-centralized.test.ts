import { test } from "node:test";
import assert from "node:assert/strict";

import { parseLocal } from "../server/local-parser.js";
import { normalize, combineLocalReadings } from "../server/extract.js";

import { das, mercadoriaSt, servico, simples } from "./fixtures/simples.js";

const parse = (text: string) =>
  normalize(
    parseLocal([{ text, page: 1, ocr: false }], "das", simples),
    "das",
    simples,
  );
const value = (r: ReturnType<typeof parse>, key: string) =>
  r.fields.find((f) => f.key === key)?.value;
const summaries =
  "Valores no mercado interno por Empresa\nTotal do Imposto 900,00\nValores no mercado externo por Empresa\nTotal do Imposto 0,00\nPIS/COFINS monofásico\nTotal: 0,00\n";
const central = (text = "Total do Imposto: 1.097,47*") =>
  "Valor da apuração centralizada\nVl Imposto s/ resíduo: 1.097,47\nResíduo Anterior: 0,00\n" +
  text;

test("DAS: três ocorrências de Total do Imposto usam o fechamento centralizado e preenchem as receitas", () => {
  const r = parse(das());
  assert.equal(value(r, "vendas_mercadorias"), "17392.00");
  assert.equal(value(r, "vendas_servicos"), "8475.00");
  assert.equal(value(r, "imposto_das"), "1097.47");
  assert.match(
    r.fields.find((f) => f.key === "imposto_das")!.evidence,
    /Valor da apuração centralizada/,
  );
  assert.deepEqual(r.warnings, []);
});
test("DAS: fechamento explícito prevalece sobre resumo de mercado, resíduo e imposto por receita", () => {
  const r = parse(
    das(
      mercadoriaSt + servico,
      summaries + central("Total do Imposto: 1.123,45*"),
    ),
  );
  assert.equal(value(r, "imposto_das"), "1123.45");
});
test("DAS: fechamento zero é lido como zero e não é trocado pelo resumo positivo", () => {
  const r = parse(
    das(mercadoriaSt, summaries + central("Total do Imposto: 0,00*")),
  );
  assert.equal(value(r, "imposto_das"), "0.00");
  assert.equal(value(r, "vendas_servicos"), "0.00");
});
test("DAS: total centralizado com valor em linha separada conserva a prova do fechamento", () => {
  for (const total of [
    "Total do Imposto:\n1.097,47*",
    "1.097,47*\nTotal do Imposto:",
  ]) {
    const r = parse(das(mercadoriaSt, summaries + central(total)));
    assert.equal(value(r, "imposto_das"), "1097.47");
    assert.match(
      r.fields.find((f) => f.key === "imposto_das")!.evidence,
      /centralizada/,
    );
  }
});
test("DAS: número ilegível no fechamento não usa imposto de mercado nem recalcula o total", () => {
  const r = parse(
    das(mercadoriaSt, summaries + central("Total do Imposto: 1.O97,47*")),
  );
  assert.equal(value(r, "imposto_das"), null);
  assert.equal(value(r, "vendas_mercadorias"), "17392.00");
  assert.equal(value(r, "vendas_servicos"), "0.00");
});
test("DAS: múltiplos totais sem bloco centralizado continuam pendentes", () => {
  const r = parse(das(mercadoriaSt, summaries));
  assert.equal(value(r, "imposto_das"), null);
  assert.equal(value(r, "vendas_mercadorias"), null);
});
test("DAS: fechamento sem total não captura valor de outra seção posterior", () => {
  const r = parse(
    das(
      mercadoriaSt,
      summaries +
        central("") +
        "\nValores no mercado externo por Empresa\nTotal do Imposto: 2.000,00",
    ),
  );
  assert.equal(value(r, "imposto_das"), null);
});
test("DAS: dois fechamentos ou dois totais dentro do fechamento continuam ambíguos", () => {
  for (const end of [
    central() + "\n" + central(),
    central("Total do Imposto: 1.097,47\nTotal do Imposto: 1.097,47"),
  ]) {
    assert.equal(
      value(parse(das(mercadoriaSt, summaries + end)), "imposto_das"),
      null,
    );
  }
});
test("DAS híbrido: resumo nativo de mercado não substitui fechamento centralizado ilegível no OCR", () => {
  const native = [
    { text: "CONFERENCIAS DAS\nTotal do Imposto: 900,00", page: 1, ocr: false },
  ];
  const image = [
    {
      text: das(mercadoriaSt, central("Total do Imposto: 1.O97,47")),
      page: 1,
      ocr: true,
    },
  ];
  const r = normalize(
    parseLocal(image, "das", simples, native),
    "das",
    simples,
  );
  assert.equal(value(r, "imposto_das"), null);
});
test("DAS híbrido: preserva fechamento centralizado nativo quando o OCR só leu totais de mercado", () => {
  const native = [
    { text: "CONFERENCIAS DAS\n" + central(), page: 2, ocr: false },
  ];
  const image = [{ text: das(mercadoriaSt, summaries), page: 1, ocr: true }];
  const r = normalize(
    parseLocal(image, "das", simples, native),
    "das",
    simples,
  );
  assert.equal(value(r, "imposto_das"), "1097.47");
  assert.equal(r.fields.find((f) => f.key === "imposto_das")?.page, 2);
});
test("DAS: duas leituras OCR confirmam o fechamento entre os totais intermediários", () => {
  const empty = parseLocal([{ text: "", page: 1, ocr: false }], "das", simples);
  const reading = parseLocal(
    [{ text: das(), page: 1, ocr: true }],
    "das",
    simples,
  );
  const r = normalize(
    combineLocalReadings(empty, [reading, reading], "das"),
    "das",
    simples,
  );
  assert.equal(value(r, "imposto_das"), "1097.47");
  assert.equal(value(r, "vendas_mercadorias"), "17392.00");
  assert.equal(value(r, "vendas_servicos"), "8475.00");
});
