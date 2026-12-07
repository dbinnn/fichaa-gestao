import { Decimal } from "decimal.js";
export const fields = [
  "vendas_mercadorias",
  "vendas_servicos",
  "debito_icms",
  "debito_ipi",
  "debito_pis",
  "debito_cofins",
  "debito_iss",
  "compras",
  "despesas",
  "icms",
  "ipi",
  "pis",
  "cofins",
  "iss",
  "irpj",
  "csll",
  "cpp",
  "credito_icms",
  "credito_ipi",
  "credito_pis",
  "credito_cofins",
  "folga_caixa",
] as const;
export const simplesFields = [
  "vendas_mercadorias",
  "vendas_servicos",
  "imposto_das",
  "compras",
  "despesas",
] as const;
export const allFields = [...fields, "imposto_das"] as const;
export const isSimples = (regime?: string) => regime === "simples_nacional";
export function fieldsFor(regime?: string): readonly string[] {
  return isSimples(regime) ? simplesFields : fields;
}
export function documentTypes(regime?: string): string[] {
  return isSimples(regime)
    ? ["icms", "das"]
    : ["icms", "ipi", "pis_cofins", "cpp"];
}
export const labels: Record<string, string> = {
  vendas_mercadorias: "Vendas de mercadorias",
  vendas_servicos: "Receita de serviços",
  debito_icms: "Débito ICMS",
  debito_ipi: "Débito IPI",
  debito_pis: "Débito PIS",
  debito_cofins: "Débito COFINS",
  debito_iss: "Débito ISS",
  compras: "Compras",
  despesas: "Despesas",
  icms: "ICMS • saldo final",
  ipi: "IPI • saldo final",
  pis: "PIS • saldo final",
  cofins: "COFINS • saldo final",
  iss: "ISS a pagar",
  irpj: "IRPJ",
  csll: "CSLL",
  cpp: "CPP patronal",
  credito_icms: "Crédito ICMS",
  credito_ipi: "Crédito IPI",
  credito_pis: "Crédito PIS",
  credito_cofins: "Crédito COFINS",
  folga_caixa: "Folga de caixa",
  imposto_das: "Imposto",
};
export const purchases = ["1101", "1102", "1403", "2101", "2102", "2403"];
export const sales = ["5101", "5102", "5405", "6101", "6102", "6405"];
export const taxFields = [
  "icms",
  "ipi",
  "pis",
  "cofins",
  "iss",
  "irpj",
  "csll",
  "cpp",
] as const;
export const taxColumns = [
  ...taxFields.map((key) => ({ key, label: key.toUpperCase() })),
  { key: "carga_total", label: "Carga total" },
];
export const groups: Record<string, string[]> = {
  icms: ["compras", "debito_icms", "credito_icms", "icms"],
  ipi: ["debito_ipi", "credito_ipi", "ipi"],
  pis_cofins: [
    "vendas_mercadorias",
    "vendas_servicos",
    "debito_pis",
    "credito_pis",
    "pis",
    "debito_cofins",
    "credito_cofins",
    "cofins",
  ],
  cpp: ["cpp"],
  das: ["vendas_mercadorias", "vendas_servicos", "imposto_das"],
};
export function documentFields(type: string, regime?: string): string[] {
  if (!documentTypes(regime).includes(type)) return [];
  if (isSimples(regime)) return type === "icms" ? ["compras"] : groups.das;
  return [
    ...groups[type],
    ...(type === "pis_cofins" && regime === "lucro_presumido"
      ? ["irpj", "csll"]
      : []),
  ];
}
// A competency keeps the regime it had when opened, including after a company change.
export function reportRegime(company: any, rows: any[], month = 0): string {
  const selected = month ? rows.filter((r) => r.month === month) : rows;
  const regimes = [
    ...new Set(
      selected
        .map((r) => r.tax_regime || company?.default_tax_regime)
        .filter(Boolean),
    ),
  ];
  return regimes.length > 1 && regimes.includes("simples_nacional")
    ? "misto"
    : regimes[0] || company?.default_tax_regime || "";
}
export function taxColumnsFor(regime = "") {
  const das = { key: "imposto_das", label: "Imposto (DAS)" };
  return isSimples(regime)
    ? [das]
    : regime === "misto"
      ? [...taxColumns.slice(0, -1), das, taxColumns[taxColumns.length - 1]]
      : taxColumns;
}
export function sum(
  values: (string | number | null | undefined)[],
): string | null {
  if (values.some((v) => v == null || v === "")) return null;
  return values
    .reduce<Decimal>((a, v) => a.plus(v!), new Decimal(0))
    .toFixed(2);
}
export function report(v: Record<string, string | null>, regime = "") {
  const receita = sum([v.vendas_mercadorias, v.vendas_servicos]);
  const impostos = isSimples(regime)
    ? (v.imposto_das ?? null)
    : sum(["icms", "ipi", "pis", "cofins", "iss"].map((k) => v["debito_" + k]));
  const creditos = sum(
    ["icms", "ipi", "pis", "cofins"].map((k) => v["credito_" + k]),
  );
  const despesas = v.despesas;
  const resultado = [receita, impostos, v.compras, despesas].some(
    (x) => x == null || x === "",
  )
    ? null
    : new Decimal(receita!)
        .minus(impostos!)
        .minus(v.compras!)
        .minus(despesas!)
        .toFixed(2);
  const folga_descontada =
    v.folga_caixa == null || v.folga_caixa === ""
      ? null
      : new Decimal(v.folga_caixa).abs().toFixed(2);
  return {
    receita,
    impostos,
    creditos,
    carga_total: isSimples(regime)
      ? impostos
      : sum(taxFields.map((key) => v[key])),
    resultado,
    folga_descontada,
    resultado_final:
      resultado == null || folga_descontada == null
        ? null
        : new Decimal(resultado).minus(folga_descontada).toFixed(2),
  };
}
export function money(v: unknown) {
  return v == null || v === ""
    ? "—"
    : new Decimal(String(v))
        .toFixed(2)
        .replace(".", ",")
        .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}
