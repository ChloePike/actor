import type { AdminTopicView, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { Confirm } from "../components/Confirm.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, ErrorLine, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useDebounced } from "../lib/debounce.ts";
import { dateTime } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { Badge, Button, SearchInput, Table, IconButton, RowActions, SegmentedControl } from "../ui/index.ts";

const FILTERS = [
  { key: "trending", label: "admin.topics.trending" },
  { key: "recommended", label: "admin.topics.recommended" },
  { key: "official", label: "admin.topics.official" },
  { key: "blocked", label: "admin.topics.blocked" },
] as const;

/**
 * Board AdminContentTopics. Recommended topics lead the public trending list; official ones carry a mark on their
 * page. A blocked topic leaves the trending list and its page is not served.
 */
export default function Topics() {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  const filter = FILTERS.find((f) => f.key === params.get("filter")) ?? FILTERS[0];
  const term = useDebounced(q.trim());
  const list = usePaged(["topics", filter.key, term], (cursor) => adminApi<Page<AdminTopicView>>("/topics", { query: { filter: filter.key, q: term, cursor } }));
  const [blocking, setBlocking] = useState<string | null>(null);
  const setBlocked = useMutation({
    mutationFn: (v: { tag: string; blocked: boolean }) => adminApi<AdminTopicView>(`/topics/${encodeURIComponent(v.tag)}/blocked`, { method: "PUT", body: { blocked: v.blocked } }),
    onSuccess: () => {
      setBlocking(null);
      void qc.invalidateQueries({ queryKey: ["topics"] });
    },
  });
  const curate = useMutation({
    mutationFn: (v: { tag: string; recommended?: boolean; official?: boolean }) => adminApi<AdminTopicView>(`/topics/${encodeURIComponent(v.tag)}/curation`, { method: "PUT", body: { recommended: v.recommended, official: v.official } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["topics"] }),
  });
  const update = (patch: Record<string, string | null>) =>
    setParams((p) => {
      for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k);
      return p;
    }, { replace: true });
  // A tag nobody used yet can be blocked ahead of time from the search box.
  const typed = term.replace(/^#/, "");

  return (
    <>
      <PageHeader />
      <div className="adm-toolbar">
        <SearchInput placeholder={t("admin.topics.search")} value={q} onChange={(v) => update({ q: v || null })} />
        <SegmentedControl
          value={filter.key}
          onChange={(k) => update({ filter: k === "trending" ? null : k })}
          items={FILTERS.map((f) => ({ key: f.key, label: t(f.label) }))}
        />
        {typed ? <Button size="sm" variant="secondary" onClick={() => { setBlocked.reset(); setBlocking(typed); }}>{t("admin.topics.blockTag", { tag: typed })}</Button> : null}
        {typed ? <IconButton icon="more" label={t("admin.topics.newOfficial", { tag: typed })} size="sm" disabled={curate.isPending} onClick={() => curate.mutate({ tag: typed, official: true })} /> : null}
      </div>
      {blocking ? null : <ErrorLine error={setBlocked.error ?? curate.error} />}
      <PagedView query={list} skeleton={<TableSkeleton cols={7} />} empty={<Empty icon="stats" title={filter.key === "blocked" ? "admin.topics.emptyBlocked" : "admin.topics.empty"} />}>
        {(rows) => (
          <div className="adm-table-pad">
            <Table
              rows={rows}
              rowKey={(r) => r.tag}
              columns={[
                { key: "tag", header: t("admin.col.topic"), render: (r) => <span dir="auto">#{r.tag}</span> },
                { key: "posts", header: t("admin.col.posts"), align: "end", render: (r) => r.posts.toLocaleString(locale) },
                { key: "followers", header: t("admin.topics.followers"), align: "end", render: (r) => r.followers.toLocaleString(locale) },
                { key: "week", header: t("admin.topics.week"), render: (r) => `+${r.week.toLocaleString(locale)}` },
                { key: "score", header: t("admin.col.score"), align: "end", render: (r) => r.score.toLocaleString(locale, { maximumFractionDigits: 1 }) },
                {
                  key: "status",
                  header: t("admin.col.status"),
                  render: (r) => (
                    <span className="row" style={{ gap: 4 }}>
                      {r.blockedAt ? <Badge tone="warning">{t("admin.topics.blockedAt", { at: dateTime(r.blockedAt, locale) })}</Badge> : r.recommendedAt ? <Badge tone="warning">{t("admin.topics.recommending")}</Badge> : <Badge>{t("admin.topics.listed")}</Badge>}
                      {r.official ? <Badge>{t("admin.topics.officialMark")}</Badge> : null}
                    </span>
                  ),
                },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (r) =>
                    r.blockedAt ? (
                      <IconButton icon="restore" label={t("admin.topics.unblock")} size="sm" disabled={setBlocked.isPending} onClick={() => setBlocked.mutate({ tag: r.tag, blocked: false })} />
                    ) : (
                      <RowActions>
                        <IconButton icon="unpin" label={t(r.recommendedAt ? "admin.topics.unrecommend" : "admin.topics.recommend")} size="sm" disabled={curate.isPending} onClick={() => curate.mutate({ tag: r.tag, recommended: !r.recommendedAt })} />
                        <IconButton icon="unpin" label={t(r.official ? "admin.topics.unofficial" : "admin.topics.makeOfficial")} size="sm" disabled={curate.isPending} onClick={() => curate.mutate({ tag: r.tag, official: !r.official })} />
                        <IconButton icon="block" label={t("admin.topics.block")} size="sm" onClick={() => { setBlocked.reset(); setBlocking(r.tag); }} />
                      </RowActions>
                    ),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {blocking ? (
        <Confirm
          title={t("admin.topics.blockTitle", { tag: blocking })}
          text={t("admin.topics.blockText")}
          confirmLabel={t("admin.topics.block")}
          pending={setBlocked.isPending}
          error={setBlocked.error}
          onConfirm={() => setBlocked.mutate({ tag: blocking, blocked: true })}
          onClose={() => setBlocking(null)}
        />
      ) : null}
    </>
  );
}
