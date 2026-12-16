import { ANALYTICS_RANGES, type AccountStanding, type CreatorAnalytics, type InviteView, type PenaltyView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Icon, MenuRow, NameLine, Points, Tag, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { canAppeal, reasonKey, useDecisionLine, useDecisionTitle } from "../components/Decision.tsx";
import { DailyBars, fillDays, Stat, StatsSkeleton } from "../components/Growth.tsx";
import { SetCaption, SetGroup } from "../components/SettingsRows.tsx";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { api, ApiError, setAccessToken } from "../lib/api.ts";
import { compactNumber, relativeTime, shortDate } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

const DAY = 86_400_000;

/** Boards Dashboard / DashboardEmpty: the viewer's own account, or a Character they run (/studio/:id/analytics, or ?account=<id>) */
export function Analytics() {
  const t = useT();
  const [params] = useSearchParams();
  const account = useParams().id ?? params.get("account");
  const [range, setRange] = useState(0);
  const days = ANALYTICS_RANGES[range]!;
  const q = useApi<CreatorAnalytics>(["analytics", account, days], `/me/analytics?days=${days}${account ? `&account=${encodeURIComponent(account)}` : ""}`);
  const now = Date.now();
  return (
    <>
      <PageHeader back title={t("analytics.title")} subtitle={account ? q.data?.displayName : undefined} />
      <div className="chip-row">
        {ANALYTICS_RANGES.map((n, i) => <Chip key={n} selected={range === i} onClick={() => setRange(i)}>{t("analytics.days", { n })}</Chip>)}
      </div>
      <QueryView
        query={q}
        skeleton={<StatsSkeleton rows={3} />}
        empty={(a) => (a.followers.total || a.topPosts.length || a.daily.length ? null : <Empty icon="trend" title="analytics.empty.title" text="analytics.empty.text" />)}
      >
        {(a) => (
          <>
            <div className="stat-grid">
              <Stat label={t("analytics.followers")} value={compactNumber(a.followers.total)} hint={`+${a.followers.gained.toLocaleString()}`} />
              <Stat label={t("analytics.interactions")} value={compactNumber(a.interactions.likes + a.interactions.replies + a.interactions.reposts)} hint={t("analytics.interactionsHint")} />
              {a.chats !== null ? <Stat label={t("analytics.chats")} value={compactNumber(a.chats)} hint={a.paidChats !== null ? t("analytics.paidChats", { n: a.paidChats.toLocaleString() }) : undefined} /> : null}
              {a.revenue ? (
                <Stat
                  label={t("analytics.revenue")}
                  value={<Points value={a.revenue.tips + a.revenue.messages + a.revenue.drama + a.revenue.heatPool} size={20} />}
                  hint={t(a.revenue.heatPool ? "analytics.revenueHintHeat" : "analytics.revenueHint", { tips: a.revenue.tips.toLocaleString(), messages: a.revenue.messages.toLocaleString(), drama: a.revenue.drama.toLocaleString(), heat: a.revenue.heatPool.toLocaleString() })}
                />
              ) : null}
              <Stat label={t("analytics.spent")} value={<Points value={a.spent} size={20} />} hint={t("analytics.spentHint")} />
            </div>
            <DailyBars label={t("analytics.daily")} items={fillDays(a.daily, now - (days - 1) * DAY, now, (d) => d.followers)} />
            <DailyBars label={t("analytics.interactionsDaily")} items={fillDays(a.daily, now - (days - 1) * DAY, now, (d) => d.interactions)} />
            {a.generation ? <GenerationCost cost={a.generation} days={days} /> : null}
            {a.topPosts.length ? (
              <>
                <SetCaption>{t("analytics.topPosts")}</SetCaption>
                {a.topPosts.map((p) => (
                  <PostRow key={p.id} id={p.id} text={p.text} views={p.views} thumb={p.thumb} />
                ))}
              </>
            ) : null}
          </>
        )}
      </QueryView>
    </>
  );
}

/** Board Dashboard "Generation cost": what the owner spent on a Character's pictures and videos in the range */
function GenerationCost({ cost, days }: { cost: NonNullable<CreatorAnalytics["generation"]>; days: number }) {
  const t = useT();
  const line = (label: string, value: React.ReactNode, strong = false) => (
    <div className="row page-section" style={{ justifyContent: "space-between", paddingBlock: 10 }}>
      <span className="muted">{label}</span>
      <span style={{ fontVariantNumeric: "tabular-nums", fontWeight: strong ? 700 : 400 }}>{value}</span>
    </div>
  );
  return (
    <section aria-label={t("analytics.generation")}>
      <div className="page-section muted" style={{ fontSize: 12, paddingBottom: 0 }}>{t("analytics.generation")}</div>
      {line(t("analytics.generation.posts"), <>{t("analytics.generation.pictures", { n: cost.posts.items })} · <Points value={cost.posts.points} /></>)}
      {line(t("analytics.generation.chat"), <>{t("analytics.generation.chatItems", { n: cost.chat.items })} · {t("analytics.generation.reused", { n: cost.chat.reused })}</>)}
      {line(t("analytics.generation.total", { n: days }), <Points value={cost.points} />, true)}
    </section>
  );
}

function PostRow({ id, text, views, thumb }: { id: string; text: string; views: number; thumb: string | null }) {
  const t = useT();
  return (
    <Link to={`/p/${id}`} className="top-post">
      <span className="top-post__thumb" role="img" aria-label={t("analytics.postThumb")}>{thumb ? <img src={thumb} alt="" loading="lazy" /> : null}</span>
      <span className="top-post__text">{text}</span>
      <span className="top-post__views">{t("analytics.views", { n: compactNumber(views) })}</span>
    </Link>
  );
}

/** Board Invite: the code with copy and share, the two rewards, then the people who signed up with it. */
export function Invite() {
  const t = useT();
  const q = useApi<InviteView>(["invites"], "/me/invites");
  const [copied, setCopied] = useState(false);
  return (
    <>
      <PageHeader back title={t("invite.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />}>
        {(v) => {
          const url = `${location.origin}/login?invite=${v.code}`;
          const canShare = "share" in navigator;
          return (
            <>
              <div className="invite-card">
                <div className="invite-card__label">{t("invite.code")}</div>
                <div className="invite-card__code">{v.code}</div>
                <div className="invite-card__actions">
                  <Button aria-live="polite" onClick={() => void navigator.clipboard?.writeText(url).then(() => setCopied(true))}>{t(copied ? "invite.copied" : "invite.copyLink")}</Button>
                  {canShare ? <Button variant="secondary" onClick={() => void navigator.share({ title: t("invite.title"), text: t("invite.text"), url }).catch(() => {})}>{t("invite.share")}</Button> : null}
                </div>
              </div>
              <div className="stat-grid">
                <div className="stat"><div className="stat__label">{t("invite.signup")}</div><div className="stat__value"><Points value={v.signupPoints} size={22} /></div><div className="stat__hint">{t("invite.signupReward")}</div></div>
                <div className="stat"><div className="stat__label">{t("invite.subscribe")}</div><div className="stat__value"><Points value={v.subscribePoints} size={22} /></div><div className="stat__hint">{t("invite.subscribeReward")}</div></div>
              </div>
              <SetCaption>{t("invite.summary", { n: v.invited })} <Points value={v.earned} size={12} /></SetCaption>
              {v.items.length ? (
                <SetGroup>
                  {v.items.map((r) => (
                    <div key={`${r.account?.id}:${r.createdAt}`} className="invite-row">
                      <Avatar src={r.account?.avatar ?? null} size={52} alt="" />
                      <div className="grow">
                        {r.account ? <NameLine name={r.account.displayName} verified={r.account.verified} ai={r.account.kind === "character"} /> : <span>—</span>}
                        <div className="muted" style={{ fontSize: 13, lineHeight: "18px" }}>
                          {t(`invite.status.${r.status}`)}{r.points ? ` · +${r.points.toLocaleString()}` : ""} · {relativeTime(r.createdAt)}
                        </div>
                      </div>
                    </div>
                  ))}
                </SetGroup>
              ) : (
                <Empty icon="invite" title="invite.empty" text="invite.text" />
              )}
            </>
          );
        }}
      </QueryView>
    </>
  );
}

/** Decisions on the viewer's account; each row opens its statement of reasons and appeal. A suspended account lands here. */
export function Standing() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { me } = useSession();
  const q = useApi<AccountStanding>(["standing"], "/me/standing");
  const title = useDecisionTitle();
  const line = useDecisionLine();
  const suspended = me?.status === "suspended";
  const signOut = async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setAccessToken(null);
    qc.clear();
    navigate("/login");
  };
  return (
    <>
      <PageHeader back={!suspended} title={t("standing.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={2} avatar={0} />}>
        {(s) => (
          <>
            <section className="page-section stack">
              <div className="card stack" style={{ gap: 4 }}>
                <b>{suspended ? t("standing.suspended") : s.restrictedUntil ? t("standing.restricted", { date: shortDate(s.restrictedUntil) }) : t("standing.ok")}</b>
                {suspended ? <span className="muted">{t("standing.suspendedText")}</span> : s.restrictedUntil ? <span className="muted">{t("standing.restrictedText")}</span> : null}
                {suspended ? <div><Button variant="secondary" size="sm" onClick={() => void signOut()}>{t("standing.signOut")}</Button></div> : null}
              </div>
            </section>
            <div className="page-section muted" style={{ fontSize: 12 }}>{t("standing.history")}</div>
            {s.items.length ? (
              s.items.map((d) => (
                <MenuRow key={d.id} onClick={() => navigate(`/settings/standing/${d.id}`)} description={line(d)} trailing={canAppeal(d) ? <Tag>{t("standing.appeal")}</Tag> : <Icon name="back" size={18} className="flip" />}>
                  {title(d)}
                </MenuRow>
              ))
            ) : (
              <Empty icon="shield" title="standing.empty">{suspended ? null : <Button variant="secondary" onClick={() => navigate("/settings")}>{t("common.back")}</Button>}</Empty>
            )}
          </>
        )}
      </QueryView>
    </>
  );
}

/** One decision: what, why, who decided, and its appeal (the form while one can be filed) */
export function Decision() {
  const t = useT();
  const id = useParams().id!;
  const qc = useQueryClient();
  const q = useApi<PenaltyView>(["decision", id], `/me/decisions/${id}`);
  const title = useDecisionTitle();
  const [text, setText] = useState("");
  const file = useMutation({
    mutationFn: () => api<PenaltyView>(`/me/decisions/${id}/appeal`, { method: "POST", body: { text: text.trim() } }),
    onSuccess: (d) => {
      qc.setQueryData(["decision", id], d);
      void qc.invalidateQueries({ queryKey: ["standing"] });
    },
  });
  return (
    <>
      <PageHeader back title={t("standing.decisionTitle")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={3} lines={2} avatar={0} />}>
        {(d) => (
          <section className="page-section stack">
            <div className="card stack" style={{ gap: 4 }}>
              <b>{title(d)}</b>
              <span className="muted">{shortDate(d.createdAt)}{d.until ? ` · ${t("standing.until", { date: shortDate(d.until) })}` : ""}</span>
              <span>{t("standing.reason", { reason: t(reasonKey(d.reason)) })}</span>
              <span>{t("standing.decidedBy", { by: t(d.automated ? "standing.automated" : "standing.byStaff") })}</span>
              {d.note ? <span className="muted">{d.note}</span> : null}
              {d.reversed ? <Tag strong>{t("standing.reversed")}</Tag> : null}
            </div>
            {d.appeal ? (
              <div className="card stack" style={{ gap: 4 }}>
                <b>{t(`standing.appealStatus.${d.appeal.status}`)}</b>
                <span className="muted" style={{ overflowWrap: "anywhere" }}>{t("standing.appealText", { text: d.appeal.text })}</span>
                {d.appeal.note ? <span>{t("standing.staffNote", { note: d.appeal.note })}</span> : null}
              </div>
            ) : canAppeal(d) ? (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim()) file.mutate();
                }}
              >
                <span className="muted">{t("standing.appealUntil", { date: shortDate(d.appealUntil!) })}</span>
                <TextField
                  label={t("standing.appealLabel")}
                  hint={t("standing.appealHint", { n: text.length })}
                  placeholder={t("standing.appealPlaceholder")}
                  value={text}
                  onChange={(v) => setText(v.slice(0, 1000))}
                  multiline
                  error={file.error ? t(file.error instanceof ApiError ? file.error.messageKey : "common.error.title") : undefined}
                />
                <Button type="submit" disabled={!text.trim() || file.isPending}>{t("standing.appealSubmit")}</Button>
              </form>
            ) : d.appealUntil !== null && !d.reversed ? (
              <span className="muted">{t("standing.appealClosed")}</span>
            ) : null}
          </section>
        )}
      </QueryView>
    </>
  );
}
