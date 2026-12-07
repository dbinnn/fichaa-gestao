// OCR variants apply only to printed labels, never to digits in amounts/codes.
export const dasTotalLabel =
  /^\s*[|_]*\s*tota[l1i]\s*d[o0]\s*[il1](?:m|rn|n)\s*p[o0]st[o0]\b\s*[:|]?/i;
export const dasCentralizedHeading =
  /^\s*valor(?:es)?\s+(?:da\s+)?apura[cg][ad][o0]\s+centralizada\b/i;
export const dasRevenueHeading = /^\s*rece[i1l]ta\s*:?\s*(\d{3})\b/i;
export const dasNetHeader =
  /\b(?:receita|rec\.?)\s*li[qg](?:uida)?[.\s]*(?:mes|m[eê]s)\b/i;
export function dasNetSpan(tokens: { text: string }[]) {
  for (let start = 0; start < tokens.length; start++)
    for (let size = 1; size <= 4 && start + size <= tokens.length; size++) {
      const text = tokens
        .slice(start, start + size)
        .map((t) => t.text)
        .join(" ")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");
      if (dasNetHeader.exec(text)?.index === 0)
        return { start, end: start + size };
    }
  return null;
}
