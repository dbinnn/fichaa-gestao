import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import express from "express";
import { publicSupabaseKey, validPublicAuth } from "../shared/public-auth.js";
import {
  publicAuthConfig,
  productionIssues,
  proxyHops,
} from "../server/runtime-config.js";
import { databaseOptions } from "../server/database-options.js";
import { loadPublicAuth } from "../src/auth-config.js";
import { employeeLimiter } from "../server/request-limits.js";
import { poller } from "../server/poller.js";
const jwt = (role: string) =>
  [
    Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url"),
    Buffer.from(JSON.stringify({ role })).toString("base64url"),
    "fictitious-signature",
  ].join(".");
const pub = {
  supabaseUrl: "https://example.supabase.co",
  supabaseAnonKey: jwt("anon"),
};
test("Produção: só anon/publishable pode ir ao navegador; service_role/secret, URL com credenciais e valores inválidos são recusados", () => {
  assert.ok(publicSupabaseKey(pub.supabaseAnonKey));
  assert.ok(publicSupabaseKey("sb_publishable_fictitious_public_key"));
  for (const key of [
    jwt("service_role"),
    "sb_secret_fictitious_admin_key",
    "",
    jwt("authenticated"),
    "not-a-key",
  ])
    assert.equal(publicSupabaseKey(key), false);
  assert.ok(validPublicAuth(pub));
  for (const url of [
    "javascript:alert(1)",
    "https://user:password@example.supabase.co",
    "https://example.supabase.co?secret=1",
  ])
    assert.equal(validPublicAuth({ ...pub, supabaseUrl: url }), false);
});
test("Produção: configuração pública contém só URL/chave pública e mantém compatibilidade com VITE antigo no servidor", () => {
  const env = {
    SUPABASE_URL: pub.supabaseUrl,
    SUPABASE_ANON_KEY: pub.supabaseAnonKey,
    SUPABASE_SERVICE_ROLE_KEY: jwt("service_role"),
    DATABASE_URL: "postgres://secret-user:private-password@localhost/database",
  };
  assert.deepEqual(publicAuthConfig(env), pub);
  assert.doesNotMatch(
    JSON.stringify(publicAuthConfig(env)),
    /private-password|secret-user|service_role/,
  );
  assert.equal(
    publicAuthConfig({
      ...env,
      SUPABASE_ANON_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
    }),
    null,
  );
  assert.deepEqual(
    publicAuthConfig({
      ...env,
      SUPABASE_ANON_KEY: "SUBSTITUA",
      VITE_SUPABASE_ANON_KEY: pub.supabaseAnonKey,
    }),
    pub,
  );
});
test("Produção: validação não revela segredos, exige HTTPS/TLS e detecta certificado ausente e proxy inválido", () => {
  const env = {
    DATABASE_URL: "postgres://postgres:private-password@database.invalid/test",
    SUPABASE_URL: pub.supabaseUrl,
    SUPABASE_ANON_KEY: pub.supabaseAnonKey,
    SUPABASE_SERVICE_ROLE_KEY: "private-service-key",
    DB_SSL: "true",
    TRUST_PROXY_HOPS: "1",
    RENDER_EXTERNAL_URL: "https://app.onrender.com",
  };
  assert.deepEqual(productionIssues(env), []);
  const issues = productionIssues({
    ...env,
    DB_SSL: "false",
    APP_URL: "http://localhost:5173",
    NODE_TLS_REJECT_UNAUTHORIZED: "0",
    NODE_EXTRA_CA_CERTS: "/does-not-exist/fictitious.crt",
    TRUST_PROXY_HOPS: "true",
  }).join(";");
  assert.match(issues, /DB_SSL/);
  assert.match(issues, /APP_URL/);
  assert.match(issues, /TLS/);
  assert.match(issues, /NODE_EXTRA_CA_CERTS/);
  assert.match(issues, /TRUST_PROXY_HOPS/);
  assert.doesNotMatch(issues, /private-password|private-service-key/);
  assert.equal(proxyHops({}), 0);
  assert.equal(proxyHops({ TRUST_PROXY_HOPS: "1" }), 1);
});
test("Banco em produção: parâmetros da URL não desabilitam certificado/hostname e conexão inválida não vaza senha", () => {
  const options = databaseOptions({
    DATABASE_URL:
      "postgres://postgres:fictitious@db.invalid/postgres?sslmode=require&uselibpqcompat=true&application_name=ficha",
    DB_SSL: "true",
  });
  assert.deepEqual(options.ssl, { rejectUnauthorized: true });
  assert.equal(
    new URL(options.connectionString!).searchParams.has("sslmode"),
    false,
  );
  assert.equal(
    new URL(options.connectionString!).searchParams.get("application_name"),
    "ficha",
  );
  assert.throws(
    () =>
      databaseOptions({
        DATABASE_URL: "private-password not a url",
        DB_SSL: "true",
      }),
    (e) =>
      (e as Error).message.includes("DATABASE_URL inválida") &&
      !(e as Error).message.includes("private-password"),
  );
});
test("Navegador: imagem compilada carrega chave pública no servidor, recusa chave administrativa e falha sem habilitar login", async () => {
  let calls = 0;
  const fetcher = (async (url: any, options: any) => {
    calls++;
    assert.equal(url, "/api/public-config");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal);
    return new Response(JSON.stringify(pub), { status: 200 });
  }) as typeof fetch;
  assert.deepEqual(await loadPublicAuth(fetcher), pub);
  assert.equal(calls, 1);
  assert.equal(
    await loadPublicAuth(
      (async () =>
        new Response(
          JSON.stringify({ ...pub, supabaseAnonKey: jwt("service_role") }),
        )) as any,
    ),
    null,
  );
  assert.equal(
    await loadPublicAuth((async () => {
      throw Error("network offline");
    }) as any),
    null,
  );
  assert.equal(
    await loadPublicAuth(
      (async () => new Response("{}", { status: 503 })) as any,
    ),
    null,
  );
});
test("Equipe na mesma internet: limite é por perfil autenticado e o proxy tem configuração explícita", async () => {
  const app = express();
  app.set("trust proxy", 1);
  app.use((req, res, next) => {
    res.locals.user = { id: req.headers["x-test-actor"] };
    next();
  });
  app.use(employeeLimiter(2));
  app.get("/", (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.on("listening", r));
  try {
    const url = "http://127.0.0.1:" + (server.address() as any).port;
    const get = (actor: string) =>
      fetch(url, {
        headers: { "x-test-actor": actor, "X-Forwarded-For": "203.0.113.10" },
      });
    assert.equal((await get("employee-a")).status, 200);
    assert.equal((await get("employee-a")).status, 200);
    assert.equal((await get("employee-a")).status, 429);
    const other = await get("employee-b");
    assert.equal(other.status, 200);
    assert.equal((await other.json()).ip, "203.0.113.10");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
test("Reinicialização: espera tarefa em andamento, não inicia outra e não sobrepõe execuções da fila", async () => {
  let done!: () => void,
    started!: () => void,
    calls = 0;
  const begun = new Promise<void>((r) => (started = r)),
    release = new Promise<void>((r) => (done = r));
  const stop = poller(async () => {
    calls++;
    started();
    await release;
  }, 5);
  await begun;
  await wait(20);
  assert.equal(calls, 1);
  let stopped = false;
  const stopping = stop().then(() => {
    stopped = true;
  });
  await wait(10);
  assert.equal(stopped, false);
  done();
  await stopping;
  await wait(15);
  assert.equal(calls, 1);
  assert.equal(stopped, true);
});
