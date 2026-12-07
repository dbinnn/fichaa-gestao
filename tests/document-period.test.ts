import { test } from "node:test";
import assert from "node:assert/strict";
import { readDocumentPeriod } from "../server/document-period.js";
import { parseLocal } from "../server/local-parser.js";
import { applyQuotedDocumentPeriod, extract } from "../server/extract.js";
const period = (text: string) =>
  readDocumentPeriod([{ text, page: 2, ocr: false }]);
const expected = (text: string, year: number | null, month: number | null) => {
  const r = period(text);
  assert.equal(r.year, year, text);
  assert.equal(r.month, month, text);
  return r;
};
test("Período determina mês/ano, qualquer que seja a emissão, vencimento ou nome do arquivo", () => {
  for (const issue of ["05/08/2026", "30/12/2025", "01/01/2027"]) {
    const r = expected(
      `Arquivo: resumo_08_2026.pdf\nEmissão: ${issue}\nPeríodo: 01/04/2026 a 30/04/2026\nVencimento: 20/09/2026`,
      2026,
      4,
    );
    assert.equal(r.evidence[0].start_date, "2026-04-01");
    assert.equal(r.evidence[0].end_date, "2026-04-30");
    assert.match(r.evidence[0].text, /Período: 01\/04\/2026 a 30\/04\/2026/);
  }
  expected("Período: 01/12/2025 a 31/12/2025   Emissão: 10/01/2026", 2025, 12);
});
test("Emissão ao lado do período, no mesmo texto de OCR, não provoca conflito", () => {
  expected("Emissão: 05/08/2026   Período: 01/04/2026 a 30/04/2026", 2026, 4);
  expected("Período: 01/04/2026 a 30/04/2026   Emissão: 05/08/2026", 2026, 4);
  expected(
    "Apuração: 01/04/2026 a 30/04/2026   Data de Vencimento: 10/05/2026",
    2026,
    4,
  );
});
test("Rótulos de competência e dia/mês/ano são lidos sem inversão de mês e dia", () => {
  expected("Período: 03/11/2026 a 29/11/2026", 2026, 11);
  expected("Competência: 04/2026", 2026, 4);
  expected("PA:04/2026 Vencimento:20/05/2026", 2026, 4);
  expected("Período de Apuração: abril/2026", 2026, 4);
  expected("Apuração: setembro de 2026", 2026, 9);
  expected(
    "Planilha de Lucro Presumido/Real (Por Período): 01/04/2026 até 30/04/2026",
    2026,
    4,
  );
});
test("DARF: valor na linha seguinte pertence ao cabeçalho de apuração, não ao vencimento", () => {
  expected(
    "Período de Apuração               Data de Vencimento          Número do Documento\n        setembro/2026                              20/10/2026",
    2026,
    9,
  );
  expected(
    "Período de Apuração               Data de Vencimento\n                                                  20/10/2026",
    null,
    null,
  );
});
test("Sem campo de período não há substituição por emissão, mês por extenso ou data avulsa", () => {
  for (const text of [
    "Emissão:05/08/2026",
    "Vencimento:20/10/2026",
    "Emitido em abril/2026",
    "Agosto/2026\nResumo Geral",
    "Período:\nEmissão:05/08/2026",
    "Período:     Emissão:05/08/2026",
  ])
    expected(text, null, null);
});
test("Períodos de férias, aquisitivo e pagamento não substituem o período de apuração", () => {
  const text =
    "Período: 01/04/2026 a 30/04/2026\nPeríodo de férias: 10/08/2026 a 09/09/2026\nPeríodo aquisitivo: 10/08/2025 a 09/08/2026\nDARF IR - Período Pagamento: agosto/2026";
  const r = expected(text, 2026, 4);
  assert.equal(r.evidence.length, 1);
  assert.deepEqual(r.issues, []);
});
test("Intervalo mensal valida datas reais, inclusive anos bissextos", () => {
  expected("Período: 01/02/2024 a 29/02/2024", 2024, 2);
  for (const s of [
    "01/04/2026 a 31/04/2026",
    "01/02/2026 a 29/02/2026",
    "01/13/2026 a 30/13/2026",
    "30/04/2026 a 01/04/2026",
  ]) {
    const r = expected("Período: " + s, null, null);
    assert.ok(r.issues.length, s);
  }
});
test("Intervalo entre meses ou anos fica pendente e não escolhe apenas a primeira data", () => {
  for (const s of [
    "01/04/2026 a 31/05/2026",
    "01/12/2025 a 31/01/2026",
    "01/04/2026 até",
  ]) {
    const r = expected("Período: " + s, null, null);
    assert.ok(r.issues.length, s);
  }
});
test("Campos de apuração conflitantes entre páginas mantêm bloqueio de identidade", () => {
  const r = readDocumentPeriod([
    { page: 1, ocr: false, text: "Período:01/04/2026 a 30/04/2026" },
    { page: 2, ocr: true, text: "Período:01/05/2026 a 31/05/2026" },
  ]);
  assert.equal(r.month, null);
  assert.ok(r.issues.some((i) => i.includes("conflitantes")));
  assert.equal(r.evidence.length, 2);
  const good = readDocumentPeriod([
    {
      page: 1,
      ocr: false,
      text: "Período:01/04/2026 a 30/04/2026\nEmissão:05/08/2026",
    },
    {
      page: 2,
      ocr: true,
      text: "Período:01/04/2026 a 30/04/2026\nEmissão:06/08/2026",
    },
  ]);
  assert.equal(good.month, 4);
  assert.deepEqual(good.issues, []);
});
test("Modo IA também usa o trecho explícito do período, independentemente do mês sugerido", () => {
  const r = applyQuotedDocumentPeriod({
    year: 2026,
    month: 8,
    period_evidence: [
      { text: "Período:01/04/2026 a 30/04/2026   Emissão:05/08/2026", page: 2 },
    ],
    warnings: [],
  });
  assert.equal(r.month, 4);
  assert.equal(r.year, 2026);
  assert.equal(r.period_evidence[0].source, "ai");
  for (const raw of [
    { year: 2026, month: 8 },
    {
      year: 2026,
      month: 8,
      period_evidence: [{ text: "Emissão:05/08/2026", page: 1 }],
    },
  ]) {
    const missing = applyQuotedDocumentPeriod(raw);
    assert.equal(missing.month, null);
    assert.equal(missing.year, null);
  }
});
test("Leitor do Resumo Geral registra o campo Período e preserva a emissão como data independente", () => {
  const r = parseLocal(
    [
      {
        text: "CNPJ:90001001000143\nEmissão:05/08/2026\nPeríodo:01/04/2026 a 30/04/2026\nResumo Geral\nGPS\nEmpresa Funcionários:9.268,23\nTerceiros 5,80%:2.687,78\nRAT Emp:926,82",
        page: 2,
        ocr: true,
      },
    ],
    "cpp",
  );
  assert.equal(r.month, 4);
  assert.equal(r.year, 2026);
  assert.equal(r.period_evidence?.[0].page, 2);
  assert.deepEqual(r.identity_issues, []);
});
test("PDF com texto: emissão em agosto e período de abril mantém competência 04/2026", async () => {
  const { default: PDFDocument } = await import("pdfkit");
  const doc = new PDFDocument({ size: "A4" }),
    chunks: Buffer[] = [];
  doc.on("data", (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((r) =>
    doc.on("end", () => r(Buffer.concat(chunks))),
  );
  doc
    .font("assets/fonts/DejaVuSans.ttf")
    .fontSize(11)
    .text(
      "CNPJ:90001001000143\nEmissão:05/08/2026\nPeríodo:01/04/2026 a 30/04/2026\nResumo Geral\nGPS\nEmpresa Funcionários:9.268,23\nTerceiros 5,80%:2.687,78\nRAT Emp:926,82",
    );
  doc.end();
  const r = await extract(await done, "cpp", "lucro_real");
  assert.equal(r.month, 4);
  assert.equal(r.year, 2026);
  assert.equal(r.document_type, "cpp");
  assert.equal(r.fields[0].value, "12882.83");
  assert.match(r.period_evidence![0].text, /01\/04\/2026/);
});
