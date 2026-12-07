import {
  BrowserFolderReader,
  FolderLocator,
  monthFolderMatches,
  months,
  normalized,
  type FolderReader,
  type ReadDirectoryHandle,
} from "./files";
import type { CompanyPlan, RobotApi, RobotPeriod, RunControl } from "./import";
export interface FolderWriter extends FolderReader {
  canWrite: true;
  mkdir(path: string[]): Promise<void>;
  writeFile(path: string[], bytes: Uint8Array): Promise<void>;
}
const validPath = (parts: string[]) => {
  if (
    !parts.length ||
    parts.some((p) => !p || p === "." || p === ".." || /[\\/\x00-\x1f]/.test(p))
  )
    throw Error("Caminho de arquivo inválido.");
};
export class BrowserFolderWriter
  extends BrowserFolderReader
  implements FolderWriter
{
  readonly canWrite = true as const;
  constructor(root: ReadDirectoryHandle) {
    super(root);
  }
  async mkdir(path: string[]) {
    validPath(path);
    await (
      await this.directory(path.slice(0, -1))
    ).getDirectoryHandle(path.at(-1)!, { create: true });
  }
  async writeFile(path: string[], bytes: Uint8Array) {
    validPath(path);
    const handle = await (
      await this.directory(path.slice(0, -1))
    ).getFileHandle(path.at(-1)!, { create: true });
    if (!handle.createWritable)
      throw Error(
        "O navegador não disponibilizou gravação nesta pasta. Autorize leitura e gravação novamente.",
      );
    const stream = await handle.createWritable({ mode: "exclusive" });
    try {
      await stream.write(
        new Blob([bytes.slice().buffer as ArrayBuffer], {
          type: "application/pdf",
        }),
      );
      await stream.close();
    } catch (error) {
      try {
        await stream.abort?.();
      } catch {}
      throw error;
    }
  }
}
export const writableFolder = (
  reader: FolderReader | null,
): reader is FolderWriter =>
  !!reader &&
  (reader as any).canWrite === true &&
  typeof (reader as any).writeFile === "function";
