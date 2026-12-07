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
const { reportRows } = await import("../server/report-data.js");
const creator = "11111111-1111-4111-8111-111111111111",
  editor = "22222222-2222-4222-8222-222222222222";
test("Relatório HTTP/PostgreSQL identifica quem abriu e quem salvou valores, preserva nome de acesso excluído e filtra lixeira/empresa/ano", async () => {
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
    for (const [uid, name, role] of [
      [creator, "Carlos Abertura", "administrador"],
      [editor, "Elisa Conferência", "colaborador"],
    ]) {
      await db.query("insert into auth.users(id) values($1)", [uid]);
      await db.query(
        "insert into profiles(id,email,full_name,role) values($1,$2,$3,$4)",
        [uid, uid + "@example.invalid", name, role],
      );
    }
    const query = async (sql: string, params: any[] = []) => {
      const r = await db.query(sql, params);
      return { ...r, rowCount: r.rows.length || r.affectedRows };
    };
    (pool as any).query = query;
    (pool as any).connect = async () => ({ query, release() {} });
    (admin!.auth as any).getUser = async () => ({
      data: { user: { id: creator } },
      error: null,
    });
    const fixture = await tx(creator, async (d) => {
      const company = (
        await d.query(
          "insert into companies(internal_code,legal_name,cnpj,default_tax_regime) values('083','Outra empresa real','11222333000181','lucro_real') returning *",
        )
      ).rows[0];
      const months = [];
      for (const month of [8, 9]) {
        const c = (
          await d.query(
            "insert into competencies(company_id,year,month,tax_regime,ipi_applicable) values($1,2026,$2,'lucro_real',false) returning *",
            [company.id, month],
          )
        ).rows[0];
        months.push(c);
        await d.query(
          "insert into competency_field_values(competency_id,field_key,source_type,confirmed_value,confirmed_by,confirmed_at) values($1,'ipi','system',0,$2,now())",
          [c.id, editor],
        );
      }
      return { company, months };
    });
    let rows = await reportRows(pool, fixture.company.id, 2026);
    assert.equal(rows.length, 2);
    assert.ok(
      rows.every(
        (r) =>
          r.collaborator_name === "Carlos Abertura" &&
          r.collaborator_source === "abertura",
      ),
      "Zero automático do IPI não atribui a ficha ao colaborador",
    );
    await tx(editor, (d) =>
      d.query(
        "insert into competency_field_values(competency_id,field_key,source_type,confirmed_value,confirmed_by,confirmed_at) values($1,'vendas_mercadorias','manual',1200,$2,now())",
        [fixture.months[0].id, editor],
      ),
    );
    rows = await reportRows(pool, fixture.company.id, 2026);
    assert.equal(rows[0].collaborator_name, "Elisa Conferência");
    assert.equal(rows[0].collaborator_source, "conferencia");
    assert.equal(rows[1].collaborator_name, "Carlos Abertura");
    await db.query(
      "update profiles set is_active=false,deleted_at=now() where id=$1",
      [editor],
    );
    assert.equal(
      (await reportRows(pool, fixture.company.id, 2026))[0].collaborator_name,
      "Elisa Conferência",
    );
    assert.equal((await reportRows(pool, fixture.company.id, 2025)).length, 0);
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.on("listening", r));
    const base =
      "http://127.0.0.1:" +
      server.address().port +
      "/api/reports/" +
      fixture.company.id +
      "/2026";
    const response = await fetch(base, {
      headers: { Authorization: "Bearer test" },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.company.internal_code, "083");
    assert.equal(body.months[0].collaborator_name, "Elisa Conferência");
    assert.equal(body.months[1].collaborator_name, "Carlos Abertura");
    const pdf = await fetch(base + "?format=pdf&month=8", {
      headers: { Authorization: "Bearer test" },
    });
    assert.equal(pdf.status, 200);
    assert.equal(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
      "%PDF-",
    );
    await tx(
      creator,
      (d) =>
        d.query(
          "update competencies set deleted_at=now(),deleted_by=$2,delete_reason=$3 where id=$1",
          [fixture.months[1].id, creator, "Teste exclusão"],
        ),
      "Teste exclusão",
    );
    assert.equal((await reportRows(pool, fixture.company.id, 2026)).length, 1);
    const empty = await reportRows(
      pool,
      "33333333-3333-4333-8333-333333333333",
      2026,
    );
    assert.equal(empty.length, 0);
  } finally {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    await db.close();
    await pool.end();
  }
});
