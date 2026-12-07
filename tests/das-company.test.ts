import { test } from "node:test";
import assert from "node:assert/strict";
import { identityIssues } from "../shared/workflow.js";
import { normalizeCompanyName } from "../shared/company-identity.js";
import { parseLocal } from "../server/local-parser.js";
import { combineLocalReadings, normalize, extract } from "../server/extract.js";
import { readDocumentCompany } from "../server/document-company.js";
import PDFDocument from "pdfkit";
import { das, simples } from "./fixtures/simples.js";
const expected = {
  cnpj: "11222333000181",
  legal_name: "JOAO COMERCIO LTDA",
  internal_code: "2",
  tax_regime: simples,
  document_type: "das",
  year: 2026,
  month: 9,
};
const nameOnly = (header = "Empresa: João Comércio Ltda.") =>
  das().replace("CNPJ: 11222333000181", header);
const local = (text: string, ocr = false) =>
  parseLocal([{ text, page: 1, ocr }], "das", simples);
test("DAS sem CNPJ: valida o nome normalizado do cabeçalho e conserva competência e tipo", () => {
  const result = local(nameOnly());
  assert.equal(result.cnpj_present, false);
  assert.equal(result.cnpj, null);
  assert.equal(result.company_name, "João Comércio Ltda.");
  assert.deepEqual(identityIssues(result, expected), []);
  assert.ok(
    identityIssues({ ...result, month: 8 }, expected).some((s) =>
      s.startsWith("Competência:"),
    ),
  );
  assert.ok(
    identityIssues({ ...result, document_type: "cpp" }, expected).some((s) =>
      s.startsWith("Tipo:"),
    ),
  );
  assert.equal(
    normalize(result, "das", simples).company_name,
    "João Comércio Ltda.",
  );
});
test("DAS: nome incompatível ou ausente não passa apenas por uma palavra comum", () => {
  for (const header of [
    "Empresa: João Comércio e Serviços Ltda.",
    "Empresa: J Comércio",
    "Empresa: OUTRA EMPRESA LTDA",
    "",
  ]) {
    const issues = identityIssues(local(nameOnly(header)), expected);
    assert.ok(
      issues.some((s) => s.startsWith("Nome da empresa:")),
      header,
    );
  }
  assert.notEqual(
    normalizeCompanyName("JOAO COMERCIO LTDA ME"),
    normalizeCompanyName("JOAO COMERCIO LTDA"),
  );
});
test("DAS com CNPJ explícito continua validando CNPJ; inválido/ilegível não é liberado por nome", () => {
  for (const value of ["90001001000143", "11222333000180", "não legível"]) {
    const result = local(nameOnly() + "\nCNPJ: " + value);
    assert.equal(result.cnpj_present, true);
    assert.ok(
      identityIssues(result, expected).some((s) => s.startsWith("CNPJ:")),
      value,
    );
  }
  const correct = local(
    nameOnly("Empresa: NOME ANTIGO LTDA") + "\nCNPJ: 11222333000181",
  );
  assert.deepEqual(identityIssues(correct, expected), []);
});
test("Fallback pelo nome é exclusivo do DAS/Simples, exige prova nova de ausência de CNPJ", () => {
  const result = local(nameOnly());
  for (const document_type of ["icms", "ipi", "pis_cofins", "cpp"])
    assert.ok(
      identityIssues(result, { ...expected, document_type }).some((s) =>
        s.startsWith("CNPJ:"),
      ),
    );
  assert.ok(
    identityIssues(result, { ...expected, tax_regime: "lucro_real" }).some(
      (s) => s.startsWith("CNPJ:"),
    ),
  );
  assert.ok(
    identityIssues({ ...result, cnpj_present: undefined }, expected).some((s) =>
      s.startsWith("CNPJ:"),
    ),
  );
});
test("Cabeçalhos com código/razão social em duas linhas e nome sem rótulo conservam evidência e página", () => {
  for (const header of [
    "Empresa: 0002 - João Comércio Ltda.",
    "Em presa: João Comércio Ltda.",
    "Razão social:\nJoão Comércio Ltda.\nCódigo: 0002",
    "Conferência DAS\n0002 - João Comércio Ltda.",
    "João Comércio Ltda.",
  ]) {
    const result = local(nameOnly(header));
    assert.equal(
      normalizeCompanyName(result.company_name),
      expected.legal_name,
      header,
    );
    assert.equal(result.company_name_evidence?.[0].page, 1);
    assert.deepEqual(identityIssues(result, expected), []);
  }
});
test("DAS: nomes repetidos no cadastro exigem código correspondente; código divergente bloqueia mesmo nome", () => {
  const result = local(nameOnly());
  assert.ok(
    identityIssues(result, { ...expected, company_name_ambiguous: true }).some(
      (s) => s.includes("mais de uma empresa"),
    ),
  );
  const coded = local(nameOnly("Empresa: 0002 - João Comércio Ltda."));
  assert.deepEqual(
    identityIssues(coded, { ...expected, company_name_ambiguous: true }),
    [],
  );
  assert.ok(
    identityIssues({ ...coded, company_code: "3" }, expected).some((s) =>
      s.startsWith("Código da empresa:"),
    ),
  );
});
test("DAS: nome de cliente somente no corpo não serve como identificação; cabeçalhos conflitantes bloqueiam", () => {
  const result = local(
    nameOnly("") + "\nObservação: Empresa: João Comércio Ltda.",
  );
  assert.equal(result.company_name, null);
  const two = local(
    nameOnly("Empresa: João Comércio Ltda.\nEmpresa: OUTRA EMPRESA LTDA"),
  );
  assert.equal(two.company_name, null);
  assert.ok(two.company_name_issues?.length);
});
test("Nome por OCR exige duas leituras que concordem; número CNPJ presente em qualquer leitura é respeitado", () => {
  const native = local("");
  const a = local(nameOnly(), true),
    b = local(nameOnly("Empresa: JOÃO COMÉRCIO LTDA."), true);
  const ok = combineLocalReadings(native, [a, b], "das");
  assert.deepEqual(identityIssues(ok, expected), []);
  const other = local(nameOnly("Empresa: OUTRA EMPRESA LTDA"), true);
  assert.equal(
    combineLocalReadings(native, [a, other], "das").company_name,
    null,
  );
  assert.equal(
    combineLocalReadings(native, [a, native], "das").company_name,
    null,
  );
  assert.equal(
    combineLocalReadings(native, [a, { ...b, cnpj_present: true }], "das")
      .cnpj_present,
    true,
  );
});
test("Nome do texto original é preservado diante de OCR faltante; conflito de duas imagens permanece pendente", () => {
  const native = local(nameOnly()),
    empty = local("");
  assert.equal(
    combineLocalReadings(native, [empty, empty], "das").company_name,
    "João Comércio Ltda.",
  );
  const other = local(nameOnly("Empresa: OUTRA EMPRESA LTDA"), true);
  assert.equal(
    combineLocalReadings(native, [other, other], "das").company_name,
    null,
  );
});
test("Nome com baixa legibilidade no OCR não é aceito automaticamente", () => {
  const text = nameOnly();
  const lines = text.split("\n");
  const result = readDocumentCompany([
    {
      text,
      page: 1,
      ocr: true,
      lineTokens: lines.map((line, i) =>
        line
          .split(/\s+/)
          .map((text) => ({ text, confidence: i === 0 ? 40 : 95 })),
      ),
    },
  ]);
  assert.equal(result.company_name, null);
  assert.ok(result.company_name_issues.length);
});
test("DAS de texto sem CNPJ usa nome e extrai os valores sem exigir OCR desnecessário", async () => {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 24 }),
    chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve) => {
    doc.on("data", (b) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
  });
  doc
    .font("assets/fonts/DejaVuSans.ttf")
    .fontSize(7)
    .text(nameOnly(), { width: 790 });
  doc.end();
  const previous = process.env.TESSERACT_PATH;
  process.env.TESSERACT_PATH = "/not-installed/tesseract";
  try {
    const result = await extract(await done, "das", simples);
    assert.equal(result.reader, "local-text-v4");
    assert.equal(result.company_name, "João Comércio Ltda.");
    assert.deepEqual(identityIssues(result, expected), []);
    assert.equal(
      result.fields.find((f) => f.key === "imposto_das")?.value,
      "1097.47",
    );
  } finally {
    if (previous === undefined) delete process.env.TESSERACT_PATH;
    else process.env.TESSERACT_PATH = previous;
  }
});
