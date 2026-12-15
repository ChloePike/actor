import "@app/ui/styles.css";
import { I18nProvider, useT } from "@app/i18n/react";
import { resolveLocale, type MessageKey } from "@app/i18n";
import { Button, MenuRow, Tabs, TextField } from "@app/ui";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { adminApi, token } from "./api.ts";

const qc = new QueryClient();

function ConfigPanel() {
  const t = useT();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["config"], queryFn: () => adminApi<{ items: Array<{ key: string; value: string; updated_at: number }> }>("/config") });
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const save = useMutation({ mutationFn: () => adminApi(`/config/${encodeURIComponent(key)}`, { method: "PUT", body: { value: JSON.parse(value) } }), onSuccess: () => client.invalidateQueries({ queryKey: ["config"] }) });
  return (
    <div className="stack" style={{ padding: 16, gap: 12 }}>
      {q.data?.items.map((c) => (
        <MenuRow key={c.key} description={c.value} onClick={() => { setKey(c.key); setValue(c.value); }}>{c.key}</MenuRow>
      ))}
      <TextField label={t("admin.config.key")} value={key} onChange={setKey} />
      <TextField label={t("admin.config.value")} hint="JSON" value={value} onChange={setValue} multiline />
      <Button onClick={() => save.mutate()} disabled={!key || save.isPending}>{t("common.save")}</Button>
    </div>
  );
}

function CreatorPanel() {
  const t = useT();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["creators"], queryFn: () => adminApi<{ items: Array<{ account_id: string; applied_at: number }> }>("/creator-applications") });
  const decide = useMutation({ mutationFn: (v: { id: string; approve: boolean }) => adminApi(`/creator-applications/${v.id}`, { method: "POST", body: { approve: v.approve } }), onSettled: () => client.invalidateQueries({ queryKey: ["creators"] }) });
  return (
    <div>
      {q.data?.items.map((a) => (
        <MenuRow key={a.account_id} description={new Date(a.applied_at).toLocaleString()} trailing={<span className="row"><Button size="sm" onClick={() => decide.mutate({ id: a.account_id, approve: true })}>{t("admin.approve")}</Button><Button size="sm" variant="secondary" onClick={() => decide.mutate({ id: a.account_id, approve: false })}>{t("admin.reject")}</Button></span>}>
          {a.account_id}
        </MenuRow>
      ))}
    </div>
  );
}

function ReportsPanel() {
  const t = useT();
  const client = useQueryClient();
  const q = useQuery({ queryKey: ["reports"], queryFn: () => adminApi<{ items: Array<{ id: string; subject: string; subject_id: string; reason: string }> }>("/reports") });
  const resolve = useMutation({ mutationFn: (v: { id: string; action: "actioned" | "dismissed" }) => adminApi(`/reports/${v.id}`, { method: "POST", body: { action: v.action } }), onSettled: () => client.invalidateQueries({ queryKey: ["reports"] }) });
  return (
    <div>
      {q.data?.items.map((r) => (
        <MenuRow key={r.id} description={r.reason} trailing={<span className="row"><Button size="sm" onClick={() => resolve.mutate({ id: r.id, action: "actioned" })}>{t("admin.action")}</Button><Button size="sm" variant="secondary" onClick={() => resolve.mutate({ id: r.id, action: "dismissed" })}>{t("admin.dismiss")}</Button></span>}>
          {r.subject}: {r.subject_id}
        </MenuRow>
      ))}
    </div>
  );
}

function VerificationPanel() {
  const t = useT();
  const [id, setId] = useState("");
  const set = useMutation({ mutationFn: (verified: "blue" | "gold" | null) => adminApi(`/accounts/${id}/verified`, { method: "PUT", body: { verified } }) });
  return (
    <div className="stack" style={{ padding: 16, gap: 12 }}>
      <TextField label={t("admin.accountId")} value={id} onChange={setId} />
      <div className="row">
        <Button onClick={() => set.mutate("gold")} disabled={!id}>{t("badge.gold")}</Button>
        <Button variant="secondary" onClick={() => set.mutate("blue")} disabled={!id}>{t("badge.verified")}</Button>
        <Button variant="secondary" onClick={() => set.mutate(null)} disabled={!id}>{t("admin.removeBadge")}</Button>
      </div>
    </div>
  );
}

const PANELS: Array<[MessageKey, () => React.ReactNode]> = [
  ["admin.tabs.config", ConfigPanel],
  ["admin.tabs.creators", CreatorPanel],
  ["admin.tabs.reports", ReportsPanel],
  ["admin.tabs.verification", VerificationPanel],
];

function App() {
  const t = useT();
  const [tab, setTab] = useState(0);
  const [tok, setTok] = useState(token());
  if (!tok)
    return (
      <div className="stack" style={{ maxWidth: 420, margin: "80px auto", padding: 16 }}>
        <TextField label={t("admin.token")} value={tok} onChange={(v) => { sessionStorage.setItem("admin_token", v); setTok(v); }} />
      </div>
    );
  const Panel = PANELS[tab]![1];
  return (
    <div style={{ maxWidth: 960, margin: "0 auto" }}>
      <Tabs items={PANELS.map(([k]) => t(k))} active={tab} onChange={setTab} />
      <Panel />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <I18nProvider locale={resolveLocale(navigator.language)}>
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    </I18nProvider>
  </StrictMode>,
);