export async function bytesHash(bytes: Uint8Array) {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    bytes.slice().buffer as ArrayBuffer,
  );
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
async function child(
  writer: FolderWriter,
  parent: string[],
  matches: (name: string) => boolean,
  createName: string,
) {
  const matchesList = (await writer.list(parent)).filter(
    (e) => e.kind === "directory" && matches(e.name),
  );
  if (matchesList.length > 1)
    throw Error(
      "Mais de uma pasta possível para " +
        createName +
        ". Confira o destino antes de gravar.",
    );
  if (matchesList.length) return [...parent, matchesList[0].name];
  const next = [...parent, createName];
  await writer.mkdir(next);
  return next;
}
export async function reportFolder(
  writer: FolderWriter,
  code: string,
  period: RobotPeriod,
) {
  const company = await new FolderLocator(
    writer,
    period.year,
    period.month,
  ).company(code);
  const fiscal = await child(
    writer,
    company,
    (n) => normalized(n) === "fiscal",
    "FISCAL",
  );
  const tax = await child(
    writer,
    fiscal,
    (n) => ["apuracao", "apuracoes"].includes(normalized(n)),
    "APURACAO",
  );
  return child(
    writer,
    tax,
    (n) => monthFolderMatches(n, period.month),
    `${String(period.month).padStart(2, "0")} ${months[period.month - 1]}`,
  );
}
async function existing(writer: FolderReader, path: string[]) {
  try {
    return await writer.file(path);
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError")
      return null;
    throw error;
  }
}
export async function writeFicha(
  writer: FolderWriter,
  path: string[],
  artifact: any,
) {
  if (!/^Ficha-Gestao-[^\\/]+-\d{4}-\d{2}\.pdf$/.test(artifact.filename))
    throw Error("Nome do PDF recebido é inválido.");
  const bytes = Uint8Array.from(atob(artifact.pdf_base64), (c: string) =>
    c.charCodeAt(0),
  );
  if (
    new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-" ||
    (await bytesHash(bytes)) !== artifact.sha256
  )
    throw Error("O PDF recebido não passou na verificação de integridade.");
  const filePath = [...path, artifact.filename];
  const old = await existing(writer, filePath);
  let backupPath: string[] | undefined;
  if (old) {
    const previous = new Uint8Array(await old.arrayBuffer()),
      hash = await bytesHash(previous);
    if (hash === artifact.sha256)
      return { relative_path: filePath.join("/"), unchanged: true };
    const backups = await child(
      writer,
      path,
      (n) => n === "FICHAS_ANTERIORES",
      "FICHAS_ANTERIORES",
    );
    const name = artifact.filename.replace(
      /\.pdf$/,
      `_anterior_${hash.slice(0, 16)}.pdf`,
    );
    backupPath = [...backups, name];
    const backup = await existing(writer, backupPath);
    if (backup) {
      if (
        (await bytesHash(new Uint8Array(await backup.arrayBuffer()))) !== hash
      )
        throw Error(
          "O arquivo de versão anterior não corresponde ao PDF atual. Gravação interrompida.",
        );
    } else {
      await writer.writeFile(backupPath, previous);
      if (
        (await bytesHash(
          new Uint8Array(await (await writer.file(backupPath)).arrayBuffer()),
        )) !== hash
      )
        throw Error("Não foi possível confirmar a cópia do PDF anterior.");
    }
  }
  await writer.writeFile(filePath, bytes);
  const saved = new Uint8Array(
    await (await writer.file(filePath)).arrayBuffer(),
  );
  if ((await bytesHash(saved)) !== artifact.sha256)
    throw Error(
      "O PDF gravado difere do recebido. Confira a unidade de rede e gere novamente.",
    );
  return {
    relative_path: filePath.join("/"),
    backup: backupPath?.join("/"),
    unchanged: false,
  };
}
export interface ArchiveResult {
  state: "validating" | "writing" | "saved" | "review" | "error" | "pending";
  financial_saved: boolean;
  message: string;
  issues?: string[];
  relative_path?: string;
  root_label?: string;
  source_version?: number;
  backup?: string;
  supplements?: { zero: string[]; copied: string[] };
}
export async function archivePlan(
  plan: CompanyPlan,
  writer: FolderWriter,
  period: RobotPeriod,
  api: RobotApi,
  control: RunControl,
  update: () => void = () => {},
) {
  if (!plan.competencyId || control.stopped) return;
  plan.automaticAttempted = true;
  plan.archive = {
    state: "validating",
    financial_saved: false,
    message: "Validando valores e preparando a ficha…",
  };
  update();
  try {
    const detail = await api("/competencies/" + plan.competencyId);
    const c = detail.competency;
    if (
      c.company_id !== plan.company.id ||
      c.year !== period.year ||
      c.month !== period.month
    )
      throw Error(
        "A competência não corresponde à empresa, ano e mês selecionados.",
      );
    const route = ["conferida", "fechada"].includes(c.status)
      ? "prepare-ficha-pdf"
      : "auto-save";
    const result = await api(`/competencies/${c.id}/${route}`, {
      method: "POST",
      body: JSON.stringify({ version: c.version }),
    });
    if (!result.saved) {
      plan.archive = {
        state: "review",
        financial_saved: false,
        message:
          "Não foi possível concluir o salvamento automático desta ficha.",
        issues: result.issues,
      };
      plan.summary = plan.archive.message;
      return;
    }
    const artifact = result.artifact;
    plan.archive = {
      state: "writing",
      financial_saved: true,
      source_version: result.version,
      supplements: artifact.supplements,
      message: "Valores salvos; gravando PDF na pasta da empresa…",
    };
    update();
    if (control.stopped) {
      plan.archive.state = "pending";
      plan.archive.message =
        "Valores salvos. Gravação do PDF interrompida; gere novamente para continuar.";
      plan.summary = plan.archive.message;
      return;
    }
    // Recheck the financial version immediately before writing to the network drive.
    const live = await api("/competencies/" + c.id);
    if (live.competency.version !== result.version)
      throw Error(
        "A competência mudou antes da gravação. Gere a ficha novamente.",
      );
    const target = await reportFolder(
      writer,
      plan.company.internal_code,
      period,
    );
    if (control.stopped) {
      plan.archive.state = "pending";
      plan.archive.message =
        "Valores salvos. Gravação do PDF interrompida; gere novamente para continuar.";
      plan.summary = plan.archive.message;
      return;
    }
    const output = await writeFicha(writer, target, artifact);
    const acknowledged = await api(`/competencies/${c.id}/ficha-pdf-receipt`, {
      method: "POST",
      body: JSON.stringify({
        version: result.version,
        generation_id: artifact.generation_id,
        sha256: artifact.sha256,
        root_label: writer.name,
        relative_path: output.relative_path,
      }),
    });
    if (!acknowledged.ok)
      throw Error(
        "O PDF foi gravado, mas a confirmação não foi registrada. Gere novamente para concluir.",
      );
    plan.archive = {
      state: "saved",
      financial_saved: true,
      source_version: result.version,
      supplements: artifact.supplements,
      root_label: writer.name,
      relative_path: output.relative_path,
      backup: output.backup,
      message: output.unchanged
        ? "PDF já atualizado na pasta; gravação confirmada."
        : "Valores salvos e PDF gravado na pasta da empresa.",
    };
    plan.reviewReady = false;
    plan.summary = plan.archive.message;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Falha ao gravar o PDF.";
    plan.archive = {
      ...plan.archive!,
      state: "error",
      message:
        (plan.archive?.financial_saved
          ? "Valores salvos; PDF pendente. "
          : "Automação pendente. ") + message,
    };
    plan.summary = plan.archive.message;
  } finally {
    update();
  }
}
