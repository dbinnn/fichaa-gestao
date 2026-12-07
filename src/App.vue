<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from "vue";
import { api, auth, configured } from "./api";
import { documentExtractionQuality } from "../shared/extraction-quality";
import CompanyImport from "./components/CompanyImport.vue";
import DocumentRobot from "./components/DocumentRobot.vue";
import {
  readingState,
  verifySavedValues,
  type SavedValue,
} from "./review-flow";
import {
  reportHeader,
  monthlyChartSvg,
  monthlyChartRows,
  chartSeriesFor,
  monthNames,
} from "../shared/report-layout";
import {
  fields,
  allFields,
  fieldsFor,
  isSimples,
  reportRegime,
  taxColumnsFor,
  labels,
  groups,
  manual,
  money,
  report,
  sum,
  requiredTypes,
  icmsNotApplicable,
  taxSummary,
  percent,
} from "../shared/domain";
const documentRobot = ref<InstanceType<typeof DocumentRobot> | null>(null);
const me = ref<any>(null),
  page = ref("dashboard"),
  tab = ref("Visão geral"),
  busy = ref(false),
  error = ref(""),
  notice = ref(""),
  email = ref(""),
  password = ref(""),
  recovery = ref(false);
const companies = ref<any[]>([]),
  profiles = ref<any[]>([]),
  deletedProfiles = ref<any[]>([]),
  competencies = ref<any[]>([]),
  detail = ref<any>(null),
  annual = ref<any>(null),
  editor = ref<any>(null),
  createMonth = ref(false);
const now = new Date();
const year = ref(now.getFullYear()),
  month = ref(now.getMonth() + 1),
  search = ref(""),
  status = ref(""),
  regime = ref(""),
  responsible = ref(""),
  supervisor = ref(""),
  reportCompany = ref("");
const draft = ref<Record<string, string>>({}),
  notes = ref<Record<string, string>>({}),
  dirty = ref(false),
  remoteChange = ref(false);
const autoReviewId = ref("");
const reviewQueue = ref<string[]>([]);
watch(page, (value) => {
  if (value !== "competency") autoReviewId.value = "";
});
let channel: any;
const human = (s: string) => s?.replaceAll("_", " ") || "—";
const date = (s: string) => (s ? new Date(s).toLocaleString("pt-BR") : "—");
const admin = computed(() => me.value?.role === "administrador"),
  elevated = computed(() =>
    ["administrador", "supervisor"].includes(me.value?.role),
  );
const simplesCompetency = computed(() =>
  isSimples(detail.value?.competency.tax_regime),
);
const conferenceFields = computed(() =>
  fieldsFor(detail.value?.competency.tax_regime),
);
const withoutIcms = computed(
  () =>
    detail.value?.documents.some((d: any) =>
      icmsNotApplicable(detail.value?.competency.tax_regime, d),
    ) ?? false,
);
const closed = computed(() => detail.value?.competency.status === "fechada");
const filtered = computed(() =>
  competencies.value.filter(
    (c) =>
      (!month.value || c.month === Number(month.value)) &&
      (!status.value || c.status === status.value) &&
      (!regime.value || c.tax_regime === regime.value) &&
      (!responsible.value ||
        (responsible.value === "none"
          ? !c.responsible_user_id
          : c.responsible_user_id === responsible.value)) &&
      (!supervisor.value || c.supervisor_user_id === supervisor.value) &&
      `${c.legal_name} ${c.cnpj} ${c.internal_code}`
        .toLowerCase()
        .includes(search.value.toLowerCase()),
  ),
);
const statuses = [
  "aguardando_documentos",
  "em_preenchimento",
  "aguardando_conferencia",
  "conferida",
  "fechada",
  "divergencia",
];
const regimes = ["lucro_real", "lucro_presumido", "simples_nacional", "outros"];
const types = ["icms", "ipi", "pis_cofins", "cpp", "das"];
const tabs = [
  "Visão geral",
  "Documentos",
  "Conferência",
  "Ficha Gestão",
  "Histórico",
];
const notStarted = computed(
  () =>
    companies.value.filter(
      (c) =>
        c.is_active &&
        !competencies.value.some(
          (k) => k.company_id === c.id && k.month === Number(month.value),
        ),
    ).length,
);
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  notice.value = "";
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Falha inesperada.";
  } finally {
    busy.value = false;
  }
}
async function refresh() {
  const [co, p, c, dp] = await Promise.all([
    api("/companies"),
    api("/profiles"),
    api("/competencies?year=" + year.value),
    admin.value ? api("/profiles/deleted") : Promise.resolve([]),
  ]);
  companies.value = co;
  profiles.value = p;
  deletedProfiles.value = dp;
  competencies.value = c;
}
async function start() {
  me.value = await api("/me");
  await refresh();
  channel = auth!
    .channel("fiscal-shared")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "competencies" },
      () => {
        refresh().catch(() => {});
        if (page.value === "reports" && reportCompany.value)
          loadReport().catch(() => {});
        if (detail.value) remoteChange.value = true;
      },
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "companies" },
      () => refresh().catch(() => {}),
    )
    .subscribe();
}
async function login() {
  await run(async () => {
    const { error: e } = await auth!.auth.signInWithPassword({
      email: email.value,
      password: password.value,
    });
    if (e) throw Error("E-mail ou senha inválidos.");
    password.value = "";
    await start();
  });
}
async function reset() {
  await run(async () => {
    if (!email.value) throw Error("Informe seu e-mail.");
    const { error: e } = await auth!.auth.resetPasswordForEmail(email.value, {
      redirectTo: location.origin,
    });
    if (e) throw e;
    notice.value =
      "Se o e-mail estiver cadastrado, você receberá as instruções de recuperação.";
  });
}
async function updatePassword() {
  await run(async () => {
    if (password.value.length < 12)
      throw Error("Use uma senha com pelo menos 12 caracteres.");
    const { error: e } = await auth!.auth.updateUser({
      password: password.value,
    });
    if (e) throw e;
    recovery.value = false;
    password.value = "";
    await start();
  });
}
async function logout() {
  await auth?.auth.signOut();
  if (channel) await auth?.removeChannel(channel);
  me.value = null;
  detail.value = null;
  companies.value = [];
  profiles.value = [];
  deletedProfiles.value = [];
  userDeletion.value = null;
  competencies.value = [];
  annual.value = null;
  page.value = "dashboard";
  reviewQueue.value = [];
  autoReviewId.value = "";
}
function applyDetail(next: any) {
  detail.value = next;
  draft.value = Object.fromEntries(
    allFields.map((key) => [
      key,
      next.values.find((v: any) => v.field_key === key)?.confirmed_value ?? "",
    ]),
  );
  notes.value = Object.fromEntries(
    next.values.map((v: any) => [v.field_key, v.notes ?? ""]),
  );
  dirty.value = false;
  remoteChange.value = false;
}
async function open(id: string, background = false) {
  if (
    background &&
    (busy.value ||
      dirty.value ||
      page.value !== "competency" ||
      detail.value?.competency.id !== id)
  )
    return;
  if (dirty.value && !confirm("Descartar alterações ainda não salvas?")) return;
  if (detail.value?.competency.id !== id) {
    closePreview();
    tab.value = "Visão geral";
    autoReviewId.value = "";
  }
  let next = await api("/competencies/" + id);
  if (next.needs_simples_setup && !background) {
    await api("/competencies/" + id + "/prepare-simples", {
      method: "POST",
      body: JSON.stringify({ version: next.competency.version }),
    });
    next = await api("/competencies/" + id);
  }
  if (
    background &&
    (page.value !== "competency" ||
      detail.value?.competency.id !== id ||
      dirty.value ||
      busy.value)
  )
    return;
  applyDetail(next);
  page.value = "competency";
}
const ipiSelection = ref("no");
function editCompany(c?: any) {
  ipiSelection.value = c?.ipi_review_required
    ? "pending"
    : c?.has_ipi
      ? "yes"
      : "no";
  editor.value = c
    ? { ...c }
    : {
        internal_code: "",
        legal_name: "",
        trade_name: "",
        cnpj: "",
        default_tax_regime: "lucro_presumido",
        has_ipi: false,
        responsible_user_id: null,
        supervisor_user_id: null,
        margin_reference: null,
        tax_load_reference: null,
        is_active: true,
      };
}
async function saveCompany() {
  await run(async () => {
    const b = {
      ...editor.value,
      has_ipi: ipiSelection.value === "yes",
      ipi_review_required: ipiSelection.value === "pending",
    };
    await api("/companies" + (b.id ? "/" + b.id : ""), {
      method: b.id ? "PUT" : "POST",
      body: JSON.stringify(b),
    });
    editor.value = null;
    await refresh();
    notice.value = "Empresa salva.";
  });
}
const newUser = ref<any>(null);
async function saveUser() {
  await run(async () => {
    await api("/profiles", {
      method: "POST",
      body: JSON.stringify(newUser.value),
    });
    newUser.value = null;
    await refresh();
    notice.value =
      "Usuário cadastrado. Oriente a troca da senha no primeiro acesso.";
  });
}
const newCompany = ref("");
const newCompanySearch = ref(""),
  newMonthIpiChoice = ref("");
