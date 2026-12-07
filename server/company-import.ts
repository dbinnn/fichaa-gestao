import ExcelJS from "exceljs";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type pg from "pg";
import { cnpjValid } from "../shared/domain.js";
import { HttpError } from "./db.js";
const text = (v: string) =>
  v
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
export const importRowSchema = z.object({
  row_id: z.string().min(1).max(100),
  source: z.string().max(200).default("Importação"),
  sheet: z.string().max(100).default(""),
  row_number: z.number().int().min(1),
  internal_code: z.string().trim().max(40),
  legal_name: z.string().trim().max(200),
  cnpj: z.string().max(100),
  regime: z.string().max(100),
  trade_name: z.string().max(200).default(""),
  has_ipi: z.boolean().nullable().default(null),
  is_active: z.boolean().default(true),
  responsible: z.string().max(200).default(""),
  supervisor: z.string().max(200).default(""),
  source_note: z.string().max(1000).default(""),
  parse_errors: z.array(z.string()).default([]),
});
export type ImportRow = z.infer<typeof importRowSchema>;
export const importOptionsSchema = z
  .object({
    ipi_default: z.enum(["pending", "yes", "no"]).default("pending"),
    responsible_user_id: z.string().uuid().nullable().default(null),
    supervisor_user_id: z.string().uuid().nullable().default(null),
  })
  .default({
    ipi_default: "pending",
    responsible_user_id: null,
    supervisor_user_id: null,
  });
export type ImportOptions = z.infer<typeof importOptionsSchema>;
export const importChoicesSchema = z
  .array(
    z.object({
      row_id: z.string().max(100),
      action: z.enum(["create", "update"]),
      expected_id: z.string().uuid().optional(),
      expected_version: z.number().int().positive().optional(),
    }),
  )
  .min(1)
  .max(5000);
