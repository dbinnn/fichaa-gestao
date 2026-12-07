import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const first = "11111111-1111-4111-8111-111111111111",
  second = "22222222-2222-4222-8222-222222222222";
test(
  "Limpar leituras: lista pessoal, idempotência, encerradas removidas, fila/documentos/histórico preservados e RLS",
  { timeout: 60000 },
  async () => {
    const db = new PGlite();
    let server: any;
    try {
      await db.exec(
        "create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);create role anon;create role authenticated;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;",
      );
      for (const name of [
        "001_initial.sql",
        "004_workflow.sql",
        "005_company_import.sql",
        "006_cash_surplus.sql",
        "007_profile_lifecycle.sql",
        "008_das_document_type.sql",
        "009_simples_nacional.sql",
        "010_trash_purge.sql",
        "011_robot_status_index.sql",
        "012_reading_list_clear.sql",
        "013_carry_forward_origin.sql",
        "014_automatic_ficha.sql",
        "015_automatic_fill.sql",
      ])
        await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
      for (const [id, role] of [
        [first, "administrador"],
        [second, "colaborador"],
      ]) {
        await db.query("insert into auth.users(id) values($1)", [id]);
        await db.query(
          "insert into profiles(id,email,full_name,role) values($1,$2,'Pessoa fictícia',$3)",
          [id, id + "@example.invalid", role],
        );
      }
      const query = async (sql: string, params: any[] = []) => {
        const r = await db.query(sql, params);
        return { ...r, rowCount: r.rows.length || r.affectedRows };
      };
      (pool as any).query = query;
      (pool as any).connect = async () => ({ query, release() {} });
      (admin!.auth as any).getUser = async (token: string) => ({
        data: { user: { id: token === "second" ? second : first } },
        error: null,
      });
      const competency = await tx(first, async (d) => {
        const co = (
          await d.query(
            "insert into companies(internal_code,legal_name,cnpj,default_tax_regime) values('TEST','Empresa fictícia','11222333000181','lucro_real') returning id",
          )
        ).rows[0];
        return (
          await d.query(
            "insert into competencies(company_id,year,month,tax_regime,ipi_applicable) values($1,2026,8,'lucro_real',false) returning *",
            [co.id],
          )
        ).rows[0];
      });
      const jobs: { id: string; status: string }[] = [];
      await tx(first, async (d) => {
        for (const [index, type] of ["icms", "pis_cofins", "cpp"].entries()) {
          const doc = (
            await d.query(
              "insert into competency_documents(competency_id,document_type,status) values($1,$2,'aguardando_conferencia') returning id",
              [competency.id, type],
            )
          ).rows[0];
          const version = (
            await d.query(
              "insert into competency_document_versions(competency_document_id,version_number,original_filename,storage_path,file_size,file_hash,uploaded_by) values($1,1,'exemplo.pdf',$2,10,'test',$3) returning id",
              [doc.id, randomUUID() + ".pdf", first],
            )
          ).rows[0];
          await d.query(
            "update competency_documents set current_version_id=$2 where id=$1",
            [doc.id, version.id],
          );
          const statuses =
            index === 0
              ? ["done", "error", "cancelled"]
              : index === 1
                ? ["queued"]
                : ["running"];
          for (const status of statuses)
            jobs.push(
              (
                await d.query(
                  "insert into document_jobs(document_id,document_version_id,competency_id,requested_by,status) values($1,$2,$3,$4,$5) returning id,status",
                  [doc.id, version.id, competency.id, first, status],
                )
              ).rows[0],
            );
        }
      });
      const originalJobs = (
        await db.query("select * from document_jobs order by id")
      ).rows;
      const originalVersions = (
        await db.query("select * from competency_document_versions order by id")
      ).rows;
      const originalDocs = (
        await db.query("select * from competency_documents order by id")
      ).rows;
      const originalAudits = (
        await db.query("select * from audit_logs order by id")
      ).rows;
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((r) => server.on("listening", r));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      async function call(route: string, method = "GET", token = "first") {
        const r = await fetch(base + route, {
          method,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: method === "POST" ? "{}" : undefined,
        });
        const data = await r.json();
        assert.equal(r.status, 200, JSON.stringify(data));
        return data;
      }
      assert.equal((await call("/jobs")).length, 5);
      assert.equal((await call("/jobs/clear-completed", "POST")).cleared, 3);
      assert.deepEqual((await call("/jobs")).map((j: any) => j.status).sort(), [
        "queued",
        "running",
      ]);
      assert.equal((await call("/jobs/clear-completed", "POST")).cleared, 0);
      assert.equal((await call("/jobs", "GET", "second")).length, 5);
      assert.deepEqual(
        (await db.query("select * from document_jobs order by id")).rows,
        originalJobs,
      );
      assert.deepEqual(
        (
          await db.query(
            "select * from competency_document_versions order by id",
          )
        ).rows,
        originalVersions,
      );
      assert.deepEqual(
        (await db.query("select * from competency_documents order by id")).rows,
        originalDocs,
      );
      assert.deepEqual(
        (await db.query("select * from audit_logs order by id")).rows,
        originalAudits,
      );
      assert.equal(
        (await call("/competencies/" + competency.id)).versions.length,
        3,
      );
      const queued = jobs.find((j) => j.status === "queued")!;
      await db.query("update document_jobs set status='done' where id=$1", [
        queued.id,
      ]);
      assert.equal((await call("/jobs")).length, 2);
      assert.ok(
        (await call("/jobs")).some(
          (job: any) => job.id === queued.id && job.status === "done",
        ),
      );
      assert.equal((await call("/jobs/clear-completed", "POST")).cleared, 1);
      assert.equal((await call("/jobs?competency=" + competency.id)).length, 1);
      assert.equal(
        (await call("/jobs/clear-completed", "POST", "second")).cleared,
        4,
      );
      assert.equal(
        Number(
          (await db.query<any>("select count(*) n from document_jobs")).rows[0]
            .n,
        ),
        5,
      );
      await db.exec(
        `set role authenticated;select set_config('request.jwt.claim.sub','${second}',false);`,
      );
      assert.equal(
        (await db.query("select * from document_job_dismissals")).rows.length,
        4,
      );
      assert.equal(
        (
          await db.query(
            "select * from document_job_dismissals where user_id=$1",
            [first],
          )
        ).rows.length,
        0,
      );
      const running = jobs.find((j) => j.status === "running")!;
      await assert.rejects(
        db.query(
          "insert into document_job_dismissals(user_id,document_job_id) values($1,$2)",
          [second, running.id],
        ),
        /permission denied for table document_job_dismissals/,
      );
      await db.exec("reset role");
      const unauthorized = await fetch(base + "/jobs/clear-completed", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(unauthorized.status, 401);
    } finally {
      if (server) await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  },
);
