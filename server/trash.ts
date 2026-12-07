import { createHash } from "node:crypto";
import type pg from "pg";
import { HttpError } from "./db.js";

export function trashSnapshot(companies: any[], competencies: any[]) {
  const items = (rows: any[]) =>
    rows
      .map((r) => [r.id, Number(r.version)])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return createHash("sha256")
    .update(JSON.stringify([items(companies), items(competencies)]))
    .digest("hex");
}
export async function purgeTrash(
  db: pg.PoolClient,
  actor: string,
  snapshot: string,
) {
  const companies = (
    await db.query(
      "select id,version from companies where deleted_at is not null order by id for update",
    )
  ).rows;
  const competencies = (
    await db.query(
      "select id,version,company_id from competencies where deleted_at is not null order by id for update",
    )
  ).rows;
  if (snapshot !== trashSnapshot(companies, competencies))
    throw new HttpError(
      409,
      "A lixeira mudou desde a confirmação. Atualize a lista e confira os registros novamente.",
    );
  const companyIds = companies.map((c) => c.id),
    competencyIds = competencies.map((c) => c.id);
  if (
    companyIds.length &&
    (
      await db.query(
        "select 1 from competencies where company_id=any($1::uuid[]) and deleted_at is null limit 1",
        [companyIds],
      )
    ).rowCount
  )
    throw new HttpError(
      409,
      "Existe lançamento restaurado em uma empresa da lixeira. Atualize e confira os registros antes de esvaziar.",
    );
  const paths = (
    await db.query(
      "select v.storage_path from competency_document_versions v join competency_documents d on d.id=v.competency_document_id where d.competency_id=any($1::uuid[])",
      [competencyIds],
    )
  ).rows;
  await db.query("select set_config('app.purge_trash','on',true)");
  if (paths.length)
    await db.query(
      "insert into storage_cleanup_jobs(storage_path,requested_by) select path,$2 from unnest($1::text[]) as path on conflict(storage_path) do nothing",
      [paths.map((p) => p.storage_path), actor],
    );
  await db.query(
    "delete from document_jobs where competency_id=any($1::uuid[])",
    [competencyIds],
  );
  await db.query(
    "delete from competency_cfop_values where competency_id=any($1::uuid[])",
    [competencyIds],
  );
  await db.query(
    "delete from competency_field_values where competency_id=any($1::uuid[])",
    [competencyIds],
  );
  // current_version_belongs_to_document is deferred until commit; both rows
  // are removed in the same transaction without mutating deleted records.
  await db.query(
    "delete from competency_document_versions where competency_document_id in (select id from competency_documents where competency_id=any($1::uuid[]))",
    [competencyIds],
  );
  await db.query(
    "delete from competency_documents where competency_id=any($1::uuid[])",
    [competencyIds],
  );
  await db.query(
    "delete from competencies where id=any($1::uuid[]) and deleted_at is not null",
    [competencyIds],
  );
  await db.query(
    "delete from companies where id=any($1::uuid[]) and deleted_at is not null",
    [companyIds],
  );
  return {
    companies: companyIds.length,
    competencies: competencyIds.length,
    files: paths.length,
  };
}
