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
const { claimJob, applyResult, failJob } = await import("../server/jobs.js");
const { cleanupTrashFiles } = await import("../server/storage-cleanup.js");
const { requiredTypes, pending } = await import("../shared/domain.js");
const aid = "11111111-1111-4111-8111-111111111111",
  cid = "22222222-2222-4222-8222-222222222222",
  sid = "33333333-3333-4333-8333-333333333333";
async function setup() {
  const db = new PGlite();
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
    "012_reading_list_clear.sql",
    "013_carry_forward_origin.sql",
    "014_automatic_ficha.sql",
    "015_automatic_fill.sql",
  ])
    await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
  for (const [id, role] of [
    [aid, "administrador"],
    [cid, "colaborador"],
    [sid, "supervisor"],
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
    data: {
      user: {
        id: token === "collab" ? cid : token === "supervisor" ? sid : aid,
      },
    },
    error: null,
  });
  const storage = new Map<string, Buffer>();
  (admin!.storage as any).from = () => ({
    upload: async (path: string, bytes: Buffer) => {
      storage.set(path, bytes);
      return { error: null };
    },
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  const base = "http://127.0.0.1:" + (server.address() as any).port + "/api";
  async function request(
    path: string,
    method = "GET",
    body?: any,
    status = 200,
    token = "admin",
  ) {
    const r = await fetch(base + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body instanceof FormData
          ? {}
          : { "Content-Type": "application/json" }),
      },
      body:
        body instanceof FormData
          ? body
          : body
            ? JSON.stringify(body)
            : undefined,
    });
    const data = await r.json();
    assert.equal(r.status, status, path + ": " + JSON.stringify(data));
    return data;
  }
  async function company(
    code = "TEST",
    cnpj = "11222333000181",
    regime = "simples_nacional",
  ) {
    return request("/companies", "POST", {
      internal_code: code,
      legal_name: "Empresa Teste " + code,
      cnpj,
      default_tax_regime: regime,
      has_ipi: false,
      responsible_user_id: null,
      supervisor_user_id: null,
      margin_reference: null,
      tax_load_reference: null,
      is_active: true,
    });
  }
  const month = (company: string, month: number) =>
    request("/competencies", "POST", {
      company_id: company,
      year: 2026,
      month,
    });
  const detail = (id: string) => request("/competencies/" + id);
  async function upload(id: string, type: string) {
    const state = await detail(id),
      doc = state.documents.find((d: any) => d.document_type === type);
    const form = new FormData();
    form.append("file", new Blob(["%PDF-test"]), "teste.pdf");
    form.append("version", String(state.competency.version));
    form.append("document_version", doc.current_version_id || "");
    await request(`/competencies/${id}/documents/${type}`, "POST", form);
    return (await detail(id)).documents.find(
      (d: any) => d.document_type === type,
    );
  }
  return {
    db,
    request,
    company,
    month,
    detail,
    upload,
    storage,
    async close() {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    },
  };
}

