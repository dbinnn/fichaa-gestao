import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FolderLocator,
  companyFolderMatches,
  monthFolderMatches,
  documentNameMatches,
  validPdf,
} from "../src/robot/files.js";
import { applyRobotStatus, type CompanyPlan } from "../src/robot/import.js";
import { completeFolders, ExampleFolders } from "./fixtures/robot-folders.js";

test("DAS: retificado tem prioridade sobre normal; normal é alternativa e dois retificados exigem revisão", async () => {
  const path = "812 - EXEMPLO/FISCAL/APURACAO/AGOSTO/";
  const locate = async (reader: ExampleFolders) => {
    const locator = new FolderLocator(reader, 2026, 8);
    return (await locator.documents(await locator.company("812"), ["das"]))[0];
  };
  const reader = new ExampleFolders().add(path + "CONFERENCIA DAS.pdf");
  assert.equal((await locate(reader)).path?.at(-1), "CONFERENCIA DAS.pdf");
  reader.add(path + "Conferência DAS RETIFICADA.pdf");
  assert.equal(
    (await locate(reader)).path?.at(-1),
    "Conferência DAS RETIFICADA.pdf",
  );
  reader.add(path + "CONFERENCIA DAS RETIFICADA (1).pdf");
  const ambiguous = await locate(reader);
  assert.equal(ambiguous.state, "ambiguous");
  assert.equal(ambiguous.candidates?.length, 2);
  assert.equal(
    ambiguous.candidates?.some((n) => n.endsWith("/CONFERENCIA DAS.pdf")),
    false,
  );
});
test("ICMS: ausência comprovada é distinta de pasta inacessível, pasta ausente e nome de PDF não reconhecido", async () => {
  const root = "812 - EXEMPLO/FISCAL/APURACAO/AGOSTO";
  const check = async (reader: ExampleFolders) => {
    const locator = new FolderLocator(reader, 2026, 8);
    return (await locator.documents(["812 - EXEMPLO"], ["icms"]))[0];
  };
  assert.equal(
    (await check(new ExampleFolders().folder(root))).absence,
    "absent",
  );
  assert.equal((await check(new ExampleFolders())).absence, "unavailable");
  assert.equal(
    (await check(new ExampleFolders().add(root + "/RELATORIO ICMS.pdf")))
      .absence,
    "unrecognized",
  );
  const denied = new ExampleFolders();
  denied.list = async () => {
    throw new DOMException("Denied", "NotAllowedError");
  };
  assert.equal((await check(denied)).absence, "unavailable");
});

