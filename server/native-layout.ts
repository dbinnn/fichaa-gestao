import { layoutOcr, type OcrWord } from "./ocr-layout.js";
// Poppler emits escaped words and coordinates. Read those coordinates instead
// of depending on character spacing or the PDF's internal drawing order.
export function positionedNativePage(xml: string) {
  const decode = (s: string) =>
    s.replace(
      /&#(x[0-9a-f]+|\d+);|&(amp|lt|gt|quot|apos);/gi,
      (_, numeric, named) =>
        numeric
          ? String.fromCodePoint(
              numeric[0].toLowerCase() === "x"
                ? parseInt(numeric.slice(1), 16)
                : Number(numeric),
            )
          : (
              { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<
                string,
                string
              >
            )[named.toLowerCase()],
    );
  const words: OcrWord[] = [];
  for (const match of xml.matchAll(/<word\b([^>]+)>([\s\S]*?)<\/word>/g)) {
    const attributes = Object.fromEntries(
      [...match[1].matchAll(/(xMin|yMin|xMax|yMax)="([\d.]+)"/g)].map((m) => [
        m[1],
        Number(m[2]),
      ]),
    );
    const { xMin, yMin, xMax, yMax } = attributes;
    const text = decode(match[2]).trim();
    if (
      text &&
      [xMin, yMin, xMax, yMax].every(Number.isFinite) &&
      xMax > xMin &&
      yMax > yMin
    )
      words.push({
        text,
        left: xMin * 4,
        top: yMin * 4,
        width: (xMax - xMin) * 4,
        height: (yMax - yMin) * 4,
        confidence: 100,
      });
  }
  return layoutOcr(words);
}
