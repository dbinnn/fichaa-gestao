import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { fields, report } from "../shared/domain.js";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const actor = "11111111-1111-4111-8111-111111111111";
test(
  "Folga HTTP/PostgreSQL: atualização sem mudar histórico, gravação, cópia por empresa/mês, auditoria e bloqueios",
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
        "013_carry_forward_origin.sql",
      ])
        await db.exec(await readFile("supabase/migrations/" + name, "utf8"));
      await db.query("insert into auth.users(id) values($1)", [actor]);
      await db.query(
        "insert into profiles(id,email,full_name,role) values($1,'test@example.invalid','Teste','administrador')",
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
      // Simulate an existing installation before applying only the new migration.
      const legacy = await tx(actor, async (d) => {
        const company = (
          await d.query(
            "insert into companies(internal_code,legal_name,cnpj,default_tax_regime) values('OLD','Antiga','11222333000181','lucro_real') returning *",
          )
        ).rows[0];
        const c = (
          await d.query(
            "insert into competencies(company_id,year,month,tax_regime,ipi_applicable) values($1,2025,11,'lucro_real',false) returning *",
            [company.id],
          )
        ).rows[0];
        const closed = (
          await d.query(
            "insert into competencies(company_id,year,month,tax_regime,ipi_applicable,status) values($1,2025,10,'lucro_real',false,'fechada') returning *",
            [company.id],
          )
        ).rows[0];
        await d.query(
          "insert into competency_field_values(competency_id,field_key,source_type,confirmed_value) values($1,'despesas','manual',500)",
          [c.id],
        );
        return { company, c, closed };
      });
      const before = (
        await db.query("select * from audit_logs order by created_at,id")
      ).rows;
      const legacyRows = (
        await db.query("select * from competency_field_values order by id")
      ).rows;
      await db.exec(
        await readFile("supabase/migrations/006_cash_surplus.sql", "utf8"),
      );
      assert.deepEqual(
        (await db.query("select * from audit_logs order by created_at,id"))
          .rows,
        before,
      );
      assert.deepEqual(
        (await db.query("select * from competency_field_values order by id"))
          .rows,
        legacyRows,
      );
      assert.equal(
        (
          await db.query<any>("select status from competencies where id=$1", [
            legacy.closed.id,
          ])
        ).rows[0].status,
        "fechada",
      );
      await db.exec(
        await readFile("supabase/migrations/007_profile_lifecycle.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/014_automatic_ficha.sql", "utf8"),
      );
      await db.exec(
        await readFile("supabase/migrations/015_automatic_fill.sql", "utf8"),
      );
      server = app.listen(0, "127.0.0.1");
      await new Promise<void>((resolve) => server.on("listening", resolve));
      const base = "http://127.0.0.1:" + server.address().port + "/api";
      async function request(
        path: string,
        method = "GET",
        body?: any,
        expected = 200,
      ) {
        const res = await fetch(base + path, {
          method,
          headers: {
            Authorization: "Bearer test",
            "Content-Type": "application/json",
          },
          body: body ? JSON.stringify(body) : undefined,
        });
        const result = await res.json();
        assert.equal(
          res.status,
          expected,
          path + ": " + JSON.stringify(result),
        );
        return result;
      }
      const detail = (c: any) => request("/competencies/" + c.id);
      const save = async (c: any, values: any[], expected = 200) =>
        request(
          "/competencies/" + c.id + "/values",
          "PUT",
          { version: (await detail(c)).competency.version, values },
          expected,
        );
      const create = (company: any, year: number, month: number) =>
        request("/competencies", "POST", {
          company_id: company.id,
          year,
          month,
        });
      // Saving an old open competency creates the missing manual field with an actor audit.
      await save(legacy.c, [
        { key: "folga_caixa", value: "123.45", notes: "Valor manual" },
      ]);
      const oldFields = (await detail(legacy.c)).values;
      assert.equal(
        oldFields.find((f: any) => f.field_key === "folga_caixa")
          .confirmed_value,
        "123.45",
      );
      assert.equal(
        oldFields.find((f: any) => f.field_key === "despesas").confirmed_value,
        "500.00",
      );
      const oldCash = (
        await db.query<any>(
          "select * from audit_logs where competency_id=$1 and new_value->>'field_key'='folga_caixa'",
          [legacy.c.id],
        )
      ).rows;
      assert.equal(oldCash.length, 1);
      assert.equal(oldCash[0].user_id, actor);
      assert.equal(oldCash[0].action, "INSERT");
      await save(legacy.closed, [{ key: "folga_caixa", value: "1.00" }], 409);
      await request(
        "/competencies/" + legacy.closed.id + "/previous-cash",
        "GET",
        undefined,
        409,
      );
      const company = await request("/companies", "POST", {
        internal_code: "NEW",
        legal_name: "Empresa A",
        cnpj: "90001001000143",
        default_tax_regime: "lucro_real",
        has_ipi: false,
        ipi_review_required: false,
        responsible_user_id: null,
        supervisor_user_id: null,
        margin_reference: null,
        tax_load_reference: null,
        is_active: true,
      });
      const december = await create(company, 2025, 12);
      const january = await create(company, 2026, 1);
      const fresh = (await detail(december)).values;
      assert.equal(fresh.length, fields.length);
      assert.equal(
        fresh.find((f: any) => f.field_key === "folga_caixa").confirmed_value,
        null,
      );
      const payload = fields.map((key) => ({
        key,
        value:
          (
            {
              vendas_mercadorias: "10000.00",
              compras: "2000.00",
              despesas: "500.00",
              folga_caixa: "1000.00",
            } as any
          )[key] || "0.00",
      }));
      await save(december, payload);
      const confirmed = Object.fromEntries(
        (await detail(december)).values.map((f: any) => [
          f.field_key,
          f.confirmed_value,
        ]),
      );
      assert.equal(report(confirmed).resultado_final, "6500.00");
      const janBefore = await detail(january);
      const copy = await request(
        "/competencies/" + january.id + "/previous-cash",
      );
      assert.deepEqual(
        { year: copy.year, month: copy.month, value: copy.value },
        { year: 2025, month: 12, value: "1000.00" },
      );
      assert.equal(copy.source_competency_id, december.id);
      assert.deepEqual(
        await detail(january),
        janBefore,
        "Copiar só consulta; não salva nem altera a competência",
      );
      await save(january, [
        {
          key: "folga_caixa",
          value: copy.value,
          notes: "Folga de caixa copiada de 12/2025 desta empresa.",
        },
      ]);
      const field = (await detail(january)).values.find(
        (f: any) => f.field_key === "folga_caixa",
      );
      assert.equal(field.source_type, "manual");
      assert.equal(field.extracted_value, null);
      assert.equal(field.confirmed_by, actor);
      assert.ok(field.confirmed_at);
      assert.match(field.notes, /12\/2025/);
      // A saved zero remains a valid source and does not mean missing.
      await save(december, [{ key: "folga_caixa", value: "0.00" }]);
      assert.equal(
        (await request("/competencies/" + january.id + "/previous-cash")).value,
        "0.00",
      );
      // Another company with no December cannot copy Company A or skip a calendar gap.
      const otherJan = await create(legacy.company, 2026, 1);
      await request(
        "/competencies/" + otherJan.id + "/previous-cash",
        "GET",
        undefined,
        422,
      );
      const march = await create(company, 2026, 3);
      await request(
        "/competencies/" + march.id + "/previous-cash",
        "GET",
        undefined,
        422,
      );
      const february = await create(company, 2026, 2);
      await request(
        "/competencies/" + march.id + "/previous-cash",
        "GET",
        undefined,
        422,
      );
      await save(february, [{ key: "folga_caixa", value: "900.00" }]);
      assert.equal(
        (await request("/competencies/" + march.id + "/previous-cash")).value,
        "900.00",
      );
      const feb = await detail(february);
      await request("/competencies/" + february.id, "DELETE", {
        version: feb.competency.version,
        reason: "Excluir lançamento de teste",
      });
      await request(
        "/competencies/" + march.id + "/previous-cash",
        "GET",
        undefined,
        422,
      );
      // Stale save is rolled back without changing the confirmed cash value.
      const janNow = await detail(january);
      await request(
        "/competencies/" + january.id + "/values",
        "PUT",
        {
          version: janNow.competency.version - 1,
          values: [{ key: "folga_caixa", value: "999.00" }],
        },
        409,
      );
      assert.equal(
        (await detail(january)).values.find(
          (f: any) => f.field_key === "folga_caixa",
        ).confirmed_value,
        "1000.00",
      );
      await tx(actor, async (d) => {
        await d.query("update competencies set status='fechada' where id=$1", [
          january.id,
        ]);
      });
      await assert.rejects(
        tx(actor, (d) =>
          d.query(
            "update competency_field_values set confirmed_value=999 where competency_id=$1 and field_key='folga_caixa'",
            [january.id],
          ),
        ),
        /Reabra/,
      );
      const annual = await request("/reports/" + company.id + "/2026");
      assert.equal(
        annual.months.find((m: any) => m.month === 1).values.folga_caixa,
        1000,
      );
      assert.ok(
        !annual.months.some((m: any) => m.month === 2),
        "Lixeira excluída do relatório",
      );
    } finally {
      if (server)
        await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
      await pool.end();
    }
  },
);