export function regimeValue(value: string) {
  return (
    (
      {
        lucroreal: "lucro_real",
        real: "lucro_real",
        lucropresumido: "lucro_presumido",
        presumido: "lucro_presumido",
        simplesnacional: "simples_nacional",
        simples: "simples_nacional",
        sn: "simples_nacional",
        outros: "outros",
        lucro_real: "lucro_real",
        lucro_presumido: "lucro_presumido",
      } as Record<string, string>
    )[text(value)] ?? null
  );
}
const headers: Record<string, string[]> = {
  internal_code: ["codigo", "codigointerno", "cod", "empresa"],
  legal_name: ["razaosocial", "nome", "nomeempresa", "razao"],
  cnpj: ["cnpj", "cnpjcpf"],
  regime: ["regime", "regimeatual", "regimetributario", "regimefiscal"],
  trade_name: ["nomefantasia", "fantasia"],
  has_ipi: ["ipi", "possuiipi", "apuraipi"],
  is_active: ["ativa", "empresaativa", "situacao"],
  responsible: ["responsavel", "emailresponsavel"],
  supervisor: ["supervisor", "emailsupervisor"],
};
export async function parseCompanyWorkbook(
  buffer: Buffer,
  filename: string,
): Promise<ImportRow[]> {
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(buffer as any);
  } catch {
    throw new HttpError(
      422,
      "Não foi possível ler " + filename + ". Envie um Excel .xlsx válido.",
    );
  }
  const rows: ImportRow[] = [];
  const prefix = createHash("sha256")
    .update(buffer)
    .update(filename)
    .digest("hex")
    .slice(0, 16);
  for (const sheet of book.worksheets) {
    if (sheet.rowCount > 10000 || sheet.columnCount > 50)
      throw new HttpError(
        422,
        "Planilha excede 10 mil linhas ou 50 colunas. Envie somente o cadastro de empresas.",
      );
    let first = 0;
    sheet.eachRow((r, i) => {
      if (!first && r.values.toString().replace(/,/g, "").trim()) first = i;
    });
    if (!first) continue;
    const start = sheet.getRow(first);
    let columns: Record<string, number> = {};
    start.eachCell((cell, col) => {
      const label = text(cell.text);
      for (const [key, names] of Object.entries(headers))
        if (names.includes(label)) columns[key] = col;
    });
    const hasHeader = !!columns.cnpj && !!columns.legal_name;
    if (!hasHeader)
      columns = { internal_code: 1, legal_name: 2, cnpj: 3, regime: 4 };
    for (let i = first + (hasHeader ? 1 : 0); i <= sheet.rowCount; i++) {
      const line = sheet.getRow(i);
      const get = (key: string) =>
        columns[key] ? line.getCell(columns[key]).text.trim() : "";
      if (
        !["internal_code", "legal_name", "cnpj", "regime"].some((k) => get(k))
      )
        continue;
      const errors: string[] = [];
      line.eachCell((c) => {
        if (c.type === ExcelJS.ValueType.Formula)
          errors.push(
            "A linha contém fórmula. Substitua por valores antes de importar.",
          );
        if (c.type === ExcelJS.ValueType.Error)
          errors.push("A linha contém erro de célula.");
      });
      let cnpj = get("cnpj"),
        note = "";
      const cell = columns.cnpj ? line.getCell(columns.cnpj) : null;
      if (
        typeof cell?.value === "number" &&
        Number.isSafeInteger(cell.value) &&
        cell.value >= 0
      ) {
        cnpj = String(cell.value).padStart(14, "0");
        if (String(cell.value).length < 14)
          note = "CNPJ numérico: zeros à esquerda restaurados; confira.";
      }
      const parseBoolean = (key: string): boolean | null => {
        const v = text(get(key));
        if (!v || ["aconfirmar", "pendente"].includes(v)) return null;
        if (["sim", "s", "true", "1", "ativa", "ativo"].includes(v))
          return true;
        if (
          [
            "nao",
            "n",
            "false",
            "0",
            "inativa",
            "inativo",
            "naoseaplica",
          ].includes(v)
        )
          return false;
        errors.push("Valor não reconhecido em " + key + ": " + get(key));
        return null;
      };
      rows.push(
        importRowSchema.parse({
          row_id: prefix + "-" + sheet.id + "-" + i,
          source: filename,
          sheet: sheet.name,
          row_number: i,
          internal_code: get("internal_code"),
          legal_name: get("legal_name"),
          cnpj,
          regime: get("regime"),
          trade_name: get("trade_name"),
          has_ipi: parseBoolean("has_ipi"),
          is_active: parseBoolean("is_active") ?? true,
          responsible: get("responsible"),
          supervisor: get("supervisor"),
          source_note: note,
          parse_errors: errors,
        }),
      );
      if (rows.length > 5000)
        throw new HttpError(422, "Importe até 5 mil empresas por lote.");
    }
  }
  if (!rows.length)
    throw new HttpError(422, "Nenhuma empresa encontrada em " + filename + ".");
  return rows;
}
function person(
  raw: string,
  fallback: string | null,
  profiles: any[],
  supervisor = false,
) {
  if (!raw && !fallback) return { id: null, error: null };
  const matches = profiles.filter(
    (p) =>
      p.is_active &&
      (raw
        ? text(p.email) === text(raw) || text(p.full_name) === text(raw)
        : p.id === fallback),
  );
  if (
    matches.length !== 1 ||
    (supervisor && !["administrador", "supervisor"].includes(matches[0]?.role))
  )
    return {
      id: null,
      error:
        "Usuário " +
        (supervisor ? "supervisor" : "responsável") +
        " não encontrado, ambíguo ou sem permissão: " +
        (raw || fallback),
    };
  return { id: matches[0].id, error: null };
}
export function previewCompanies(
  input: ImportRow[],
  existing: any[],
  profiles: any[],
  options: ImportOptions,
) {
  const rows = input.map((r) => importRowSchema.parse(r));
  const counts = (key: "cnpj" | "internal_code") => {
    const map = new Map<string, number>();
    for (const r of rows) {
      const k =
        key === "cnpj" ? r.cnpj.replace(/\D/g, "") : r.internal_code.trim();
      map.set(k, (map.get(k) || 0) + 1);
    }
    return map;
  };
  const cn = counts("cnpj"),
    codes = counts("internal_code"),
    ids = new Set<string>();
  const result = rows.map((row) => {
    if (ids.has(row.row_id))
      throw new HttpError(422, "Identificador de linha duplicado no lote.");
    ids.add(row.row_id);
    const errors = [...row.parse_errors],
      warnings: string[] = [];
    const cnpj = row.cnpj.replace(/\D/g, "");
    const regime = regimeValue(row.regime);
    if (!row.internal_code) errors.push("Código interno obrigatório.");
    if (row.legal_name.length < 2) errors.push("Razão social obrigatória.");
    if (!cnpjValid(cnpj)) errors.push("CNPJ inválido: confira os 14 dígitos.");
    if (!regime) errors.push("Regime tributário não reconhecido.");
    if ((cn.get(cnpj) || 0) > 1) errors.push("CNPJ repetido neste lote.");
    if ((codes.get(row.internal_code) || 0) > 1)
      errors.push("Código interno repetido neste lote.");
    const responsible = person(
        row.responsible,
        options.responsible_user_id,
        profiles,
      ),
      supervisor = person(
        row.supervisor,
        options.supervisor_user_id,
        profiles,
        true,
      );
    if (responsible.error) errors.push(responsible.error);
    if (supervisor.error) errors.push(supervisor.error);
    const byCnpj = existing.find((c) => !c.deleted_at && c.cnpj === cnpj);
    const byCode = existing.find(
      (c) => !c.deleted_at && c.internal_code === row.internal_code,
    );
    if (byCode && byCode.cnpj !== cnpj)
      errors.push("Código já pertence a outro CNPJ cadastrado.");
    if (existing.some((c) => !!c.deleted_at && c.cnpj === cnpj) && !byCnpj)
      warnings.push(
        "Existe cadastro na lixeira. Esta importação criará um cadastro independente.",
      );
    const ipi =
      row.has_ipi ??
      (options.ipi_default === "pending"
        ? null
        : options.ipi_default === "yes");
    if (!byCnpj) {
      if (ipi === null)
        warnings.push("IPI a confirmar antes de abrir competência.");
      if (!responsible.id) warnings.push("Sem responsável definido.");
      if (!supervisor.id) warnings.push("Sem supervisor definido.");
    } else
      warnings.push(
        "Se selecionada, atualiza somente código, razão social e regime padrão.",
      );
    if (row.source_note) warnings.push(row.source_note);
    const proposed = {
      internal_code: row.internal_code,
      legal_name: row.legal_name,
      cnpj,
      default_tax_regime: regime!,
      trade_name: row.trade_name,
      has_ipi: ipi === true,
      ipi_review_required: ipi === null,
      is_active: row.is_active,
      responsible_user_id: responsible.id,
      supervisor_user_id: supervisor.id,
    };
    const changed = byCnpj
      ? ["internal_code", "legal_name", "default_tax_regime"].filter(
          (k) => (byCnpj[k] ?? "") !== (proposed as any)[k],
        )
      : [];
    return {
      row,
      status: errors.length ? "invalid" : byCnpj ? "exists" : "new",
      errors,
      warnings,
      proposed,
      existing: byCnpj
        ? {
            id: byCnpj.id,
            version: byCnpj.version,
            internal_code: byCnpj.internal_code,
            legal_name: byCnpj.legal_name,
            regime: byCnpj.default_tax_regime,
          }
        : null,
      changed,
    };
  });
  return {
    rows: result,
    summary: {
      total: rows.length,
      new: result.filter((r) => r.status === "new").length,
      existing: result.filter((r) => r.status === "exists").length,
      invalid: result.filter((r) => r.status === "invalid").length,
      by_regime: result.reduce(
        (a, r) => {
          const key = r.proposed.default_tax_regime || "não identificado";
          a[key] = (a[key] || 0) + 1;
          return a;
        },
        {} as Record<string, number>,
      ),
    },
  };
}
export async function preparedCompanies() {
  const source = JSON.parse(
    await readFile(
      process.env.COMPANY_IMPORT_SEED_PATH ||
        "data/importacoes/empresas-exemplo.json",
      "utf8",
    ),
  );
  return {
    title: String(source.title),
    rows: z.array(importRowSchema).max(5000).parse(source.records),
  };
}
export async function importCompanies(
  d: pg.PoolClient,
  rows: ImportRow[],
  options: ImportOptions,
  choices: z.infer<typeof importChoicesSchema>,
) {
  // One transaction: conflict/failed validation rolls back the entire selected batch.
  await d.query("select pg_advisory_xact_lock(924089)");
  const existing = (
    await d.query("select * from companies order by id for update")
  ).rows;
  const profiles = (
    await d.query("select id,email,full_name,role,is_active from profiles")
  ).rows;
  const preview = previewCompanies(rows, existing, profiles, options);
  const seen = new Set();
  const creates: any[] = [],
    updates: any[] = [];
  for (const choice of choices) {
    if (seen.has(choice.row_id))
      throw new HttpError(422, "Linha selecionada mais de uma vez.");
    seen.add(choice.row_id);
    const line = preview.rows.find((r) => r.row.row_id === choice.row_id);
    if (!line || line.errors.length)
      throw new HttpError(
        422,
        "Corrija as linhas inválidas antes de importar.",
      );
    const source = {
      file: line.row.source,
      sheet: line.row.sheet,
      row_number: line.row.row_number,
      note: line.row.source_note,
    };
    if (choice.action === "create") {
      if (line.existing)
        throw new HttpError(
          409,
          "Uma empresa deste lote já foi cadastrada. Atualize a prévia; nenhuma linha deste lote foi gravada.",
        );
      creates.push({ ...line.proposed, import_source: source });
    } else {
      if (
        !line.existing ||
        line.existing.id !== choice.expected_id ||
        line.existing.version !== choice.expected_version
      )
        throw new HttpError(
          409,
          "Cadastro alterado desde a prévia. Refaça a conferência; nenhuma linha deste lote foi gravada.",
        );
      updates.push({
        id: line.existing.id,
        ...line.proposed,
        import_source: source,
      });
    }
  }
  await d.query("select set_config('app.reason',$1,true)", [
    "Importação de empresas; origem registrada em cada cadastro.",
  ]);
  const companyIds: string[] = [];
  for (let i = 0; i < creates.length; i += 300) {
    const chunk = creates.slice(i, i + 300);
    const inserted = await d.query(
      `insert into companies(internal_code,legal_name,cnpj,default_tax_regime,trade_name,has_ipi,ipi_review_required,is_active,responsible_user_id,supervisor_user_id,import_source)
   select x.internal_code,x.legal_name,x.cnpj,x.default_tax_regime::tax_regime,x.trade_name,x.has_ipi,x.ipi_review_required,x.is_active,x.responsible_user_id,x.supervisor_user_id,x.import_source
   from jsonb_to_recordset($1::jsonb) as x(internal_code text,legal_name text,cnpj text,default_tax_regime text,trade_name text,has_ipi boolean,ipi_review_required boolean,is_active boolean,responsible_user_id uuid,supervisor_user_id uuid,import_source jsonb) returning id`,
      [JSON.stringify(chunk)],
    );
    companyIds.push(...inserted.rows.map((r) => r.id));
  }
  if (updates.length) {
    // Only code, name and default regime change; IPI, assignments, activity and months stay intact.
    const changed = await d.query(
      `update companies c set internal_code=x.internal_code,legal_name=x.legal_name,default_tax_regime=x.default_tax_regime::tax_regime,import_source=x.import_source,version=c.version+1,updated_at=now()
   from jsonb_to_recordset($1::jsonb) as x(id uuid,internal_code text,legal_name text,default_tax_regime text,import_source jsonb) where c.id=x.id returning c.id`,
      [JSON.stringify(updates)],
    );
    companyIds.push(...changed.rows.map((r) => r.id));
  }
  return {
    created: creates.length,
    updated: updates.length,
    total: creates.length + updates.length,
    company_ids: companyIds,
  };
}