test(
  "ICMS opcional no Simples: dispensa PDF por mês, mantém Compras manual, cancela leitura, permite fechar e reativar",
  { timeout: 60000 },
  async () => {
    const h = await setup();
    try {
      const co = await h.company(),
        c = await h.month(co.id, 1);
      const icms = await h.upload(c.id, "icms"),
        late = await claimJob(pool);
      let state = await h.detail(c.id);
      const change = (
        applicable: boolean,
        token = "collab",
        status = 200,
        version = state.competency.version,
      ) =>
        h.request(
          `/competencies/${c.id}/icms-applicability`,
          "POST",
          { version, applicable },
          status,
          token,
        );
      await change(false);
      const waived = await h.detail(c.id);
      assert.equal(
        waived.documents.find((d: any) => d.document_type === "icms").status,
        "nao_se_aplica",
      );
      assert.ok(!waived.pending.includes("Conferir documento icms"));
      assert.ok(waived.pending.includes("Conferir Compras"));
      assert.equal(
        waived.values.find((v: any) => v.field_key === "compras")
          .confirmed_value,
        null,
      );
      assert.equal(
        (
          await h.db.query<any>(
            "select status from document_jobs where id=$1",
            [late.id],
          )
        ).rows[0].status,
        "cancelled",
      );
      await tx(aid, (d) =>
        applyResult(d, late, {
          fields: [
            { key: "compras", value: "9999", evidence: "Leitura antiga" },
          ],
          cfops: [],
          warnings: [],
        }),
      );
      await tx(aid, (d) => failJob(d, late, "Erro antigo"));
      assert.equal(
        (await h.detail(c.id)).documents.find(
          (d: any) => d.document_type === "icms",
        ).status,
        "nao_se_aplica",
      );
      await change(true, "collab", 409); // old displayed version
      state = await h.detail(c.id);
      const sameVersion = state.competency.version;
      await change(false);
      assert.equal((await h.detail(c.id)).competency.version, sameVersion);
      await h.request(
        `/documents/${icms.id}/process`,
        "POST",
        { version: state.competency.version },
        422,
      );
      await h.request(
        `/documents/${icms.id}/review`,
        "POST",
        { version: state.competency.version, reason: "Conferido" },
        422,
      );
      await h.request(
        `/documents/${icms.id}/suggestions`,
        "POST",
        {
          version: state.competency.version,
          keys: ["compras"],
          action: "accept",
        },
        422,
      );
      const form = new FormData();
      form.append("file", new Blob(["%PDF-test"]), "icms.pdf");
      form.append("version", String(state.competency.version));
      form.append("document_version", icms.current_version_id);
      await h.request(
        `/competencies/${c.id}/documents/icms`,
        "POST",
        form,
        422,
      );
      const das = await h.upload(c.id, "das"),
        job = await claimJob(pool);
      await tx(aid, (d) =>
        applyResult(d, job, {
          cnpj: co.cnpj,
          year: 2026,
          month: 1,
          document_type: "das",
          fields: [
            {
              key: "vendas_mercadorias",
              value: "1000.00",
              evidence: "DAS",
              page: 1,
            },
            {
              key: "vendas_servicos",
              value: "0.00",
              evidence: "Sem serviços",
              page: 1,
            },
            { key: "imposto_das", value: "50.00", evidence: "Total", page: 1 },
          ],
          cfops: [],
          warnings: [],
        }),
      );
      state = await h.detail(c.id);
      await h.request(`/competencies/${c.id}/review-documents`, "POST", {
        version: state.competency.version,
        documents: [{ id: das.id, document_version: das.current_version_id }],
      });
      state = await h.detail(c.id);
      await h.request(`/competencies/${c.id}/values`, "PUT", {
        version: state.competency.version,
        values: [
          { key: "vendas_mercadorias", value: "1000.00" },
          { key: "vendas_servicos", value: "0.00" },
          { key: "imposto_das", value: "50.00" },
          { key: "compras", value: "0.00" },
          { key: "despesas", value: "0.00" },
        ],
      });
      state = await h.detail(c.id);
      assert.deepEqual(state.pending, []);
      await h.request(`/competencies/${c.id}/transition`, "POST", {
        version: state.competency.version,
        action: "confirm",
      });
      state = await h.detail(c.id);
      await h.request(`/competencies/${c.id}/transition`, "POST", {
        version: state.competency.version,
        action: "close",
      });
      state = await h.detail(c.id);
      await change(true, "admin", 409);
      await h.request(`/competencies/${c.id}/transition`, "POST", {
        version: state.competency.version,
        action: "reopen",
        reason: "Recebido relatório",
      });
      state = await h.detail(c.id);
      await change(true);
      state = await h.detail(c.id);
      assert.ok(state.pending.includes("Conferir documento icms"));
      assert.equal(
        state.values.find((v: any) => v.field_key === "compras")
          .confirmed_value,
        "0.00",
      );
      await h.request(
        `/documents/${icms.id}/process`,
        "POST",
        { version: state.competency.version },
        202,
      );
      assert.ok(await claimJob(pool));
      const regularCo = await h.company("REAL", "90001001000143", "lucro_real"),
        regular = await h.month(regularCo.id, 2);
      await h.request(
        `/competencies/${regular.id}/icms-applicability`,
        "POST",
        { version: regular.version, applicable: false },
        422,
      );
      assert.deepEqual(
        requiredTypes(false, "simples_nacional", [
          { document_type: "icms", status: "nao_se_aplica" },
        ]),
        ["das"],
      );
      assert.ok(
        pending(
          { tax_regime: "lucro_real", ipi_applicable: false },
          [{ document_type: "icms", status: "nao_se_aplica" }],
          [],
        ).includes("Conferir documento icms"),
      );
    } finally {
      await h.close();
    }
  },
);

