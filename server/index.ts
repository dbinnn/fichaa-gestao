import "dotenv/config";
import express from "express";
import helmet from "helmet";
import multer from "multer";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import {
  pool,
  admin,
  configured,
  tx,
  lock,
  lockCurrent,
  touch,
  HttpError,
} from "./db.js";
import {
  fields,
  allFields,
  fieldsFor,
  isSimples,
  documentTypes,
  documentFields,
  groups,
  pending,
  cnpjValid,
  requiredTypes,
  icmsNotApplicable,
} from "../shared/domain.js";
import { companyImportRoutes } from "./company-import-routes.js";
import { upgradeRoutes } from "./upgrade-routes.js";
import { enqueue, startWorker } from "./jobs.js";
import { companyNameContext } from "./document-identity.js";
import { identityIssues } from "../shared/workflow.js";
import { annualPdf } from "./pdf.js";
import { reportRows } from "./report-data.js";
import { profileRoutes, lockProfileAdministration } from "./profile-routes.js";
import { copyPreviousValues } from "./carry-forward.js";
import { carryFields } from "../shared/carry-forward.js";
import {
  isRectifiedDas,
  documentFilename,
} from "../shared/document-selection.js";
import { documentExtractionQuality } from "../shared/extraction-quality.js";
import { automaticRoutes } from "./automatic-routes.js";
import {
  publicAuthConfig,
  proxyHops,
  productionIssues,
} from "./runtime-config.js";
import { frontDoorLimiter, employeeLimiter } from "./request-limits.js";
export const app = express();
app.set("trust proxy", proxyHops());
app.disable("x-powered-by");
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        "connect-src": [
          "'self'",
          "https://*.supabase.co",
          "wss://*.supabase.co",
        ],
        "script-src": ["'self'"],
        "frame-src": ["'self'", "blob:"],
        "object-src": ["'self'", "blob:"],
        "style-src": ["'self'", "'unsafe-inline'"],
      },
    },
  }),
);
app.use(express.json({ limit: "8mb" }));
app.get("/api/health", (_q, r) =>
  r.json({ status: configured ? "configured" : "setup_required" }),
);
app.get("/api/public-config", (_q, r) => {
  r.setHeader("Cache-Control", "no-store");
  const config = publicAuthConfig();
  if (!config) {
    r.status(503).json({
      error:
        "A conexão do sistema ainda não foi configurada pelo administrador.",
    });
    return;
  }
  r.json(config);
});
app.get("/api/ready", async (_q, r) => {
  r.setHeader("Cache-Control", "no-store");
  if (!configured || !publicAuthConfig() || app.locals.shuttingDown) {
    r.status(503).json({ status: "unavailable" });
    return;
  }
  try {
    const readinessQuery = {
      text: "select name from schema_migrations where name='015_automatic_fill.sql' limit 1",
      query_timeout: 5000,
    };
    const result = await pool.query(readinessQuery);
    r.status(result.rowCount ? 200 : 503).json({
      status: result.rowCount ? "ready" : "unavailable",
    });
  } catch {
    r.status(503).json({ status: "unavailable" });
  }
});
app.use("/api", frontDoorLimiter());
app.use("/api", async (req, res, next) => {
  try {
    if (!configured)
      throw new HttpError(
        503,
        "Configure o arquivo .env e execute as migrations antes de entrar.",
      );
    const token = req.headers.authorization?.replace(/^Bearer /, "");
    if (!token) throw new HttpError(401, "Entre novamente.");
    const { data, error } = await admin!.auth.getUser(token);
    if (error || !data.user)
      throw new HttpError(401, "Sessão expirada. Entre novamente.");
    const p = await pool.query(
      "select * from profiles where id=$1 and is_active and deleted_at is null",
      [data.user.id],
    );
    if (!p.rowCount)
      throw new HttpError(403, "Acesso ainda não liberado pelo administrador.");
    res.locals.user = p.rows[0];
    next();
  } catch (e) {
    next(e);
  }
});
app.use("/api", employeeLimiter());
const id = z.string().uuid();
const ver = z.coerce.number().int().positive();
const elevated = (u: any) => {
  if (!["administrador", "supervisor"].includes(u.role))
    throw new HttpError(403, "Esta ação exige supervisor ou administrador.");
};
const isAdmin = (u: any) => {
  if (u.role !== "administrador")
    throw new HttpError(403, "Ação exclusiva do administrador.");
};
app.get("/api/me", (_q, r) => r.json(r.locals.user));
app.get("/api/profiles", async (_q, r) =>
  r.json(
    (
      await pool.query(
        "select id,email,full_name,role,is_active,version from profiles where deleted_at is null order by full_name",
      )
    ).rows,
  ),
);
const companySchema = z.object({
  internal_code: z.string().trim().min(1).max(40),
  legal_name: z.string().trim().min(2).max(200),
  trade_name: z.string().max(200).default(""),
  cnpj: z
    .string()
    .transform((v) => v.replace(/\D/g, ""))
    .refine(cnpjValid, "CNPJ inválido"),
  default_tax_regime: z.enum([
    "lucro_real",
    "lucro_presumido",
    "simples_nacional",
    "outros",
  ]),
  has_ipi: z.boolean(),
  ipi_review_required: z.boolean().default(false),
  responsible_user_id: id.nullable(),
  supervisor_user_id: id.nullable(),
  margin_reference: z.preprocess(
    (v) => (v === "" ? null : v),
    z.coerce.number().finite().nullable(),
  ),
  tax_load_reference: z.preprocess(
    (v) => (v === "" ? null : v),
    z.coerce.number().finite().nullable(),
  ),
  is_active: z.boolean(),
});
app.get("/api/companies", async (_q, r) =>
  r.json(
    (
      await pool.query(
        "select * from companies where deleted_at is null order by internal_code",
      )
    ).rows,
  ),
);
app.post("/api/companies", async (q, r) => {
  isAdmin(r.locals.user);
  const b = companySchema.parse(q.body),
    keys = Object.keys(b);
  const result = await tx(
    r.locals.user.id,
    async (d) =>
      (
        await d.query(
          `insert into companies(${keys.join(",")}) values(${keys.map((_, i) => "$" + (i + 1)).join(",")}) returning *`,
          Object.values(b),
        )
      ).rows[0],
  );
  r.json(result);
});
app.put("/api/companies/:id", async (q, r) => {
  isAdmin(r.locals.user);
  const b = companySchema.parse(q.body),
    keys = Object.keys(b);
  const result = await tx(r.locals.user.id, async (d) => {
    const v = await d.query(
      `update companies set ${keys.map((k, i) => k + "=$" + (i + 1)).join(",")},version=version+1,updated_at=now() where id=$${keys.length + 1} and version=$${keys.length + 2} and deleted_at is null returning *`,
      [...Object.values(b), id.parse(q.params.id), ver.parse(q.body.version)],
    );
    if (!v.rowCount)
      throw new HttpError(
        409,
        "Cadastro alterado por outra pessoa. Recarregue.",
      );
    return v.rows[0];
  });
  r.json(result);
});
app.get("/api/competencies", async (q, r) => {
  const year = z.coerce.number().int().min(2000).max(2200).parse(q.query.year);
  const rows = (
    await pool.query(
      `select c.*,co.legal_name,co.cnpj,co.internal_code,co.is_active,p.full_name responsible_name,s.full_name supervisor_name,
 (select count(*)::int from competency_documents d where d.competency_id=c.id and d.status in ('dados_extraidos','aguardando_conferencia','conferido')) processed_documents,
 (select coalesce(jsonb_agg(d),'[]') from competency_documents d where d.competency_id=c.id) docs,
 (select coalesce(jsonb_agg(jsonb_build_object('field_key',f.field_key,'confirmed_value',f.confirmed_value,'confirmed_at',f.confirmed_at,'has_suggestion',f.has_suggestion)),'[]') from competency_field_values f where f.competency_id=c.id) vals
 from competencies c join companies co on co.id=c.company_id left join profiles p on p.id=c.responsible_user_id left join profiles s on s.id=c.supervisor_user_id
 where c.year=$1 and c.deleted_at is null and co.deleted_at is null order by c.month desc,co.internal_code`,
      [year],
    )
  ).rows;
  r.json(
    rows.map(({ docs, vals, ...c }) => ({
      ...c,
      pending: pending(c, docs, vals),
    })),
  );
});
app.post("/api/competencies", async (q, r) => {
  const b = z
    .object({
      company_id: id,
      year: z.number().int().min(2000).max(2200),
      month: z.number().int().min(1).max(12),
      confirm_company_ipi: z.boolean().optional(),
      company_version: ver.optional(),
    })
    .parse(q.body);
  r.json(
    await tx(r.locals.user.id, async (d) => {
      const co = (
        await d.query(
          "select * from companies where id=$1 and is_active and deleted_at is null for update",
          [b.company_id],
        )
      ).rows[0];
      if (!co) throw new HttpError(404, "Empresa ativa não encontrada.");
      if (co.ipi_review_required && !isSimples(co.default_tax_regime)) {
        if (b.confirm_company_ipi === undefined)
          throw new HttpError(
            422,
            "Esta empresa está com IPI a confirmar. Escolha Sim ou Não se aplica na janela Nova competência.",
          );
        isAdmin(r.locals.user);
        if (b.company_version !== co.version)
          throw new HttpError(
            409,
            "O cadastro da empresa mudou. Atualize a lista e confira o IPI antes de abrir a competência.",
          );
        await d.query("select set_config('app.reason',$1,true)", [
          "IPI confirmado pelo administrador ao abrir a primeira competência",
        ]);
        await d.query(
          "update companies set has_ipi=$2,ipi_review_required=false,version=version+1,updated_at=now() where id=$1",
          [co.id, b.confirm_company_ipi],
        );
        co.has_ipi = b.confirm_company_ipi;
      } else if (
        !isSimples(co.default_tax_regime) &&
        b.confirm_company_ipi !== undefined &&
        b.confirm_company_ipi !== co.has_ipi
      ) {
        throw new HttpError(
          409,
          "O IPI já foi definido no cadastro. Atualize a lista antes de continuar.",
        );
      }
      const assignedIds = [
        co.responsible_user_id,
        co.supervisor_user_id,
      ].filter(Boolean);
      const activeAssignments = new Set(
        assignedIds.length
          ? (
              await d.query(
                "select id from profiles where id=any($1::uuid[]) and is_active and deleted_at is null",
                [assignedIds],
              )
            ).rows.map((p) => p.id)
          : [],
      );
      const c = (
        await d.query(
          "insert into competencies(company_id,year,month,tax_regime,ipi_applicable,responsible_user_id,supervisor_user_id) values($1,$2,$3,$4,$5,$6,$7) returning *",
          [
            co.id,
            b.year,
            b.month,
            co.default_tax_regime,
            isSimples(co.default_tax_regime) ? false : co.has_ipi,
            activeAssignments.has(co.responsible_user_id)
              ? co.responsible_user_id
              : null,
            activeAssignments.has(co.supervisor_user_id)
              ? co.supervisor_user_id
              : null,
          ],
        )
      ).rows[0];
      for (const type of documentTypes(c.tax_regime))
        await d.query(
          "insert into competency_documents(competency_id,document_type,status) values($1,$2,$3)",
          [
            c.id,
            type,
            type === "ipi" && !co.has_ipi ? "nao_se_aplica" : "pendente",
          ],
        );
      for (const key of isSimples(c.tax_regime)
        ? [...fieldsFor(c.tax_regime), "folga_caixa"]
        : fields)
        await d.query(
          "insert into competency_field_values(competency_id,field_key,source_type,confirmed_value,confirmed_by,confirmed_at) values($1,$2,$3,$4,$5,$6)",
          [
            c.id,
            key,
            !c.ipi_applicable && groups.ipi.includes(key) ? "system" : "manual",
            !c.ipi_applicable && groups.ipi.includes(key) ? "0" : null,
            !c.ipi_applicable && groups.ipi.includes(key)
              ? r.locals.user.id
              : null,
            !c.ipi_applicable && groups.ipi.includes(key) ? new Date() : null,
          ],
        );
      await copyPreviousValues(d, r.locals.user.id, c);
      return c;
    }),
  );
});
app.get("/api/competencies/:id", async (q, r) => {
  const cid = id.parse(q.params.id);
  const c = (
    await pool.query(
      "select c.*,co.legal_name,co.cnpj,co.version company_version from competencies c join companies co on co.id=c.company_id where c.id=$1 and c.deleted_at is null and co.deleted_at is null",
      [cid],
    )
  ).rows[0];
  if (!c) throw new HttpError(404, "Competência não encontrada.");
  const docs = (
    await pool.query(
      "select d.*,v.original_filename,v.processing_error,v.raw_extracted_data,(select jsonb_build_object('status',j.status,'message',j.message,'progress',j.progress) from document_jobs j where j.document_version_id=d.current_version_id order by j.created_at desc limit 1) job from competency_documents d left join competency_document_versions v on v.id=d.current_version_id where d.competency_id=$1 order by d.document_type",
      [cid],
    )
  ).rows;
  const values = (
    await pool.query(
      "select * from competency_field_values where competency_id=$1 order by field_key",
      [cid],
    )
  ).rows;
  const history = (
    await pool.query(
      "select a.*,p.full_name actor from audit_logs a left join profiles p on p.id=a.user_id where a.competency_id=$1 order by a.created_at desc limit 500",
      [cid],
    )
  ).rows;
  const versions = (
    await pool.query(
      "select v.id,v.competency_document_id,v.version_number,v.original_filename,v.uploaded_at,v.processing_status from competency_document_versions v join competency_documents d on d.id=v.competency_document_id where d.competency_id=$1 order by v.uploaded_at desc",
      [cid],
    )
  ).rows;
  r.json({
    competency: c,
    documents: docs
      .map((d) => ({
        ...d,
        extraction_quality: documentExtractionQuality(d, c.tax_regime),
      }))
      .filter((d) => documentTypes(c.tax_regime).includes(d.document_type)),
    values: isSimples(c.tax_regime)
      ? values.filter((v) =>
          [...fieldsFor(c.tax_regime), "folga_caixa"].includes(v.field_key),
        )
      : values,
    needs_simples_setup:
      isSimples(c.tax_regime) &&
      c.status !== "fechada" &&
      (!docs.some((d) => d.document_type === "das") ||
        !values.some((v) => v.field_key === "imposto_das") ||
        !values.some((v) => v.field_key === "despesas")),
    history,
    versions,
    pending: pending(c, docs, values),
  });
});
// Prepare legacy Simples competencies through an explicit audited write.
app.post("/api/competencies/:id/prepare-simples", async (q, r) => {
  const b = z.object({ version: ver }).parse(q.body);
  await tx(
    r.locals.user.id,
    async (d) => {
      const c = await lock(d, id.parse(q.params.id), b.version);
      if (!isSimples(c.tax_regime))
        throw new HttpError(422, "Esta competência não é do Simples Nacional.");
      let changed = false;
      for (const type of documentTypes(c.tax_regime)) {
        const added = await d.query(
          "insert into competency_documents(competency_id,document_type) values($1,$2) on conflict(competency_id,document_type) do nothing returning id",
          [c.id, type],
        );
        changed ||= !!added.rowCount;
      }
      for (const key of [...fieldsFor(c.tax_regime), "folga_caixa"]) {
        const added = await d.query(
          "insert into competency_field_values(competency_id,field_key,source_type) values($1,$2,'manual') on conflict(competency_id,field_key) do nothing returning id",
          [c.id, key],
        );
        changed ||= !!added.rowCount;
      }
      const cancelled = await d.query(
        "update document_jobs set status='cancelled',finished_at=now(),message='Tipo não utilizado no fluxo do Simples Nacional' where competency_id=$1 and status in ('queued','running') and document_id in (select id from competency_documents where competency_id=$1 and document_type::text not in ('icms','das')) returning id",
        [c.id],
      );
      changed ||= !!cancelled.rowCount;
      if (changed) await touch(d, c.id);
    },
    "Preparação do fluxo Simples Nacional; dados anteriores preservados.",
  );
  r.json({ ok: true });
});
app.put("/api/competencies/:id/values", async (q, r) => {
  const b = z
    .object({
      version: ver,
      values: z
        .array(
          z.object({
            key: z.enum(allFields),
            value: z
              .string()
              .regex(/^-?\d{1,14}(\.\d{1,2})?$/)
              .nullable(),
            notes: z.string().max(2000).default(""),
          }),
        )
        .max(allFields.length),
    })
    .parse(q.body);
  await tx(r.locals.user.id, async (d) => {
    const c = await lock(d, id.parse(q.params.id), b.version);
    for (const f of b.values) {
      if (![...fieldsFor(c.tax_regime), "folga_caixa"].includes(f.key))
        throw new HttpError(
          422,
          "Campo não utilizado no regime desta competência.",
        );
      if (!c.ipi_applicable && groups.ipi.includes(f.key)) continue;
      if (f.key.startsWith("credito_") && Number(f.value) < 0)
        throw new HttpError(422, "Créditos devem ser positivos.");
      await d.query(
        "insert into competency_field_values(competency_id,field_key,source_type,confirmed_value,is_manual_override,confirmed_by,confirmed_at,notes,confirmation_method) values($1,$2,'manual',$3,$3::numeric is not null,$4,case when $3::numeric is null then null else now() end,$5,case when $3::numeric is null then null else 'manual' end) on conflict(competency_id,field_key) do update set confirmed_value=excluded.confirmed_value,is_manual_override=competency_field_values.extracted_value is distinct from excluded.confirmed_value,confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,notes=excluded.notes,automatic_fill=case when competency_field_values.confirmed_value is not distinct from excluded.confirmed_value then competency_field_values.automatic_fill else null end,source_type=case when competency_field_values.automatic_fill is not null and competency_field_values.confirmed_value is distinct from excluded.confirmed_value then 'manual' else competency_field_values.source_type end,evidence=case when competency_field_values.automatic_fill is not null and competency_field_values.confirmed_value is distinct from excluded.confirmed_value then 'Valor ajustado manualmente após preenchimento automático.' else competency_field_values.evidence end,confirmation_method=case when excluded.confirmed_value is null then null else 'manual' end,carry_forward=case when competency_field_values.confirmed_value is not distinct from excluded.confirmed_value then competency_field_values.carry_forward else null end,updated_at=now()",
        [c.id, f.key, f.value, r.locals.user.id, f.notes],
      );
    }
    await touch(d, c.id, "aguardando_conferencia");
  });
  r.json({ ok: true });
});
app.post("/api/competencies/:id/copy-previous-values", async (q, r) => {
  const b = z
    .object({
      version: ver.optional(),
      automatic: z.boolean().default(false),
      keys: z.array(z.enum(allFields)).max(allFields.length).optional(),
    })
    .refine((b) => b.automatic || b.version !== undefined)
    .parse(q.body);
  r.json(
    await tx(
      r.locals.user.id,
      async (d) => {
        const c = b.automatic
          ? await lockCurrent(d, id.parse(q.params.id))
          : await lock(d, id.parse(q.params.id), b.version!);
        if (
          b.keys?.some(
            (key) => !carryFields(c.tax_regime, c.ipi_applicable).includes(key),
          )
        )
          throw new HttpError(
            422,
            "Campo não permitido na cópia do mês anterior deste regime.",
          );
        const result = await copyPreviousValues(d, r.locals.user.id, c, b.keys);
        if (result.copied.length) await touch(d, c.id);
        return result;
      },
      "Pré-preenchimento do mês anterior; exige conferência manual.",
    ),
  );
});
app.post("/api/competencies/:id/ipi", async (q, r) => {
  const b = z
    .object({
      version: ver,
      applicable: z.boolean(),
      reason: z.string().trim().min(3),
    })
    .parse(q.body);
  await tx(
    r.locals.user.id,
    async (d) => {
      const c = await lock(d, id.parse(q.params.id), b.version);
      if (isSimples(c.tax_regime))
        throw new HttpError(
          422,
          "Simples Nacional utiliza os documentos ICMS e DAS.",
        );
      await d.query("update competencies set ipi_applicable=$2 where id=$1", [
        c.id,
        b.applicable,
      ]);
      await d.query(
        "update competency_documents set status=$2,updated_at=now() where competency_id=$1 and document_type='ipi'",
        [c.id, b.applicable ? "pendente" : "nao_se_aplica"],
      );
      for (const k of groups.ipi)
        await d.query(
          "update competency_field_values set confirmed_value=$3,confirmed_by=$4,confirmed_at=$5,source_type=$6,updated_at=now() where competency_id=$1 and field_key=$2",
          [
            c.id,
            k,
            b.applicable ? null : 0,
            b.applicable ? null : r.locals.user.id,
            b.applicable ? null : new Date(),
            b.applicable ? "manual" : "system",
          ],
        );
      await touch(d, c.id);
    },
    b.reason,
  );
  r.json({ ok: true });
});
app.post("/api/competencies/:id/icms-applicability", async (q, r) => {
  const b = z
    .object({
      version: ver,
      applicable: z.boolean(),
      automatic: z.boolean().default(false),
    })
    .parse(q.body);
  const reason = b.applicable
    ? "Relatório ICMS exigido novamente nesta competência."
    : "ICMS: não se aplica / não possui relatório nesta competência. Compras exige conferência manual.";
  const result = await tx(
    r.locals.user.id,
    async (d) => {
      const c = b.automatic
        ? await lockCurrent(d, id.parse(q.params.id))
        : await lock(d, id.parse(q.params.id), b.version);
      if (!isSimples(c.tax_regime))
        throw new HttpError(422, "Esta opção é exclusiva do Simples Nacional.");
      const doc = (
        await d.query(
          "select * from competency_documents where competency_id=$1 and document_type='icms' for update",
          [c.id],
        )
      ).rows[0];
      if (!doc)
        throw new HttpError(
          422,
          "Prepare os documentos desta competência antes de alterar o ICMS.",
        );
      if (
        b.automatic &&
        (c.status === "conferida" || (!b.applicable && doc.current_version_id))
      )
        return { skipped: true };
      if (b.applicable === !icmsNotApplicable(c.tax_regime, doc)) return;
      await d.query(
        "update document_jobs set status='cancelled',finished_at=now(),locked_until=null,message='Aplicabilidade do documento ICMS alterada' where document_id=$1 and status in ('queued','running')",
        [doc.id],
      );
      await d.query(
        "update competency_documents set status=$2,reviewed_by=$3,reviewed_at=now(),review_reason=$4,identity_override=false,updated_at=now() where id=$1",
        [
          doc.id,
          b.applicable
            ? doc.current_version_id
              ? "enviado"
              : "pendente"
            : "nao_se_aplica",
          r.locals.user.id,
          reason,
        ],
      );
      await d.query(
        "update competency_field_values set extracted_value=null,has_suggestion=false,suggested_document_version_id=null,suggested_evidence=null,suggested_page=null,confirmed_value=case when confirmed_at is not null or is_manual_override then confirmed_value else null end,source_type=case when confirmed_at is not null or is_manual_override then source_type else 'manual' end,source_document_version_id=case when confirmed_at is not null or is_manual_override then source_document_version_id else null end,evidence=case when confirmed_at is not null or is_manual_override then evidence else $2 end,updated_at=now() where competency_id=$1 and field_key='compras'",
        [
          c.id,
          b.applicable
            ? "Aguardando leitura do relatório ICMS."
            : "Sem relatório ICMS nesta competência. Informe e confira Compras manualmente; zero apenas se confirmado.",
        ],
      );
      await copyPreviousValues(d, r.locals.user.id, c);
      await touch(d, c.id, "aguardando_conferencia");
    },
    reason,
  );
  r.json({ ok: true, ...result });
});
app.post("/api/competencies/:id/transition", async (q, r) => {
  elevated(r.locals.user);
  const b = z
    .object({
      version: ver,
      action: z.enum(["confirm", "close", "reopen"]),
      reason: z.string().default(""),
    })
    .parse(q.body);
  await tx(
    r.locals.user.id,
    async (d) => {
      const c = await lock(
        d,
        id.parse(q.params.id),
        b.version,
        b.action === "reopen",
      );
      if (b.action === "reopen") {
        if (c.status !== "fechada" || b.reason.trim().length < 3)
          throw new HttpError(
            422,
            "Informe um motivo para reabrir uma competência fechada.",
          );
        await d.query(
          "update competencies set status='em_preenchimento',validation_method=null,version=version+1,reopened_by=$2,reopened_at=now(),reopen_reason=$3,confirmed_at=null,confirmed_by=null,closed_at=null,closed_by=null,updated_at=now() where id=$1",
          [c.id, r.locals.user.id, b.reason],
        );
        return;
      }
      const docs = (
        await d.query(
          "select * from competency_documents where competency_id=$1",
          [c.id],
        )
      ).rows;
      const vals = (
        await d.query(
          "select * from competency_field_values where competency_id=$1",
          [c.id],
        )
      ).rows;
      const p = pending(c, docs, vals);
      if (p.length) throw new HttpError(422, p.join("; "));
      if (b.action === "close" && c.status !== "conferida")
        throw new HttpError(422, "Confirme a competência antes de fechar.");
      await d.query(
        b.action === "confirm"
          ? "update competencies set status='conferida',validation_method='manual',confirmed_by=$2,confirmed_at=now(),version=version+1,updated_at=now() where id=$1"
          : "update competencies set status='fechada',closed_by=$2,closed_at=now(),version=version+1,updated_at=now() where id=$1",
        [c.id, r.locals.user.id],
      );
    },
    b.reason,
  );
  r.json({ ok: true });
});
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 1 },
});
app.post(
  "/api/competencies/:id/documents/:type",
  upload.single("file"),
  async (q, r) => {
    const cid = id.parse(q.params.id),
      type = z
        .enum(["icms", "ipi", "pis_cofins", "cpp", "das"])
        .parse(q.params.type);
    const f = q.file;
    if (!f || f.buffer.subarray(0, 5).toString() !== "%PDF-")
      throw new HttpError(422, "Envie um PDF válido, até 20 MB.");
    const storagePath = cid + "/" + type + "/" + randomUUID() + ".pdf";
    let uploaded = false;
    let skipped = false;
    try {
      await tx(r.locals.user.id, async (d) => {
        const expectedDocumentVersion =
          q.body.document_version === undefined
            ? undefined
            : q.body.document_version === ""
              ? null
              : id.parse(q.body.document_version);
        const c =
          expectedDocumentVersion === undefined
            ? await lock(d, cid, ver.parse(q.body.version))
            : await lockCurrent(d, cid);
        if (!documentTypes(c.tax_regime).includes(type))
          throw new HttpError(
            422,
            "Documento não utilizado no regime desta competência.",
          );
        if (type === "ipi" && !c.ipi_applicable)
          throw new HttpError(
            422,
            "Ative o IPI nesta competência antes de anexar.",
          );
        const doc = (
          await d.query(
            "select * from competency_documents where competency_id=$1 and document_type=$2",
            [cid, type],
          )
        ).rows[0];
        if (!doc)
          throw new HttpError(
            422,
            "Prepare o fluxo desta competência antes de anexar o PDF.",
          );
        const requestedRectified = q.body.replace_with_rectified === "true";
        const activateIcms =
          q.body.activate_if_waived === "true" &&
          type === "icms" &&
          isSimples(c.tax_regime) &&
          icmsNotApplicable(c.tax_regime, doc);
        const waivedReplacement =
          activateIcms && expectedDocumentVersion === doc.current_version_id;
        let rectifiedUpgrade = false;
        if (requestedRectified) {
          if (
            !isSimples(c.tax_regime) ||
            type !== "das" ||
            !isRectifiedDas(f.originalname)
          )
            throw new HttpError(
              422,
              "A substituição automática exige um DAS retificado do Simples Nacional.",
            );
          const previous = doc.current_version_id
            ? (
                await d.query(
                  "select original_filename from competency_document_versions where id=$1",
                  [doc.current_version_id],
                )
              ).rows[0]
            : null;
          rectifiedUpgrade =
            !!previous &&
            !isRectifiedDas(previous.original_filename) &&
            expectedDocumentVersion === doc.current_version_id;
        }
        // Batch imports fill empty slots or upgrade a normal DAS to its rectified version.
        // so another user's upload or manual confirmation cannot be overwritten.
        if (
          q.body.only_if_missing === "true" &&
          ((doc.current_version_id &&
            !rectifiedUpgrade &&
            !waivedReplacement) ||
            c.status === "conferida")
        ) {
          skipped = true;
          return;
        }
        if (icmsNotApplicable(c.tax_regime, doc) && !activateIcms)
          throw new HttpError(
            422,
            "O ICMS está como não se aplica. Ative o relatório antes de anexar o PDF.",
          );
        if (
          expectedDocumentVersion !== undefined &&
          doc.current_version_id !== expectedDocumentVersion
        )
          throw new HttpError(
            409,
            "Este PDF foi substituído. Recarregue o documento antes de continuar.",
          );
        const n = (
          await d.query(
            "select coalesce(max(version_number),0)+1 n from competency_document_versions where competency_document_id=$1",
            [doc.id],
          )
        ).rows[0].n;
        const up = await admin!.storage
          .from("fiscal-documents")
          .upload(storagePath, f.buffer, {
            contentType: "application/pdf",
            upsert: false,
          });
        if (up.error)
          throw new HttpError(502, "Falha ao armazenar PDF. Tente novamente.");
        uploaded = true;
        const v = (
          await d.query(
            "insert into competency_document_versions(competency_document_id,version_number,original_filename,storage_path,file_size,file_hash,uploaded_by) values($1,$2,$3,$4,$5,$6,$7) returning id",
            [
              doc.id,
              n,
              path.basename(documentFilename(f.originalname)),
              storagePath,
              f.size,
              createHash("sha256").update(f.buffer).digest("hex"),
              r.locals.user.id,
            ],
          )
        ).rows[0];
        await d.query(
          "update competency_documents set current_version_id=$2,status='enviado',updated_at=now() where id=$1",
          [doc.id, v.id],
        );
        if (
          type === "das" &&
          isSimples(c.tax_regime) &&
          q.body.only_if_missing !== "true"
        )
          await d.query(
            "update competency_documents set status='nao_se_aplica',review_reason='ICMS não anexado ao enviar o DAS. Pode ser anexado a qualquer momento para leitura.',updated_at=now() where competency_id=$1 and document_type='icms' and current_version_id is null and status in ('pendente','enviado')",
            [cid],
          );
        const keys = documentFields(type, c.tax_regime);
        await d.query(
          "update competency_field_values set extracted_value=null,has_suggestion=false,suggested_document_version_id=null,suggested_evidence=null,suggested_page=null,confirmed_value=case when confirmed_at is not null or is_manual_override then confirmed_value else null end,evidence=case when confirmed_at is not null or is_manual_override then evidence else 'Aguardando leitura do novo PDF' end,updated_at=now() where competency_id=$1 and field_key=any($2)",
          [cid, keys],
        );
        await d.query(
          "update document_jobs set status='cancelled',message='PDF substituído',finished_at=now() where document_id=$1 and status in ('queued','running')",
          [doc.id],
        );
        await touch(d, cid);
        const fresh = (
          await d.query("select version from competencies where id=$1", [cid])
        ).rows[0];
        await enqueue(d, r.locals.user.id, doc.id, fresh.version, v.id);
      });
    } catch (e) {
      if (uploaded)
        await admin!.storage.from("fiscal-documents").remove([storagePath]);
      throw e;
    }
    r.json({ ok: true, ...(skipped ? { skipped: true } : {}) });
  },
);
// Bounded status lookup for a batch. Unlike /jobs, it is not truncated to the
// latest 100 jobs across the office and always follows each current PDF version.
app.post("/api/robot/status", async (q, r) => {
  const ids = z
    .object({ competency_ids: z.array(id).min(1).max(100) })
    .parse(q.body).competency_ids;
  const rows = (
    await pool.query(
      `select c.id,c.version,c.status,c.tax_regime,c.ipi_applicable,
      (select coalesce(jsonb_agg(jsonb_build_object(
        'document_type',d.document_type,'status',d.status,'current_version_id',d.current_version_id,
        'job_status',latest.status,'job_message',latest.message,'raw_extracted_data',v.raw_extracted_data
      )),'[]'::jsonb) from competency_documents d
      left join competency_document_versions v on v.id=d.current_version_id
      left join lateral (select j.status,j.message from document_jobs j
        where j.document_version_id=d.current_version_id order by j.created_at desc limit 1) latest on true
      where d.competency_id=c.id) documents
    from competencies c join companies co on co.id=c.company_id
    where c.id=any($1::uuid[]) and c.deleted_at is null and co.deleted_at is null`,
      [ids],
    )
  ).rows;
  r.json(
    rows.map((c) => ({
      ...c,
      documents: c.documents.map((doc: any) => {
        const { raw_extracted_data, ...rest } = doc;
        return {
          ...rest,
          extraction_quality: documentExtractionQuality(doc, c.tax_regime),
        };
      }),
    })),
  );
});
app.get("/api/documents/:id/url", async (q, r) => {
  const v = (
    await pool.query(
      "select v.storage_path from competency_document_versions v join competency_documents d on d.id=v.competency_document_id join competencies c on c.id=d.competency_id join companies co on co.id=c.company_id where v.id=$1 and c.deleted_at is null and co.deleted_at is null",
      [id.parse(q.params.id)],
    )
  ).rows[0];
  if (!v) throw new HttpError(404, "Documento não encontrado.");
  const { data, error } = await admin!.storage
    .from("fiscal-documents")
    .createSignedUrl(v.storage_path, 60);
  if (error) throw new HttpError(502, "Não foi possível abrir o documento.");
  r.json({ url: data!.signedUrl });
});
app.post("/api/competencies/:id/review-documents", async (q, r) => {
  const b = z
    .object({
      version: ver,
      documents: z
        .array(z.object({ id, document_version: id }))
        .min(1)
        .max(4)
        .refine(
          (items) => new Set(items.map((i) => i.id)).size === items.length,
          "Documento repetido.",
        ),
    })
    .parse(q.body);
  const reviewed = await tx(
    r.locals.user.id,
    async (d) => {
      const c = await lock(d, id.parse(q.params.id), b.version);
      const co = (
        await d.query(
          "select cnpj,legal_name,internal_code from companies where id=$1",
          [c.company_id],
        )
      ).rows[0];
      const docs = (
        await d.query(
          "select d.*,v.raw_extracted_data from competency_documents d left join competency_document_versions v on v.id=d.current_version_id where d.competency_id=$1 order by d.document_type for update of d",
          [c.id],
        )
      ).rows;
      const needed = requiredTypes(c.ipi_applicable, c.tax_regime, docs);
      if (b.documents.length !== needed.length)
        throw new HttpError(
          422,
          "Envie a relação completa dos documentos obrigatórios desta competência.",
        );
      const ready = [];
      for (const type of needed) {
        const doc = docs.find((row) => row.document_type === type);
        if (!doc?.current_version_id)
          throw new HttpError(
            422,
            "Anexe o PDF de " +
              type.toUpperCase() +
              " antes de conferir todos.",
          );
        const snapshot = b.documents.find((item) => item.id === doc.id);
        if (!snapshot || snapshot.document_version !== doc.current_version_id)
          throw new HttpError(
            409,
            "Um PDF foi substituído. Recarregue os documentos antes de confirmar todos.",
          );
        const active = (
          await d.query(
            "select 1 from document_jobs where document_id=$1 and status in ('queued','running')",
            [doc.id],
          )
        ).rowCount;
        if (active || doc.status === "processando")
          throw new HttpError(
            409,
            "Aguarde todas as leituras terminarem antes de conferir os documentos.",
          );
        if (doc.status === "conferido") continue;
        const raw = doc.raw_extracted_data;
        const issues = raw
          ? [
              ...identityIssues(
                raw,
                await companyNameContext(d, raw, {
                  ...c,
                  ...co,
                  document_type: type,
                }),
              ),
              ...(raw.identity_issues || []),
              ...(raw.validation_issues || []),
            ]
          : [];
        if (doc.status === "divergencia" || issues.length)
          throw new HttpError(
            422,
            "Resolva a divergência de " +
              type.toUpperCase() +
              " antes da conferência em conjunto.",
          );
        ready.push(doc);
      }
      for (const doc of ready)
        await d.query(
          "update competency_documents set status='conferido',review_method='manual',identity_override=false,reviewed_by=$2,reviewed_at=now(),review_reason=$3,updated_at=now() where id=$1",
          [
            doc.id,
            r.locals.user.id,
            "Conferência em conjunto dos PDFs da competência.",
          ],
        );
      if (ready.length) await touch(d, c.id, "aguardando_conferencia");
      return ready.length;
    },
    "Conferência em conjunto dos PDFs da competência.",
  );
  r.json({ ok: true, reviewed });
});
app.post("/api/documents/:id/review", async (q, r) => {
  const b = z
    .object({ version: ver, reason: z.string().trim().min(3) })
    .parse(q.body);
  await tx(
    r.locals.user.id,
    async (d) => {
      const doc = (
        await d.query(
          "select d.*,v.raw_extracted_data from competency_documents d left join competency_document_versions v on v.id=d.current_version_id where d.id=$1",
          [id.parse(q.params.id)],
        )
      ).rows[0];
      if (!doc?.current_version_id)
        throw new HttpError(422, "Anexe um documento antes de conferir.");
      const c = await lock(d, doc.competency_id, b.version);
      if (!documentTypes(c.tax_regime).includes(doc.document_type))
        throw new HttpError(
          422,
          "Documento não utilizado no regime desta competência.",
        );
      if (doc.document_type === "ipi" && !c.ipi_applicable)
        throw new HttpError(422, "IPI não se aplica nesta competência.");
      if (icmsNotApplicable(c.tax_regime, doc))
        throw new HttpError(
          422,
          "O ICMS está como não se aplica e dispensa conferência do documento.",
        );
      const co = (
        await d.query(
          "select cnpj,legal_name,internal_code from companies where id=$1",
          [c.company_id],
        )
      ).rows[0];
      const issues = doc.raw_extracted_data
        ? identityIssues(
            doc.raw_extracted_data,
            await companyNameContext(d, doc.raw_extracted_data, {
              ...c,
              ...co,
              document_type: doc.document_type,
            }),
          )
        : [];
      if (doc.status === "divergencia" || issues.length) {
        elevated(r.locals.user);
        if (b.reason.trim().length < 10)
          throw new HttpError(
            422,
            "A liberação de divergência exige justificativa com ao menos 10 caracteres.",
          );
      }
      const active = (
        await d.query(
          "select 1 from document_jobs where document_id=$1 and status in ('queued','running')",
          [doc.id],
        )
      ).rowCount;
      if (active)
        throw new HttpError(
          409,
          "Aguarde a leitura terminar antes de conferir o documento.",
        );
      await d.query(
        "update competency_documents set status='conferido',review_method='manual',identity_override=$2,reviewed_by=$3,reviewed_at=now(),review_reason=$4,updated_at=now() where id=$1",
        [doc.id, issues.length > 0, r.locals.user.id, b.reason],
      );
      await touch(d, doc.competency_id, "aguardando_conferencia");
    },
    b.reason,
  );
  r.json({ ok: true });
});
automaticRoutes(app);
app.get("/api/reports/:company/:year", async (q, r) => {
  const co = (
    await pool.query(
      "select * from companies where id=$1 and deleted_at is null",
      [id.parse(q.params.company)],
    )
  ).rows[0];
  if (!co) throw new HttpError(404, "Empresa não encontrada.");
  const year = z.coerce.number().int().min(2000).max(2200).parse(q.params.year);
  const rows = await reportRows(pool, co.id, year);
  if (q.query.format === "pdf") {
    const month = z.coerce
      .number()
      .int()
      .min(0)
      .max(12)
      .parse(q.query.month || 0);
    const pdf = await annualPdf(co, year, rows, month);
    r.type("pdf").setHeader(
      "Content-Disposition",
      `attachment; filename="ficha-gestao-${year}.pdf"`,
    );
    r.send(pdf);
  } else r.json({ company: co, year, months: rows });
});
app.post("/api/profiles", async (q, r) => {
  isAdmin(r.locals.user);
  const b = z
    .object({
      email: z.email(),
      full_name: z.string().trim().min(2).max(150),
      password: z.string().min(12).max(128),
      role: z.enum(["administrador", "supervisor", "colaborador"]),
    })
    .parse(q.body);
  const { data, error } = await admin!.auth.admin.createUser({
    email: b.email,
    password: b.password,
    email_confirm: true,
    user_metadata: { full_name: b.full_name },
  });
  if (error || !data.user)
    throw new HttpError(
      422,
      "Não foi possível cadastrar. Verifique se o e-mail já existe e se a senha atende aos requisitos.",
    );
  try {
    await tx(r.locals.user.id, async (d) => {
      await lockProfileAdministration(d, r.locals.user.id);
      const result = await d.query(
        "update profiles set role=$2,is_active=true,version=version+1,updated_at=now() where id=$1 and deleted_at is null returning id",
        [data.user!.id, b.role],
      );
      if (!result.rowCount)
        throw new HttpError(
          503,
          "Aplique a migration de perfis antes de cadastrar usuários.",
        );
      await d.query(
        "insert into audit_logs(user_id,entity_type,entity_id,action,new_value) values($1,'profiles',$2,'INSERT',$3)",
        [
          r.locals.user.id,
          data.user!.id,
          {
            email: b.email,
            full_name: b.full_name,
            role: b.role,
            is_active: true,
          },
        ],
      );
    });
  } catch (e) {
    throw new HttpError(
      503,
      "Conta criada no Auth, mas acesso não liberado. Revise o perfil pelo painel Supabase antes de tentar novamente.",
    );
  }
  r.json({ ok: true });
});
profileRoutes(app);
upgradeRoutes(app);
companyImportRoutes(app);
app.use("/api", (_q, _r, next) =>
  next(new HttpError(404, "Recurso não encontrado.")),
);
app.use(express.static(path.resolve("dist")));
app.get("/{*path}", (_q, r) => r.sendFile(path.resolve("dist/index.html")));
app.use(
  (
    e: any,
    _q: express.Request,
    r: express.Response,
    _n: express.NextFunction,
  ) => {
    const code =
      e instanceof HttpError
        ? e.status
        : e instanceof z.ZodError
          ? 422
          : e.code === "23505"
            ? 409
            : e.code === "LIMIT_FILE_SIZE"
              ? 413
              : 500;
    const message =
      e instanceof HttpError
        ? e.message
        : e instanceof z.ZodError
          ? "Dados inválidos: " +
            e.issues.map((x) => x.path.join(".") + ": " + x.message).join("; ")
          : e.code === "23505"
            ? "Já existe um cadastro ou competência com estes dados."
            : e.code === "LIMIT_FILE_SIZE"
              ? "O arquivo excede o limite permitido: PDF até 20 MB; planilha até 5 MB."
              : ["42P01", "42703"].includes(e.code)
                ? "Atualize o banco: execute npm run db:migrate na pasta da versão atual e reinicie o sistema."
                : "Não foi possível concluir. Confira a configuração ou tente novamente.";
    if (code === 500) console.error("Falha interna", e.code || e.name);
    r.status(code).json({ error: message });
  },
);
if (process.env.NO_LISTEN !== "true") {
  if (process.env.NODE_ENV === "production") {
    const issues = productionIssues();
    if (issues.length) {
      console.error(issues.join("\n"));
      process.exit(1);
    }
  }
  const server = app.listen(Number(process.env.PORT || 3001), "0.0.0.0", () =>
    console.log(
      "Ficha Gestão disponível na porta " + (process.env.PORT || 3001),
    ),
  );
  const stopWorker = configured ? startWorker() : async () => {};
  let stopping = false;
  const shutdown = () => {
    if (stopping) {
      server.closeAllConnections();
      process.exit(1);
    }
    stopping = true;
    app.locals.shuttingDown = true;
    console.log("Encerrando servidor e aguardando a leitura em andamento…");
    const grace = Math.min(
      280000,
      Math.max(1000, Number(process.env.SHUTDOWN_GRACE_MS) || 20000),
    );
    const deadline = setTimeout(() => {
      server.closeAllConnections();
      process.exit(1);
    }, grace);
    deadline.unref();
    const closed = new Promise<void>((resolve, reject) =>
      server.close((e) => (e ? reject(e) : resolve())),
    );
    void Promise.all([closed, stopWorker()])
      .then(() => pool.end())
      .then(() => {
        clearTimeout(deadline);
        process.exit(0);
      })
      .catch(() => {
        console.error(
          "Encerramento incompleto; a fila durável retomará as leituras pendentes.",
        );
        process.exit(1);
      });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
