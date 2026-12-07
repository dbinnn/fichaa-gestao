<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { api } from "../api";
import {
  BrowserFolderWriter,
  writableFolder,
  archivePlan,
} from "../robot/archive";
import {
  BrowserFolderReader,
  docLabels,
  months,
  readableError,
  type ReadDirectoryHandle,
  type FolderReader,
} from "../robot/files";
import {
  previewBatch,
  uploadBatch,
  applyRobotStatus,
  type Company,
  type CompanyPlan,
  type PreviewResult,
  type RunControl,
  type RobotApi,
} from "../robot/import";
const props = defineProps<{ companies: Company[]; canAutoSave?: boolean }>();
const automatic = ref(!!props.canAutoSave);
watch(
  () => props.canAutoSave,
  (allowed) => {
    if (!allowed) automatic.value = false;
  },
);
const emit = defineEmits<{
  notice: [message: string];
  changed: [];
  open: [id: string];
  ready: [ids: string[]];
}>();
const reader = shallowRef<FolderReader | null>(null);
const year = ref(new Date().getFullYear()),
  month = ref(new Date().getMonth() + 1);
const search = ref(""),
  selected = ref<string[]>([]),
  plans = ref<CompanyPlan[]>([]);
const preview = shallowRef<PreviewResult | null>(null);
const phase = ref<
  "idle" | "preview" | "upload" | "monitor" | "archive" | "done"
>("idle");
const error = ref(""),
  message = ref(""),
  stopping = ref(false),
  finished = ref(false);
let control: RunControl = { stopped: false };
let alive = true,
  monitorTimer: ReturnType<typeof setTimeout> | undefined;
