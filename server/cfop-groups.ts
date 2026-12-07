import { Decimal } from "decimal.js";
export type CfopGroupCheck = {
  prefix: string;
  total: string;
  cfops: string[];
  evidence: string;
  page: number;
};
// A printed subtotal proves the entire CFOP prefix, independently of unrelated
// entry/exit groups. Never infer absence merely from the rows OCR happened to find.
export function validCfopGroup(
  check: CfopGroupCheck,
  rows: { cfop: string; value: string | null; evidence: string }[],
) {
  const selected = rows.filter((r) => r.cfop.startsWith(check.prefix));
  const codes = selected.map((r) => r.cfop).sort();
  return (
    selected.length > 0 &&
    !!check.evidence.trim() &&
    new Set(codes).size === codes.length &&
    JSON.stringify(codes) === JSON.stringify([...check.cfops].sort()) &&
    selected.every((r) => r.value !== null && r.evidence.trim()) &&
    selected.reduce((n, r) => n.plus(r.value!), new Decimal(0)).eq(check.total)
  );
}
