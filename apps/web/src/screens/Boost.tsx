import type { BoostSummary, BoostView, PointsBalance, PostDetailView, PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, MenuRow, Points } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { DailyBars, fillDays, PostLine, Stat } from "../components/Growth.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { Empty, ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { compactNumber, relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const DAY = 86_400_000;
const impressionsFor = (points: number, per1000: number) => Math.floor((points * 1000) / Math.max(1, per1000));

/** Boards Boost / BoostRejected: budget and duration for one post, paid in points up front */
export function BoostNew() {
  const t = useT();
  const { id = "" } = useParams();
  const post = useApi<PostDetailView>(["post", id], `/posts/${id}`);
  const cfg = useApi<PublicConfig>(["config"], "/config");
  return (
    <>
      <PageHeader back title={t("boost.title")} />
      <QueryView query={post} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />}>
        {(p) => (
          <QueryView query={cfg} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />}>
            {(c) => <BoostForm post={p} settings={c.boost} />}
          </QueryView>
        )}
      </QueryView>
    </>
  );
}

function BoostForm({ post, settings }: { post: PostDetailView; settings: PublicConfig["boost"] }) {
  const t = useT();
  const navigate = useNavigate();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const [points, setPoints] = useState(Math.min(settings.maxPoints, Math.max(settings.minPoints, 500)));
  const [days, setDays] = useState(Math.min(3, settings.maxDays));
  const [key] = useState(() => crypto.randomUUID());
  const qc = useQueryClient();
  const start = useMutation({
    mutationFn: () => api<BoostView>("/boosts", { method: "POST", body: { postId: post.id, points, days }, idempotencyKey: key }),
    onSuccess: (b) => {
      void qc.invalidateQueries({ queryKey: ["points"] });
      void qc.invalidateQueries({ queryKey: ["boosts"] });
      navigate(`/boosts/${b.id}`, { replace: true });
    },
  });
  if (post.nsfw || post.visibility !== "public" || post.replyTo) {
    return (
      <>
        <PostLine post={post} />
        <Empty icon="failed" title="boost.rejected.title" text="boost.rejected.text">
          <Button variant="secondary" onClick={() => navigate(`/u/${post.author.username}`)}>{t("boost.rejected.pick")}</Button>
        </Empty>
      </>
    );
  }
  const have = balance.data?.balance ?? 0;
  const short = !!balance.data && have < points;
  return (
    <>
      <PostLine post={post} />
      <section className="page-section stack">
        <label className="stack" style={{ gap: 4 }}>
          <span className="row"><b className="grow">{t("boost.budget")}</b><Points value={points} /></span>
          <input type="range" min={settings.minPoints} max={settings.maxPoints} step={Math.max(1, Math.round(settings.minPoints / 2))} value={points} onChange={(e) => setPoints(Number(e.target.value))} />
          <span className="row muted" style={{ fontSize: 12 }}><span className="grow">{settings.minPoints.toLocaleString()}</span><span>{settings.maxPoints.toLocaleString()}</span></span>
        </label>
        <label className="stack" style={{ gap: 4 }}>
          <span className="row"><b className="grow">{t("boost.days")}</b><span>{t("boost.daysValue", { n: days })}</span></span>
          <input type="range" min={1} max={settings.maxDays} step={1} value={days} onChange={(e) => setDays(Number(e.target.value))} />
          <span className="row muted" style={{ fontSize: 12 }}><span className="grow">{t("boost.daysValue", { n: 1 })}</span><span>{t("boost.daysValue", { n: settings.maxDays })}</span></span>
        </label>
        <div className="card stack" style={{ gap: 8 }}>
          <b>{t("boost.estimate")}</b>
          <div className="row"><span className="grow muted">{t("boost.impressions")}</span><span>{t("boost.impressionsValue", { n: compactNumber(impressionsFor(points, settings.pointsPer1000)) })}</span></div>
          <div className="row"><span className="grow muted">{t("boost.mark")}</span><span>{t("boost.markYes")}</span></div>
        </div>
        <div className="row">
          <Points value={points} />
          <span className="grow muted">{t("boost.balance", { n: have.toLocaleString() })}</span>
          {short ? <Button variant="secondary" onClick={() => navigate("/points")}>{t("points.topup")}</Button> : null}
        </div>
        {short ? <span className="muted">{t("boost.notEnough")}</span> : null}
        <Button block disabled={short || start.isPending || !balance.data} onClick={() => start.mutate()}>{t("boost.start")}</Button>
        {start.error ? <ErrorView error={start.error} /> : null}
      </section>
    </>
  );
}

