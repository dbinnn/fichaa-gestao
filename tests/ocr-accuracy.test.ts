import { test } from "node:test";
import assert from "node:assert/strict";
import { pdfAmounts, normalizeOcrDecimals } from "../server/pdf-money.js";
import { layoutOcr, readTsv } from "../server/ocr-layout.js";
import { parseLocal } from "../server/local-parser.js";
import {
  combineLocalReadings,
  normalize,
  type Extraction,
} from "../server/extract.js";
import { purchases } from "../shared/domain.js";
const header = "CNPJ: 11222333000181\nPeriodo: 01/09/2026 a 30/09/2026\n";
const parsed = (text: string, ocr = true, lineConfidence?: number[]) =>
  parseLocal(
    [{ text: header + text, page: 1, ocr, lineConfidence }],
    "pis_cofins",
  );
const val = (r: Extraction, key: string) =>
  r.fields.find((f) => f.key === key)?.value;
const empty = (): Extraction => ({
  cnpj: "11222333000181",
  year: 2026,
  month: 9,
  document_type: "pis_cofins",
  fields: [],
  cfops: [],
  cfop_table_complete: false,
  warnings: [],
});
const result = (values: Record<string, string | null>): Extraction => ({
  ...empty(),
  fields: Object.entries(values).map(([key, value]) => ({
    key,
    value,
    evidence: key + " " + value,
    page: 1,
  })),
});
test("Dinheiro em PDF: nunca extrai parte de número com letra, decimal incompleto ou separador quebrado", () => {
  for (const s of [
    "7O7.680,91",
    "1O.156,40",
    "707.680,9l",
    "707. 680,91",
    "707 680,91",
    "707.680,910",
    "1.234.56,78",
    "1,234.56",
  ])
    assert.deepEqual(pdfAmounts(s), [], s);
  assert.deepEqual(pdfAmounts("Valor 707.680,91"), ["707680.91"]);
  assert.deepEqual(pdfAmounts("Valor:707.680,91"), ["707680.91"]);
  assert.deepEqual(pdfAmounts("Valor:7O7.680,91"), []);
  assert.deepEqual(pdfAmounts("Crédito − 70.000,00"), ["-70000.00"]);
  assert.deepEqual(pdfAmounts("Saldo (5.187,28)"), ["-5187.28"]);
  assert.deepEqual(pdfAmounts("1,65 % 4.063,77"), ["4063.77"]);
  assert.deepEqual(pdfAmounts("Sobre CST: 01 4.063,77"), ["4063.77"]);
  const r = parsed(
    "Planilha de Lucro Presumido/Real\nReceitas - IRPJ\nVendas 7O7.680,91\nBases para Calculo - IRPJ",
  );
  assert.equal(
    val(r, "vendas_mercadorias"),
    null,
    "7680,91 não pode substituir 707.680,91",
  );
});
test("OCR: separador decimal com ponto só é normalizado em um número completo", () => {
  for (const text of ["707.680.91", "707,680.91", "707,680,91", "707680.91"]) {
    assert.deepEqual(
      pdfAmounts(normalizeOcrDecimals(text).text),
      ["707680.91"],
      text,
    );
  }
  assert.equal(normalizeOcrDecimals("7O7.680.91").text, "7O7.680.91");
  assert.equal(normalizeOcrDecimals("1.65%").text, "1.65%");
});
test("OCR: posições alinham rótulo e valor mesmo quando vieram de blocos diferentes", () => {
  const tsv =
    "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n" +
    "5\t1\t1\t1\t1\t1\t10\t100\t70\t20\t95\tVendas\n" +
    "5\t1\t2\t1\t8\t1\t600\t102\t120\t20\t97\t707.680,91\n" +
    "5\t1\t3\t1\t1\t1\t10\t160\t60\t20\t95\tOutro\n";
  const r = layoutOcr(readTsv(tsv));
  assert.match(r.text, /Vendas +707\.680,91\nOutro/);
  assert.equal(r.lineConfidence[0], 97);
});
test("OCR: valor com baixa confiança não preenche a conferência", () => {
  const text =
    header +
    "Planilha de Lucro Presumido/Real\nReceitas - IRPJ\nVendas 707.680,91\nBases para Calculo - IRPJ";
  const r = parseLocal(
    [
      {
        text,
        page: 1,
        ocr: true,
        lineConfidence: [100, 100, 100, 100, 23, 100],
      },
    ],
    "pis_cofins",
  );
  assert.equal(val(r, "vendas_mercadorias"), null);
  assert.ok(r.warnings.some((w) => w.includes("baixa legibilidade")));
});
test("OCR: complemento de um campo não troca valores corretos de outro campo", () => {
  const n = result({ vendas_mercadorias: "707680.91", irpj: null });
  const a = result({ vendas_mercadorias: "70768.91", irpj: "20486.86" }),
    b = result({ vendas_mercadorias: "707680.91", irpj: "20486.86" });
  const r = combineLocalReadings(n, [a, b], "pis_cofins");
  assert.equal(val(r, "vendas_mercadorias"), "707680.91");
  assert.equal(val(r, "irpj"), "20486.86");
  assert.match(
    r.fields.find((f) => f.key === "irpj")!.evidence,
    /duas leituras/,
  );
});
test("OCR: leituras divergentes ou sem segunda confirmação deixam valor pendente", () => {
  const a = result({ vendas_mercadorias: "707680.91" }),
    b = result({ vendas_mercadorias: "70768.91" });
  assert.equal(
    val(
      combineLocalReadings(empty(), [a, b], "pis_cofins"),
      "vendas_mercadorias",
    ),
    null,
  );
  assert.equal(
    val(
      combineLocalReadings(empty(), [a, empty()], "pis_cofins"),
      "vendas_mercadorias",
    ),
    null,
  );
  assert.equal(
    val(
      combineLocalReadings(
        result({ vendas_mercadorias: "70768.91" }),
        [a, a],
        "pis_cofins",
      ),
      "vendas_mercadorias",
    ),
    null,
    "conflito com texto original exige conferência",
  );
});
test("OCR: CFOP só participa da soma quando confirmado; conflito impede tabela completa", () => {
  const raw: Extraction = {
    ...empty(),
    document_type: "icms",
    cfop_table_complete: true,
    cfops: purchases.map((cfop) => ({
      cfop,
      value: "100.00",
      evidence: cfop + " 100,00",
    })),
  };
  const n = { ...raw, cfops: [], cfop_table_complete: false };
  let r = normalize(
    combineLocalReadings(n, [raw, raw], "icms"),
    "icms",
    "lucro_real",
  );
  assert.equal(val(r, "compras"), "600.00");
  const bad = structuredClone(raw);
  bad.cfops[0].value = "10.00";
  r = normalize(
    combineLocalReadings(n, [raw, bad], "icms"),
    "icms",
    "lucro_real",
  );
  assert.equal(val(r, "compras"), null);
  assert.equal(r.cfop_table_complete, false);
  const duplicated = structuredClone(raw);
  duplicated.cfops.push({ ...duplicated.cfops[0] });
  r = normalize(
    combineLocalReadings(n, [duplicated, duplicated], "icms"),
    "icms",
    "lucro_real",
  );
  assert.equal(
    val(r, "compras"),
    null,
    "linhas repetidas não são descartadas silenciosamente",
  );
});
test("OCR: identificação conflitante não é escondida por outra leitura mais completa", () => {
  const n = { ...empty(), identity_issues: ["O PDF contém mais de um CNPJ."] };
  const r = combineLocalReadings(
    n,
    [
      result({ vendas_mercadorias: "10.00" }),
      result({ vendas_mercadorias: "10.00" }),
    ],
    "pis_cofins",
  );
  assert.ok(r.identity_issues?.includes("O PDF contém mais de um CNPJ."));
  const other = { ...empty(), cnpj: "01002003000127" };
  assert.equal(
    combineLocalReadings(empty(), [other, empty()], "pis_cofins").cnpj,
    null,
  );
});
