import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { carryFields } from "../shared/carry-forward.js";
import { previewBatch, uploadBatch } from "../src/robot/import.js";
import { verifySavedValues, readingState } from "../src/review-flow.js";
import { ExampleFolders } from "./fixtures/robot-folders.js";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const { claimJob, applyResult } = await import("../server/jobs.js");
const actor = "11111111-1111-4111-8111-111111111111";
test(
  "Cópia e robô HTTP/PostgreSQL: zeros, isolamento, documentos atuais, DAS retificado, ICMS ausente/reencontrado e ficha persistida",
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
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((r) => server.on("listening", r));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      const api = async (route: string, options: RequestInit = {}) => {
        const r = await fetch(base + route, {
          ...options,
          headers: {
            Authorization: "Bearer test",
            ...(options.body instanceof FormData
              ? {}
              : { "Content-Type": "application/json" }),
          },
        });
        const data = await r.json();
        if (!r.ok) throw Object.assign(Error(data.error), { status: r.status });
        return data;
      };
      const post = (route: string, body: any) =>
        api(route, { method: "POST", body: JSON.stringify(body) });
      const company = (code: string, regime: string, cnpj: string) =>
        post("/companies", {
          internal_code: code,
          legal_name: "EMPRESA FICTICIA " + code,
          cnpj,
          default_tax_regime: regime,
          has_ipi: false,
          responsible_user_id: null,
          supervisor_user_id: null,
          margin_reference: null,
          tax_load_reference: null,
          is_active: true,
        });
      const create = (co: any, year: number, month: number) =>
        post("/competencies", { company_id: co.id, year, month });
      const detail = (c: any) => api("/competencies/" + c.id);
      const save = async (
        c: any,
        values: { key: string; value: string | null }[],
      ) => {
        const current = await detail(c);
        await api("/competencies/" + c.id + "/values", {
          method: "PUT",
          body: JSON.stringify({ version: current.competency.version, values }),
        });
        return verifySavedValues(api, c, values);
      };
      const upload = async (
        c: any,
        type: string,
        name: string,
        extra: Record<string, string> = {},
      ) => {
        const current = await detail(c);
        const form = new FormData();
        form.set("file", new Blob(["%PDF-ficticio"]), name);
        form.set("version", String(current.competency.version));
        for (const [key, value] of Object.entries(extra)) form.set(key, value);
        return api(`/competencies/${c.id}/documents/${type}`, {
          method: "POST",
          body: form,
        });
      };
      const finish = async (co: any, values: Record<string, string | null>) => {
        const job = await tx(actor, (d) => claimJob(d));
        assert.ok(job);
        const info = (
          await db.query<any>(
            "select d.document_type,c.year,c.month from competency_documents d join competencies c on c.id=d.competency_id where d.id=$1",
            [job.document_id],
          )
        ).rows[0];
        await tx(actor, (d) =>
          applyResult(d, job, {
            cnpj: co.cnpj,
            year: info.year,
            month: info.month,
            document_type: info.document_type,
            fields: Object.entries(values).map(([key, value]) => ({
              key,
              value,
              page: 1,
              evidence: "Valor fictício do mês atual",
            })),
            cfops: [],
            cfop_table_complete: false,
            warnings: [],
            reader: "test",
          }),
        );
        return job;
      };
      // Real and Presumido: the previous values are drafts, including exact zeros.
      for (const [i, regime] of ["lucro_real", "lucro_presumido"].entries()) {
        const co = await company(
          String(910 + i),
          regime,
          i ? "90000003000118" : "90001001000143",
        );
        const source = await create(co, 2026, 6);
        const keys = carryFields(regime, false);
        const previous = keys.map((key, index) => ({
          key,
          value: index === 0 ? "31.25" : "0.00",
        }));
        await save(source, previous);
        const target = await create(co, 2026, 7);
        let current = await detail(target);
        for (const f of previous) {
          const v = current.values.find((v: any) => v.field_key === f.key);
          assert.equal(Number(v.confirmed_value), Number(f.value));
          assert.equal(v.confirmed_at, null);
          assert.equal(v.is_manual_override, false);
          assert.equal(v.carry_forward.month, 6);
          assert.equal(v.carry_forward.competency_id, source.id);
        }
        assert.equal(
          current.values.find((v: any) => v.field_key === "compras")
            .confirmed_value,
          null,
        );
        assert.equal(
          current.values.find((v: any) => v.field_key === "cpp")
            .confirmed_value,
          null,
        );
        const unreviewed = await create(co, 2026, 8);
        assert.equal(
          (await detail(unreviewed)).values.find(
            (v: any) => v.field_key === "despesas",
          ).confirmed_value,
          null,
          "não propaga pré-preenchimento sem confirmação",
        );
        await upload(target, "pis_cofins", "APURACAO DE PIS E COFINS.pdf");
        await finish(co, {
          vendas_servicos: "85.00",
          credito_pis: "12.50",
          credito_cofins: null,
          irpj: "20.00",
          csll: "10.00",
        });
        current = await detail(target);
        assert.equal(
          Number(
            current.values.find((v: any) => v.field_key === "vendas_servicos")
              .confirmed_value,
          ),
          85,
        );
        assert.equal(
          current.values.find((v: any) => v.field_key === "vendas_servicos")
            .carry_forward,
          null,
        );
        assert.equal(
          Number(
            current.values.find((v: any) => v.field_key === "credito_pis")
              .confirmed_value,
          ),
          12.5,
        );
        assert.equal(
          Number(
            current.values.find((v: any) => v.field_key === "credito_cofins")
              .confirmed_value,
          ),
          0,
          "leitura ausente mantém fallback anterior confirmado",
        );
        assert.equal(
          current.values.find((v: any) => v.field_key === "credito_cofins")
            .has_suggestion,
          false,
        );
        if (regime === "lucro_presumido")
          assert.equal(
            Number(
              current.values.find((v: any) => v.field_key === "irpj")
                .confirmed_value,
            ),
            20,
          );
        await save(target, [
          { key: "despesas", value: "5.00" },
          { key: "vendas_servicos", value: "99.00" },
        ]);
        current = await detail(target);
        assert.equal(
          current.values.find((v: any) => v.field_key === "despesas")
            .carry_forward,
          null,
          "correção manual não mantém origem de valor antigo",
        );
        await post(`/competencies/${target.id}/copy-previous-values`, {
          automatic: true,
        });
        assert.equal(
          Number(
            (await detail(target)).values.find(
              (v: any) => v.field_key === "despesas",
            ).confirmed_value,
          ),
          5,
          "não sobrescreve o mês atual",
        );
      }
      const simple = await company("912", "simples_nacional", "01002003000127");
      const december = await create(simple, 2025, 12);
      await save(december, [
        { key: "compras", value: "42.00" },
        { key: "despesas", value: "0.00" },
        { key: "folga_caixa", value: "0.00" },
      ]);
      const sourcePath = "912 - EMPRESA FICTICIA/FISCAL/APURACAO/JANEIRO/";
      const reader = new ExampleFolders()
        .add(sourcePath + "CONFERENCIA DAS.pdf")
        .add(sourcePath + "CONFERENCIA DAS RETIFICADA.pdf");
      const control = { stopped: false };
      const run = await previewBatch(
        reader,
        [simple],
        { year: 2026, month: 1 },
        api,
        control,
      );
      assert.equal(
        run.plans[0].documents.find((d) => d.type === "icms")?.state,
        "not_applicable",
      );
      assert.equal(
        run.plans[0].documents.find((d) => d.type === "das")?.path?.at(-1),
        "CONFERENCIA DAS RETIFICADA.pdf",
      );
      await uploadBatch(run, reader, api, control);
      assert.equal(run.plans[0].problem, "");
      const january = {
        id: run.plans[0].competencyId!,
        company_id: simple.id,
        year: 2026,
        month: 1,
        ipi_applicable: false,
      };
      let current = await detail(january);
      assert.equal(
        current.documents.find((d: any) => d.document_type === "icms").status,
        "nao_se_aplica",
      );
      assert.equal(
        Number(
          current.values.find((v: any) => v.field_key === "compras")
            .confirmed_value,
        ),
        42,
      );
      assert.equal(
        current.values.find((v: any) => v.field_key === "compras").carry_forward
          .year,
        2025,
      );
      assert.equal(
        current.values.find((v: any) => v.field_key === "compras").confirmed_at,
        null,
      );
      assert.equal(
        reader.reads.some((p) => p.endsWith("/CONFERENCIA DAS.pdf")),
        false,
      );
      await finish(simple, {
        vendas_mercadorias: "100.00",
        vendas_servicos: "0.00",
        imposto_das: "6.00",
      });
      assert.equal(readingState(await detail(january)), "ready");
      // A later ICMS must reactivate the waived slot and replace the pending purchase copy.
      reader.add(sourcePath + "APURACAO DE ICMS.pdf");
      const again = await previewBatch(
        reader,
        [simple],
        { year: 2026, month: 1 },
        api,
        control,
      );
      await uploadBatch(again, reader, api, control);
      assert.equal(again.plans[0].problem, "");
      assert.equal(again.plans[0].uploaded, 1);
      await finish(simple, { compras: "75.00" });
      current = await detail(january);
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
      assert.equal(
        current.values.find((v: any) => v.field_key === "compras")
          .carry_forward,
        null,
      );
      const saved = await save(january, [
        { key: "vendas_mercadorias", value: "100.00" },
        { key: "vendas_servicos", value: "0.00" },
        { key: "imposto_das", value: "6.00" },
        { key: "compras", value: "75.00" },
        { key: "despesas", value: "0.00" },
      ]);
      assert.equal(
        Number(
          saved.annual.months.find((m: any) => m.id === january.id).values
            .compras,
        ),
        75,
      );
      await save(january, [{ key: "folga_caixa", value: "0.00" }]);
      current = await detail(january);
      assert.equal(
        (
          await post(`/competencies/${january.id}/icms-applicability`, {
            version: current.competency.version,
            applicable: false,
            automatic: true,
          })
        ).skipped,
        true,
        "ausência na pasta nunca dispensa um PDF já anexado",
      );
      await post(`/competencies/${january.id}/icms-applicability`, {
        version: current.competency.version,
        applicable: false,
      });
      const reactivated = await previewBatch(
        reader,
        [simple],
        { year: 2026, month: 1 },
        api,
        control,
      );
      assert.equal(
        reactivated.plans[0].documents.find((d) => d.type === "icms")?.state,
        "found",
      );
      await uploadBatch(reactivated, reader, api, control);
      assert.equal(reactivated.plans[0].uploaded, 1);
      await finish(simple, { compras: "85.00" });
      current = await detail(january);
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
        "reativação mantém compra já conferida",
      );
      assert.equal(
        current.values.find((v: any) => v.field_key === "compras")
          .has_suggestion,
        true,
      );
      // An existing normal DAS upgrades exactly once; confirmed money remains a suggestion decision.
      const july = await create(simple, 2026, 7);
      await upload(july, "das", "CONFERENCIA DAS.pdf");
      await finish(simple, {
        vendas_mercadorias: "200.00",
        vendas_servicos: "0.00",
        imposto_das: "12.00",
      });
      await save(july, [
        { key: "vendas_mercadorias", value: "200.00" },
        { key: "vendas_servicos", value: "0.00" },
        { key: "imposto_das", value: "12.00" },
      ]);
      const julyPath = "912 - EMPRESA FICTICIA/FISCAL/APURACAO/JULHO/";
      const corrected = new ExampleFolders()
        .add(julyPath + "CONFERENCIA DAS.pdf")
        .add(julyPath + "Conferência DAS RETIFICADA.pdf");
      const upgrade = await previewBatch(
        corrected,
        [simple],
        { year: 2026, month: 7 },
        api,
        control,
      );
      assert.equal(
        upgrade.plans[0].documents.find((d) => d.type === "das")
          ?.replaceRectified,
        true,
      );
      await uploadBatch(upgrade, corrected, api, control);
      assert.equal(upgrade.plans[0].problem, "");
      assert.equal(upgrade.plans[0].uploaded, 1);
      await finish(simple, {
        vendas_mercadorias: "220.00",
        vendas_servicos: "0.00",
        imposto_das: "13.20",
      });
      current = await detail(july);
      assert.equal(
        current.documents.find((d: any) => d.document_type === "das")
          .original_filename,
        "Conferência DAS RETIFICADA.pdf",
      );
      const preserved = current.values.find(
        (v: any) => v.field_key === "vendas_mercadorias",
      );
      assert.equal(Number(preserved.confirmed_value), 200);
      assert.equal(Number(preserved.extracted_value), 220);
      assert.equal(preserved.has_suggestion, true);
      const repeated = await previewBatch(
        corrected,
        [simple],
        { year: 2026, month: 7 },
        api,
        control,
      );
      await uploadBatch(repeated, corrected, api, control);
      assert.equal(repeated.plans[0].uploaded, 0);
      await assert.rejects(
        upload(july, "das", "CONFERENCIA DAS.pdf", {
          only_if_missing: "true",
          replace_with_rectified: "true",
        }),
        (e: any) => e.status === 422,
      );
      // No predecessor, another regime, an unconfirmed predecessor and failed directory access must stay pending.
      const blocked = await create(simple, 2026, 9);
      assert.equal(
        (await detail(blocked)).values.find(
          (v: any) => v.field_key === "compras",
        ).confirmed_value,
        null,
      );
      const unavailable = new ExampleFolders();
      unavailable.list = async () => {
        throw new DOMException("Access denied", "NotAllowedError");
      };
      const denied = await previewBatch(
        unavailable,
        [simple],
        { year: 2026, month: 9 },
        api,
        control,
      );
      assert.equal(
        denied.plans[0].documents.find((d) => d.type === "icms")?.absence,
        "unavailable",
      );
      await uploadBatch(denied, unavailable, api, control);
      assert.equal(
        (await detail(blocked)).documents.find(
          (d: any) => d.document_type === "icms",
        ).status,
        "pendente",
      );
      const regular = (await api("/companies")).find(
        (co: any) => co.internal_code === "910",
      );
      const august = (await api("/competencies?year=2026")).find(
        (c: any) => c.company_id === regular.id && c.month === 8,
      );
      await save(august, [{ key: "despesas", value: "10.00" }]);
      await tx(actor, (d) =>
        d.query(
          "update companies set default_tax_regime='lucro_presumido' where id=$1",
          [regular.id],
        ),
      );
      const changed = await create(regular, 2026, 9);
      assert.equal(
        (await detail(changed)).values.find(
          (v: any) => v.field_key === "despesas",
        ).confirmed_value,
        null,
        "não copia entre regimes diferentes",
      );
    } finally {
      if (server) await new Promise<void>((r) => server.close(() => r()));
      await db.close();
    }
  },
);
