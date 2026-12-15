import { USERNAME_RE, type AdminCharacterRow, type Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, SearchField, Sheet, Switch, Tag, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { date, money } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useRole } from "../lib/session.tsx";

const FILTERS = ["all", "official", "user", "paused", "over_budget"] as const;
type Filter = (typeof FILTERS)[number];
const name = (a: { id: string; username: string | null }) => (a.username ? `@${a.username}` : a.id);

/** Every Character with its owner and today's generation cost; staff pause auto-production and mark official ones. */
export default function Characters() {
  const t = useT();
  const locale = useLocale();
  const role = useRole();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const filter = (FILTERS as readonly string[]).includes(params.get("filter") ?? "") ? (params.get("filter") as Filter) : "all";
  const search = useDebounced(q.trim());
  const list = usePaged(["characters", search, filter], (cursor) => adminApi<Page<AdminCharacterRow>>("/characters", { query: { q: search, filter, cursor } }));
  const [creating, setCreating] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["characters"] });
  const pause = useMutation({ mutationFn: (r: AdminCharacterRow) => adminApi(`/characters/${r.id}/paused`, { method: "PUT", body: { paused: r.pausedAt === null } }), onSuccess: refresh });
  const official = useMutation({ mutationFn: (r: AdminCharacterRow) => adminApi(`/characters/${r.id}/official`, { method: "PUT", body: { official: !r.official } }), onSuccess: refresh });
  const set = (next: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ q, filter, ...next }).filter(([, v]) => v && v !== "all")), { replace: true });

  return (
    <>
      <PageHeader title="admin.nav.characters">
        {role === "admin" ? <Button size="sm" onClick={() => setCreating(true)}>{t("admin.char.newOfficial")}</Button> : null}
      </PageHeader>
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.char.search")} value={q} onChange={(v) => set({ q: v })} />
        {FILTERS.map((f) => <Chip key={f} selected={filter === f} onClick={() => set({ filter: f })}>{t(`admin.char.filter.${f}`)}</Chip>)}
      </div>
      <ErrorLine error={pause.error ?? official.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="sparkle" title="admin.char.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "name",
                  header: t("admin.col.character"),
                  render: (r) => (
                    <div>
                      <Link to={`/accounts?id=${r.id}`} className="adm-strong">{r.displayName}</Link>
                      <div className="muted">{name(r)}</div>
                    </div>
                  ),
                },
                { key: "owner", header: t("admin.account.owner"), render: (r) => (r.owner ? <Link to={`/accounts?id=${r.owner.id}`}>{name(r.owner)}</Link> : "-") },
                { key: "followers", header: t("admin.col.followers"), align: "end", render: (r) => r.followers.toLocaleString(locale) },
                { key: "posts", header: t("admin.char.postsPerDay"), align: "end", render: (r) => r.postsPerDay },
                {
                  key: "cost",
                  header: t("admin.char.costToday"),
                  align: "end",
                  render: (r) => (r.overBudget ? <Tag strong>{money(r.costToday, "USD", locale)}</Tag> : money(r.costToday, "USD", locale)),
                },
                {
                  key: "state",
                  header: t("admin.col.status"),
                  render: (r) => (
                    <div className="row" style={{ gap: 4 }}>
                      {r.status !== "active" ? <Tag strong>{t(`admin.status.${r.status}`)}</Tag> : null}
                      {r.pausedAt !== null ? <Tag strong>{t("admin.char.paused")}</Tag> : null}
                      {r.official ? <Tag>{t("admin.char.official")}</Tag> : null}
                      {r.publishMode === "agency" ? <Tag>{t("admin.char.agency")}</Tag> : null}
                    </div>
                  ),
                },
                { key: "created", header: t("admin.col.created"), render: (r) => date(r.createdAt, locale) },
                {
                  key: "actions",
                  header: "",
                  align: "end",
                  render: (r) => (
                    <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
                      <Button size="sm" variant="secondary" disabled={pause.isPending} onClick={() => pause.mutate(r)}>{t(r.pausedAt === null ? "admin.char.pause" : "admin.char.resume")}</Button>
                      {role === "admin" ? <Switch label={t("admin.char.official")} checked={r.official} disabled={official.isPending} onChange={() => official.mutate(r)} /> : null}
                    </div>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      <p className="muted adm-section">{t("admin.char.pauseNote")}</p>
      {creating ? <OfficialForm onClose={() => setCreating(false)} onSaved={() => { setCreating(false); refresh(); }} /> : null}
    </>
  );
}

function OfficialForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [f, setF] = useState({ username: "", displayName: "", bio: "", persona: "", greeting: "", nsfw: false });
  const valid = USERNAME_RE.test(f.username) && f.displayName.trim() && f.persona.trim();
  const save = useMutation({ mutationFn: () => adminApi("/characters", { method: "POST", body: f }), onSuccess: onSaved });
  return (
    <Sheet title={t("admin.char.newOfficial")} onClose={onClose}>
      <div className="adm-form">
        <p className="muted" style={{ margin: 0 }}>{t("admin.char.officialHint")}</p>
        <TextField label={t("admin.char.username")} value={f.username} onChange={(username) => setF({ ...f, username: username.toLowerCase().replace(/^@/, "") })} />
        <TextField label={t("admin.char.displayName")} value={f.displayName} onChange={(displayName) => setF({ ...f, displayName })} />
        <TextField label={t("admin.char.bio")} value={f.bio} onChange={(bio) => setF({ ...f, bio })} multiline />
        <TextField label={t("admin.char.persona")} value={f.persona} onChange={(persona) => setF({ ...f, persona })} multiline />
        <TextField label={t("admin.char.greeting")} value={f.greeting} onChange={(greeting) => setF({ ...f, greeting })} multiline />
        <div className="adm-check">
          <span>NSFW</span>
          <Switch label="NSFW" checked={f.nsfw} onChange={(nsfw) => setF({ ...f, nsfw })} />
        </div>
        <ErrorLine error={save.error} />
        <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </Sheet>
  );
}
