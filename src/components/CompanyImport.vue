<script setup lang="ts">
import { computed, ref } from "vue";
import { api } from "../api";
const props = defineProps<{ profiles: any[] }>();
const emit = defineEmits<{
  back: [];
  complete: [result: { created: number; updated: number }];
}>();
const preview = ref<any>(null),
  busy = ref(false),
  error = ref(""),
  dirty = ref(false);
const files = ref<File[]>([]),
  selected = ref<Record<string, boolean>>({});
const options = ref({
  ipi_default: "pending",
  responsible_user_id: null as string | null,
  supervisor_user_id: null as string | null,
});
const search = ref(""),
  filter = ref(""),
  currentPage = ref(1),
  title = ref("Importação de empresas");
const activeProfiles = computed(() =>
  props.profiles.filter((p) => p.is_active),
);
const choices = computed(() =>
  (preview.value?.rows || []).filter(
    (r: any) => selected.value[r.row.row_id] && r.status !== "invalid",
  ),
);
const creates = computed(
  () => choices.value.filter((r: any) => r.status === "new").length,
);
const updates = computed(
  () => choices.value.filter((r: any) => r.status === "exists").length,
);
const newRows = computed(() =>
  (preview.value?.rows || []).filter((r: any) => r.status === "new"),
);
const allNewSelected = computed(
  () =>
    newRows.value.length > 0 &&
    newRows.value.every((r: any) => selected.value[r.row.row_id]),
);
const filtered = computed(() =>
  (preview.value?.rows || []).filter(
    (r: any) =>
      (!filter.value || r.status === filter.value) &&
      `${r.row.internal_code} ${r.row.legal_name} ${r.row.cnpj} ${r.row.source}`
        .toLowerCase()
        .includes(search.value.toLowerCase()),
  ),
);
const pages = computed(() =>
  Math.max(1, Math.ceil(filtered.value.length / 40)),
);
const pageRows = computed(() =>
  filtered.value.slice((currentPage.value - 1) * 40, currentPage.value * 40),
);
const changedLabel = (keys: string[]) =>
  keys
    .map(
      (k) =>
        (
          ({
            internal_code: "código",
            legal_name: "razão social",
            default_tax_regime: "regime",
          }) as Record<string, string>
        )[k],
    )
    .join(", ");
const statusLabel = (r: any) =>
  r.status === "new"
    ? "Nova empresa"
    : r.status === "invalid"
      ? "Corrigir"
      : r.changed.length
        ? "Já existe · alteração opcional"
        : "Já cadastrada · sem alteração";
