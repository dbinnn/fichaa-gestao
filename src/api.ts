import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { loadPublicAuth } from "./auth-config";
export let configured = false;
export let auth: SupabaseClient | null = null;
export async function initializeAuth() {
  const config = await loadPublicAuth(fetch);
  try {
    auth = config
      ? createClient(config.supabaseUrl, config.supabaseAnonKey)
      : null;
  } catch {
    auth = null;
  }
  configured = !!auth;
}
export async function api(route: string, options: RequestInit = {}) {
  const { data } = await auth!.auth.getSession();
  const headers = new Headers(options.headers);
  headers.set("Authorization", "Bearer " + data.session?.access_token);
  if (options.body && !(options.body instanceof FormData))
    headers.set("Content-Type", "application/json");
  const res = await fetch("/api" + route, { ...options, headers });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw Object.assign(
      Error(body.error || "Falha na comunicação. Tente novamente."),
      {
        status: res.status,
        retryAfter: Number(res.headers.get("Retry-After") || 60),
      },
    );
  }
  return [
    "application/pdf",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ].some((type) => res.headers.get("content-type")?.includes(type))
    ? res.blob()
    : res.json();
}
