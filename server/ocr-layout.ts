import { Decimal } from "decimal.js";
import { pdfAmounts, normalizeOcrDecimals } from "./pdf-money.js";
import { dasTotalLabel, dasNetHeader } from "./das-labels.js";
import type { FocusedConfirmation } from "./focused-check.js";
export type OcrWord = {
  text: string;
  left: number;
  top: number;
  width: number;
  height: number;
  confidence: number;
  reviewed?: boolean;
};
export function readTsv(tsv: string): OcrWord[] {
  return tsv
    .split(/\r?\n/)
    .slice(1)
    .flatMap((line) => {
      const c = line.split("\t");
      if (c[0] !== "5" || c.length < 12) return [];
      const text = c.slice(11).join("\t").trim(),
        n = c.slice(6, 11).map(Number);
      if (!text || !n.every(Number.isFinite)) return [];
      const [left, top, width, height, confidence] = n;
      return width > 0 && height > 0
        ? [{ text, left, top, width, height, confidence }]
        : [];
    });
}
function rowsOf(words: OcrWord[]) {
  const rows: { center: number; height: number; words: OcrWord[] }[] = [];
  for (const w of [...words].sort(
    (a, b) => a.top + a.height / 2 - (b.top + b.height / 2) || a.left - b.left,
  )) {
    const center = w.top + w.height / 2,
      row = rows.find(
        (r) =>
          Math.abs(r.center - center) <=
          Math.max(5, Math.min(r.height, w.height) * 0.6),
      );
    if (row) row.words.push(w);
    else rows.push({ center, height: w.height, words: [w] });
  }
  return rows
    .sort((a, b) => a.center - b.center)
    .map((r) => r.words.sort((a, b) => a.left - b.left));
}
function characterWidth(row: OcrWord[]) {
  const widths = row
    .map((w) => w.width / Math.max(w.text.length, 1))
    .sort((a, b) => a - b);
  return Math.max(3, widths[Math.floor(widths.length / 2)] || 3);
}
// Join only numeric fragments which are physically adjacent in the same cell.
export function joinOcrNumbers(words: OcrWord[]): OcrWord[] {
  return rowsOf(words).flatMap((row) => {
    const width = characterWidth(row),
      joined: OcrWord[] = [];
    for (const item of row) {
      const word = { ...item },
        prev = joined.at(-1),
        gap = prev ? word.left - (prev.left + prev.width) : Infinity;
      const continuation =
        prev &&
        gap < width * 1.2 &&
        ((/^(?:-|[\d.,]*[.,])$/.test(prev.text) &&
          /^\d[\d.,]*$/.test(word.text)) ||
          (/^-?\d[\d.]*$/.test(prev.text) && /^(?:,\d{2}|,)$/.test(word.text)));
      if (continuation) {
        const right = Math.max(prev.left + prev.width, word.left + word.width),
          bottom = Math.max(prev.top + prev.height, word.top + word.height);
        prev.text += word.text;
        prev.top = Math.min(prev.top, word.top);
        prev.height = bottom - prev.top;
        prev.width = right - prev.left;
        prev.confidence = Math.min(prev.confidence, word.confidence);
      } else joined.push(word);
    }
    return joined;
  });
}
const monetary = (s: string) => {
  const v = pdfAmounts(normalizeOcrDecimals(s).text);
  return v.length === 1 ? v[0] : null;
};
// Verify important totals even if the full-page OCR assigns high confidence.
// The other page segmentation may miss the row; an independent numeric crop
// can then confirm the exact same complete amount without guessing a value.
function criticalCells(words: OcrWord[]) {
  const focused = new Set<OcrWord>();
  let revenueHeader = 0;
  let finalValue = 0;
  for (const row of rowsOf(words)) {
    const text = row
      .map((w) => w.text)
      .join(" ")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    if (finalValue > 0) {
      finalValue--;
      const cells = row.filter(
        (w) => monetary(w.text) !== null && !w.text.includes("%"),
      );
      if (cells.length === 1 && !/[a-z]/.test(text.replace(/r\s*\$/g, ""))) {
        focused.add(cells[0]);
        finalValue = 0;
      }
    }
    if (dasTotalLabel.test(text)) {
      const cell = row.find(
        (w) => monetary(w.text) !== null && !w.text.includes("%"),
      );
      if (cell) focused.add(cell);
      else finalValue = 2;
      continue;
    }
    if (dasNetHeader.test(text)) {
      revenueHeader = 3;
      continue;
    }
    if (revenueHeader > 0) {
      revenueHeader--;
      const cells = row.filter(
        (w) => !w.text.includes("%") && monetary(w.text) !== null,
      );
      if (cells.length >= 4) {
        focused.add(cells[3]);
        revenueHeader = 0;
      }
    }
    if (
      /^(?:total\s+do\s+imposto|t\s*o\s*t\s*a\s*i\s*s|total\s+(?:geral|das?\s+entradas))\b/.test(
        text,
      )
    ) {
      const cell = row.find(
        (w) => monetary(w.text) !== null && !w.text.includes("%"),
      );
      if (cell) focused.add(cell);
      continue;
    }
    if (
      !/^(?:(?:004|010|012)\s*(?:[-–—]\s*)?total\b|rat\b|empresa (?:funcionarios|empregados\/avulsos?)\s*:|terceiros(?:\s+\d+(?:[,.]\d+)?\s*%)?\s*:)/.test(
        text,
      )
    )
      continue;
    // Neighbouring payroll columns must never supply an absent RAT amount.
    const boundary = /^(?:004|010|012)\b/.test(text)
      ? -1
      : row.findIndex((w) =>
          /^(?:fgts|darf|irrf|base|calculo|credito)$/i.test(
            w.text.replace(/[:;]$/, ""),
          ),
        );
    const column = boundary >= 0 ? row.slice(0, boundary) : row;
    const value = column.find(
      (w, i) =>
        !w.text.includes("%") &&
        !/^%/.test(column[i + 1]?.text || "") &&
        monetary(w.text) !== null,
    );
    if (value) focused.add(value);
  }
  return focused;
}
// A low-confidence cell is used only after an independent crop read confirms the entire value.
export async function confirmOcrNumbers(
  input: OcrWord[],
  readFocused: (word: OcrWord) => Promise<FocusedConfirmation | null>,
  limit = 12,
  verifyCritical = false,
) {
  const words = joinOcrNumbers(input),
    critical = verifyCritical ? criticalCells(words) : new Set<OcrWord>(),
    candidates = words
      .filter(
        (w) =>
          (w.confidence < 60 || critical.has(w)) &&
          !w.text.includes("%") &&
          monetary(w.text) !== null,
      )
      .sort(
        (a, b) =>
          Number(critical.has(b)) - Number(critical.has(a)) ||
          Number(new Decimal(monetary(a.text)!).isZero()) -
            Number(new Decimal(monetary(b.text)!).isZero()),
      );
  let confirmed = 0;
  for (const word of candidates.slice(0, limit)) {
    const expected = monetary(word.text)!;
    let found;
    try {
      found = await readFocused(word);
    } catch {
      continue;
    }
    if (
      found &&
      (found.confidence >= 60 ||
        (word.confidence >= 60 && (found.independent_matches ?? 0) >= 2)) &&
      new Decimal(found.value).eq(expected)
    ) {
      word.confidence = Math.max(word.confidence, found.confidence);
      word.reviewed = true;
      confirmed++;
    }
  }
  return { words, confirmed };
}
export function layoutOcr(words: OcrWord[]) {
  const lines = rowsOf(joinOcrNumbers(words)).map((row) => {
    const charWidth = characterWidth(row);
    let text = "";
    let previous: OcrWord | undefined;
    for (const word of row) {
      const gap = previous ? word.left - (previous.left + previous.width) : 0;
      text +=
        (previous
          ? " ".repeat(Math.max(1, Math.min(150, Math.round(gap / charWidth))))
          : "") + word.text;
      previous = word;
    }
    const numeric = row.filter(
      (w) => /\d[.,]\S/.test(w.text) && !w.text.endsWith("%"),
    );
    return {
      text,
      confidence: numeric.length
        ? Math.min(...numeric.map((w) => w.confidence))
        : 100,
      tokens: row.map((w) => ({
        text: w.text,
        confidence: w.confidence,
        reviewed: !!w.reviewed,
        left: w.left,
        top: w.top,
        width: w.width,
        height: w.height,
      })),
    };
  });
  return {
    text: lines.map((l) => l.text).join("\n"),
    lineConfidence: lines.map((l) => l.confidence),
    lineTokens: lines.map((l) => l.tokens),
  };
}
