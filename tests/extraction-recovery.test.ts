import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocal } from "../server/local-parser.js";
import {
  normalize,
  combineNativeLayouts,
  combineLocalReadings,
} from "../server/extract.js";
import { readFile } from "node:fs/promises";
import { positionedNativePage } from "../server/native-layout.js";
import { extractionQuality } from "../shared/extraction-quality.js";
import { readingState } from "../src/review-flow.js";
import { das, mercadoriaSt, servico, simples } from "./fixtures/simples.js";
import { preferredDocumentFiles } from "../shared/document-selection.js";
import { documentNameMatches, FolderLocator } from "../src/robot/files.js";
import { ExampleFolders } from "./fixtures/robot-folders.js";
const parse = (text: string) =>
  normalize(
    parseLocal([{ text, page: 1, ocr: false }], "das", simples),
    "das",
    simples,
  );
const value = (r: any, key: string) =>
  r.fields.find((f: any) => f.key === key)?.value;
test("OCR real de PDF fictício: códigos 002/061/062, cabeçalho compacto e rótulos apuragdo/Prestacdo não deixam tudo vazio", async () => {
  const variants = JSON.parse(
    await readFile("tests/fixtures/das-ocr-compact.json", "utf8"),
  );
  const native = parseLocal(
    [{ text: "", page: 1, ocr: false }],
    "das",
    simples,
  );
  const result = normalize(
    combineLocalReadings(
      native,
      variants.map((pages: any) => parseLocal(pages, "das", simples)),
      "das",
    ),
    "das",
    simples,
  );
  assert.equal(value(result, "vendas_mercadorias"), "17392.00");
  assert.equal(value(result, "vendas_servicos"), "16950.00");
  assert.equal(value(result, "imposto_das"), "1097.47");
  assert.equal(result.extraction_quality?.state, "complete");
});
test("DAS: cabeçalhos compactos e abreviados extraem receita líquida, serviços e total", () => {
  for (const header of [
    "Receita Líq.Mês",
    "Receita Líquida.Mês",
    "ReceitaLiqMes",
    "Rec. Líq. Mês",
    "Receita Liq.\nMês",
  ]) {
    const r = parse(
      das(mercadoriaSt + servico).replaceAll("Receita Líq Mês", header),
    );
    assert.equal(value(r, "vendas_mercadorias"), "17392.00", header);
    assert.equal(value(r, "vendas_servicos"), "8475.00", header);
    assert.equal(value(r, "imposto_das"), "1097.47", header);
    assert.equal(r.extraction_quality?.state, "complete");
  }
});
test("DAS: total ilegível não apaga receitas legíveis de um relatório com fechamento centralizado", () => {
  const r = parse(
    das(
      mercadoriaSt + servico,
      "Valor da apuração centralizada\nTotal do Imposto: ilegível",
    ),
  );
  assert.equal(value(r, "vendas_mercadorias"), "17392.00");
  assert.equal(value(r, "vendas_servicos"), "8475.00");
  assert.equal(value(r, "imposto_das"), null);
  assert.equal(r.extraction_quality?.state, "partial");
  assert.deepEqual(r.extraction_quality?.missing_fields, ["imposto_das"]);
});
test("Texto por posições: agrupa palavras fora de ordem e seleciona Receita Líq.Mês na coluna correta", () => {
  const words = [
    [10, 10, "Receita:"],
    [75, 10, "002"],
    [100, 10, "Revenda de mercadoria"],
    [10, 40, "Rec Bruta Mês"],
    [130, 40, "Saldo Credor"],
    [235, 40, "Devoluções"],
    [340, 40, "Receita Líq.Mês"],
    [475, 40, "Vl. isento"],
    [10, 65, "11.723,96"],
    [140, 65, "0,00"],
    [245, 65, "71,70"],
    [350, 65, "11.652,26"],
    [480, 65, "0,00"],
    [10, 100, "Total do Imposto:"],
    [350, 100, "466,08"],
  ] as const;
  const xml =
    "<doc>" +
    [...words]
      .reverse()
      .map(
        ([x, y, text]) =>
          `<word xMin="${x}" yMin="${y}" xMax="${x + text.length * 5}" yMax="${y + 10}">${text}</word>`,
      )
      .join("") +
    "</doc>";
  const page = { ...positionedNativePage(xml), page: 1, ocr: false };
  const result = normalize(parseLocal([page], "das", simples), "das", simples);
  assert.equal(value(result, "vendas_mercadorias"), "11652.26");
  assert.equal(value(result, "imposto_das"), "466.08");
});
test("Duas disposições nativas: completa campo ausente, preserva valor atual e mantém divergência pendente", () => {
  const first = parseLocal(
    [{ text: das(), page: 1, ocr: false }],
    "das",
    simples,
  );
  const positioned = structuredClone(first);
  first.fields.find((f) => f.key === "vendas_servicos")!.value = null;
  let result = combineNativeLayouts(first, positioned);
  assert.equal(value(result, "vendas_servicos"), "8475.00");
  assert.match(
    result.fields.find((f) => f.key === "vendas_servicos")!.evidence,
    /posição/,
  );
  positioned.fields.find((f) => f.key === "imposto_das")!.value = "99.00";
  result = combineNativeLayouts(first, positioned);
  assert.equal(value(result, "imposto_das"), null);
});
test("Qualidade: leitura sem valores ou parcial é explícita; zero com evidência é extraído e despesa manual não entra na contagem", () => {
  const blank = extractionQuality({ fields: [] }, "das", simples);
  assert.equal(blank.state, "empty");
  assert.equal(blank.extracted, 0);
  assert.equal(blank.expected, 3);
  const partial = extractionQuality(
    {
      fields: [
        {
          key: "imposto_das",
          value: "0.00",
          evidence: "Total do Imposto 0,00",
        },
      ],
    },
    "das",
    simples,
  );
  assert.equal(partial.state, "partial");
  assert.equal(partial.extracted, 1);
  const detail = {
    competency: { tax_regime: simples, ipi_applicable: false },
    documents: [
      { document_type: "icms", status: "nao_se_aplica" },
      {
        document_type: "das",
        status: "aguardando_conferencia",
        current_version_id: "v",
        extraction_quality: blank,
      },
    ],
  };
  assert.equal(readingState(detail), "review");
});
test("DAS retificado: preferência funciona antes/depois da competência, com prefixo, abreviação e título do Simples", () => {
  for (const name of [
    "CONFERENCIAS DAS 07-2026 RETIFICADA.pdf",
    "RETIFICADA - CONFERENCIA DAS.pdf",
    "CONFERENCIA DO SIMPLES NACIONAL RETIFICADO.pdf",
    "CONFERENCIA DAS RETIF.pdf",
  ]) {
    assert.equal(documentNameMatches(name, "das"), true, name);
    assert.deepEqual(
      preferredDocumentFiles("das", [
        { name: "CONFERENCIA DAS.pdf" },
        { name },
      ]),
      [{ name }],
    );
  }
  assert.equal(documentNameMatches("GUIA DAS.pdf", "das"), false);
});
test("ICMS: pasta fiscal/mês comprovadamente ausente difere de erro de acesso; nomes usuais de apuração são reconhecidos", async () => {
  const reader = new ExampleFolders().folder(
    "812 - EMPRESA FICTICIA/FISCAL/APURACAO",
  );
  const locator = new FolderLocator(reader, 2026, 8);
  assert.equal(
    (await locator.documents(await locator.company("812"), ["icms"]))[0]
      .absence,
    "absent",
  );
  for (const name of [
    "ICMS.pdf",
    "REGISTRO DE APURACAO DO ICMS.pdf",
    "APURACAO MENSAL DE ICMS.pdf",
  ])
    assert.equal(documentNameMatches(name, "icms"), true);
  assert.equal(documentNameMatches("GUIA ICMS.pdf", "icms"), false);
});