let generation = 0;
let polling = false;
const locked = computed(() =>
  ["preview", "upload", "monitor", "archive"].includes(phase.value),
);
const active = computed(() => props.companies.filter((c) => c.is_active));
const visible = computed(() =>
  active.value.filter((c) =>
    `${c.internal_code} ${c.legal_name}`
      .toLowerCase()
      .includes(search.value.toLowerCase()),
  ),
);
const selectedCompanies = computed(() =>
  active.value.filter((c) => selected.value.includes(c.id)),
);
const found = computed(() =>
  plans.value.reduce(
    (n, p) => n + p.documents.filter((d) => d.state === "found").length,
    0,
  ),
);
const uploaded = computed(() =>
  plans.value.reduce((n, p) => n + p.uploaded, 0),
);
const ready = computed(
  () =>
    plans.value.filter(
      (p) =>
        p.summary === "Documentos processados. Falta a conferência manual.",
    ).length,
);
const issues = computed(
  () =>
    plans.value.filter(
      (p) => p.problem || /necessária|pendentes|ausentes/.test(p.summary),
    ).length,
);
const preserved = computed(() => plans.value.filter((p) => p.preserved).length);
const archived = computed(
  () => plans.value.filter((p) => p.archive?.state === "saved").length,
);
const archivePending = computed(
  () =>
    plans.value.filter(
      (p) => p.problem || (p.archive && p.archive.state !== "saved"),
    ).length,
);
const supported = computed(
  () =>
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "showDirectoryPicker" in window,
);
function sync() {
  plans.value = [...plans.value];
}
function invalidate() {
  if (locked.value) return;
  preview.value = null;
  plans.value = [];
  message.value = "";
  finished.value = false;
  phase.value = "idle";
}
watch([year, month, selected, automatic], invalidate, { deep: true });
// Keep server traffic below the existing office-wide API limit, even for large batches.
let nextRequest = 0;
const robotApi: RobotApi = async (route, options) => {
  const wait = Math.max(0, nextRequest - Date.now());
  if (wait) await new Promise((r) => setTimeout(r, wait));
  if (!alive) throw Error("Execução encerrada.");
  nextRequest = Date.now() + 850;
  for (let attempt = 0; ; attempt++) {
    if (control.stopped) throw Error("Lote interrompido.");
    try {
      return await api(route, options);
    } catch (e) {
      const failure = e as Error & { status?: number; retryAfter?: number };
      if ([401, 403].includes(failure.status || 0)) {
        control.stopped = true;
        error.value =
          failure.message + " Entre novamente antes de retomar o lote.";
        throw e;
      }
      if (failure.status !== 429 || attempt >= 2) throw e;
      const seconds = Math.min(60, Math.max(1, failure.retryAfter || 60));
      message.value = `Aguardando ${seconds}s para respeitar o limite de requisições do sistema…`;
      const deadline = Date.now() + seconds * 1000;
      while (alive && !control.stopped && Date.now() < deadline)
        await new Promise((r) =>
          setTimeout(r, Math.min(250, deadline - Date.now())),
        );
      if (!alive) throw Error("Execução encerrada.");
    }
  }
};
async function connectFolder(forWriting = automatic.value) {
  error.value = "";
  if (!supported.value) {
    error.value =
      "Abra no Chrome ou Edge pelo endereço localhost ou por HTTPS para selecionar a pasta da rede.";
    return;
  }
  try {
    const win = window as unknown as {
      showDirectoryPicker(options: {
        mode: "read" | "readwrite";
        id: string;
      }): Promise<ReadDirectoryHandle>;
    };
    // Picker must be called directly in the click handler, before asynchronous work.
    const handle = await win.showDirectoryPicker({
      mode: forWriting ? "readwrite" : "read",
      id: "ficha-gestao-documentos",
    });
    reader.value = forWriting
      ? new BrowserFolderWriter(handle)
      : new BrowserFolderReader(handle);
    invalidate();
    message.value =
      "Pasta autorizada: " +
      handle.name +
      ". Selecione a competência e as empresas para localizar os PDFs.";
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "AbortError"))
      error.value = readableError(e);
  }
}
function selectVisible(value: boolean) {
  const ids = visible.value.map((c) => c.id);
  selected.value = value
    ? [...new Set([...selected.value, ...ids])]
    : selected.value.filter((id) => !ids.includes(id));
}
async function locate() {
  if (!reader.value || !selectedCompanies.value.length || locked.value) return;
  generation++;
  control = { stopped: false };
  stopping.value = false;
  error.value = "";
  message.value = "Localizando documentos…";
  finished.value = false;
  preview.value = null;
  plans.value = [];
  phase.value = "preview";
  try {
    const result = await previewBatch(
      reader.value,
      selectedCompanies.value,
      { year: Number(year.value), month: Number(month.value) },
      robotApi,
      control,
      (rows) => {
        plans.value = rows;
        message.value = `Localizando documentos: ${rows.length}/${selectedCompanies.value.length} empresa(s)…`;
      },
    );
    if (control.stopped) {
      message.value = "Prévia interrompida. Gere outra prévia para iniciar.";
      return;
    }
    preview.value = result;
    message.value = `${result.plans.length} empresa(s) verificadas. Confira a relação antes de iniciar o envio.`;
  } catch (e) {
    error.value = readableError(e);
  } finally {
    if (alive) phase.value = "idle";
  }
}
async function start() {
  if (!preview.value || !reader.value || locked.value) return;
  if (automatic.value && !writableFolder(reader.value)) {
    error.value =
      "Autorize a pasta para leitura e gravação antes de iniciar o modo automático.";
    return;
  }
  generation++;
  control = { stopped: false };
  error.value = "";
  stopping.value = false;
  phase.value = "upload";
  try {
    await uploadBatch(preview.value, reader.value, robotApi, control, sync);
    if (!alive) return;
    emit("changed");
    if (control.stopped) {
      phase.value = "done";
      message.value =
        "Envio interrompido. Os documentos já recebidos continuam na fila de leitura. Confira-os em Leituras.";
      emit("notice", message.value);
      return;
    }
    phase.value = "monitor";
    message.value = "Envio concluído. Aguardando a leitura dos PDFs…";
    await monitor();
  } catch (e) {
    error.value = readableError(e);
    phase.value = "done";
  }
}
async function monitor() {
  if (!alive || polling || phase.value !== "monitor") return;
  const ownGeneration = generation;
  const ownPlans = [...plans.value];
  polling = true;
  try {
    const monitored = ownPlans.filter(
      (p) => p.competencyId && !p.problem && (!p.preserved || automatic.value),
    );
    const statuses: any[] = [];
    for (let offset = 0; offset < monitored.length; offset += 100) {
      if (!alive || control.stopped || ownGeneration !== generation) return;
      statuses.push(
        ...(await robotApi("/robot/status", {
          method: "POST",
          body: JSON.stringify({
            competency_ids: monitored
              .slice(offset, offset + 100)
              .map((p) => p.competencyId),
          }),
        })),
      );
    }
    if (!alive || control.stopped || ownGeneration !== generation) return;
    for (const plan of monitored)
      applyRobotStatus(
        plan,
        statuses.find((c) => c.id === plan.competencyId),
      );
    sync();
    error.value = "";
    if (automatic.value && writableFolder(reader.value)) {
      for (const plan of ownPlans) {
        if (control.stopped || !alive || generation !== ownGeneration) return;
        if (
          plan.competencyId &&
          !plan.problem &&
          !plan.reading &&
          !plan.automaticAttempted
        )
          await archivePlan(
            plan,
            reader.value,
            { year: Number(year.value), month: Number(month.value) },
            robotApi,
            control,
            sync,
          );
      }
    }
    if (!plans.value.some((p) => p.reading)) {
      finished.value = true;
      phase.value = "done";
      message.value = automatic.value
        ? `Lote finalizado: ${archived.value} PDF(s) gravado(s) nas pastas das empresas; ${archivePending.value} com revisão ou gravação pendente.`
        : `Lote finalizado: ${ready.value} empresa(s) com documentos processados, ${issues.value} com pendências e ${preserved.value} preservada(s). Falta a conferência manual dos valores e documentos.`;
      emit("notice", message.value);
      emit("changed");
      emit(
        "ready",
        (automatic.value ? [] : plans.value)
          .filter((p) => p.competencyId && p.reviewReady)
          .map((p) => p.competencyId!),
      );
    }
  } catch (e) {
    if (ownGeneration === generation && alive)
      error.value =
        "Não foi possível consultar a leitura: " +
        readableError(e) +
        " Os PDFs já enviados continuam no servidor.";
  } finally {
    polling = false;
    if (control.stopped && phase.value === "monitor") phase.value = "done";
    if (alive && !control.stopped && phase.value === "monitor")
      monitorTimer = setTimeout(
        monitor,
        ownGeneration === generation ? 10000 : 0,
      );
  }
}
async function generateAgain(plan: CompanyPlan) {
  if (locked.value || !writableFolder(reader.value)) {
    error.value =
      "Selecione a pasta com permissão de gravação antes de gerar o PDF.";
    return;
  }
  control = { stopped: false };
  stopping.value = false;
  error.value = "";
  phase.value = "archive";
  try {
    await archivePlan(
      plan,
      reader.value,
      { year: Number(year.value), month: Number(month.value) },
      robotApi,
      control,
      sync,
    );
    emit("changed");
  } finally {
    phase.value = "done";
  }
}
async function archiveCompetency(id: string) {
  if (locked.value) {
    emit("notice", "Aguarde o lote atual terminar para gerar outra ficha.");
    return;
  }
  if (!writableFolder(reader.value)) await connectFolder(true);
  if (!writableFolder(reader.value)) return;
  control = { stopped: false };
  stopping.value = false;
  error.value = "";
  phase.value = "archive";
  try {
    const detail = await robotApi("/competencies/" + id),
      c = detail.competency;
    const co = props.companies.find((company) => company.id === c.company_id);
    if (!co) throw Error("Empresa não disponível na lista atual.");
    year.value = c.year;
    month.value = c.month;
    const plan: CompanyPlan = {
      company: { ...co },
      competencyId: id,
      documents: [],
      problem: "",
      preserved: ["conferida", "fechada"].includes(c.status),
      uploaded: 0,
      reading: false,
      summary: "Preparando ficha da competência…",
    };
    plans.value = [plan];
    await archivePlan(
      plan,
      reader.value,
      { year: c.year, month: c.month },
      robotApi,
      control,
      sync,
    );
    finished.value = true;
    message.value = plan.archive?.message || plan.summary;
    emit("changed");
  } catch (e) {
    error.value = readableError(e);
  } finally {
    phase.value = "done";
  }
}
defineExpose({ archiveCompetency });
function stop() {
  control.stopped = true;
  stopping.value = true;
  if (monitorTimer) clearTimeout(monitorTimer);
  if (phase.value === "monitor") {
    generation++;
    phase.value = "done";
    message.value =
      "Lote interrompido. Consulte os resultados abaixo; PDFs ainda não gravados podem ser gerados novamente. Leituras já enviadas continuam em Leituras.";
  }
}
function unload(event: BeforeUnloadEvent) {
  if (locked.value) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onMounted(() => window.addEventListener("beforeunload", unload));
onBeforeUnmount(() => {
  alive = false;
  control.stopped = true;
  if (monitorTimer) clearTimeout(monitorTimer);
  window.removeEventListener("beforeunload", unload);
});
function downloadReport() {
  const cell = (value: unknown) => {
    let s = String(value ?? "");
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  const rows: unknown[][] = [
    [
      "Código",
      "Empresa",
      "Competência",
      "Resultado",
      "Documento",
      "Arquivo relativo",
      "Situação",
      "PDF da ficha",
      "Arquivo da ficha",
    ],
  ];
  for (const p of plans.value) {
    const docs = p.documents.length ? p.documents : [null];
    for (const d of docs)
      rows.push([
        p.company.internal_code,
        p.company.legal_name,
        `${String(month.value).padStart(2, "0")}/${year.value}`,
        p.problem || p.summary,
        d ? docLabels[d.type] : "",
        d?.path?.join("/"),
        d?.message,
        p.archive?.message,
        p.archive?.relative_path,
      ]);
  }
  const url = URL.createObjectURL(
    new Blob(["\uFEFF" + rows.map((r) => r.map(cell).join(";")).join("\r\n")], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `robo-documentos-${year.value}-${String(month.value).padStart(2, "0")}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
</script>

<template>
  <section class="document-robot">
    <div class="page-heading">
      <div>
        <span class="eyebrow">IMPORTAÇÃO EM LOTE</span>
        <h1>Robô de documentos</h1>
        <p class="muted">
          Localize os PDFs, preencha as competências e salve a Ficha Gestão na
          pasta de cada empresa.
        </p>
      </div>
    </div>
    <div v-if="error" class="alert error" role="alert">{{ error }}</div>
    <div v-if="message" class="alert" role="status" aria-live="polite">
      {{ message }}
    </div>
    <article class="panel padded robot-setup">
      <div>
        <h2>1. Conectar a pasta</h2>
        <p>
          Selecione a pasta geral disponível neste computador. Faça o mapeamento
          de rede ou conecte a VPN no Windows, se necessário. Autorize a pasta
          do ano (por exemplo <code>E:\2026</code>) ou a unidade que contém os
          anos.
        </p>
        <label class="robot-mode"
          ><input
            type="checkbox"
            v-model="automatic"
            :disabled="locked || !canAutoSave"
          />
          Modo automático: validar, salvar valores e gravar a Ficha Gestão em
          PDF
        </label>
        <p v-if="!canAutoSave" class="muted">
          O salvamento automático exige supervisor ou administrador.
          Competências confirmadas podem ser arquivadas pela aba Ficha Gestão.
        </p>
        <p v-if="automatic" class="muted">
          Os PDFs serão gravados em FISCAL / APURACAO / pasta do mês. Campos
          complementares ausentes serão copiados do mês anterior; sem valor
          salvo, recebem 0,00. O PDF atual tem prioridade. Você pode ajustar os
          valores depois.
        </p>
        <button :disabled="locked" @click="connectFolder()">
          {{
            reader ? "Trocar / autorizar pasta geral" : "Conectar pasta geral"
          }}</button
        ><span class="muted" v-if="reader"> Pasta: {{ reader.name }}</span>
        <p class="muted">
          {{
            automatic
              ? "Autorize leitura e gravação para salvar os PDFs da Ficha Gestão nas pastas das empresas."
              : "Acesso somente para leitura."
          }}
          Os documentos das empresas selecionadas serão enviados ao sistema.
          Mantenha esta aba aberta durante o lote.
        </p>
        <p class="muted" v-if="!supported">
          A seleção de pastas requer Chrome/Edge em localhost ou HTTPS.
        </p>
      </div>
      <div>
        <h2>2. Escolher competência</h2>
        <div class="robot-controls">
          <label
            >Ano<input
              v-model.number="year"
              type="number"
              min="2000"
              max="2200"
              :disabled="locked" /></label
          ><label
            >Mês<select v-model.number="month" :disabled="locked">
              <option v-for="(name, index) in months" :value="index + 1">
                {{ String(index + 1).padStart(2, "0") }} — {{ name }}
              </option>
            </select></label
          >
        </div>
        <p class="muted">
          Lucro Real/Presumido: ICMS, PIS/COFINS, CPP e IPI quando aplicável.
          Simples Nacional: preferência pelo DAS retificado. Se a pasta do mês
          não contiver ICMS, o documento será marcado Não se aplica / não
          possui.
        </p>
      </div>
    </article>
    <article class="panel padded">
      <h2>3. Selecionar empresas</h2>
      <div class="robot-controls">
        <label class="robot-search"
          >Buscar por código ou nome<input
            v-model="search"
            placeholder="Código ou nome da empresa"
            :disabled="locked" /></label
        ><button @click="selectVisible(true)" :disabled="locked">
          Selecionar filtradas</button
        ><button @click="selectVisible(false)" :disabled="locked">
          Desmarcar filtradas</button
        ><b>{{ selectedCompanies.length }} selecionada(s)</b>
      </div>
      <div class="robot-companies">
        <label v-for="co in visible" :key="co.id"
          ><input
            type="checkbox"
            v-model="selected"
            :value="co.id"
            :disabled="locked"
          /><span
            ><b>{{ co.internal_code }}</b> — {{ co.legal_name
            }}<small
              v-if="
                co.ipi_review_required &&
                co.default_tax_regime !== 'simples_nacional'
              "
              >IPI a definir no cadastro</small
            ></span
          ></label
        >
        <p v-if="!visible.length" class="muted">
          Nenhuma empresa ativa neste filtro.
        </p>
      </div>
      <div class="robot-actions">
        <button
          class="primary"
          @click="locate"
          :disabled="locked || !reader || !selectedCompanies.length"
        >
          {{
            phase === "preview" ? "Localizando…" : "Localizar documentos"
          }}</button
        ><button
          class="primary"
          @click="start"
          :disabled="
            locked ||
            !preview ||
            !plans.some((p) => !p.problem && (!p.preserved || automatic))
          "
        >
          {{
            automatic
              ? "Iniciar leitura, salvar valores e PDFs"
              : "Iniciar envio e leitura"
          }}</button
        ><button v-if="locked" @click="stop" :disabled="stopping">
          {{ stopping ? "Interrompendo…" : "Interromper lote" }}</button
        ><button v-if="plans.length" @click="downloadReport">
          Baixar relatório do lote
        </button>
      </div>
      <p class="muted">
        A prévia localiza por código de empresa e mês. Ao iniciar, as
        competências novas serão abertas mesmo quando houver PDFs ausentes. PDFs
        já anexados são preservados, com prioridade para atualizar o DAS normal
        pelo retificado. Competências conferidas/fechadas são preservadas. Ao
        terminar a leitura,
        {{
          automatic
            ? "o sistema validará os dados e gravará as fichas completas. Pendências serão sinalizadas por empresa."
            : "confira e salve os valores manualmente."
        }}
      </p>
    </article>
    <article v-if="plans.length" class="panel padded">
      <div class="robot-controls">
        <h2>{{ finished ? "Resultado do lote" : "Documentos do lote" }}</h2>
        <span
          >{{ found }} PDF(s) para enviar · {{ uploaded }} enviado(s) ·
          {{
            automatic
              ? archived +
                " PDF(s) gravado(s) · " +
                archivePending +
                " pendente(s)"
              : ready + " empresa(s) aguardando conferência"
          }}</span
        >
      </div>
      <div class="robot-plan" v-for="p in plans" :key="p.company.id">
        <div class="robot-plan-title">
          <div>
            <h3>{{ p.company.internal_code }} — {{ p.company.legal_name }}</h3>
            <p :class="{ 'robot-problem': p.problem }">
              {{ p.problem || p.summary }}
            </p>
          </div>
          <button v-if="p.competencyId" @click="emit('open', p.competencyId)">
            Abrir competência
          </button>
        </div>
        <div
          v-if="p.archive"
          :class="[
            'alert',
            { error: ['review', 'error', 'pending'].includes(p.archive.state) },
          ]"
        >
          <b>{{ p.archive.message }}</b>
          <p v-if="p.archive.relative_path">
            {{ p.archive.root_label }} / {{ p.archive.relative_path }}
          </p>
          <p v-if="p.archive.supplements" class="muted">
            Complementos: {{ p.archive.supplements.copied.length }} campo(s)
            copiado(s) do mês anterior ·
            {{ p.archive.supplements.zero.length }} com zero automático.
          </p>
          <p v-if="p.archive.backup" class="muted">
            Versão anterior preservada em {{ p.archive.backup }}
          </p>
          <ul v-if="p.archive.issues?.length">
            <li v-for="issue in p.archive.issues" :key="issue">{{ issue }}</li>
          </ul>
          <button
            :disabled="locked || !writableFolder(reader)"
            @click="generateAgain(p)"
          >
            Gerar / salvar PDF novamente
          </button>
        </div>
        <ul v-if="p.documents.length">
          <li v-for="d in p.documents" :key="d.type">
            <b>{{ docLabels[d.type] }}</b
            ><span>{{ d.message }}</span
            ><small v-if="d.path">{{ d.path.join(" / ") }}</small
            ><small v-for="candidate in d.candidates">{{ candidate }}</small>
          </li>
        </ul>
      </div>
    </article>
  </section>
</template>

<style scoped>
.robot-mode {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-weight: 600;
  margin: 12px 0;
}
.robot-mode input {
  width: auto;
  margin-top: 3px;
}
.document-robot {
  display: grid;
  gap: 20px;
}
.document-robot h2 {
  margin-top: 0;
}
.robot-setup {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 28px;
}
.robot-controls,
.robot-actions,
.robot-plan-title {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.robot-controls {
  margin: 12px 0;
}
.robot-controls label {
  display: grid;
  gap: 6px;
}
.robot-search {
  flex: 1;
  min-width: 220px;
}
.robot-companies {
  max-height: 320px;
  overflow: auto;
  display: grid;
  gap: 8px;
  margin: 16px 0;
  border: 1px solid #dce8ec;
  border-radius: 10px;
  padding: 14px;
}
.robot-companies label {
  display: flex;
  flex-direction: row;
  align-items: start;
  gap: 10px;
  padding: 7px;
}
.robot-companies input {
  width: auto;
  margin-top: 3px;
}
.robot-companies small,
.robot-plan small {
  display: block;
  margin-top: 4px;
  color: #647887;
  overflow-wrap: anywhere;
}
.robot-plan {
  padding: 16px 0;
  border-top: 1px solid #dce8ec;
}
.robot-plan-title {
  justify-content: space-between;
}
.robot-plan-title h3,
.robot-plan-title p {
  margin: 4px 0;
}
.robot-plan ul {
  display: grid;
  gap: 10px;
  list-style: none;
  padding: 0;
}
.robot-plan li {
  background: #f4f8f9;
  padding: 10px 14px;
  border-radius: 8px;
}
.robot-plan li > b {
  margin-right: 12px;
}
.robot-problem {
  color: #b13f36;
}
@media (max-width: 800px) {
  .robot-setup {
    grid-template-columns: 1fr;
  }
}
</style>
