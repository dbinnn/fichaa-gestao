import { test } from "node:test";
import assert from "node:assert/strict";
import { readingState, verifySavedValues } from "../src/review-flow.js";
import { carryFields, previousPeriod } from "../shared/carry-forward.js";
test("Cópia mensal: campos de cada regime, IPI opcional e virada do ano", () => {
  assert.deepEqual(previousPeriod(2027, 1), { year: 2026, month: 12 });
  assert.deepEqual(carryFields("simples_nacional"), [
    "compras",
    "despesas",
    "folga_caixa",
  ]);
  for (const regime of ["lucro_real", "lucro_presumido"]) {
    assert.equal(carryFields(regime).length, 11);
    assert.equal(carryFields(regime, false).includes("credito_ipi"), false);
    assert.equal(carryFields(regime).includes("cpp"), false);
  }
});
test("Leitura para conferência: só libera quando os PDFs atuais terminaram; dispensa de ICMS, divergência e falha", () => {
  const detail = {
    competency: { tax_regime: "simples_nacional", ipi_applicable: false },
    documents: [
      {
        document_type: "icms",
        status: "nao_se_aplica",
        current_version_id: null,
      },
      {
        document_type: "das",
        status: "processando",
        current_version_id: "v",
        job: { status: "running" },
      },
    ],
  };
  assert.equal(readingState(detail), "waiting");
  detail.documents[1].status = "aguardando_conferencia";
  detail.documents[1].job!.status = "done";
  assert.equal(readingState(detail), "ready");
  for (const state of ["divergencia", "erro", "pendente", "enviado"]) {
    detail.documents[1].status = state;
    assert.equal(readingState(detail), "issues");
  }
  detail.documents[1].status = "aguardando_conferencia";
  detail.documents[1].job!.status = "cancelled";
  assert.equal(readingState(detail), "issues");
});
test("Salvar: confirma persistência e a linha correta da ficha; não aceita sucesso com ficha vazia, mês errado ou valores diferentes", async () => {
  const c = {
    id: "cid",
    company_id: "co",
    year: 2026,
    month: 7,
    ipi_applicable: false,
  };
  const expected = [
    { key: "despesas", value: "0.00" },
    { key: "vendas_servicos", value: null },
  ];
  const detail = {
    competency: c,
    values: [
      { field_key: "despesas", confirmed_value: "0.00", confirmed_at: "now" },
      {
        field_key: "vendas_servicos",
        confirmed_value: null,
        confirmed_at: null,
      },
    ],
  };
  let annual: any = {
    months: [
      { id: c.id, month: 7, values: { despesas: 0, vendas_servicos: null } },
    ],
  };
  const api = async (route: string, options?: RequestInit) => {
    assert.equal(options?.cache, "no-store");
    return route === "/competencies/cid"
      ? structuredClone(detail)
      : structuredClone(annual);
  };
  await verifySavedValues(api, c, expected);
  for (const invalid of [
    { months: [] },
    { months: [{ id: "other", month: 7, values: { despesas: 0 } }] },
    { months: [{ id: c.id, month: 8, values: { despesas: 0 } }] },
    { months: [{ id: c.id, month: 7, values: { despesas: null } }] },
    { months: [{ id: c.id, month: 7, values: { despesas: 5 } }] },
  ]) {
    annual = invalid;
    await assert.rejects(verifySavedValues(api, c, expected), /ficha/);
  }
});
