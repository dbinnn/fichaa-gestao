import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  previewBatch,
  uploadBatch,
  applyRobotStatus,
} from "../src/robot/import.js";
import { ExampleFolders } from "./fixtures/robot-folders.js";
import { readingState } from "../src/review-flow.js";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const { claimJob, applyResult } = await import("../server/jobs.js");
const actor = "11111111-1111-4111-8111-111111111111";
test(
  "API: leitura vazia não anuncia valores extraídos, repetição relê o anexo, DAS manual dispensa ICMS vazio e upload de ICMS reativa",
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
      await db.query("insert into auth.users(id) values($1)", [actor]);
      await db.query(
        "insert into profiles(id,email,full_name,role) values($1,'teste@example.invalid','Pessoa fictícia','administrador')",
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
      let uploads = 0;
      (admin!.storage as any).from = () => ({
        upload: async () => {
          uploads++;
          return { error: null };
        },
        remove: async () => ({ error: null }),
      });
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((r) => server.on("listening", r));
      const api = async (route: string, options: RequestInit = {}) => {
        const r = await fetch(
          "http://127.0.0.1:" + server.address().port + "/api" + route,
          {
            ...options,
            headers: {
              Authorization: "Bearer test",
              ...(options.body instanceof FormData
                ? {}
                : { "Content-Type": "application/json" }),
            },
          },
        );
        const data = await r.json();
        assert.equal(r.status, 200, route + ": " + JSON.stringify(data));
        return data;
      };
      const post = (route: string, body: any) =>
        api(route, { method: "POST", body: JSON.stringify(body) });
      const co = await post("/companies", {
        internal_code: "901",
        legal_name: "EMPRESA FICTICIA",
        cnpj: "11222333000181",
        default_tax_regime: "simples_nacional",
        has_ipi: false,
        responsible_user_id: null,
        supervisor_user_id: null,
        margin_reference: null,
        tax_load_reference: null,
        is_active: true,
      });
      const c = await post("/competencies", {
        company_id: co.id,
        year: 2026,
        month: 9,
      });
      const detail = () => api("/competencies/" + c.id);
      const upload = async (type: string, name: string) => {
        const d = await detail();
        const form = new FormData();
        form.append("file", new Blob(["%PDF-ficticio"]), name);
        form.append(
          "document_version",
          d.documents.find((x: any) => x.document_type === type)
            .current_version_id || "",
        );
        form.append("version", String(d.competency.version));
        if (type === "icms") form.append("activate_if_waived", "true");
        return api(`/competencies/${c.id}/documents/${type}`, {
          method: "POST",
          body: form,
        });
      };
      const finish = async (type: string, fields: any[]) => {
        const job = await tx(actor, (d) => claimJob(d));
        assert.ok(job);
        await tx(actor, (d) =>
          applyResult(d, job, {
            cnpj: co.cnpj,
            year: 2026,
            month: 9,
            document_type: type,
            fields,
            cfops: [],
            cfop_table_complete: false,
            warnings: [],
            reader: "test",
          }),
        );
        return job;
      };
      await upload("das", "CONFERENCIA DAS.pdf");
      assert.equal(
        (await detail()).documents.find((d: any) => d.document_type === "icms")
          .status,
        "nao_se_aplica",
      );
      const empty = await finish(
        "das",
        ["vendas_mercadorias", "vendas_servicos", "imposto_das"].map((key) => ({
          key,
          value: null,
          evidence: "Não identificado",
          page: 1,
        })),
      );
      let current = await detail();
      assert.equal(
        current.documents.find((d: any) => d.document_type === "das")
          .extraction_quality.state,
        "empty",
      );
      assert.equal(readingState(current), "review");
      const oldJob = (await api("/jobs")).find((j: any) => j.id === empty.id);
      assert.match(oldJob.message, /Nenhum valor foi extraído/);
      assert.equal(oldJob.result.extraction_quality.extracted, 0);
      const path = "901 - EMPRESA FICTICIA/FISCAL/APURACAO/SETEMBRO/";
      const reader = new ExampleFolders().add(path + "CONFERENCIA DAS.pdf");
      const control = { stopped: false };
      const retry = await previewBatch(
        reader,
        [co],
        { year: 2026, month: 9 },
        api,
        control,
      );
      assert.equal(
        retry.plans[0].documents.find((d) => d.type === "das")?.reread,
        true,
      );
      await uploadBatch(retry, reader, api, control);
      assert.equal(uploads, 1, "releitura reutiliza o PDF já anexado");
      const values = [
        {
          key: "vendas_mercadorias",
          value: "100.00",
          page: 1,
          evidence: "Receita Líq.Mês 100,00",
        },
        {
          key: "vendas_servicos",
          value: "0.00",
          page: 1,
          evidence: "Sem serviços no relatório completo",
        },
        {
          key: "imposto_das",
          value: "6.00",
          page: 1,
          evidence: "Total do Imposto 6,00",
        },
      ];
      await finish("das", values);
      current = await detail();
      assert.equal(readingState(current), "ready");
      assert.equal(
        current.documents.find((d: any) => d.document_type === "das")
          .extraction_quality.state,
        "complete",
      );
      const status = (
        await post("/robot/status", { competency_ids: [c.id] })
      )[0];
      applyRobotStatus(retry.plans[0], status);
      assert.equal(
        retry.plans[0].summary,
        "Documentos processados. Falta a conferência manual.",
      );
      assert.equal(
        status.documents.find((d: any) => d.document_type === "das")
          .extraction_quality.extracted,
        3,
      );
      assert.equal(
        current.values.find((f: any) => f.field_key === "vendas_mercadorias")
          .confirmed_at,
        null,
      );
      await upload("icms", "ICMS.pdf");
      await finish("icms", [
        {
          key: "compras",
          value: "75.00",
          evidence: "Total de Entradas 75,00",
          page: 1,
        },
      ]);
      current = await detail();
      assert.equal(
        current.documents.find((d: any) => d.document_type === "icms").status,
        "aguardando_conferencia",
      );
      assert.equal(
        Number(
          current.values.find((v: any) => v.field_key === "compras")
            .confirmed_value,
        ),
        75,
      );
    } finally {
      if (server) await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  },
);
