import { BOOST_GOALS, type BoostGoal, type BoostSummary, type BoostView, type PointsBalance, type PostDetailView, type PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, Icon, MenuRow, Points, type IconName } from "@app/ui";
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
import { LegalLink } from "../components/LegalLink.tsx";

const DAY = 86_400_000;
const GOAL_ICON: Record<BoostGoal, IconName> = { views: "trend", followers: "invite", chats: "message" };
const impressionsFor = (points: number, per1000: number) => Math.floor((points * 1000) / Math.max(1, per1000));

/** Boards Boost / BoostRejected: goal, budget and duration for one post, paid in points up front */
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
  const [goal, setGoal] = useState<BoostGoal>("views");
  const [key] = useState(() => crypto.randomUUID());
  const qc = useQueryClient();
  const start = useMutation({
    mutationFn: () => api<BoostView>("/boosts", { method: "POST", body: { postId: post.id, points, days, goal }, idempotencyKey: key }),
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
  const bought = impressionsFor(points, settings.pointsPer1000);
  return (
    <div className="boost-form">
      <PostLine post={post} />
      <div className="boost-label">{t("boost.goal")}</div>
      <div role="radiogroup" aria-label={t("boost.goal")}>
        {BOOST_GOALS.map((g) => (
          <button key={g} type="button" role="radio" aria-checked={goal === g} className="choice-row boost-goal" onClick={() => setGoal(g)}>
            <span className="toggle-row__icon"><Icon name={GOAL_ICON[g]} size={18} /></span>
            <span className="grow">{t(`boost.goal.${g}`)}</span>
            <span className={goal === g ? "radio radio--on" : "radio"} aria-hidden />
          </button>
        ))}
      </div>
      <Slider label={t("boost.budget")} value={points} min={settings.minPoints} max={settings.maxPoints} step={Math.max(1, Math.round(settings.minPoints / 2))} onChange={setPoints} display={<Points value={points} />} format={(n) => n.toLocaleString()} />
      <Slider label={t("boost.days")} value={days} min={1} max={settings.maxDays} step={1} onChange={setDays} display={t("boost.daysValue", { n: days })} format={(n) => t("boost.daysValue", { n })} />
      <div className="boost-label">{t("boost.estimate")}</div>
      <div className="boost-fact"><span className="muted">{t("boost.impressions")}</span><span>{t("boost.impressionsRange", { low: compactNumber(bought), high: compactNumber(Math.round(bought * Math.max(1, settings.reachFactor))) })}</span></div>
      <div className="boost-fact"><span className="muted">{t("boost.mark")}</span><span>{t("boost.markYes")}</span></div>
      <div className="page-section"><LegalLink doc="paid-services" /></div>
      {start.error ? <ErrorView error={start.error} /> : null}
      <div className="grow" />
      <div className="boost-bar">
        <span className="grow boost-bar__note">
          <Points value={points} /> · {t("boost.balance", { n: have.toLocaleString() })}
          {short ? <span className="boost-bar__short">{t("boost.notEnough")}</span> : null}
        </span>
        {short ? (
          <Button onClick={() => void navigate("/points")}>{t("points.topup")}</Button>
        ) : (
          <Button disabled={start.isPending || !balance.data} onClick={() => start.mutate()}>{t("boost.start")}</Button>
        )}
      </div>
    </div>
  );
}

/** Board Boost slider: label and value on one line, the track, then the two ends */
function Slider({ label, value, min, max, step, onChange, display, format }: { label: string; value: number; min: number; max: number; step: number; onChange: (n: number) => void; display: React.ReactNode; format: (n: number) => string }) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <label className="boost-slider">
      <span className="boost-slider__head"><span className="boost-slider__label">{label}</span><span className="boost-slider__value">{display}</span></span>
      <input type="range" className="range" min={min} max={max} step={step} value={value} style={{ "--fill": `${fill}%` } as React.CSSProperties} aria-valuetext={format(value)} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="boost-slider__ends"><span>{format(min)}</span><span>{format(max)}</span></span>
    </label>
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
  // The goal's own metric comes first; the other two follow
  const metric: Record<BoostGoal, React.ReactNode> = {
    views: <Stat key="views" label={t("boost.newViews")} value={sign(b.results.views)} hint={b.goal === "views" ? t("boost.goalTag") : undefined} />,
    followers: <Stat key="followers" label={t("boost.newFollowers")} value={sign(b.results.followers)} hint={b.goal === "followers" ? t("boost.goalTag") : undefined} />,
    chats: <Stat key="chats" label={t("boost.newChats")} value={sign(b.results.chats)} hint={b.goal === "chats" ? t("boost.goalTag") : undefined} />,
  };
  return (
    <>
      {b.post ? <PostLine post={b.post} /> : <div className="page-section muted">{t("boost.postGone")}</div>}
      {!active ? (
        <Empty icon="trend" title="boost.done.title">
          <span className="muted">{t(`boost.done.text.${b.goal}`, { points: b.spent.toLocaleString(), impressions: compactNumber(b.served), n: (b.goal === "views" ? b.results.views : b.results[b.goal]).toLocaleString() })}</span>
          {b.post ? <Button onClick={() => navigate(`/p/${b.postId}/boost`)}>{t("boost.again")}</Button> : null}
          {b.post ? <Button variant="secondary" onClick={() => navigate(`/analytics?account=${b.post!.author.id}`)}>{t("boost.dashboard")}</Button> : null}
        </Empty>
      ) : null}
      <div className="stat-grid">
        <Stat label={t("boost.spent")} value={`${b.spent.toLocaleString()} / ${b.budget.toLocaleString()}`} hint={t("common.points")} />
        <Stat label={t("boost.impressions")} value={compactNumber(b.served)} hint={active ? t("boost.daysLeft", { n: Math.max(1, Math.ceil((b.endsAt - now) / DAY)) }) : t(`boost.status.${b.status}`)} />
        {[b.goal, ...BOOST_GOALS.filter((g) => g !== b.goal)].map((g) => metric[g])}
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
          <MenuRow key={b.id} onClick={() => navigate(`/boosts/${b.id}`)} description={`${t(`boost.goal.${b.goal}`)} · ${t(`boost.status.${b.status}`)} · ${relativeTime(b.createdAt)}`} trailing={<Points value={`${b.spent.toLocaleString()} / ${b.budget.toLocaleString()}`} />}>
            {t("boost.list.item", { served: compactNumber(b.served), impressions: compactNumber(b.impressions) })}
          </MenuRow>
        )}
      </PagedList>
    </>
  );
}
