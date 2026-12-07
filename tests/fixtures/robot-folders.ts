import type { FolderReader, FolderEntry } from "../../src/robot/files.js";
export class ExampleFolders implements FolderReader {
  name = "2026";
  files = new Map<string, File>();
  directories = new Set<string>([""]);
  reads: string[] = [];
  folder(path: string) {
    const parts = path.split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++)
      this.directories.add(parts.slice(0, i).join("/"));
    return this;
  }
  add(path: string, body = "%PDF-example") {
    const parts = path.split("/");
    this.folder(parts.slice(0, -1).join("/"));
    this.files.set(
      path,
      new File([body], parts.at(-1)!, { type: "application/pdf" }),
    );
    return this;
  }
  async list(path: string[]): Promise<FolderEntry[]> {
    const parent = path.join("/");
    if (!this.directories.has(parent))
      throw new DOMException("Unavailable", "NotFoundError");
    const prefix = parent ? parent + "/" : "";
    const result = new Map<string, FolderEntry>();
    for (const [keys, kind] of [
      [this.directories.keys(), "directory"],
      [this.files.keys(), "file"],
    ] as const) {
      for (const key of keys) {
        if (!key.startsWith(prefix) || key === parent) continue;
        const rest = key.slice(prefix.length);
        if (!rest.includes("/")) result.set(rest, { name: rest, kind });
      }
    }
    return [...result.values()];
  }
  async file(path: string[]) {
    const key = path.join("/");
    this.reads.push(key);
    const result = this.files.get(key);
    if (!result) throw new DOMException("Unavailable", "NotFoundError");
    return result;
  }
}
export function completeFolders() {
  return new ExampleFolders()
    .add(
      "00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE ICMS.pdf",
    )
    .add(
      "00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE PIS E COFINS.pdf",
    )
    .add("00812 - EMPRESA FICTICIA/DPTO PESSOAL/FOLHA/AGOSTO/RESUMO GERAL.pdf");
}
