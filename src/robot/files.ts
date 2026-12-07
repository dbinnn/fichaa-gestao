import {
  preferredDocumentFiles,
  isDasReportFilename,
} from "../../shared/document-selection";
// Read-only adapter. No network credentials, command execution, or filesystem writes.
export interface FolderEntry {
  name: string;
  kind: "directory" | "file";
}
export interface FolderReader {
  name: string;
  list(path: string[]): Promise<FolderEntry[]>;
  file(path: string[]): Promise<File>;
}
export interface ReadDirectoryHandle {
  name: string;
  entries(): AsyncIterableIterator<[string, FolderEntry]>;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<ReadDirectoryHandle>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<{
    getFile(): Promise<File>;
    createWritable?(options?: {
      mode?: "exclusive";
    }): Promise<{
      write(data: Blob): Promise<void>;
      close(): Promise<void>;
      abort?(): Promise<void>;
    }>;
  }>;
}
export class BrowserFolderReader implements FolderReader {
  readonly name: string;
  constructor(protected root: ReadDirectoryHandle) {
    this.name = root.name;
  }
  protected async directory(path: string[]) {
    let current = this.root;
    for (const name of path) current = await current.getDirectoryHandle(name);
    return current;
  }
  async list(path: string[]) {
    const rows: FolderEntry[] = [];
    for await (const [name, entry] of (await this.directory(path)).entries())
      rows.push({ name, kind: entry.kind });
    return rows;
  }
  async file(path: string[]) {
    if (!path.length) throw Error("Arquivo não informado.");
    return (
      await (
        await this.directory(path.slice(0, -1))
      ).getFileHandle(path.at(-1)!)
    ).getFile();
  }
}
export const months = [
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
export const docLabels: Record<string, string> = {
  icms: "ICMS",
  pis_cofins: "PIS/COFINS",
  cpp: "CPP",
  ipi: "IPI",
  das: "DAS",
};
export function normalized(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
export function companyFolderMatches(folder: string, code: string) {
  const clean = code.trim();
  if (/^\d+$/.test(clean)) {
    const prefix = folder.match(/^(\d+)(?:\s*[-_.]\s*|\s+|$)/);
    return (
      !!prefix &&
      prefix[1].replace(/^0+(?=\d)/, "") === clean.replace(/^0+(?=\d)/, "")
    );
  }
  const a = normalized(folder),
    b = normalized(clean);
  return !!b && (a === b || a.startsWith(b + " "));
}
export function monthFolderMatches(folder: string, month: number) {
  const name = normalized(folder);
  const monthWords = months.map(normalized);
  const words = name.split(" ");
  const named = monthWords.filter((m) => words.includes(m));
  const number = name.match(/^(\d{1,2})(?:\s|$)/);
  if (named.some((m) => m !== monthWords[month - 1])) return false;
  if (number && Number(number[1]) !== month) return false;
  return named.includes(monthWords[month - 1]) || !!number;
}
const aliases: Record<string, string[]> = {
  icms: [
    "apuracao de icms",
    "apuracao do icms",
    "apuracao icms",
    "icms",
    "registro de apuracao do icms",
    "demonstrativo de apuracao do icms",
    "apuracao mensal de icms",
  ],
  pis_cofins: [
    "apuracao de pis e cofins",
    "apuracao do pis e cofins",
    "apuracao pis e cofins",
    "apuracao de pis cofins",
    "apuracao pis cofins",
  ],
  ipi: ["apuracao de ipi", "apuracao do ipi", "apuracao ipi"],
  das: [
    "conferencia das",
    "conferencias das",
    "conferencia de das",
    "conferencias de das",
    "conferencia do das",
    "conferencias do das",
    "apuracao das",
    "apuracao do simples nacional",
  ],
};
export function documentNameMatches(filename: string, type: string) {
  if (type === "das") return isDasReportFilename(filename);
  // CPP must come from this exact report. Other payroll summaries and copies
  // are different documents, even when their names share the same prefix.
  if (type === "cpp")
    return (
      filename.trim().replace(/\s+/g, " ").toLowerCase() === "resumo geral.pdf"
    );
  if (!/\.pdf$/i.test(filename)) return false;
  const stem = normalized(filename.replace(/\.pdf$/i, ""));
  return (aliases[type] || []).some(
    (a) => stem === a || stem.startsWith(a + " "),
  );
}
export type LocatedDocument = {
  type: string;
  state: "found" | "missing" | "ambiguous";
  path?: string[];
  message: string;
  candidates?: string[];
  absence?: "absent" | "unavailable" | "unrecognized";
};
class MissingDocumentFolder extends Error {}
export class FolderLocator {
  private cache = new Map<string, Promise<FolderEntry[]>>();
  constructor(
    private reader: FolderReader,
    private year: number,
    private month: number,
  ) {
    if (
      !Number.isInteger(year) ||
      year < 2000 ||
      year > 2200 ||
      !Number.isInteger(month) ||
      month < 1 ||
      month > 12
    )
      throw Error("Ano ou mês inválido.");
  }
  private list(path: string[]) {
    const key = JSON.stringify(path);
    if (!this.cache.has(key)) this.cache.set(key, this.reader.list(path));
    return this.cache.get(key)!;
  }
  private async child(
    path: string[],
    match: (name: string) => boolean,
    label: string,
  ) {
    const found = (await this.list(path)).filter(
      (e) => e.kind === "directory" && match(e.name),
    );
    if (!found.length)
      throw new MissingDocumentFolder(label + ": pasta não encontrada.");
    if (found.length > 1)
      throw Error(
        label + ": há mais de uma pasta possível. Confira manualmente.",
      );
    return [...path, found[0].name];
  }
  async company(code: string) {
    const yearPath =
      this.reader.name === String(this.year)
        ? []
        : await this.child(
            [],
            (n) => n === String(this.year),
            "Ano " + this.year,
          );
    return this.child(
      yearPath,
      (n) => companyFolderMatches(n, code),
      "Empresa " + code,
    );
  }
  async documents(
    companyPath: string[],
    types: string[],
  ): Promise<LocatedDocument[]> {
    const paths = new Map<string, Promise<string[]>>();
    const documentFolder = (type: string) => {
      const kind = type === "cpp" ? "payroll" : "tax";
      if (!paths.has(kind))
        paths.set(
          kind,
          (async () => {
            let p = companyPath;
            if (kind === "payroll") {
              p = await this.child(
                p,
                (n) =>
                  [
                    "dpto pessoal",
                    "depto pessoal",
                    "departamento pessoal",
                    "dp",
                  ].includes(normalized(n)),
                "Departamento pessoal",
              );
              p = await this.child(
                p,
                (n) => normalized(n) === "folha",
                "Folha",
              );
            } else {
              p = await this.child(
                p,
                (n) => normalized(n) === "fiscal",
                "Fiscal",
              );
              p = await this.child(
                p,
                (n) => ["apuracao", "apuracoes"].includes(normalized(n)),
                "Apuração",
              );
            }
            return this.child(
              p,
              (n) => monthFolderMatches(n, this.month),
              "Mês " + months[this.month - 1],
            );
          })(),
        );
      return paths.get(kind)!;
    };
    const results: LocatedDocument[] = [];
    for (const type of types) {
      try {
        const folder = await documentFolder(type);
        const entries = await this.list(folder);
        const candidates = preferredDocumentFiles(
          type,
          entries.filter(
            (e) => e.kind === "file" && documentNameMatches(e.name, type),
          ),
        );
        const uncertainIcms =
          type === "icms" &&
          entries.some(
            (e) =>
              e.kind === "file" &&
              /\.pdf$/i.test(e.name) &&
              /\bicms\b/.test(normalized(e.name)),
          );
        if (candidates.length === 1)
          results.push({
            type,
            state: "found",
            path: [...folder, candidates[0].name],
            message: "PDF localizado",
          });
        else if (!candidates.length)
          results.push({
            type,
            state: "missing",
            absence: uncertainIcms ? "unrecognized" : "absent",
            message: uncertainIcms
              ? "Há PDF com ICMS no nome, mas o modelo não foi reconhecido. Confira manualmente."
              : type === "cpp"
                ? "RESUMO GERAL.pdf não encontrado na pasta do mês."
                : "PDF não encontrado na pasta do mês.",
          });
        else
          results.push({
            type,
            state: "ambiguous",
            message: "Mais de um PDF possível; escolha o correto manualmente.",
            candidates: candidates.map((e) => [...folder, e.name].join("/")),
          });
      } catch (error) {
        results.push({
          type,
          state: "missing",
          absence:
            error instanceof MissingDocumentFolder ? "absent" : "unavailable",
          message: readableError(error),
        });
      }
    }
    return results;
  }
}
export function readableError(error: unknown) {
  if (
    error instanceof DOMException &&
    ["NotAllowedError", "SecurityError"].includes(error.name)
  )
    return "Acesso à pasta não autorizado. Selecione a pasta novamente.";
  if (error instanceof DOMException && error.name === "NotFoundError")
    return "Pasta ou arquivo indisponível. Confira a rede/VPN e o mapeamento.";
  return error instanceof Error ? error.message : "Falha ao acessar o arquivo.";
}
export async function validPdf(reader: FolderReader, path: string[]) {
  const file = await reader.file(path);
  if (file.size > 20 * 1024 * 1024)
    throw Error(
      "PDF maior que 20 MB. Anexe manualmente após reduzir o arquivo.",
    );
  if ((await file.slice(0, 5).text()) !== "%PDF-")
    throw Error("O arquivo localizado não é um PDF válido.");
  return file;
}