test(
  "Esvaziar lixeira: confirmação, versão da lista, atomicidade, auditoria, arquivos com retry e preservação de registros ativos",
  { timeout: 60000 },
  async () => {
    const h = await setup();
    try {
      const co = await h.company(),
        deadCo = await h.company("DEAD", "90001001000143");
      const live = await h.month(co.id, 1),
        deadMonth = await h.month(co.id, 2),
        child1 = await h.month(deadCo.id, 3),
        child2 = await h.month(deadCo.id, 4);
      await h.upload(live.id, "das");
      await h.upload(deadMonth.id, "das");
      await h.upload(deadMonth.id, "das");
      await h.upload(child1.id, "das");
      await h.upload(child2.id, "das");
      const oldJob: any = (
        await h.db.query(
          "select * from document_jobs where competency_id=$1 order by created_at desc limit 1",
          [deadMonth.id],
        )
      ).rows[0];
      await tx(aid, async (d) => {
        await d.query(
          "update competency_field_values set confirmed_value=55,source_document_version_id=$2,source_type='das',confirmed_by=$3,confirmed_at=now() where competency_id=$1 and field_key='vendas_mercadorias'",
          [deadMonth.id, oldJob.document_version_id, aid],
        );
        await d.query(
          "insert into competency_cfop_values(competency_id,document_version_id,cfop,accounting_value,evidence) values($1,$2,'1101',55,'Teste de vínculos para purga')",
          [deadMonth.id, oldJob.document_version_id],
        );
      });
      const livePath = (
        await h.db.query<any>(
          "select v.storage_path from competency_document_versions v join competency_documents d on d.id=v.competency_document_id where d.competency_id=$1",
          [live.id],
        )
      ).rows[0].storage_path;
      const oldAudits = (
        await h.db.query<any>("select id from audit_logs")
      ).rows.map((r) => r.id);
      await assert.rejects(
        tx(aid, (d) =>
          d.query("delete from competencies where id=$1", [deadMonth.id]),
        ),
      );
      await assert.rejects(
        tx(
          aid,
          async (d) => {
            await d.query("select set_config('app.purge_trash','on',true)");
            await d.query(
              "delete from competency_field_values where competency_id=$1",
              [live.id],
            );
          },
          "Tentativa bloqueada de apagar lançamento ativo",
        ),
      );
      let month = await h.detail(deadMonth.id);
      await h.request(`/competencies/${deadMonth.id}`, "DELETE", {
        version: month.competency.version,
        reason: "Teste para remover",
      });
      await h.request(`/companies/${deadCo.id}`, "DELETE", {
        version: deadCo.version,
        reason: "Teste para remover",
      });
      const replacement = await h.company("DEAD", "90001001000143");
      let trash = await h.request("/trash");
      assert.equal(trash.companies.length, 1);
      assert.equal(trash.competencies.length, 3);
      await h.request(
        "/trash/empty",
        "POST",
        { snapshot: trash.snapshot, confirmation: "apagar" },
        422,
      );
      await h.request(
        "/trash/empty",
        "POST",
        { snapshot: trash.snapshot, confirmation: "ESVAZIAR" },
        403,
        "collab",
      );
      await h.request(
        "/trash/empty",
        "POST",
        { snapshot: trash.snapshot, confirmation: "ESVAZIAR" },
        403,
        "supervisor",
      );
      const row = trash.competencies.find((c: any) => c.id === deadMonth.id);
      await h.request(`/trash/competencies/${row.id}/restore`, "POST", {
        version: row.version,
        reason: "Teste de concorrência",
      });
      await h.request(
        "/trash/empty",
        "POST",
        { snapshot: trash.snapshot, confirmation: "ESVAZIAR" },
        409,
      );
      month = await h.detail(deadMonth.id);
      await h.request(`/competencies/${deadMonth.id}`, "DELETE", {
        version: month.competency.version,
        reason: "Remover novamente",
      });
      trash = await h.request("/trash");
      const originalConnect = pool.connect;
      (pool as any).connect = async () => {
        const c: any = await originalConnect.call(pool);
        return {
          ...c,
          query: async (sql: string, params: any[] = []) => {
            if (sql.startsWith("delete from competency_document_versions"))
              throw Error("rollback_test");
            return c.query(sql, params);
          },
        };
      };
      try {
        await h.request(
          "/trash/empty",
          "POST",
          { snapshot: trash.snapshot, confirmation: "ESVAZIAR" },
          500,
        );
      } finally {
        (pool as any).connect = originalConnect;
      }
      assert.equal((await h.request("/trash")).competencies.length, 3);
      assert.equal(
        (await h.db.query<any>("select * from storage_cleanup_jobs")).rows
          .length,
        0,
      );
      const result = await h.request("/trash/empty", "POST", {
        snapshot: trash.snapshot,
        confirmation: "ESVAZIAR",
      });
      assert.deepEqual(result.deleted, {
        companies: 1,
        competencies: 3,
        files: 4,
      });
      trash = await h.request("/trash");
      assert.equal(trash.companies.length, 0);
      assert.equal(trash.competencies.length, 0);
      assert.equal(trash.pending_files, 4);
      const retained = await h.request("/companies");
      assert.equal(retained.length, 2);
      assert.ok(retained.some((c: any) => c.id === replacement.id));
      assert.equal((await h.detail(live.id)).competency.id, live.id);
      await h.request(`/competencies/${deadMonth.id}`, "GET", undefined, 404);
      await tx(aid, (d) =>
        applyResult(d, oldJob, { fields: [], cfops: [], warnings: [] }),
      );
      await tx(aid, (d) => failJob(d, oldJob, "Resultado antigo após purga"));
      assert.equal(
        (
          await h.db.query(
            "select * from competency_cfop_values where competency_id=$1",
            [deadMonth.id],
          )
        ).rows.length,
        0,
      );
      for (const table of [
        "competencies",
        "competency_documents",
        "competency_field_values",
        "competency_document_versions",
        "document_jobs",
      ])
        assert.ok(
          (await h.db.query<any>(`select * from ${table}`)).rows.length > 0,
        ); // active data retained
      assert.equal(
        (
          await h.db.query<any>(
            "select count(*)::int n from audit_logs where id=any($1::uuid[])",
            [oldAudits],
          )
        ).rows[0].n,
        oldAudits.length,
      );
      assert.ok(
        (
          await h.db.query<any>(
            "select * from audit_logs where competency_id=$1 and action='DELETE'",
            [deadMonth.id],
          )
        ).rows.length,
      );
      await assert.rejects(h.db.query("delete from audit_logs"));
      await assert.rejects(
        h.db.query("update audit_logs set reason='changed'"),
      );
      assert.equal(
        await cleanupTrashFiles(pool, async () => ({
          error: Error("offline"),
        })),
        0,
      );
      assert.equal((await h.request("/trash")).pending_files, 4);
      assert.equal(h.storage.size, 5);
      await h.db.query(
        "update storage_cleanup_jobs set retry_at=now()-interval '1 second'",
      );
      assert.equal(
        await cleanupTrashFiles(pool, async (paths) => {
          for (const p of paths) h.storage.delete(p);
          return { error: null };
        }),
        4,
      );
      assert.deepEqual([...h.storage.keys()], [livePath]);
      assert.equal((await h.request("/trash")).pending_files, 0);
      const empty = await h.request("/trash");
      assert.deepEqual(
        (
          await h.request("/trash/empty", "POST", {
            snapshot: empty.snapshot,
            confirmation: "ESVAZIAR",
          })
        ).deleted,
        { companies: 0, competencies: 0, files: 0 },
      );
      await h.db.exec("set role authenticated");
      try {
        await assert.rejects(h.db.query("select * from storage_cleanup_jobs"));
      } finally {
        await h.db.exec("reset role");
      }
    } finally {
      await h.close();
    }
  },
);
