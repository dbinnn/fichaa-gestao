export interface PublicAuthConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}
// Public browser keys only. Administrative keys must never enter the browser.
export function publicSupabaseKey(key: unknown): key is string {
  if (typeof key !== "string") return false;
  if (/^sb_publishable_[A-Za-z0-9_-]{10,}$/.test(key)) return true;
  if (key.startsWith("sb_secret_")) return false;
  try {
    const parts = key.split(".");
    if (parts.length !== 3) return false;
    const data = JSON.parse(
      atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    return data.role === "anon";
  } catch {
    return false;
  }
}
export function validPublicAuth(value: unknown): value is PublicAuthConfig {
  const c = value as PublicAuthConfig;
  if (!c || !publicSupabaseKey(c.supabaseAnonKey)) return false;
  try {
    const url = new URL(c.supabaseUrl);
    return (
      ["https:", "http:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    );
  } catch {
    return false;
  }
}
