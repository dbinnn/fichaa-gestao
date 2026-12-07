import { accessSync, constants } from "node:fs";
import {
  validPublicAuth,
  type PublicAuthConfig,
} from "../shared/public-auth.js";
type Environment = Record<string, string | undefined>;
export function publicAuthConfig(
  env: Environment = process.env,
): PublicAuthConfig | null {
  const key =
    [env.SUPABASE_ANON_KEY, env.VITE_SUPABASE_ANON_KEY].find(
      (value) => value && !/^SUBSTITUA/.test(value),
    ) || "";
  const config = {
    supabaseUrl: env.SUPABASE_URL || env.VITE_SUPABASE_URL || "",
    supabaseAnonKey: key,
  };
  return validPublicAuth(config) &&
    config.supabaseAnonKey !== env.SUPABASE_SERVICE_ROLE_KEY
    ? config
    : null;
}
export function proxyHops(env: Environment = process.env) {
  const raw = env.TRUST_PROXY_HOPS;
  if (raw === undefined || raw === "") return 0;
  if (!/^\d$/.test(raw) || Number(raw) > 5)
    throw Error("TRUST_PROXY_HOPS deve ser um inteiro entre 0 e 5.");
  return Number(raw);
}
export function productionIssues(env: Environment = process.env) {
  const issues: string[] = [];
  for (const key of [
    "DATABASE_URL",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
  ])
    if (!env[key] || /SUBSTITUA|SEU_HOST|SEU_PROJETO/.test(env[key]!))
      issues.push("Configure " + key + " no servidor.");
  const browser = publicAuthConfig(env);
  if (!browser)
    issues.push(
      "Configure SUPABASE_ANON_KEY com a chave pública anon/publishable; chaves administrativas não podem ser usadas no navegador.",
    );
  else if (!browser.supabaseUrl.startsWith("https://"))
    issues.push("SUPABASE_URL deve usar HTTPS em produção.");
  if (env.DB_SSL !== "true") issues.push("DB_SSL deve ser true em produção.");
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === "0")
    issues.push("A verificação TLS precisa permanecer habilitada.");
  const site = env.APP_URL || env.RENDER_EXTERNAL_URL;
  if (site) {
    try {
      const u = new URL(site);
      if (
        u.protocol !== "https:" ||
        u.username ||
        u.password ||
        u.search ||
        u.hash
      )
        throw Error();
    } catch {
      issues.push("APP_URL deve ser o endereço HTTPS do site.");
    }
  }
  try {
    proxyHops(env);
  } catch (e) {
    issues.push((e as Error).message);
  }
  if (env.DATABASE_URL) {
    try {
      const url = new URL(env.DATABASE_URL);
      if (!["postgres:", "postgresql:"].includes(url.protocol)) throw Error();
      if (url.searchParams.get("sslmode") === "disable")
        issues.push("DATABASE_URL não pode desabilitar TLS.");
    } catch {
      issues.push("DATABASE_URL deve ser uma URL PostgreSQL válida.");
    }
  }
  if (env.NODE_EXTRA_CA_CERTS) {
    try {
      accessSync(env.NODE_EXTRA_CA_CERTS, constants.R_OK);
    } catch {
      issues.push(
        "O arquivo indicado em NODE_EXTRA_CA_CERTS não está disponível para leitura.",
      );
    }
  }
  return issues;
}
