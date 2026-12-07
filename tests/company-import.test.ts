import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {
  parseCompanyWorkbook,
  previewCompanies,
  preparedCompanies,
  importOptionsSchema,
  importRowSchema,
} from "../server/company-import.js";
const opts = importOptionsSchema.parse({});
const row = (overrides: Record<string, unknown> = {}) =>
  importRowSchema.parse({
    row_id: "r1",
    source: "teste.xlsx",
    sheet: "Planilha1",
    row_number: 1,
    internal_code: "001",
    legal_name: "Empresa de teste",
    cnpj: "11222333000181",
    regime: "Lucro Real",
    ...overrides,
  });

test("Catálogo público: quatro exemplos fictícios, regimes, CNPJs válidos e origem", async () => {
  const p = await preparedCompanies();
  const result = previewCompanies(p.rows, [], [], opts);
  assert.equal(p.rows.length, 4);
  assert.equal(result.summary.new, 4);
  assert.equal(result.summary.invalid, 0);
  assert.deepEqual(result.summary.by_regime, {
    lucro_real: 2,
    lucro_presumido: 1,
    simples_nacional: 1,
  });
  assert.equal(new Set(p.rows.map((r) => r.internal_code)).size, 4);
  assert.equal(new Set(p.rows.map((r) => r.cnpj)).size, 4);
  assert.ok(
    p.rows.every(
      (r) => r.row_number >= 2 && r.source_note.includes("fictícios"),
    ),
  );
  assert.ok(
    result.rows.every(
      (r) =>
        r.proposed.ipi_review_required &&
        !r.proposed.has_ipi &&
        !r.proposed.responsible_user_id &&
        !r.proposed.supervisor_user_id,
    ),
  );
});
test("Excel sem cabeçalho inclui primeira linha e preserva código e CNPJ textual", async () => {
  const b = new ExcelJS.Workbook(),
    s = b.addWorksheet("Empresas");
  s.addRow(["001", "Primeira empresa", "11.222.333/0001-81", "Lucro Real"]);
  s.addRow(["002", "Segunda empresa", "01.002.003/0001-27", "Lucro Presumido"]);
  const rows = await parseCompanyWorkbook(
    Buffer.from(await b.xlsx.writeBuffer()),
    "sem-cabecalho.xlsx",
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].internal_code, "001");
  assert.equal(rows[0].row_number, 1);
  assert.equal(rows[1].cnpj, "01.002.003/0001-27");
  assert.equal(previewCompanies(rows, [], [], opts).summary.invalid, 0);
});
test("Excel com cabeçalhos e múltiplas abas: zeros à esquerda, IPI explícito e fórmulas bloqueadas", async () => {
  const b = new ExcelJS.Workbook(),
    s = b.addWorksheet("Real");
  s.addRow([
    "Razão social",
    "CNPJ",
    "Código interno",
    "Regime tributário",
    "IPI",
  ]);
  s.addRow(["Posto", 1002003000127, "007", "Lucro Real", "A confirmar"]);
  const t = b.addWorksheet("Outra");
  t.addRow(["Código", "Razão social", "CNPJ", "Regime", "IPI"]);
  t.addRow([
    "002",
    { formula: '"Empresa"', result: "Empresa" },
    "11222333000181",
    "Simples Nacional",
    "Sim",
  ]);
  const rows = await parseCompanyWorkbook(
    Buffer.from(await b.xlsx.writeBuffer()),
    "com-cabecalho.xlsx",
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].cnpj, "01002003000127");
  assert.match(rows[0].source_note, /zeros/);
  assert.equal(rows[0].has_ipi, null);
  assert.equal(rows[1].has_ipi, true);
  const result = previewCompanies(rows, [], [], opts);
  assert.equal(result.summary.new, 1);
  assert.equal(result.summary.invalid, 1);
  assert.match(result.rows[1].errors.join(), /fórmula/);
  await assert.rejects(
    parseCompanyWorkbook(Buffer.from("inválido"), "quebrado.xlsx"),
    /xlsx válido/,
  );
});
test("Prévia bloqueia duplicados, CNPJ inválido, conflito de código e responsável ambíguo", () => {
  let p = previewCompanies([row(), row({ row_id: "r2" })], [], [], opts);
  assert.equal(p.summary.invalid, 2);
  assert.match(p.rows[0].errors.join(), /repetido/);
  p = previewCompanies(
    [row({ cnpj: "010020030000127", regime: "sem regime" })],
    [],
    [],
    opts,
  );
  assert.match(p.rows[0].errors.join(), /CNPJ inválido/);
  assert.match(p.rows[0].errors.join(), /Regime/);
  p = previewCompanies(
    [row()],
    [{ internal_code: "001", cnpj: "01002003000127" }],
    [],
    opts,
  );
  assert.match(p.rows[0].errors.join(), /outro CNPJ/);
  p = previewCompanies(
    [row({ responsible: "João" })],
    [],
    [
      {
        id: "a",
        full_name: "João",
        email: "a@invalid.test",
        is_active: true,
        role: "colaborador",
      },
      {
        id: "b",
        full_name: "João",
        email: "b@invalid.test",
        is_active: true,
        role: "administrador",
      },
    ],
    opts,
  );
  assert.match(p.rows[0].errors.join(), /ambíguo/);
  assert.throws(
    () => previewCompanies([row(), row()], [], [], opts),
    /Identificador/,
  );
});
test("IPI só assume sim/não quando informado; existentes são reconhecidas por CNPJ", () => {
  assert.equal(
    previewCompanies(
      [row()],
      [],
      [],
      importOptionsSchema.parse({ ipi_default: "no" }),
    ).rows[0].proposed.ipi_review_required,
    false,
  );
  assert.equal(
    previewCompanies(
      [row()],
      [],
      [],
      importOptionsSchema.parse({ ipi_default: "yes" }),
    ).rows[0].proposed.has_ipi,
    true,
  );
  const p = previewCompanies(
    [row({ has_ipi: false })],
    [],
    [],
    importOptionsSchema.parse({ ipi_default: "yes" }),
  );
  assert.equal(p.rows[0].proposed.has_ipi, false);
  const existing = {
    id: "a",
    version: 3,
    cnpj: "11222333000181",
    internal_code: "ANTIGO",
    legal_name: "Nome antigo",
    default_tax_regime: "lucro_presumido",
  };
  const result = previewCompanies([row()], [existing], [], opts);
  assert.equal(result.summary.existing, 1);
  assert.equal(result.rows[0].existing?.version, 3);
  assert.deepEqual(result.rows[0].changed, [
    "internal_code",
    "legal_name",
    "default_tax_regime",
  ]);
});
