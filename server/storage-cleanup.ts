import { poller } from "./poller.js";
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { admin, pool } from "./db.js";

export async function cleanupTrashFiles(
  db: Pick<pg.Pool, "query"> = pool,
  remove: (paths: string[]) => Promise<{ error: unknown }> = async (paths) =>
    admin!.storage.from("fiscal-documents").remove(paths),
) {
  const token = randomUUID();
  const jobs = (
    await db.query(
      `with next as (
    select id from storage_cleanup_jobs
    where (status='pending' and retry_at<=now()) or (status='processing' and locked_until<now())
    order by created_at,id for update skip locked limit 100
  ) update storage_cleanup_jobs j set status='processing',claim_token=$1,locked_until=now()+interval '2 minutes',attempts=attempts+1
  from next where j.id=next.id returning j.id,j.storage_path`,
      [token],
    )
  ).rows;
  if (!jobs.length) return 0;
  try {
    const result = await remove(jobs.map((j) => j.storage_path));
    if (result.error) throw Error("remove_failed");
    await db.query(
      "update storage_cleanup_jobs set status='done',finished_at=now(),locked_until=null,last_error=null where claim_token=$1 and status='processing'",
      [token],
    );
    return jobs.length;
  } catch {
    await db.query(
      "update storage_cleanup_jobs set status='pending',locked_until=null,retry_at=now()+interval '1 minute',last_error='Remoção de arquivo pendente; nova tentativa automática.' where claim_token=$1 and status='processing'",
      [token],
    );
    return 0;
  }
}
export function startStorageCleanup() {
  return poller(async () => {
    if (admin) await cleanupTrashFiles();
  }, 3000);
}
