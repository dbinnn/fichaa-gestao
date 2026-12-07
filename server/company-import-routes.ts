import type { Express } from "express";
import multer from "multer";
import path from "node:path";
import { z } from "zod";
import { pool, tx, HttpError } from "./db.js";
import {
  parseCompanyWorkbook,
  previewCompanies,
  preparedCompanies,
  importCompanies,
  importRowSchema,
  importOptionsSchema,
  importChoicesSchema,
} from "./company-import.js";
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 5 },
});
const rows = z.array(importRowSchema).min(1).max(5000);
function admin(u: any) {
  if (u.role !== "administrador")
    throw new HttpError(
      403,
      "Importação e ajustes em lote exigem administrador.",
    );
}
async function preview(input: any, options: any) {
  const [co, p] = await Promise.all([
    pool.query("select * from companies"),
    pool.query("select id,email,full_name,role,is_active from profiles"),
  ]);
  return previewCompanies(input, co.rows, p.rows, options);
}
export function companyImportRoutes(app: Express) {
  app.get("/api/companies-import/prepared", async (_q, r) => {
    admin(r.locals.user);
    const preset = await preparedCompanies();
    r.json({
      title: preset.title,
      ...(await preview(preset.rows, importOptionsSchema.parse({}))),
    });
  });
  app.post(
    "/api/companies-import/files",
    upload.array("files", 5),
    async (q, r) => {
      admin(r.locals.user);
      const files = q.files as Express.Multer.File[];
      if (!files?.length)
        throw new HttpError(422, "Selecione ao menos uma planilha .xlsx.");
      const input = [];
      for (const file of files) {
        const filename = path.basename(file.originalname);
        if (!filename.toLowerCase().endsWith(".xlsx"))
          throw new HttpError(422, "Use Excel .xlsx.");
        input.push(...(await parseCompanyWorkbook(file.buffer, filename)));
      }
      rows.parse(input);
      r.json(await preview(input, importOptionsSchema.parse({})));
    },
  );
  app.post("/api/companies-import/preview", async (q, r) => {
    admin(r.locals.user);
    const b = z.object({ rows, options: importOptionsSchema }).parse(q.body);
    r.json(await preview(b.rows, b.options));
  });
  app.post("/api/companies-import/confirm", async (q, r) => {
    admin(r.locals.user);
    const b = z
      .object({
        rows,
        options: importOptionsSchema,
        choices: importChoicesSchema,
      })
      .parse(q.body);
    r.json(
      await tx(
        r.locals.user.id,
        (d) => importCompanies(d, b.rows, b.options, b.choices),
        "Importação conferida de empresas",
      ),
    );
  });
  app.post("/api/companies-ipi-batch", async (q, r) => {
    admin(r.locals.user);
    const b = z
      .object({
        items: z
          .array(
            z.object({
              id: z.string().uuid(),
              version: z.number().int().positive(),
            }),
          )
          .min(1)
          .max(5000),
        has_ipi: z.boolean(),
      })
      .parse(q.body);
    if (new Set(b.items.map((i) => i.id)).size !== b.items.length)
      throw new HttpError(422, "Empresa selecionada mais de uma vez.");
    await tx(
      r.locals.user.id,
      async (d) => {
        const current = (
          await d.query(
            "select id,version from companies where id=any($1::uuid[]) and deleted_at is null order by id for update",
            [b.items.map((i) => i.id)],
          )
        ).rows;
        if (
          current.length !== b.items.length ||
          current.some(
            (c) => b.items.find((i) => i.id === c.id)?.version !== c.version,
          )
        )
          throw new HttpError(
            409,
            "Cadastro alterado. Atualize a lista antes de ajustar o IPI.",
          );
        await d.query(
          "update companies set has_ipi=$2,ipi_review_required=false,version=version+1,updated_at=now() where id=any($1::uuid[])",
          [b.items.map((i) => i.id), b.has_ipi],
        );
      },
      "Aplicabilidade do IPI definida em lote para os próximos lançamentos",
    );
    r.json({ updated: b.items.length });
  });
}
