import { test } from "node:test";
import assert from "node:assert/strict";
import { parseLocal } from "../server/local-parser.js";
import { normalize } from "../server/extract.js";

const header = "CNPJ: 11222333000181\nPeriodo: 01/09/2026 a 30/09/2026\n";
const parse = (text: string, type: string, regime = "lucro_presumido") =>
  normalize(
    parseLocal([{ text: header + text, page: 2, ocr: false }], type),
    type,
    regime,
  );
const value = (r: ReturnType<typeof parse>, key: string) =>
  r.fields.find((f) => f.key === key)?.value;
test("CPP: lê primeira coluna, inclui RAT, exclui segurados e não soma FGTS", () => {
  const r = parse(
    "Resumo Geral\nDCTFWeb          FGTS Digital\nEmpregados/Avulsos:   4.263,97\nEmpresa Empregados/Avulso:   10.156,40    FGTS Mensal:   4.245,03\nRAT Emp:   1.015,64\nTerceiros:   2.945,35\nINFORMAÇÕES AUXILIARES",
    "cpp",
  );
  assert.equal(value(r, "cpp"), "14117.39");
  assert.equal(r.month, 9);
  assert.equal(r.cnpj, "11222333000181");
});
test("CPP ausente, repetida ou arquivo diferente nunca vira zero", () => {
  for (const body of [
    "Resumo Geral\nDCTFWeb\nEmpresa Empregados/Avulso: 10.156,40",
    "Resumo da Folha\nINSS Folha 4.159,30",
    "Resumo Geral\nDCTFWeb\nEmpresa Empregados/Avulso: 10.156,40\nTerceiros: 2.945,35\nTerceiros: 2.945,35",
  ])
    assert.equal(value(parse(body, "cpp"), "cpp"), null);
});
test("CPP no Resumo Geral/GPS: reconhece Empresa Funcionários e Terceiros com alíquota", () => {
  const r = parse(
    "Resumo Geral\n* G P S           FGTS           DARF PIS\nEmpregados: 3.683,43\nEmpresa Funcionários:   9.268,23    FGTS Mensal: 3.347,53\nRAT Emp: 926,82\nEmpresa Sócios: 0,00\nTerceiros Carreteiro: 0,00\nResíduo Terceiros: 0,00\nTerceiros 5,80 %:   2.687,78    Contrib. Social s/ FGTS: 0,00\nTotal Líquido: 16.566,26\nINFORMAÇÕES AUXILIARES",
    "cpp",
  );
  assert.equal(r.document_type, "cpp");
  assert.equal(value(r, "cpp"), "12882.83");
  assert.match(r.fields[0].evidence, /Empresa Funcionários/);
  assert.match(r.fields[0].evidence, /Terceiros 5,80/);
  assert.ok(r.warnings.some((w) => w.includes("Quadro GPS")));
});
test("CPP/GPS: componente ausente ou repetido permanece pendente; total da guia não substitui CPP", () => {
  for (const body of [
    "Resumo Geral\nGPS\nEmpresa Funcionários: 9.268,23\nTotal Líquido: 16.566,26",
    "Resumo Geral\nGPS\nEmpresa Funcionários: 9.268,23\nTerceiros Carreteiro: 2.687,78\nResíduo Terceiros: 10,00",
    "Resumo Geral\nGPS\nEmpresa Funcionários: 9.268,23\nTerceiros 5,80%: 2.687,78\nTerceiros 5,80%: 2.687,78",
  ])
    assert.equal(value(parse(body, "cpp"), "cpp"), null);
});
test("CPP/DCTFWeb: aceita espaço no título sem misturar colunas", () => {
  const r = parse(
    "Resumo Geral\nDCTF Web        FGTS Digital\nEmpresa Empregados/Avulso:   10.156,40    FGTS Mensal: 4.245,03\nTerceiros: 2.945,35\nRAT Emp (RAT x FAP = 2,0000%): 1.015,64\nINFORMAÇÕES AUXILIARES",
    "cpp",
  );
  assert.equal(r.document_type, "cpp");
  assert.equal(value(r, "cpp"), "14117.39");
});
test("Vendas vêm de Receitas IRPJ e não da base PIS; débito vazio não vira zero", () => {
  const r = parse(
    "Planilha de Lucro Presumido/Real\nReceitas - IRPJ\nVendas 707.680,91\nBases para Calculo - IRPJ\nIRPJ a Recolher 20.486,86\nReceitas - PIS\nVendas 678.222,79\nImposto Bruto - PIS\nSobre CST: 01 1,65% 4.063,77\nSobre CST: 02 0,65%\nSobre CST: 50 1,65% -3.178,13\nSub Total do Imposto Nao Cumulativo - PIS 885,64\nPIS Saldo Credor/Devedor 904,56",
    "pis_cofins",
  );
  assert.equal(value(r, "vendas_mercadorias"), "707680.91");
  assert.equal(value(r, "vendas_servicos"), null);
  assert.equal(value(r, "debito_pis"), null);
  assert.equal(value(r, "credito_pis"), "3178.13");
  assert.equal(value(r, "pis"), "904.56");
});
test("ICMS: crédito positivo, saldo credor negativo e CFOP ausente desconhecido", () => {
  const r = parse(
    "Registro de Apuração do ICMS\n1101 13.263,85 8.385,99\n004 - Total Débito do Imposto 64.812,72\n010 - Total Crédito do imposto -70.000,00\n012 - Total -5.187,28",
    "icms",
  );
  assert.equal(value(r, "credito_icms"), "70000.00");
  assert.equal(value(r, "icms"), "-5187.28");
  assert.equal(value(r, "compras"), null);
});
test("CNPJ ou competência conflitante permanece desconhecido", () => {
  const r = parse(
    "CNPJ: 90001001000143\nPeriodo: 01/10/2026\nResumo Geral\nDCTFWeb",
    "cpp",
  );
  assert.equal(r.cnpj, null);
  assert.equal(r.month, null);
});

test("IPI explícito e layouts desconhecidos: sem inferir apuração", () => {
  const r = parse(
    "Registro de Apuração do IPI\nTotal Débitos do Imposto 1.000,00\nTotal Créditos do Imposto 600,00\nIPI a recolher 400,00",
    "ipi",
  );
  assert.equal(value(r, "debito_ipi"), "1000.00");
  assert.equal(value(r, "credito_ipi"), "600.00");
  assert.equal(value(r, "ipi"), "400.00");
  const credor = parse(
    "Registro de Apuração do IPI\nIPI saldo credor 10,00",
    "ipi",
  );
  assert.equal(value(credor, "ipi"), "-10.00");
  assert.equal(
    value(parse("Documento desconhecido\nValor 800,00", "ipi"), "ipi"),
    null,
  );
});
