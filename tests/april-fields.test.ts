import { test } from "node:test";
import assert from "node:assert/strict";

import {
  joinOcrNumbers,
  confirmOcrNumbers,
  type OcrWord,
} from "../server/ocr-layout.js";
import { parseLocal } from "../server/local-parser.js";
import { normalize } from "../server/extract.js";
const word = (
  text: string,
  left: number,
  width: number,
  confidence = 95,
): OcrWord => ({ text, left, width, top: 10, height: 20, confidence });
const value = (r: ReturnType<typeof parseLocal>, key: string) =>
  r.fields.find((f) => f.key === key)?.value;
const header = "CNPJ:90001001000143\nPeríodo:01/04/2026 a 30/04/2026\n";
test("Centavos separados pelo OCR são unidos apenas dentro da mesma célula", () => {
  const near = joinOcrNumbers([
    word("16.001", 100, 60, 45),
    word(",93", 164, 30),
  ]);
  assert.equal(near.length, 1);
  assert.equal(near[0].text, "16.001,93");
  assert.equal(near[0].confidence, 45);
  const far = joinOcrNumbers([
    word("16.001", 100, 60, 45),
    word(",93", 400, 30),
  ]);
  assert.equal(far.length, 2);
});
test("Releitura isolada só recupera a célula quando confirma o valor completo com confiança", async () => {
  let r = await confirmOcrNumbers(
    [word("16.001,93", 100, 100, 45)],
    async () => ({ value: "16001.93", confidence: 94 }),
  );
  assert.equal(r.confirmed, 1);
  assert.equal(r.words[0].reviewed, true);
  r = await confirmOcrNumbers([word("16.001,93", 100, 100, 45)], async () => ({
    value: "1600.93",
    confidence: 94,
  }));
  assert.equal(r.confirmed, 0);
  assert.equal(r.words[0].confidence, 45);
  r = await confirmOcrNumbers([word("16.001,93", 100, 100, 45)], async () => ({
    value: "16001.93",
    confidence: 30,
  }));
  assert.equal(r.confirmed, 0);
  r = await confirmOcrNumbers([word("7O7.680,91", 100, 100, 45)], async () => {
    throw Error("Não deve tentar preencher número corrompido por letras");
  });
  assert.equal(r.confirmed, 0);
});
test("Releitura isolada é limitada e falhas deixam o valor pendente", async () => {
  let calls = 0;
  const r = await confirmOcrNumbers(
    [word("10,00", 10, 30, 20), word("20,00", 200, 30, 20)],
    async () => {
      calls++;
      throw Error("Sem leitura");
    },
    1,
  );
  assert.equal(calls, 1);
  assert.equal(r.confirmed, 0);
});
test("Confiança de outra coluna não bloqueia nem substitui o valor contábil do CFOP", () => {
  const text =
    header +
    "Registro de Apuração do ICMS\n1101 19.085,27   10.982,36   1.726,38";
  const tokens = [
    { text: "1101", confidence: 95 },
    { text: "19.085,27", confidence: 95 },
    { text: "10.982,36", confidence: 0 },
    { text: "1.726,38", confidence: 95 },
  ];
  const r = parseLocal(
    [
      {
        text,
        page: 1,
        ocr: true,
        lineConfidence: [100, 100, 100, 0],
        lineTokens: [[], [], [], tokens],
      },
    ],
    "icms",
  );
  assert.equal(r.cfops[0].value, "19085.27");
  const bad = parseLocal(
    [
      {
        text,
        page: 1,
        ocr: true,
        lineTokens: [
          [],
          [],
          [],
          tokens.map((t) => ({
            ...t,
            confidence: t.text === "19.085,27" ? 20 : 95,
          })),
        ],
      },
    ],
    "icms",
  );
  assert.equal(bad.cfops[0].value, null);
});
test("Saldo final reconhece 012 Total sem hífen e conserva o sinal credor", () => {
  for (const [printed, expected] of [
    ["16.001,93", "16001.93"],
    ["-1.000,00", "-1000.00"],
  ] as const) {
    const r = parseLocal(
      [
        {
          text: header + "Registro de Apuração do ICMS\n012 Total " + printed,
          page: 2,
          ocr: false,
        },
      ],
      "icms",
    );
    assert.equal(value(r, "icms"), expected);
  }
});
test("Compras mostram composição e página; serviços ausentes não se transformam em zero", () => {
  const cfops = ["1101", "1102", "1403", "2101", "2102", "2403"].map(
    (cfop) => ({
      cfop,
      value: "10.00",
      evidence: "Valor contábil impresso",
      page: 1,
    }),
  );
  const r = normalize(
    {
      cnpj: null,
      year: null,
      month: null,
      document_type: "icms",
      cfops,
      cfop_table_complete: false,
      fields: [],
      warnings: [],
    },
    "icms",
    "lucro_real",
  );
  assert.equal(value(r, "compras"), "60.00");
  assert.equal(r.fields.find((f) => f.key === "compras")!.page, 1);
  assert.match(
    r.fields.find((f) => f.key === "compras")!.evidence,
    /1101 = 10,00/,
  );
  const p = parseLocal(
    [
      {
        text:
          header +
          "Planilha de Lucro Presumido/Real\nReceitas - IRPJ\nVendas 711.418,22\n(=) Total das Receitas - IRPJ 711.418,22\nBases para Cálculo - IRPJ",
        page: 1,
        ocr: false,
      },
    ],
    "pis_cofins",
  );
  assert.equal(value(p, "vendas_servicos"), null);
  assert.match(
    p.fields.find((f) => f.key === "vendas_servicos")!.evidence,
    /Não consta linha separada/,
  );
  assert.equal(p.fields.find((f) => f.key === "vendas_servicos")!.page, 1);
});
test("Serviços explícitos são extraídos com zero ou valor positivo", () => {
  for (const [name, printed, expected] of [
    ["Serviços", "0,00", "0.00"],
    ["Receita de serviços", "1.234,56", "1234.56"],
    ["Prestação de serviços", "1.234,56", "1234.56"],
  ]) {
    const p = parseLocal(
      [
        {
          text:
            header +
            "Planilha de Lucro Presumido/Real\nReceitas - IRPJ\nVendas 10.000,00\n" +
            name +
            ": " +
            printed +
            "\nBases para Cálculo - IRPJ",
          page: 1,
          ocr: false,
        },
      ],
      "pis_cofins",
    );
    assert.equal(value(p, "vendas_servicos"), expected);
  }
});
