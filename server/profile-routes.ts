import type { Express } from "express";
import type pg from "pg";
import { z } from "zod";
import { pool, admin, tx, HttpError } from "./db.js";
const id = z.string().uuid(),
  version = z.number().int().positive();
const reason = z.string().trim().min(3).max(1000);
const role = z.enum(["administrador", "supervisor", "colaborador"]);
function adminOnly(user: any) {
  if (user.role !== "administrador")
    throw new HttpError(403, "Ação exclusiva do administrador.");
}
export async function lockProfileAdministration(
  d: pg.PoolClient,
  actor: string,
) {
  await d.query("select pg_advisory_xact_lock(924089)");
  const current = (
    await d.query(
      "select id from profiles where id=$1 and is_active and role='administrador' and deleted_at is null",
      [actor],
    )
  ).rows[0];
  if (!current)
    throw new HttpError(
      403,
      "Seu acesso de administrador não está mais ativo.",
    );
}
async function target(
  d: pg.PoolClient,
  uid: string,
  actor: string,
  expected?: number,
) {
  await lockProfileAdministration(d, actor);
  if (uid === actor)
    throw new HttpError(
      422,
      "Não altere nem exclua o próprio acesso por esta tela.",
    );
  const p = (
    await d.query("select * from profiles where id=$1 for update", [uid])
  ).rows[0];
  if (!p) throw new HttpError(404, "Usuário não encontrado.");
  if (expected !== undefined && p.version !== expected)
    throw new HttpError(
      409,
      "O acesso foi atualizado. Recarregue a equipe antes de continuar.",
    );
  return p;
}
async function protectAdmin(
  d: pg.PoolClient,
  old: any,
  nextRole: string,
  active: boolean,
) {
  if (
    old.role !== "administrador" ||
    !old.is_active ||
    (nextRole === "administrador" && active)
  )
    return;
  const other = (
    await d.query(
      "select 1 from profiles where id<>$1 and role='administrador' and is_active and deleted_at is null limit 1",
      [old.id],
    )
  ).rows[0];
  if (!other)
    throw new HttpError(422, "Mantenha ao menos um administrador ativo.");
}
async function audit(
  d: pg.PoolClient,
  actor: string,
  old: any,
  updated: any,
  action: string,
  note: string,
) {
  await d.query(
    "insert into audit_logs(user_id,entity_type,entity_id,action,old_value,new_value,reason) values($1,'profiles',$2,$3,$4,$5,$6)",
    [actor, old.id, action, old, updated, note],
  );
}
async function reassignReadings(d: pg.PoolClient, uid: string, actor: string) {
  const pending = (
    await d.query(
      "select * from document_jobs where requested_by=$1 and status in ('queued','running') order by id for update",
      [uid],
    )
  ).rows;
  for (const old of pending) {
    const updated = (
      await d.query(
        "update document_jobs set requested_by=$2 where id=$1 returning *",
        [old.id, actor],
      )
    ).rows[0];
    await d.query(
      "insert into audit_logs(user_id,competency_id,entity_type,entity_id,action,old_value,new_value,reason) values($1,$2,'document_jobs',$3,'REASSIGN_READING',$4,$5,$6)",
      [
        actor,
        old.competency_id,
        old.id,
        old,
        updated,
        "Leitura pendente transferida ao administrador que inativou/excluiu o acesso. Solicitante original preservado neste histórico.",
      ],
    );
  }
}
async function completeDeletion(uid: string, actor: string) {
  let removed = false;
  try {
    const result = await admin!.auth.admin.deleteUser(uid, true);
    removed = !result.error;
    if (!removed) {
      const check = await admin!.auth.admin.getUserById(uid);
      removed = !check.error && !!check.data.user?.deleted_at;
    }
  } catch {
    // Access is already inactive and archived. The administrator can retry.
  }
  if (!removed) return false;
  try {
    await tx(actor, async (d) => {
      const old = (
        await d.query("select * from profiles where id=$1 for update", [uid])
      ).rows[0];
      if (!old?.deleted_at || old.auth_deleted_at) return;
      const updated = (
        await d.query(
          "update profiles set auth_deleted_at=now(),version=version+1,updated_at=now() where id=$1 returning *",
          [uid],
        )
      ).rows[0];
      await audit(
        d,
        actor,
        old,
        updated,
        "DELETE_ACCESS_COMPLETED",
        "Exclusão do acesso concluída na autenticação; histórico fiscal preservado.",
      );
    });
    return true;
  } catch {
    return false;
  }
}
export function profileRoutes(app: Express) {
  app.get("/api/profiles/deleted", async (_q, r) => {
    adminOnly(r.locals.user);
    r.json(
      (
        await pool.query(
          "select id,email,full_name,role,is_active,version,deleted_at,delete_reason,auth_deleted_at from profiles where deleted_at is not null order by deleted_at desc",
        )
      ).rows,
    );
  });
  app.get("/api/profiles/:id/deletion-impact", async (q, r) => {
    adminOnly(r.locals.user);
    const uid = id.parse(q.params.id);
    const p = (await pool.query("select id from profiles where id=$1", [uid]))
      .rows[0];
    if (!p) throw new HttpError(404, "Usuário não encontrado.");
    r.json(
      (
        await pool.query(
          `select
      (select count(*)::int from companies where responsible_user_id=$1 or supervisor_user_id=$1) companies,
      (select count(*)::int from competencies where responsible_user_id=$1 or supervisor_user_id=$1) competencies,
      (select count(*)::int from competency_document_versions where uploaded_by=$1) documents,
      (select count(*)::int from audit_logs where user_id=$1) history`,
          [uid],
        )
      ).rows[0],
    );
  });
  app.patch("/api/profiles/:id", async (q, r) => {
    adminOnly(r.locals.user);
    const uid = id.parse(q.params.id),
      b = z
        .object({ role, is_active: z.boolean(), version: version.optional() })
        .parse(q.body);
    await tx(r.locals.user.id, async (d) => {
      const old = await target(d, uid, r.locals.user.id, b.version);
      if (old.deleted_at)
        throw new HttpError(
          409,
          "Este acesso foi excluído e não pode ser reativado. Cadastre um novo usuário se necessário.",
        );
      await protectAdmin(d, old, b.role, b.is_active);
      if (!b.is_active) await reassignReadings(d, uid, r.locals.user.id);
      const updated = (
        await d.query(
          "update profiles set role=$2,is_active=$3,version=version+1,updated_at=now() where id=$1 returning *",
          [uid, b.role, b.is_active],
        )
      ).rows[0];
      await audit(
        d,
        r.locals.user.id,
        old,
        updated,
        "UPDATE",
        "Permissões atualizadas pelo administrador.",
      );
    });
    r.json({ ok: true });
  });
  app.patch("/api/profiles/:id/access", async (q, r) => {
    adminOnly(r.locals.user);
    const uid = id.parse(q.params.id),
      b = z.object({ active: z.boolean(), version }).parse(q.body);
    await tx(r.locals.user.id, async (d) => {
      const old = await target(d, uid, r.locals.user.id, b.version);
      if (old.deleted_at)
        throw new HttpError(
          409,
          "Este acesso foi excluído e não pode ser reativado.",
        );
      await protectAdmin(d, old, old.role, b.active);
      if (!b.active) await reassignReadings(d, uid, r.locals.user.id);
      const updated = (
        await d.query(
          "update profiles set is_active=$2,version=version+1,updated_at=now() where id=$1 returning *",
          [uid, b.active],
        )
      ).rows[0];
      await audit(
        d,
        r.locals.user.id,
        old,
        updated,
        b.active ? "ACTIVATE_ACCESS" : "DEACTIVATE_ACCESS",
        b.active
          ? "Acesso reativado pelo administrador."
          : "Acesso inativado pelo administrador.",
      );
    });
    r.json({ ok: true });
  });
  app.delete("/api/profiles/:id", async (q, r) => {
    adminOnly(r.locals.user);
    const uid = id.parse(q.params.id),
      b = z.object({ version, reason, confirm_email: z.email() }).parse(q.body);
    const done = await tx(
      r.locals.user.id,
      async (d) => {
        const old = await target(d, uid, r.locals.user.id, b.version);
        if (b.confirm_email.trim().toLowerCase() !== old.email.toLowerCase())
          throw new HttpError(
            422,
            "Digite o e-mail do usuário exatamente para confirmar a exclusão.",
          );
        if (old.auth_deleted_at) return true;
        await protectAdmin(d, old, old.role, false);
        await reassignReadings(d, uid, r.locals.user.id);
        const updated = (
          await d.query(
            "update profiles set is_active=false,deleted_at=coalesce(deleted_at,now()),deleted_by=coalesce(deleted_by,$2),delete_reason=coalesce(delete_reason,$3),version=version+1,updated_at=now() where id=$1 returning *",
            [uid, r.locals.user.id, b.reason],
          )
        ).rows[0];
        await audit(
          d,
          r.locals.user.id,
          old,
          updated,
          old.deleted_at ? "RETRY_DELETE_ACCESS" : "DELETE_ACCESS",
          b.reason,
        );
        return false;
      },
      b.reason,
    );
    const deleted = done || (await completeDeletion(uid, r.locals.user.id));
    r.status(deleted ? 200 : 202).json({
      ok: true,
      deleted,
      pending: !deleted,
      message: deleted
        ? "Acesso excluído. O histórico das fichas foi preservado."
        : "Acesso bloqueado e retirado da equipe. A autenticação ainda não confirmou a exclusão; use Concluir exclusão para tentar novamente.",
    });
  });
}
