import type { ConfigEntry } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, Sheet, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { SavedMeta } from "../components/SavedMeta.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useShortDate } from "../lib/format.ts";

function parseJson(s: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(s) };
  } catch {
    return { ok: false };
  }
}

/** Runtime config (prices, quotas, rules). Saving applies without a deploy. */
export default function Config() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["config"], queryFn: () => adminApi<{ items: ConfigEntry[] }>("/config") });
  const [editing, setEditing] = useState<{ key: string; value: string; isNew: boolean } | null>(null);
  const parsed = editing ? parseJson(editing.value) : null;
  const save = useMutation({
    mutationFn: (e: { key: string; value: unknown }) => adminApi(`/config/${encodeURIComponent(e.key)}`, { method: "PUT", body: { value: e.value } }),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ["config"] });
      void qc.invalidateQueries({ queryKey: ["config-saved"] });
    },
  });
  const pretty = (v: string) => JSON.stringify(JSON.parse(v), null, 2);
  return (
    <>
      <PageHeader meta={<SavedMeta />}>
        <Button size="sm" onClick={() => { save.reset(); setEditing({ key: "", value: "", isNew: true }); }}>{t("admin.config.new")}</Button>
      </PageHeader>
      <QueryView query={q} skeleton={<TableSkeleton />} isEmpty={(d) => !d.items.length} empty={<Empty icon="settings" title="admin.config.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(r) => r.key}
              onRowClick={(r) => { save.reset(); setEditing({ key: r.key, value: pretty(r.value), isNew: false }); }}
              columns={[
                { key: "key", header: t("admin.config.key"), render: (r) => <span className="adm-mono">{r.key}</span> },
                { key: "value", header: t("admin.config.value"), render: (r) => <span className="adm-mono">{r.value.length > 120 ? `${r.value.slice(0, 120)}...` : r.value}</span> },
                { key: "updated", header: t("admin.config.updated"), render: (r) => short(r.updatedAt) },
              ]}
            />
          </div>
        )}
      </QueryView>
      {editing ? (
        <Sheet title={editing.isNew ? t("admin.config.new") : editing.key} onClose={() => setEditing(null)}>
          <div className="adm-form">
            {editing.isNew ? <TextField label={t("admin.config.key")} value={editing.key} onChange={(key) => setEditing({ ...editing, key })} /> : null}
            <TextField label={t("admin.config.value")} hint="JSON" value={editing.value} error={editing.value && !parsed?.ok ? t("admin.config.invalidJson") : undefined} onChange={(value) => setEditing({ ...editing, value })} multiline />
            <ErrorLine error={save.error} />
            <Button block disabled={!editing.key || !parsed?.ok || save.isPending} onClick={() => parsed?.ok && save.mutate({ key: editing.key, value: parsed.value })}>{t("common.save")}</Button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