async function run(fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  error.value = "";
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Não foi possível importar.";
  } finally {
    busy.value = false;
  }
}
function usePreview(result: any, keepSelection = false) {
  const old = selected.value;
  result.rows.forEach((r: any) => {
    const name = (
      {
        lucro_real: "Lucro Real",
        lucro_presumido: "Lucro Presumido",
        simples_nacional: "Simples Nacional",
        outros: "Outros",
      } as Record<string, string>
    )[r.proposed.default_tax_regime];
    if (name) r.row.regime = name;
  });
  preview.value = result;
  selected.value = Object.fromEntries(
    result.rows.map((r: any) => [
      r.row.row_id,
      r.status === "new"
        ? keepSelection
          ? (old[r.row.row_id] ?? true)
          : true
        : r.status === "exists" && r.changed.length
          ? keepSelection && old[r.row.row_id] === true
          : false,
    ]),
  );
  dirty.value = false;
  currentPage.value = 1;
}
function loadPrepared() {
  return run(async () => {
    options.value = {
      ipi_default: "pending",
      responsible_user_id: null,
      supervisor_user_id: null,
    };
    const result = await api("/companies-import/prepared");
    title.value = result.title;
    usePreview(result);
  });
}
function chooseFiles(e: Event) {
  files.value = Array.from((e.target as HTMLInputElement).files || []);
}
function uploadFiles() {
  return run(async () => {
    if (!files.value.length)
      throw Error(
        "Selecione as planilhas .xlsx. Você pode enviar as três juntas.",
      );
    if (files.value.length > 5)
      throw Error("Envie até cinco arquivos por lote.");
    if (files.value.some((f) => f.size > 5 * 1024 * 1024))
      throw Error("Cada planilha deve ter até 5 MB.");
    const form = new FormData();
    files.value.forEach((f) => form.append("files", f));
    const result = await api("/companies-import/files", {
      method: "POST",
      body: form,
    });
    options.value = {
      ipi_default: "pending",
      responsible_user_id: null,
      supervisor_user_id: null,
    };
    title.value = files.value.map((f) => f.name).join(" · ");
    usePreview(result);
  });
}
function revalidate() {
  return run(async () =>
    usePreview(
      await api("/companies-import/preview", {
        method: "POST",
        body: JSON.stringify({
          rows: preview.value.rows.map((r: any) => r.row),
          options: options.value,
        }),
      }),
      true,
    ),
  );
}
function selectNew() {
  const value = !allNewSelected.value;
  newRows.value.forEach((r: any) => (selected.value[r.row.row_id] = value));
}
function confirmImport() {
  return run(async () => {
    if (dirty.value)
      throw Error("Confira novamente as alterações antes de importar.");
    if (!choices.value.length)
      throw Error("Selecione ao menos uma empresa válida.");
    const result = await api("/companies-import/confirm", {
      method: "POST",
      body: JSON.stringify({
        rows: preview.value.rows.map((r: any) => r.row),
        options: options.value,
        choices: choices.value.map((r: any) =>
          r.status === "new"
            ? { row_id: r.row.row_id, action: "create" }
            : {
                row_id: r.row.row_id,
                action: "update",
                expected_id: r.existing.id,
                expected_version: r.existing.version,
              },
        ),
      }),
    });
    emit("complete", result);
  });
}
</script>

