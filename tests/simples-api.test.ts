import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { PGlite } from "@electric-sql/pglite";
import PDFDocument from "pdfkit";
import { das, icms, simples } from "./fixtures/simples.js";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
process.env.PDF_READER = "local";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const { claimJob, applyResult } = await import("../server/jobs.js");
const { extract } = await import("../server/extract.js");
async function pdf(text: string) {
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 24 }),
    chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (b) => chunks.push(b));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc
    .font("assets/fonts/DejaVuSans.ttf")
    .fontSize(7)
    .text(text, { width: 790 });
  doc.end();
  return result;
}
test(
  "Simples HTTP/PostgreSQL: abertura sem IPI, upload, extração real, quatro valores, conferência conjunta, fechamento, migração e separação de regimes",
  { timeout: 60000 },
  async () => {
    const db = new PGlite();
    let server: any;
    const actor = "11111111-1111-4111-8111-111111111111";
    const storage = new Map<string, Buffer>();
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
        "012_reading_list_clear.sql",
        "013_carry_forward_origin.sql",
        "014_automatic_ficha.sql",
        "015_automatic_fill.sql",
      ])
        await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
      await db.query("insert into auth.users(id) values($1)", [actor]);
      await db.query(
        "insert into profiles(id,email,full_name,role) values($1,'fiscal@example.invalid','Fiscal Teste','administrador')",
        [actor],
      );
      const query = async (sql: string, params: any[] = []) => {
        const r = await db.query(sql, params);
        return { ...r, rowCount: r.rows.length || r.affectedRows };
      };
      (pool as any).query = query;
      (pool as any).connect = async () => ({ query, release() {} });
      (admin!.auth as any).getUser = async () => ({
        data: { user: { id: actor } },
        error: null,
      });
      (admin!.storage as any).from = () => ({
        upload: async (path: string, buffer: Buffer) => {
          storage.set(path, buffer);
          return { error: null };
        },
        remove: async (paths: string[]) => {
          paths.forEach((p) => storage.delete(p));
          return { error: null };
        },
      });
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((r) => server.on("listening", r));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      async function request(
        route: string,
        method = "GET",
        body?: any,
        status = 200,
      ) {
        const r = await fetch(base + route, {
          method,
          headers: {
            Authorization: "Bearer test",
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
        assert.equal(r.status, status, route + ": " + JSON.stringify(data));
        return data;
      }
      const co = await tx(
        actor,
        async (d) =>
          (
            await d.query(
              "insert into companies(internal_code,legal_name,cnpj,default_tax_regime,ipi_review_required,has_ipi) values('812','AURORA (SILVEIRA & MARTINS)','11222333000181','simples_nacional',true,false) returning *",
            )
          ).rows[0],
      );
      const c = await request("/competencies", "POST", {
        company_id: co.id,
        year: 2026,
        month: 9,
      });
      const detail = () => request("/competencies/" + c.id);
      let x = await detail();
      assert.equal(x.competency.ipi_applicable, false);
      assert.deepEqual(x.documents.map((d: any) => d.document_type).sort(), [
        "das",
        "icms",
      ]);
      assert.equal(
        x.values.filter((v: any) => v.field_key !== "folga_caixa").length,
        5,
      );
      assert.equal(x.pending.length, 7);
      assert.ok(
        x.pending.every((p: string) => !/(IPI|CPP|COFINS|Folga)/i.test(p)),
      );
      async function upload(type: string, buffer: Buffer, status = 200) {
        const before = await detail();
        const form = new FormData();
        form.append(
          "file",
          new Blob([new Uint8Array(buffer)], { type: "application/pdf" }),
          type + ".pdf",
        );
        form.append("version", String(before.competency.version));
        if (type === "icms") form.append("activate_if_waived", "true");
        form.append(
          "document_version",
          before.documents.find((d: any) => d.document_type === type)
            ?.current_version_id || "",
        );
        return request(
          `/competencies/${c.id}/documents/${type}`,
          "POST",
          form,
          status,
        );
      }
      const dasPdf = await pdf(
          das().replace(
            "CNPJ: 11222333000181",
            "AURORA LIMA MARTINS LTDA ( 00812 ) Alterdata Tecnologia em Informática Ltda..",
          ),
        ),
        icmsPdf = await pdf(icms);
      await upload("cpp", dasPdf, 422);
      await upload("das", dasPdf);
      await upload("icms", icmsPdf);
      for (let n = 0; n < 2; n++) {
        const job = await claimJob(pool);
        assert.ok(job);
        const info: any = (
          await db.query(
            "select d.document_type,v.storage_path from competency_documents d join competency_document_versions v on v.id=d.current_version_id where d.id=$1",
            [job.document_id],
          )
        ).rows[0];
        const r = await extract(
          storage.get(info.storage_path)!,
          info.document_type,
          simples,
        );
        assert.equal(r.reader, "local-text-v4");
        await tx(actor, (d) => applyResult(d, job, r));
      }
      x = await detail();
      const vals = Object.fromEntries(
        x.values.map((v: any) => [v.field_key, v.confirmed_value]),
      );
      assert.equal(vals.vendas_mercadorias, "17392.00");
      assert.equal(vals.vendas_servicos, "8475.00");
      assert.equal(vals.imposto_das, "1097.47");
      const namedDAS = x.documents.find((d: any) => d.document_type === "das");
      assert.equal(namedDAS.raw_extracted_data.cnpj_present, false);
      assert.equal(
        namedDAS.raw_extracted_data.company_name,
        "AURORA LIMA MARTINS LTDA",
      );
      assert.equal(namedDAS.raw_extracted_data.company_code, "00812");
      assert.equal(
        namedDAS.raw_extracted_data.identity_validation.name_match_method,
        "codigo_e_nome",
      );
      assert.equal(
        namedDAS.raw_extracted_data.identity_validation.method,
        "nome",
      );
      assert.equal(
        namedDAS.raw_extracted_data.identity_validation.matched,
        true,
      );
      assert.equal(vals.compras, "21446.59");
      assert.equal(vals.despesas, null);
      assert.ok(x.pending.includes("Conferir Despesas"));
      assert.equal(x.pending.length, 7);
      await request(
        `/competencies/${c.id}/values`,
        "PUT",
        {
          version: x.competency.version,
          values: [{ key: "cpp", value: "10" }],
        },
        422,
      );
      await request(
        `/competencies/${c.id}/ipi`,
        "POST",
        {
          version: x.competency.version,
          applicable: true,
          reason: "teste indevido",
        },
        422,
      );
      await request(`/competencies/${c.id}/review-documents`, "POST", {
        version: x.competency.version,
        documents: x.documents.map((d: any) => ({
          id: d.id,
          document_version: d.current_version_id,
        })),
      });
      x = await detail();
      await request(`/competencies/${c.id}/values`, "PUT", {
        version: x.competency.version,
        values: x.values
          .filter((v: any) => v.field_key !== "folga_caixa")
          .map((v: any) => ({
            key: v.field_key,
            value: v.field_key === "despesas" ? "250.00" : v.confirmed_value,
          })),
      });
      x = await detail();
      assert.deepEqual(x.pending, []);
      // Reprocess a confirmed Simples DAS without silently overwriting it.
      await request(`/competencies/${c.id}/values`, "PUT", {
        version: x.competency.version,
        values: [{ key: "imposto_das", value: "1111.11" }],
      });
      await upload("das", dasPdf);
      const reprocess = await claimJob(pool);
      const freshReading = await extract(dasPdf, "das", simples);
      await tx(actor, (d) => applyResult(d, reprocess, freshReading));
      x = await detail();
      const protectedTax = x.values.find(
        (v: any) => v.field_key === "imposto_das",
      );
      assert.equal(protectedTax.confirmed_value, "1111.11");
      assert.equal(protectedTax.extracted_value, "1097.47");
      assert.equal(protectedTax.has_suggestion, true);
      const dasDocument = x.documents.find(
        (d: any) => d.document_type === "das",
      );
      await request(`/documents/${dasDocument.id}/suggestions`, "POST", {
        version: x.competency.version,
        keys: ["vendas_mercadorias", "vendas_servicos", "imposto_das"],
        action: "accept",
      });
      x = await detail();
      await request(`/competencies/${c.id}/review-documents`, "POST", {
        version: x.competency.version,
        documents: x.documents.map((d: any) => ({
          id: d.id,
          document_version: d.current_version_id,
        })),
      });
      x = await detail();
      await request(`/competencies/${c.id}/values`, "PUT", {
        version: x.competency.version,
        values: x.values
          .filter((v: any) => v.field_key !== "folga_caixa")
          .map((v: any) => ({
            key: v.field_key,
            value: v.field_key === "despesas" ? "250.00" : v.confirmed_value,
          })),
      });
      x = await detail();
      assert.deepEqual(x.pending, []);

      const report = await request(`/reports/${co.id}/2026`);
      assert.equal(report.months[0].tax_regime, simples);
      assert.equal(report.months[0].collaborator_name, "Fiscal Teste");
      assert.equal(Number(report.months[0].values.despesas), 250);
      const expense = x.values.find((v: any) => v.field_key === "despesas");
      assert.equal(expense.source_type, "manual");
      assert.equal(expense.extracted_value, null);
      assert.equal(expense.confirmed_value, "250.00");
      await request(`/competencies/${c.id}/transition`, "POST", {
        version: x.competency.version,
        action: "confirm",
      });
      x = await detail();
      await request(`/competencies/${c.id}/transition`, "POST", {
        version: x.competency.version,
        action: "close",
      });
      x = await detail();
      assert.equal(x.competency.status, "fechada");
      await request(
        `/competencies/${c.id}/values`,
        "PUT",
        {
          version: x.competency.version,
          values: [{ key: "compras", value: "0" }],
        },
        409,
      );
      // Legacy Simples: explicit preparation preserves all former records and confirmed values.
      const legacy = await tx(actor, async (d) => {
        const old = (
          await d.query(
            "insert into competencies(company_id,year,month,tax_regime,ipi_applicable) values($1,2026,8,'simples_nacional',false) returning *",
            [co.id],
          )
        ).rows[0];
        for (const type of ["icms", "ipi", "pis_cofins", "cpp"])
          await d.query(
            "insert into competency_documents(competency_id,document_type) values($1,$2)",
            [old.id, type],
          );
        await d.query(
          "insert into competency_field_values(competency_id,field_key,source_type,confirmed_value,confirmed_by,confirmed_at) values($1,'vendas_mercadorias','manual',1234,$2,now())",
          [old.id, actor],
        );
        const oldCpp = (
          await d.query(
            "select id from competency_documents where competency_id=$1 and document_type='cpp'",
            [old.id],
          )
        ).rows[0];
        const oldPdf = (
          await d.query(
            "insert into competency_document_versions(competency_document_id,version_number,original_filename,storage_path,file_size,file_hash,uploaded_by) values($1,1,'historico.pdf',$2,10,'test',$3) returning id",
            [oldCpp.id, oldCpp.id + "/old.pdf", actor],
          )
        ).rows[0];
        await d.query(
          "update competency_documents set current_version_id=$2,status='processando' where id=$1",
          [oldCpp.id, oldPdf.id],
        );
        await d.query(
          "insert into document_jobs(document_id,document_version_id,competency_id,requested_by) values($1,$2,$3,$4)",
          [oldCpp.id, oldPdf.id, old.id, actor],
        );
        return old;
      });
      let old = await request(`/competencies/${legacy.id}`);
      assert.equal(old.needs_simples_setup, true);
      await request(`/competencies/${legacy.id}/prepare-simples`, "POST", {
        version: old.competency.version,
      });
      old = await request(`/competencies/${legacy.id}`);
      assert.equal(old.needs_simples_setup, false);
      assert.equal(old.documents.length, 2);
      assert.equal(
        old.values.find((v: any) => v.field_key === "vendas_mercadorias")
          .confirmed_value,
        "1234.00",
      );
      assert.equal(
        (
          await db.query(
            "select * from competency_documents where competency_id=$1",
            [legacy.id],
          )
        ).rows.length,
        5,
      );
      assert.equal(
        (
          await db.query(
            "select status from document_jobs where competency_id=$1",
            [legacy.id],
          )
        ).rows[0].status,
        "cancelled",
      );
      const oldVersion = old.competency.version;
      await request(`/competencies/${legacy.id}/prepare-simples`, "POST", {
        version: oldVersion,
      });
      assert.equal(
        (await request(`/competencies/${legacy.id}`)).competency.version,
        oldVersion,
      );
      // Real name-only validation is reapplied in batch/individual review and
      // suggestion resolution, including branches sharing the same legal name.
      await tx(actor, (d) =>
        d.query(
          "update companies set legal_name='Teste Simples',internal_code='SN' where id=$1",
          [co.id],
        ),
      );
      const named = await request("/competencies", "POST", {
        company_id: co.id,
        year: 2026,
        month: 11,
      });
      async function submitNamed(type: string, text: string) {
        let state = await request(`/competencies/${named.id}`);
        const buffer = await pdf(
          text.replace("01/09/2026 a 30/09/2026", "01/11/2026 a 30/11/2026"),
        );
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(buffer)]), type + ".pdf");
        form.append("version", String(state.competency.version));
        form.append(
          "document_version",
          state.documents.find((d: any) => d.document_type === type)
            ?.current_version_id || "",
        );
        await request(
          `/competencies/${named.id}/documents/${type}`,
          "POST",
          form,
        );
        const job = await claimJob(pool);
        assert.ok(job);
        const reading = await extract(buffer, type, simples);
        await tx(actor, (d) => applyResult(d, job, reading));
      }
      const batch = (state: any) => ({
        version: state.competency.version,
        documents: state.documents.map((d: any) => ({
          id: d.id,
          document_version: d.current_version_id,
        })),
      });
      await submitNamed("icms", icms);
      await submitNamed(
        "das",
        das().replace("CNPJ: 11222333000181", "Empresa: OUTRA EMPRESA LTDA"),
      );
      let check = await request(`/competencies/${named.id}`);
      assert.equal(
        check.documents.find((d: any) => d.document_type === "das").status,
        "divergencia",
      );
      assert.equal(
        check.values.find((v: any) => v.field_key === "imposto_das")
          .confirmed_value,
        null,
      );
      await request(
        `/competencies/${named.id}/review-documents`,
        "POST",
        batch(check),
        422,
      );
      assert.ok(
        !(await request(`/competencies/${named.id}`)).documents.some(
          (d: any) => d.status === "conferido",
        ),
      );
      await submitNamed(
        "das",
        das().replace("CNPJ: 11222333000181", "Empresa: Teste Simples"),
      );
      check = await request(`/competencies/${named.id}`);
      assert.equal(
        check.values.find((v: any) => v.field_key === "imposto_das")
          .confirmed_value,
        "1097.47",
      );
      await tx(actor, (d) =>
        d.query(
          "insert into companies(internal_code,legal_name,cnpj,default_tax_regime) values('SN2','TESTE SIMPLES','90001001000143','simples_nacional')",
        ),
      );
      await request(
        `/competencies/${named.id}/review-documents`,
        "POST",
        batch(check),
        422,
      );
      await submitNamed(
        "das",
        das().replace(
          "CNPJ: 11222333000181",
          "Empresa: Teste Simples\nCódigo: SN",
        ),
      );
      check = await request(`/competencies/${named.id}`);
      const coded = check.documents.find((d: any) => d.document_type === "das");
      assert.equal(coded.raw_extracted_data.company_code, "SN");
      assert.equal(coded.raw_extracted_data.identity_validation.matched, true);
      await request(
        `/competencies/${named.id}/review-documents`,
        "POST",
        batch(check),
      );
      check = await request(`/competencies/${named.id}`);
      await request(`/documents/${coded.id}/review`, "POST", {
        version: check.competency.version,
        reason: "ok!",
      });
      // A later change to company regime does not change an existing competency.
      await tx(actor, (d) =>
        d.query(
          "update companies set default_tax_regime='lucro_presumido',ipi_review_required=false,has_ipi=false where id=$1",
          [co.id],
        ),
      );
      assert.equal((await detail()).documents.length, 2);
      const regular = await request("/competencies", "POST", {
        company_id: co.id,
        year: 2026,
        month: 10,
      });
      const reg = await request(`/competencies/${regular.id}`);
      assert.equal(reg.documents.length, 4);
      assert.equal(reg.competency.tax_regime, "lucro_presumido");
      const f = new FormData();
      f.append("file", new Blob([new Uint8Array(dasPdf)]), "das.pdf");
      f.append("version", String(reg.competency.version));
      f.append("document_version", "");
      await request(
        `/competencies/${regular.id}/documents/das`,
        "POST",
        f,
        422,
      );
      await request(
        `/competencies/${regular.id}/values`,
        "PUT",
        {
          version: reg.competency.version,
          values: [{ key: "imposto_das", value: "10" }],
        },
        422,
      );
    } finally {
      if (server)
        await new Promise<void>((r, j) =>
          server.close((e: any) => (e ? j(e) : r())),
        );
      await db.close();
    }
  },
);
