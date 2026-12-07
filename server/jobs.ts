import { randomUUID } from "node:crypto";
import type pg from "pg";
import { pool, admin, tx, lock, lockCurrent, touch, HttpError } from "./db.js";
import {
  documentTypes,
  documentFields,
  icmsNotApplicable,
} from "../shared/domain.js";
import { extract } from "./extract.js";
import { companyNameContext } from "./document-identity.js";
import {
  usesCompanyName,
  normalizeCompanyName,
  companyMatchLabel,
} from "../shared/company-identity.js";
import { identityIssues, preserveValue } from "../shared/workflow.js";
import { poller } from "./poller.js";
import { startStorageCleanup } from "./storage-cleanup.js";
import { copyPreviousValues } from "./carry-forward.js";
import { pendingCarry, automaticSupplement } from "../shared/carry-forward.js";
import { extractionQuality } from "../shared/extraction-quality.js";
export async function enqueue(
  d: pg.PoolClient,
  actor: string,
  documentId: string,
  version: number | undefined,
  expectedDocumentVersion?: string | null,
) {
  let doc = (
    await d.query(
      "select d.*,c.version from competency_documents d join competencies c on c.id=d.competency_id where d.id=$1",
      [documentId],
    )
  ).rows[0];
  if (!doc?.current_version_id)
    throw new HttpError(422, "Anexe um PDF antes de processar.");
  const c =
    expectedDocumentVersion === undefined
      ? await lock(d, doc.competency_id, version!)
      : await lockCurrent(d, doc.competency_id);
  doc = (
    await d.query("select * from competency_documents where id=$1", [
      documentId,
    ])
  ).rows[0];
  if (
    expectedDocumentVersion !== undefined &&
    doc.current_version_id !== expectedDocumentVersion
  )
    throw new HttpError(
      409,
      "Este PDF foi substituído. Recarregue o documento antes de continuar.",
    );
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
      "O ICMS está como não se aplica. Ative o relatório antes de processar.",
    );
  const existing = (
    await d.query(
      "select * from document_jobs where document_version_id=$1 and status in ('queued','running')",
      [doc.current_version_id],
    )
  ).rows[0];
  if (existing) return existing;
  await copyPreviousValues(d, actor, c);
  const snapshot = (
    await d.query(
      "select coalesce(jsonb_object_agg(field_key,updated_at),'{}'::jsonb) snapshot from competency_field_values where competency_id=$1",
      [c.id],
    )
  ).rows[0].snapshot;
  const job = (
    await d.query(
      "insert into document_jobs(document_id,document_version_id,competency_id,requested_by,field_snapshot) values($1,$2,$3,$4,$5) returning *",
      [doc.id, doc.current_version_id, c.id, actor, snapshot],
    )
  ).rows[0];
  await d.query(
    "update competency_documents set status='processando',review_method=null,identity_override=false,reviewed_at=null,reviewed_by=null,updated_at=now() where id=$1",
    [doc.id],
  );
  await d.query(
    "update competency_document_versions set processing_status='queued',processing_error=null where id=$1",
    [doc.current_version_id],
  );
  await touch(d, c.id, "processando");
  return job;
}
export async function claimJob(db: Pick<pg.Pool, "query">) {
  return (
    await db.query(
      `with next as (select id from document_jobs where status='queued' or (status='running' and locked_until<now()) order by created_at for update skip locked limit 1)
 update document_jobs j set status='running',attempts=attempts+1,started_at=now(),locked_until=now()+interval '2 minutes',claim_token=$1,progress=10,message='Lendo PDF' from next where j.id=next.id returning j.*`,
      [randomUUID()],
    )
  ).rows[0];
}
async function useCurrentRequester(d: pg.PoolClient, requestedBy: string) {
  const actor = (
    await d.query(
      "select id from profiles where id=$1 and is_active and deleted_at is null",
      [requestedBy],
    )
  ).rows[0];
  if (!actor)
    throw new HttpError(
      403,
      "Usuário solicitante inativo. Solicite nova leitura com usuário ativo.",
    );
  await d.query("select set_config('app.actor',$1,true)", [actor.id]);
}
export async function applyResult(d: pg.PoolClient, job: any, result: any) {
  // Lock before reading metadata, then revalidate the current document and job token.
  await d.query("select id from competencies where id=$1 for update", [
    job.competency_id,
  ]);
  const info = (
    await d.query(
      "select d.*,c.version,c.status competency_status,c.company_id,c.tax_regime,c.year,c.month,c.ipi_applicable,co.cnpj,co.legal_name,co.internal_code,c.deleted_at,co.deleted_at company_deleted from competency_documents d join competencies c on c.id=d.competency_id join companies co on co.id=c.company_id where d.id=$1",
      [job.document_id],
    )
  ).rows[0];
  if (
    !info ||
    info.competency_id !== job.competency_id ||
    !documentTypes(info.tax_regime).includes(info.document_type) ||
    (info.document_type === "ipi" && !info.ipi_applicable) ||
    icmsNotApplicable(info.tax_regime, info) ||
    info.deleted_at ||
    info.company_deleted ||
    info.competency_status === "fechada" ||
    info.current_version_id !== job.document_version_id
  ) {
    await d.query(
      "update document_jobs set status='cancelled',finished_at=now(),message='Documento substituído, competência fechada/excluída ou imposto não aplicável' where id=$1 and claim_token=$2 and status='running'",
      [job.id, job.claim_token],
    );
    return;
  }
  // The competency is locked above. No comparison with a pre-lock row version.
  // Same lock order as uploads/deletions: competency, then job.
  const lease = (
    await d.query(
      "select * from document_jobs where id=$1 and claim_token=$2 and status='running' for update",
      [job.id, job.claim_token],
    )
  ).rows[0];
  if (!lease) return;
  // Access changes may have transferred the reading while OCR was running.
  await useCurrentRequester(d, lease.requested_by);

  const expectedIdentity = await companyNameContext(d, result, info);
  result.validation_issues = [
    ...identityIssues(result, expectedIdentity),
    ...(result.identity_issues || []),
  ];
  const match = result.validation_issues.length === 0;
  if (info.document_type === "das")
    result.identity_validation = {
      method: usesCompanyName(result, expectedIdentity) ? "nome" : "cnpj",
      matched: match,
      expected_name: info.legal_name,
      found_name: result.company_name ?? null,
      company_code: result.company_code ?? null,
      name_match_method: expectedIdentity.company_name_match?.method ?? null,
      name_match_description: expectedIdentity.company_name_match
        ? companyMatchLabel[
            expectedIdentity.company_name_match
              .method as keyof typeof companyMatchLabel
          ]
        : null,
      matched_reference: expectedIdentity.company_name_match?.reference ?? null,
      page:
        result.company_name_evidence?.find(
          (e: any) =>
            normalizeCompanyName(e.name) ===
            normalizeCompanyName(result.company_name),
        )?.page ?? null,
    };
  const kept: string[] = [];
  result.extraction_quality = extractionQuality(
    result,
    info.document_type,
    info.tax_regime,
  );
  if (match) {
    for (const f of result.fields) {
      if (!documentFields(info.document_type, info.tax_regime).includes(f.key))
        continue;
      const field = (
        await d.query(
          "select * from competency_field_values where competency_id=$1 and field_key=$2 for update",
          [info.competency_id, f.key],
        )
      ).rows[0];
      if (!field) continue;
      // A pending previous-month prefill is a fallback, not a manual review.
      // A real current-document value wins; a missing reading keeps the fallback.
      if (
        (pendingCarry(field) || automaticSupplement(field)) &&
        f.value == null
      )
        continue;
      const protect =
        !pendingCarry(field) && preserveValue(field, job.field_snapshot[f.key]);
      if (protect) kept.push(f.key);
      await d.query(
        `update competency_field_values set extracted_value=$3,suggested_document_version_id=$4,suggested_evidence=$5,suggested_page=$6,has_suggestion=$7,
    confirmed_value=case when $7 then confirmed_value else $3::numeric end,
    source_type=case when $7 then source_type else $8 end,
    source_document_version_id=case when $7 then source_document_version_id else $4::uuid end,
    evidence=case when $7 then evidence else $5 end,
    is_manual_override=case when $7 then is_manual_override else false end,
    confirmed_at=case when $7 then confirmed_at else null end,confirmed_by=case when $7 then confirmed_by else null end,
    carry_forward=case when $7 then carry_forward else null end,automatic_fill=case when $7 then automatic_fill else null end,confirmation_method=case when $7 then confirmation_method else null end,updated_at=now()
    where id=$1 and competency_id=$2`,
        [
          field.id,
          info.competency_id,
          f.value,
          job.document_version_id,
          f.evidence,
          f.page,
          protect,
          info.document_type,
        ],
      );
    }
    for (const cfop of result.cfops.filter((x: any) => x.value !== null))
      await d.query(
        "insert into competency_cfop_values(competency_id,document_version_id,cfop,accounting_value,evidence) values($1,$2,$3,$4,$5) on conflict(competency_id,document_version_id,cfop) do update set accounting_value=excluded.accounting_value,evidence=excluded.evidence",
        [
          info.competency_id,
          job.document_version_id,
          cfop.cfop,
          cfop.value,
          cfop.evidence,
        ],
      );
  }
  if (match)
    await copyPreviousValues(d, lease.requested_by, {
      id: info.competency_id,
      company_id: info.company_id,
      year: info.year,
      month: info.month,
      tax_regime: info.tax_regime,
      ipi_applicable: info.ipi_applicable,
      status: info.competency_status,
    });
  if (kept.length)
    result.warnings.push(
      `${kept.length} valores já conferidos/alterados foram preservados. Na Conferência, escolha manter o valor ou aceitar a sugestão.`,
    );
  await d.query(
    "update competency_document_versions set raw_extracted_data=$2,processing_status=$4,processing_finished_at=now(),processing_error=null,parser_version='15',ai_model=$3 where id=$1",
    [
      job.document_version_id,
      result,
      result.reader || "local",
      result.extraction_quality.state === "complete"
        ? "dados_extraidos"
        : result.extraction_quality.state === "empty"
          ? "sem_valores_extraidos"
          : "extracao_parcial",
    ],
  );
  await d.query(
    "update competency_documents set status=$2,review_method=null,identity_override=false,reviewed_at=null,reviewed_by=null,review_reason=null,updated_at=now() where id=$1",
    [job.document_id, match ? "aguardando_conferencia" : "divergencia"],
  );
  await touch(
    d,
    info.competency_id,
    match ? "aguardando_conferencia" : "divergencia",
  );
  await d.query(
    "update document_jobs set status='done',progress=100,message=$2,result=$3,finished_at=now(),locked_until=null where id=$1",
    [
      job.id,
      match
        ? result.extraction_quality.message
        : "Divergência: confira empresa, competência e tipo",
      {
        validation_issues: result.validation_issues,
        preserved_fields: kept,
        extraction_quality: result.extraction_quality,
      },
    ],
  );
}
export async function failJob(d: pg.PoolClient, job: any, message: string) {
  await d.query("select id from competencies where id=$1 for update", [
    job.competency_id,
  ]);
  const active = (
    await d.query(
      "update document_jobs set status='error',message=$3,finished_at=now(),locked_until=null where id=$1 and claim_token=$2 and status='running' returning requested_by",
      [job.id, job.claim_token, message],
    )
  ).rows[0];
  if (!active) return;
  await useCurrentRequester(d, active.requested_by);
  const doc = (
    await d.query(
      "select d.*,c.deleted_at,c.status competency_status,c.ipi_applicable,c.tax_regime,co.deleted_at company_deleted from competency_documents d join competencies c on c.id=d.competency_id join companies co on co.id=c.company_id where d.id=$1",
      [job.document_id],
    )
  ).rows[0];
  if (
    !doc ||
    doc.competency_id !== job.competency_id ||
    doc.deleted_at ||
    doc.company_deleted ||
    doc.competency_status === "fechada" ||
    icmsNotApplicable(doc.tax_regime, doc) ||
    !documentTypes(doc.tax_regime).includes(doc.document_type) ||
    (doc.document_type === "ipi" && !doc.ipi_applicable) ||
    doc.current_version_id !== job.document_version_id
  )
    return;
  await d.query(
    "update competency_document_versions set processing_status='erro',processing_error=$2,processing_finished_at=now() where id=$1",
    [job.document_version_id, message],
  );
  await d.query(
    "update competency_documents set status='enviado',updated_at=now() where id=$1",
    [job.document_id],
  );
  await touch(d, doc.competency_id, "aguardando_documentos");
}
let working = false;
async function tick() {
  if (working || !admin) return;
  working = true;
  let job: any;
  try {
    job = await claimJob(pool);
    if (!job) return;
    const heartbeat = setInterval(() => {
      pool
        .query(
          "update document_jobs set locked_until=now()+interval '2 minutes' where id=$1 and claim_token=$2 and status='running'",
          [job.id, job.claim_token],
        )
        .catch(() => {});
    }, 20000);
    heartbeat.unref();
    try {
      const info = (
        await pool.query(
          "select v.storage_path,c.tax_regime from competency_document_versions v join competency_documents d on d.id=v.competency_document_id join competencies c on c.id=d.competency_id where v.id=$1",
          [job.document_version_id],
        )
      ).rows[0];
      const actor = (
        await pool.query(
          "select p.is_active from document_jobs j join profiles p on p.id=j.requested_by where j.id=$1 and p.deleted_at is null",
          [job.id],
        )
      ).rows[0];
      if (!actor?.is_active)
        throw new HttpError(
          403,
          "Usuário solicitante inativo. Solicite nova leitura com usuário ativo.",
        );
      const doc = (
        await pool.query(
          "select document_type from competency_documents where id=$1",
          [job.document_id],
        )
      ).rows[0];
      const downloaded = await admin!.storage
        .from("fiscal-documents")
        .download(info.storage_path);
      if (downloaded.error)
        throw new HttpError(
          502,
          "Não foi possível baixar o PDF armazenado. Tente novamente.",
        );
      const result = await extract(
        Buffer.from(await downloaded.data.arrayBuffer()),
        doc.document_type,
        info.tax_regime,
      );
      await tx(job.requested_by, (d) => applyResult(d, job, result));
    } finally {
      clearInterval(heartbeat);
    }
  } catch (e: any) {
    if (job) {
      const message =
        e instanceof HttpError
          ? e.message
          : "Falha na leitura. Reprocesse o PDF; se persistir, confira o arquivo.";
      await tx(job.requested_by, (d) => failJob(d, job, message)).catch(() =>
        pool
          .query(
            "update document_jobs set status='error',message=$3,finished_at=now(),locked_until=null where id=$1 and claim_token=$2 and status='running'",
            [job.id, job.claim_token, message],
          )
          .catch(() => {}),
      );
    }
    // No credentials/document contents in logs. Missing migration is shown in diagnostics.
  } finally {
    working = false;
  }
}
export function startWorker() {
  const stopCleanup = startStorageCleanup();
  const stopReading = poller(tick, 2000);
  return async () => {
    await Promise.all([stopReading(), stopCleanup()]);
  };
}
