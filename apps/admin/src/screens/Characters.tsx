import { USERNAME_RE, type AdminCharacterRow, type Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { money } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";
import { Avatar, Badge, Button, FormRow, IconButton, Modal, NameLine, RowActions, SearchInput, SegmentedControl, Table, TextField, Toggle, Toolbar } from "../ui/index.ts";

const FILTERS = ["all", "official", "user", "paused", "over_budget"] as const;
type Filter = (typeof FILTERS)[number];
const name = (a: { id: string; username: string | null }) => (a.username ? `@${a.username}` : a.id);

/** Every Character with its owner and today's generation cost; staff pause auto-production and mark official ones. */
export default function Characters() {
  const t = useT();
  const locale = useLocale();
  const curation = useCan("curation");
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
      <PageHeader>
        {curation ? <Button size="sm" icon="add" onClick={() => setCreating(true)}>{t("admin.char.newOfficial")}</Button> : null}
      </PageHeader>
      <Toolbar>
        <SearchInput placeholder={t("admin.char.search")} value={q} onChange={(v) => set({ q: v })} />
        <SegmentedControl items={FILTERS.map((f) => ({ key: f, label: t(`admin.char.filter.${f}`) }))} value={filter} onChange={(f) => set({ filter: f })} />
      </Toolbar>
      <ErrorLine error={pause.error ?? official.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="characters" title="admin.char.empty" />}>
        {(rows) => (
          <div>
            <Table
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "name",
                  header: t("admin.col.character"),
                  render: (r) => (
                    <Link to={`/accounts?id=${r.id}`} className="adm-who" title={name(r)}>
                      <Avatar size={22} name={r.displayName} />
                      <NameLine name={r.displayName} ai />
                    </Link>
                  ),
                },
                { key: "owner", header: t("admin.account.owner"), render: (r) => (r.official ? t("admin.char.official") : r.owner ? <Link to={`/accounts?id=${r.owner.id}`}>{name(r.owner)}</Link> : "—") },
                { key: "followers", header: t("admin.col.followers"), align: "end", render: (r) => r.followers.toLocaleString(locale) },
                {
                  key: "posts",
                  header: t("admin.char.production"),
                  render: (r) => (r.publishMode === "agency" ? t("admin.char.agency") : r.postsPerDay ? t("admin.char.selfDaily", { n: r.postsPerDay }) : t("admin.char.selfOff")),
                },
                { key: "cost", header: t("admin.char.costToday"), align: "end", render: (r) => money(r.costToday, "USD", locale) },
                {
                  key: "state",
                  header: t("admin.col.status"),
                  render: (r) =>
                    r.status !== "active" ? <Badge tone="danger">{t(`admin.status.${r.status}`)}</Badge>
                    : r.pausedAt !== null ? <Badge tone="warning">{t("admin.char.paused")}</Badge>
                    : r.overBudget ? <Badge tone="warning">{t("admin.char.overBudget")}</Badge>
                    : <Badge tone="success">{t("admin.char.running")}</Badge>,
                },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  align: "end",
                  render: (r) => (
                    <RowActions>
                      <IconButton icon={r.pausedAt === null ? "pause" : "play"} size="sm" label={t(r.pausedAt === null ? "admin.char.pause" : "admin.char.resume")} disabled={pause.isPending} onClick={() => pause.mutate(r)} />
                      {curation ? <IconButton icon="creators" size="sm" label={t(r.official ? "admin.char.unsetOfficial" : "admin.char.setOfficial")} disabled={official.isPending} onClick={() => official.mutate(r)} /> : null}
                    </RowActions>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      <p className="adm-note">{t("admin.char.pauseNote")}</p>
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
    <Modal title={t("admin.char.newOfficial")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button></>}>
        <p className="muted">{t("admin.char.officialHint")}</p>
        <TextField label={t("admin.char.username")} value={f.username} onChange={(username) => setF({ ...f, username: username.toLowerCase().replace(/^@/, "") })} />
        <TextField label={t("admin.char.displayName")} value={f.displayName} onChange={(displayName) => setF({ ...f, displayName })} />
        <TextField label={t("admin.char.bio")} value={f.bio} onChange={(bio) => setF({ ...f, bio })} multiline />
        <TextField label={t("admin.char.persona")} value={f.persona} onChange={(persona) => setF({ ...f, persona })} multiline />
        <TextField label={t("admin.char.greeting")} value={f.greeting} onChange={(greeting) => setF({ ...f, greeting })} multiline />
        <FormRow label="NSFW"><Toggle label="NSFW" checked={f.nsfw} onChange={(nsfw) => setF({ ...f, nsfw })} /></FormRow>
        <ErrorLine error={save.error} />
    </Modal>
  );
}
