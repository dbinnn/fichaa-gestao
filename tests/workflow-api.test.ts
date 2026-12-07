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
const adminId = "11111111-1111-4111-8111-111111111111",
  collabId = "22222222-2222-4222-8222-222222222222";
test("API completa: cadastro, upload/fila, sugestões, exclusão, restauração, permissões e relatórios", async () => {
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
      "010_trash_purge.sql",
      "012_reading_list_clear.sql",
      "013_carry_forward_origin.sql",
      "014_automatic_ficha.sql",
      "015_automatic_fill.sql",
    ])
      await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
    for (const [uid, role] of [
      [adminId, "administrador"],
      [collabId, "colaborador"],
    ]) {
      await db.query("insert into auth.users(id) values($1)", [uid]);
      await db.query(
        "insert into profiles(id,email,full_name,role) values($1,$2,$3,$4)",
        [uid, uid + "@example.invalid", role, role],
      );
    }
    const query = async (sql: string, params: any[] = []) => {
      const r = await db.query(sql, params);
      return { ...r, rowCount: r.rows.length || r.affectedRows };
    };
    (pool as any).query = query;
    (pool as any).connect = async () => ({ query, release() {} });
    (admin!.auth as any).getUser = async (token: string) => ({
      data: { user: { id: token === "collab" ? collabId : adminId } },
      error: null,
    });
    (admin!.storage as any).from = () => ({
      upload: async () => ({ error: null }),
      remove: async () => ({ error: null }),
      download: async () => ({ data: new Blob(["%PDF-test"]), error: null }),
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.on("listening", r));
    const base = "http://127.0.0.1:" + server.address().port + "/api";
    async function request(
      route: string,
      method = "GET",
      body?: any,
      token = "admin",
      expect = 200,
    ) {
      const headers: any = { Authorization: "Bearer " + token };
      if (body && !(body instanceof FormData))
        headers["Content-Type"] = "application/json";
      const res = await fetch(base + route, {
        method,
        headers,
        body:
          body instanceof FormData
            ? body
            : body
              ? JSON.stringify(body)
              : undefined,
      });
      const result = res.headers.get("content-type")?.includes("json")
        ? await res.json()
        : await res.arrayBuffer();
      assert.equal(res.status, expect, JSON.stringify(result));
      return result;
    }
    const company = await request("/companies", "POST", {
      internal_code: "TEST",
      legal_name: "Teste de integração",
      cnpj: "11222333000181",
      default_tax_regime: "lucro_presumido",
      has_ipi: false,
      responsible_user_id: adminId,
      supervisor_user_id: adminId,
      margin_reference: null,
      tax_load_reference: null,
      is_active: true,
    });
    const c = await request("/competencies", "POST", {
      company_id: company.id,
      year: 2026,
      month: 9,
    });
    const initial = await request("/competencies/" + c.id);
    const doc = initial.documents.find((d: any) => d.document_type === "cpp");
    const upload = new FormData();
    upload.set(
      "file",
      new Blob(["%PDF-test"], { type: "application/pdf" }),
      "teste.pdf",
    );
    upload.set("version", c.version);
    await request("/competencies/" + c.id + "/documents/cpp", "POST", upload);
    let jobs = await request("/jobs");
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, "queued");
    let detail = await request("/competencies/" + c.id);
    await request(
      "/documents/" + doc.id + "/process",
      "POST",
      { version: detail.competency.version },
      "admin",
      202,
    );
    assert.equal((await request("/jobs")).length, 1, "fila não duplica");
    let job = await claimJob(pool);
    assert.ok(job);
    assert.equal(await claimJob(pool), undefined);
    const oldToken = job.claim_token;
    await db.query(
      "update document_jobs set locked_until=now()-interval '1 second' where id=$1",
      [job.id],
    );
    job = await claimJob(pool);
    assert.notEqual(job.claim_token, oldToken);
    assert.equal(job.attempts, 2, "retoma leitura interrompida");

    // A correction made while the PDF is being read must survive application.
    await request("/competencies/" + c.id + "/values", "PUT", {
      version: detail.competency.version,
      values: [
        { key: "cpp", value: "42.00", notes: "Correção durante leitura" },
      ],
    });
    const result = {
      cnpj: company.cnpj,
      year: 2026,
      month: 9,
      document_type: "cpp",
      cfop_table_complete: false,
      cfops: [],
      fields: [
        {
          key: "cpp",
          value: "13101.75",
          page: 2,
          evidence: "Empresa + terceiros",
        },
      ],
      warnings: [],
      reader: "test-local",
    };
    // Reproduce an automatic version increment between worker metadata read and apply.
    let automaticUpdate = false;
    await tx(adminId, async (d) => {
      const intercepted = {
        query: async (sql: any, params: any[]) => {
          const row = await d.query(sql, params);
          if (
            typeof sql === "string" &&
            sql.includes("select d.*,c.version") &&
            !automaticUpdate
          ) {
            automaticUpdate = true;
            await d.query(
              "update competencies set version=version+1 where id=$1",
              [c.id],
            );
          }
          return row;
        },
      };
      await applyResult(intercepted as any, job, structuredClone(result));
    });
    assert.equal(automaticUpdate, true);

    detail = await request("/competencies/" + c.id);
    let f = detail.values.find((f: any) => f.field_key === "cpp");
    assert.equal(f.confirmed_value, "42.00");
    assert.equal(f.extracted_value, "13101.75");
    assert.equal(f.has_suggestion, true);
    await request("/documents/" + doc.id + "/suggestions", "POST", {
      version: detail.competency.version,
      keys: ["cpp"],
      action: "keep",
    });
    detail = await request("/competencies/" + c.id);
    assert.equal(
      detail.values.find((f: any) => f.field_key === "cpp").has_suggestion,
      false,
    );
    await request(
      "/documents/" + doc.id + "/process",
      "POST",
      { version: detail.competency.version },
      "admin",
      202,
    );
    job = await claimJob(pool);
    await tx(adminId, (d) => applyResult(d, job, structuredClone(result)));
    detail = await request("/competencies/" + c.id);
    await request("/documents/" + doc.id + "/suggestions", "POST", {
      version: detail.competency.version,
      keys: ["cpp"],
      action: "accept",
    });
    detail = await request("/competencies/" + c.id);
    assert.equal(
      detail.values.find((f: any) => f.field_key === "cpp").confirmed_value,
      "13101.75",
    );

    await request(
      "/documents/" + doc.id + "/process",
      "POST",
      { version: detail.competency.version },
      "admin",
      202,
    );
    job = await claimJob(pool);
    await tx(adminId, (d) =>
      applyResult(d, job, { ...result, cnpj: "90001001000143" }),
    );
    detail = await request("/competencies/" + c.id);
    assert.equal(
      detail.documents.find((d: any) => d.id === doc.id).status,
      "divergencia",
    );
    assert.equal(
      detail.values.find((f: any) => f.field_key === "cpp").confirmed_value,
      "13101.75",
    );
    assert.match(
      detail.documents.find((d: any) => d.id === doc.id).raw_extracted_data
        .validation_issues[0],
      /CNPJ/,
    );
    await request(
      "/documents/" + doc.id + "/review",
      "POST",
      {
        version: detail.competency.version,
        reason: "Divergência validada manualmente",
      },
      "collab",
      403,
    );
    await request("/documents/" + doc.id + "/review", "POST", {
      version: detail.competency.version,
      reason: "Divergência validada manualmente",
    });
    detail = await request("/competencies/" + c.id);
    await request(
      "/companies/" + company.id,
      "DELETE",
      { version: company.version, reason: "Teste" },
      "collab",
      403,
    );
    await request(
      "/competencies/" + c.id,
      "DELETE",
      { version: detail.competency.version, reason: "Teste" },
      "collab",
      403,
    );
    const exported = await request("/companies-export");
    assert.ok(exported.byteLength > 1000);
    const excel = await request("/reports/" + company.id + "/2026/excel");
    assert.ok(excel.byteLength > 1000);
    const comparison = await request("/competencies/" + c.id + "/comparison");
    assert.equal(comparison.exists, false);
    await request("/competencies/" + c.id, "DELETE", {
      version: detail.competency.version,
      reason: "Lançamento de teste",
    });
    assert.equal((await request("/competencies?year=2026")).length, 0);
    await request("/competencies/" + c.id, "GET", undefined, "admin", 404);
    assert.equal(
      (await request("/reports/" + company.id + "/2026")).months.length,
      0,
    );
    let trash = await request("/trash");
    const dead = trash.competencies[0];
    const newC = await request("/competencies", "POST", {
      company_id: company.id,
      year: 2026,
      month: 9,
    });
    await request(
      "/trash/competencies/" + dead.id + "/restore",
      "POST",
      { version: dead.version, reason: "Teste conflito" },
      "admin",
      409,
    );
    await request("/competencies/" + newC.id, "DELETE", {
      version: newC.version,
      reason: "Excluir duplicado",
    });
    await request("/trash/competencies/" + dead.id + "/restore", "POST", {
      version: dead.version,
      reason: "Restaurar teste",
    });
    // Regression: deleted August is recreated, and three documents are uploaded with
    // the same screen version while background changes advance the competency version.
    const augustOld = await request("/competencies", "POST", {
      company_id: company.id,
      year: 2026,
      month: 8,
    });
    async function sendPdf(
      cid: string,
      type: string,
      screenVersion: number,
      expected: string | null,
      status = 200,
    ) {
      const form = new FormData();
      form.set(
        "file",
        new Blob(["%PDF-test"], { type: "application/pdf" }),
        "teste-" + type + ".pdf",
      );
      form.set("version", String(screenVersion));
      form.set("document_version", expected || "");
      return request(
        "/competencies/" + cid + "/documents/" + type,
        "POST",
        form,
        "admin",
        status,
      );
    }
    await sendPdf(augustOld.id, "icms", augustOld.version, null);
    const interrupted = await claimJob(pool);
    const oldAugustDetail = await request("/competencies/" + augustOld.id);
    await request("/competencies/" + augustOld.id, "DELETE", {
      version: oldAugustDetail.competency.version,
      reason: "Excluir agosto de teste",
    });
    const august = await request("/competencies", "POST", {
      company_id: company.id,
      year: 2026,
      month: 8,
    });
    assert.notEqual(august.id, augustOld.id);
    const emptyAugust = await request("/competencies/" + august.id);
    assert.ok(emptyAugust.documents.every((d: any) => !d.current_version_id));
    for (const type of ["icms", "pis_cofins", "cpp"])
      await sendPdf(august.id, type, august.version, null);
    // A late result from the deleted month cannot publish into the recreated month.
    await tx(adminId, (d) =>
      applyResult(d, interrupted, { ...result, month: 8 }),
    );
    for (const [type, key, value] of [
      ["icms", "icms", "100.00"],
      ["pis_cofins", "pis", "200.00"],
      ["cpp", "cpp", "300.00"],
    ]) {
      const reading = await claimJob(pool);
      assert.equal(reading.competency_id, august.id);
      await tx(adminId, (d) =>
        applyResult(d, reading, {
          ...result,
          month: 8,
          document_type: type,
          fields: [{ key, value, page: 1, evidence: "Documento de agosto" }],
        }),
      );
    }
    let aug = await request("/competencies/" + august.id);
    assert.ok(
      aug.documents
        .filter((d: any) => d.document_type !== "ipi")
        .every(
          (d: any) =>
            d.job.status === "done" && d.status === "aguardando_conferencia",
        ),
    );
    for (const [key, value] of [
      ["icms", "100.00"],
      ["pis", "200.00"],
      ["cpp", "300.00"],
    ])
      assert.equal(
        aug.values.find((f: any) => f.field_key === key).confirmed_value,
        value,
      );
    // User edits still reject a stale screen version.
    await request(
      "/competencies/" + august.id + "/values",
      "PUT",
      { version: august.version, values: [{ key: "cpp", value: "999.00" }] },
      "admin",
      409,
    );
    const augCpp = aug.documents.find((d: any) => d.document_type === "cpp");
    await request(
      "/documents/" + augCpp.id + "/process",
      "POST",
      { version: august.version, document_version: augCpp.current_version_id },
      "admin",
      202,
    );
    const wrongMonth = await claimJob(pool);
    await tx(adminId, (d) =>
      applyResult(d, wrongMonth, {
        ...result,
        month: 9,
        fields: [
          { key: "cpp", value: "999.00", page: 1, evidence: "Setembro" },
        ],
      }),
    );
    aug = await request("/competencies/" + august.id);
    assert.equal(
      aug.values.find((f: any) => f.field_key === "cpp").confirmed_value,
      "300.00",
    );
    assert.match(
      aug.documents.find((d: any) => d.id === augCpp.id).raw_extracted_data
        .validation_issues[0],
      /Competência/,
    );
    // Failure state leaves processing; retry clears the old error after success.
    const augIcms = aug.documents.find((d: any) => d.document_type === "icms");
    await request(
      "/documents/" + augIcms.id + "/process",
      "POST",
      { document_version: augIcms.current_version_id },
      "admin",
      202,
    );
    const failed = await claimJob(pool);
    await tx(adminId, (d) => failJob(d, failed, "PDF de teste protegido"));
    aug = await request("/competencies/" + august.id);
    assert.equal(
      aug.documents.find((d: any) => d.id === augIcms.id).status,
      "enviado",
    );
    assert.equal(
      aug.documents.find((d: any) => d.id === augIcms.id).job.status,
      "error",
    );
    await request("/jobs/" + failed.id + "/retry", "POST", {}, "admin", 202);
    const retried = await claimJob(pool);
    await tx(adminId, (d) =>
      applyResult(d, retried, {
        ...result,
        month: 8,
        document_type: "icms",
        fields: [{ key: "icms", value: "100.00", page: 1, evidence: "Agosto" }],
      }),
    );
    aug = await request("/competencies/" + august.id);
    assert.equal(
      aug.documents.find((d: any) => d.id === augIcms.id).processing_error,
      null,
    );
    // Replacing a PDF cancels its worker; an old tab cannot replace the newer file.
    await request(
      "/documents/" + augIcms.id + "/process",
      "POST",
      { document_version: augIcms.current_version_id },
      "admin",
      202,
    );
    const replacedReading = await claimJob(pool);
    await sendPdf(
      august.id,
      "icms",
      august.version,
      augIcms.current_version_id,
    );
    await sendPdf(
      august.id,
      "icms",
      august.version,
      augIcms.current_version_id,
      409,
    );
    await tx(adminId, (d) =>
      applyResult(d, replacedReading, {
        ...result,
        month: 8,
        document_type: "icms",
        fields: [
          { key: "icms", value: "999.00", page: 1, evidence: "Arquivo antigo" },
        ],
      }),
    );
    const newReading = await claimJob(pool);
    await tx(adminId, (d) =>
      applyResult(d, newReading, {
        ...result,
        month: 8,
        document_type: "icms",
        fields: [
          { key: "icms", value: "150.00", page: 1, evidence: "Arquivo novo" },
        ],
      }),
    );
    aug = await request("/competencies/" + august.id);
    assert.equal(
      aug.values.find((f: any) => f.field_key === "icms").confirmed_value,
      "150.00",
    );
    assert.ok(
      (await request("/jobs")).every(
        (j: any) => j.competency_id !== augustOld.id,
      ),
    );

    // IPI switched off while its PDF is being read remains not applicable.
    aug = await request("/competencies/" + august.id);
    await request("/competencies/" + august.id + "/ipi", "POST", {
      version: aug.competency.version,
      applicable: true,
      reason: "Teste de leitura IPI",
    });
    await sendPdf(august.id, "ipi", august.version, null);
    const pendingIpi = await claimJob(pool);
    aug = await request("/competencies/" + august.id);
    await request("/competencies/" + august.id + "/ipi", "POST", {
      version: aug.competency.version,
      applicable: false,
      reason: "IPI não aplicável neste teste",
    });
    await tx(adminId, (d) =>
      applyResult(d, pendingIpi, {
        ...result,
        month: 8,
        document_type: "ipi",
        fields: [
          { key: "ipi", value: "500.00", page: 1, evidence: "IPI anterior" },
        ],
      }),
    );
    aug = await request("/competencies/" + august.id);
    assert.equal(
      aug.documents.find((d: any) => d.document_type === "ipi").status,
      "nao_se_aplica",
    );
    assert.equal(
      aug.values.find((f: any) => f.field_key === "ipi").confirmed_value,
      "0.00",
    );

    // Closed periods block company deletion; SQL guard independently protects period deletion.
    await db.query("select set_config('app.actor',$1,false)", [adminId]);
    await db.query("update competencies set status='fechada' where id=$1", [
      c.id,
    ]);
    await request(
      "/companies/" + company.id,
      "DELETE",
      { version: company.version, reason: "Teste fechada" },
      "admin",
      422,
    );
    await request(
      "/competencies/" + c.id,
      "DELETE",
      { version: dead.version + 1, reason: "Teste fechada" },
      "admin",
      409,
    );
    await db.query("select set_config('app.actor',$1,false)", [adminId]);
    await db.query(
      "update competencies set status='em_preenchimento',reopen_reason='Teste reabertura' where id=$1",
      [c.id],
    );
    await request("/companies/" + company.id, "DELETE", {
      version: company.version,
      reason: "Excluir empresa de teste",
    });
    assert.equal((await request("/companies")).length, 0);
    trash = await request("/trash");
    assert.equal(trash.companies.length, 1);
    await request("/trash/companies/" + company.id + "/restore", "POST", {
      version: trash.companies[0].version,
      reason: "Restaurar empresa",
    });
    assert.equal((await request("/companies"))[0].is_active, false);
    assert.equal(
      (await request("/competencies?year=2026")).length,
      0,
      "restaurar empresa não restaura todos os meses automaticamente",
    );
    await assert.rejects(db.query("delete from audit_logs"));
  } finally {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    await db.close();
  }
});