/** Boards BoostRunning / BoostDone */
export function BoostDetail() {
  const t = useT();
  const { id = "" } = useParams();
  const q = useApi<BoostView>(["boosts", id], `/boosts/${id}`);
  return (
    <>
      <PageHeader back title={t("boost.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={2} avatar={0} />}>
        {(b) => <BoostResults boost={b} />}
      </QueryView>
    </>
  );
}

function BoostResults({ boost: b }: { boost: BoostView }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const cancel = useMutation({
    mutationFn: () => api<BoostView>(`/boosts/${b.id}/cancel`, { method: "POST" }),
    onSuccess: (next) => {
      setConfirm(false);
      qc.setQueryData(["boosts", b.id], next);
      void qc.invalidateQueries({ queryKey: ["points"] });
    },
  });
  const active = b.status === "active";
  const now = Date.now();
  const daily = fillDays(b.daily, b.createdAt, Math.min(now, b.endedAt ?? b.endsAt), (d) => d.impressions);
  const sign = (n: number) => (n > 0 ? `+${n.toLocaleString()}` : n.toLocaleString());
  return (
    <>
      {b.post ? <PostLine post={b.post} /> : <div className="page-section muted">{t("boost.postGone")}</div>}
      {!active ? (
        <Empty icon="trend" title="boost.done.title">
          <span className="muted">{t("boost.done.text", { points: b.spent.toLocaleString(), impressions: compactNumber(b.served), followers: b.results.followers.toLocaleString() })}</span>
          {b.post ? <Button onClick={() => navigate(`/p/${b.postId}/boost`)}>{t("boost.again")}</Button> : null}
          {b.post ? <Button variant="secondary" onClick={() => navigate(`/analytics?account=${b.post!.author.id}`)}>{t("boost.dashboard")}</Button> : null}
        </Empty>
      ) : null}
      <div className="stat-grid">
        <Stat label={t("boost.spent")} value={`${b.spent.toLocaleString()} / ${b.budget.toLocaleString()}`} hint={t("common.points")} />
        <Stat label={t("boost.impressions")} value={compactNumber(b.served)} hint={active ? t("boost.daysLeft", { n: Math.max(1, Math.ceil((b.endsAt - now) / DAY)) }) : t(`boost.status.${b.status}`)} />
        <Stat label={t("boost.newFollowers")} value={sign(b.results.followers)} />
        <Stat label={t("boost.newLikes")} value={sign(b.results.likes)} />
        <Stat label={t("boost.newReplies")} value={sign(b.results.replies)} />
        <Stat label={t("boost.newReposts")} value={sign(b.results.reposts)} />
      </div>
      <DailyBars label={t("boost.daily")} items={daily} />
      {active ? (
        <section className="page-section stack">
          <Button variant="secondary" block onClick={() => setConfirm(true)}>{t("boost.cancel")}</Button>
          {cancel.error ? <ErrorView error={cancel.error} /> : null}
        </section>
      ) : null}
      {confirm ? (
        <Dialog title={t("boost.cancelTitle")} text={t("boost.cancelText")} onClose={() => setConfirm(false)}>
          <Button disabled={cancel.isPending} onClick={() => cancel.mutate()}>{t("boost.end")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}

export function BoostList() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader back title={t("boost.list.title")} />
      <PagedList<BoostSummary>
        queryKey={["boosts", "list"]}
        path="/boosts"
        skeleton={<ListSkeleton rows={4} lines={2} avatar={0} />}
        empty={<Empty icon="trend" title="boost.list.empty" text="boost.list.emptyText" />}
      >
        {(b) => (
          <MenuRow key={b.id} onClick={() => navigate(`/boosts/${b.id}`)} description={`${t(`boost.status.${b.status}`)} · ${relativeTime(b.createdAt)}`} trailing={<Points value={`${b.spent.toLocaleString()} / ${b.budget.toLocaleString()}`} />}>
            {t("boost.list.item", { served: compactNumber(b.served), impressions: compactNumber(b.impressions) })}
          </MenuRow>
        )}
      </PagedList>
    </>
  );
}
