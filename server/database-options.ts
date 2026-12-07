import type { ClientConfig } from "pg";
// URL SSL parameters can override pg's explicit ssl option. Keep certificate and
// hostname verification enabled; the office's extra CA uses NODE_EXTRA_CA_CERTS.
export function databaseOptions(
  env: Record<string, string | undefined> = process.env,
): ClientConfig {
  let connectionString = env.DATABASE_URL;
  const tls = env.DB_SSL === "true";
  if (tls && connectionString) {
    let url: URL;
    try {
      url = new URL(connectionString);
    } catch {
      throw Error(
        "DATABASE_URL inválida. Confira a conexão PostgreSQL no servidor.",
      );
    }
    for (const key of [
      "ssl",
      "sslmode",
      "sslcert",
      "sslkey",
      "sslrootcert",
      "uselibpqcompat",
      "sslnegotiation",
    ])
      url.searchParams.delete(key);
    connectionString = url.toString();
  }
  return {
    connectionString,
    ssl: tls ? { rejectUnauthorized: true } : undefined,
    connectionTimeoutMillis: 10000,
  };
}
