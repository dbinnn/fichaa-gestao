export function documentFilename(value: string) {
  // Multipart filenames may arrive as UTF-8 bytes decoded as Latin-1.
  if (/[ÃÂ]/.test(value) && [...value].every((c) => c.charCodeAt(0) <= 255)) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(
        Uint8Array.from([...value].map((c) => c.charCodeAt(0))),
      );
    } catch {}
  }
  return value;
}
export function normalizedDocumentName(value: string) {
  return documentFilename(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
export function isRectifiedDas(filename: string) {
  const name = normalizedDocumentName(filename.replace(/\.pdf$/i, ""));
  return (
    isDasReportFilename(filename) &&
    /\b(?:retificad[ao]s?|retificacao|retif|ratificad[ao])\b/.test(name)
  );
}
export function isDasReportFilename(filename: string) {
  if (!/\.pdf$/i.test(filename.trim())) return false;
  const name = normalizedDocumentName(filename.replace(/\.pdf$/i, ""));
  return /\b(?:conferencias? (?:d[eo] )?das|apuracao (?:d[eo] )?das|(?:relatorio de )?conferencias? (?:d[eo] )?simples nacional|apuracao (?:d[eo] )?simples nacional)\b/.test(
    name,
  );
}
export function preferredDocumentFiles<T extends { name: string }>(
  type: string,
  candidates: T[],
) {
  if (type !== "das") return candidates;
  const rectified = candidates.filter((c) => isRectifiedDas(c.name));
  return rectified.length ? rectified : candidates;
}
