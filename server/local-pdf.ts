import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpError } from "./db.js";
import { readTsv, layoutOcr, confirmOcrNumbers } from "./ocr-layout.js";
import { pdfAmounts, normalizeOcrDecimals } from "./pdf-money.js";
import { positionedNativePage } from "./native-layout.js";
import {
  selectFocusedConfirmation,
  type FocusedReading,
} from "./focused-check.js";
const exec = promisify(execFile);
export type PdfPage = {
  text: string;
  page: number;
  ocr: boolean;
  lineConfidence?: number[];
  lineTokens?: {
    text: string;
    confidence: number;
    reviewed?: boolean;
    left?: number;
    top?: number;
    width?: number;
    height?: number;
  }[][];
  focused_confirmations?: number;
};
// Each call has a private directory; image files are reused for the two OCR passes.
async function readDocument(
  buffer: Buffer,
  mode: "auto" | "native" | "positioned" | "ocr",
  dual = false,
): Promise<PdfPage[][]> {
  const dir = await mkdtemp(join(tmpdir(), "ficha-pdf-")),
    pdf = join(dir, "document.pdf");
  const bin = (name: string) =>
    process.env[name.toUpperCase() + "_PATH"] || name;
  async function command(name: string, args: string[]) {
    try {
      return await exec(bin(name), args, {
        timeout: 90000,
        maxBuffer: 16 * 1024 * 1024,
        windowsHide: true,
      });
    } catch (error: any) {
      if (error.code === "ENOENT")
        throw new HttpError(
          503,
          `Leitura local: ${name} não encontrado. Execute npm run pdf:check e configure ${name.toUpperCase()}_PATH no .env.`,
        );
      throw new HttpError(
        422,
        `Não foi possível ler o PDF com ${name}. Verifique se está protegido, danificado ou excede o tempo de leitura.`,
      );
    }
  }
  try {
    await writeFile(pdf, buffer);
    const info = await command("pdfinfo", [pdf]),
      count = Number(info.stdout.match(/^Pages:\s*(\d+)/m)?.[1]);
    if (!count || count > 15)
      throw new HttpError(
        422,
        "Envie um PDF com até 15 páginas para leitura local.",
      );
    const variants: PdfPage[][] = dual ? [[], []] : [[]];
    for (let page = 1; page <= count; page++) {
      const native = await command("pdftotext", [
        "-f",
        String(page),
        "-l",
        String(page),
        mode === "positioned" ? "-bbox-layout" : "-layout",
        pdf,
        "-",
      ]);
      const ocr =
        mode === "ocr" ||
        (mode === "auto" &&
          (native.stdout.replace(/\s/g, "").length < 80 ||
            (native.stdout.match(/\d[.,]\d{2}\b/g)?.length ?? 0) < 3));
      if (!ocr) {
        variants.forEach((p) =>
          p.push({
            ...(mode === "positioned"
              ? positionedNativePage(native.stdout)
              : { text: native.stdout }),
            page,
            ocr: false,
          }),
        );
        continue;
      }
      const image = join(dir, "page-" + page);
      await command("pdftoppm", [
        "-f",
        String(page),
        "-l",
        String(page),
        "-singlefile",
        "-r",
        "300",
        "-png",
        pdf,
        image,
      ]);
      for (let pass = 0; pass < variants.length; pass++) {
        const output = image + "-" + pass;
        await command("tesseract", [
          image + ".png",
          output,
          "-l",
          "eng",
          "--psm",
          pass === 0 ? "3" : "6",
          "-c",
          "preserve_interword_spaces=1",
          "-c",
          "tessedit_create_tsv=1",
        ]);
        const words = readTsv(await readFile(output + ".tsv", "utf8"));
        let cropIndex = 0;
        const checked = await confirmOcrNumbers(
          words,
          async (word) => {
            const base = output + "-cell-" + cropIndex++;
            const expected = pdfAmounts(
              normalizeOcrDecimals(word.text).text,
            )[0];
            const readings: FocusedReading[] = [],
              rendered = new Set<number>();
            for (const [dpi, psm, padding, whitelist] of [
              [450, 7, 5, false],
              [600, 8, 10, true],
              [600, 13, 10, true],
            ] as const) {
              const crop = base + "-" + dpi,
                scale = dpi / 300;
              if (!rendered.has(dpi)) {
                await command("pdftoppm", [
                  "-f",
                  String(page),
                  "-l",
                  String(page),
                  "-singlefile",
                  "-r",
                  String(dpi),
                  "-x",
                  String(
                    Math.max(0, Math.floor((word.left - padding) * scale)),
                  ),
                  "-y",
                  String(Math.max(0, Math.floor((word.top - padding) * scale))),
                  "-W",
                  String(Math.ceil((word.width + padding * 2) * scale)),
                  "-H",
                  String(Math.ceil((word.height + padding * 2) * scale)),
                  "-png",
                  pdf,
                  crop,
                ]);
                rendered.add(dpi);
              }
              const target = crop + "-" + psm;
              await command("tesseract", [
                crop + ".png",
                target,
                "-l",
                "eng",
                "--psm",
                String(psm),
                ...(whitelist
                  ? ["-c", "tessedit_char_whitelist=0123456789.,-"]
                  : []),
                "-c",
                "tessedit_create_tsv=1",
              ]);
              const cell = readTsv(await readFile(target + ".tsv", "utf8"));
              const values = pdfAmounts(
                normalizeOcrDecimals(cell.map((w) => w.text).join("")).text,
              );
              if (values.length === 1 && cell.length)
                readings.push({
                  source: dpi + "-" + psm,
                  value: values[0],
                  confidence: Math.min(...cell.map((w) => w.confidence)),
                });
              const checked = selectFocusedConfirmation(
                expected,
                word.confidence,
                readings,
              );
              if (checked) return checked;
            }
            return null;
          },
          12,
          true,
        );
        const layout = layoutOcr(checked.words);
        variants[pass].push({
          ...layout,
          page,
          ocr: true,
          focused_confirmations: checked.confirmed,
        });
      }
    }
    return variants;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
export async function readLocalPdf(
  buffer: Buffer,
  forceOcr = false,
): Promise<PdfPage[]> {
  return (await readDocument(buffer, forceOcr ? "ocr" : "auto"))[0];
}
export async function readNativePdf(buffer: Buffer): Promise<PdfPage[]> {
  return (await readDocument(buffer, "native"))[0];
}
export async function readPositionedPdf(buffer: Buffer): Promise<PdfPage[]> {
  return (await readDocument(buffer, "positioned"))[0];
}
export async function readOcrPdfVariants(buffer: Buffer): Promise<PdfPage[][]> {
  return readDocument(buffer, "ocr", true);
}
