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
const aid = "11111111-1111-4111-8111-111111111111",
  cid = "22222222-2222-4222-8222-222222222222";
test(
  "Conferência conjunta HTTP/PostgreSQL: atomicidade, versões de PDFs, fila, identidade, IPI, permissões e fechamento",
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
        "013_carry_forward_origin.sql",
        "014_automatic_ficha.sql",
        "015_automatic_fill.sql",
      ])
        await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
      for (const [id, role] of [
        [aid, "administrador"],
        [cid, "colaborador"],
      ]) {
        await db.query("insert into auth.users(id) values($1)", [id]);
        await db.query(
          "insert into profiles(id,email,full_name,role) values($1,$2,$3,$4)",
          [id, id + "@example.invalid", role, role],
        );
      }
      const query = async (sql: string, params: any[] = []) => {
        const r = await db.query(sql, params);
        return { ...r, rowCount: r.rows.length || r.affectedRows };
      };
      (pool as any).query = query;
      (pool as any).connect = async () => ({ query, release() {} });
      (admin!.auth as any).getUser = async (token: string) => ({
        data: { user: { id: token === "collab" ? cid : aid } },
        error: null,
      });
      const company = await tx(
        aid,
        async (d) =>
          (
            await d.query(
              "insert into companies(internal_code,legal_name,cnpj,default_tax_regime) values('TEST','Teste','11222333000181','lucro_real') returning *",
            )
          ).rows[0],
      );
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.on("listening", resolve));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      async function request(
        route: string,
        method = "GET",
        body?: any,
        expected = 200,
        token = "admin",
      ) {
        const res = await fetch(base + route, {
          method,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        const r = await res.json();
        assert.equal(res.status, expected, route + ": " + JSON.stringify(r));
        return r;
      }
      async function make(month: number, missing = "") {
        const c = await request("/competencies", "POST", {
          company_id: company.id,
          year: 2026,
          month,
        });
        await tx(aid, async (d) => {
          const docs = (
            await d.query(
              "select * from competency_documents where competency_id=$1",
              [c.id],
            )
          ).rows;
          for (const doc of docs) {
            if (
              doc.document_type === missing ||
              (doc.document_type === "ipi" && !c.ipi_applicable)
            )
              continue;
            const raw = {
              cnpj: company.cnpj,
              year: c.year,
              month: c.month,
              document_type: doc.document_type,
            };
            const v = (
              await d.query(
                "insert into competency_document_versions(competency_document_id,version_number,original_filename,storage_path,file_size,file_hash,uploaded_by,raw_extracted_data) values($1,1,'teste.pdf',$2,10,'test',$3,$4) returning *",
                [doc.id, doc.id + "/1.pdf", aid, raw],
              )
            ).rows[0];
            await d.query(
              "update competency_documents set current_version_id=$2,status='aguardando_conferencia' where id=$1",
              [doc.id, v.id],
            );
          }
        });
        return c;
      }
      const detail = (c: any) => request("/competencies/" + c.id);
      const payload = (x: any) => ({
        version: x.competency.version,
        documents: x.documents
          .filter((d: any) => d.status !== "nao_se_aplica")
          .map((d: any) => ({
            id: d.id,
            document_version: d.current_version_id,
          })),
      });
      const post = (c: any, b: any, status = 200, token = "admin") =>
        request(
          "/competencies/" + c.id + "/review-documents",
          "POST",
          b,
          status,
          token,
        );
      const c = await make(1);
      let data = await detail(c);
      const original = payload(data);
      const icms = data.documents.find((d: any) => d.document_type === "icms"),
        cpp = data.documents.find((d: any) => d.document_type === "cpp");
      await post(
        c,
        { ...original, documents: original.documents.slice(1) },
        422,
      );
      await post(
        c,
        {
          ...original,
          documents: [
            original.documents[0],
            original.documents[0],
            original.documents[1],
          ],
        },
        422,
      );
      const job = (
        await db.query<any>(
          "insert into document_jobs(document_id,document_version_id,competency_id,requested_by) values($1,$2,$3,$4) returning *",
          [icms.id, icms.current_version_id, c.id, aid],
        )
      ).rows[0];
      await post(c, original, 409);
      assert.ok(
        (await detail(c)).documents
          .filter((d: any) => d.status !== "nao_se_aplica")
          .every((d: any) => d.status === "aguardando_conferencia"),
      );
      await db.query("update document_jobs set status='done' where id=$1", [
        job.id,
      ]);
      await tx(aid, (d) =>
        d.query(
          "update competency_document_versions set raw_extracted_data=$2 where id=$1",
          [
            cpp.current_version_id,
            { cnpj: company.cnpj, year: 2026, month: 2, document_type: "cpp" },
          ],
        ),
      );
      await post(c, original, 422);
      await tx(aid, (d) =>
        d.query(
          "update competency_document_versions set raw_extracted_data=$2 where id=$1",
          [
            cpp.current_version_id,
            {
              cnpj: company.cnpj,
              year: 2026,
              month: 1,
              document_type: "cpp",
              identity_issues: ["CNPJs conflitantes"],
            },
          ],
        ),
      );
      await post(c, original, 422);
      await tx(aid, (d) =>
        d.query(
          "update competency_document_versions set raw_extracted_data=$2 where id=$1",
          [
            cpp.current_version_id,
            { cnpj: company.cnpj, year: 2026, month: 1, document_type: "cpp" },
          ],
        ),
      );
      const foreign = await make(2),
        foreignData = await detail(foreign);
      await post(
        c,
        {
          ...original,
          documents: [
            payload(foreignData).documents[0],
            ...original.documents.slice(1),
          ],
        },
        409,
      );
      await post(
        c,
        {
          ...original,
          documents: original.documents.map((d: any, i: number) => ({
            ...d,
            document_version:
              i === 0
                ? "33333333-3333-4333-8333-333333333333"
                : d.document_version,
          })),
        },
        409,
      );
      const auditedBefore = (
        await db.query<any>(
          "select count(*)::int n from audit_logs where competency_id=$1",
          [c.id],
        )
      ).rows[0].n;
      const reviewed = await post(c, original, 200, "collab");
      assert.equal(reviewed.reviewed, 3);
      data = await detail(c);
      assert.equal(data.competency.version, original.version + 1);
      assert.ok(
        data.documents
          .filter((d: any) => d.document_type !== "ipi")
          .every(
            (d: any) =>
              d.status === "conferido" &&
              d.reviewed_by === cid &&
              d.reviewed_at,
          ),
      );
      assert.equal(
        data.documents.find((d: any) => d.document_type === "ipi").status,
        "nao_se_aplica",
      );
      assert.equal(
        (
          await db.query<any>(
            "select count(*)::int n from audit_logs where competency_id=$1",
            [c.id],
          )
        ).rows[0].n,
        auditedBefore + 4,
      );
      await post(c, original, 409);
      assert.equal((await post(c, payload(data))).reviewed, 0);
      assert.equal(
        (await detail(c)).competency.version,
        data.competency.version,
      );
      await tx(aid, (d) =>
        d.query("update competencies set status='fechada' where id=$1", [c.id]),
      );
      await post(c, payload(await detail(c)), 409);
      // No partial confirmation if a late database update fails.
      const failure = await make(3),
        failureData = await detail(failure);
      await db.exec(
        "create function reject_batch_cpp() returns trigger language plpgsql as $$begin if new.document_type='cpp' and new.status='conferido' then raise exception 'Falha de teste no último documento';end if;return new;end$$;create trigger reject_batch_cpp before update on competency_documents for each row execute function reject_batch_cpp();",
      );
      const audit = (
        await db.query<any>("select count(*)::int n from audit_logs")
      ).rows[0].n;
      await post(failure, payload(failureData), 500);
      assert.deepEqual(await detail(failure), failureData);
      assert.equal(
        (await db.query<any>("select count(*)::int n from audit_logs")).rows[0]
          .n,
        audit,
      );
      await db.exec(
        "drop trigger reject_batch_cpp on competency_documents;drop function reject_batch_cpp();",
      );
      const missing = await make(4, "cpp"),
        missingData = await detail(missing);
      // A missing PDF has no version UUID, so the malformed request itself is rejected.
      await post(missing, payload(missingData), 422);
      await tx(aid, (d) =>
        d.query("update companies set has_ipi=true where id=$1", [company.id]),
      );
      const withIpi = await make(5),
        four = payload(await detail(withIpi));
      assert.equal(four.documents.length, 4);
      await post(withIpi, { ...four, documents: four.documents.slice(1) }, 422);
      assert.equal((await post(withIpi, four)).reviewed, 4);
      const deleted = await make(6),
        deletedData = await detail(deleted);
      await request("/competencies/" + deleted.id, "DELETE", {
        version: deletedData.competency.version,
        reason: "Excluir lançamento de teste",
      });
      await post(deleted, payload(deletedData), 404);
    } finally {
      if (server)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
      await pool.end();
    }
  },
);
