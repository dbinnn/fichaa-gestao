import { test } from "node:test";
import assert from "node:assert/strict";
import {
  automaticIssues,
  archivedValueIssues,
} from "../server/automatic-validation.js";
import {
  documentFields,
  fieldsFor,
  requiredTypes,
  groups,
} from "../shared/domain.js";

function fixture(regime = "simples_nacional", ipi = false) {
  const c = { tax_regime: regime, ipi_applicable: ipi };
  const docs = requiredTypes(ipi, regime).map((type) => ({
    document_type: type,
    current_version_id: "version-" + type,
    status: "aguardando_conferencia",
    job_status: "done",
    raw_extracted_data: {
      reader: "local-checked-v4",
      warnings: [],
      fields: documentFields(type, regime).map((key) => ({
        key,
        value: "0.00",
        evidence: "Valor fictício integral",
        page: 1,
      })),
    },
  }));
  const values = [...new Set([...fieldsFor(regime), "folga_caixa"])].map(
    (key) => {
      const doc = docs.find((d) =>
        documentFields(d.document_type, regime).includes(key),
      );
      return {
        field_key: key,
        confirmed_value: "0.00",
        confirmed_at: doc ? null : "2026-08-01T12:00:00Z",
        has_suggestion: false,
        source_document_version_id: doc?.current_version_id,
        carry_forward: null as any,
      };
    },
  );
  return { c, docs, values };
}
test("Automático: dados completos dos três regimes, IPI ativo/inativo e zeros explícitos são elegíveis", () => {
  for (const regime of ["simples_nacional", "lucro_real", "lucro_presumido"])
    for (const ipi of [true, false]) {
      const f = fixture(regime, ipi);
      assert.deepEqual(automaticIssues(f.c, f.docs, f.values), [], regime);
    }
});
test("Validação isolada: exige que o planejamento resolva os complementos antes de confirmar valores", () => {
  const f = fixture();
  const expense = f.values.find((v) => v.field_key === "despesas")!;
  expense.confirmed_value = null as any;
  assert.match(
    automaticIssues(f.c, f.docs, f.values).join(";"),
    /Valor ausente: Despesas/,
  );
  expense.confirmed_value = "0.00";
  expense.confirmed_at = null;
  assert.match(
    automaticIssues(f.c, f.docs, f.values).join(";"),
    /Origem ainda não confirmada: Despesas/,
  );
  expense.carry_forward = { source_confirmed_at: "2026-07-01T12:00:00Z" };
  assert.deepEqual(automaticIssues(f.c, f.docs, f.values), []);
});
test("Automático: Simples sem ICMS exige dispensa explícita e Compras conferida ou copiada", () => {
  const f = fixture();
  f.docs[0].current_version_id = null as any;
  assert.match(
    automaticIssues(f.c, f.docs, f.values).join(";"),
    /PDF obrigatório ausente: ICMS/,
  );
  f.docs[0].status = "nao_se_aplica";
  const purchase = f.values.find((v) => v.field_key === "compras")!;
  assert.match(
    automaticIssues(f.c, f.docs, f.values).join(";"),
    /Origem ainda não confirmada: Compras/,
  );
  purchase.carry_forward = { source_confirmed_at: "2026-07-01T12:00:00Z" };
  assert.deepEqual(automaticIssues(f.c, f.docs, f.values), []);
});
test("Automático: leitura parcial, evidência ausente, IA isolada, fila, erro e divergência bloqueiam confirmação", () => {
  for (const mutate of [
    (d: any) => {
      d.raw_extracted_data.fields[0].value = null;
    },
    (d: any) => {
      d.raw_extracted_data.fields[0].evidence = "";
    },
    (d: any) => {
      d.raw_extracted_data.reader = "openai";
    },
    (d: any) => {
      d.job_status = "running";
    },
    (d: any) => {
      d.job_status = "error";
    },
    (d: any) => {
      d.raw_extracted_data.validation_issues = ["CNPJ divergente"];
    },
    (d: any) => {
      d.raw_extracted_data.warnings = [
        "Uma leitura de OCR divergiu; valor preservado para conferência.",
      ];
    },
    (d: any) => {
      d.raw_extracted_data.warnings = ["Leituras não concordam"];
    },
  ]) {
    const f = fixture();
    mutate(f.docs[1]);
    assert.ok(automaticIssues(f.c, f.docs, f.values).length);
  }
});
test("Automático: sugestões, versão antiga e valor diferente do PDF ficam para revisão", () => {
  for (const mutate of [
    (v: any) => {
      v.has_suggestion = true;
    },
    (v: any) => {
      v.source_document_version_id = "versao-antiga";
    },
    (v: any) => {
      v.confirmed_value = "1.00";
    },
  ]) {
    const f = fixture();
    mutate(f.values[0]);
    assert.ok(automaticIssues(f.c, f.docs, f.values).length);
  }
});
test("Automático: correção manual já conferida prevalece; crédito negativo e números inválidos não são elegíveis", () => {
  const f = fixture("lucro_real");
  f.values[0].confirmed_at = "2026-08-01T12:00:00Z";
  f.values[0].confirmed_value = "100.00";
  assert.deepEqual(automaticIssues(f.c, f.docs, f.values), []);
  f.values.find((v) => v.field_key === "credito_icms")!.confirmed_value =
    "-1.00";
  assert.match(
    automaticIssues(f.c, f.docs, f.values).join(";"),
    /Crédito negativo/,
  );
  f.docs[0].raw_extracted_data.fields[0].value = "não identificado";
  assert.doesNotThrow(() => automaticIssues(f.c, f.docs, f.values));
});
test("Arquivo final: todos os valores necessários devem estar confirmados, inclusive folga; IPI não aplicável é dispensado", () => {
  const f = fixture("lucro_real");
  for (const v of f.values) v.confirmed_at = "2026-08-01T12:00:00Z";
  for (const v of f.values.filter((v) => groups.ipi.includes(v.field_key)))
    v.confirmed_at = null;
  assert.deepEqual(archivedValueIssues(f.c, f.values), []);
  f.values.find((v) => v.field_key === "folga_caixa")!.confirmed_at = null;
  assert.deepEqual(archivedValueIssues(f.c, f.values), [
    "Valor não confirmado: Folga de caixa",
  ]);
});