export function percentageOfSales(
  value: string | number | null | undefined,
  sales: string | number | null | undefined,
) {
  if (value == null || value === "" || sales == null || sales === "")
    return null;
  const base = new Decimal(sales);
  if (base.lte(0)) return null;
  return new Decimal(value).div(base).times(100).toFixed(2);
}
export function percent(value: string | null | undefined) {
  return value == null ? "—" : money(value) + "%";
}
// The annual rate uses the accumulated tax and sales of the same existing months.
// It is never a sum or an unweighted average of the monthly rates.
export function taxSummary(
  rows: { values: Record<string, string | null>; tax_regime?: string }[],
  regime = "",
) {
  if (!regime) regime = reportRegime({}, rows);
  const calculated = rows.map((r) => ({
    values: r.values,
    regime: r.tax_regime || regime,
    calc: report(r.values, r.tax_regime || regime),
  }));
  const sales = rows.length ? sum(calculated.map((r) => r.calc.receita)) : null;
  return {
    sales,
    metrics: taxColumnsFor(regime).map(({ key, label }) => {
      const value = rows.length
        ? sum(
            calculated.map((r) =>
              key === "carga_total"
                ? r.calc.carga_total
                : key === "imposto_das"
                  ? isSimples(r.regime)
                    ? r.values[key]
                    : regime === "misto"
                      ? "0"
                      : null
                  : isSimples(r.regime)
                    ? "0"
                    : r.values[key],
            ),
          )
        : null;
      return { key, label, value, percentage: percentageOfSales(value, sales) };
    }),
  };
}
export function manual(k: string, regime: string) {
  return (
    ["debito_iss", "iss", "despesas", "folga_caixa"].includes(k) ||
    (["irpj", "csll"].includes(k) && regime !== "lucro_presumido")
  );
}
export function cnpjValid(value: string) {
  if (!/^\d{14}$/.test(value) || /^(\d)\1+$/.test(value)) return false;
  const digit = (part: string) => {
    let w = part.length - 7;
    const s = [...part].reduce((a, c) => {
      const r = a + Number(c) * w--;
      if (w < 2) w = 9;
      return r;
    }, 0);
    return s % 11 < 2 ? 0 : 11 - (s % 11);
  };
  return (
    digit(value.slice(0, 12)) === +value[12] &&
    digit(value.slice(0, 13)) === +value[13]
  );
}
export function icmsNotApplicable(regime: string | undefined, doc: any) {
  return (
    isSimples(regime) &&
    doc?.document_type === "icms" &&
    doc.status === "nao_se_aplica"
  );
}
export function requiredTypes(ipi: boolean, regime = "", docs: any[] = []) {
  if (isSimples(regime))
    return docs.some((d) => icmsNotApplicable(regime, d))
      ? ["das"]
      : ["icms", "das"];
  return ["icms", "pis_cofins", "cpp", ...(ipi ? ["ipi"] : [])];
}
export function pending(c: any, docs: any[], vals: any[]) {
  return [
    ...requiredTypes(c.ipi_applicable, c.tax_regime, docs)
      .filter(
        (t) =>
          !docs.some((d) => d.document_type === t && d.status === "conferido"),
      )
      .map((t) => "Conferir documento " + t),
    ...fieldsFor(c.tax_regime)
      .filter(
        (k) =>
          !(!c.ipi_applicable && groups.ipi.includes(k)) &&
          !vals.some(
            (v) =>
              v.field_key === k &&
              v.confirmed_value != null &&
              v.confirmed_at &&
              !v.has_suggestion,
          ),
      )
      .map((k) => "Conferir " + labels[k]),
  ];
}
