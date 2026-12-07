import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { annualPdf } from "../server/pdf.js";
const values = {
  vendas_mercadorias: "100000.00",
  vendas_servicos: "5000.00",
  debito_icms: "9000.00",
  debito_ipi: "4000.00",
  debito_pis: "1500.00",
  debito_cofins: "3500.00",
  debito_iss: "2000.00",
  compras: "40000.00",
  despesas: "15000.00",
  folga_caixa: "2500.00",
  icms: "9000.00",
  ipi: "4000.00",
  pis: "1500.00",
  cofins: "3500.00",
  iss: "2000.00",
  irpj: "1000.00",
  csll: "800.00",
  cpp: "4200.00",
};
test("PDF Real/Presumido: mensal em uma página e anual em duas, com quadro, tributos, gráfico e despesas ao lado da folga", async () => {
  for (const regime of ["lucro_real", "lucro_presumido"]) {
    const company = {
      legal_name: "EMPRESA FICTICIA PARA CONFERENCIA",
      cnpj: "11222333000181",
      internal_code: "TEST",
      default_tax_regime: regime,
    };
    const rows = Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      status: "conferida",
      tax_regime: regime,
      values,
    }));
    for (const month of [0, 8]) {
      const pdf = await annualPdf(company, 2026, rows, month);
      assert.equal(
        (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length,
        month ? 1 : 2,
      );
      const result = spawnSync("pdftotext", ["-layout", "-", "-"], {
        input: pdf,
        encoding: "utf8",
      });
      assert.equal(result.status, 0);
      const text = result.stdout;
      for (const term of [
        "Análise em Gráfico",
        "CNPJ",
        "CPP",
        "Carga total",
        "Despesas",
        "30.000,00",
        "27.500,00",
      ])
        assert.ok(text.includes(term), term);
      assert.match(text, /Folga de caixa\s+Despesas\s+Resultado final/);
      assert.doesNotMatch(text, /NaN|Infinity|undefined/);
      if (!month)
        for (const m of [
          "01",
          "02",
          "03",
          "04",
          "05",
          "06",
          "07",
          "08",
          "09",
          "10",
          "11",
          "12",
        ])
          assert.ok(text.includes(m));
    }
  }
});
