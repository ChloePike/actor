import type { CostAlertView, CostBudget, CostReport, ModelPrice } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, DataTable, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Bars, Stat, useDayRange } from "../components/Charts.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { DashSkeleton, ErrorLine, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useCan } from "../lib/session.tsx";
import { useConfigValues } from "../lib/config.ts";
import { diffValues, type Change } from "../components/ChangeConfirm.tsx";
import { PageSave, usePageEdit } from "../components/PageSave.tsx";
import { money } from "../lib/format.ts";
import { CostAlerts } from "./Dashboard.tsx";

interface Route { provider: string; model: string; hedge?: string; timeoutMs?: number }
const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
const okNum = (s: string) => s.trim() === "" || (Number.isFinite(Number(s)) && Number(s) >= 0);

/** Generation cost per purpose and model (daily aggregates written by the jobs Worker), budgets, routes and unit prices. */
export default function Costs() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const canPause = useCan("characters");
  const { from, to, picker } = useDayRange(92);
  const q = useQuery({ queryKey: ["costs", from, to], queryFn: () => adminApi<CostReport>("/costs", { query: { from: from!, to: to! } }), enabled: !!from });
  const usd = (c: number) => money(c, "USD", locale);
  const n = (v: number) => v.toLocaleString(locale);
  const pct = (v: number) => v.toLocaleString(locale, { style: "percent", maximumFractionDigits: 0 });
  const dismiss = useMutation({
    mutationFn: (a: CostAlertView) => adminApi(`/costs/alerts/${a.day}/${a.scope === "total" ? "total" : a.character!.id}/dismiss`, { method: "POST" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["costs"] }),
  });
  const pause = useMutation({
    mutationFn: (id: string) => adminApi(`/characters/${id}/paused`, { method: "PUT", body: { paused: true } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["characters"] }),
  });

  return (
    <>
      <PageHeader>
        {picker}
      </PageHeader>
      <QueryView query={q} skeleton={<DashSkeleton stats={5} />}>
        {(r) => {
          const total = r.daily.reduce((s, d) => s + d.cost, 0);
          const calls = r.daily.reduce((s, d) => s + d.calls, 0);
          return (
            <>
              <CostAlerts
                alerts={r.alerts}
                actions={(a) => (
                  <div className="row" style={{ gap: 8 }}>
                    {a.character && canPause ? <Button size="sm" variant="secondary" disabled={pause.isPending} onClick={() => pause.mutate(a.character!.id)}>{t("admin.char.pause")}</Button> : null}
                    <Button size="sm" variant="secondary" disabled={dismiss.isPending} onClick={() => dismiss.mutate(a)}>{t("admin.cost.dismiss")}</Button>
                  </div>
                )}
              />
              <ErrorLine error={dismiss.error ?? pause.error} />
              <div className="adm-stats">
                <Stat label={t("admin.cost.total")} value={usd(total)} />
                <Stat label={t("admin.cost.calls")} value={n(calls)} />
                <Stat label={t("admin.cost.perDau")} value={r.avgDau ? usd(total / r.daily.length / r.avgDau) : "—"} note={t("admin.cost.avgDau", { n: n(r.avgDau) })} />
                <Stat label={t("admin.cost.reuse")} value={r.assets.sent ? pct((r.assets.sent - r.assets.generated) / r.assets.sent) : "—"} note={t("admin.cost.reuseNote", { n: n(r.assets.sent) })} />
                <Stat label={t("admin.cost.hitRate")} value={r.assets.requests ? pct(r.assets.sent / r.assets.requests) : "—"} note={t("admin.cost.hitRateNote", { n: n(r.assets.requests) })} />
              </div>
              {r.daily.length > 1 ? (
                <div className="adm-grid2">
                  <Bars title={t("admin.cost.daily")} points={r.daily.map((d) => ({ label: d.day, value: d.cost }))} format={usd} />
                </div>
              ) : null}
              <section className="adm-section">
                <h2>{t("admin.cost.byRoute")}</h2>
                {r.byRoute.length ? (
                  <DataTable
                    rows={r.byRoute}
                    rowKey={(u) => `${u.purpose}:${u.model}`}
                    columns={[
                      { key: "purpose", header: t("admin.cost.purpose"), render: (u) => <span className="adm-mono">{u.purpose}</span> },
                      { key: "model", header: t("admin.cost.model"), render: (u) => <span className="adm-mono">{u.model}</span> },
                      { key: "calls", header: t("admin.cost.calls"), render: (u) => n(u.calls) },
                      { key: "failures", header: t("admin.cost.failures"), render: (u) => n(u.failures) },
                      { key: "in", header: t("admin.cost.inputTokens"), align: "end", render: (u) => n(u.inputTokens) },
                      { key: "out", header: t("admin.cost.outputTokens"), align: "end", render: (u) => n(u.outputTokens) },
                      { key: "cost", header: t("admin.cost.cost"), align: "end", render: (u) => usd(u.cost) },
                    ]}
                  />
                ) : <p className="muted">{t("admin.cost.noUsage")}</p>}
              </section>
              <section className="adm-section">
                <h2>{t("admin.cost.topCharacters")}</h2>
                {r.topCharacters.length ? (
                  <DataTable
                    rows={r.topCharacters}
                    rowKey={(c) => c.character.id}
                    columns={[
                      { key: "c", header: t("admin.col.character"), render: (c) => <Link to={`/accounts?id=${c.character.id}`}>{c.character.username ? `@${c.character.username}` : c.character.id}</Link> },
                      { key: "cost", header: t("admin.cost.cost"), align: "end", render: (c) => usd(c.cost) },
                    ]}
                  />
                ) : <p className="muted">{t("admin.cost.noUsage")}</p>}
              </section>
            </>
          );
        }}
      </QueryView>
      <PageSave>
        <BudgetEditor />
        <RoutesEditor />
        <PricesEditor />
      </PageSave>
    </>
  );
}

