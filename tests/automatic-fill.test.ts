import { test } from "node:test";
import assert from "node:assert/strict";
import { planAutomaticFill } from "../server/automatic-fill.js";
import { automaticIssues } from "../server/automatic-validation.js";
import { carryFields, automaticSupplement } from "../shared/carry-forward.js";
import {
  documentFields,
  fieldsFor,
  requiredTypes,
  groups,
} from "../shared/domain.js";
import { preserveValue } from "../shared/workflow.js";
function fixture(regime = "lucro_real", month = 8) {
  const c = {
    id: "month",
    company_id: "company",
    year: 2026,
    month,
    tax_regime: regime,
    ipi_applicable: false,
  };
  const missing = carryFields(regime, false);
  const docs = requiredTypes(false, regime).map((type) => ({
    document_type: type,
    current_version_id: "version-" + type,
    status: "aguardando_conferencia",
    job_status: "done",
    raw_extracted_data: {
      reader: "local-checked-v4",
      warnings: [],
      fields: documentFields(type, regime).map((key) => ({
        key,
        value: missing.includes(key) ? null : "100.00",
        evidence: "Valor fictício",
      })),
    },
  }));
  const values = [...new Set([...fieldsFor(regime), "folga_caixa"])].map(
    (key) => ({
      field_key: key,
      confirmed_value: missing.includes(key)
        ? null
        : groups.ipi.includes(key)
          ? "0.00"
          : "100.00",
      source_document_version_id: docs.find((d) =>
        documentFields(d.document_type, regime).includes(key),
      )?.current_version_id,
      confirmed_at: groups.ipi.includes(key) ? "2026-08-01T00:00:00Z" : null,
      has_suggestion: false,
    }),
  );
  return { c, docs, values };
}
const db = (rows: any[] = []) =>
  ({
    query: async (sql: string) => {
      assert.ok(sql.startsWith("select"));
      return { rows };
    },
  }) as any;
