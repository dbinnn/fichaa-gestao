import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocal } from "../server/local-parser.js";
import { normalize, combineLocalReadings } from "../server/extract.js";
import { layoutOcr, type OcrWord } from "../server/ocr-layout.js";
import {
  das,
  mercadoria,
  mercadoriaSt,
  servico,
  simples,
  identity,
} from "./fixtures/simples.js";
const parse = (text: string) =>
  normalize(
    parseLocal([{ text, page: 1, ocr: false }], "das", simples),
    "das",
    simples,
  );
const value = (r: ReturnType<typeof parse>, key: string) =>
  r.fields.find((f) => f.key === key)?.value;
test("Total do Imposto: aceita número isolado imediatamente após/antes do rótulo e ruído OCR só nas letras", () => {
  for (const end of [
    "Total do Imposto:\n1.097,47*",
    "1.097,47*\nTotal do Imposto:",
    "TotaI do Imposto: 1.097,47*",
    "TotaldoImposto: 1.097,47*",
    "Totaldo in posto: 1.097,47*",
  ])
    assert.equal(
      value(parse(das(mercadoria, end)), "imposto_das"),
      "1097.47",
      end,
    );
});
test("Total do Imposto: ausência, número danificado, candidatos duplos e totais por receita não são corrigidos por soma ou chute", () => {
  for (const end of [
    "Valor do Imposto: 1.097,47*",
    "Total do Imposto:\n1.O97,47*",
    "Total do Imposto:\n1.097,47\nTotal do Imposto:\n2.000,00",
    "1.097,47\nTotal do Imposto:\n2.000,00",
  ])
    assert.equal(value(parse(das(mercadoria, end)), "imposto_das"), null, end);
});
test("DAS: descrição de prestação de serviços em várias linhas e Receita Líq. Mês quebrada continuam separadas de mercadorias", () => {
  const body =
    mercadoriaSt +
    servico
      .replace("Prestação de serviço", "Prestação\nde serviço")
      .replace("Receita Líq Mês", "Receita Líq\nMês");
  const r = parse(das(body));
  assert.equal(value(r, "vendas_servicos"), "8475.00");
  assert.equal(value(r, "vendas_mercadorias"), "17392.00");
});
test("DAS: Receita 061 com Anexo 3 reconhece natureza quando o título sofreu erro OCR, mantendo rastro", () => {
  const body = servico
    .replace("Prestação de serviço", "Descrição ilegível")
    .replace("Anexo 1", "Anexo 3");
  const r = parse(das(body));
  assert.equal(value(r, "vendas_servicos"), "8475.00");
  assert.equal(value(r, "vendas_mercadorias"), "0.00");
  assert.ok(r.warnings.some((w) => w.includes("061 classificada")));
  const unknown = parse(das(body.replace("061", "062")));
  assert.equal(value(unknown, "vendas_servicos"), null);
  const conflict = parse(
    das(body.replace("Descrição ilegível", "Revenda de mercadoria")),
  );
  assert.equal(value(conflict, "vendas_servicos"), null);
});
test("DAS: coluna monofásica danificada não elimina Receita Líq. Mês legível; receita líquida danificada não é calculada a partir da bruta", () => {
  const valid = parse(das(mercadoria.replace("14.422,00", "14.4ZZ,00")));
  assert.equal(value(valid, "vendas_mercadorias"), "11652.26");
  const bad = parse(
    das(mercadoria.replace("11.652,26        0,00", "11.65Z,26        0,00")),
  );
  assert.equal(value(bad, "vendas_mercadorias"), null);
});
test("DAS OCR: coordenadas localizam receita líquida sem trocar pela coluna isenta quando outra célula está ausente", () => {
  const w = (text: string, left: number, top: number, width = 70): OcrWord => ({
    text,
    left,
    top,
    width,
    height: 15,
    confidence: 95,
  });
  const words = [
    w("Receita:", 0, 0),
    w("001", 80, 0),
    w("Revenda", 120, 0),
    w("de", 200, 0, 15),
    w("mercadoria", 220, 0),
    w("Rec", 0, 30),
    w("Bruta", 30, 30),
    w("Mes", 80, 30),
    w("Saldo", 150, 30),
    w("Credor", 205, 30),
    w("Devolucoes", 280, 30, 90),
    w("Receita", 400, 30, 60),
    w("Liq", 465, 30, 25),
    w("Mes", 495, 30, 30),
    w("Vl.", 580, 30, 20),
    w("isento", 605, 30, 55),
    w("11.723,96", 30, 60),
    w("71,70", 300, 60),
    w("11.652,26", 440, 60),
    w("0,00", 610, 60),
    w("Total", 0, 100, 40),
    w("do", 45, 100, 20),
    w("Imposto:", 70, 100, 65),
    w("466,08", 440, 100),
  ];
  const layout = layoutOcr(words);
  const page = { ...layout, page: 1, ocr: true };
  const r = normalize(parseLocal([page], "das", simples), "das", simples);
  assert.equal(value(r, "vendas_mercadorias"), "11652.26");
  const missing = words.filter((w) => w.text !== "11.652,26");
  const pending = normalize(
    parseLocal([{ ...layoutOcr(missing), page: 1, ocr: true }], "das", simples),
    "das",
    simples,
  );
  assert.equal(value(pending, "vendas_mercadorias"), null);
});
test("DAS: avisos de falha de uma leitura não permanecem como campos pendentes quando outra leitura confirmou os valores", () => {
  const r = parse(das());
  r.warnings.push(
    "DAS: Receita Líq. Mês da Receita 002 não foi identificada com segurança.",
    "DAS: Total do Imposto não identificado com segurança.",
    "DAS: relatório incompleto ou com bloco pendente.",
  );
  const final = normalize(r, "das", simples);
  assert.ok(
    !final.warnings.some((w) =>
      /não identificado|não foi identificada|relatório incompleto/.test(w),
    ),
  );
});
