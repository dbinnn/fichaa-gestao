import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://example.supabase.co";
process.env.SUPABASE_ANON_KEY = [
  Buffer.from('{"alg":"HS256"}').toString("base64url"),
  Buffer.from('{"role":"anon"}').toString("base64url"),
  "fictitious-signature",
].join(".");
process.env.SUPABASE_SERVICE_ROLE_KEY = "private-fictitious-server-key";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const ids = {
  admin: "11111111-1111-4111-8111-111111111111",
  employee: "22222222-2222-4222-8222-222222222222",
  outside: "33333333-3333-4333-8333-333333333333",
  disabled: "44444444-4444-4444-8444-444444444444",
  deleted: "55555555-5555-4555-8555-555555555555",
};
test("Escritório HTTP/PostgreSQL: só perfis liberados acessam dados; cadastro externo não ganha acesso por metadados", async () => {
  const db = new PGlite();
  let server: any;
  try {
    await db.exec(
      "create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);create role anon;create role authenticated;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;",
    );
    for (const name of [
      "001_initial.sql",
      "003_auth_profiles.sql",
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
    for (const [key, id] of Object.entries(ids))
      await db.query(
        "insert into auth.users(id,email,raw_user_meta_data) values($1,$2,$3)",
        [
          id,
          key + "@example.invalid",
          {
            full_name: "Pessoa fictícia",
            role: "administrador",
            is_active: true,
          },
        ],
      );
    assert.equal(
      (
        await db.query<any>("select is_active from profiles where id=$1", [
          ids.outside,
        ])
      ).rows[0].is_active,
      false,
    );
    assert.equal(
      (
        await db.query<any>("select role from profiles where id=$1", [
          ids.outside,
        ])
      ).rows[0].role,
      "colaborador",
    );
    await db.query(
      "update profiles set role='administrador',is_active=true where id=$1",
      [ids.admin],
    );
    await db.query("update profiles set is_active=true where id=$1", [
      ids.employee,
    ]);
    await db.query("update profiles set deleted_at=now() where id=$1", [
      ids.deleted,
    ]);
    await db.exec(
      "create table schema_migrations(name text primary key,sha256 text);insert into schema_migrations values('015_automatic_fill.sql','fixture');",
    );
    const query = async (sql: any, params: any[] = []) => {
      const r = await db.query(
        typeof sql === "string" ? sql : sql.text,
        typeof sql === "string" ? params : sql.values || [],
      );
      return { ...r, rowCount: r.rows.length || r.affectedRows };
    };
    (pool as any).query = query;
    (pool as any).connect = async () => ({ query, release() {} });
    (admin!.auth as any).getUser = async (token: string) => ({
      data: { user: (ids as any)[token] ? { id: (ids as any)[token] } : null },
      error: (ids as any)[token] ? null : { message: "invalid" },
    });
    await tx(ids.admin, (d) =>
      d.query(
        "insert into companies(internal_code,legal_name,cnpj,default_tax_regime) values('OFFICE','EMPRESA FICTICIA','11222333000181','lucro_real')",
      ),
    );
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.on("listening", r));
    const base = "http://127.0.0.1:" + server.address().port + "/api";
    const request = (
      route: string,
      actor?: string,
      options: RequestInit = {},
    ) =>
      fetch(base + route, {
        ...options,
        headers: {
          ...(actor ? { Authorization: "Bearer " + actor } : {}),
          "Content-Type": "application/json",
        },
      });
    assert.equal((await request("/companies")).status, 401);
    for (const actor of ["outside", "disabled", "deleted"])
      assert.equal((await request("/companies", actor)).status, 403, actor);
    assert.equal((await request("/companies", "unknown")).status, 401);
    const employee = await request("/companies", "employee");
    assert.equal(employee.status, 200);
    assert.equal((await employee.json()).length, 1);
    assert.equal(
      (await request("/profiles", "employee", { method: "POST", body: "{}" }))
        .status,
      403,
    );
    const pub = await request("/public-config");
    assert.equal(pub.status, 200);
    assert.equal(pub.headers.get("cache-control"), "no-store");
    assert.deepEqual(await pub.json(), {
      supabaseUrl: process.env.SUPABASE_URL,
      supabaseAnonKey: process.env.SUPABASE_ANON_KEY,
    });
    let ready = await request("/ready");
    assert.equal(ready.status, 200);
    assert.deepEqual(await ready.json(), { status: "ready" });
    app.locals.shuttingDown = true;
    assert.equal((await request("/ready")).status, 503);
    app.locals.shuttingDown = false;
    await db.query("delete from schema_migrations");
    assert.equal((await request("/ready")).status, 503);
    await db.exec("set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      ids.outside,
    ]);
    assert.equal((await db.query("select id from companies")).rows.length, 0);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [
      ids.employee,
    ]);
    assert.equal((await db.query("select id from companies")).rows.length, 1);
    await db.exec("reset role");
  } finally {
    app.locals.shuttingDown = false;
    if (server) await new Promise<void>((r) => server.close(r));
    await pool.end();
    await db.close();
  }
});
