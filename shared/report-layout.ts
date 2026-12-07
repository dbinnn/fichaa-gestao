import { Decimal } from "decimal.js";
import { money, report, reportRegime } from "./domain.js";
export const monthNames = [
  "JANEIRO",
  "FEVEREIRO",
  "MARÇO",
  "ABRIL",
  "MAIO",
  "JUNHO",
  "JULHO",
  "AGOSTO",
  "SETEMBRO",
  "OUTUBRO",
  "NOVEMBRO",
  "DEZEMBRO",
];
export const chartSeries = [
  { key: "vendas", label: "Vendas", color: "4472C4" },
  { key: "servicos", label: "Serviços", color: "ED7D31" },
  { key: "impostos", label: "Impostos", color: "A5A5A5" },
  { key: "compras", label: "Compras", color: "FFC000" },
  { key: "despesas", label: "Despesas", color: "5B9BD5" },
] as const;
export function chartSeriesFor(regime = "") {
  return [...chartSeries];
}
export function reportHeader(
  company: any,
  year: number,
  rows: any[],
  month = 0,
) {
  const selected = month ? rows.filter((r) => r.month === month) : rows;
  const names = [
    ...new Set(selected.map((r) => r.collaborator_name).filter(Boolean)),
  ];
  const cnpj = String(company.cnpj || "").replace(/\D/g, "");
  return {
    code: String(company.internal_code || "—"),
    cnpj:
      cnpj.length === 14
        ? cnpj.replace(
            /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,
            "$1.$2.$3/$4-$5",
          )
        : String(company.cnpj || "—"),
    name: String(company.legal_name || "—"),
    collaborator:
      names.length === 1
        ? names[0]
        : names.length > 1
          ? "DIVERSOS COLABORADORES"
          : "NÃO INFORMADO",
    period: month ? `${monthNames[month - 1]}/${year}` : `ANO COMPLETO/${year}`,
    margin:
      company.margin_reference == null
        ? "—"
        : money(String(company.margin_reference)) + "%",
    formCode: "FOR-FIS-007.REV.03",
  };
}
export function monthlyChartRows(rows: any[], regime = "") {
  if (!regime) regime = reportRegime({}, rows);
  return monthNames.map((label, i) => {
    const row = rows.find((r) => r.month === i + 1),
      v = row?.values || {},
      calc = report(v, row?.tax_regime || regime);
    const values: Record<string, string | null> = {
      vendas: v.vendas_mercadorias ?? null,
      servicos: v.vendas_servicos ?? null,
      impostos: calc.impostos,
      compras: v.compras ?? null,
      despesas: v.despesas ?? null,
    };
    return {
      month: i + 1,
      label,
      exists: !!row,
      values,
      incomplete:
        !!row &&
        chartSeriesFor(row.tax_regime || regime).some(
          (s) => values[s.key] == null,
        ),
    };
  });
}
export function chartGeometry(
  rows: any[],
  width = 1080,
  height = 420,
  regime = "",
  compact = false,
) {
  if (!regime) regime = reportRegime({}, rows);
  const series = chartSeriesFor(regime);
  const data = monthlyChartRows(rows, regime),
    left = 105,
    right = 25,
    top = compact ? 20 : 38,
    bottom = compact ? 66 : 96;
  let high = 0,
    low = 0;
  for (const row of data) {
    let positive = 0,
      negative = 0;
    for (const s of series) {
      const n = Number(row.values[s.key] ?? 0);
      if (n >= 0) positive += n;
      else negative += n;
    }
    high = Math.max(high, positive);
    low = Math.min(low, negative);
  }
  const magnitude = Math.max(high, -low, 1);
  const step = Math.pow(10, Math.floor(Math.log10(magnitude))) / 2;
  const max = Math.max(step, Math.ceil(high / step) * step),
    min = low ? Math.floor(low / step) * step : 0;
  const plotHeight = height - top - bottom,
    plotWidth = width - left - right;
  const y = (n: number) => top + ((max - n) / (max - min)) * plotHeight;
  const ticks = Array.from({ length: 6 }, (_, i) => ({
    value: min + ((max - min) * i) / 5,
    y: y(min + ((max - min) * i) / 5),
  }));
  const bars = data.map((row, i) => {
    let positive = 0,
      negative = 0;
    const center = left + ((i + 0.5) * plotWidth) / 12;
    const segments = series.flatMap((s) => {
      const raw = row.values[s.key];
      if (raw == null) return [];
      const value = Number(raw),
        from = value >= 0 ? positive : negative;
      if (value >= 0) positive += value;
      else negative += value;
      return [
        {
          key: s.key,
          label: s.label,
          color: s.color,
          raw,
          x: center - (plotWidth / 12) * 0.3,
          y: y(Math.max(from, from + value)),
          width: (plotWidth / 12) * 0.6,
          height: Math.abs(y(from) - y(from + value)),
        },
      ];
    });
    return { ...row, center, segments };
  });
  return { width, height, left, right, top, bottom, zero: y(0), ticks, bars };
}
export const xmlEscape = (value: unknown) =>
  String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
export function chartAxisMoney(value: number) {
  const magnitude = Math.abs(value);
  if (magnitude >= 1e12)
    return (
      "R$ " +
      (value / 1e12).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) +
      " tri"
    );
  if (magnitude >= 1e9)
    return (
      "R$ " +
      (value / 1e9).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) +
      " bi"
    );
  return "R$ " + money(new Decimal(value).toFixed(0));
}
export function monthlyChartSvg(rows: any[], regime = "") {
  if (!regime) regime = reportRegime({}, rows);
  const series = chartSeriesFor(regime);
  const g = chartGeometry(rows, 1080, 420, regime);
  const ticks = g.ticks
    .map(
      (t) =>
        `<line x1="${g.left}" y1="${t.y}" x2="${g.width - g.right}" y2="${t.y}" stroke="#dde4e8"/><text x="${g.left - 10}" y="${t.y + 4}" text-anchor="end" font-size="11">${chartAxisMoney(t.value)}</text>`,
    )
    .join("");
  const bars = g.bars
    .map((b) => {
      const description = `${b.label}: ${!b.exists ? "Sem lançamento" : series.map((s) => `${s.label}: ${b.values[s.key] == null ? "Não informado" : "R$ " + money(b.values[s.key])}`).join("; ")}`;
      return `<g tabindex="0" role="img" aria-label="${xmlEscape(description)}"><title>${xmlEscape(description)}</title>${b.segments.map((s) => `<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" fill="#${s.color}"/>`).join("")}<text transform="translate(${b.center},${g.height - g.bottom + 18}) rotate(-42)" text-anchor="end" font-size="11">${b.label}${b.incomplete ? " *" : ""}</text></g>`;
    })
    .join("");
  const legend = series
    .map(
      (s, i) =>
        `<rect x="${240 + i * 142}" y="${g.height - 17}" width="10" height="10" fill="#${s.color}"/><text x="${255 + i * 142}" y="${g.height - 8}" font-size="12">${s.label}</text>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g.width} ${g.height}" role="img" aria-label="Análise em gráfico: ${series.map((s) => s.label.toLowerCase()).join(", ")} por mês" style="font-family:Arial,sans-serif;fill:#52636d"><title>Análise em Gráfico</title><text x="${g.width / 2}" y="23" text-anchor="middle" font-size="18" fill="#173e35">Análise em Gráfico</text>${ticks}<line x1="${g.left}" y1="${g.zero}" x2="${g.width - g.right}" y2="${g.zero}" stroke="#9aaab4"/>${bars}${legend}</svg>`;
}
