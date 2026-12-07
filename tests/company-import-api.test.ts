import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import ExcelJS from "exceljs";
process.env.NO_LISTEN = "true";
process.env.DATABASE_URL = "postgres://local.invalid/test";
process.env.SUPABASE_URL = "https://test.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
const { app } = await import("../server/index.js");
const { pool, admin, tx } = await import("../server/db.js");
const adminId = "11111111-1111-4111-8111-111111111111",
  collabId = "22222222-2222-4222-8222-222222222222";
test("Importação HTTP/PostgreSQL: exemplos fictícios, repetição, permissões, IPI, auditoria e lote atômico", async () => {
  const db = new PGlite();
  let server: any;
  try {
    await db.exec(
      "create schema auth;create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);create role anon;create role authenticated;create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;",
    );
    for (const file of [
      "001_initial.sql",
      "004_workflow.sql",
      "013_carry_forward_origin.sql",
      "014_automatic_ficha.sql",
      "015_automatic_fill.sql",
      "005_company_import.sql",
      "006_cash_surplus.sql",
      "007_profile_lifecycle.sql",
    ])
      await db.exec(await readFile("supabase/migrations/" + file, "utf8"));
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
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((r) => server.on("listening", r));
    const base = "http://127.0.0.1:" + server.address().port + "/api";
    async function request(
      route: string,
      method = "GET",
      body?: any,
      expect = 200,
      token = "admin",
    ) {
      const headers: any = { Authorization: "Bearer " + token };
      if (body && !(body instanceof FormData))
        headers["Content-Type"] = "application/json";
      const r = await fetch(base + route, {
        method,
        headers,
        body:
          body instanceof FormData
            ? body
            : body
              ? JSON.stringify(body)
              : undefined,
      });
      const result = await r.json();
      assert.equal(r.status, expect, JSON.stringify(result));
      return result;
    }
    await request(
      "/companies-import/prepared",
      "GET",
      undefined,
      403,
      "collab",
    );
    const preset = await request("/companies-import/prepared");
    assert.equal(preset.summary.total, 4);
    assert.equal(preset.summary.invalid, 0);
    const options = {
      ipi_default: "pending",
      responsible_user_id: null,
      supervisor_user_id: null,
    };
    const rows = preset.rows.map((r: any) => r.row),
      choices = rows.map((r: any) => ({ row_id: r.row_id, action: "create" }));
    await request(
      "/companies-import/confirm",
      "POST",
      { rows, options, choices },
      403,
      "collab",
    );
    assert.deepEqual((await request("/companies")).length, 0);
    const imported = await request("/companies-import/confirm", "POST", {
      rows,
      options,
      choices,
    });
    assert.equal(imported.created, 4);
    assert.equal(imported.updated, 0);
    let all = await request("/companies");
    assert.equal(all.length, 4);
    assert.ok(
      all.every(
        (c: any) =>
          c.ipi_review_required && !c.has_ipi && !c.responsible_user_id,
      ),
    );
    const audit = await db.query<any>(
      "select * from audit_logs where entity_type='companies' and action='INSERT'",
    );
    assert.equal(audit.rows.length, 4);
    assert.ok(
      audit.rows.every(
        (a) =>
          a.user_id === adminId &&
          a.new_value.import_source.file &&
          a.reason.includes("Importação"),
      ),
    );
    await request(
      "/companies-import/confirm",
      "POST",
      { rows, options, choices },
      409,
    );
    const repeated = await request("/companies-import/prepared");
    assert.equal(repeated.summary.existing, 4);
    assert.equal(repeated.summary.new, 0);
    assert.equal((await request("/companies")).length, 4);

    const first = all.find((c: any) => c.cnpj === rows[0].cnpj),
      second = all.find((c: any) => c.cnpj === rows[1].cnpj);
    await request(
      "/competencies",
      "POST",
      { company_id: first.id, year: 2026, month: 8 },
      422,
    );
    await assert.rejects(
      db.query(
        "insert into competencies(company_id,year,month,tax_regime) values($1,2026,8,'lucro_real')",
        [first.id],
      ),
      /Confirme.*IPI/,
    );
    // Imported companies can be opened while resolving IPI in the same transaction.
    const pending = all.find((c: any) => c.cnpj === rows[2].cnpj);
    const opening = {
      company_id: pending.id,
      year: 2026,
      month: 11,
      confirm_company_ipi: true,
      company_version: pending.version,
    };
    await request("/competencies", "POST", opening, 403, "collab");
    await request(
      "/competencies",
      "POST",
      { ...opening, company_version: 99 },
      409,
    );
    assert.equal(
      (await request("/companies")).find((c: any) => c.id === pending.id)
        .ipi_review_required,
      true,
    );
    await db.exec(
      "create function test_open_rollback() returns trigger language plpgsql as $$begin if NEW.month=12 then raise exception 'Falha simulada ao criar';end if;return NEW;end$$;create trigger test_open_rollback before insert on competencies for each row execute function test_open_rollback();",
    );
    await request("/competencies", "POST", { ...opening, month: 12 }, 500);
    assert.equal(
      (await request("/companies")).find((c: any) => c.id === pending.id)
        .ipi_review_required,
      true,
      "falha ao criar mês desfaz confirmação do IPI",
    );
    const opened = await request("/competencies", "POST", opening);
    assert.equal(opened.company_id, pending.id);
    assert.equal(opened.ipi_applicable, true);
    const confirmed = (await request("/companies")).find(
      (c: any) => c.id === pending.id,
    );
    assert.equal(confirmed.ipi_review_required, false);
    assert.equal(confirmed.has_ipi, true);
    const next = await request("/competencies", "POST", {
      company_id: pending.id,
      year: 2026,
      month: 10,
    });
    assert.equal(next.ipi_applicable, true);
    const newDetails = await request("/competencies/" + opened.id);
    assert.equal(
      newDetails.documents.find((d: any) => d.document_type === "ipi").status,
      "pendente",
    );
    const ipiBody = {
      items: [
        { id: first.id, version: first.version },
        { id: second.id, version: second.version },
      ],
      has_ipi: false,
    };
    await request("/companies-ipi-batch", "POST", ipiBody, 403, "collab");
    await request(
      "/companies-ipi-batch",
      "POST",
      { ...ipiBody, items: [{ id: first.id, version: 99 }, ipiBody.items[1]] },
      409,
    );
    assert.equal(
      (await request("/companies")).find((c: any) => c.id === second.id)
        .ipi_review_required,
      true,
      "conflito não altera outras empresas",
    );
    assert.equal(
      (await request("/companies-ipi-batch", "POST", ipiBody)).updated,
      2,
    );
    const month = await request("/competencies", "POST", {
      company_id: first.id,
      year: 2026,
      month: 8,
    });
    assert.equal(month.ipi_applicable, false);
    assert.equal(month.tax_regime, "lucro_real");

    // Updating existing companies needs the exact preview version, and preserves settings/months.
    await tx(adminId, async (d) => {
      await d.query(
        "update companies set responsible_user_id=$2,supervisor_user_id=$2,version=version+1 where id=$1",
        [first.id, adminId],
      );
    });
    const editedRows = [
      {
        ...rows[0],
        internal_code: "COD-ATUALIZADO",
        legal_name: "Razão social atualizada",
        regime: "Lucro Presumido",
      },
    ];
    const edit = await request("/companies-import/preview", "POST", {
      rows: editedRows,
      options: { ...options, ipi_default: "yes" },
    });
    const update = {
      row_id: editedRows[0].row_id,
      action: "update",
      expected_id: first.id,
      expected_version: edit.rows[0].existing.version,
    };
    await request(
      "/companies-import/confirm",
      "POST",
      {
        rows: editedRows,
        options,
        choices: [{ ...update, expected_version: 1 }],
      },
      409,
    );
    assert.equal(
      (
        await request("/companies-import/confirm", "POST", {
          rows: editedRows,
          options: { ...options, ipi_default: "yes" },
          choices: [update],
        })
      ).updated,
      1,
    );
    const updated = (await request("/companies")).find(
      (c: any) => c.id === first.id,
    );
    assert.equal(updated.internal_code, "COD-ATUALIZADO");
    assert.equal(updated.default_tax_regime, "lucro_presumido");
    assert.equal(updated.has_ipi, false);
    assert.equal(updated.ipi_review_required, false);
    assert.equal(updated.responsible_user_id, adminId);
    assert.equal(updated.supervisor_user_id, adminId);
    const oldMonth = await request("/competencies/" + month.id);
    assert.equal(oldMonth.competency.tax_regime, "lucro_real");
    assert.equal(oldMonth.competency.ipi_applicable, false);

    const b = new ExcelJS.Workbook(),
      s = b.addWorksheet("Teste");
    s.addRow(["Código", "Razão social", "CNPJ", "Regime"]);
    s.addRow([
      "IMPORT-TEST",
      "Empresa só para prévia",
      "11.222.333/0001-81",
      "Simples Nacional",
    ]);
    const form = new FormData();
    form.append(
      "files",
      new Blob([(await b.xlsx.writeBuffer()) as any]),
      "nova.xlsx",
    );
    const uploaded = await request("/companies-import/files", "POST", form);
    assert.equal(uploaded.summary.new, 1);
    assert.equal(uploaded.rows[0].row.row_number, 2);
    const extra = uploaded.rows[0].row;
    const conflict = await request("/companies-import/preview", "POST", {
      rows: [{ ...extra, internal_code: second.internal_code }],
      options,
    });
    assert.equal(conflict.summary.invalid, 1);

    // A failure after the insert statement must roll back the new row and its audit.
    await db.exec(
      "create function test_import_rollback() returns trigger language plpgsql as $$begin if NEW.legal_name='Falhar lote' then raise exception 'Falha simulada';end if;return NEW;end$$;create trigger test_import_rollback before update on companies for each row execute function test_import_rollback();",
    );
    const failingRows = [
      { ...editedRows[0], legal_name: "Falhar lote" },
      extra,
    ];
    await request(
      "/companies-import/confirm",
      "POST",
      {
        rows: failingRows,
        options,
        choices: [
          { ...update, expected_version: updated.version },
          { row_id: extra.row_id, action: "create" },
        ],
      },
      500,
    );
    assert.equal((await request("/companies")).length, 4);
    assert.equal(
      (await db.query("select * from companies where cnpj='11222333000181'"))
        .rows.length,
      0,
    );
    assert.equal(
      (await request("/companies")).find((c: any) => c.id === first.id)
        .legal_name,
      "Razão social atualizada",
    );
  } finally {
    if (server) await new Promise<void>((r) => server.close(() => r()));
    await db.close();
  }
});
