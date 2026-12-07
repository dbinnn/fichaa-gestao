// Complete monetary tokens only. Never read the tail of an OCR-corrupted number.
const pattern =
  /(?<![\p{L}\p{N}.,/])(?:-\s*)?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?![\p{L}\p{N}.,/%])/gu;
export function normalizeOcrDecimals(text: string) {
  let changes = 0;
  const value = text.replace(
    /(?<![\p{L}\p{N}.,/])(-?(?:\d{1,3}(?:,\d{3})+[.,]\d{2}|\d{1,3}(?:\.\d{3})+\.\d{2}|\d+\.\d{2}))(?![\p{L}\p{N}.,/%])/gu,
    (m) => {
      changes++;
      return m.slice(0, -3).replace(/[.,]/g, "") + "," + m.slice(-2);
    },
  );
  return { text: value, changes };
}
export function pdfAmounts(text: string): string[] {
  const s = text.replace(/[\u2212\u2013]/g, "-");
  // A broken number is not another, smaller amount: 707. 680,91 / 7O7.680,91.
  const damaged = s.split(/\s+/).some((token) => {
    const numberPart = token.includes(":")
      ? token.slice(token.lastIndexOf(":") + 1)
      : token;
    const t = numberPart.replace(/^[(:R$]+|[);:]$/g, "");
    if (t.includes("%") || !/[.,]/.test(t) || !/[0-9]/.test(t)) return false;
    if (/[\p{L}|]/u.test(t) && /\d.*[.,].*\d/.test(t)) return true;
    return false;
  });
  if (damaged) return [];
  const found = [...s.matchAll(pattern)];
  const values: string[] = [];
  for (const m of found) {
    if (/^\s*%/.test(s.slice(m.index! + m[0].length))) continue;
    const before = s.slice(0, m.index);
    if (
      /(?:^|[^\p{L}\p{N}.,])(?:\d+[.,]|\d{1,3})\s+$/u.test(before) &&
      !/(?:cst|cfop)\s*:?\s*\d+\s+$/i.test(before)
    )
      return [];
    const last = before.match(/(?:^|\s)(\S+)\s+$/)?.[1];
    if (last && /[\d][.,]$/.test(last)) return [];
    const negative =
      /\(\s*$/.test(before) && /^\s*\)/.test(s.slice(m.index! + m[0].length));
    const value = m[0].replace(/\s|\./g, "").replace(",", ".");
    values.push(negative && !value.startsWith("-") ? "-" + value : value);
  }
  return values;
}
