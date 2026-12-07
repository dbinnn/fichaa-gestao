import { Decimal } from "decimal.js";
export type FocusedReading = {
  source: string;
  value: string;
  confidence: number;
};
export type FocusedConfirmation = {
  value: string;
  confidence: number;
  independent_matches?: number;
};
// Numeric whitelists can assign low word confidence to an otherwise exact
// number. Require either a confident crop, or two distinct crop layouts plus
// a confident full-page reading. A conflicting confident number always blocks.
export function selectFocusedConfirmation(
  expected: string,
  pageConfidence: number,
  readings: FocusedReading[],
): FocusedConfirmation | null {
  if (
    readings.some(
      (r) => r.confidence >= 60 && !new Decimal(r.value).eq(expected),
    )
  )
    return null;
  const matching = readings.filter((r) => new Decimal(r.value).eq(expected));
  const best = matching.reduce<FocusedReading | undefined>(
    (a, b) => (!a || b.confidence > a.confidence ? b : a),
    undefined,
  );
  if (best && best.confidence >= 60)
    return { value: expected, confidence: best.confidence };
  const distinct = new Set(matching.map((r) => r.source)).size;
  return best && pageConfidence >= 60 && distinct >= 2
    ? {
        value: expected,
        confidence: best.confidence,
        independent_matches: distinct,
      }
    : null;
}
