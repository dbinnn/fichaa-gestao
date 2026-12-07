import { test } from "node:test";
import assert from "node:assert/strict";

import { confirmOcrNumbers, type OcrWord } from "../server/ocr-layout.js";
import { parseLocal } from "../server/local-parser.js";
import {
  combineLocalReadings,
  normalize,
  type Extraction,
} from "../server/extract.js";
const word = (
  text: string,
  left: number,
  top = 10,
  confidence = 95,
): OcrWord => ({
  text,
  left,
  top,
  width: text.length * 8,
  height: 20,
  confidence,
});
const empty = (type: "cpp" | "icms"): Extraction => ({
  cnpj: "11222333000181",
  year: 2026,
  month: 10,
  document_type: type,
  fields: [],
  cfops: [],
  cfop_table_complete: false,
  warnings: [],
});
test("Totais importantes: recorte confirma valor de alta confiança e ignora a alíquota RAT/FAP e a coluna FGTS", async () => {
  const input = [
    word("RAT", 10),
    word("Emp", 50),
    word("2,0000", 90),
    word("%", 145),
    word("940,72", 200),
    word("FGTS", 400),
    word("5.000,00", 450),
  ];
  const calls: string[] = [];
  const r = await confirmOcrNumbers(
    input,
    async (w) => {
      calls.push(w.text);
      return { value: "940.72", confidence: 90 };
    },
    12,
    true,
  );
  assert.deepEqual(calls, ["940,72"]);
  assert.equal(r.confirmed, 1);
  assert.equal(r.words.find((w) => w.text === "940,72")?.reviewed, true);
  assert.equal(r.words.find((w) => w.text === "5.000,00")?.reviewed, undefined);
});
test("ICMS: totais 004, 010 e 012 têm prioridade; orçamento de recortes e falhas são respeitados", async () => {
  const input = [word("1.000,00", 200, 10, 20)];
  for (const [i, code] of ["004", "010", "012"].entries())
    input.push(
      word(code, 10, 50 + i * 40),
      word("Total", 50, 50 + i * 40),
      word("Crédito", 100, 50 + i * 40),
      word("63.569,24", 200, 50 + i * 40),
    );
  const calls: string[] = [];
  const r = await confirmOcrNumbers(
    input,
    async (w) => {
      calls.push(w.text);
      return { value: "63569.24", confidence: 95 };
    },
    2,
    true,
  );
  assert.deepEqual(calls, ["63.569,24", "63.569,24"]);
  assert.equal(r.confirmed, 2);
  const failed = await confirmOcrNumbers(
    input,
    async () => {
      throw Error("Falha no recorte");
    },
    2,
    true,
  );
  assert.equal(failed.confirmed, 0);
  assert.ok(failed.words.every((w) => !w.reviewed));
});
test("RAT ausente não pode ser confirmado pelo valor do FGTS nem pelo Total RAT auxiliar", async () => {
  let calls = 0;
  const r = await confirmOcrNumbers(
    [
      word("RAT", 10),
      word("Emp:", 50),
      word("FGTS:", 400),
      word("940,72", 480),
      word("Total", 10, 50),
      word("RAT:", 60, 50),
      word("940,72", 200, 50),
    ],
    async () => {
      calls++;
      return { value: "940.72", confidence: 99 };
    },
    12,
    true,
  );
  assert.equal(calls, 0);
  assert.equal(r.confirmed, 0);
});
test("Recorte deve concordar com o número inteiro e ter confiança suficiente", async () => {
  const input = [word("RAT", 10), word("Emp:", 50), word("940,72", 200)];
  for (const value of [
    { value: "940.12", confidence: 99 },
    { value: "940.72", confidence: 30 },
    null,
  ]) {
    const r = await confirmOcrNumbers(input, async () => value, 12, true);
    assert.equal(r.confirmed, 0);
    assert.ok(r.words.every((w) => !w.reviewed));
  }
});
test("Parser preserva prova do recorte para RAT e débito ICMS, sem usar prova de outra célula", () => {
  const header = "CNPJ:11222333000181\nPeríodo:01/10/2026 a 31/10/2026\n";
  for (const [kind, label, key, value] of [
    [
      "cpp",
      "RAT Emp (RAT x FAP = 2,0000%): 940,72 Valor IRRF:0,00",
      "rat",
      "940.72",
    ],
    [
      "icms",
      "004 - Total Débito do Imposto Po 63.569,24",
      "debito_icms",
      "63569.24",
    ],
  ] as const) {
    const title =
      kind === "cpp" ? "Resumo Geral\nDCTFWeb" : "Registro de Apuração do ICMS";
    const text = header + title + "\n" + label;
    const lineTokens = Array.from(
      { length: text.split("\n").length },
      () => [] as { text: string; confidence: number; reviewed?: boolean }[],
    );
    lineTokens[lineTokens.length - 1] = [
      { text: value.replace(".", ","), confidence: 95, reviewed: true },
      { text: "0,00", confidence: 95 },
    ];
    let r = parseLocal([{ text, page: 2, ocr: true, lineTokens }], kind);
    assert.equal(r.fields.find((f) => f.key === key)?.value, value);
    assert.equal(r.fields.find((f) => f.key === key)?.verified_by_crop, true);
    lineTokens.at(-1)![0].reviewed = false;
    lineTokens.at(-1)![1].reviewed = true;
    r = parseLocal([{ text, page: 2, ocr: true, lineTokens }], kind);
    assert.equal(
      r.fields.find((f) => f.key === key)?.verified_by_crop,
      undefined,
    );
  }
});
test("Uma segmentação sem RAT/débito aceita página + recorte que concordam, mantendo prova e página", () => {
  for (const [type, key, value] of [
    ["cpp", "rat", "940.72"],
    ["icms", "debito_icms", "63569.24"],
  ] as const) {
    const good = {
      ...empty(type),
      fields: [
        {
          key,
          value,
          page: 2,
          evidence: "Valor impresso",
          verified_by_crop: true,
        },
      ],
    };
    const other = {
      ...empty(type),
      fields: [{ key, value: null, page: null, evidence: "Não identificado" }],
    };
    const r = combineLocalReadings(empty(type), [good, other], type).fields[0];
    assert.equal(r.value, value);
    assert.equal(r.page, 2);
    assert.match(r.evidence, /releitura isolada/);
    assert.equal(
      combineLocalReadings(
        empty(type),
        [
          {
            ...good,
            fields: good.fields.map((f) => ({ ...f, verified_by_crop: false })),
          },
          other,
        ],
        type,
      ).fields[0].value,
      null,
    );
    assert.equal(
      combineLocalReadings(
        empty(type),
        [
          good,
          {
            ...other,
            fields: [
              { key, value: "941.72", page: 2, evidence: "Outro valor" },
            ],
          },
        ],
        type,
      ).fields[0].value,
      null,
    );
  }
});
test("CPP da imagem: 9.407,21 + 2.728,08 + 940,72 = 13.076,01, mesmo com RAT ausente na segunda segmentação", () => {
  const common = [
    {
      key: "empresa_empregados_avulso",
      value: "9407.21",
      page: 2,
      evidence: "Empresa Empregados/Avulso:9.407,21",
    },
    {
      key: "terceiros",
      value: "2728.08",
      page: 2,
      evidence: "Terceiros:2.728,08",
    },
  ];
  const a = {
    ...empty("cpp"),
    fields: [
      ...common,
      {
        key: "rat",
        value: "940.72",
        page: 2,
        evidence: "RAT Emp:940,72",
        verified_by_crop: true,
      },
    ],
  };
  const b = {
    ...empty("cpp"),
    fields: [
      ...common,
      { key: "rat", value: null, page: 2, evidence: "Não identificado" },
    ],
  };
  const r = normalize(
    combineLocalReadings(empty("cpp"), [a, b], "cpp"),
    "cpp",
    "lucro_real",
  );
  assert.equal(r.fields[0].value, "13076.01");
  assert.match(r.fields[0].evidence, /RAT \(940,72\)/);
});
