import { test } from "node:test";
import assert from "node:assert/strict";
import { matchCompanyName } from "../shared/company-identity.js";
import { identityIssues } from "../shared/workflow.js";
import { companyNameContext } from "../server/document-identity.js";
import { readDocumentCompany } from "../server/document-company.js";
import { parseLocal } from "../server/local-parser.js";
import { das, simples } from "./fixtures/simples.js";

const expected = {
  company_id: "company-812",
  cnpj: "11222333000181",
  internal_code: "812",
  legal_name: "AURORA (SILVEIRA & MARTINS)",
  trade_name: "",
  tax_regime: simples,
  document_type: "das",
  year: 2026,
  month: 9,
};
const header =
  "AURORA LIMA MARTINS LTDA ( 00812 ) Alterdata Tecnologia em Informática Ltda..";
const document = (name = header) =>
  parseLocal(
    [
      {
        page: 1,
        ocr: false,
        text: das().replace("CNPJ: 11222333000181", name),
      },
    ],
    "das",
    simples,
  );
const company = (changes: any = {}) => ({
  id: expected.company_id,
  ...expected,
  ...changes,
});
async function context(result: any, companies = [company()]) {
  const db = {
    query: async (sql: string) => {
      assert.match(sql, /deleted_at is null/);
      return { rows: companies };
    },
  };
  return companyNameContext(db as any, result, expected);
}

