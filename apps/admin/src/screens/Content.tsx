import { FEATURED_PLACEMENTS, FEATURED_SUBJECT, RANKED_CHARTS, type AdminContentKind, type AdminContentRow, type ChartEntryView, type ChartHiddenView, type RankedChart, type FeaturedPlacement, type FeaturedSlotView, type FeaturedSubject, type Page } from "@app/contracts";
import { ConfirmButton } from "../components/Confirm.tsx";
import { useLocale, useT } from "@app/i18n/react";
import { Avatar, Button, Chip, DataTable, SearchField, Switch, Tag, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { PageSave, usePageEdit } from "../components/PageSave.tsx";
import { type Change } from "../components/ChangeConfirm.tsx";
import { DramaCategories } from "../components/DramaCategories.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime, useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";

const KINDS: AdminContentKind[] = ["post", "short", "story", "series"];
const FILTERS = ["all", "nsfw", "removed"] as const;
const DAY = 86_400_000;

/** Content search with NSFW and removal fixes (moderators too); featured slots, charts and drama categories (admins). */
export default function Content() {
  const { tab } = useParams();
  return (
    <>
      <PageHeader />
      <PageSave>{tab === "featured" ? <Featured /> : tab === "charts" ? <Charts /> : tab === "categories" ? <DramaCategories /> : <Search />}</PageSave>
    </>
  );
}

function Search() {
  const t = useT();
  const locale = useLocale();
  const short = useShortDate();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const kind = (KINDS as string[]).includes(params.get("kind") ?? "") ? (params.get("kind") as AdminContentKind) : "post";
  const filter = (FILTERS as readonly string[]).includes(params.get("filter") ?? "") ? (params.get("filter") as (typeof FILTERS)[number]) : "all";
  const q = params.get("q") ?? "";
  const search = useDebounced(q.trim());
  const list = usePaged(["content", kind, filter, search], (cursor) => adminApi<Page<AdminContentRow>>("/content", { query: { kind, filter, q: search, cursor } }));
  const set = (next: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ kind, filter, q, ...next }).filter(([, v]) => v)), { replace: true });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["content"] });
  const navigate = useNavigate();
  const curate = useCan("curation");
  const standing = useCan("standing");
  // Shorts and series feature on explore as themselves; a Short is a post there
  const feature = (r: AdminContentRow) => navigate(`/content/featured?${new URLSearchParams({ placement: r.kind === "series" ? "drama" : "explore", subject: r.kind === "series" ? "series" : "post", ref: r.id })}`);
  const nsfw = useMutation({ mutationFn: (r: AdminContentRow) => adminApi(`/content/${r.kind}/${r.id}/nsfw`, { method: "PUT", body: { nsfw: !r.nsfw } }), onSuccess: refresh });
  const removal = useMutation({ mutationFn: (r: AdminContentRow) => adminApi(`/content/${r.kind === "short" ? "post" : r.kind}/${r.id}`, { method: "POST", body: { action: r.removed ? "restore" : "remove" } }), onSuccess: refresh });
  return (
    <>
      <div className="adm-toolbar">
        <SearchField placeholder={t("admin.content.search")} value={q} onChange={(v) => set({ q: v })} />
        {KINDS.map((k) => <Chip key={k} selected={kind === k} onClick={() => set({ kind: k })}>{t(`admin.content.kind.${k}`)}</Chip>)}
        {FILTERS.map((f) => <Chip key={f} selected={filter === f} onClick={() => set({ filter: f })}>{t(`admin.content.filter.${f}`)}</Chip>)}
      </div>
      <ErrorLine error={nsfw.error ?? removal.error} />
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="search" title="admin.content.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(r) => r.id}
              columns={[
                {
                  key: "text",
                  header: t("admin.content.text"),
                  render: (r) => (
                    <span className="adm-thumbline" title={r.id}>
                      {r.mediaUrl ? <a href={r.mediaUrl} target="_blank" rel="noreferrer" className="adm-thumb" style={{ backgroundImage: `url("${r.mediaUrl}")` }} aria-label={t("admin.content.media")} /> : null}
                      <span className="adm-ellipsis">{r.text || (r.mediaUrl ? t("admin.content.media") : "—")}</span>
                    </span>
                  ),
                },
                { key: "author", header: t("admin.col.author"), render: (r) => (r.author ? <Link to={`/accounts?id=${r.author.id}`}>{r.author.username ? `@${r.author.username}` : r.author.id}</Link> : "—") },
                { key: "kind", header: t("admin.col.kind"), render: (r) => t(`admin.content.kind.${r.kind}`) },
                {
                  key: "marks",
                  header: t("admin.content.marks"),
                  render: (r) => (
                    <span className="row" style={{ gap: 6 }}>
                      <Tag>{r.nsfw ? "NSFW" : t("admin.content.noMark")}</Tag>
                      {r.removed ? <Tag strong>{t("admin.content.removed")}</Tag> : null}
                    </span>
                  ),
                },
                { key: "views", header: t("admin.content.views"), align: "end", render: (r) => r.views.toLocaleString(locale) },
                { key: "created", header: t("admin.col.created"), render: (r) => short(r.createdAt) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (r) => (
                    <div className="row">
                      {r.removed ? <Button size="sm" variant="secondary" disabled={removal.isPending} onClick={() => removal.mutate(r)}>{t("admin.content.restore")}</Button> : <ConfirmButton size="sm" variant="secondary" disabled={removal.isPending} label={t("admin.content.remove")} title={t("admin.confirm.takeDown.title")} text={t("admin.confirm.takeDown.text")} onConfirm={() => removal.mutate(r)} />}
                      <Button size="sm" variant="secondary" disabled={nsfw.isPending} onClick={() => nsfw.mutate(r)}>{t(r.nsfw ? "admin.content.unmarkNsfw" : "admin.content.markNsfw")}</Button>
                      {curate && !r.removed && r.kind !== "story" ? <Button size="sm" variant="secondary" onClick={() => feature(r)}>{t("admin.content.feature")}</Button> : null}
                      {standing && r.author ? <Button size="sm" variant="secondary" onClick={() => navigate(`/accounts?id=${r.author!.id}`)}>{t("admin.content.banAuthor")}</Button> : null}
                    </div>
                  ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
    </>
  );
}

function Featured() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const initial = (FEATURED_PLACEMENTS as readonly string[]).includes(params.get("placement") ?? "") ? (params.get("placement") as FeaturedPlacement) : "home";
  const [placement, setPlacement] = useState<FeaturedPlacement>(initial);
  const q = useQuery({ queryKey: ["featured", placement], queryFn: () => adminApi<{ items: FeaturedSlotView[] }>("/featured", { query: { placement } }) });
  const subjects = FEATURED_SUBJECT[placement];
  const [subject, setSubject] = useState<FeaturedSubject>(subjects.find((x) => x === params.get("subject")) ?? subjects[0]!);
  const [ref, setRef] = useState(params.get("ref") ?? "");
  const [weight, setWeight] = useState("100");
  const [days, setDays] = useState("7");
  const refresh = () => void qc.invalidateQueries({ queryKey: ["featured", placement] });
  const add = useMutation({
    mutationFn: () => adminApi("/featured", { method: "POST", body: { placement, subject: subjects.includes(subject) ? subject : subjects[0], ref: ref.trim(), weight: Number(weight), startsAt: Date.now(), endsAt: days ? Date.now() + Number(days) * DAY : null } }),
    onSuccess: () => { setRef(""); refresh(); },
  });
  const remove = useMutation({ mutationFn: (id: string) => adminApi(`/featured/${id}`, { method: "DELETE" }), onSuccess: refresh });
  const valid = ref.trim() && /^\d+$/.test(weight) && Number(weight) <= 1000 && (!days || /^\d+$/.test(days));
  return (
    <>
      <div className="adm-toolbar">
        {FEATURED_PLACEMENTS.map((p) => <Chip key={p} selected={placement === p} onClick={() => { setPlacement(p); setSubject(FEATURED_SUBJECT[p][0]!); }}>{t(`admin.featured.placement.${p}`)}</Chip>)}
      </div>
      <p className="adm-note">{t(`admin.featured.hint.${placement}`)}</p>
      <div className="adm-section adm-inline">
        {subjects.length > 1 ? (
          <div className="row" style={{ gap: 6, flex: "none" }}>
            {subjects.map((s) => <Chip key={s} selected={subject === s} onClick={() => setSubject(s)}>{t(`admin.featured.subject.${s}`)}</Chip>)}
          </div>
        ) : null}
        <TextField label={t("admin.featured.ref")} hint={t("admin.featured.refHint")} value={ref} onChange={setRef} />
        <TextField label={t("admin.featured.weight")} inputMode="numeric" value={weight} onChange={setWeight} />
        <TextField label={t("admin.featured.days")} hint={t("admin.featured.daysHint")} inputMode="numeric" value={days} onChange={setDays} />
        <Button disabled={!valid || add.isPending} onClick={() => add.mutate()}>{t("admin.featured.add")}</Button>
      </div>
      <ErrorLine error={add.error ?? remove.error} />
      <QueryView query={q} skeleton={<TableSkeleton />} isEmpty={(d) => !d.items.length} empty={<Empty icon="sparkle" title="admin.featured.empty" />}>
        {(d) => (
          <div className="adm-table-pad">
            <DataTable
              rows={d.items}
              rowKey={(s) => s.id}
              columns={[
                { key: "subject", header: t("admin.featured.subject"), render: (s) => t(`admin.featured.subject.${s.subject}`) },
                { key: "label", header: t("admin.featured.item"), render: (s) => s.label ?? <Tag strong>{t("admin.featured.gone")}</Tag> },
                { key: "weight", header: t("admin.featured.weight"), render: (s) => s.weight },
                { key: "starts", header: t("admin.featured.starts"), render: (s) => dateTime(s.startsAt, locale) },
                { key: "ends", header: t("admin.featured.ends"), render: (s) => (s.endsAt ? dateTime(s.endsAt, locale) : "—") },
                { key: "actions", header: t("admin.col.actions"), render: (s) => <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>{t("admin.featured.remove")}</Button> },
              ]}
            />
          </div>
        )}
      </QueryView>
    </>
  );
}

function Charts() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const short = useShortDate();
  const [chart, setChart] = useState<RankedChart>("characters");
  const [id, setId] = useState("");
  const ranking = usePaged(["chart-ranking", chart], (cursor) => adminApi<Page<ChartEntryView>>(`/charts/${chart}/ranking`, { query: { cursor } }));
  const q = useQuery({ queryKey: ["chart-hidden", chart], queryFn: () => adminApi<{ items: ChartHiddenView[] }>(`/charts/${chart}/hidden`), enabled: chart !== "posts" });
  const set = useMutation({
    mutationFn: ({ subject, ...change }: { subject: string; hidden?: boolean; pinned?: boolean }) => adminApi(`/charts/${chart}/${encodeURIComponent(subject)}`, { method: "PUT", body: change }),
    onSuccess: () => {
      setId("");
      void qc.invalidateQueries({ queryKey: ["chart-hidden", chart] });
      void qc.invalidateQueries({ queryKey: ["chart-ranking", chart] });
    },
  });
  const score = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return (
    <>
      <div className="adm-toolbar">
        {RANKED_CHARTS.map((c) => <Chip key={c} selected={chart === c} onClick={() => setChart(c)}>{t(`admin.charts.${c}`)}</Chip>)}
      </div>
      <p className="adm-note">{t(chart === "posts" ? "admin.charts.postsHint" : "admin.charts.hint")}</p>
      <PagedView query={ranking} skeleton={<TableSkeleton />} empty={<Empty icon="trend" title="admin.charts.emptyRanking" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(e) => e.id}
              columns={[
                { key: "rank", header: t("admin.charts.rank"), render: (e) => (e.hidden ? "—" : rows.filter((x) => !x.hidden).indexOf(e) + 1) },
                {
                  key: "item",
                  header: t("admin.featured.item"),
                  render: (e) => (
                    <span className="adm-thumbline" title={e.username ? `@${e.username}` : e.id}>
                      {chart === "drama" ? <span role="img" aria-label={t("admin.drama.cover")} className="adm-cover" style={e.avatar ? { backgroundImage: `url("${e.avatar}")` } : undefined} /> : <Avatar src={e.avatar} size={28} />}
                      <span className="adm-ellipsis" dir="auto">{chart === "posts" ? e.label || t("admin.content.media") : e.label}</span>
                      {chart === "posts" && e.username ? <span className="muted">@{e.username}</span> : null}
                    </span>
                  ),
                },
                { key: "score", header: t(`admin.charts.score.${chart}`), align: "end", render: (e) => score.format(e.score) },
                ...(chart === "posts"
                  ? []
                  : [
                      { key: "manual", header: t("admin.charts.manual"), render: (e: ChartEntryView) => (e.pinned ? <Tag strong>{t("admin.charts.pinnedAt", { n: e.pinned })}</Tag> : "0") },
                      {
                        key: "actions",
                        header: t("admin.col.actions"),
                        render: (e: ChartEntryView) => (
                          <span className="row" style={{ gap: 8 }}>
                            {e.hidden ? <Tag>{t("admin.charts.hidden")}</Tag> : null}
                            {e.hidden ? null : <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => set.mutate({ subject: e.id, pinned: !e.pinned })}>{t(e.pinned ? "admin.charts.unpin" : "admin.charts.pin")}</Button>}
                            <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => set.mutate({ subject: e.id, hidden: !e.hidden })}>{t(e.hidden ? "admin.charts.show" : "admin.charts.hide")}</Button>
                          </span>
                        ),
                      },
                    ]),
              ]}
            />
          </div>
        )}
      </PagedView>
      <ErrorLine error={set.error} />
      {chart !== "posts" ? (
        <>
          <section className="adm-section">
            <h2>{t("admin.charts.hiddenList")}</h2>
            <div className="adm-inline">
              <TextField label={t(chart === "drama" ? "admin.charts.seriesId" : "admin.charts.accountId")} value={id} onChange={setId} />
              <Button disabled={!id.trim() || set.isPending} onClick={() => set.mutate({ subject: id.trim(), hidden: true })}>{t("admin.charts.hide")}</Button>
              <Button variant="secondary" disabled={!id.trim() || set.isPending} onClick={() => set.mutate({ subject: id.trim(), pinned: true })}>{t("admin.charts.pin")}</Button>
            </div>
          </section>
          <QueryView query={q} skeleton={<TableSkeleton />} isEmpty={(d) => !d.items.length} empty={<Empty icon="trend" title="admin.charts.empty" />}>
            {(d) => (
              <div className="adm-table-pad">
                <DataTable
                  rows={d.items}
                  rowKey={(h) => h.subjectId}
                  columns={[
                    { key: "item", header: t("admin.featured.item"), render: (h) => h.label ?? <span className="adm-mono">{h.subjectId}</span> },
                    { key: "created", header: t("admin.col.created"), render: (h) => short(h.createdAt) },
                    { key: "actions", header: t("admin.col.actions"), render: (h) => <Button size="sm" variant="secondary" disabled={set.isPending} onClick={() => set.mutate({ subject: h.subjectId, hidden: false })}>{t("admin.charts.show")}</Button> },
                  ]}
                />
              </div>
            )}
          </QueryView>
          {chart !== "drama" ? <ChartRules /> : null}
        </>
      ) : null}
    </>
  );
}