function BudgetEditor() {
  const t = useT();
  const q = useConfigValues<{ "ai.budget": CostBudget }>(["ai.budget"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.cost.budget")}</h2>
      <p className="adm-hint">{t("admin.cost.budgetHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={1} cols={2} />}>{(v) => <BudgetForm stored={v["ai.budget"]} />}</QueryView>
    </section>
  );
}

function BudgetForm({ stored }: { stored: CostBudget }) {
  const t = useT();
  const [draft, setDraft] = useState<{ daily: string; perCharacter: string } | null>(null);
  const d = draft ?? { daily: String(stored.dailyUsd), perCharacter: String(stored.perCharacterDailyUsd) };
  const valid = okNum(d.daily) && okNum(d.perCharacter);
  const value = { dailyUsd: Number(d.daily || 0), perCharacterDailyUsd: Number(d.perCharacter || 0) } satisfies CostBudget;
  const changes = valid ? diffValues(stored, value, (path) => t(path[0] === "dailyUsd" ? "admin.cost.dailyUsd" : "admin.cost.perCharacterUsd")) : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: [{ key: "ai.budget", value }], invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <div className="adm-bar">
      <span className="adm-wide"><TextField label={t("admin.cost.dailyUsd")} inputMode="numeric" value={d.daily} onChange={(daily) => setDraft({ ...d, daily })} /></span>
      <span className="adm-wide"><TextField label={t("admin.cost.perCharacterUsd")} inputMode="numeric" value={d.perCharacter} onChange={(perCharacter) => setDraft({ ...d, perCharacter })} /></span>
    </div>
  );
}

/** Model per purpose (`ai.models`, `ai.embed_models`); provider is a backend name ("workers-ai", "openai"). */
function RoutesEditor() {
  const t = useT();
  const q = useConfigValues<{ "ai.models": Record<string, Route>; "ai.embed_models": Record<string, Route> }>(["ai.models", "ai.embed_models"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.cost.routes")}</h2>
      <p className="adm-hint">{t("admin.cost.routesHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={6} cols={3} />}>{(v) => <RoutesTable stored={v} />}</QueryView>
    </section>
  );
}

function RoutesTable({ stored }: { stored: { "ai.models": Record<string, Route>; "ai.embed_models": Record<string, Route> } }) {
  const t = useT();
  const [draft, setDraft] = useState<Record<string, Record<string, Route>> | null>(null);
  const d: Record<string, Record<string, Route>> = draft ?? stored;
  const edit = (key: string, purpose: string, patch: Partial<Route>) => setDraft({ ...d, [key]: { ...d[key], [purpose]: { ...d[key]![purpose]!, ...patch } } });
  const rows = Object.entries(d).flatMap(([key, routes]) => Object.entries(routes).map(([purpose, route]) => ({ key, purpose, route })));
  const valid = rows.every((r) => r.route.provider.trim() && r.route.model.trim());
  const keys = ["ai.models", "ai.embed_models"] as const;
  const was: Record<string, Record<string, Route>> = stored;
  const changes = valid ? keys.flatMap((k) => diffValues(was[k], d[k], (path) => `${k === "ai.embed_models" ? "embed:" : ""}${path[0]} / ${path[1] === "provider" ? t("admin.cost.provider") : path[1] === "model" ? t("admin.cost.model") : path[1]}`)) : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: keys.filter((k) => diffValues(was[k], d[k], () => "").length).map((k) => ({ key: k, value: d[k] })), invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <DataTable
      rows={rows}
      rowKey={(r) => `${r.key}:${r.purpose}`}
      columns={[
        { key: "purpose", header: t("admin.cost.purpose"), render: (r) => <span className="adm-mono">{r.key === "ai.embed_models" ? `embed:${r.purpose}` : r.purpose}</span> },
        { key: "provider", header: t("admin.cost.provider"), render: (r) => <TextField label={t("admin.cost.provider")} value={r.route.provider} onChange={(provider) => edit(r.key, r.purpose, { provider })} /> },
        { key: "model", header: t("admin.cost.model"), render: (r) => <TextField label={t("admin.cost.model")} value={r.route.model} onChange={(model) => edit(r.key, r.purpose, { model })} /> },
      ]}
    />
  );
}

type PriceRow = { model: string; inputPerM: string; outputPerM: string; perCall: string };

/** `ai.prices`: USD per million input/output tokens, or per call; a provider's reported cost wins over these. */
function PricesEditor() {
  const t = useT();
  const q = useConfigValues<{ "ai.prices": Record<string, ModelPrice> }>(["ai.prices"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.cost.prices")}</h2>
      <p className="adm-hint">{t("admin.cost.pricesHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={4} />}>{(v) => <PricesTable stored={v["ai.prices"]} />}</QueryView>
    </section>
  );
}

function PricesTable({ stored }: { stored: Record<string, ModelPrice> }) {
  const t = useT();
  const [draft, setDraft] = useState<PriceRow[] | null>(null);
  const str = (x: number | undefined) => (x === undefined ? "" : String(x));
  const rows = draft ?? Object.entries(stored).map(([model, p]) => ({ model, inputPerM: str(p.inputPerM), outputPerM: str(p.outputPerM), perCall: str(p.perCall) }));
  const edit = (i: number, patch: Partial<PriceRow>) => setDraft(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const valid = rows.every((r) => r.model.trim() && okNum(r.inputPerM) && okNum(r.outputPerM) && okNum(r.perCall)) && new Set(rows.map((r) => r.model.trim())).size === rows.length;
  const value = Object.fromEntries(rows.map((r) => [r.model.trim(), Object.fromEntries(Object.entries({ inputPerM: num(r.inputPerM), outputPerM: num(r.outputPerM), perCall: num(r.perCall) }).filter(([, x]) => x !== undefined)) as ModelPrice]));
  const fieldName: Record<string, string> = { inputPerM: t("admin.cost.inputPerM"), outputPerM: t("admin.cost.outputPerM"), perCall: t("admin.cost.perCall") };
  const changes: Change[] = valid
    ? [
        ...Object.keys(stored).filter((m) => !(m in value)).map((m) => ({ label: m, from: "", to: "", mark: "removed" as const })),
        ...Object.keys(value).filter((m) => !(m in stored)).map((m) => ({ label: m, from: "", to: "", mark: "added" as const })),
        ...diffValues(Object.fromEntries(Object.entries(stored).filter(([m]) => m in value)), Object.fromEntries(Object.entries(value).filter(([m]) => m in stored)), (path) => `${path[0]} / ${fieldName[path[1]!] ?? path[1]}`),
      ]
    : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: [{ key: "ai.prices", value }], invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <>
      <DataTable
        rows={rows.map((r, i) => ({ ...r, i }))}
        rowKey={(r) => String(r.i)}
        columns={[
          { key: "model", header: t("admin.cost.model"), render: (r) => <TextField label={t("admin.cost.model")} value={r.model} onChange={(model) => edit(r.i, { model })} /> },
          { key: "in", header: t("admin.cost.inputPerM"), align: "end", render: (r) => <TextField label={t("admin.cost.inputPerM")} inputMode="numeric" value={r.inputPerM} onChange={(inputPerM) => edit(r.i, { inputPerM })} /> },
          { key: "out", header: t("admin.cost.outputPerM"), align: "end", render: (r) => <TextField label={t("admin.cost.outputPerM")} inputMode="numeric" value={r.outputPerM} onChange={(outputPerM) => edit(r.i, { outputPerM })} /> },
          { key: "call", header: t("admin.cost.perCall"), render: (r) => <TextField label={t("admin.cost.perCall")} inputMode="numeric" value={r.perCall} onChange={(perCall) => edit(r.i, { perCall })} /> },
          { key: "x", header: t("admin.col.actions"), render: (r) => <Button size="sm" variant="secondary" onClick={() => setDraft(rows.filter((_, j) => j !== r.i))}>{t("admin.remove")}</Button> },
        ]}
      />
      <div className="adm-bar">
        <Button variant="secondary" size="sm" onClick={() => setDraft([...rows, { model: "", inputPerM: "", outputPerM: "", perCall: "" }])}>{t("admin.cost.addModel")}</Button>
      </div>
    </>
  );
}
