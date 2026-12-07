import type { Express } from "express";
import type pg from "pg";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { tx, lock, HttpError } from "./db.js";
import { companyNameContext } from "./document-identity.js";
import { requiredTypes } from "../shared/domain.js";
import { identityIssues } from "../shared/workflow.js";
import {
  automaticIssues,
  archivedValueIssues,
} from "./automatic-validation.js";
import { planAutomaticFill, applyAutomaticFill } from "./automatic-fill.js";
import { annualPdf } from "./pdf.js";
import { reportRows } from "./report-data.js";
const id = z.string().uuid(),
  version = z.coerce.number().int().positive();
const assertAutomaticRole = (user: any) => {
  if (!["administrador", "supervisor"].includes(user.role))
    throw new HttpError(
      403,
      "O modo automático exige supervisor ou administrador.",
    );
};
async function data(db: pg.PoolClient, c: any) {
  const company = (
    await db.query(
      "select * from companies where id=$1 and deleted_at is null",
      [c.company_id],
    )
  ).rows[0];
  if (!company) throw new HttpError(404, "Empresa não encontrada.");
  const documents = (
    await db.query(
      `select d.*,v.raw_extracted_data,
    (select j.status from document_jobs j where j.document_version_id=d.current_version_id order by j.created_at desc limit 1) job_status
    from competency_documents d left join competency_document_versions v on v.id=d.current_version_id where d.competency_id=$1 order by d.document_type`,
      [c.id],
    )
  ).rows;
  const values = (
    await db.query(
      "select * from competency_field_values where competency_id=$1 order by field_key",
      [c.id],
    )
  ).rows;
  return { company, documents, values };
}
function filename(company: any, c: any) {
  const code =
    String(company.internal_code)
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
      .replace(/[. ]+$/g, "")
      .slice(0, 60) || "empresa";
  return `Ficha-Gestao-${code}-${c.year}-${String(c.month).padStart(2, "0")}.pdf`;
}
async function signature(db: pg.PoolClient, c: any, company: any) {
  const rows = (await reportRows(db, c.company_id, c.year)).filter(
    (r) => r.id === c.id,
  );
  const values = (
    await db.query(
      "select field_key,confirmed_value,confirmed_at,has_suggestion,updated_at,automatic_fill from competency_field_values where competency_id=$1 order by field_key",
      [c.id],
    )
  ).rows;
  const documents = (
    await db.query(
      "select document_type,current_version_id,status,reviewed_at from competency_documents where competency_id=$1 order by document_type",
      [c.id],
    )
  ).rows;
  const key = JSON.stringify({
    version: c.version,
    company_version: company.version,
    company_name: company.legal_name,
    cnpj: company.cnpj,
    rows,
    values,
    documents,
  });
  return { rows, hash: createHash("sha256").update(key).digest("hex") };
}
async function pdfPackage(db: pg.PoolClient, c: any, company: any) {
  const snapshot = await signature(db, c, company);
  const old = c.automation_pdf;
  const reuse =
    old?.source_version === c.version && old?.data_signature === snapshot.hash;
  const generatedAt = reuse ? old.generated_at : new Date().toISOString();
  const pdf = await annualPdf(company, c.year, snapshot.rows, c.month, {
    generatedAt,
  });
  const receipt = {
    generation_id: reuse ? old.generation_id : randomUUID(),
    filename: filename(company, c),
    supplements: {
      zero: Object.entries(snapshot.rows[0]?.automatic_fills || {})
        .filter(([, v]) => (v as any)?.kind === "zero")
        .map(([k]) => k),
      copied: Object.entries(snapshot.rows[0]?.automatic_fills || {})
        .filter(([, v]) => (v as any)?.kind === "previous_month")
        .map(([k]) => k),
    },
    source_version: c.version,
    source_company_version: company.version,
    data_signature: snapshot.hash,
    sha256: createHash("sha256").update(pdf).digest("hex"),
    generated_at: generatedAt,
    saved_at: reuse ? old.saved_at : null,
    relative_path: reuse ? old.relative_path : null,
    root_label: reuse ? old.root_label : null,
  };
  await db.query("update competencies set automation_pdf=$2 where id=$1", [
    c.id,
    receipt,
  ]);
  return { ...receipt, pdf_base64: pdf.toString("base64") };
}
export function automaticRoutes(app: Express) {
  app.post("/api/competencies/:id/auto-save", async (q, r) => {
    assertAutomaticRole(r.locals.user);
    const input = z.object({ version }).parse(q.body);
    r.json(
      await tx(
        r.locals.user.id,
        async (db) => {
          let c = await lock(db, id.parse(q.params.id), input.version);
          if (c.status === "conferida")
            return {
              saved: false,
              issues: [
                "Competência já confirmada. Use Gerar PDF para preservá-la.",
              ],
            };
          const { company, documents, values } = await data(db, c);
          const fill = await planAutomaticFill(
            db,
            r.locals.user.id,
            c,
            documents,
            values,
          );
          const issues = automaticIssues(c, documents, fill.values);
          const needed = requiredTypes(
            c.ipi_applicable,
            c.tax_regime,
            documents,
          );
          if (!company.is_active)
            issues.push("Empresa inativa: validação automática não realizada.");
          for (const doc of documents) {
            if (
              !needed.includes(doc.document_type) ||
              !doc.current_version_id ||
              doc.status === "nao_se_aplica" ||
              (doc.document_type === "ipi" && !c.ipi_applicable)
            )
              continue;
            const raw = doc.raw_extracted_data;
            if (!raw) continue;
            const expected = await companyNameContext(db, raw, {
              ...c,
              ...company,
              id: c.id,
              document_type: doc.document_type,
            });
            const found = identityIssues(raw, expected);
            if (found.length)
              issues.push(
                doc.document_type.toUpperCase() + ": " + found.join("; "),
              );
          }
          if (issues.length)
            return { saved: false, issues: [...new Set(issues)] };
          await applyAutomaticFill(db, c, fill.fills);
          await db.query(
            "update competency_field_values set confirmed_at=now(),confirmed_by=$2,confirmation_method='automatic',updated_at=now() where competency_id=$1 and confirmed_value is not null and confirmed_at is null",
            [c.id, r.locals.user.id],
          );
          await db.query(
            "update competency_documents set status='conferido',reviewed_at=now(),reviewed_by=$2,review_method='automatic',review_reason='Validação automática: identidade, competência, tipo, valores dos documentos e complementos autorizados (mês anterior ou zero).' where competency_id=$1 and document_type::text=any($3::text[]) and status<>'nao_se_aplica' and status<>'conferido'",
            [c.id, r.locals.user.id, needed],
          );
          c = (
            await db.query(
              "update competencies set status='conferida',validation_method='automatic',confirmed_at=now(),confirmed_by=$2,version=version+1,updated_at=now() where id=$1 returning *",
              [c.id, r.locals.user.id],
            )
          ).rows[0];
          const artifact = await pdfPackage(db, c, company);
          return {
            saved: true,
            version: c.version,
            artifact,
            supplements: fill.summary,
          };
        },
        "Salvamento automático autorizado no robô; validações realizadas pelo sistema, sem conferência manual.",
      ),
    );
  });
  app.post("/api/competencies/:id/prepare-ficha-pdf", async (q, r) => {
    const input = z.object({ version }).parse(q.body);
    r.json(
      await tx(
        r.locals.user.id,
        async (db) => {
          const c = await lock(db, id.parse(q.params.id), input.version, true);
          if (!["conferida", "fechada"].includes(c.status))
            return {
              saved: false,
              issues: [
                "A competência precisa estar confirmada antes de gerar o PDF final.",
              ],
            };
          const { company, values } = await data(db, c),
            issues = archivedValueIssues(c, values);
          if (issues.length) return { saved: false, issues };
          return {
            saved: true,
            version: c.version,
            artifact: await pdfPackage(db, c, company),
          };
        },
        "Preparação da Ficha Gestão mensal para arquivo na pasta da empresa.",
      ),
    );
  });
  app.post("/api/competencies/:id/ficha-pdf-receipt", async (q, r) => {
    const input = z
      .object({
        version,
        generation_id: id,
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
        root_label: z.string().min(1).max(255),
        relative_path: z.string().min(1).max(2000),
      })
      .parse(q.body);
    r.json(
      await tx(
        r.locals.user.id,
        async (db) => {
          const c = await lock(db, id.parse(q.params.id), input.version, true);
          const receipt = c.automation_pdf;
          const { company } = await data(db, c);
          if (
            !receipt ||
            receipt.generation_id !== input.generation_id ||
            receipt.sha256 !== input.sha256 ||
            receipt.source_version !== c.version ||
            receipt.data_signature !== (await signature(db, c, company)).hash
          )
            throw new HttpError(
              409,
              "A ficha mudou durante a gravação. Gere novamente o PDF desta competência.",
            );
          const parts = input.relative_path.replace(/\\/g, "/").split("/");
          if (
            parts.some(
              (p) => !p || p === ".." || p === "." || /[\x00-\x1f]/.test(p),
            ) ||
            parts.at(-1) !== receipt.filename
          )
            throw new HttpError(422, "Caminho do PDF inválido.");
          const saved = {
            ...receipt,
            saved_at: new Date().toISOString(),
            saved_by: r.locals.user.id,
            root_label: input.root_label,
            relative_path: parts.join("/"),
          };
          await db.query(
            "update competencies set automation_pdf=$2 where id=$1",
            [c.id, saved],
          );
          return { ok: true, receipt: saved };
        },
        "PDF mensal gravado e relido na pasta autorizada; checksum confirmado pelo cliente.",
      ),
    );
  });
}