type ChartRuleValues = { "charts.min_followers": number; "charts.allow_nsfw": boolean };

/** Board AdminContentTrending "chart parameters": who may be listed on the Character charts */
function ChartRules() {
  const t = useT();
  const q = useConfigValues<ChartRuleValues>(["charts.min_followers", "charts.allow_nsfw"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.charts.rules")}</h2>
      <QueryView query={q} skeleton={<TableSkeleton rows={3} cols={2} />}>{(v) => <ChartRuleForm stored={v} />}</QueryView>
    </section>
  );
}

function ChartRuleForm({ stored }: { stored: ChartRuleValues }) {
  const t = useT();
  const [min, setMin] = useState<string | null>(null);
  const [nsfw, setNsfw] = useState<boolean | null>(null);
  const value = min ?? String(stored["charts.min_followers"]);
  const valid = /^\d+$/.test(value);
  const onOff = (x: boolean) => t(x ? "admin.rules.on" : "admin.rules.off");
  const changes: Change[] = [
    ...(min !== null && valid && Number(min) !== stored["charts.min_followers"] ? [{ label: t("admin.charts.minFollowers"), from: String(stored["charts.min_followers"]), to: String(Number(min)) }] : []),
    ...(nsfw !== null && nsfw !== stored["charts.allow_nsfw"] ? [{ label: t("admin.charts.allowNsfw"), from: onOff(stored["charts.allow_nsfw"]), to: onOff(nsfw) }] : []),
  ];
  const edits = [
    ...(min !== null && valid && Number(min) !== stored["charts.min_followers"] ? [{ key: "charts.min_followers", value: Number(min) }] : []),
    ...(nsfw !== null && nsfw !== stored["charts.allow_nsfw"] ? [{ key: "charts.allow_nsfw", value: nsfw }] : []),
  ];
  usePageEdit(changes.length || !valid ? { changes, edits, invalid: !valid, done: () => { setMin(null); setNsfw(null); } } : null);
  return (
    <>
      <dl className="adm-facts">
        <dt>{t("admin.charts.frequency")}</dt>
        <dd>{t("admin.charts.frequencyValue")}</dd>
      </dl>
      <div className="adm-bar">
        <span className="adm-wide"><TextField label={t("admin.charts.minFollowers")} inputMode="numeric" value={value} onChange={setMin} /></span>
      </div>
      <div className="adm-switch-row">
        <div>{t("admin.charts.allowNsfw")}</div>
        <Switch label={t("admin.charts.allowNsfw")} checked={nsfw ?? stored["charts.allow_nsfw"]} onChange={setNsfw} />
      </div>
    </>
  );
}
