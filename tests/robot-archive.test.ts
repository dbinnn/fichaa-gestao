import { test } from "node:test";
import assert from "node:assert/strict";
import { ExampleFolders } from "./fixtures/robot-folders.js";
import {
  reportFolder,
  writeFicha,
  bytesHash,
  archivePlan,
  BrowserFolderWriter,
  type FolderWriter,
} from "../src/robot/archive.js";
import { type CompanyPlan, type RobotApi } from "../src/robot/import.js";
class WritableFolders extends ExampleFolders implements FolderWriter {
  canWrite = true as const;
  writes: string[] = [];
  async mkdir(path: string[]) {
    this.folder(path.join("/"));
  }
  async writeFile(path: string[], bytes: Uint8Array) {
    this.writes.push(path.join("/"));
    this.files.set(
      path.join("/"),
      new File([bytes.slice().buffer], path.at(-1)!),
    );
  }
}
const period = { year: 2026, month: 8 };
const folder = "00812 - EMPRESA FICTICIA/FISCAL/APURACAO/AGOSTO";
async function artifact(body = "%PDF-ficha-atual") {
  const bytes = new TextEncoder().encode(body);
  return {
    filename: "Ficha-Gestao-812-2026-08.pdf",
    sha256: await bytesHash(bytes),
    pdf_base64: btoa(body),
    generation_id: "ficticio",
  };
}
function plan(): CompanyPlan {
  return {
    company: {
      id: "co",
      internal_code: "812",
      legal_name: "EMPRESA FICTICIA",
      is_active: true,
      default_tax_regime: "simples_nacional",
      has_ipi: false,
    },
    competencyId: "c",
    problem: "",
    documents: [],
    uploaded: 0,
    preserved: false,
    reading: false,
    summary: "",
  };
}
async function apiFixture(status = "aguardando_conferencia") {
  const a = await artifact(),
    calls: string[] = [];
  const api: RobotApi = async (route) => {
    calls.push(route);
    if (route.endsWith("/auto-save") || route.endsWith("/prepare-ficha-pdf"))
      return { saved: true, version: 2, artifact: a };
    if (route.endsWith("/ficha-pdf-receipt")) return { ok: true };
    return {
      competency: {
        id: "c",
        company_id: "co",
        year: 2026,
        month: 8,
        version: calls.length === 1 ? 1 : 2,
        status,
      },
    };
  };
  return { api, calls, a };
}
test("Destino: reutiliza a pasta do mês e o código com zeros; cria só as subpastas faltantes da empresa correta", async () => {
  const writer = new WritableFolders().folder(folder);
  assert.deepEqual(
    await reportFolder(writer, "812", period),
    folder.split("/"),
  );
  const root = new WritableFolders();
  root.name = "REDE";
  root.folder("2026/812 - EXEMPLO");
  assert.equal(
    (await reportFolder(root, "812", period)).join("/"),
    "2026/812 - EXEMPLO/FISCAL/APURACAO/08 AGOSTO",
  );
  await assert.rejects(
    reportFolder(root, "813", period),
    /pasta não encontrada/i,
  );
  assert.equal(
    [...root.directories].some((p) => p.includes("813")),
    false,
  );
  writer.folder("812 - OUTRA PASTA");
  await assert.rejects(
    reportFolder(writer, "812", period),
    /mais de uma pasta/i,
  );
});
test("PDF: confere bytes recebidos e relidos; repetição idêntica não sobrescreve nem duplica", async () => {
  const writer = new WritableFolders().folder(folder),
    a = await artifact();
  const result = await writeFicha(writer, folder.split("/"), a);
  assert.equal(result.unchanged, false);
  assert.equal(
    (await writeFicha(writer, folder.split("/"), a)).unchanged,
    true,
  );
  assert.equal(writer.writes.length, 1);
  await assert.rejects(
    writeFicha(writer, folder.split("/"), { ...a, sha256: "0".repeat(64) }),
    /integridade/,
  );
  await assert.rejects(
    writeFicha(writer, folder.split("/"), await artifact("texto")),
    /integridade/,
  );
});
test("PDF: preserva versão anterior verificada antes de substituir; falha no backup mantém o original", async () => {
  const writer = new WritableFolders().add(
    folder + "/Ficha-Gestao-812-2026-08.pdf",
    "%PDF-anterior",
  );
  const result = await writeFicha(writer, folder.split("/"), await artifact());
  assert.ok(result.backup?.includes("FICHAS_ANTERIORES/"));
  assert.equal(await writer.files.get(result.backup!)!.text(), "%PDF-anterior");
  assert.equal(writer.writes[0], result.backup);
  const denied = new WritableFolders().add(
    folder + "/Ficha-Gestao-812-2026-08.pdf",
    "%PDF-anterior",
  );
  denied.writeFile = async () => {
    throw new DOMException("Sem permissão", "NotAllowedError");
  };
  await assert.rejects(
    writeFicha(denied, folder.split("/"), await artifact()),
    /Sem permissão/,
  );
  assert.equal(
    await denied.files.get(folder + "/Ficha-Gestao-812-2026-08.pdf")!.text(),
    "%PDF-anterior",
  );
});
test("PDF: arquivo corrompido ao gravar é falha, sem recibo de sucesso", async () => {
  const writer = new WritableFolders().folder(folder);
  writer.writeFile = async (path) => {
    writer.add(path.join("/"), "%PDF-corrompido");
  };
  const p = plan(),
    mock = await apiFixture();
  await archivePlan(p, writer, period, mock.api, { stopped: false });
  assert.equal(p.archive?.state, "error");
  assert.equal(p.archive?.financial_saved, true);
  assert.match(p.archive!.message, /PDF pendente.*difere do recebido/);
  assert.equal(
    mock.calls.some((c) => c.endsWith("receipt")),
    false,
  );
});
test("Lote automático: salva, grava e confirma recibo; competência já confirmada apenas gera PDF", async () => {
  for (const status of ["aguardando_conferencia", "conferida", "fechada"]) {
    const writer = new WritableFolders().folder(folder),
      mock = await apiFixture(status),
      p = plan();
    await archivePlan(p, writer, period, mock.api, { stopped: false });
    assert.equal(p.archive?.state, "saved");
    assert.equal(
      mock.calls[1],
      "/competencies/c/" +
        (status === "aguardando_conferencia"
          ? "auto-save"
          : "prepare-ficha-pdf"),
    );
    assert.ok(mock.calls.at(-1)!.endsWith("/ficha-pdf-receipt"));
  }
});
test("Lote automático: pendências de validação não geram arquivo, empresa errada não é processada e versão alterada não grava", async () => {
  const writer = new WritableFolders().folder(folder),
    mock = await apiFixture();
  const p = plan();
  await archivePlan(
    p,
    writer,
    period,
    async (route, options) =>
      route.endsWith("auto-save")
        ? { saved: false, issues: ["Despesas ausentes"] }
        : mock.api(route, options),
    { stopped: false },
  );
  assert.equal(p.archive?.state, "review");
  assert.deepEqual(p.archive?.issues, ["Despesas ausentes"]);
  assert.equal(writer.writes.length, 0);
  const other = plan();
  other.company.id = "outra";
  await archivePlan(other, writer, period, mock.api, { stopped: false });
  assert.match(other.archive!.message, /não corresponde/);
  const changed = plan();
  await archivePlan(
    changed,
    writer,
    period,
    async (route, options) => {
      const result = await mock.api(route, options);
      if (result.competency) result.competency.version = 99;
      return result;
    },
    { stopped: false },
  );
  assert.match(changed.archive!.message, /mudou antes da gravação/);
  assert.equal(writer.writes.length, 0);
});
test("Lote automático: pausa após salvar mantém PDF pendente; falha no recibo permite repetir sem nova leitura", async () => {
  const writer = new WritableFolders().folder(folder),
    control = { stopped: false },
    mock = await apiFixture();
  const p = plan();
  await archivePlan(
    p,
    writer,
    period,
    async (route, options) => {
      const result = await mock.api(route, options);
      if (route.endsWith("auto-save")) control.stopped = true;
      return result;
    },
    control,
  );
  assert.equal(p.archive?.state, "pending");
  assert.equal(p.archive?.financial_saved, true);
  assert.equal(writer.writes.length, 0);
  const retry = await apiFixture("conferida");
  await archivePlan(
    p,
    writer,
    period,
    async (route, options) => {
      if (route.endsWith("receipt")) throw Error("Sem conexão");
      return retry.api(route, options);
    },
    { stopped: false },
  );
  assert.equal(p.archive?.state, "error");
  assert.match(p.archive!.message, /Valores salvos; PDF pendente/);
  await archivePlan(p, writer, period, (await apiFixture("conferida")).api, {
    stopped: false,
  });
  assert.equal(p.archive?.state, "saved");
  assert.equal(writer.writes.length, 1);
});
test("Adaptador do navegador: gravação exclusiva só termina após close; falha aborta o arquivo temporário", async () => {
  const events: string[] = [];
  const handle: any = {
    name: "2026",
    getFileHandle: async (_: string, options: any) => {
      assert.equal(options.create, true);
      return {
        createWritable: async (options: any) => {
          assert.equal(options.mode, "exclusive");
          return {
            write: async () => {
              events.push("write");
            },
            close: async () => {
              events.push("close");
            },
            abort: async () => {
              events.push("abort");
            },
          };
        },
      };
    },
  };
  await new BrowserFolderWriter(handle).writeFile(
    ["ficha.pdf"],
    new Uint8Array([1]),
  );
  assert.deepEqual(events, ["write", "close"]);
  handle.getFileHandle = async () => ({
    createWritable: async () => ({
      write: async () => {
        throw Error("Rede indisponível");
      },
      close: async () => {
        events.push("close");
      },
      abort: async () => {
        events.push("abort");
      },
    }),
  });
  await assert.rejects(
    new BrowserFolderWriter(handle).writeFile(
      ["ficha.pdf"],
      new Uint8Array([1]),
    ),
    /Rede indisponível/,
  );
  assert.equal(events.at(-1), "abort");
  await assert.rejects(
    new BrowserFolderWriter(handle).writeFile(
      ["..", "ficha.pdf"],
      new Uint8Array([1]),
    ),
    /inválido/,
  );
});
