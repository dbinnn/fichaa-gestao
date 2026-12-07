import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const { applyResult, failJob } = await import("../server/jobs.js");
const ids = [
  "11111111-1111-4111-8111-111111111111",
  "22222222-2222-4222-8222-222222222222",
  "33333333-3333-4333-8333-333333333333",
  "44444444-4444-4444-8444-444444444444",
  "55555555-5555-4555-8555-555555555555",
  "66666666-6666-4666-8666-666666666666",
];
test(
  "Equipe HTTP/PostgreSQL: inativação reversível, exclusão com histórico, Auth pendente/retry, RLS e proteção administrativa",
  { timeout: 60000 },
  async () => {
    const db = new PGlite();
    let server: any;
    try {
      await db.exec(
        "create schema auth;create table auth.users(id uuid primary key,email text unique,raw_user_meta_data jsonb,deleted_at timestamptz);create role anon;create role authenticated;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;",
      );
      for (const name of [
        "001_initial.sql",
        "004_workflow.sql",
        "005_company_import.sql",
        "006_cash_surplus.sql",
        "012_reading_list_clear.sql",
        "013_carry_forward_origin.sql",
      ])
        await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
      for (let i = 0; i < 5; i++) {
        const role = i < 2 ? "administrador" : "colaborador";
        await db.query("insert into auth.users(id,email) values($1,$2)", [
          ids[i],
          `user${i}@example.invalid`,
        ]);
        await db.query(
          "insert into profiles(id,email,full_name,role) values($1,$2,$3,$4)",
          [ids[i], `user${i}@example.invalid`, `Pessoa ${i}`, role],
        );
      }
      const query = async (sql: string, params: any[] = []) => {
        const r = await db.query(sql, params);
        return { ...r, rowCount: r.rows.length || r.affectedRows };
      };
      (pool as any).query = query;
      (pool as any).connect = async () => ({ query, release() {} });
      // Keep getUser accepting old tokens to prove the application blocks them itself.
      (admin!.auth as any).getUser = async (token: string) => ({
        data: { user: { id: ids[Number(token)] ?? ids[0] } },
        error: null,
      });
      const history = await tx(ids[2], async (d) => {
        const company = (
          await d.query(
            "insert into companies(internal_code,legal_name,cnpj,default_tax_regime,responsible_user_id) values('TEST','Teste','11222333000181','lucro_real',$1) returning *",
            [ids[2]],
          )
        ).rows[0];
        const c = (
          await d.query(
            "insert into competencies(company_id,year,month,tax_regime,ipi_applicable,responsible_user_id) values($1,2026,10,'lucro_real',false,$2) returning *",
            [company.id, ids[2]],
          )
        ).rows[0];
        const doc = (
          await d.query(
            "insert into competency_documents(competency_id,document_type) values($1,'icms') returning *",
            [c.id],
          )
        ).rows[0];
        await d.query(
          "insert into competency_document_versions(competency_document_id,version_number,original_filename,storage_path,file_size,file_hash,uploaded_by) values($1,1,'historico.pdf','hist/1.pdf',10,'test',$2)",
          [doc.id, ids[2]],
        );
        return { company, c };
      });
      const oldAudit = (
        await db.query(
          "select * from audit_logs where user_id=$1 order by id",
          [ids[2]],
        )
      ).rows;
      await db.exec(
        await readFile("supabase/migrations/007_profile_lifecycle.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/014_automatic_ficha.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/015_automatic_fill.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/003_auth_profiles.sql", "utf8"),
      );
      const authCalls: string[] = [],
        failing = new Set<string>();
      (admin!.auth.admin as any).deleteUser = async (
        uid: string,
        soft: boolean,
      ) => {
        assert.equal(soft, true, "Exclusão preserva as chaves do histórico");
        authCalls.push(uid);
        if (failing.has(uid))
          return { data: { user: null }, error: { code: "temporary_failure" } };
        await db.query(
          "update auth.users set deleted_at=now(),email=$2 where id=$1",
          [uid, `deleted-${uid}@example.invalid`],
        );
        return { data: { user: { id: uid } }, error: null };
      };
      (admin!.auth.admin as any).getUserById = async (uid: string) => ({
        data: {
          user: (await db.query("select * from auth.users where id=$1", [uid]))
            .rows[0],
        },
        error: null,
      });
      (admin!.auth.admin as any).createUser = async (body: any) => {
        const user = (
          await db.query(
            "insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3) returning *",
            [ids[5], body.email, body.user_metadata],
          )
        ).rows[0];
        return { data: { user }, error: null };
      };
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.on("listening", resolve));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      async function request(
        path: string,
        method = "GET",
        body?: any,
        expected = 200,
        actor = 0,
      ) {
        const res = await fetch(base + path, {
          method,
          headers: {
            Authorization: "Bearer " + actor,
            "Content-Type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        const r = await res.json();
        assert.equal(res.status, expected, path + ": " + JSON.stringify(r));
        return r;
      }
      const profile = async (i: number) =>
        (await db.query<any>("select * from profiles where id=$1", [ids[i]]))
          .rows[0];
      const deletion = async (i: number, overrides: any = {}) => ({
        version: (await profile(i)).version,
        reason: "Saída da equipe para teste",
        confirm_email: `user${i}@example.invalid`,
        ...overrides,
      });
      async function seedReading(requestedBy: string, month: number) {
        return tx(ids[0], async (d) => {
          const c = (
            await d.query(
              "insert into competencies(company_id,year,month,tax_regime,ipi_applicable,status) values($1,2026,$2,'lucro_real',false,'processando') returning *",
              [history.company.id, month],
            )
          ).rows[0];
          const doc = (
            await d.query(
              "insert into competency_documents(competency_id,document_type,status) values($1,'icms','processando') returning *",
              [c.id],
            )
          ).rows[0];
          const v = (
            await d.query(
              "insert into competency_document_versions(competency_document_id,version_number,original_filename,storage_path,file_size,file_hash,uploaded_by) values($1,1,'leitura.pdf',$2,10,'test',$3) returning *",
              [doc.id, `reading/${month}.pdf`, ids[0]],
            )
          ).rows[0];
          await d.query(
            "update competency_documents set current_version_id=$2 where id=$1",
            [doc.id, v.id],
          );
          await d.query(
            "insert into competency_field_values(competency_id,field_key,source_type) values($1,'icms','icms')",
            [c.id],
          );
          return (
            await d.query(
              "insert into document_jobs(document_id,document_version_id,competency_id,requested_by,status,claim_token,locked_until,field_snapshot) values($1,$2,$3,$4,'running',gen_random_uuid(),now()+interval '2 minutes',(select jsonb_object_agg(field_key,updated_at) from competency_field_values where competency_id=$3)) returning *",
              [doc.id, v.id, c.id, requestedBy],
            )
          ).rows[0];
        });
      }
      await request("/profiles/deleted", "GET", undefined, 403, 2);
      await request("/profiles/" + ids[3], "DELETE", await deletion(3), 403, 2);
      await request("/profiles/" + ids[0], "DELETE", await deletion(0), 422);
      await request(
        "/profiles/" + ids[0] + "/access",
        "PATCH",
        { active: false, version: 1 },
        422,
      );
      assert.equal(authCalls.length, 0);
      const impact = await request("/profiles/" + ids[2] + "/deletion-impact");
      assert.equal(impact.companies, 1);
      assert.equal(impact.competencies, 1);
      assert.equal(impact.documents, 1);
      assert.ok(impact.history > 0);
      const running = await seedReading(ids[2], 6);
      const unrelated = await seedReading(ids[4], 7);
      await request("/profiles/" + ids[2] + "/access", "PATCH", {
        active: false,
        version: 1,
      });
      await request("/me", "GET", undefined, 403, 2);
      const reading = async (job: any) =>
        (
          await db.query<any>("select * from document_jobs where id=$1", [
            job.id,
          ])
        ).rows[0];
      assert.equal((await reading(running)).requested_by, ids[0]);
      assert.equal((await reading(unrelated)).requested_by, ids[4]);
      // The worker still holds the original requester in memory. It must use the live lease.
      await tx(ids[2], (d) =>
        applyResult(d, running, {
          cnpj: history.company.cnpj,
          year: 2026,
          month: 6,
          document_type: "icms",
          cfops: [],
          warnings: [],
          fields: [
            {
              key: "icms",
              value: "25.00",
              page: 1,
              evidence: "Teste de leitura em andamento",
            },
          ],
        }),
      );
      assert.equal((await reading(running)).status, "done");
      assert.equal(
        (
          await db.query<any>(
            "select confirmed_value from competency_field_values where competency_id=$1",
            [running.competency_id],
          )
        ).rows[0].confirmed_value,
        "25.00",
      );
      const transfer = (
        await db.query<any>(
          "select * from audit_logs where entity_id=$1 and action='REASSIGN_READING'",
          [running.id],
        )
      ).rows[0];
      assert.equal(transfer.old_value.requested_by, ids[2]);
      assert.equal(transfer.new_value.requested_by, ids[0]);
      await request("/profiles/" + ids[2] + "/access", "PATCH", {
        active: true,
        version: (await profile(2)).version,
      });
      await request("/me", "GET", undefined, 200, 2);
      const interrupted = await seedReading(ids[2], 5);
      await request(
        "/profiles/" + ids[2],
        "DELETE",
        await deletion(2, { version: 1 }),
        409,
      );
      await request(
        "/profiles/" + ids[2],
        "DELETE",
        await deletion(2, { confirm_email: "outro@example.invalid" }),
        422,
      );
      const removed = await request(
        "/profiles/" + ids[2],
        "DELETE",
        await deletion(2),
      );
      assert.equal(removed.deleted, true);
      assert.equal((await reading(interrupted)).requested_by, ids[0]);
      await tx(ids[2], (d) =>
        failJob(d, interrupted, "Falha simulada após exclusão do acesso"),
      );
      assert.equal((await reading(interrupted)).status, "error");
      assert.equal(
        (
          await db.query<any>(
            "select status from competency_documents where id=$1",
            [interrupted.document_id],
          )
        ).rows[0].status,
        "enviado",
      );
      const archived = await profile(2);
      assert.equal(archived.is_active, false);
      assert.ok(archived.deleted_at && archived.auth_deleted_at);
      assert.equal(archived.deleted_by, ids[0]);
      await request("/me", "GET", undefined, 403, 2);
      assert.ok(
        !(await request("/profiles")).some((p: any) => p.id === ids[2]),
      );
      assert.ok(
        (await request("/profiles/deleted")).some(
          (p: any) => p.id === ids[2] && p.auth_deleted_at,
        ),
      );
      assert.equal(
        (
          await db.query<any>(
            "select responsible_user_id from competencies where id=$1",
            [history.c.id],
          )
        ).rows[0].responsible_user_id,
        ids[2],
      );
      assert.equal(
        (
          await db.query<any>(
            "select responsible_user_id from companies where id=$1",
            [history.company.id],
          )
        ).rows[0].responsible_user_id,
        ids[2],
      );
      assert.deepEqual(
        (
          await db.query(
            "select * from audit_logs where user_id=$1 order by id",
            [ids[2]],
          )
        ).rows,
        oldAudit,
      );
      const nextMonth = await request("/competencies", "POST", {
        company_id: history.company.id,
        year: 2026,
        month: 11,
      });
      assert.equal(
        nextMonth.responsible_user_id,
        null,
        "Competência nova não é atribuída a acesso excluído",
      );
      assert.equal(
        (
          await db.query<any>(
            "select count(*)::int n from competency_document_versions where uploaded_by=$1",
            [ids[2]],
          )
        ).rows[0].n,
        1,
      );
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
        ids[2],
      ]);
      assert.equal(
        (await db.query<any>("select active_fiscal_user() ok")).rows[0].ok,
        false,
      );
      await request(
        "/profiles/" + ids[2] + "/access",
        "PATCH",
        { active: true, version: archived.version },
        409,
      );
      await assert.rejects(
        db.query("update profiles set is_active=true where id=$1", [ids[2]]),
      );
      // A temporary Auth failure leaves an explicit pending state with access blocked.
      failing.add(ids[3]);
      const pending = await request(
        "/profiles/" + ids[3],
        "DELETE",
        await deletion(3),
        202,
      );
      assert.equal(pending.pending, true);
      assert.equal((await profile(3)).is_active, false);
      assert.equal((await profile(3)).auth_deleted_at, null);
      await request("/me", "GET", undefined, 403, 3);
      await request(
        "/profiles/" + ids[3],
        "PATCH",
        { role: "administrador", is_active: true },
        409,
      );
      failing.delete(ids[3]);
      assert.equal(
        (await request("/profiles/" + ids[3], "DELETE", await deletion(3)))
          .deleted,
        true,
      );
      assert.equal(authCalls.filter((uid) => uid === ids[3]).length, 2);
      // Excluded email can be registered as a new profile; historical identifiers remain distinct.
      await request("/profiles", "POST", {
        email: "user2@example.invalid",
        full_name: "Nova pessoa",
        role: "colaborador",
        password: "test-only-password-2026",
      });
      assert.equal((await profile(5)).email, "user2@example.invalid");
      assert.equal((await profile(5)).is_active, true);
      assert.equal((await profile(2)).email, "user2@example.invalid");
      assert.ok((await profile(2)).deleted_at);
      // One admin can revoke the other; a request with the old admin token then fails.
      await request("/profiles/" + ids[1] + "/access", "PATCH", {
        active: false,
        version: (await profile(1)).version,
      });
      await request(
        "/profiles/" + ids[0] + "/access",
        "PATCH",
        { active: false, version: (await profile(0)).version },
        403,
        1,
      );
      assert.equal((await profile(0)).is_active, true);
      assert.equal(
        (
          await db.query<any>(
            "select count(*)::int n from profiles where role='administrador' and is_active and deleted_at is null",
          )
        ).rows[0].n,
        1,
      );
    } finally {
      if (server)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
      await pool.end();
    }
  },
);
