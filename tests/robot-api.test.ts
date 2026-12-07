import { documentFields } from "../shared/domain.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  previewBatch,
  uploadBatch,
  applyRobotStatus,
  type RobotApi,
} from "../src/robot/import.js";
import { completeFolders, ExampleFolders } from "./fixtures/robot-folders.js";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const { claimJob, applyResult } = await import("../server/jobs.js");
const actor = "11111111-1111-4111-8111-111111111111";
test(
  "Robô integrado: cria/reutiliza competência, envia e lê sem conferir; repetição, concorrência, exclusão e limites são respeitados",
  { timeout: 60000 },
  async () => {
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
      "011_robot_status_index.sql",
      "012_reading_list_clear.sql",
      "013_carry_forward_origin.sql",
      "014_automatic_ficha.sql",
      "015_automatic_fill.sql",
    ])
      await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
    await db.query("insert into auth.users(id) values($1)", [actor]);
    await db.query(
      "insert into profiles(id,email,full_name,role) values($1,'admin@example.invalid','Administrador teste','administrador')",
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
    const storage = new Map<string, Buffer>();
    (admin!.storage as any).from = () => ({
      upload: async (path: string, bytes: Buffer) => {
        storage.set(path, bytes);
        return { error: null };
      },
      remove: async (paths: string[]) => {
        paths.forEach((p) => storage.delete(p));
        return { error: null };
      },
    });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.on("listening", r));
    const base = "http://127.0.0.1:" + (server.address() as any).port + "/api";
    const api: RobotApi = async (route, options = {}) => {
      const result = await fetch(base + route, {
        ...options,
        headers: {
          Authorization: "Bearer test",
          ...(options.body instanceof FormData
            ? {}
            : { "Content-Type": "application/json" }),
        },
      });
      const data = await result.json();
      if (!result.ok)
        throw Object.assign(Error(data.error), { status: result.status });
      return data;
    };
    const post = (route: string, body: unknown) =>
      api(route, { method: "POST", body: JSON.stringify(body) });
    const company = (code: string, cnpj: string, extra = {}) =>
      post("/companies", {
        internal_code: code,
        legal_name: "EMPRESA FICTICIA " + code,
        cnpj,
        default_tax_regime: "lucro_real",
        has_ipi: false,
        responsible_user_id: null,
        supervisor_user_id: null,
        margin_reference: null,
        tax_load_reference: null,
        is_active: true,
        ...extra,
      });
    const status = (ids: string[]) =>
      post("/robot/status", { competency_ids: ids });
    const count = async (table: string) =>
      Number(
        (await db.query<{ n: string }>(`select count(*) n from ${table}`))
          .rows[0].n,
      );
    try {
      const unauthorized = await fetch(base + "/robot/status", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ competency_ids: [actor] }),
      });
      assert.equal(unauthorized.status, 401);
      const co = await company("812", "90001001000143");
      const reader = completeFolders().add(
        "00812 - EMPRESA FICTICIA/DPTO PESSOAL/FOLHA/AGOSTO/RESUMO DA FOLHA.pdf",
      );
      const control = { stopped: false };
      const preview = await previewBatch(
        reader,
        [co],
        { year: 2026, month: 8 },
        api,
        control,
      );
      assert.equal(preview.plans[0].documents.length, 3);
      assert.equal(await count("competencies"), 0);
      assert.equal(reader.reads.length, 0);
      await uploadBatch(preview, reader, api, control);
      assert.equal(preview.plans[0].uploaded, 3);
      assert.equal(await count("competencies"), 1);
      assert.equal(await count("competency_document_versions"), 3);
      assert.equal(await count("document_jobs"), 3);
      assert.equal(storage.size, 3);
      assert.equal(
        reader.reads.some((path) => path.endsWith("RESUMO DA FOLHA.pdf")),
        false,
      );
      assert.equal(
        reader.reads.some((path) => path.endsWith("RESUMO GERAL.pdf")),
        true,
      );
      const competencyId = preview.plans[0].competencyId!;
      applyRobotStatus(preview.plans[0], (await status([competencyId]))[0]);
      assert.equal(preview.plans[0].reading, true);
      let job;
      while ((job = await tx(actor, (d) => claimJob(d)))) {
        const doc = (
          await db.query<any>(
            "select document_type from competency_documents where id=$1",
            [job.document_id],
          )
        ).rows[0];
        const key =
          doc.document_type === "icms"
            ? "compras"
            : doc.document_type === "cpp"
              ? "cpp"
              : "vendas_mercadorias";
        await tx(actor, (d) =>
          applyResult(d, job, {
            cnpj: co.cnpj,
            year: 2026,
            month: 8,
            document_type: doc.document_type,
            fields: documentFields(doc.document_type, "lucro_real").map(
              (field) => ({
                key: field,
                value: field === key ? "100.00" : "0.00",
                page: 1,
                evidence: "Valor fictício",
              }),
            ),
            cfops: [],
            cfop_table_complete: false,
            warnings: [],
            reader: "test",
          }),
        );
      }
      const result = (await status([competencyId]))[0];
      applyRobotStatus(preview.plans[0], result);
      assert.equal(
        preview.plans[0].summary,
        "Documentos processados. Falta a conferência manual.",
      );
      const detail = await api("/competencies/" + competencyId);
      assert.equal(detail.competency.status, "aguardando_conferencia");
      assert.equal(detail.competency.confirmed_at, null);
      for (const key of ["compras", "cpp", "vendas_mercadorias"]) {
        const value = detail.values.find((v: any) => v.field_key === key);
        assert.equal(Number(value.confirmed_value), 100);
        assert.equal(value.confirmed_at, null);
      }
      const repeated = await previewBatch(
        reader,
        [co],
        { year: 2026, month: 8 },
        api,
        control,
      );
      await uploadBatch(repeated, reader, api, control);
      assert.equal(await count("competency_document_versions"), 3);
      assert.equal(await count("document_jobs"), 3);
      assert.equal(reader.reads.length, 3);
      const duplicate = new FormData();
      duplicate.append("file", new Blob(["%PDF-other"]), "other.pdf");
      duplicate.append("document_version", "");
      duplicate.append("only_if_missing", "true");
      assert.equal(
        (
          await api(`/competencies/${competencyId}/documents/icms`, {
            method: "POST",
            body: duplicate,
          })
        ).skipped,
        true,
      );
      assert.equal(await count("competency_document_versions"), 3);
      assert.equal(storage.size, 3);
      const missingCo = await company("813", "01002003000127");
      const missing = await previewBatch(
        new ExampleFolders(),
        [missingCo],
        { year: 2026, month: 8 },
        api,
        control,
      );
      assert.equal(
        missing.plans[0].documents.every((d) => d.state === "missing"),
        true,
      );
      await uploadBatch(missing, new ExampleFolders(), api, control);
      assert.ok(missing.plans[0].competencyId);
      assert.equal(await count("competencies"), 2);
      applyRobotStatus(
        missing.plans[0],
        (await status([missing.plans[0].competencyId!]))[0],
      );
      assert.match(missing.plans[0].summary, /Revisão necessária/);
      await tx(actor, (d) =>
        d.query("update competencies set status='conferida' where id=$1", [
          missing.plans[0].competencyId,
        ]),
      );
      const confirmed = new FormData();
      confirmed.append("file", new Blob(["%PDF-new"]), "new.pdf");
      confirmed.append("only_if_missing", "true");
      confirmed.append("document_version", "");
      assert.equal(
        (
          await api(
            `/competencies/${missing.plans[0].competencyId}/documents/icms`,
            { method: "POST", body: confirmed },
          )
        ).skipped,
        true,
      );
      assert.equal(await count("competency_document_versions"), 3);
      const preserved = await previewBatch(
        new ExampleFolders(),
        [missingCo],
        { year: 2026, month: 8 },
        api,
        control,
      );
      assert.equal(preserved.plans[0].preserved, true);
      const ipiCo = await company("814", "90000003000118", {
        ipi_review_required: true,
      });
      const ipi = await previewBatch(
        reader,
        [ipiCo],
        { year: 2026, month: 8 },
        api,
        control,
      );
      assert.match(ipi.plans[0].problem, /Defina o IPI/);
      await uploadBatch(ipi, reader, api, control);
      assert.equal(await count("competencies"), 2);
      await assert.rejects(
        status(Array(101).fill(competencyId)),
        (e: any) => e.status === 422,
      );
      await assert.rejects(
        status(["not-a-uuid"]),
        (e: any) => e.status === 422,
      );
      await tx(
        actor,
        (d) =>
          d.query("update companies set deleted_at=now() where id=$1", [co.id]),
        "Exclusão de teste para consultar o lote",
      );
      assert.equal((await status([competencyId])).length, 0);
      const stopped = { stopped: true };
      const canceled = await previewBatch(
        reader,
        [ipiCo],
        { year: 2026, month: 9 },
        api,
        stopped,
      );
      assert.equal(canceled.plans.length, 0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  },
);
