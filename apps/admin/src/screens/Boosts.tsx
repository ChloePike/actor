import type { AdminBoostRow, BoostStats, Page } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, Points, Tag } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { Stat } from "../components/Charts.tsx";
import { Confirm } from "../components/Confirm.tsx";
import { SavedMeta } from "../components/SavedMeta.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Empty, PagedView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { useShortDate } from "../lib/format.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";

const BOOST_KEYS = ["boost.points_per_1000", "boost.min_points", "boost.max_points", "boost.max_days", "boost.allow_nsfw"] as const;

function BoostStatCards() {
  const t = useT();
  const locale = useLocale();
  const config = useCan("config");
  const s = useQuery({ queryKey: ["boosts-stats"], queryFn: () => adminApi<BoostStats>("/boosts/stats") }).data;
  if (!s) return null;
  const pts = (n: number) => <Points value={n.toLocaleString(locale)} size={20} label={t("common.points")} />;
  return (
    <div className="adm-stats">
      <Stat label={t("admin.boost.stat.active")} value={s.active.toLocaleString(locale)} />
      <Stat label={t("admin.boost.stat.spent")} value={pts(s.spentToday)} />
      <Stat label={t("admin.boost.stat.served")} value={new Intl.NumberFormat(locale, { notation: "compact" }).format(s.servedToday)} />
      <Stat label={t("admin.boost.stat.price")} value={pts(s.pointsPer1000)} note={config ? <Link to="/pricing">{t("admin.boost.stat.priceEdit")}</Link> : undefined} />
    </div>
  );
}

/** Board AdminBoost: boost orders, newest first, with delivery and points used; staff can stop a running one. */
export default function Boosts() {
  const t = useT();
  const locale = useLocale();
  const short = useShortDate();
  const qc = useQueryClient();
  const [active, setActive] = useState(false);
  const list = usePaged(["boosts", active], (cursor) => adminApi<Page<AdminBoostRow>>("/boosts", { query: { active: active ? "1" : undefined, cursor } }));
  const [stopping, setStopping] = useState<AdminBoostRow | null>(null);
  const stop = useMutation({
    mutationFn: (id: string) => adminApi(`/boosts/${id}/stop`, { method: "POST" }),
    onSuccess: () => {
      setStopping(null);
      void qc.invalidateQueries({ queryKey: ["boosts"] });
      void qc.invalidateQueries({ queryKey: ["boosts-stats"] });
    },
  });
  const n = (v: number) => v.toLocaleString(locale);
  return (
    <>
      <PageHeader meta={<SavedMeta keys={BOOST_KEYS} />} />
      <BoostStatCards />
      <div className="adm-toolbar">
        <Chip selected={!active} onClick={() => setActive(false)}>{t("admin.boost.all")}</Chip>
        <Chip selected={active} onClick={() => setActive(true)}>{t("admin.boost.active")}</Chip>
      </div>
      <PagedView query={list} skeleton={<TableSkeleton />} empty={<Empty icon="trend" title="admin.boost.empty" />}>
        {(rows) => (
          <div className="adm-table-pad">
            <DataTable
              rows={rows}
              rowKey={(b) => b.id}
              columns={[
                {
                  key: "post",
                  header: t("admin.boost.post"),
                  render: (b) => (
                    <span className="adm-thumbline" title={b.postId}>
                      {b.post?.thumb ? <span role="img" className="adm-thumb" style={{ backgroundImage: `url("${b.post.thumb}")` }} aria-label={t("admin.content.media")} /> : null}
                      <span className="adm-ellipsis">{b.post ? b.post.text || t("admin.content.media") : t("admin.boost.postGone")}</span>
                    </span>
                  ),
                },
                { key: "account", header: t("admin.col.account"), render: (b) => (b.account ? <Link to={`/accounts?id=${b.account.id}`}>@{b.account.username}</Link> : "—") },
                { key: "goal", header: t("admin.boost.goal"), render: (b) => t(`boost.goal.${b.goal}`) },
                { key: "budget", header: t("admin.boost.budget"), render: (b) => n(b.budget) },
                { key: "spent", header: t("admin.boost.spent"), align: "end", render: (b) => n(b.spent) },
                { key: "served", header: t("admin.boost.served"), align: "end", render: (b) => t("admin.boost.servedOf", { served: n(b.served), total: n(b.impressions) }) },
                { key: "status", header: t("admin.col.status"), render: (b) => <Tag strong={b.status === "active"}>{t(`admin.boost.status.${b.status}`)}</Tag> },
                { key: "ends", header: t("admin.boost.ends"), render: (b) => short(b.endedAt ?? b.endsAt) },
                {
                  key: "actions",
                  header: t("admin.col.actions"),
                  render: (b) => (b.status === "active" ? <Button size="sm" variant="secondary" onClick={() => { stop.reset(); setStopping(b); }}>{t("admin.boost.stop")}</Button> : "—"),
                },
              ]}
            />
          </div>
        )}
      </PagedView>
      {stopping ? (
        <Confirm
          title={t("admin.boost.stopTitle", { name: stopping.account?.username ? `@${stopping.account.username}` : stopping.postId })}
          text={t("admin.boost.stopText")}
          confirmLabel={t("admin.boost.stop")}
          pending={stop.isPending}
          error={stop.error}
          onConfirm={() => stop.mutate(stopping.id)}
          onClose={() => setStopping(null)}
        />
      ) : null}
    </>
  );
}
