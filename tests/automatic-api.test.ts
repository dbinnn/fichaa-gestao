import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { carryFields } from "../shared/carry-forward.js";
import {
  documentFields,
  documentTypes,
  fieldsFor,
  groups,
} from "../shared/domain.js";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const { claimJob, applyResult } = await import("../server/jobs.js");
const actor = "11111111-1111-4111-8111-111111111111",
  collab = "22222222-2222-4222-8222-222222222222";
test(
  "Automação HTTP/PostgreSQL, documentos, valores, relatórios e recibos",
  { timeout: 60000 },
  async (t) => {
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
        [actor, "administrador"],
        [collab, "colaborador"],
      ]) {
        await db.query("insert into auth.users(id) values($1)", [id]);
        await db.query(
          "insert into profiles(id,email,full_name,role) values($1,$2,$3,$4)",
          [id, role + "@example.invalid", "Pessoa fictícia " + role, role],
        );
      }
      const query = async (sql: string, params: any[] = []) => {
        const r = await db.query(sql, params);
        return { ...r, rowCount: r.rows.length || r.affectedRows };
      };
      (pool as any).query = query;
      (pool as any).connect = async () => ({ query, release() {} });
      (admin!.auth as any).getUser = async (token: string) => ({
        data: { user: { id: token === "collab" ? collab : actor } },
        error: null,
      });
      (admin!.storage as any).from = () => ({
        upload: async () => ({ error: null }),
        remove: async () => ({ error: null }),
      });
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((r) => server.on("listening", r));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      const request = async (
        path: string,
        method = "GET",
        body?: any,
        status = 200,
        token = "admin",
      ) => {
        const res = await fetch(base + path, {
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
        const data = await res.json();
        assert.equal(res.status, status, path + ": " + JSON.stringify(data));
        return data;
      };
      let code = 960;
      async function make(
        regime = "simples_nacional",
        month = 8,
        existing?: any,
        withManual = true,
        waive = false,
        missing: string[] = [],
      ) {
        const co =
          existing ||
          (await tx(
            actor,
            async (d) =>
              (
                await d.query(
                  "insert into companies(internal_code,legal_name,cnpj,default_tax_regime,has_ipi,ipi_review_required) values($1,$2,$3,$4,false,false) returning *",
                  [
                    String(++code),
                    "EMPRESA FICTICIA " + code,
                    "900000" + String(code).padStart(8, "0"),
                    regime,
                  ],
                )
              ).rows[0],
          ));
        const c = await request("/competencies", "POST", {
          company_id: co.id,
          year: 2026,
          month,
        });
        const detail = () => request("/competencies/" + c.id);
        if (withManual) {
          const manual = [
            ...new Set([...fieldsFor(regime), "folga_caixa"]),
          ].filter(
            (k) =>
              !documentTypes(regime).some(
                (type) =>
                  type !== "ipi" && documentFields(type, regime).includes(k),
              ) && !groups.ipi.includes(k),
          );
          await request("/competencies/" + c.id + "/values", "PUT", {
            version: (await detail()).competency.version,
            values: manual.map((key) => ({
              key,
              value: key === "despesas" ? "5.00" : "0.00",
            })),
          });
        }
        if (waive)
          await request(
            "/competencies/" + c.id + "/icms-applicability",
            "POST",
            {
              version: (await detail()).competency.version,
              applicable: false,
              automatic: true,
            },
          );
        for (const type of documentTypes(regime).filter(
          (type) => type !== "ipi" && (!waive || type !== "icms"),
        )) {
          const form = new FormData();
          form.set("version", String((await detail()).competency.version));
          form.set(
            "file",
            new Blob(["%PDF-ficticio"]),
            type === "das" ? "CONFERENCIA DAS RETIFICADA.pdf" : type + ".pdf",
          );
          await request(
            `/competencies/${c.id}/documents/${type}`,
            "POST",
            form,
          );
          const job = await tx(actor, (d) => claimJob(d));
          assert.ok(job);
          await tx(actor, (d) =>
            applyResult(d, job, {
              document_type: type,
              year: 2026,
              month,
              cnpj: co.cnpj,
              reader: "local-text-layout-v4",
              fields: documentFields(type, regime).map((key) => ({
                key,
                value: missing.includes(key)
                  ? null
                  : key === "vendas_mercadorias"
                    ? "100.00"
                    : key === "compras"
                      ? "10.00"
                      : "0.00",
                evidence: "Valor fictício do PDF do mês atual",
                page: 1,
              })),
              cfops: [],
              cfop_table_complete: false,
              warnings:
                documentFields(type, regime).includes("vendas_servicos") &&
                missing.includes("vendas_servicos")
                  ? [
                      "Receita de serviços: o número não foi confirmado pelas leituras disponíveis. Confira e informe manualmente.",
                    ]
                  : [],
            }),
          );
        }
        return {
          co,
          c,
          detail,
          auto: async (status = 200, token = "admin") =>
            request(
              `/competencies/${c.id}/auto-save`,
              "POST",
              { version: (await detail()).competency.version },
              status,
              token,
            ),
          prepare: async () =>
            request(`/competencies/${c.id}/prepare-ficha-pdf`, "POST", {
              version: (await detail()).competency.version,
            }),
        };
      }
      let simple: Awaited<ReturnType<typeof make>>, saved: any;
      await t.test(
        "Valores gravados automaticamente aparecem no relatório, têm origem distinta da conferência manual e PDF mensal completo",
        async () => {
          simple = await make();
          saved = await simple.auto();
          assert.equal(saved.saved, true);
          const x = await simple.detail();
          assert.equal(x.competency.status, "conferida");
          assert.equal(x.competency.validation_method, "automatic");
          assert.ok(
            x.documents.every(
              (d: any) =>
                d.status === "conferido" && d.review_method === "automatic",
            ),
          );
          assert.ok(x.values.every((v: any) => v.confirmed_at));
          assert.equal(
            x.values.find((v: any) => v.field_key === "imposto_das")
              .confirmation_method,
            "automatic",
          );
          assert.equal(
            x.values.find((v: any) => v.field_key === "despesas")
              .confirmation_method,
            "manual",
          );
          const report = await request(`/reports/${simple.co.id}/2026`);
          const row = report.months.find((m: any) => m.month === 8);
          assert.equal(Number(row.values.compras), 10);
          assert.equal(Number(row.values.despesas), 5);
          const pdf = Buffer.from(saved.artifact.pdf_base64, "base64");
          assert.equal(
            createHash("sha256").update(pdf).digest("hex"),
            saved.artifact.sha256,
          );
          assert.equal(
            (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length,
            2,
          );
          const text = spawnSync("pdftotext", ["-layout", "-", "-"], {
            input: pdf,
            encoding: "utf8",
          });
          assert.equal(text.status, 0);
          assert.match(text.stdout, /Validação automática/);
          assert.match(text.stdout, /85,00/);
          assert.match(
            saved.artifact.filename,
            /^Ficha-Gestao-961-2026-08\.pdf$/,
          );
          const audits = (
            await db.query<any>(
              "select reason from audit_logs where competency_id=$1 and reason ilike '%automático%'",
              [simple.c.id],
            )
          ).rows;
          assert.ok(audits.length);
        },
      );
      await t.test(
        "Repetir PDF da mesma versão é determinístico e recibo registra caminho sem alterar valores/versão",
        async () => {
          const repeat = await simple.prepare();
          assert.equal(repeat.artifact.sha256, saved.artifact.sha256);
          assert.equal(
            repeat.artifact.generation_id,
            saved.artifact.generation_id,
          );
          const body = {
            version: saved.version,
            generation_id: saved.artifact.generation_id,
            sha256: saved.artifact.sha256,
            root_label: "2026",
            relative_path: `00961 - EMPRESA FICTICIA/FISCAL/APURACAO/08 AGOSTO/${saved.artifact.filename}`,
          };
          await request(
            `/competencies/${simple.c.id}/ficha-pdf-receipt`,
            "POST",
            { ...body, sha256: "0".repeat(64) },
            409,
          );
          await request(
            `/competencies/${simple.c.id}/ficha-pdf-receipt`,
            "POST",
            { ...body, relative_path: "../" + body.relative_path },
            422,
          );
          const receipt = await request(
            `/competencies/${simple.c.id}/ficha-pdf-receipt`,
            "POST",
            body,
          );
          assert.ok(receipt.ok);
          assert.ok(receipt.receipt.saved_at);
          const x = await simple.detail();
          assert.equal(x.competency.version, saved.version);
          assert.equal(
            x.competency.automation_pdf.relative_path,
            body.relative_path,
          );
          assert.equal(
            (await simple.prepare()).artifact.sha256,
            saved.artifact.sha256,
          );
          assert.equal((await simple.auto()).saved, false);
        },
      );
      await t.test(
        "Alteração posterior impede recibo antigo; exportação da ficha fechada não reabre nem muda dados",
        async () => {
          const x = await simple.detail();
          await request(`/competencies/${simple.c.id}/values`, "PUT", {
            version: x.competency.version,
            values: [{ key: "despesas", value: "6.00" }],
          });
          await request(
            `/competencies/${simple.c.id}/ficha-pdf-receipt`,
            "POST",
            {
              version: saved.version,
              generation_id: saved.artifact.generation_id,
              sha256: saved.artifact.sha256,
              root_label: "2026",
              relative_path: saved.artifact.filename,
            },
            409,
          );
          const updated = await simple.auto();
          assert.equal(updated.saved, true);
          assert.notEqual(updated.artifact.sha256, saved.artifact.sha256);
          await request(`/competencies/${simple.c.id}/transition`, "POST", {
            version: updated.version,
            action: "close",
          });
          const closed = await simple.detail();
          const packed = await simple.prepare();
          assert.equal(packed.saved, true);
          assert.equal((await simple.detail()).competency.status, "fechada");
          assert.equal(
            (await simple.detail()).competency.version,
            closed.competency.version,
          );
          await request(
            `/competencies/${simple.c.id}/ficha-pdf-receipt`,
            "POST",
            {
              version: packed.version,
              generation_id: packed.artifact.generation_id,
              sha256: packed.artifact.sha256,
              root_label: "2026",
              relative_path: packed.artifact.filename,
            },
          );
          // Even direct financial writes to a closed competency remain protected by the database.
          await assert.rejects(
            tx(actor, (d) =>
              d.query(
                "update competencies set validation_method='manual' where id=$1",
                [simple.c.id],
              ),
            ),
            /Reabertura exige/,
          );
          await simple.auto(409);
        },
      );
      await t.test(
        "Leitura principal incompleta, identidade divergente e sugestão não confirmam nem persistem complementos",
        async () => {
          const f = await make("simples_nacional", 9, undefined, false);
          let result: any;
          let x = await f.detail();
          const v = x.documents.find((d: any) => d.document_type === "das");
          const original = structuredClone(v.raw_extracted_data);
          const mutate = (raw: any) =>
            tx(actor, (d) =>
              d.query(
                "update competency_document_versions set raw_extracted_data=$2 where id=$1",
                [v.current_version_id, raw],
              ),
            );
          await mutate({
            ...original,
            fields: original.fields.map((f: any, i: number) =>
              i ? f : { ...f, value: null },
            ),
          });
          result = await f.auto();
          assert.equal(result.saved, false);
          assert.match(result.issues.join(";"), /extração incompleta/);
          await mutate({
            ...original,
            cnpj: "99999999000199",
            validation_issues: [],
          });
          result = await f.auto();
          assert.equal(result.saved, false);
          assert.match(result.issues.join(";"), /CNPJ/);
          await mutate(original);
          await tx(actor, (d) =>
            d.query(
              "update competency_field_values set has_suggestion=true where competency_id=$1 and field_key='compras'",
              [f.c.id],
            ),
          );
          result = await f.auto();
          assert.equal(result.saved, false);
          assert.match(result.issues.join(";"), /Sugestão pendente/);
          const blocked = await f.detail();
          assert.equal(blocked.competency.automation_pdf, null);
          assert.ok(
            blocked.values
              .filter((v: any) =>
                ["despesas", "folga_caixa"].includes(v.field_key),
              )
              .every(
                (v: any) =>
                  v.confirmed_value == null && v.automatic_fill == null,
              ),
          );
          await f.auto(403, "collab");
        },
      );
      await t.test(
        "Real e Presumido confirmam valores atuais dos PDFs, preservam manuais e geram uma página",
        async () => {
          for (const regime of ["lucro_real", "lucro_presumido"]) {
            const f = await make(regime);
            const result = await f.auto();
            assert.equal(result.saved, true, JSON.stringify(result));
            const x = await f.detail();
            assert.equal(x.competency.tax_regime, regime);
            assert.equal(
              x.values.find((v: any) => v.field_key === "folga_caixa")
                .confirmation_method,
              "manual",
            );
            assert.equal(
              x.documents.find((d: any) => d.document_type === "ipi").status,
              "nao_se_aplica",
            );
            const pdf = Buffer.from(result.artifact.pdf_base64, "base64");
            assert.equal(
              (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length,
              1,
            );
            assert.equal(
              (await request(`/reports/${f.co.id}/2026`)).months[0]
                .validation_method,
              "automatic",
            );
          }
        },
      );
      await t.test(
        "Cópia mensal de zeros automatiza Simples sem ICMS e atualiza rascunhos com o valor anterior salvo mais recente",
        async () => {
          // The previous fixture has a confirmed month 8. Month 9 receives only the allowed carry fields.
          const target = await make(
            "simples_nacional",
            9,
            simple.co,
            false,
            true,
          );
          const x = await target.detail();
          assert.equal(
            x.documents.find((d: any) => d.document_type === "icms").status,
            "nao_se_aplica",
          );
          assert.ok(
            x.values.find((v: any) => v.field_key === "compras").carry_forward,
          );
          const result = await target.auto();
          assert.equal(result.saved, true, JSON.stringify(result));
          assert.equal(
            (await target.detail()).values.find(
              (v: any) => v.field_key === "folga_caixa",
            ).confirmation_method,
            "automatic",
          );
          const next = await make(
            "simples_nacional",
            10,
            simple.co,
            false,
            true,
          );
          await request(`/competencies/${target.c.id}/values`, "PUT", {
            version: (await target.detail()).competency.version,
            values: [{ key: "despesas", value: "99.00" }],
          });
          const stale = await next.auto();
          assert.equal(stale.saved, true, JSON.stringify(stale));
          const refreshed = await next.detail();
          assert.equal(
            Number(
              refreshed.values.find((v: any) => v.field_key === "despesas")
                .confirmed_value,
            ),
            99,
          );
          assert.equal(
            refreshed.values.find((v: any) => v.field_key === "despesas")
              .automatic_fill.kind,
            "previous_month",
          );
        },
      );
      await t.test(
        "Caso da imagem: primeiro mês Real/Presumido completa com zeros, salva relatório/PDF sem revisão e permite correção manual",
        async () => {
          for (const regime of ["lucro_real", "lucro_presumido"]) {
            const f = await make(
              regime,
              6,
              undefined,
              false,
              false,
              carryFields(regime, false),
            );
            const initial = await f.detail();
            assert.equal(
              initial.documents.find(
                (d: any) => d.document_type === "pis_cofins",
              ).extraction_quality.state,
              "partial",
            );
            const result = await f.auto();
            assert.equal(result.saved, true, JSON.stringify(result));
            const x = await f.detail();
            assert.equal(x.competency.status, "conferida");
            for (const key of carryFields(regime, false)) {
              const value = x.values.find((v: any) => v.field_key === key);
              assert.equal(Number(value.confirmed_value), 0, key);
              assert.equal(value.automatic_fill.kind, "zero", key);
              assert.equal(value.confirmation_method, "automatic");
              assert.equal(value.extracted_value, null);
            }
            assert.equal(
              x.documents
                .find((d: any) => d.document_type === "pis_cofins")
                .raw_extracted_data.fields.find(
                  (v: any) => v.key === "vendas_servicos",
                ).value,
              null,
              "Zero não vira extração do PDF",
            );
            const report = await request(`/reports/${f.co.id}/2026`);
            assert.equal(Number(report.months[0].values.vendas_servicos), 0);
            assert.equal(Number(report.months[0].values.despesas), 0);
            const pdf = Buffer.from(result.artifact.pdf_base64, "base64");
            const text = spawnSync("pdftotext", ["-layout", "-", "-"], {
              input: pdf,
              encoding: "utf8",
            }).stdout;
            assert.match(text, /Complementos automáticos:/);
            assert.equal(
              (pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) || []).length,
              1,
            );
            assert.equal(
              (await f.prepare()).artifact.sha256,
              result.artifact.sha256,
            );
            await request(`/competencies/${f.c.id}/values`, "PUT", {
              version: x.competency.version,
              values: [{ key: "despesas", value: "147.35" }],
            });
            const edited = await f.detail(),
              expense = edited.values.find(
                (v: any) => v.field_key === "despesas",
              );
            assert.equal(Number(expense.confirmed_value), 147.35);
            assert.equal(expense.automatic_fill, null);
            assert.equal(expense.confirmation_method, "manual");
            const again = await f.auto();
            assert.equal(again.saved, true);
            assert.equal(
              Number(
                (await f.detail()).values.find(
                  (v: any) => v.field_key === "despesas",
                ).confirmed_value,
              ),
              147.35,
            );
          }
        },
      );
      await t.test(
        "Fonte anterior salva sem confirmação e com zeros é copiada; leitura atual e alterações manuais prevalecem",
        async () => {
          const previous = await make(
            "lucro_real",
            4,
            undefined,
            false,
            false,
            carryFields("lucro_real", false),
          );
          await request(`/competencies/${previous.c.id}/values`, "PUT", {
            version: (await previous.detail()).competency.version,
            values: [
              { key: "vendas_servicos", value: "123.45" },
              { key: "despesas", value: "777.88" },
              { key: "irpj", value: "0.00" },
              { key: "folga_caixa", value: "0.00" },
            ],
          });
          await tx(actor, (d) =>
            d.query(
              "update competency_field_values set confirmed_at=null,confirmation_method=null where competency_id=$1 and field_key='despesas'",
              [previous.c.id],
            ),
          );
          const next = await make(
            "lucro_real",
            5,
            previous.co,
            false,
            false,
            carryFields("lucro_real", false),
          );
          const result = await next.auto();
          assert.equal(result.saved, true, JSON.stringify(result));
          let x = await next.detail();
          for (const [key, value] of [
            ["vendas_servicos", 123.45],
            ["despesas", 777.88],
            ["irpj", 0],
            ["folga_caixa", 0],
          ]) {
            const f = x.values.find((v: any) => v.field_key === key);
            assert.equal(Number(f.confirmed_value), value);
            assert.equal(f.automatic_fill.kind, "previous_month");
          }
          assert.ok(result.artifact.supplements.copied.includes("despesas"));
          const form = new FormData();
          form.set("version", String(x.competency.version));
          form.set(
            "file",
            new Blob(["%PDF-novo-servicos"]),
            "PIS COFINS NOVO.pdf",
          );
          await request(
            `/competencies/${next.c.id}/documents/pis_cofins`,
            "POST",
            form,
          );
          const job = await tx(actor, (d) => claimJob(d));
          assert.ok(job);
          await tx(actor, (d) =>
            applyResult(d, job, {
              document_type: "pis_cofins",
              cnpj: next.co.cnpj,
              year: 2026,
              month: 5,
              reader: "local-text-v4",
              fields: documentFields("pis_cofins", "lucro_real").map((key) => ({
                key,
                value: key === "vendas_servicos" ? "925.20" : "0.00",
                evidence: "Valor fictício do novo PDF",
                page: 1,
              })),
              cfops: [],
              cfop_table_complete: false,
              warnings: [],
            }),
          );
          x = await next.detail();
          const services = x.values.find(
            (v: any) => v.field_key === "vendas_servicos",
          );
          assert.equal(Number(services.confirmed_value), 925.2);
          assert.equal(services.automatic_fill, null);
          assert.equal(services.carry_forward, null);
          assert.equal(services.has_suggestion, false);
          assert.equal(
            Number(
              x.values.find((v: any) => v.field_key === "despesas")
                .confirmed_value,
            ),
            777.88,
          );
        },
      );
    } finally {
      if (server) await new Promise<void>((r) => server.close(r));
      await pool.end();
      await db.close();
    }
  },
);