test("DAS da imagem: separa nome, código entre parênteses e crédito da Alterdata", () => {
  for (const value of [
    header,
    "Empresa: " + header,
    "Razão social: " + header,
  ]) {
    const r = document(value);
    assert.equal(r.company_name, "AURORA LIMA MARTINS LTDA");
    assert.equal(r.company_code, "00812");
    assert.ok(r.company_name_evidence?.[0].text.includes("Alterdata"));
    assert.deepEqual(identityIssues(r, expected), []);
    assert.equal(
      matchCompanyName(r.company_name, expected, r.company_code)?.method,
      "codigo_e_nome",
    );
    assert.equal(
      r.fields.find((f) => f.key === "vendas_mercadorias")?.value,
      "17392.00",
    );
    assert.equal(
      r.fields.find((f) => f.key === "vendas_servicos")?.value,
      "8475.00",
    );
    assert.equal(
      r.fields.find((f) => f.key === "imposto_das")?.value,
      "1097.47",
    );
  }
});
test("Código no início, no fim ou em linha própria tem a mesma identificação", () => {
  for (const value of [
    "Empresa: 00812 - AURORA LIMA MARTINS LTDA",
    "Empresa: AURORA LIMA MARTINS LTDA\nCódigo: 00812",
    "AURORA LIMA MARTINS LTDA (00812)\nAlterdata Tecnologia em Informática Ltda.",
  ])
    assert.deepEqual(identityIssues(document(value), expected), [], value);
});
test("Abreviações e formas societárias são tratadas para empresas diferentes", () => {
  for (const [legal_name, printed] of [
    ["PRISMA CONTABILIDADE LTDA", "PRISMA CONTABILIDADE"],
    ["ALVORADA COMERCIO DE PECAS LIMITADA ME", "ALVORADA COM. PECAS LTDA"],
    ["JOSE SILVA COMERCIO E SERVICOS LTDA", "J. SILVA COM. SERV. ME"],
    ["MARTINS INDUSTRIA E DISTRIBUICAO LTDA", "MARTINS IND DIST LTDA"],
    ["BERNARDO TRANSPORTES LTDA", "BERNARDO TRANSP EPP"],
  ])
    assert.ok(matchCompanyName(printed, { legal_name }), printed);
});
test("Nome fantasia é alternativa persistida sem depender de semelhança com o apelido", () => {
  const r = document("Empresa: ESTRELA COMERCIO LTDA");
  assert.ok(identityIssues(r, expected).length);
  assert.deepEqual(
    identityIssues(r, { ...expected, trade_name: "Estrela Comércio Ltda." }),
    [],
  );
});
test("Marca curta ou nome de uma palavra é reconhecido em cabeçalho identificado", () => {
  for (const header of [
    "Empresa: ACME",
    "ACME (00812) Alterdata Tecnologia em Informática Ltda.",
  ]) {
    const r = document(header);
    assert.equal(r.company_name, "ACME");
    assert.deepEqual(
      identityIssues(r, { ...expected, legal_name: "ACME LTDA" }),
      [],
    );
  }
  assert.equal(document("Empresa: LTDA").company_name, null);
});
test("Nome abreviado é aceito sem código quando todos os termos correspondem", () => {
  const r = document("Empresa: J. SILVA COM. LTDA");
  assert.deepEqual(
    identityIssues(r, { ...expected, legal_name: "JOAO SILVA COMERCIO LTDA" }),
    [],
  );
});
test("Apelido com palavras diferentes exige código correspondente e dois nomes distintivos", () => {
  const r = document("Empresa: AURORA LIMA MARTINS LTDA");
  assert.ok(
    identityIssues(r, expected).some((s) => s.startsWith("Nome da empresa:")),
  );
  assert.deepEqual(
    identityIssues(r, { ...expected, trade_name: "AURORA LIMA MARTINS LTDA" }),
    [],
  );
});
test("Só código, palavra genérica ou trecho comum não identifica outra empresa", () => {
  for (const [legal_name, found] of [
    ["JOAO SILVA LTDA", "JOAO SOUZA LTDA"],
    ["PRISMA CONTABILIDADE LTDA", "PRISMA COMERCIO LTDA"],
    ["ALFA COMERCIO E SERVICOS LTDA", "BETA COMERCIO E SERVICOS LTDA"],
  ])
    assert.equal(
      matchCompanyName(found, { legal_name, internal_code: "812" }, "00812"),
      null,
    );
});
test("Apelido de uma palavra usa o código correspondente e o nome distintivo", () => {
  for (const [legal_name, printed] of [
    ["FATIMA", "MARIA DE FATIMA BARROS LTDA"],
    ["FOX", "FOX COMPONENTES ELETRONICOS LTDA"],
  ]) {
    const r = document("Empresa: " + printed + " (00812)");
    assert.deepEqual(identityIssues(r, { ...expected, legal_name }), []);
    assert.ok(
      identityIssues({ ...r, company_code: null }, { ...expected, legal_name })
        .length,
    );
  }
});
test("Nome equivalente não libera código ou competência diferentes", () => {
  const r = document();
  assert.ok(
    identityIssues(r, { ...expected, internal_code: "46" }).some((s) =>
      s.startsWith("Código da empresa:"),
    ),
  );
  assert.ok(
    identityIssues(r, { ...expected, month: 8 }).some((s) =>
      s.startsWith("Competência:"),
    ),
  );
});
test("Códigos conflitantes no próprio cabeçalho permanecem divergência", () => {
  for (const value of [
    "Empresa: 46 - AURORA LIMA MARTINS LTDA (00812)",
    "Empresa: AURORA LIMA MARTINS LTDA (00812)\nCódigo: 46",
  ]) {
    const r = document(value);
    assert.equal(r.company_name, null);
    assert.ok(r.company_name_issues?.some((s) => s.includes("códigos")));
  }
});
test("Limpeza preserva Tecnologia e nomes legítimos; elimina só o crédito de software", () => {
  const r = document(
    "Empresa: EXEMPLO TECNOLOGIA EM INFORMATICA LTDA (45) Alterdata Tecnologia em Informática Ltda.",
  );
  assert.equal(r.company_name, "EXEMPLO TECNOLOGIA EM INFORMATICA LTDA");
  assert.equal(
    document("Alterdata Tecnologia em Informática Ltda.").company_name,
    null,
  );
});
test("Código usado para reconhecer apelido também precisa ser legível no OCR", () => {
  for (const separate of [false, true]) {
    const text = separate
      ? "Empresa: AURORA LIMA MARTINS LTDA\nCódigo: 00812"
      : "Empresa: " + header;
    const r = readDocumentCompany([
      {
        page: 1,
        text,
        ocr: true,
        lineTokens: text.split("\n").map((line) =>
          line.split(/\s+/).map((t) => ({
            text: t,
            confidence: t.includes("00812") ? 30 : 95,
          })),
        ),
      },
    ]);
    assert.equal(r.company_name, null);
  }
});
test("Baixa confiança do rodapé de software não invalida nome e código legíveis", () => {
  const text = "Empresa: " + header;
  const r = readDocumentCompany([
    {
      page: 1,
      text,
      ocr: true,
      lineTokens: [
        text
          .split(/\s+/)
          .map((t, i) => ({ text: t, confidence: i >= 8 ? 20 : 95 })),
      ],
    },
  ]);
  assert.equal(r.company_name, "AURORA LIMA MARTINS LTDA");
  assert.equal(r.company_code, "00812");
});
test("Contexto do banco usa código/nome e carrega nome fantasia atualizado", async () => {
  const r = document();
  assert.deepEqual(identityIssues(r, await context(r)), []);
  const withoutCode = document("Empresa: AURORA LIMA MARTINS LTDA");
  const ctx = await context(withoutCode, [
    company({ trade_name: "AURORA LIMA MARTINS LTDA" }),
  ]);
  assert.equal(ctx.company_name_match.method, "nome_exato");
  assert.deepEqual(identityIssues(withoutCode, ctx), []);
});
test("Outra empresa com nome mais compatível impede associação por código e partes do nome", async () => {
  const r = document();
  const ctx = await context(r, [
    company(),
    company({
      id: "other",
      cnpj: "90001001000143",
      internal_code: "777",
      legal_name: "AURORA LIMA MARTINS LTDA",
    }),
  ]);
  assert.ok(identityIssues(r, ctx).some((s) => s.includes("outra empresa")));
});
test("Nomes abreviados de duas empresas precisam de um código que desambigue", async () => {
  const registrations = [
    company({ legal_name: "JOAO SILVA COMERCIO LTDA" }),
    company({
      id: "other",
      cnpj: "90001001000143",
      internal_code: "46",
      legal_name: "JOSE SILVA COMERCIO LTDA",
    }),
  ];
  const without = document("Empresa: J. SILVA COM LTDA");
  assert.ok(
    identityIssues(without, await context(without, registrations)).some((s) =>
      s.includes("mais de uma empresa"),
    ),
  );
  const coded = document("Empresa: J. SILVA COM LTDA (00812)");
  assert.deepEqual(
    identityIssues(coded, await context(coded, registrations)),
    [],
  );
});
test("Códigos iguais após remover zeros não resolvem ambiguidade de nomes", async () => {
  const r = document("Empresa: J. SILVA COM LTDA (00812)");
  const registrations = [
    company({ legal_name: "JOAO SILVA COMERCIO LTDA" }),
    company({
      id: "other",
      cnpj: "90001001000143",
      internal_code: "00812",
      legal_name: "JOSE SILVA COMERCIO LTDA",
    }),
  ];
  assert.ok(
    identityIssues(r, await context(r, registrations)).some((s) =>
      s.includes("única empresa"),
    ),
  );
});