test("Complementos: primeiro mês de Real/Presumido salva com zeros, inclusive serviços ausentes no PIS/COFINS, sem alterar a leitura original", async () => {
  for (const regime of ["lucro_real", "lucro_presumido"]) {
    const f = fixture(regime),
      before = structuredClone(f);
    const plan = await planAutomaticFill(db(), "actor", f.c, f.docs, f.values);
    assert.equal(plan.summary.zero.length, carryFields(regime, false).length);
    assert.ok(
      plan.fills.every(
        (f) =>
          f.confirmed_value === "0.00" &&
          f.automatic_fill.kind === "zero" &&
          f.extracted_value == null,
      ),
    );
    assert.deepEqual(automaticIssues(f.c, f.docs, plan.values), []);
    assert.deepEqual(
      f,
      before,
      "Planejamento não grava nem disfarça zero como extração",
    );
  }
});
test("Complementos: valores salvos e zeros do mês anterior são copiados campo a campo; faltantes recebem zero", async () => {
  const f = fixture();
  const previous = [
    {
      id: "previous",
      field_key: "despesas",
      confirmed_value: "725.12",
      confirmed_at: null,
      updated_at: "2026-07-20T00:00:00Z",
    },
    {
      id: "previous",
      field_key: "vendas_servicos",
      confirmed_value: "0.00",
      confirmed_at: "2026-07-20T00:00:00Z",
      updated_at: "2026-07-20T00:00:00Z",
    },
  ];
  const plan = await planAutomaticFill(
    db(previous),
    "actor",
    f.c,
    f.docs,
    f.values,
  );
  assert.deepEqual(plan.summary.copied, ["vendas_servicos", "despesas"]);
  assert.equal(
    plan.values.find((f) => f.field_key === "despesas")!.confirmed_value,
    "725.12",
  );
  assert.equal(
    plan.values.find((f) => f.field_key === "vendas_servicos")!.automatic_fill
      .kind,
    "previous_month",
  );
  assert.equal(
    plan.values.find((f) => f.field_key === "folga_caixa")!.automatic_fill.kind,
    "zero",
  );
  assert.deepEqual(automaticIssues(f.c, f.docs, plan.values), []);
});
test("Complementos: PDF atual e valores atuais explícitos têm prioridade sobre cópia/zero", async () => {
  const f = fixture();
  const manual = f.values.find((v) => v.field_key === "despesas")!;
  Object.assign(manual, {
    confirmed_value: "0.00",
    confirmed_at: "2026-08-01T00:00:00Z",
    is_manual_override: true,
  });
  const field = f.docs
    .find((d) => d.document_type === "pis_cofins")!
    .raw_extracted_data.fields.find((f) => f.key === "vendas_servicos")!;
  field.value = "319.25";
  const plan = await planAutomaticFill(
    db([
      {
        id: "previous",
        field_key: "vendas_servicos",
        confirmed_value: "200.00",
      },
      { id: "previous", field_key: "despesas", confirmed_value: "999.00" },
    ]),
    "actor",
    f.c,
    f.docs,
    f.values,
  );
  const services = plan.values.find((f) => f.field_key === "vendas_servicos")!;
  assert.equal(services.confirmed_value, "319.25");
  assert.equal(services.automatic_fill, null);
  assert.equal(services.source_document_version_id, "version-pis_cofins");
  assert.equal(
    plan.values.find((f) => f.field_key === "despesas")!.confirmed_value,
    "0.00",
  );
  assert.ok(!plan.summary.zero.includes("despesas"));
  assert.deepEqual(automaticIssues(f.c, f.docs, plan.values), []);
});
test("Complementos: Simples sem ICMS usa Compras, Despesas e Folga com zero ou cópia", async () => {
  const f = fixture("simples_nacional");
  Object.assign(f.docs[0], {
    status: "nao_se_aplica",
    current_version_id: null,
  });
  const plan = await planAutomaticFill(db(), "actor", f.c, f.docs, f.values);
  assert.deepEqual(plan.summary.zero, ["compras", "despesas", "folga_caixa"]);
  assert.deepEqual(automaticIssues(f.c, f.docs, plan.values), []);
});
test("Complementos: consulta ano anterior na virada e não procura outro mês/empresa como alternativa", async () => {
  const f = fixture("lucro_real", 1);
  const database = {
    query: async (sql: string, params: any[]) => {
      assert.deepEqual(params.slice(0, 4), ["company", 2025, 12, "lucro_real"]);
      assert.match(sql, /deleted_at is null/);
      return { rows: [] };
    },
  } as any;
  assert.ok(
    (await planAutomaticFill(database, "actor", f.c, f.docs, f.values)).summary
      .zero.length,
  );
});
test("Complementos: ausência de CPP, mercadorias ou valores principais continua como falha de leitura, sem usar zero", async () => {
  for (const [type, key] of [
    ["cpp", "cpp"],
    ["pis_cofins", "vendas_mercadorias"],
    ["icms", "compras"],
  ]) {
    const f = fixture();
    f.docs
      .find((d) => d.document_type === type)!
      .raw_extracted_data.fields.find((f) => f.key === key)!.value = null;
    const plan = await planAutomaticFill(db(), "actor", f.c, f.docs, f.values);
    assert.ok(!plan.summary.zero.includes(key));
    assert.match(
      automaticIssues(f.c, f.docs, plan.values).join(";"),
      /extração incompleta/,
    );
  }
});
test("Complementos: aviso de serviço não identificado é coberto pelo zero; leituras conflitantes e sugestões não são", async () => {
  const f = fixture(),
    doc = f.docs.find((d) => d.document_type === "pis_cofins")!;
  doc.raw_extracted_data.warnings = [
    "Receita de serviços: o número não foi confirmado pelas leituras disponíveis. Confira e informe manualmente.",
  ] as never[];
  const plan = await planAutomaticFill(db(), "actor", f.c, f.docs, f.values);
  assert.deepEqual(automaticIssues(f.c, f.docs, plan.values), []);
  doc.raw_extracted_data.warnings.push("Leituras divergentes" as never);
  assert.match(
    automaticIssues(f.c, f.docs, plan.values).join(";"),
    /conflitantes/,
  );
  const pending = fixture();
  Object.assign(
    pending.values.find((f) => f.field_key === "despesas")!,
    { has_suggestion: true },
  );
  const next = await planAutomaticFill(
    db(),
    "actor",
    pending.c,
    pending.docs,
    pending.values,
  );
  assert.ok(!next.fills.some((f) => f.field_key === "despesas"));
});
test("Complementos: releitura substitui default automático; alteração manual volta a ser preservada", () => {
  const field = {
    automatic_fill: { kind: "zero" },
    confirmation_method: "automatic",
    confirmed_at: "2026-08-01T00:00:00Z",
    updated_at: "2026-08-01T00:00:00Z",
    is_manual_override: false,
  };
  assert.ok(automaticSupplement(field));
  assert.equal(preserveValue(field, field.updated_at), false);
  field.confirmation_method = "manual";
  assert.equal(automaticSupplement(field), false);
  assert.equal(preserveValue(field, field.updated_at), true);
});

test("Complementos: valor manual já salvo sem carimbo de conferência é preservado e aceito automaticamente", async () => {
  const f = fixture();
  Object.assign(
    f.values.find((v) => v.field_key === "despesas")!,
    { confirmed_value: "84.25", source_type: "manual", confirmed_at: null },
  );
  const plan = await planAutomaticFill(db(), "actor", f.c, f.docs, f.values);
  assert.equal(
    plan.values.find((v) => v.field_key === "despesas")!.confirmed_value,
    "84.25",
  );
  assert.ok(!plan.summary.zero.includes("despesas"));
  assert.deepEqual(automaticIssues(f.c, f.docs, plan.values), []);
});