test("Robô: localiza os três PDFs por código, ano e mês, preservando caminhos reais e sem ler arquivos na prévia", async () => {
  const folders = completeFolders().add(
    "8120 - OUTRA EMPRESA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE ICMS.pdf",
  );
  const locator = new FolderLocator(folders, 2026, 8);
  const company = await locator.company("812");
  assert.equal(company[0], "00812 - EMPRESA FICTICIA");
  const documents = await locator.documents(company, [
    "icms",
    "pis_cofins",
    "cpp",
  ]);
  assert.deepEqual(
    documents.map((d) => d.state),
    ["found", "found", "found"],
  );
  assert.match(
    documents[2].path!.join("/"),
    /DPTO PESSOAL\/FOLHA\/AGOSTO\/RESUMO GERAL.pdf$/,
  );
  assert.equal(folders.reads.length, 0);
  const file = await validPdf(folders, documents[0].path!);
  assert.equal(file.name, "APURACAO DE ICMS.pdf");
  assert.equal(folders.reads.length, 1);
});
test("Robô: códigos próximos e anos/meses conflitantes nunca são usados como alternativa", async () => {
  assert.equal(companyFolderMatches("8120 - OUTRA", "812"), false);
  assert.equal(companyFolderMatches("000812 - NOME ABREVIADO", "812"), true);
  for (const name of ["08 AGOSTO", "08 - Agosto", "AGOSTO", "08"])
    assert.equal(monthFolderMatches(name, 8), true, name);
  for (const name of ["09 SETEMBRO", "08 SETEMBRO", "09 AGOSTO", "SETEMBRO"])
    assert.equal(monthFolderMatches(name, 8), false, name);
  const folders = completeFolders();
  await assert.rejects(
    new FolderLocator(folders, 2025, 8).company("812"),
    /Ano 2025/,
  );
  await assert.rejects(
    new FolderLocator(folders, 2026, 9)
      .documents(["00812 - EMPRESA FICTICIA"], ["icms"])
      .then((d) => {
        if (d[0].state === "missing") throw Error(d[0].message);
      }),
    /pasta não encontrada/,
  );
  folders.name = "RAIZ";
  const withYear = new ExampleFolders();
  withYear.name = "RAIZ";
  withYear.add(
    "2026/00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE ICMS.pdf",
  );
  assert.deepEqual(await new FolderLocator(withYear, 2026, 8).company("812"), [
    "2026",
    "00812 - EMPRESA FICTICIA",
  ]);
});
test("Robô: pasta duplicada e PDFs duplicados exigem revisão; ausência de CPP não impede localizar ICMS", async () => {
  const folders = completeFolders().folder("812 - SEGUNDA PASTA");
  await assert.rejects(
    new FolderLocator(folders, 2026, 8).company("812"),
    /mais de uma pasta/,
  );
  const duplicated = completeFolders().add(
    "00812 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/APURACAO DE ICMS (1).pdf",
  );
  const loc = new FolderLocator(duplicated, 2026, 8);
  const docs = await loc.documents(await loc.company("812"), ["icms", "ipi"]);
  assert.equal(docs[0].state, "ambiguous");
  assert.equal(docs[0].candidates?.length, 2);
  assert.equal(docs[1].state, "missing");
  const fiscal = new ExampleFolders().add(
    "812 - EXEMPLO/FISCAL/APURAÇÃO/08 - AGOSTO/APURAÇÃO DE ICMS.PDF",
  );
  const scan = new FolderLocator(fiscal, 2026, 8);
  assert.deepEqual(
    (await scan.documents(await scan.company("812"), ["icms", "cpp"])).map(
      (d) => d.state,
    ),
    ["found", "missing"],
  );
  assert.equal(documentNameMatches("CONFERÊNCIAS DAS.pdf", "das"), true);
  assert.equal(documentNameMatches("RESUMO GERAL.pdf", "icms"), false);
});
test("CPP: com RESUMO GERAL e RESUMO DA FOLHA juntos, somente o relatório exato é selecionado", async () => {
  const folder = "00812 - EMPRESA FICTICIA/DPTO PESSOAL/FOLHA/AGOSTO/";
  const reader = completeFolders()
    .add(folder + "RESUMO DA FOLHA.pdf")
    .add(folder + "RESUMO GERAL DA FOLHA.pdf")
    .add(folder + "RESUMO GERAL (1).pdf");
  const locator = new FolderLocator(reader, 2026, 8);
  const [cpp] = await locator.documents(await locator.company("812"), ["cpp"]);
  assert.equal(cpp.state, "found");
  assert.equal(cpp.path?.at(-1), "RESUMO GERAL.pdf");
  assert.equal(cpp.candidates, undefined);
  assert.equal(documentNameMatches("resumo geral.PDF", "cpp"), true);
  assert.equal(documentNameMatches(" RESUMO  GERAL.pdf ", "cpp"), true);
  for (const name of [
    "RESUMO DA FOLHA.pdf",
    "RESUMO GERAL DA FOLHA.pdf",
    "RESUMO GERAL (1).pdf",
    "RESUMO GERAL ANTERIOR.pdf",
    "RESUMO GERAL.xlsx",
  ])
    assert.equal(documentNameMatches(name, "cpp"), false, name);
});
test("CPP: sem RESUMO GERAL, outros resumos não são usados como alternativa", async () => {
  const reader = new ExampleFolders().add(
    "812 - EMPRESA FICTICIA/DPTO PESSOAL/FOLHA/AGOSTO/RESUMO DA FOLHA.pdf",
  );
  const locator = new FolderLocator(reader, 2026, 8);
  const [cpp] = await locator.documents(await locator.company("812"), ["cpp"]);
  assert.equal(cpp.state, "missing");
  assert.equal(cpp.path, undefined);
  assert.match(cpp.message, /RESUMO GERAL.pdf não encontrado/);
  assert.equal(reader.reads.length, 0);
});
test("Robô: PDFs inválidos e grandes são recusados antes do upload", async () => {
  const f = new ExampleFolders().add("bad.pdf", "not a pdf");
  await assert.rejects(validPdf(f, ["bad.pdf"]), /não é um PDF válido/);
  f.files.set(
    "large.pdf",
    new File([new Uint8Array(20 * 1024 * 1024 + 1)], "large.pdf"),
  );
  await assert.rejects(validPdf(f, ["large.pdf"]), /maior que 20 MB/);
});
test("Robô: alerta aguarda fim da fila e distingue falta de PDF, divergência, falha e dispensa do ICMS", () => {
  const plan = (): CompanyPlan => ({
    company: {
      id: "test",
      internal_code: "812",
      legal_name: "Empresa fictícia",
      is_active: true,
      default_tax_regime: "simples_nacional",
      has_ipi: false,
    },
    competencyId: "c",
    documents: [],
    problem: "",
    preserved: false,
    uploaded: 0,
    reading: false,
    summary: "",
  });
  const p = plan();
  p.documents = [
    { type: "icms", state: "missing", message: "Ausente na prévia" },
    {
      type: "das",
      state: "error",
      message: "Falha inicial resolvida por outro usuário",
    },
  ];
  const current = {
    tax_regime: "simples_nacional",
    ipi_applicable: false,
    status: "aguardando_conferencia",
    documents: [
      {
        document_type: "icms",
        status: "nao_se_aplica",
        current_version_id: null,
      },
      {
        document_type: "das",
        status: "processando",
        current_version_id: "v",
        job_status: "running",
      },
    ],
  };
  applyRobotStatus(p, current);
  assert.equal(p.reading, true);
  assert.equal(p.processed, false);
  current.documents[1].job_status = "done";
  current.documents[1].status = "aguardando_conferencia";
  applyRobotStatus(p, current);
  assert.equal(p.reading, false);
  assert.equal(p.documents[0].state, "existing");
  assert.match(p.documents[0].message, /dispensa preservada/);
  assert.equal(p.documents[1].state, "existing");
  assert.equal(
    p.summary,
    "Documentos processados. Falta a conferência manual.",
  );
  for (const status of [
    "divergencia",
    "erro",
    "processando",
    "enviado",
    "pendente",
  ]) {
    current.documents[1].status = status;
    applyRobotStatus(p, current);
    assert.match(p.summary, /Revisão necessária/);
  }
  const deleted = plan();
  applyRobotStatus(deleted, undefined);
  assert.match(deleted.problem, /excluída/);
});
