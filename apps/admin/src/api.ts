/** Admin API client. The API lives on the main site origin; the token is pasted in or obtained via sign-in there. */
const ORIGIN = import.meta.env.VITE_API_ORIGIN ?? "";

export function token(): string {
  return sessionStorage.getItem("admin_token") ?? "";
}

export async function adminApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${ORIGIN}/api/v1/admin${path}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${token()}`, ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) throw new Error(`${res.status}`);
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}