<template>
  <div class="page-heading">
    <div>
      <span class="eyebrow">CADASTRO EM LOTE</span>
      <h1>Importar empresas</h1>
      <p class="muted">Confira os dados e selecione o que deseja cadastrar.</p>
    </div>
    <button :disabled="busy" @click="emit('back')">← Voltar às empresas</button>
  </div>
  <div v-if="error" class="alert error" role="alert">{{ error }}</div>
  <div v-if="busy" class="alert" role="status">
    Conferindo os cadastros… Aguarde a conclusão.
  </div>
  <section class="panel padded import-source">
    <div>
      <h2>Importar suas planilhas ou experimentar exemplos</h2>
      <p class="muted">
        Os exemplos são fictícios. Para cadastrar suas empresas, selecione suas
        próprias planilhas e confira a prévia antes de importar.
      </p>
      <button :disabled="busy" @click="loadPrepared">
        Carregar exemplos fictícios
      </button>
    </div>
    <div>
      <h3>Outras planilhas</h3>
      <label
        >Excel .xlsx (até cinco arquivos)<input
          type="file"
          accept=".xlsx"
          multiple
          :disabled="busy"
          @change="chooseFiles" /></label
      ><button :disabled="busy || !files.length" @click="uploadFiles">
        Conferir arquivos selecionados</button
      ><small
        >Com cabeçalho, ou nas colunas: código, razão social, CNPJ e
        regime.</small
      >
    </div>
  </section>
  <template v-if="preview">
    <section class="panel padded">
      <h2>{{ title }}</h2>
      <div class="import-stats">
        <span
          ><b>{{ preview.summary.total }}</b> linhas</span
        ><span
          ><b>{{ preview.summary.new }}</b> novas</span
        ><span
          ><b>{{ preview.summary.existing }}</b> já cadastradas</span
        ><span
          ><b>{{ preview.summary.invalid }}</b> para corrigir</span
        >
      </div>
      <p class="muted">
        Os CNPJs e códigos são conferidos contra o cadastro atual. Empresas
        existentes ficam desmarcadas; selecione uma apenas se quiser atualizar
        seu código, razão social ou regime padrão.
      </p>
      <div class="form-grid import-defaults" @change="dirty = true">
        <label
          >IPI das novas empresas sem essa informação<select
            v-model="options.ipi_default"
            :disabled="busy"
          >
            <option value="pending">A confirmar</option>
            <option value="yes">Sim, apuram IPI</option>
            <option value="no">Não se aplica</option>
          </select></label
        >
        <label
          >Responsável das novas empresas<select
            v-model="options.responsible_user_id"
            :disabled="busy"
          >
            <option :value="null">Não definido</option>
            <option v-for="p in activeProfiles" :key="p.id" :value="p.id">
              {{ p.full_name }}
            </option>
          </select></label
        >
        <label
          >Supervisor das novas empresas<select
            v-model="options.supervisor_user_id"
            :disabled="busy"
          >
            <option :value="null">Não definido</option>
            <option
              v-for="p in activeProfiles.filter(
                (p) => p.role !== 'colaborador',
              )"
              :key="p.id"
              :value="p.id"
            >
              {{ p.full_name }}
            </option>
          </select></label
        >
      </div>
      <p class="muted">
        As planilhas enviadas não informam IPI nem responsáveis. “A confirmar”
        permite cadastrar agora; antes de abrir uma competência, defina o IPI em
        Editar ou em lote na tela Empresas. Dados já cadastrados e competências
        anteriores são preservados.
      </p>
      <div class="import-toolbar">
        <label class="check"
          ><input
            type="checkbox"
            :checked="allNewSelected"
            :disabled="busy || dirty"
            @change="selectNew"
          />Selecionar todas as novas, em todas as páginas</label
        ><button :disabled="busy" @click="revalidate">
          Conferir novamente
        </button>
      </div>
      <p v-if="dirty" class="alert warn" role="status">
        Você alterou dados ou opções. Clique em “Conferir novamente” para
        atualizar a prévia.
      </p>
    </section>
    <section class="panel">
      <div class="filters">
        <label class="grow"
          >Buscar na prévia<input
            v-model="search"
            placeholder="Código, razão social, CNPJ ou arquivo"
            @input="currentPage = 1" /></label
        ><label
          >Exibir<select v-model="filter" @change="currentPage = 1">
            <option value="">Todas</option>
            <option value="new">Novas</option>
            <option value="exists">Já cadastradas</option>
            <option value="invalid">Para corrigir</option>
          </select></label
        >
      </div>
      <div class="table-wrap import-table">
        <table>
          <thead>
            <tr>
              <th>Importar</th>
              <th>Código</th>
              <th>Razão social / origem</th>
              <th>CNPJ</th>
              <th>Regime</th>
              <th>Conferência</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in pageRows"
              :key="r.row.row_id"
              :class="{ 'import-invalid': r.status === 'invalid' }"
            >
              <td>
                <input
                  type="checkbox"
                  v-model="selected[r.row.row_id]"
                  :aria-label="'Selecionar empresa ' + r.row.internal_code"
                  :disabled="
                    busy ||
                    dirty ||
                    r.status === 'invalid' ||
                    (r.status === 'exists' && !r.changed.length)
                  "
                />
              </td>
              <td>
                <input
                  v-model="r.row.internal_code"
                  aria-label="Código interno"
                  maxlength="40"
                  :disabled="busy"
                  @input="dirty = true"
                />
              </td>
              <td>
                <input
                  v-model="r.row.legal_name"
                  aria-label="Razão social"
                  maxlength="200"
                  :disabled="busy"
                  @input="dirty = true"
                /><small
                  >{{ r.row.source }} · {{ r.row.sheet }} · linha
                  {{ r.row.row_number }}</small
                >
              </td>
              <td>
                <input
                  v-model="r.row.cnpj"
                  :aria-label="'CNPJ da empresa ' + r.row.internal_code"
                  maxlength="30"
                  :disabled="busy"
                  @input="dirty = true"
                />
              </td>
              <td>
                <select
                  v-model="r.row.regime"
                  aria-label="Regime tributário"
                  :disabled="busy"
                  @change="dirty = true"
                >
                  <option
                    v-if="
                      ![
                        'lucro_real',
                        'lucro_presumido',
                        'simples_nacional',
                        'outros',
                      ].includes(r.proposed.default_tax_regime)
                    "
                    :value="r.row.regime"
                  >
                    {{ r.row.regime || "Selecione" }}
                  </option>
                  <option value="Lucro Real">Lucro Real</option>
                  <option value="Lucro Presumido">Lucro Presumido</option>
                  <option value="Simples Nacional">Simples Nacional</option>
                  <option value="Outros">Outros</option>
                </select>
              </td>
              <td>
                <b>{{ statusLabel(r) }}</b
                ><small v-for="e in r.errors" :key="e" class="import-error">{{
                  e
                }}</small
                ><small v-for="w in r.warnings" :key="w">{{ w }}</small
                ><small v-if="r.changed.length"
                  >Atualizar: {{ changedLabel(r.changed) }}.</small
                >
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="!filtered.length" class="empty">Nenhuma linha neste filtro.</p>
      </div>
      <div class="import-toolbar padded">
        <span
          >{{ filtered.length }} empresas · Página {{ currentPage }} de
          {{ pages }}</span
        >
        <div class="actions">
          <button :disabled="currentPage <= 1" @click="currentPage--">
            Anterior</button
          ><button :disabled="currentPage >= pages" @click="currentPage++">
            Próxima
          </button>
        </div>
      </div>
    </section>
    <section class="panel padded import-submit">
      <div>
        <h2>{{ creates }} novas · {{ updates }} atualizações selecionadas</h2>
        <p class="muted">
          Apenas linhas marcadas serão gravadas. Se houver conflito, o lote será
          cancelado para você conferir novamente.
        </p>
      </div>
      <button
        class="primary"
        :disabled="busy || dirty || !choices.length"
        @click="confirmImport"
      >
        Importar {{ choices.length }}
        {{ choices.length === 1 ? "empresa" : "empresas" }}
      </button>
    </section>
  </template>
