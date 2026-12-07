import { documentExtractionQuality } from "../../shared/extraction-quality";
import type { ArchiveResult } from "./archive";
import { isRectifiedDas } from "../../shared/document-selection";
import { requiredTypes, isSimples } from "../../shared/domain";
import {
  FolderLocator,
  readableError,
  validPdf,
  type FolderReader,
  type LocatedDocument,
} from "./files";
export interface Company {
  id: string;
  internal_code: string;
  legal_name: string;
  is_active: boolean;
  default_tax_regime: string;
  has_ipi: boolean;
  ipi_review_required?: boolean;
}
export type RobotDocument = Omit<LocatedDocument, "state"> & {
  state:
    | LocatedDocument["state"]
    | "existing"
    | "uploaded"
    | "error"
    | "not_applicable";
  replaceRectified?: boolean;
  reread?: boolean;
};
export interface CompanyPlan {
  company: Company;
  competencyId?: string;
  documents: RobotDocument[];
  problem: string;
  preserved: boolean;
  uploaded: number;
  processed?: boolean;
  reviewReady?: boolean;
  reading: boolean;
  summary: string;
  archive?: ArchiveResult;
  automaticAttempted?: boolean;
}
export type RobotApi = (route: string, options?: RequestInit) => Promise<any>;
export interface RunControl {
  stopped: boolean;
}
export interface RobotPeriod {
  year: number;
  month: number;
}
export interface PreviewResult {
  period: RobotPeriod;
  plans: CompanyPlan[];
}
function dataOptions(body: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(body) };
}
function protectedCompetency(c: any) {
  return ["conferida", "fechada"].includes(c.status);
}
async function locateDocuments(
  locator: FolderLocator,
  co: Company,
  detail: any,
): Promise<RobotDocument[]> {
  const c = detail?.competency;
  const docs = detail?.documents || [];
  const simples = isSimples(c?.tax_regime || co.default_tax_regime);
  const types = simples
    ? ["icms", "das"]
    : requiredTypes(
        c ? c.ipi_applicable : co.has_ipi,
        c?.tax_regime || co.default_tax_regime,
        docs,
      );
  const scanTypes = types.filter(
    (type) =>
      simples ||
      !docs.some((d: any) => d.document_type === type && d.current_version_id),
  );
  let located: LocatedDocument[] = [];
  if (scanTypes.length) {
    try {
      located = await locator.documents(
        await locator.company(co.internal_code),
        scanTypes,
      );
    } catch (error) {
      located = scanTypes.map((type) => ({
        type,
        state: "missing",
        absence: "unavailable",
        message: readableError(error),
      }));
    }
  }
  return types.map((type) => {
    const current = docs.find((d: any) => d.document_type === type);
    const found = located.find((d) => d.type === type);
    if (
      simples &&
      type === "icms" &&
      current?.status === "nao_se_aplica" &&
      found?.state === "found"
    )
      return found;
    if (current?.current_version_id) {
      if (
        simples &&
        type === "das" &&
        found?.state === "found" &&
        isRectifiedDas(found.path!.at(-1)!) &&
        !isRectifiedDas(current.original_filename || "")
      )
        return {
          ...found,
          replaceRectified: true,
          message:
            "DAS retificado localizado; substituirá o normal. Valores conferidos serão preservados para revisão.",
        };
      const quality = documentExtractionQuality(current, c.tax_regime);
      const reread =
        current.status !== "conferido" &&
        !["queued", "running"].includes(current.job?.status) &&
        ((quality?.state !== undefined && quality.state !== "complete") ||
          current.job?.status === "error" ||
          current.processing_error);
      return {
        type,
        state: "existing",
        reread: !!reread,
        message: reread
          ? "Anexo presente, mas faltam valores. Será relido automaticamente."
          : "Já anexado; será preservado.",
      };
    }
    if (simples && type === "icms" && found?.absence === "absent")
      return {
        ...found,
        state: "not_applicable",
        message:
          "Sem PDF ICMS na pasta do mês; será marcado Não se aplica / não possui.",
      };
    return (
      found || {
        type,
        state: "missing",
        absence: "unavailable",
        message: "Não foi possível verificar a pasta do mês.",
      }
    );
  });
}
export async function previewBatch(
  reader: FolderReader,
  companies: Company[],
  period: RobotPeriod,
  api: RobotApi,
  control: RunControl,
  update: (plans: CompanyPlan[]) => void = () => {},
): Promise<PreviewResult> {
  const locator = new FolderLocator(reader, period.year, period.month);
  const competencies = await api("/competencies?year=" + period.year);
  const plans: CompanyPlan[] = [];
  for (const co of companies) {
    if (control.stopped) break;
    const plan: CompanyPlan = {
      company: { ...co },
      documents: [],
      problem: "",
      preserved: false,
      uploaded: 0,
      reading: false,
      summary: "Prévia",
    };
    plans.push(plan);
    try {
      if (!co.is_active) throw Error("Empresa inativa: não será processada.");
      const existing = competencies.find(
        (c: any) => c.company_id === co.id && c.month === period.month,
      );
      const detail = existing
        ? await api("/competencies/" + existing.id)
        : null;
      const c = detail?.competency;
      plan.competencyId = c?.id;
      if (c && protectedCompetency(c)) {
        plan.preserved = true;
        plan.summary = "Competência conferida/fechada preservada.";
      } else {
        if (!c && co.ipi_review_required && !isSimples(co.default_tax_regime))
          throw Error("Defina o IPI no cadastro antes de abrir a competência.");
        plan.documents = await locateDocuments(locator, co, detail);
        plan.summary = plan.documents.some((d) =>
          ["missing", "ambiguous"].includes(d.state),
        )
          ? "Há documentos pendentes; os localizados podem ser enviados."
          : "Pronta para iniciar";
      }
    } catch (error) {
      plan.problem = readableError(error);
      plan.summary = "Revisão necessária";
    }
    update([...plans]);
  }
  return { period: { ...period }, plans };
}
async function findCompetency(
  api: RobotApi,
  companyId: string,
  period: RobotPeriod,
) {
  return (await api("/competencies?year=" + period.year)).find(
    (c: any) => c.company_id === companyId && c.month === period.month,
  );
}
export async function uploadBatch(
  preview: PreviewResult,
  reader: FolderReader,
  api: RobotApi,
  control: RunControl,
  update: () => void = () => {},
) {
  const liveCompanies: Company[] = await api("/companies");
  const currentCompetencies = new Map<string, any>(
    (await api("/competencies?year=" + preview.period.year))
      .filter((c: any) => c.month === preview.period.month)
      .map((c: any) => [c.company_id, c]),
  );
  const locator = new FolderLocator(
    reader,
    preview.period.year,
    preview.period.month,
  );
  for (const plan of preview.plans) {
    if (control.stopped) break;
    if (plan.preserved || plan.problem) continue;
    if (!liveCompanies.some((c) => c.id === plan.company.id && c.is_active)) {
      plan.problem =
        "Empresa inativa ou excluída. Atualize o cadastro antes de processar.";
      plan.summary = "Revisão necessária";
      update();
      continue;
    }
    plan.summary = "Preparando competência…";
    update();
    try {
      let current = plan.competencyId
        ? { id: plan.competencyId }
        : currentCompetencies.get(plan.company.id);
      if (!current) {
        try {
          current = await api(
            "/competencies",
            dataOptions({ company_id: plan.company.id, ...preview.period }),
          );
        } catch (error) {
          // A lost response or a concurrent run may have created it. Never create duplicates.
          current = await findCompetency(api, plan.company.id, preview.period);
          if (!current) throw error;
        }
      }
      plan.competencyId = current.id;
      let detail = await api("/competencies/" + current.id);
      if (protectedCompetency(detail.competency)) {
        plan.preserved = true;
        plan.summary = "Competência conferida/fechada preservada.";
        update();
        continue;
      }
      if (detail.needs_simples_setup) {
        await api(
          "/competencies/" + current.id + "/prepare-simples",
          dataOptions({ version: detail.competency.version }),
        );
        detail = await api("/competencies/" + current.id);
      }
      await api(
        "/competencies/" + current.id + "/copy-previous-values",
        dataOptions({ automatic: true }),
      );
      detail = await api("/competencies/" + current.id);
      if (isSimples(detail.competency.tax_regime))
        plan.documents = await locateDocuments(locator, plan.company, detail);
      const types = isSimples(detail.competency.tax_regime)
        ? ["icms", "das"]
        : requiredTypes(
            detail.competency.ipi_applicable,
            detail.competency.tax_regime,
            detail.documents,
          );
      if (types.some((type) => !plan.documents.some((d) => d.type === type)))
        throw Error("Os documentos exigidos mudaram. Gere uma nova prévia.");
      for (const doc of plan.documents) {
        if (control.stopped) break;
        if (!types.includes(doc.type)) continue;
        if (!["found", "not_applicable"].includes(doc.state) && !doc.reread)
          continue;
        try {
          detail = await api("/competencies/" + current.id);
          if (protectedCompetency(detail.competency)) {
            plan.preserved = true;
            plan.summary = "Conferência/fechamento preservado.";
            break;
          }
          const currentDoc = detail.documents.find(
            (d: any) => d.document_type === doc.type,
          );
          if (
            doc.reread &&
            currentDoc?.current_version_id &&
            currentDoc.status !== "nao_se_aplica"
          ) {
            const quality = documentExtractionQuality(
              currentDoc,
              detail.competency.tax_regime,
            );
            if (
              currentDoc.status !== "conferido" &&
              quality?.state !== "complete" &&
              !["queued", "running"].includes(currentDoc.job?.status)
            )
              await api(
                "/documents/" + currentDoc.id + "/process",
                dataOptions({
                  version: detail.competency.version,
                  document_version: currentDoc.current_version_id,
                }),
              );
            doc.reread = false;
            doc.message = "Releitura solicitada; aguarde os valores.";
            continue;
          }
          const replaceRectified =
            doc.type === "das" &&
            isSimples(detail.competency.tax_regime) &&
            isRectifiedDas(doc.path?.at(-1) || "") &&
            currentDoc?.current_version_id &&
            !isRectifiedDas(currentDoc.original_filename || "");
          const reactivateIcms =
            doc.type === "icms" &&
            isSimples(detail.competency.tax_regime) &&
            currentDoc?.status === "nao_se_aplica" &&
            doc.state === "found";
          if (
            currentDoc?.current_version_id &&
            !replaceRectified &&
            !reactivateIcms
          ) {
            doc.state = "existing";
            doc.message = "Já anexado; preservado.";
            continue;
          }
          if (!currentDoc)
            throw Error("Documento não disponível. Gere nova prévia.");
          if (doc.state === "not_applicable") {
            const result = await api(
              `/competencies/${current.id}/icms-applicability`,
              dataOptions({
                version: detail.competency.version,
                applicable: false,
                automatic: true,
              }),
            );
            doc.state = "existing";
            doc.message = result.skipped
              ? "Anexo/conferência preservado no servidor."
              : "Não se aplica / não possui: PDF ausente na pasta do mês. Confira Compras manualmente.";
            continue;
          }
          if (!doc.path) continue;
          if (currentDoc.status === "nao_se_aplica") {
            if (!reactivateIcms) continue;
          }
          const file = await validPdf(reader, doc.path);
          if (control.stopped) break;
          const body = new FormData();
          body.append("file", file, file.name);
          body.append("version", String(detail.competency.version));
          body.append("document_version", currentDoc.current_version_id || "");
          if (replaceRectified) body.append("replace_with_rectified", "true");
          if (reactivateIcms) body.append("activate_if_waived", "true");
          body.append("only_if_missing", "true");
          plan.summary = "Enviando " + doc.type.toUpperCase() + "…";
          update();
          const result = await api(
            `/competencies/${current.id}/documents/${doc.type}`,
            { method: "POST", body },
          );
          doc.state = result.skipped ? "existing" : "uploaded";
          doc.message = result.skipped
            ? "Anexo/conferência preservado no servidor."
            : "Enviado para leitura; aguarde o resultado.";
          if (!result.skipped) plan.uploaded++;
        } catch (error) {
          doc.state = "error";
          doc.message = readableError(error);
        }
        update();
      }
      plan.summary = control.stopped
        ? "Envio interrompido; PDFs já recebidos continuam na fila."
        : plan.preserved
          ? "Competência preservada"
          : "Consultando leitura dos PDFs…";
    } catch (error) {
      plan.problem = readableError(error);
      plan.summary = "Revisão necessária";
    }
    update();
  }
}
export function applyRobotStatus(plan: CompanyPlan, current: any) {
  if (plan.archive?.state === "saved" && current) {
    if (
      current.version !== undefined &&
      current.version !== plan.archive.source_version
    ) {
      plan.archive.state = "pending";
      plan.archive.message =
        "A competência mudou depois da gravação; gere novamente o PDF.";
    }
    plan.reading = false;
    plan.summary = plan.archive.message;
    return;
  }
  if (plan.preserved || plan.problem) return;
  if (!current || current.deleted) {
    plan.problem = "Competência excluída ou indisponível.";
    plan.summary = "Revisão necessária";
    plan.reading = false;
    return;
  }
  const docs = current.documents || [];
  const required = requiredTypes(
    current.ipi_applicable,
    current.tax_regime,
    docs,
  );
  const needed = required.map((type) =>
    docs.find((d: any) => d.document_type === type),
  );
  plan.reading = needed.some(
    (d) => d && ["queued", "running"].includes(d.job_status),
  );
  const issues = needed.some(
    (d) =>
      !d?.current_version_id ||
      !["aguardando_conferencia", "conferido"].includes(d.status) ||
      ["error", "cancelled"].includes(d.job_status),
  );
  const incomplete = needed.some(
    (d) =>
      d?.status !== "conferido" &&
      documentExtractionQuality(d, current.tax_regime)?.state &&
      documentExtractionQuality(d, current.tax_regime)?.state !== "complete",
  );
  plan.reviewReady = !plan.reading && !issues && !protectedCompetency(current);
  plan.processed = !plan.reading && !issues && !incomplete;
  if (plan.reading) plan.summary = "Lendo PDFs…";
  else if (protectedCompetency(current)) {
    plan.preserved = true;
    plan.summary = "Competência conferida/fechada preservada.";
  } else if (issues)
    plan.summary =
      "Revisão necessária: há documentos ausentes, divergência ou falha.";
  else if (incomplete)
    plan.summary =
      "Leitura parcial ou sem valores: revisão necessária na Conferência.";
  else plan.summary = "Documentos processados. Falta a conferência manual.";
  for (const d of plan.documents) {
    const row = docs.find((x: any) => x.document_type === d.type);
    if (!row) continue;
    if (!required.includes(d.type) && row.status === "nao_se_aplica") {
      d.state = "existing";
      d.message = "Não se aplica nesta competência; dispensa preservada.";
      continue;
    }
    if (!row.current_version_id) continue;
    // A manual upload/dispensation can resolve an earlier preview issue while
    // the batch runs. Completion always follows the current server document.
    if (d.state !== "uploaded") {
      d.state = "existing";
      d.path = undefined;
      d.candidates = undefined;
    }
    d.message =
      row.job_status === "error"
        ? row.job_message || "Erro na leitura"
        : row.status === "divergencia"
          ? "Divergência: confira empresa, competência e tipo."
          : ["queued", "running"].includes(row.job_status)
            ? "Na fila / em leitura"
            : row.status === "conferido"
              ? "Conferência anterior preservada"
              : row.status === "aguardando_conferencia"
                ? documentExtractionQuality(row, current.tax_regime)?.message ||
                  "Leitura concluída; falta conferência manual"
                : row.status.replaceAll("_", " ");
  }
}
