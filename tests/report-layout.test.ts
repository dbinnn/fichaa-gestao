import { test } from "node:test";
import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import {
  reportHeader,
  monthlyChartRows,
  chartGeometry,
  monthlyChartSvg,
  chartSeries,
} from "../shared/report-layout.js";
import { annualXlsx } from "../server/exports.js";
const company = {
  legal_name: "Empresa correta & Filhos",
  internal_code: "00825",
  cnpj: "90001001000143",
  margin_reference: "21.00",
};
const values = {
  vendas_mercadorias: "1000.00",
  vendas_servicos: "200.00",
  debito_icms: "50.00",
  debito_ipi: "0.00",
  debito_pis: "10.00",
  debito_cofins: "20.00",
  debito_iss: "5.00",
  compras: "300.00",
  despesas: "100.00",
  icms: "999.00",
  cpp: "800.00",
};
const rows = [
  {
    month: 8,
    status: "conferida",
    collaborator_name: "Ana Fiscal",
    collaborator_id: "ana",
    values,
  },
  {
    month: 9,
    status: "em_preenchimento",
    collaborator_name: "Bruna Fiscal",
    collaborator_id: "bruna",
    values: { ...values, vendas_mercadorias: "2000.00" },
  },
];
test("Cabeçalho usa código/CNPJ/nome reais, colaborador da competência e período selecionado", () => {
  const h = reportHeader(company, 2026, rows, 8);
  assert.equal(h.code, "00825");
  assert.equal(h.cnpj, "90.001.001/0001-43");
  assert.equal(h.name, company.legal_name);
  assert.equal(h.collaborator, "Ana Fiscal");
  assert.equal(h.period, "AGOSTO/2026");
  assert.equal(h.margin, "21,00%");
  assert.equal(
    reportHeader(company, 2026, rows).collaborator,
    "DIVERSOS COLABORADORES",
  );
  assert.equal(reportHeader(company, 2026, rows).period, "ANO COMPLETO/2026");
  assert.equal(
    reportHeader({ ...company, margin_reference: null }, 2026, [], 4).margin,
    "—",
  );
  assert.equal(
    reportHeader(company, 2026, rows, 4).collaborator,
    "NÃO INFORMADO",
  );
});
test("Gráfico usa as cinco categorias do quadro gerencial, com Impostos pelos débitos e meses sem lançamento distintos de zero", () => {
  const data = monthlyChartRows(rows);
  assert.equal(data.length, 12);
  assert.equal(data[0].exists, false);
  assert.ok(Object.values(data[0].values).every((v) => v === null));
  assert.deepEqual(data[7].values, {
    vendas: "1000.00",
    servicos: "200.00",
    impostos: "85.00",
    compras: "300.00",
    despesas: "100.00",
  });
  assert.equal(data[7].incomplete, false);
  const unknown = monthlyChartRows([
    {
      month: 8,
      values: { ...values, debito_pis: null, vendas_servicos: "0.00" },
    },
  ])[7];
  assert.equal(unknown.values.impostos, null);
  assert.equal(unknown.values.servicos, "0.00");
  assert.equal(unknown.incomplete, true);
});
test("Gráfico empilhado suporta valores negativos e vazios, com geometria finita e descrição acessível", () => {
  for (const data of [
    [],
    rows,
    [{ month: 1, values: { ...values, despesas: "-500.00" } }],
  ]) {
    const g = chartGeometry(data);
    assert.equal(g.bars.length, 12);
    for (const bar of g.bars)
      for (const s of bar.segments) {
        assert.ok(
          Number.isFinite(s.x) &&
            Number.isFinite(s.y) &&
            Number.isFinite(s.height),
        );
        assert.ok(s.height >= 0);
      }
    const svg = monthlyChartSvg(data);
    assert.match(svg, /role="img"/);
    assert.doesNotMatch(svg, /NaN|Infinity|undefined/);
    for (const s of chartSeries)
      assert.ok(svg.includes("#" + s.color) && svg.includes(s.label));
  }
  assert.match(monthlyChartSvg([]), /Sem lançamento/);
  const g = chartGeometry([
    { month: 1, values: { ...values, despesas: "-500.00" } },
  ]);
  const negative = g.bars[0].segments.find((s) => s.key === "despesas")!;
  assert.equal(negative.y, g.zero);
  assert.ok(negative.height > 0);
});
test("Excel inclui cabeçalho dinâmico e gráfico nativo com cinco séries vinculadas aos valores anuais, inclusive na exportação mensal", async () => {
  for (const month of [0, 8]) {
    const bytes = await annualXlsx(company, 2026, rows, month),
      book = new ExcelJS.Workbook();
    await book.xlsx.load(bytes);
    const table = book.getWorksheet("Tributos e percentuais")!,
      graph = book.getWorksheet("Análise em gráfico")!;
    assert.equal(table.getCell("D9").value, "00825");
    assert.equal(table.getCell("D9").numFmt, "@");
    assert.equal(graph.getCell("D9").value, "00825");
    assert.equal(graph.getCell("D9").numFmt, "@");
    assert.equal(table.getCell("D10").value, "90.001.001/0001-43");
    assert.equal(table.getCell("D11").value, company.legal_name);
    assert.equal(
      table.getCell("H10").value,
      month ? "Ana Fiscal" : "DIVERSOS COLABORADORES",
    );
    assert.equal(
      table.getCell("D12").value,
      month ? "AGOSTO/2026" : "ANO COMPLETO/2026",
    );
    assert.equal(graph.getCell("B37").value, null);
    assert.equal(graph.getCell("B44").value, 1000);
    assert.equal(graph.getCell("D44").value, 85);
    assert.equal(graph.getCell("B45").value, 2000);
    const zip = await JSZip.loadAsync(bytes),
      xml = await zip.file("xl/charts/chart1.xml")!.async("string");
    assert.equal((xml.match(/<c:ser>/g) || []).length, 5);
    assert.match(xml, /<c:grouping val="stacked"/);
    assert.match(xml, /\$B\$37:\$B\$48/);
    for (const s of chartSeries) assert.ok(xml.includes(s.color));
    assert.ok(!xml.includes("undefined") && !xml.includes("NaN"));
    const d = await zip.file("xl/drawings/drawing2.xml")!.async("string");
    assert.match(d, /rIdChart080/);
  }
});