const newMonthCompany = computed(() =>
  companies.value.find((c) => c.id === newCompany.value),
);
const companySearchText = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const monthCompanies = computed(() =>
  companies.value
    .filter(
      (c) =>
        c.is_active &&
        (!newCompanySearch.value ||
          companySearchText(
            `${c.internal_code} ${c.legal_name} ${c.cnpj}`,
          ).includes(companySearchText(newCompanySearch.value))),
    )
    .sort((a, b) =>
      String(a.internal_code).localeCompare(String(b.internal_code), "pt-BR", {
        numeric: true,
      }),
    ),
);
watch(newCompany, () => {
  newMonthIpiChoice.value = "";
});
function startMonth(c?: any) {
  newCompanySearch.value = "";
  newCompany.value = c?.id || "";
  newMonthIpiChoice.value = "";
  error.value = "";
  createMonth.value = true;
}
async function addMonth() {
  await run(async () => {
    const selected = newMonthCompany.value;
    if (!selected) throw Error("Selecione uma empresa ativa.");
    if (
      !isSimples(selected.default_tax_regime) &&
      selected.ipi_review_required &&
      (!admin.value || !newMonthIpiChoice.value)
    )
      throw Error(
        "Confirme a aplicabilidade do IPI desta empresa para abrir a competência.",
      );
    const c = await api("/competencies", {
      method: "POST",
      body: JSON.stringify({
        company_id: newCompany.value,
        year: Number(year.value),
        month: Number(month.value),
        ...(!isSimples(selected.default_tax_regime) &&
        selected.ipi_review_required
          ? {
              confirm_company_ipi: newMonthIpiChoice.value === "yes",
              company_version: selected.version,
            }
          : {}),
      }),
    });
    createMonth.value = false;
    await refresh();
    await open(c.id);
  });
}
function confirmNoServices() {
  if (closed.value || busy.value) return;
  draft.value.vendas_servicos = "0.00";
  const note =
    "Receita de serviços zero confirmada pelo usuário na conferência.";
  notes.value.vendas_servicos = notes.value.vendas_servicos
    ? notes.value.vendas_servicos + "\n" + note
    : note;
  dirty.value = true;
  notice.value =
    "Receita de serviços marcada como zero. Revise e clique em Salvar e conferir valores.";
}
function confirmNoPurchases() {
  if (closed.value || busy.value) return;
  draft.value.compras = "0.00";
  notes.value.compras = [
    notes.value.compras,
    "Compras zero confirmadas pelo usuário; competência sem relatório ICMS.",
  ]
    .filter(Boolean)
    .join("\n");
  dirty.value = true;
  notice.value = "Compras marcadas como zero. Revise e salve a conferência.";
}
async function saveAndShowFicha(values: SavedValue[]) {
  const c = { ...detail.value.competency };
  await api("/competencies/" + c.id + "/values", {
    method: "PUT",
    body: JSON.stringify({ version: c.version, values }),
  });
  const saved = await verifySavedValues(api, c, values);
  if (page.value === "competency" && detail.value?.competency.id === c.id) {
    applyDetail(saved.detail);
    annual.value = saved.annual;
    reportCompany.value = c.company_id;
    year.value = c.year;
    exportMonth.value = c.month;
    autoReviewId.value = "";
    tab.value = "Ficha Gestão";
  }
  notice.value =
    "Valores gravados e conferidos na tabela da Ficha Gestão. " +
    (saved.detail.pending.length
      ? "Ainda há pendências de documentos ou campos para concluir a competência."
      : "Competência pronta para confirmação.");
  await refresh();
}
async function saveValues() {
  await run(async () =>
    saveAndShowFicha(
      conferenceFields.value.map((key) => ({
        key,
        value: draft.value[key] === "" ? null : String(draft.value[key]),
        notes: notes.value[key] || "",
      })),
    ),
  );
}
async function saveSimplesCash() {
  await run(async () =>
    saveAndShowFicha([
      {
        key: "folga_caixa",
        value:
          draft.value.folga_caixa === ""
            ? null
            : String(draft.value.folga_caixa),
        notes: notes.value.folga_caixa || "",
      },
    ]),
  );
}
async function copyPreviousValues() {
  if (dirty.value || closed.value) return;
  await run(async () => {
    const c = detail.value.competency;
    const result = await api(
      "/competencies/" + c.id + "/copy-previous-values",
      { method: "POST", body: JSON.stringify({ version: c.version }) },
    );
    await open(c.id);
    notice.value = result.copied.length
      ? `${result.copied.length} campo(s) copiado(s) de ${String(result.previous.month).padStart(2, "0")}/${result.previous.year}. Revise e salve os valores.`
      : "Nenhum campo vazio com valor conferido disponível no mês anterior desta empresa e regime.";
  });
}
async function openReview(id: string) {
  await open(id);
  if (detail.value?.competency.id !== id || page.value !== "competency") return;
  tab.value = "Conferência";
  autoReviewId.value = "";
  reviewQueue.value = reviewQueue.value.filter((cid) => cid !== id);
}
async function robotReady(ids: string[]) {
  reviewQueue.value = [...new Set([...reviewQueue.value, ...ids])];
  if (ids.length && page.value === "robot" && !dirty.value && !busy.value)
    await run(() => openReview(ids[0]));
}
const currentValues = computed<Record<string, string | null>>(() =>
  Object.fromEntries(
    (detail.value?.values || []).map((f: any) => [
      f.field_key,
      f.confirmed_value,
    ]),
  ),
);
const currentCalculation = computed(() =>
  report(currentValues.value, detail.value?.competency.tax_regime),
);
const currentTaxes = computed(() =>
  taxSummary(
    [{ values: currentValues.value }],
    detail.value?.competency.tax_regime,
  ),
);
async function copyPreviousCash() {
  if (closed.value) return;
  const competencyId = detail.value.competency.id;
  await run(async () => {
    const previous = await api(
      "/competencies/" + competencyId + "/previous-cash",
    );
    if (detail.value?.competency.id !== competencyId) return;
    draft.value.folga_caixa = previous.value;
    const period =
      String(previous.month).padStart(2, "0") + "/" + previous.year;
    const note = "Folga de caixa copiada de " + period + " desta empresa.";
    notes.value.folga_caixa = notes.value.folga_caixa
      ? notes.value.folga_caixa + "\n" + note
      : note;
    dirty.value = true;
    notice.value =
      "Folga de caixa de " +
      period +
      " copiada. Revise e clique em Salvar e conferir valores.";
  });
}
async function transition(action: string) {
  const reason = action === "reopen" ? prompt("Motivo da reabertura:") : "";
  if (action === "reopen" && !reason) return;
  await run(async () => {
    await api("/competencies/" + detail.value.competency.id + "/transition", {
      method: "POST",
      body: JSON.stringify({
        action,
        reason: reason || "",
        version: detail.value.competency.version,
      }),
    });
    await open(detail.value.competency.id);
    await refresh();
  });
}
async function ipi() {
  const reason = prompt("Justifique a alteração da aplicabilidade do IPI:");
  if (!reason) return;
  await run(async () => {
    await api("/competencies/" + detail.value.competency.id + "/ipi", {
      method: "POST",
      body: JSON.stringify({
        version: detail.value.competency.version,
        applicable: !detail.value.competency.ipi_applicable,
        reason,
      }),
    });
    await open(detail.value.competency.id);
  });
}
async function toggleIcms(d: any) {
  if (busy.value || closed.value || dirty.value) return;
  await run(async () => {
    const applicable = d.status === "nao_se_aplica";
    await api(
      "/competencies/" + detail.value.competency.id + "/icms-applicability",
      {
        method: "POST",
        body: JSON.stringify({
          version: detail.value.competency.version,
          applicable,
        }),
      },
    );
    await open(detail.value.competency.id);
    await refreshJobs();
    await refresh();
    notice.value = applicable
      ? "ICMS exigido novamente. Anexe ou reprocesse o relatório."
      : "ICMS marcado como não se aplica / não possui. Confira Compras manualmente.";
  });
}
async function attach(e: Event, type: string) {
  const input = e.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  await run(async () => {
    await uploadFile(file, type);
    notice.value =
      "PDF anexado e colocado na fila de leitura. Você pode continuar trabalhando.";
  });
  input.value = "";
}
async function uploadFile(file: File, type: string) {
  const cid = detail.value.competency.id;
  const form = new FormData();
  form.append("file", file);
  form.append("version", detail.value.competency.version);
  if (
    type === "icms" &&
    simplesCompetency.value &&
    detail.value.documents.find((d: any) => d.document_type === type)
      ?.status === "nao_se_aplica"
  )
    form.append("activate_if_waived", "true");
  form.append(
    "document_version",
    detail.value.documents.find((d: any) => d.document_type === type)
      ?.current_version_id || "",
  );
  await api("/competencies/" + cid + "/documents/" + type, {
    method: "POST",
    body: form,
  });
  await open(cid);
  autoReviewId.value = cid;
  await refreshJobs();
}
async function processDoc(d: any) {
  await run(async () => {
    await api("/documents/" + d.id + "/process", {
      method: "POST",
      body: JSON.stringify({
        version: detail.value.competency.version,
        document_version: d.current_version_id,
      }),
    });
    await open(detail.value.competency.id);
    autoReviewId.value = detail.value.competency.id;
    await refreshJobs();
    notice.value =
      "Leitura adicionada à fila. Os valores conferidos serão preservados como escolhas para revisão.";
  });
}
async function reviewDoc(d: any) {
  if (d.status === "divergencia" && !elevated.value) {
    error.value = "Divergência exige liberação pelo supervisor.";
    return;
  }
  const reason = prompt(
    d.status === "divergencia"
      ? "Liberação pelo supervisor: descreva a divergência e o motivo da aceitação (mínimo 10 caracteres). Valores divergentes não serão importados."
      : "Registre a conferência da empresa, competência e valores deste documento:",
  );
  if (!reason) return;
  await run(async () => {
    await api("/documents/" + d.id + "/review", {
      method: "POST",
      body: JSON.stringify({
        version: detail.value.competency.version,
        reason,
      }),
    });
    await open(detail.value.competency.id);
  });
}
const reviewAllBlocker = computed(() => {
  if (!detail.value) return "Abra uma competência.";
  if (closed.value) return "Reabra a competência antes de conferir.";
  if (dirty.value)
    return "Salve os valores da Conferência antes de confirmar os documentos.";
  const needed = requiredTypes(
    detail.value.competency.ipi_applicable,
    detail.value.competency.tax_regime,
    detail.value.documents,
  );
  const docs = needed.map((type) =>
    detail.value.documents.find((d: any) => d.document_type === type),
  );
  if (docs.some((d: any) => !d?.current_version_id))
    return "Anexe todos os PDFs obrigatórios desta competência.";
  if (
    docs.some(
      (d: any) =>
        d.status === "processando" ||
        ["queued", "running"].includes(jobForDoc(d)?.status),
    )
  )
    return "Aguarde todas as leituras terminarem.";
  if (docs.some((d: any) => d.status === "divergencia"))
    return "Resolva as divergências antes da conferência em conjunto.";
  if (docs.every((d: any) => d.status === "conferido"))
    return "Todos os documentos já estão conferidos.";
  return "";
});
async function reviewAllDocs() {
  if (reviewAllBlocker.value) return;
  const competencyId = detail.value.competency.id;
  await run(async () => {
    const needed = requiredTypes(
      detail.value.competency.ipi_applicable,
      detail.value.competency.tax_regime,
      detail.value.documents,
    );
    const result = await api(
      "/competencies/" + competencyId + "/review-documents",
      {
        method: "POST",
        body: JSON.stringify({
          version: detail.value.competency.version,
          documents: detail.value.documents
            .filter((d: any) => needed.includes(d.document_type))
            .map((d: any) => ({
              id: d.id,
              document_version: d.current_version_id,
            })),
        }),
      },
    );
    await open(competencyId);
    notice.value =
      result.reviewed +
      " documento(s) conferido(s). Agora confira e salve os valores na aba Conferência.";
  });
}
const preview = ref<any>(null);
function closePreview() {
  if (preview.value) URL.revokeObjectURL(preview.value.url);
  preview.value = null;
}
async function viewDoc(version: string, pageNumber = 1) {
  await run(async () => {
    const blob = await api("/documents/" + version + "/file");
    closePreview();
    preview.value = { url: URL.createObjectURL(blob), page: pageNumber };
  });
}
function evidence(v: any) {
  const version = v.has_suggestion
    ? v.suggested_document_version_id
    : v.source_document_version_id || v.suggested_document_version_id;
  const page =
    version === v.suggested_document_version_id
      ? v.suggested_page
      : Number(v.evidence?.match(/Página (\d+)/)?.[1]);
  viewDoc(version, page || 1);
}
async function loadReport() {
  annual.value = null;
  if (!reportCompany.value) return;
  annual.value = await api(
    "/reports/" + reportCompany.value + "/" + year.value,
  );
  page.value = "reports";
}
async function downloadPdf() {
  await run(async () => {
    const blob = await api(
      "/reports/" +
        reportCompany.value +
        "/" +
        year.value +
        "?format=pdf&month=" +
        exportMonth.value,
    );
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download =
      "Ficha-Gestao-" +
      year.value +
      (exportMonth.value
        ? "-" + String(exportMonth.value).padStart(2, "0")
        : "") +
      ".pdf";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
const annualRegime = computed(() =>
  annual.value
    ? reportRegime(annual.value.company, annual.value.months, exportMonth.value)
    : "",
);
const simpleReport = computed(() => isSimples(annualRegime.value));
const annualTaxColumns = computed(() => taxColumnsFor(annualRegime.value));
const annualChartRegime = computed(() =>
  annual.value ? reportRegime(annual.value.company, annual.value.months) : "",
);
const chartSeries = computed(() => chartSeriesFor(annualChartRegime.value));
const annualRows = computed(() =>
  Array.from({ length: 12 }, (_, i) => {
    const m = annual.value?.months.find((m: any) => m.month === i + 1);
    return {
      month: i + 1,
      status: m?.status,
      collaborator_name: m?.collaborator_name,
      values: m?.values || {},
      tax_regime: m?.tax_regime || annual.value?.company.default_tax_regime,
      calc: report(
        m?.values || {},
        m?.tax_regime || annual.value?.company.default_tax_regime,
      ),
      taxes: taxSummary(m ? [m] : [], annualRegime.value),
    };
  }).filter((r) => !exportMonth.value || r.month === exportMonth.value),
);
const reportIdentity = computed(() =>
  annual.value
    ? reportHeader(
        annual.value.company,
        annual.value.year,
        annual.value.months,
        exportMonth.value,
      )
    : null,
);
const chartSvg = computed(() =>
  monthlyChartSvg(annual.value?.months || [], annualChartRegime.value),
);
const chartRows = computed(() =>
  monthlyChartRows(annual.value?.months || [], annualChartRegime.value),
);
const annualTotals = computed(() => {
  const months = annualRows.value.filter((x) => x.status);
  return {
    vendas: months.length
      ? sum(months.map((x) => x.values.vendas_mercadorias))
      : null,
    servicos: months.length
      ? sum(months.map((x) => x.values.vendas_servicos))
      : null,
    receita: months.length ? sum(months.map((x) => x.calc.receita)) : null,
    impostos: months.length ? sum(months.map((x) => x.calc.impostos)) : null,
    compras: months.length ? sum(months.map((x) => x.values.compras)) : null,
    resultado: months.length ? sum(months.map((x) => x.calc.resultado)) : null,
    folga_caixa: months.length
      ? sum(months.map((x) => x.calc.folga_descontada))
      : null,
    despesas: months.length ? sum(months.map((x) => x.values.despesas)) : null,
    resultado_final: months.length
      ? sum(months.map((x) => x.calc.resultado_final))
      : null,
  };
});
async function profileChange(p: any) {
  await run(async () => {
    await api("/profiles/" + p.id, {
      method: "PATCH",
      body: JSON.stringify({
        role: p.role,
        is_active: p.is_active,
        version: p.version,
      }),
    });
    await refresh();
    notice.value = "Permissões atualizadas.";
  });
}
const userDeletion = ref<any>(null),
  userDeleteReason = ref(""),
  userDeleteEmail = ref("");
async function setUserActive(p: any, active: boolean) {
  await run(async () => {
    await api("/profiles/" + p.id + "/access", {
      method: "PATCH",
      body: JSON.stringify({ active, version: p.version }),
    });
    await refresh();
    notice.value = active ? "Acesso reativado." : "Acesso inativado.";
  });
}
async function askDeleteUser(p: any) {
  userDeletion.value = { ...p, impact: null };
  userDeleteReason.value = "";
  userDeleteEmail.value = "";
  await run(async () => {
    const impact = await api("/profiles/" + p.id + "/deletion-impact");
    if (userDeletion.value?.id === p.id) userDeletion.value.impact = impact;
  });
}
async function deleteUserAccess(p?: any) {
  const selected = p || userDeletion.value;
  if (!selected) return;
  await run(async () => {
    const result = await api("/profiles/" + selected.id, {
      method: "DELETE",
      body: JSON.stringify({
        version: selected.version,
        reason: p
          ? p.delete_reason || "Concluir exclusão pendente do acesso."
          : userDeleteReason.value,
        confirm_email: p ? p.email : userDeleteEmail.value.trim(),
      }),
    });
    userDeletion.value = null;
    await refresh();
    notice.value = result.message;
  });
}
const annualTaxTotals = computed(() => {
  const rows = annualRows.value.filter((r) => r.status);
  return taxSummary(rows, annualRegime.value);
});
function navigate(p: string) {
  if (dirty.value && !confirm("Descartar alterações não salvas?")) return;
  dirty.value = false;
  closePreview();
  if (p === "trash") run(loadTrash);
  if (p === "system") run(loadDiagnostics);
  if (p === "jobs") run(refreshJobs);
  page.value = p;
}
const jobs = ref<any[]>([]),
  trash = ref<any>({ companies: [], competencies: [] }),
  diagnostics = ref<any>(null);
const deletion = ref<any>(null),
  deleteReason = ref(""),
  deleteConfirm = ref("");
const emptyTrashDialog = ref<any>(null),
  emptyTrashConfirm = ref("");
const comparison = ref<any>(null),
  comparisonThreshold = ref(50),
  exportMonth = ref(0),
  activeFilter = ref("");
let polling: ReturnType<typeof setInterval> | undefined;
let pollBusy = false;
const ipiFilter = ref("");
const selectedCompanyIds = ref<string[]>([]),
  batchIpi = ref("");
const selectedCompanies = computed(() =>
  companies.value.filter((c) => selectedCompanyIds.value.includes(c.id)),
);
const allVisibleSelected = computed(
  () =>
    visibleCompanies.value.length > 0 &&
    visibleCompanies.value.every((c) =>
      selectedCompanyIds.value.includes(c.id),
    ),
);
function selectVisibleCompanies() {
  if (allVisibleSelected.value)
    selectedCompanyIds.value = selectedCompanyIds.value.filter(
      (id) => !visibleCompanies.value.some((c) => c.id === id),
    );
  else
    selectedCompanyIds.value = [
      ...new Set([
        ...selectedCompanyIds.value,
        ...visibleCompanies.value.map((c) => c.id),
      ]),
    ];
}
async function applyIpiBatch() {
  await run(async () => {
    if (!selectedCompanies.value.length || !batchIpi.value)
      throw Error("Selecione empresas e informe a aplicabilidade do IPI.");
    const result = await api("/companies-ipi-batch", {
      method: "POST",
      body: JSON.stringify({
        items: selectedCompanies.value.map((c) => ({
          id: c.id,
          version: c.version,
        })),
        has_ipi: batchIpi.value === "yes",
      }),
    });
    selectedCompanyIds.value = [];
    batchIpi.value = "";
    await refresh();
    notice.value = `IPI definido em ${result.updated} empresas para os próximos lançamentos.`;
  });
}
async function companiesImported(result: { created: number; updated: number }) {
  await run(async () => {
    search.value = "";
    regime.value = "";
    responsible.value = "";
    supervisor.value = "";
    activeFilter.value = "";
    ipiFilter.value = "";
    selectedCompanyIds.value = [];
    page.value = "companies";
    notice.value = `Importação concluída: ${result.created} empresas cadastradas e ${result.updated} atualizadas. Confira o IPI das empresas marcadas como “A confirmar” antes de abrir uma competência.`;
    await refresh();
  });
}
const visibleCompanies = computed(() =>
  companies.value.filter(
    (c) =>
      (c.legal_name + c.cnpj + c.internal_code)
        .toLowerCase()
        .includes(search.value.toLowerCase()) &&
      (!regime.value || c.default_tax_regime === regime.value) &&
      (!responsible.value ||
        (responsible.value === "none"
          ? !c.responsible_user_id
          : c.responsible_user_id === responsible.value)) &&
      (!supervisor.value || c.supervisor_user_id === supervisor.value) &&
      (!activeFilter.value || String(c.is_active) === activeFilter.value) &&
      (!ipiFilter.value ||
        (ipiFilter.value === "pending"
          ? c.ipi_review_required
          : !c.ipi_review_required)),
  ),
);
const ownerPending = computed(() => {
  const map = new Map<string, any>();
  for (const c of filtered.value) {
    const key = c.responsible_user_id || "none";
    const row = map.get(key) || {
      id: key,
      name: c.responsible_name || "Sem responsável",
      companies: 0,
      pending: 0,
    };
    row.companies++;
    row.pending += (c.pending || []).length;
    map.set(key, row);
  }
  return [...map.values()];
});
const unstartedCompanies = computed(() =>
  month.value
    ? visibleCompanies.value.filter(
        (c) =>
          c.is_active &&
          !competencies.value.some(
            (x) => x.company_id === c.id && x.month === Number(month.value),
          ),
      )
    : [],
);
const jobLabel = (s: string, q?: any) =>
  s === "done" && q && q.state !== "complete"
    ? q.state === "empty"
      ? "Sem valores extraídos"
      : "Extração parcial"
    : {
        queued: "Na fila",
        running: "Lendo",
        done: "Concluída",
        error: "Erro",
        cancelled: "Cancelada",
      }[s] || s;
const jobForDoc = (d: any) =>
  d.job ||
  jobs.value.find(
    (j) =>
      j.document_id === d.id && j.document_version_id === d.current_version_id,
  );
const docQuality = (d: any) =>
  ["queued", "running"].includes(jobForDoc(d)?.status)
    ? null
    : documentExtractionQuality(d, detail.value?.competency.tax_regime);
const unreadDocuments = computed(
  () =>
    detail.value?.documents.filter(
      (d: any) =>
        d.current_version_id &&
        d.status !== "conferido" &&
        d.status !== "nao_se_aplica" &&
        docQuality(d) &&
        docQuality(d)?.state !== "complete",
    ) || [],
);
const documentStatus = (d: any) =>
  d.status === "nao_se_aplica"
    ? "nao_se_aplica"
    : jobForDoc(d)?.status === "error"
      ? "erro"
      : ["queued", "running"].includes(jobForDoc(d)?.status)
        ? "processando"
        : d.status === "aguardando_conferencia" &&
            docQuality(d)?.state === "empty"
          ? "sem_valores_extraídos"
          : d.status === "aguardando_conferencia" &&
              docQuality(d)?.state === "partial"
            ? "extração_parcial"
            : d.status;
const fieldValue = (key: string) =>
  detail.value.values.find((v: any) => v.field_key === key);
async function refreshJobs() {
  jobs.value = await api("/jobs");
}
async function clearCompletedJobs() {
  await run(async () => {
    const result = await api("/jobs/clear-completed", {
      method: "POST",
      body: "{}",
    });
    await refreshJobs();
    notice.value = `${result.cleared} leitura(s) encerrada(s) retirada(s) da sua lista. PDFs, histórico e leituras em andamento foram preservados.`;
  });
}
async function pollJobs() {
  if (!me.value || pollBusy) return;
  pollBusy = true;
  try {
    const before = JSON.stringify(jobs.value.map((j) => [j.id, j.status]));
    await refreshJobs();
    if (page.value === "trash" && admin.value && trash.value.pending_files)
      await loadTrash();
    const changed =
      before !== JSON.stringify(jobs.value.map((j) => [j.id, j.status]));
    if (changed || remoteChange.value || autoReviewId.value) {
      if (changed || remoteChange.value) await refresh();
      if (detail.value && page.value === "competency") {
        if (!busy.value && !dirty.value) {
          const cid = detail.value.competency.id;
          await open(cid, true);
          if (
            autoReviewId.value === cid &&
            page.value === "competency" &&
            !dirty.value &&
            !busy.value
          ) {
            const state = readingState(detail.value);
            if (state === "ready" || state === "review") {
              tab.value = "Conferência";
              autoReviewId.value = "";
              notice.value =
                state === "review"
                  ? "A leitura não identificou todos os valores. Confira os avisos e use Reprocessar PDF se necessário."
                  : "Leitura concluída. Confira os valores e clique em Salvar valores para atualizar a Ficha Gestão.";
            } else if (state === "issues") {
              autoReviewId.value = "";
              notice.value =
                "A leitura exige revisão dos documentos antes de preencher a conferência.";
            }
          }
        } else remoteChange.value = true;
      }
    }
  } catch {
  } finally {
    pollBusy = false;
  }
}
async function retryJob(j: any) {
  await run(async () => {
    await api("/jobs/" + j.id + "/retry", { method: "POST", body: "{}" });
    await refreshJobs();
    notice.value = "Leitura recolocada na fila.";
  });
}
function askDelete(type: string, row: any) {
  deletion.value = {
    type,
    row,
    label:
      type === "companies"
        ? row.legal_name
        : String(row.month).padStart(2, "0") + "/" + row.year,
    token:
      type === "companies"
        ? row.internal_code
        : String(row.month).padStart(2, "0") + "/" + row.year,
  };
  deleteReason.value = "";
  deleteConfirm.value = "";
  error.value = "";
}
async function deleteRecord() {
  await run(async () => {
    const { type, row } = deletion.value;
    if (deleteConfirm.value !== deletion.value.token)
      throw Error("Digite a confirmação exatamente como indicada.");
    await api("/" + type + "/" + row.id, {
      method: "DELETE",
      body: JSON.stringify({
        version: row.version,
        reason: deleteReason.value,
      }),
    });
    deletion.value = null;
    detail.value = null;
    closePreview();
    annual.value = null;
    page.value = type === "companies" ? "companies" : "dashboard";
    await refresh();
    await refreshJobs();
    notice.value = "Registro excluído e movido para a lixeira.";
  });
}
async function loadTrash() {
  trash.value = await api("/trash");
}
async function beginEmptyTrash() {
  await run(async () => {
    await loadTrash();
    if (!trash.value.companies.length && !trash.value.competencies.length)
      return;
    emptyTrashConfirm.value = "";
    emptyTrashDialog.value = {
      snapshot: trash.value.snapshot,
      companies: trash.value.companies.length,
      competencies: trash.value.competencies.length,
    };
  });
}
async function emptyTrash() {
  if (emptyTrashConfirm.value !== "ESVAZIAR" || !emptyTrashDialog.value) return;
  await run(async () => {
    const result = await api("/trash/empty", {
      method: "POST",
      body: JSON.stringify({
        snapshot: emptyTrashDialog.value.snapshot,
        confirmation: emptyTrashConfirm.value,
      }),
    });
    emptyTrashDialog.value = null;
    detail.value = null;
    annual.value = null;
    closePreview();
    await loadTrash();
    await refresh();
    await refreshJobs();
    notice.value = `${result.deleted.companies} empresa(s) e ${result.deleted.competencies} competência(s) excluídas definitivamente da lixeira.`;
  });
}
async function restoreRecord(type: string, row: any) {
  const reason = prompt("Motivo da restauração:");
  if (!reason) return;
  await run(async () => {
    await api("/trash/" + type + "/" + row.id + "/restore", {
      method: "POST",
      body: JSON.stringify({ version: row.version, reason }),
    });
    await loadTrash();
    await refresh();
    notice.value =
      type === "companies"
        ? "Empresa restaurada como inativa. Ative-a no cadastro e restaure os lançamentos desejados."
        : "Lançamento restaurado.";
  });
}
async function loadDiagnostics() {
  diagnostics.value = await api("/system/diagnostics");
}
async function resolveSuggestion(v: any, action: string) {
  await run(async () => {
    const doc = detail.value.documents.find(
      (d: any) => d.current_version_id === v.suggested_document_version_id,
    );
    if (!doc) throw Error("PDF substituído; processe a versão atual.");
    await api("/documents/" + doc.id + "/suggestions", {
      method: "POST",
      body: JSON.stringify({
        version: detail.value.competency.version,
        keys: [v.field_key],
        action,
      }),
    });
    await open(detail.value.competency.id);
  });
}
async function downloadFile(route: string, name: string) {
  const blob = await api(route);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function exportCompanies() {
  await run(async () => {
    if (!visibleCompanies.value.length)
      throw Error("Não há empresas neste filtro.");
    await downloadFile(
      "/companies-export?ids=" +
        visibleCompanies.value.map((c) => c.id).join(","),
      "Empresas-Rocha-Contabil.xlsx",
    );
  });
}
async function exportReport() {
  await run(async () => {
    await downloadFile(
      "/reports/" +
        reportCompany.value +
        "/" +
        year.value +
        "/excel?month=" +
        exportMonth.value,
      "Ficha-Gestao-" +
        year.value +
        (exportMonth.value
          ? "-" + String(exportMonth.value).padStart(2, "0")
          : "") +
        ".xlsx",
    );
  });
}
async function compareMonths() {
  await run(async () => {
    comparison.value = await api(
      "/competencies/" + detail.value.competency.id + "/comparison",
    );
  });
}
const beforeUnload = (e: BeforeUnloadEvent) => {
  if (dirty.value) {
    e.preventDefault();
    e.returnValue = "";
  }
};
onMounted(() => {
  window.addEventListener("beforeunload", beforeUnload);
  polling = setInterval(() => void pollJobs(), 4000);
  if (auth) {
    auth.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") recovery.value = true;
      if (event === "SIGNED_OUT") me.value = null;
    });
    run(async () => {
      const { data } = await auth!.auth.getSession();
      if (data.session && !location.hash.includes("type=recovery"))
        await start();
    });
  }
});
onUnmounted(() => {
  if (channel) auth?.removeChannel(channel);
  window.removeEventListener("beforeunload", beforeUnload);
  if (polling) clearInterval(polling);
  closePreview();
});
</script>
<template>
  <div v-if="!me || recovery" class="login-page">
    <section class="login-story">
      <div class="brand login-brand">
        <div class="brand-lockup">
          <img class="brand-mark-image" src="/logo-mark.png" alt="" /><span
            class="brand-name"
            >Contábil</span
          >
        </div>
        <span class="brand-caption">ROCHA CONTÁBIL</span>
      </div>
      <div>
        <span class="eyebrow">GESTÃO FISCAL · UM MÊS DE CADA VEZ</span>
        <h1>Mais clareza.<br />Mais controle.<br />Uma só ficha.</h1>
        <p>
          Documentos, conferência e histórico reunidos para cuidar de cada
          empresa com segurança.
        </p>
      </div>
      <small>Ficha Gestão • Ambiente interno</small>
    </section>
    <section class="login-panel">
      <form @submit.prevent="recovery ? updatePassword() : login()">
        <span class="eyebrow">BEM-VINDO À FICHA GESTÃO</span>
        <h2>
          {{ recovery ? "Defina uma nova senha" : "Acesse seu escritório" }}
        </h2>
        <p class="muted">Use o acesso liberado pelo administrador.</p>
        <div v-if="!configured" class="alert">
          Configuração inicial necessária. Siga o LEIA-ME do projeto para
          conectar seu Supabase. Nenhum dado de demonstração foi carregado.
        </div>
        <label v-if="!recovery"
          >E-mail<input
            v-model="email"
            type="email"
            autocomplete="username"
            required
            placeholder="voce@escritorio.com.br" /></label
        ><label
          >{{ recovery ? "Nova senha" : "Senha"
          }}<input
            v-model="password"
            type="password"
            :autocomplete="recovery ? 'new-password' : 'current-password'"
            required
            :minlength="recovery ? 12 : 1"
        /></label>
        <p v-if="error" role="alert" class="alert error">{{ error }}</p>
        <p v-if="notice" role="status" class="alert">{{ notice }}</p>
        <button class="primary wide" :disabled="busy || !configured">
          {{
            busy
              ? "Aguarde…"
              : recovery
                ? "Salvar nova senha"
                : "Entrar no sistema →"
          }}</button
        ><button
          v-if="!recovery"
          type="button"
          class="text-button wide"
          @click="reset"
          :disabled="busy || !configured"
        >
          Esqueci minha senha</button
        ><small class="muted"
          >Acesso restrito à equipe. Seus registros ficam no banco central do
          escritório.</small
        >
      </form>
    </section>
  </div>
  <div v-else class="shell">
    <aside class="sidebar">
      <div class="brand sidebar-brand">
        <div class="brand-lockup">
          <img class="brand-mark-image" src="/logo-mark.png" alt="" /><span
            class="brand-name"
            >Contábil</span
          >
        </div>
        <div>Ficha Gestão<small>GESTÃO FISCAL</small></div>
      </div>
      <span class="nav-caption">ESCRITÓRIO</span>
      <nav>
        <button
          v-for="[key, icon, label] in [
            ['dashboard', '▦', 'Visão geral'],
            ['companies', '▤', 'Empresas'],
            ['reports', '▥', 'Ficha anual'],
            ['jobs', '↻', 'Leituras'],
            ['robot', '⇧', 'Robô de documentos'],
          ]"
          :class="{ active: page === key }"
          @click="navigate(key)"
        >
          <span>{{ icon }}</span
          >{{ label }}</button
        ><button
          v-if="admin"
          :class="{ active: page === 'users' }"
          @click="navigate('users')"
        >
          <span>♙</span>Equipe e acessos
        </button>
        <button
          v-if="admin"
          :class="{ active: page === 'trash' }"
          @click="navigate('trash')"
        >
          <span>♲</span>Lixeira
        </button>
        <button
          v-if="admin"
          :class="{ active: page === 'system' }"
          @click="navigate('system')"
        >
          <span>⚙</span>Diagnóstico
        </button>
      </nav>
      <div class="sidebar-bottom">
        <p>Um histórico que<br />acompanha sua empresa.</p>
        <small>Dados compartilhados<br />com a equipe autorizada</small>
      </div>
    </aside>
    <div class="workspace" :class="{ 'preview-open': preview }">
      <header class="topbar">
        <span
          >Fiscal
          <span class="muted"
            >/
            {{
              page === "competency"
                ? "Competência"
                : page === "reports"
                  ? "Ficha anual"
                  : ["companies", "import-companies"].includes(page)
                    ? "Empresas"
                    : "Gestão"
            }}</span
          ></span
        >
        <div class="user">
          <span class="avatar">{{ me.full_name.charAt(0) }}</span>
          <div>
            {{ me.full_name }}<small>{{ human(me.role) }}</small>
          </div>
          <button class="text-button" @click="logout">Sair</button>
        </div>
      </header>
      <main>
        <div v-if="busy" class="progress" role="status">
          Processando solicitação…
        </div>
        <div v-if="error" class="alert error" role="alert">
          {{ error }}
          <button @click="error = ''" aria-label="Fechar aviso">×</button>
        </div>
        <div v-if="notice" class="alert" role="status">{{ notice }}</div>
        <div
          v-if="reviewQueue.length && page !== 'robot'"
          class="alert actions"
        >
          <span
            >{{ reviewQueue.length }} competência(s) aguardando sua
            conferência.</span
          >
          <button
            :disabled="busy"
            @click="run(() => openReview(reviewQueue[0]))"
          >
            Próxima conferência
          </button>
        </div>
        <DocumentRobot
          ref="documentRobot"
          :can-auto-save="elevated"
          v-show="page === 'robot'"
          :companies="companies"
          @notice="notice = $event"
          @changed="refresh().catch(() => {})"
          @open="run(() => openReview($event))"
          @ready="robotReady"
        />
        <template v-if="page === 'dashboard'"
          ><div class="page-heading">
            <div>
              <span class="eyebrow">ACOMPANHAMENTO MENSAL</span>
              <h1>Visão geral</h1>
              <p class="muted">
                Cada competência no seu lugar. Nenhuma pendência esquecida.
              </p>
            </div>
            <button class="primary" @click="startMonth()">
              + Nova competência
            </button>
          </div>
          <div class="stats">
            <article>
              <small>Empresas ativas</small
              ><strong>{{ companies.filter((c) => c.is_active).length }}</strong
              ><span>Carteira do escritório</span>
            </article>
            <article>
              <small>Não iniciadas</small
              ><strong>{{ month ? notStarted : "—" }}</strong
              ><span>No mês selecionado</span>
            </article>
            <article v-for="s in ['aguardando_conferencia', 'fechada']">
              <small>{{ human(s) }}</small
              ><strong>{{
                filtered.filter((c) => c.status === s).length
              }}</strong
              ><span>Competências do filtro</span>
            </article>
          </div>
          <section class="panel padded">
            <h2>Pendências por responsável</h2>
            <div class="owner-grid">
              <button
                v-for="owner in ownerPending"
                @click="responsible = owner.id"
              >
                <b>{{ owner.name }}</b
                ><span
                  >{{ owner.companies }} lançamentos ·
                  {{ owner.pending }} pendências</span
                >
              </button>
            </div>
          </section>
          <section v-if="unstartedCompanies.length" class="panel padded">
            <h2>Empresas sem lançamento neste mês</h2>
            <p class="muted">
              {{ unstartedCompanies.length }} empresas. Exibindo até 12; use
              “Nova competência” para escolher qualquer empresa ou os filtros
              para localizar.
            </p>
            <div class="owner-grid">
              <button
                v-for="c in unstartedCompanies.slice(0, 12)"
                @click="startMonth(c)"
              >
                {{ c.internal_code }} · {{ c.legal_name }}
                <span>{{
                  c.ipi_review_required
                    ? "IPI a confirmar no cadastro"
                    : "Iniciar " + month + "/" + year
                }}</span>
              </button>
            </div>
          </section>
          <section class="panel">
            <div class="panel-heading">
              <h2>Mapa de competências</h2>
              <small>{{ filtered.length }} registros</small>
            </div>
            <div class="filters">
              <label class="grow"
                >Buscar empresa<input
                  v-model="search"
                  placeholder="Nome, código ou CNPJ" /></label
              ><label
                >Ano<input
                  v-model.number="year"
                  type="number"
                  min="2000"
                  max="2200"
                  @change="run(refresh)" /></label
              ><label
                >Mês<select v-model.number="month">
                  <option :value="0">Todos</option>
                  <option v-for="n in 12" :value="n">
                    {{ String(n).padStart(2, "0") }}
                  </option>
                </select></label
              ><label
                >Status<select v-model="status">
                  <option value="">Todos</option>
                  <option v-for="s in statuses">{{ s }}</option>
                </select></label
              ><label
                >Regime<select v-model="regime">
                  <option value="">Todos</option>
                  <option v-for="s in regimes" :value="s">
                    {{ human(s) }}
                  </option>
                </select></label
              ><label
                >Responsável<select v-model="responsible">
                  <option value="">Todos</option>
                  <option value="none">Sem responsável</option>
                  <option v-for="p in profiles" :value="p.id">
                    {{ p.full_name }}
                  </option>
                </select></label
              ><label
                >Supervisor<select v-model="supervisor">
                  <option value="">Todos</option>
                  <option v-for="p in profiles" :value="p.id">
                    {{ p.full_name }}
                  </option>
                </select></label
              >
            </div>
            <div class="status-strip">
              <span v-for="s in statuses"
                >{{ human(s) }}
                <b>{{ filtered.filter((c) => c.status === s).length }}</b></span
              >
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Empresa</th>
                    <th>Competência</th>
                    <th>Regime / responsável</th>
                    <th>Status / documentos</th>
                    <th>Atualização</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="c in filtered" :key="c.id">
                    <td>
                      <b>{{ c.internal_code }} · {{ c.legal_name }}</b
                      ><small>{{ c.cnpj }}</small>
                    </td>
                    <td>{{ String(c.month).padStart(2, "0") }}/{{ c.year }}</td>
                    <td>
                      {{ human(c.tax_regime)
                      }}<small>{{
                        c.responsible_name || "Sem responsável"
                      }}</small>
                    </td>
                    <td>
                      <span class="badge" :class="c.status">{{
                        human(c.status)
                      }}</span
                      ><small
                        >{{ c.processed_documents }} documentos com dados</small
                      >
                    </td>
                    <td>{{ date(c.updated_at) }}</td>
                    <td>
                      <button @click="run(() => open(c.id))">
                        Abrir ficha →
                      </button>
                      <button
                        v-if="elevated"
                        class="danger text-button"
                        :disabled="busy"
                        @click="askDelete('competencies', c)"
                      >
                        Excluir lançamento
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
              <div v-if="!filtered.length" class="empty">
                <span>▤</span>
                <h3>Nenhuma competência neste filtro</h3>
                <p>Cadastre uma empresa e abra o primeiro mês para começar.</p>
                <button @click="navigate('companies')">Ver empresas</button>
              </div>
            </div>
          </section></template
        >
        <CompanyImport
          v-if="page === 'import-companies' && admin"
          :profiles="profiles"
          @back="navigate('companies')"
          @complete="companiesImported"
        />
        <template v-if="page === 'companies'"
          ><div class="page-heading">
            <div>
              <span class="eyebrow">CARTEIRA DO ESCRITÓRIO</span>
              <h1>Empresas</h1>
              <p class="muted">
                Cadastros e parâmetros. O histórico de cada mês permanece
                preservado.
              </p>
            </div>
            <button :disabled="busy" @click="exportCompanies">
              Exportar Excel
            </button>
            <button
              v-if="admin"
              :disabled="busy"
              @click="navigate('import-companies')"
            >
              Importar empresas
            </button>
            <button v-if="admin" class="primary" @click="editCompany()">
              + Cadastrar empresa
            </button>
          </div>
          <section class="panel">
            <div class="filters">
              <label class="grow"
                >Buscar<input
                  v-model="search"
                  placeholder="Nome ou CNPJ" /></label
              ><label
                >Situação<select v-model="activeFilter">
                  <option value="">Todas</option>
                  <option value="true">Ativas</option>
                  <option value="false">Inativas</option>
                </select></label
              >
              <label
                >Regime<select v-model="regime">
                  <option value="">Todos</option>
                  <option v-for="r in regimes" :value="r">
                    {{ human(r) }}
                  </option>
                </select></label
              >
              <label
                >Responsável<select v-model="responsible">
                  <option value="">Todos</option>
                  <option v-for="p in profiles" :value="p.id">
                    {{ p.full_name }}
                  </option>
                </select></label
              >
            </div>
            <div v-if="admin" class="filters company-batch">
              <label
                >Conferência do IPI<select v-model="ipiFilter">
                  <option value="">Todas as empresas</option>
                  <option value="pending">IPI a confirmar</option>
                  <option value="confirmed">IPI definido</option>
                </select></label
              >
              <span
                >{{ visibleCompanies.length }} empresas neste filtro ·
                {{ selectedCompanies.length }} selecionadas</span
              >
              <label
                >Definir IPI em lote<select v-model="batchIpi">
                  <option value="">Selecione</option>
                  <option value="yes">Sim, apuram IPI</option>
                  <option value="no">Não se aplica</option>
                </select></label
              >
              <button
                :disabled="busy || !selectedCompanies.length || !batchIpi"
                @click="applyIpiBatch"
              >
                Aplicar às selecionadas
              </button>
              <button
                v-if="selectedCompanyIds.length"
                @click="selectedCompanyIds = []"
              >
                Limpar seleção
              </button>
              <small
                >Vale para as próximas competências. Os lançamentos existentes
                mantêm sua configuração.</small
              >
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th v-if="admin">
                      <input
                        type="checkbox"
                        :checked="allVisibleSelected"
                        aria-label="Selecionar todas as empresas deste filtro"
                        @change="selectVisibleCompanies"
                      />
                    </th>
                    <th>Código / empresa</th>
                    <th>CNPJ</th>
                    <th>Regime atual</th>
                    <th>IPI</th>
                    <th>Situação</th>
                    <th>Ações</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="c in visibleCompanies" :key="c.id">
                    <td v-if="admin">
                      <input
                        type="checkbox"
                        v-model="selectedCompanyIds"
                        :value="c.id"
                        :aria-label="'Selecionar empresa ' + c.internal_code"
                      />
                    </td>
                    <td>
                      <b>{{ c.internal_code }} · {{ c.legal_name }}</b
                      ><small>{{ c.trade_name }}</small>
                    </td>
                    <td>{{ c.cnpj }}</td>
                    <td>{{ human(c.default_tax_regime) }}</td>
                    <td>
                      <span :class="{ badge: c.ipi_review_required }">{{
                        c.ipi_review_required
                          ? "A confirmar"
                          : c.has_ipi
                            ? "Sim"
                            : "Não se aplica"
                      }}</span>
                    </td>
                    <td>
                      <span class="badge">{{
                        c.is_active ? "Ativa" : "Inativa"
                      }}</span>
                    </td>
                    <td class="actions">
                      <button
                        @click="
                          reportCompany = c.id;
                          run(loadReport);
                        "
                      >
                        Visualizar</button
                      ><button v-if="c.is_active" @click="startMonth(c)">
                        Nova competência</button
                      ><button v-if="admin" @click="editCompany(c)">
                        Editar / inativar</button
                      ><button
                        v-if="admin"
                        class="danger"
                        :disabled="busy"
                        @click="askDelete('companies', c)"
                      >
                        Excluir empresa
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
              <div v-if="!companies.length" class="empty">
                <h3>Sua carteira começa aqui</h3>
                <p>
                  {{
                    admin
                      ? "Cadastre a primeira empresa."
                      : "Solicite ao administrador o cadastro das empresas."
                  }}
                </p>
              </div>
            </div>
          </section></template
        >
        <template v-if="page === 'competency' && detail"
          ><div class="page-heading">
            <div>
              <span class="eyebrow"
                >{{ detail.competency.cnpj }} ·
                {{ human(detail.competency.tax_regime) }}</span
              >
              <h1>{{ detail.competency.legal_name }}</h1>
              <p class="muted">
                {{ String(detail.competency.month).padStart(2, "0") }}/{{
                  detail.competency.year
                }}
                · Atualizada em {{ date(detail.competency.updated_at) }}
              </p>
              <p class="muted">
                Responsável:
                {{
                  profiles.find(
                    (p) => p.id === detail.competency.responsible_user_id,
                  )?.full_name || "Não definido"
                }}
                · Supervisor:
                {{
                  profiles.find(
                    (p) => p.id === detail.competency.supervisor_user_id,
                  )?.full_name || "Não definido"
                }}
              </p>
            </div>
            <span class="badge" :class="detail.competency.status">{{
              human(detail.competency.status)
            }}</span>
          </div>
          <div v-if="remoteChange" class="alert">
            Há uma atualização no banco. Recarregue para consultar a versão
            atual.
            <button @click="run(() => open(detail.competency.id))">
              Recarregar
            </button>
          </div>
          <div class="tabs">
            <button
              v-for="t in tabs"
              :class="{ selected: tab === t }"
              @click="tab = t"
            >
              {{ t }}
            </button>
          </div>
          <section v-if="tab === 'Visão geral'" class="overview-grid">
            <div class="panel padded">
              <h2>Próximos passos</h2>
              <p v-if="closed" class="alert">
                Competência fechada. A edição exige reabertura pelo supervisor.
              </p>
              <p v-if="!detail.pending.length" class="alert">
                Documentos e campos conferidos. A competência pode seguir para
                confirmação.
              </p>
              <ul class="pending">
                <li v-for="p in detail.pending">{{ p }}</li>
              </ul>
              <div class="actions" v-if="elevated">
                <button
                  v-if="!closed"
                  class="primary"
                  :disabled="busy || dirty || detail.pending.length > 0"
                  @click="transition('confirm')"
                >
                  Confirmar competência</button
                ><button
                  v-if="!closed"
                  :disabled="
                    busy || dirty || detail.competency.status !== 'conferida'
                  "
                  @click="transition('close')"
                >
                  Fechar competência</button
                ><button v-if="closed" @click="transition('reopen')">
                  Reabrir com motivo
                </button>
              </div>
              <p v-else class="muted">
                Confirmação e fechamento são realizados pelo supervisor ou
                administrador.
              </p>
            </div>
            <div class="panel padded">
              <h2>Documentos do mês</h2>
              <div class="doc-line" v-for="d in detail.documents">
                <b>{{ human(d.document_type).toUpperCase() }}</b
                ><span class="badge">{{ human(documentStatus(d)) }}</span>
              </div>
              <template v-if="!simplesCompetency">
                <hr />
                <h3>Aplicabilidade do IPI</h3>
                <p>
                  {{
                    detail.competency.ipi_applicable
                      ? "Apuração obrigatória neste mês."
                      : "Não se aplica: débitos, créditos e saldo iguais a zero."
                  }}
                </p>
                <button :disabled="closed || busy || dirty" @click="ipi">
                  Alterar com justificativa
                </button>
              </template>
              <p v-else class="muted">
                Simples Nacional: ICMS para Compras e DAS para mercadorias,
                serviços e imposto.
              </p>
            </div>
          </section>
          <p v-if="tab === 'Documentos'" class="muted">
            Anexe um PDF em cada documento. O envio inicia a leitura
            automaticamente; acompanhe o resultado no próprio cartão.
          </p>
          <section v-if="tab === 'Documentos'" class="panel padded">
            <div class="panel-heading">
              <div>
                <h2>Conferência dos documentos</h2>
                <p class="muted">
                  Após revisar os PDFs da empresa e competência, confirme todos
                  em uma única ação.
                </p>
              </div>
              <button
                class="primary"
                :disabled="busy || !!reviewAllBlocker"
                @click="reviewAllDocs"
              >
                Conferir todos os documentos
              </button>
            </div>
            <p v-if="reviewAllBlocker" class="muted">{{ reviewAllBlocker }}</p>
          </section>
          <div v-if="tab === 'Documentos'" class="document-grid">
            <article v-for="d in detail.documents" class="panel padded">
              <div class="panel-heading">
                <h2>{{ human(d.document_type).toUpperCase() }}</h2>
                <span class="badge" :class="documentStatus(d)">{{
                  human(documentStatus(d))
                }}</span>
              </div>
              <p v-if="simplesCompetency" class="muted">
                {{
                  d.document_type === "das"
                    ? "Anexe o relatório completo Conferências DAS, com as receitas e o Total do Imposto."
                    : "Anexe o Registro de Apuração do ICMS. Compras virá do total de Entradas / Valores Contábeis."
                }}
              </p>
              <div
                v-if="simplesCompetency && d.document_type === 'icms'"
                class="actions"
              >
                <button
                  :disabled="busy || dirty || closed"
                  @click="toggleIcms(d)"
                >
                  {{
                    d.status === "nao_se_aplica"
                      ? "Tenho o relatório ICMS"
                      : "Não se aplica / não possui"
                  }}
                </button>
              </div>
              <p
                v-if="
                  simplesCompetency &&
                  d.document_type === 'icms' &&
                  d.status === 'nao_se_aplica'
                "
                class="alert"
              >
                Sem relatório ICMS nesta competência.
                {{
                  fieldValue("compras")?.automatic_fill
                    ? "Compras preenchida automaticamente pelo mês anterior ou com 0,00. Altere na Conferência se necessário."
                    : "Informe e confira Compras na aba Conferência, inclusive zero se não houve compras."
                }}
              </p>
              <label
                v-if="
                  simplesCompetency &&
                  d.document_type === 'icms' &&
                  d.status === 'nao_se_aplica' &&
                  !closed
                "
                class="button"
              >
                Anexar ICMS e fazer leitura
                <input
                  class="file-input"
                  type="file"
                  accept="application/pdf"
                  :disabled="busy || dirty"
                  @change="attach($event, 'icms')"
                />
              </label>
              <p
                v-if="d.status !== 'nao_se_aplica' && docQuality(d)"
                :class="[
                  'alert',
                  d.status === 'conferido' ||
                  docQuality(d)?.state === 'complete'
                    ? ''
                    : 'error',
                ]"
              >
                {{
                  d.status === "conferido"
                    ? d.review_method === "automatic"
                      ? `Valores salvos automaticamente. ${docQuality(d)?.extracted}/${docQuality(d)?.expected} campos identificados no PDF; complementos registrados na Conferência.`
                      : "Documento conferido."
                    : docQuality(d)?.message
                }}
              </p>
              <p class="file-name">
                {{ d.original_filename || "Nenhum documento anexado" }}
              </p>
              <p
                v-if="
                  d.status !== 'nao_se_aplica' &&
                  d.processing_error &&
                  !jobForDoc(d)
                "
                class="alert error"
              >
                {{ d.processing_error }}
              </p>
              <p v-if="d.status === 'divergencia'" class="alert error">
                Divergência identificada. Confira abaixo os dados esperados e os
                encontrados no PDF.
              </p>
              <ul
                v-if="
                  d.status !== 'nao_se_aplica' &&
                  d.raw_extracted_data?.validation_issues?.length
                "
                class="alert error"
              >
                <li v-for="issue in d.raw_extracted_data.validation_issues">
                  {{ issue }}
                </li>
              </ul>
              <div
                v-if="
                  d.document_type === 'das' &&
                  d.raw_extracted_data?.identity_validation?.method === 'nome'
                "
                class="alert"
              >
                <b>Identificação do DAS pelo nome da empresa</b>
                <small
                  >Cadastro:
                  {{
                    d.raw_extracted_data.identity_validation.expected_name
                  }}</small
                >
                <small
                  >Nome lido no PDF:
                  {{
                    d.raw_extracted_data.company_name || "Não identificado"
                  }}</small
                >
                <small v-if="d.raw_extracted_data.company_code"
                  >Código lido: {{ d.raw_extracted_data.company_code }}</small
                >
                <small
                  v-if="
                    d.raw_extracted_data.identity_validation
                      .name_match_description
                  "
                  >Critério:
                  {{
                    d.raw_extracted_data.identity_validation
                      .name_match_description
                  }}</small
                >
                <small
                  v-if="
                    d.raw_extracted_data.identity_validation
                      .matched_reference &&
                    d.raw_extracted_data.identity_validation
                      .matched_reference !==
                      d.raw_extracted_data.identity_validation.expected_name
                  "
                  >Nome alternativo cadastrado:
                  {{
                    d.raw_extracted_data.identity_validation.matched_reference
                  }}</small
                >
                <small v-if="d.raw_extracted_data.identity_validation.page"
                  >Nome no cabeçalho da página
                  {{ d.raw_extracted_data.identity_validation.page }}. A
                  competência é conferida separadamente.</small
                >
              </div>
              <div
                v-if="d.raw_extracted_data?.period_evidence?.length"
                class="document-period-proof"
              >
                <b
                  >Competência esperada:
                  {{ String(detail.competency.month).padStart(2, "0") }}/{{
                    detail.competency.year
                  }}</b
                >
                <span
                  >Período lido no PDF:
                  {{
                    d.raw_extracted_data.month && d.raw_extracted_data.year
                      ? String(d.raw_extracted_data.month).padStart(2, "0") +
                        "/" +
                        d.raw_extracted_data.year
                      : "Pendente de conferência"
                  }}</span
                >
                <small
                  >{{
                    (
                      d.raw_extracted_data.period_evidence.find(
                        (e: any) => e.month && e.year,
                      ) || d.raw_extracted_data.period_evidence[0]
                    ).text
                  }}
                  · página
                  {{
                    (
                      d.raw_extracted_data.period_evidence.find(
                        (e: any) => e.month && e.year,
                      ) || d.raw_extracted_data.period_evidence[0]
                    ).page
                  }}</small
                >
              </div>
              <p
                v-if="d.status !== 'nao_se_aplica' && jobForDoc(d)"
                class="job-message"
                :class="jobForDoc(d).status"
                role="status"
              >
                {{
                  d.status === "conferido"
                    ? d.review_method === "automatic"
                      ? "Validação automática concluída"
                      : "Documento conferido"
                    : jobLabel(jobForDoc(d).status, docQuality(d))
                }}
                ·
                {{
                  d.status === "conferido"
                    ? "Valores incorporados à Ficha Gestão."
                    : jobForDoc(d).message
                }}
              </p>
              <template v-if="d.status !== 'nao_se_aplica'"
                ><div class="actions">
                  <label class="button" v-if="!closed"
                    >{{ d.current_version_id ? "Substituir PDF" : "Anexar PDF"
                    }}<input
                      class="file-input"
                      type="file"
                      accept="application/pdf"
                      :disabled="busy || dirty"
                      @change="attach($event, d.document_type)" /></label
                  ><button
                    v-if="d.current_version_id"
                    @click="viewDoc(d.current_version_id)"
                  >
                    Visualizar</button
                  ><button
                    v-if="d.current_version_id && !closed"
                    :disabled="
                      busy ||
                      dirty ||
                      ['queued', 'running'].includes(jobForDoc(d)?.status)
                    "
                    @click="processDoc(d)"
                  >
                    {{
                      jobForDoc(d)?.status === "error"
                        ? "Tentar leitura novamente"
                        : "Processar leitura"
                    }}</button
                  ><button
                    v-if="d.current_version_id && !closed"
                    :disabled="busy || dirty"
                    @click="reviewDoc(d)"
                  >
                    Conferi o documento
                  </button>
                </div>
                <ul
                  v-if="
                    d.status !== 'conferido' &&
                    d.raw_extracted_data?.warnings?.length
                  "
                  class="alert"
                >
                  <li
                    v-for="warning in d.raw_extracted_data.warnings"
                    :key="warning"
                  >
                    {{ warning }}
                  </li>
                </ul>
                <details v-if="d.raw_extracted_data">
                  <summary>Ver evidências da leitura</summary>
                  <pre>{{ JSON.stringify(d.raw_extracted_data, null, 2) }}</pre>
                </details>
                <details>
                  <summary>Versões anteriores e upload</summary>
                  <div
                    v-for="v in detail.versions.filter(
                      (v: any) => v.competency_document_id === d.id,
                    )"
                    class="version"
                  >
                    <span
                      >v{{ v.version_number }} · {{ date(v.uploaded_at)
                      }}<small>{{ v.original_filename }}</small></span
                    ><button @click="viewDoc(v.id)">Abrir</button>
                  </div>
                </details></template
              >
              <p v-else class="muted">
                Não exige documento e não bloqueia o fechamento.
              </p>
            </article>
          </div>
          <section v-if="tab === 'Conferência'" class="panel">
            <div v-for="d in unreadDocuments" :key="d.id" class="alert error">
              <b>{{ human(d.document_type).toUpperCase() }}</b> ·
              {{ docQuality(d)?.message }}
              <button
                :disabled="busy || dirty || closed"
                @click="processDoc(d)"
              >
                Reprocessar PDF
              </button>
            </div>
            <div class="panel-heading">
              <div>
                <h2>Conferência dos valores</h2>
                <button :disabled="busy" @click="compareMonths">
                  Comparar com mês anterior
                </button>
                <button
                  :disabled="busy || dirty || closed"
                  @click="copyPreviousValues"
                >
                  Copiar campos vazios do mês anterior
                </button>
                <p class="muted">
                  Valores em R$. Vazio significa não identificado. Informe zero
                  apenas quando confirmado.
                </p>
              </div>
              <button
                class="primary"
                :disabled="busy || closed"
                @click="saveValues"
              >
                Salvar valores e ver ficha
              </button>
            </div>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Campo</th>
                    <th>Extraído</th>
                    <th>Valor confirmado</th>
                    <th>Origem / evidência</th>
                    <th>Observação</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="key in conferenceFields" :key="key">
                    <td>
                      <b>{{ labels[key] }}</b
                      ><small>{{
                        fieldValue(key)?.automatic_fill
                          ? "Preenchimento automático"
                          : manual(key, detail.competency.tax_regime)
                            ? "Preenchimento manual"
                            : "Leitura do documento / correção"
                      }}</small>
                    </td>
                    <td class="number">
                      {{
                        money(
                          detail.values.find((v: any) => v.field_key === key)
                            ?.extracted_value,
                        )
                      }}
                    </td>
                    <td>
                      <input
                        :aria-label="labels[key]"
                        v-model="draft[key]"
                        type="number"
                        step="0.01"
                        :disabled="
                          busy ||
                          closed ||
                          (!detail.competency.ipi_applicable &&
                            groups.ipi.includes(key))
                        "
                        @input="dirty = true"
                        placeholder="Não identificado"
                      />
                      <template v-if="key === 'folga_caixa'">
                        <small class="muted"
                          >Valor manual, sempre descontado, mesmo se digitado
                          negativo. Na ficha aparece como desconto positivo.
                          Informe zero quando não houver folga.</small
                        >
                        <button
                          type="button"
                          class="text-button"
                          :disabled="closed || busy"
                          @click="copyPreviousCash"
                        >
                          Copiar folga do mês anterior
                        </button>
                      </template>
                      <small v-if="key === 'despesas'" class="muted">
                        Informe as despesas do mês manualmente. O valor é
                        descontado uma vez no Resultado; confirme 0,00 quando
                        não houver despesas.
                      </small>
                      <template
                        v-if="
                          key === 'compras' && withoutIcms && draft[key] === ''
                        "
                      >
                        <small class="muted"
                          >Sem relatório ICMS, informe Compras manualmente. Se
                          não houve compras, confirme zero.</small
                        >
                        <button
                          type="button"
                          class="text-button"
                          :disabled="closed || busy"
                          @click="confirmNoPurchases"
                        >
                          Confirmar compras = 0,00
                        </button>
                      </template>
                      <template
                        v-if="
                          key === 'vendas_servicos' &&
                          fieldValue(key)?.extracted_value == null &&
                          draft[key] === ''
                        "
                      >
                        <small class="muted"
                          >Se não houve receita de serviços neste mês, confirme
                          zero.</small
                        >
                        <button
                          type="button"
                          class="text-button"
                          :disabled="closed || busy"
                          @click="confirmNoServices"
                        >
                          Confirmar serviços = 0,00
                        </button>
                      </template>
                    </td>
                    <td class="evidence">
                      <button
                        v-if="
                          fieldValue(key)?.source_document_version_id ||
                          fieldValue(key)?.suggested_document_version_id
                        "
                        class="text-button"
                        :disabled="busy"
                        @click="evidence(fieldValue(key))"
                      >
                        Ver página de origem
                      </button>
                      <div
                        v-if="fieldValue(key)?.has_suggestion"
                        class="suggestion"
                      >
                        <b>Valor anterior preservado</b
                        ><small
                          >Nova sugestão:
                          {{ money(fieldValue(key).extracted_value) }}</small
                        >
                        <button
                          :disabled="busy || dirty || closed"
                          @click="resolveSuggestion(fieldValue(key), 'keep')"
                        >
                          Manter atual
                        </button>
                        <button
                          :disabled="busy || dirty || closed"
                          @click="resolveSuggestion(fieldValue(key), 'accept')"
                        >
                          Aceitar sugestão
                        </button>
                      </div>
                      <small
                        v-if="fieldValue(key)?.automatic_fill?.kind === 'zero'"
                        class="badge"
                        >Zero automático · sem valor salvo no mês
                        anterior</small
                      >
                      <small
                        v-if="fieldValue(key)?.carry_forward"
                        class="badge"
                      >
                        Copiado de
                        {{
                          String(fieldValue(key).carry_forward.month).padStart(
                            2,
                            "0",
                          )
                        }}/{{ fieldValue(key).carry_forward.year }} ·
                        {{
                          fieldValue(key).confirmed_at
                            ? fieldValue(key).confirmation_method ===
                              "automatic"
                              ? "salvo automaticamente"
                              : "conferido neste mês"
                            : "aguarda sua conferência"
                        }}
                      </small>
                      <small>{{
                        fieldValue(key)?.source_type === "automatic_zero"
                          ? "Zero automático"
                          : fieldValue(key)?.source_type ===
                              "automatic_previous"
                            ? "Copiado automaticamente do mês anterior"
                            : fieldValue(key)?.source_type
                      }}</small
                      >{{
                        detail.values.find((v: any) => v.field_key === key)
                          ?.evidence || "Sem extração automática"
                      }}<small
                        v-if="
                          detail.values.find((v: any) => v.field_key === key)
                            ?.confirmed_at
                        "
                        >{{
                          fieldValue(key)?.confirmation_method === "automatic"
                            ? "Validado automaticamente em"
                            : "Conferido em"
                        }}
                        {{
                          date(
                            detail.values.find((v: any) => v.field_key === key)
                              ?.confirmed_at,
                          )
                        }}</small
                      >
                    </td>
                    <td>
                      <input
                        v-model="notes[key]"
                        :aria-label="'Observação ' + labels[key]"
                        :disabled="busy || closed"
                        @input="dirty = true"
                        placeholder="Justificativa opcional"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
          <section v-if="tab === 'Ficha Gestão'" class="panel padded">
            <h2>
              Ficha Gestão ·
              {{ String(detail.competency.month).padStart(2, "0") }}/{{
                detail.competency.year
              }}
            </h2>
            <p class="muted">
              Valores gravados nesta competência.
              {{
                ["conferida", "fechada"].includes(detail.competency.status)
                  ? "Competência " + human(detail.competency.status) + "."
                  : "Prévia: ainda há conferências ou confirmação da competência."
              }}
              Campos ausentes aparecem como —.
            </p>
            <p
              v-if="detail.competency.validation_method === 'automatic'"
              class="alert"
            >
              Valores salvos por validação automática. A origem dos dados
              permanece registrada no histórico.
            </p>
            <p
              v-if="detail.values.some((v: any) => v.automatic_fill)"
              class="alert"
            >
              Campos complementares foram copiados do mês anterior ou
              preenchidos com 0,00 quando não havia valor salvo. A origem
              aparece na Conferência; os valores podem ser ajustados.
            </p>
            <div v-if="detail.competency.automation_pdf" class="alert">
              {{
                detail.competency.automation_pdf.source_version !==
                  detail.competency.version ||
                detail.competency.automation_pdf.source_company_version !==
                  detail.competency.company_version
                  ? "PDF desatualizado: a competência mudou após a geração."
                  : detail.competency.automation_pdf.saved_at
                    ? "PDF gravado na pasta da empresa em " +
                      date(detail.competency.automation_pdf.saved_at)
                    : "PDF gerado; falta confirmar a gravação na pasta da empresa."
              }}
              <small v-if="detail.competency.automation_pdf.relative_path"
                >{{ detail.competency.automation_pdf.root_label }} /
                {{ detail.competency.automation_pdf.relative_path }}</small
              >
            </div>
            <button
              :disabled="
                busy ||
                (!elevated &&
                  !['conferida', 'fechada'].includes(detail.competency.status))
              "
              @click="
                page = 'robot';
                documentRobot?.archiveCompetency(detail.competency.id);
              "
            >
              Gerar e salvar PDF na pasta da empresa
            </button>
            <div class="table-wrap">
              <table
                class="report-table"
                aria-label="Valores salvos na ficha desta competência"
              >
                <thead>
                  <tr>
                    <th>Vendas</th>
                    <th>Serviços</th>
                    <th>Total</th>
                    <th>Impostos</th>
                    <th>Compras</th>
                    <th>Resultado</th>
                    <th>Folga de caixa</th>
                    <th>Despesas</th>
                    <th>Resultado final</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{{ money(currentValues.vendas_mercadorias) }}</td>
                    <td>{{ money(currentValues.vendas_servicos) }}</td>
                    <td>{{ money(currentCalculation.receita) }}</td>
                    <td>{{ money(currentCalculation.impostos) }}</td>
                    <td>{{ money(currentValues.compras) }}</td>
                    <td>{{ money(currentCalculation.resultado) }}</td>
                    <td>{{ money(currentCalculation.folga_descontada) }}</td>
                    <td>{{ money(currentValues.despesas) }}</td>
                    <td>{{ money(currentCalculation.resultado_final) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div class="table-wrap">
              <table
                class="report-table"
                aria-label="Tributos salvos nesta competência"
              >
                <thead>
                  <tr>
                    <th v-for="t in currentTaxes.metrics" :key="t.key">
                      {{ t.label }}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td v-for="t in currentTaxes.metrics" :key="t.key">
                      {{ money(t.value) }}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <section v-if="simplesCompetency" class="panel padded">
              <h2>Folga de caixa · opcional</h2>
              <p v-if="fieldValue('folga_caixa')?.carry_forward" class="muted">
                Copiada de
                {{
                  String(
                    fieldValue("folga_caixa").carry_forward.month,
                  ).padStart(2, "0")
                }}/{{ fieldValue("folga_caixa").carry_forward.year }}.
                {{
                  fieldValue("folga_caixa")?.confirmation_method === "automatic"
                    ? "Salva automaticamente; altere se necessário."
                    : "Revise e salve a folga deste mês."
                }}
              </p>
              <p
                v-if="
                  fieldValue('folga_caixa')?.automatic_fill?.kind === 'zero'
                "
                class="muted"
              >
                Folga preenchida com 0,00 automaticamente, sem valor salvo no
                mês anterior. Altere se necessário.
              </p>
              <p class="muted">
                A conferência do Simples reúne os quatro campos dos PDFs e
                Despesas, preenchida manualmente. Se desejar usar o resultado
                final com folga, informe-a aqui. O valor sempre será descontado,
                mesmo negativo.
              </p>
              <label
                >Folga de caixa<input
                  aria-label="Folga de caixa do Simples"
                  v-model="draft.folga_caixa"
                  type="number"
                  step="0.01"
                  :disabled="busy || closed"
                  placeholder="Não informado"
                  @input="dirty = true"
              /></label>
              <div class="actions">
                <button :disabled="busy || closed" @click="copyPreviousCash">
                  Copiar folga do mês anterior
                </button>
                <button
                  class="primary"
                  :disabled="busy || closed"
                  @click="saveSimplesCash"
                >
                  Salvar folga de caixa
                </button>
              </div>
            </section>
            <h2>Uma ficha, todos os meses</h2>
            <p>
              O relatório consulta os valores confirmados de cada competência,
              incluindo os meses anteriores.
            </p>
            <button
              class="primary"
              @click="
                reportCompany = detail.competency.company_id;
                year = detail.competency.year;
                exportMonth = 0;
                run(loadReport);
              "
            >
              Abrir ficha anual →
            </button>
            <button
              @click="
                reportCompany = detail.competency.company_id;
                year = detail.competency.year;
                exportMonth = detail.competency.month;
                run(loadReport);
              "
            >
              Ver esta competência →
            </button>
          </section>
          <section v-if="tab === 'Histórico'" class="panel padded">
            <h2>Histórico auditável</h2>
            <p class="muted">
              Até 500 eventos mais recentes nesta tela. Histórico completo
              preservado no banco.
            </p>
            <div v-for="h in detail.history" class="history">
              <span class="timeline-dot"></span>
              <div>
                <b
                  >{{ h.actor || h.user_id }} ·
                  {{ h.action === "INSERT" ? "Inclusão" : "Alteração" }} ·
                  {{ h.entity_type }}</b
                ><small
                  >{{ date(h.created_at) }}
                  {{ h.reason ? "· " + h.reason : "" }}</small
                >
                <details>
                  <summary>Valores anteriores e novos</summary>
                  <pre>{{
                    JSON.stringify(
                      { anterior: h.old_value, novo: h.new_value },
                      null,
                      2,
                    )
                  }}</pre>
                </details>
              </div>
            </div>
          </section></template
        >
        <template v-if="page === 'jobs'">
          <div class="page-heading">
            <div>
              <span class="eyebrow">DOCUMENTOS</span>
              <h1>Leituras</h1>
              <p class="muted">
                Últimas 100 leituras. Acompanhe a fila e repita os arquivos que
                precisarem.
              </p>
            </div>
            <div class="actions">
              <button :disabled="busy" @click="run(refreshJobs)">
                Atualizar
              </button>
              <button
                :disabled="
                  busy ||
                  !jobs.some((j) =>
                    ['done', 'error', 'cancelled'].includes(j.status),
                  )
                "
                @click="clearCompletedJobs"
                title="Retirar da sua lista as leituras encerradas; preservar documentos e leituras em andamento"
              >
                Limpar leituras
              </button>
            </div>
          </div>
          <section class="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Empresa / competência</th>
                  <th>PDF</th>
                  <th>Andamento</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="j in jobs">
                  <td>
                    <b>{{ j.legal_name }}</b
                    ><small>{{ j.month }}/{{ j.year }}</small>
                  </td>
                  <td>
                    {{ human(j.document_type)
                    }}<small>{{ j.original_filename }}</small>
                  </td>
                  <td>
                    <b>{{ jobLabel(j.status, j.result?.extraction_quality) }}</b
                    ><small>{{ j.message }}</small
                    ><progress
                      v-if="j.status === 'running'"
                      aria-label="Leitura em andamento"
                    ></progress>
                  </td>
                  <td>
                    <button @click="run(() => open(j.competency_id))">
                      Abrir ficha</button
                    ><button
                      v-if="j.status === 'error'"
                      :disabled="busy"
                      @click="retryJob(j)"
                    >
                      Tentar novamente
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
            <p v-if="!jobs.length" class="empty">
              Nenhuma leitura na fila. Envie PDFs pela ficha da empresa.
            </p>
          </section>
        </template>
        <template v-if="page === 'trash' && admin">
          <div class="page-heading">
            <div>
              <h1>Lixeira</h1>
              <p class="muted">
                Registros excluídos ficam fora dos relatórios. Restaure a
                empresa antes dos lançamentos.
              </p>
            </div>
            <div class="actions">
              <button :disabled="busy" @click="run(loadTrash)">
                Atualizar
              </button>
              <button
                class="danger"
                :disabled="
                  busy ||
                  (!trash.companies.length && !trash.competencies.length)
                "
                @click="beginEmptyTrash"
              >
                Esvaziar lixeira
              </button>
            </div>
          </div>
          <p v-if="trash.pending_files" class="alert" role="status">
            {{ trash.pending_files }} PDF(s) aguardando remoção. A exclusão é
            retomada automaticamente enquanto o sistema estiver aberto.
          </p>
          <section class="panel table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Empresa</th>
                  <th>Tipo</th>
                  <th>Motivo / data</th>
                  <th>Ação</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="c in trash.companies">
                  <td>
                    {{ c.legal_name }}<small>{{ c.cnpj }}</small>
                  </td>
                  <td>Empresa</td>
                  <td>
                    {{ c.delete_reason }}<small>{{ date(c.deleted_at) }}</small>
                  </td>
                  <td>
                    <button
                      :disabled="busy"
                      @click="restoreRecord('companies', c)"
                    >
                      Restaurar empresa
                    </button>
                  </td>
                </tr>
                <tr v-for="c in trash.competencies">
                  <td>{{ c.legal_name }}</td>
                  <td>Lançamento {{ c.month }}/{{ c.year }}</td>
                  <td>
                    {{ c.delete_reason }}<small>{{ date(c.deleted_at) }}</small>
                  </td>
                  <td>
                    <button
                      :disabled="busy || !!c.company_deleted"
                      @click="restoreRecord('competencies', c)"
                    >
                      Restaurar lançamento
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
            <p
              v-if="!trash.companies.length && !trash.competencies.length"
              class="empty"
            >
              Lixeira vazia.
            </p>
          </section>
        </template>
        <template v-if="page === 'system' && admin">
          <div class="page-heading">
            <div>
              <h1>Diagnóstico</h1>
              <p class="muted">
                Verificação da instalação e das conexões do servidor.
              </p>
            </div>
            <button :disabled="busy" @click="run(loadDiagnostics)">
              Verificar novamente
            </button>
          </div>
          <section v-if="diagnostics" class="panel padded">
            <h2>Ambiente</h2>
            <p>
              Banco: <b>{{ diagnostics.database }}</b>
            </p>
            <p>
              Atualização 0.3:
              <b>{{
                diagnostics.migration
                  ? "Instalada"
                  : "Execute npm run db:migrate e reinicie"
              }}</b>
            </p>
            <p>
              Leitor: <b>{{ diagnostics.reader }}</b>
            </p>
            <p v-if="diagnostics.reader === 'openai'">
              Chave da API:
              {{ diagnostics.apiConfigured ? "Configurada" : "Ausente" }}
            </p>
            <table>
              <thead>
                <tr>
                  <th>Ferramenta</th>
                  <th>Resultado</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="t in diagnostics.tools">
                  <td>{{ t.name }}</td>
                  <td :class="{ danger: !t.ok }">
                    {{ t.ok ? "OK" : "Falha" }} · {{ t.message }}
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
        </template>
        <template v-if="page === 'reports'"
          ><div class="page-heading">
            <div>
              <span class="eyebrow">RELATÓRIOS · FICHA GESTÃO</span>
              <h1>Ficha Gestão</h1>
              <p class="muted">
                Informações por competência e evolução mensal da empresa.
              </p>
            </div>
            <button
              class="primary"
              :disabled="!annual || busy"
              @click="downloadPdf"
            >
              Baixar PDF</button
            ><button :disabled="!annual || busy" @click="exportReport">
              Baixar Excel
            </button>
            <label
              >Competência da ficha<select v-model.number="exportMonth">
                <option :value="0">Ano completo</option>
                <option v-for="m in 12" :value="m">
                  {{ monthNames[m - 1] }}/{{ year }}
                </option>
              </select></label
            >
          </div>
          <div class="filters panel">
            <label class="grow"
              >Empresa<select v-model="reportCompany" @change="run(loadReport)">
                <option value="">Selecione uma empresa</option>
                <option v-for="c in companies" :value="c.id">
                  {{ c.internal_code }} · {{ c.legal_name }}
                </option>
              </select></label
            ><label
              >Ano<input
                type="number"
                min="2000"
                max="2200"
                v-model.number="year"
                @change="run(loadReport)"
            /></label>
          </div>
          <div class="alert">
            Ficha gerencial com valores da Conferência. Competências ainda não
            confirmadas são apresentadas como preliminares.
          </div>
          <section v-if="annual" class="panel">
            <div class="report-brand report-document">
              <img
                src="/marca-rocha-ficha.png"
                alt="Ruberlei Rocha Contábil — marca do escritório"
                width="871"
                height="131"
              />
              <div class="report-document-title">
                <strong>FICHA GESTÃO</strong
                ><span>{{ reportIdentity?.formCode }}</span>
              </div>
              <div class="report-document-meta">
                <div class="report-company-fields">
                  <div>
                    <b>APELIDO</b
                    ><strong class="company-code">{{
                      reportIdentity?.code
                    }}</strong>
                  </div>
                  <div>
                    <b>CNPJ</b><span>{{ reportIdentity?.cnpj }}</span>
                  </div>
                  <div>
                    <b>RAZÃO SOCIAL</b><span>{{ reportIdentity?.name }}</span>
                  </div>
                </div>
                <div class="report-meta-cell">
                  <b>COLABORADOR</b
                  ><strong>{{ reportIdentity?.collaborator }}</strong>
                </div>
                <div class="report-meta-cell">
                  <b>COMPETÊNCIA</b
                  ><strong>{{ reportIdentity?.period }}</strong>
                </div>
              </div>
            </div>
            <div class="panel-heading">
              <div>
                <h2>Quadro gerencial</h2>
                <p class="muted">
                  {{ reportIdentity?.period }} · Valores em R$
                </p>
              </div>
              <span class="badge">Prévia do relatório</span>
            </div>
            <div class="table-wrap">
              <table class="report-table">
                <thead>
                  <tr>
                    <th>Mês / situação</th>
                    <th>Vendas</th>
                    <th>Serviços</th>
                    <th>Total</th>
                    <th>Impostos</th>
                    <th>Compras</th>
                    <th>Resultado</th>
                    <th>Folga de caixa</th>
                    <th>Despesas</th>
                    <th>Resultado final</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in annualRows">
                    <td>
                      {{ String(r.month).padStart(2, "0")
                      }}<small>{{
                        !r.status
                          ? "Não iniciado"
                          : ["conferida", "fechada"].includes(r.status)
                            ? human(r.status)
                            : "PRELIMINAR"
                      }}</small>
                      <small v-if="r.collaborator_name">{{
                        r.collaborator_name
                      }}</small>
                    </td>
                    <td>{{ money(r.values.vendas_mercadorias) }}</td>
                    <td>{{ money(r.values.vendas_servicos) }}</td>
                    <td>{{ money(r.calc.receita) }}</td>
                    <td>{{ money(r.calc.impostos) }}</td>
                    <td>{{ money(r.values.compras) }}</td>
                    <td>{{ money(r.calc.resultado) }}</td>
                    <td>{{ money(r.calc.folga_descontada) }}</td>
                    <td>{{ money(r.values.despesas) }}</td>
                    <td>{{ money(r.calc.resultado_final) }}</td>
                  </tr>
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total informado*</td>
                    <td v-for="v in annualTotals">{{ money(v) }}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p class="footnote">
              * Somente competências existentes. Se um campo estiver ausente em
              algum desses meses, seu total fica não identificado. Meses não
              iniciados não são tratados como receita zero. Resultado final =
              resultado − valor absoluto da folga de caixa. A folga é preenchida
              {{ simpleReport ? "na aba Ficha Gestão" : "na Conferência" }} de
              cada competência; sem valor confirmado, o resultado final fica não
              identificado.
            </p>
            <div class="panel-heading">
              <div>
                <h2>Tributos e carga total</h2>
                <p class="muted">
                  Valor e percentual sobre as vendas totais do mês
                </p>
              </div>
            </div>
            <div class="table-wrap">
              <table
                class="report-table tax-report-table"
                aria-label="Tributos e percentuais sobre vendas"
              >
                <thead>
                  <tr>
                    <th rowspan="2" scope="col">Mês</th>
                    <th
                      v-for="c in annualTaxColumns"
                      :key="c.key"
                      colspan="2"
                      scope="colgroup"
                    >
                      {{ c.label }}
                    </th>
                  </tr>
                  <tr>
                    <template v-for="c in annualTaxColumns" :key="c.key">
                      <th scope="col">Valor (R$)</th>
                      <th scope="col" class="percentage-cell">Sobre vendas</th>
                    </template>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="r in annualRows" :key="r.month">
                    <td>{{ String(r.month).padStart(2, "0") }}</td>
                    <template v-for="c in r.taxes.metrics" :key="c.key">
                      <td>{{ money(c.value) }}</td>
                      <td class="percentage-cell">
                        {{ percent(c.percentage) }}
                      </td>
                    </template>
                  </tr>
                </tbody>
                <tfoot>
                  <tr>
                    <td>Total informado*</td>
                    <template v-for="c in annualTaxTotals.metrics" :key="c.key">
                      <td>{{ money(c.value) }}</td>
                      <td class="percentage-cell">
                        {{ percent(c.percentage) }}
                      </td>
                    </template>
                  </tr>
                </tfoot>
              </table>
            </div>
            <p class="footnote">
              {{
                simpleReport
                  ? "Imposto do Simples = Total do Imposto do DAS. Resultado = mercadorias + serviços − imposto − compras − despesas."
                  : annualRegime === "misto"
                    ? "Cada competência mantém o regime da abertura: DAS no Simples e tributos separados nos demais."
                    : "Carga total = ICMS + IPI + PIS + COFINS + ISS + IRPJ + CSLL + CPP."
              }}
              Percentual = valor do tributo ÷ vendas totais (mercadorias +
              serviços) × 100. No total informado, usa os valores acumulados das
              competências existentes. Sem vendas positivas ou com dados
              ausentes, o percentual fica não identificado.
            </p>
            <section class="report-chart">
              <h2>Evolução mensal · {{ annual.year }}</h2>
              <div class="chart-scroll">
                <div class="monthly-chart" v-html="chartSvg"></div>
              </div>
              <p class="muted">
                Valores em R$. Meses sem lançamento ficam sem barras. * Mês com
                dados incompletos: são mostrados apenas os valores informados.
              </p>
              <details>
                <summary>Ver valores e colaboradores por mês</summary>
                <div class="table-wrap">
                  <table class="chart-data-table">
                    <thead>
                      <tr>
                        <th>Mês</th>
                        <th>Colaborador</th>
                        <th v-for="s in chartSeries" :key="s.key">
                          {{ s.label }}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="r in chartRows" :key="r.month">
                        <td>
                          {{ r.label
                          }}{{
                            !r.exists
                              ? " · Sem lançamento"
                              : r.incomplete
                                ? " · Incompleto"
                                : ""
                          }}
                        </td>
                        <td>
                          {{
                            annual.months.find((m: any) => m.month === r.month)
                              ?.collaborator_name || "—"
                          }}
                        </td>
                        <td v-for="s in chartSeries" :key="s.key">
                          {{ money(r.values[s.key]) }}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </details>
            </section>
            <footer class="report-footer">
              DOCUMENTO EMITIDO POR ROCHA CONTÁBIL
              <div>
                RESPONSÁVEL __________________ &nbsp; SUPERVISOR
                __________________ &nbsp; CLIENTE __________________
              </div>
            </footer>
          </section>
          <div v-else class="empty">
            <h3>Selecione uma empresa para consultar o ano.</h3>
          </div></template
        >
        <template v-if="page === 'users' && admin"
          ><div class="page-heading">
            <div>
              <span class="eyebrow">ADMINISTRAÇÃO</span>
              <h1>Equipe e acessos</h1>
            </div>
            <button
              class="primary"
              @click="
                newUser = {
                  email: '',
                  full_name: '',
                  password: '',
                  role: 'colaborador',
                }
              "
            >
              + Cadastrar usuário
            </button>
          </div>
          <div class="alert">
            Cadastre a equipe e controle permissões. Cada pessoa deve usar seu
            próprio acesso. O primeiro administrador é configurado conforme o
            LEIA-ME.
          </div>
          <section class="panel">
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Nome / e-mail</th>
                    <th>Perfil</th>
                    <th>Acesso</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="p in profiles" :key="p.id">
                    <td>
                      <b>{{ p.full_name }}</b
                      ><small>{{ p.email }}</small>
                    </td>
                    <td>
                      <select v-model="p.role" :disabled="p.id === me.id">
                        <option
                          v-for="role in [
                            'administrador',
                            'supervisor',
                            'colaborador',
                          ]"
                        >
                          {{ role }}
                        </option>
                      </select>
                    </td>
                    <td>
                      {{ p.is_active ? "Ativo" : "Inativo" }}
                    </td>
                    <td>
                      <button
                        :disabled="busy || p.id === me.id"
                        @click="profileChange(p)"
                      >
                        Salvar perfil
                      </button>
                      <button
                        :disabled="busy || p.id === me.id"
                        @click="setUserActive(p, !p.is_active)"
                      >
                        {{ p.is_active ? "Inativar" : "Reativar" }}
                      </button>
                      <button
                        class="danger"
                        :disabled="busy || p.id === me.id"
                        @click="askDeleteUser(p)"
                      >
                        Excluir acesso
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section>
          <section v-if="deletedProfiles.length" class="panel padded">
            <h2>Acessos excluídos</h2>
            <p class="muted">
              O histórico das fichas é preservado. Exclusão pendente significa
              que o acesso já está bloqueado, mas a autenticação precisa
              concluir a operação.
            </p>
            <div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Usuário</th>
                    <th>Situação</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="p in deletedProfiles" :key="p.id">
                    <td>
                      <b>{{ p.full_name }}</b
                      ><small>{{ p.email }}</small>
                      <small>{{ p.delete_reason }}</small>
                    </td>
                    <td>
                      {{
                        p.auth_deleted_at
                          ? "Acesso excluído"
                          : "Exclusão pendente — acesso bloqueado"
                      }}
                    </td>
                    <td>
                      <button
                        v-if="!p.auth_deleted_at"
                        :disabled="busy"
                        @click="deleteUserAccess(p)"
                      >
                        Concluir exclusão
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          </section></template
        >
        <aside v-if="preview" class="pdf-preview">
          <div class="panel-heading">
            <b>Documento · página {{ preview.page }}</b
            ><button @click="closePreview">Fechar ×</button>
          </div>
          <p class="muted">
            Compare os valores e navegue pelas páginas do PDF.
          </p>
          <iframe
            :src="preview.url + '#page=' + preview.page"
            title="Documento de origem"
          ></iframe>
          <a
            :href="preview.url + '#page=' + preview.page"
            target="_blank"
            rel="noopener"
            >Abrir documento em outra guia</a
          >
        </aside>
      </main>
      <footer class="app-footer">
        ROCHA CONTÁBIL <span>Ficha Gestão · v0.10.0 · Validação inicial</span>
      </footer>
    </div>
  </div>
  <div
    v-if="emptyTrashDialog"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Esvaziar lixeira"
  >
    <form class="modal small-modal" @submit.prevent="emptyTrash">
      <div class="panel-heading">
        <h2>Esvaziar lixeira</h2>
        <button
          type="button"
          :disabled="busy"
          @click="emptyTrashDialog = null"
          aria-label="Cancelar exclusão definitiva"
        >
          ×
        </button>
      </div>
      <p>
        Serão excluídas definitivamente
        <b>{{ emptyTrashDialog.companies }} empresa(s)</b> e
        <b>{{ emptyTrashDialog.competencies }} competência(s)</b> que estão na
        lixeira, incluindo os PDFs vinculados.
      </p>
      <p class="alert error">
        Após confirmar, esses registros não poderão ser restaurados pela
        lixeira.
      </p>
      <label
        >Digite ESVAZIAR para confirmar<input
          v-model="emptyTrashConfirm"
          aria-label="Confirmação para esvaziar lixeira"
          autocomplete="off"
          required
      /></label>
      <p v-if="error" class="alert error">{{ error }}</p>
      <div class="actions">
        <button type="button" :disabled="busy" @click="emptyTrashDialog = null">
          Cancelar</button
        ><button
          class="danger"
          :disabled="busy || emptyTrashConfirm !== 'ESVAZIAR'"
        >
          Excluir definitivamente tudo da lixeira
        </button>
      </div>
    </form>
  </div>
  <div
    v-if="deletion"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Excluir registro"
  >
    <form class="modal small-modal" @submit.prevent="deleteRecord">
      <div class="panel-heading">
        <h2>
          {{
            deletion.type === "companies"
              ? "Excluir empresa"
              : "Excluir lançamento"
          }}
        </h2>
        <button type="button" :disabled="busy" @click="deletion = null">
          ×
        </button>
      </div>
      <p>
        <b>{{ deletion.label }}</b>
      </p>
      <p>
        {{
          deletion.type === "companies"
            ? "A empresa e seus lançamentos sairão das consultas e relatórios."
            : "Somente este lançamento por competência sairá das consultas e relatórios."
        }}
        A restauração fica disponível na lixeira para o administrador.
      </p>
      <p>Competências fechadas precisam ser reabertas antes da exclusão.</p>
      <label
        >Motivo<input
          v-model="deleteReason"
          required
          minlength="3"
          maxlength="1000"
      /></label>
      <label
        >Digite {{ deletion.token }} para confirmar<input
          v-model="deleteConfirm"
          required
          autocomplete="off"
      /></label>
      <p v-if="error" class="alert error">{{ error }}</p>
      <button
        class="danger"
        :disabled="busy || deleteConfirm !== deletion.token"
      >
        Excluir e mover para lixeira
      </button>
    </form>
  </div>
  <div
    v-if="comparison"
    class="modal-backdrop"
    role="dialog"
    aria-modal="true"
    aria-label="Comparação mensal"
  >
    <section class="modal">
      <div class="panel-heading">
        <h2>
          Comparação com
          {{ String(comparison.previousPeriod.month).padStart(2, "0") }}/{{
            comparison.previousPeriod.year
          }}
        </h2>
        <button @click="comparison = null">×</button>
      </div>
      <p v-if="!comparison.exists" class="alert">
        Mês anterior sem lançamento. Não há base para comparação.
      </p>
      <label
        >Destacar variação a partir de (%)<input
          type="number"
          min="0"
          v-model.number="comparisonThreshold"
      /></label>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Campo</th>
              <th>Anterior</th>
              <th>Atual</th>
              <th>Diferença</th>
              <th>Variação</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in comparison.rows"
              :class="{
                'variation-alert':
                  r.percent !== null &&
                  Math.abs(Number(r.percent)) >= comparisonThreshold,
              }"
            >
              <td>{{ r.label }}</td>
              <td>{{ money(r.previous) }}</td>
              <td>{{ money(r.current) }}</td>
              <td>{{ money(r.difference) }}</td>
              <td>{{ r.percent === null ? "Sem base" : r.percent + "%" }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="muted">
        Comparação dos valores informados. A variação é um sinal para revisão;
        campos ausentes e base zero não geram percentual.
      </p>
    </section>
  </div>
  <div
    v-if="userDeletion"
    class="modal-backdrop"
    @click.self="userDeletion = null"
  >
    <section
      class="modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-user-title"
    >
      <button class="close" :disabled="busy" @click="userDeletion = null">
        ×
      </button>
      <h2 id="delete-user-title">Excluir acesso de usuário</h2>
      <p>
        <b>{{ userDeletion.full_name }}</b
        ><br />{{ userDeletion.email }}
      </p>
      <p>
        O acesso será excluído da equipe e da autenticação. A exclusão é
        definitiva; empresas, documentos e histórico das fichas serão
        preservados. Para suspender temporariamente, use Inativar.
      </p>
      <p v-if="userDeletion.impact" class="muted">
        Vínculos preservados: {{ userDeletion.impact.companies }} empresa(s),
        {{ userDeletion.impact.competencies }} competência(s),
        {{ userDeletion.impact.documents }} documento(s) enviado(s) e
        {{ userDeletion.impact.history }} evento(s) de histórico.
      </p>
      <label
        >Motivo da exclusão<textarea
          v-model="userDeleteReason"
          aria-label="Motivo da exclusão do usuário"
        />
      </label>
      <label
        >Digite o e-mail para confirmar<input
          v-model="userDeleteEmail"
          aria-label="E-mail de confirmação da exclusão"
          autocomplete="off"
      /></label>
      <button
        class="danger"
        :disabled="
          busy ||
          !userDeletion.impact ||
          userDeleteReason.trim().length < 3 ||
          userDeleteEmail.trim().toLowerCase() !==
            userDeletion.email.toLowerCase()
        "
        @click="deleteUserAccess()"
      >
        Confirmar exclusão do acesso
      </button>
    </section>
  </div>
  <div v-if="editor" class="modal-backdrop">
    <form class="modal" @submit.prevent="saveCompany">
      <div class="panel-heading">
        <h2>{{ editor.id ? "Editar empresa" : "Nova empresa" }}</h2>
        <button type="button" @click="editor = null" aria-label="Fechar">
          ×
        </button>
      </div>
      <div class="form-grid">
        <label
          >Código interno<input
            v-model="editor.internal_code"
            required /></label
        ><label
          >CNPJ<input
            v-model="editor.cnpj"
            required
            placeholder="Somente números" /></label
        ><label class="full"
          >Razão social<input v-model="editor.legal_name" required /></label
        ><label class="full"
          >Nome fantasia / nome no DAS (opcional)<input
            v-model="editor.trade_name"
            maxlength="200"
          />
          <small
            >Se o cadastro usa um apelido muito diferente da razão social
            impressa no DAS, informe aqui o nome do documento para as próximas
            leituras.</small
          ></label
        ><label
          >Regime atual<select v-model="editor.default_tax_regime">
            <option v-for="s in regimes" :value="s">{{ human(s) }}</option>
          </select></label
        ><label
          >Responsável<select v-model="editor.responsible_user_id">
            <option :value="null">Não definido</option>
            <option
              v-for="p in profiles.filter((p) => p.is_active)"
              :value="p.id"
            >
              {{ p.full_name }}
            </option>
          </select></label
        ><label
          >Supervisor<select v-model="editor.supervisor_user_id">
            <option :value="null">Não definido</option>
            <option
              v-for="p in profiles.filter(
                (p) => p.is_active && p.role !== 'colaborador',
              )"
              :value="p.id"
            >
              {{ p.full_name }}
            </option>
          </select></label
        ><label
          >Carga de referência (%)<input
            type="number"
            step="0.0001"
            v-model="editor.tax_load_reference" /></label
        ><label
          >Margem de referência (%)<input
            type="number"
            step="0.0001"
            v-model="editor.margin_reference" /></label
        ><label
          >Aplicabilidade do IPI<select v-model="ipiSelection">
            <option value="pending">A confirmar</option>
            <option value="yes">Sim, apura IPI</option>
            <option value="no">Não se aplica</option>
          </select></label
        ><label class="check"
          ><input type="checkbox" v-model="editor.is_active" />Empresa
          ativa</label
        >
      </div>
      <p class="muted">
        Alterações cadastrais não modificam as competências anteriores.
      </p>
      <p v-if="error" class="alert error">{{ error }}</p>
      <button class="primary" :disabled="busy">Salvar empresa</button>
    </form>
  </div>
  <div v-if="createMonth" class="modal-backdrop">
    <form class="modal small-modal" @submit.prevent="addMonth">
      <div class="panel-heading">
        <h2>Nova competência</h2>
        <button type="button" @click="createMonth = false">×</button>
      </div>
      <label for="competency-company-search"
        >Buscar empresa por nome, código ou CNPJ<input
          id="competency-company-search"
          v-model="newCompanySearch"
          placeholder="Digite para localizar"
          @input="newCompany = ''"
      /></label>
      <label
        >Empresa<select
          v-model="newCompany"
          required
          aria-label="Empresa da competência"
        >
          <option value="">Selecione</option>
          <option v-for="c in monthCompanies" :value="c.id">
            {{ c.internal_code }} · {{ c.legal_name
            }}{{
              c.ipi_review_required && !isSimples(c.default_tax_regime)
                ? " · IPI a confirmar"
                : ""
            }}
          </option>
        </select></label
      >
      <div class="form-grid">
        <label
          >Mês<select v-model.number="month" required>
            <option v-for="n in 12" :value="n">{{ n }}</option>
          </select></label
        ><label
          >Ano<input
            type="number"
            v-model.number="year"
            min="2000"
            max="2200"
            required
        /></label>
      </div>
      <p class="muted">
        O mês começa sem valores financeiros. Regime, IPI e responsáveis são
        copiados do cadastro atual. No Simples Nacional, a conferência utiliza
        ICMS e DAS.
      </p>
      <p v-if="error" class="alert error">{{ error }}</p>
      <section
        v-if="
          newMonthCompany?.ipi_review_required &&
          !isSimples(newMonthCompany.default_tax_regime)
        "
        class="ipi-opening"
      >
        <h3>Confirme o IPI desta empresa</h3>
        <p class="muted">
          A planilha não informou a aplicabilidade do IPI. Essa confirmação será
          salva no cadastro para os próximos meses.
        </p>
        <label v-if="admin"
          >A empresa apura IPI?<select
            v-model="newMonthIpiChoice"
            required
            aria-label="Confirmar IPI da empresa"
          >
            <option value="">Selecione</option>
            <option value="yes">Sim, apura IPI</option>
            <option value="no">Não se aplica</option>
          </select></label
        >
        <p v-else class="alert warn">
          Solicite ao administrador a confirmação do IPI. A empresa já pode ser
          selecionada; falta apenas essa definição cadastral.
        </p>
      </section>
      <p v-if="!monthCompanies.length" class="muted">
        Nenhuma empresa ativa corresponde à busca.
      </p>
      <button
        class="primary"
        :disabled="
          busy ||
          !month ||
          !newCompany ||
          (newMonthCompany?.ipi_review_required &&
            !isSimples(newMonthCompany.default_tax_regime) &&
            (!admin || !newMonthIpiChoice))
        "
      >
        Criar e abrir ficha
      </button>
    </form>
  </div>
  <div v-if="newUser" class="modal-backdrop">
    <form class="modal small-modal" @submit.prevent="saveUser">
      <div class="panel-heading">
        <h2>Novo usuário</h2>
        <button type="button" @click="newUser = null">×</button>
      </div>
      <label>Nome completo<input v-model="newUser.full_name" required /></label
      ><label
        >E-mail<input v-model="newUser.email" type="email" required /></label
      ><label
        >Senha inicial<input
          v-model="newUser.password"
          type="password"
          minlength="12"
          autocomplete="new-password"
          required /></label
      ><label
        >Perfil<select v-model="newUser.role">
          <option
            v-for="role in ['colaborador', 'supervisor', 'administrador']"
          >
            {{ role }}
          </option>
        </select></label
      >
      <p class="muted">
        Forneça a senha por canal seguro. O usuário pode trocá-la usando a
        recuperação de senha.
      </p>
      <p v-if="error" class="alert error">{{ error }}</p>
      <button class="primary" :disabled="busy">Cadastrar usuário</button>
    </form>
  </div>
</template>