</template>

<style scoped>
.import-source {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 28px;
}
.import-source small {
  display: block;
  margin-top: 10px;
}
.import-source button {
  margin-top: 10px;
}
.import-stats {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  margin: 18px 0;
}
.import-stats b {
  font-size: 24px;
  color: var(--ink);
  margin-right: 4px;
}
.import-defaults {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin-top: 20px;
}
.import-toolbar,
.import-submit {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
}
.import-submit {
  position: sticky;
  bottom: 10px;
  z-index: 5;
  box-shadow: 0 6px 25px #142e2920;
}
.import-submit p {
  margin-bottom: 0;
}
.import-submit button {
  white-space: nowrap;
}
.import-table {
  max-height: 640px;
}
.import-table thead {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--panel, #fff);
}
.import-table td {
  vertical-align: top;
}
.import-table td:nth-child(2) input {
  width: 76px;
}
.import-table td:nth-child(3) input {
  min-width: 245px;
}
.import-table td:nth-child(4) input {
  min-width: 165px;
}
.import-table td:nth-child(5) select {
  min-width: 145px;
}
.import-table td:last-child {
  min-width: 240px;
  max-width: 340px;
}
.import-table input[type="checkbox"] {
  width: 17px;
  height: 17px;
}
.import-invalid {
  background: #fff8f7;
}
.import-error {
  color: #b93826;
}
.check {
  display: flex;
  align-items: center;
  gap: 8px;
}
.check input {
  width: auto;
}
.import-toolbar button {
  white-space: nowrap;
}
@media (max-width: 900px) {
  .import-source,
  .import-defaults {
    grid-template-columns: 1fr;
  }
  .import-toolbar,
  .import-submit {
    align-items: stretch;
    flex-direction: column;
  }
  .import-submit {
    position: static;
  }
}
</style>
