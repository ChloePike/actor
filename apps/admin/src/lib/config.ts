import type { ConfigSaved } from "@app/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi } from "./api.ts";

/** Effective values (stored, else default) of config keys, for the dedicated editors that replace raw JSON. */
export function useConfigValues<T extends Record<string, unknown>>(keys: Array<keyof T & string>) {
  return useQuery({
    queryKey: ["config-values", ...keys],
    queryFn: async () => (await adminApi<{ values: T }>("/config-values", { query: { keys: keys.join(",") } })).values,
  });
}

/** The shipped defaults of config keys (what "reset to default" restores) */
export function useConfigDefaults<T extends Record<string, unknown>>(keys: Array<keyof T & string>) {
  return useQuery({
    queryKey: ["config-defaults", ...keys],
    queryFn: async () => (await adminApi<{ defaults: T }>("/config-values", { query: { keys: keys.join(",") } })).defaults,
    staleTime: Infinity,
  });
}

/** Saves one key; applies without a deploy (ConfigCache) and is written to the audit log with before and after. */
export function useSaveConfig(onSaved?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) => adminApi(`/config/${encodeURIComponent(key)}`, { method: "PUT", body: { value } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["config-values"] });
      void qc.invalidateQueries({ queryKey: ["config"] });
      void qc.invalidateQueries({ queryKey: ["config-saved"] });
      void qc.invalidateQueries({ queryKey: ["series", "rules"] });
      onSaved?.();
    },
  });
}

/** The latest audited change of any of the keys, for a page header's "last saved" line */
export function useLastSaved(keys: readonly string[], enabled = true) {
  return useQuery({
    queryKey: ["config-saved", ...keys],
    queryFn: async () => (await adminApi<{ saved: ConfigSaved | null }>("/config/saved", { query: { keys: keys.join(",") } })).saved,
    enabled,
  });
}

/** UTC day string of a timestamp, as the API's daily aggregates use */
export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
