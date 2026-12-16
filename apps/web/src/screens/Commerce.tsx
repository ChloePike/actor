import { BLUE_TIER, isPayoutAddress, type Catalog, type ChangeMembership, type MembershipView, type CheckoutView, type CreatorStatus, type EarningsSummary, type LedgerEntry, type MembershipUsage, type OrderItem, type OrderView, type PayoutList, type PayoutMethodView, type PayoutNetworkView, type PayoutQuote, type PayoutSource, type Plan, type PointsBalance, type PublicConfig, type StableToken, type SubscriptionView, type TierEntitlements } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, EmptyState, Icon, MenuRow, Points, Skeleton, Tabs, TextField, VerifiedBadge, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { MessageKey } from "@app/i18n";
import { useOrder, useOrderResult } from "../components/OrderStatus.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { SetCaption, SetGroup, SetLink, SetNote } from "../components/SettingsRows.tsx";
import "../components/commerce.css";
import { LegalLink } from "../components/LegalLink.tsx";
import { Empty, ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { api, ApiError, refresh } from "../lib/api.ts";
import { money, relativeTime, shortDate } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

/** Creates the order and leaves for the provider's hosted checkout; the provider sends the user back with ?order= */
function useCheckout() {
  return useMutation({
    // locale names the purchase on the provider's checkout page
    mutationFn: (item: OrderItem) => api<CheckoutView>("/me/orders", { method: "POST", body: { item, locale: document.documentElement.lang } }),
    onSuccess: (r) => window.location.assign(r.redirectUrl),
  });
}

const TIER_NAMES: MessageKey[] = ["membership.tier0", "membership.tier1", "membership.tier2"];
const tierName = (tier: number): MessageKey => TIER_NAMES[tier] ?? "membership.tier0";

/** Feature lines of a plan card (board Subscribe), paired as the board pairs them. */
function tierLines(info: TierEntitlements, t: ReturnType<typeof useT>): ReactNode[] {
  const lines: ReactNode[] = [];
  if (info.blueCheck) lines.push(t("membership.blueCheck"));
  lines.push(t("membership.slotsShort", { n: info.characterSlots }), t("membership.stories", { n: info.storiesPerDay }), t("membership.autoPosts", { n: info.autoPostsPerDay }));
  if (info.autoStory) lines.push(t("membership.autoStory"));
  if (info.proactiveComments) lines.push(t("membership.proactive"));
  lines.push(info.chatPerDay === null ? t("membership.chatUnlimited") : t("membership.chat", { n: info.chatPerDay }));
  if (info.monthlyPoints) lines.push(<>{t("membership.monthlyGrant")} <Points value={info.monthlyPoints} size={14} /></>);
  if (info.editContent) lines.push(t("membership.edit"));
  if (info.priority) lines.push(t("membership.priority"));
  if (info.monetization) lines.push(t("membership.monetization"));
  if (lines.length <= 5) return lines;
  // Long lists pair up after the badge line, "a · b", so cards stay about five lines tall
  const head = info.blueCheck ? lines.splice(0, 1) : [];
  const paired: ReactNode[] = [];
  for (let i = 0; i < lines.length; i += 2) paired.push(lines[i + 1] === undefined ? lines[i] : <>{lines[i]} · {lines[i + 1]}</>);
  return [...head, ...paired];
}

/**
 * Boards Subscribe, SubscribeYear, SubscribeMine, SubscribeCancel, SubscribeFailed. A plan is an auto-renewing
 * membership: members manage it here (cancel at the end of the paid time, resume, payment method, plan change).
 */
export function Membership() {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me } = useSession();
  const [period, setPeriod] = useState<Plan["period"] | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const [dialog, setDialog] = useState<"cancel" | "yearly" | "declined" | null>(null);
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const catalog = useApi<Catalog>(["catalog"], "/payments/catalog");
  const subs = useApi<{ items: SubscriptionView[] }>(["subscriptions"], "/me/subscriptions", !!me);
  const mine = useApi<{ membership: MembershipView | null }>(["membership"], "/me/subscription", !!me);
  const usage = useApi<MembershipUsage>(["membership-usage"], "/me/membership/usage", !!me && me.tier > 0);
  const checkout = useCheckout();
  const order = useOrder().data;
  const change = useMutation({
    mutationFn: (input: ChangeMembership) => api<{ membership: MembershipView | null }>("/me/subscription", { method: "PATCH", body: input }),
    onSuccess: async (r, input) => {
      qc.setQueryData(["membership"], r);
      setDialog(null);
      // A plan change that starts now changes the tier in the access token
      if ("planId" in input) await refresh();
      await Promise.all([["subscriptions"], ["points"], ["me"], ["membership-usage"]].map((queryKey) => qc.invalidateQueries({ queryKey })));
    },
    onError: (e) => setDialog(e instanceof ApiError && e.code === "card_declined" ? "declined" : null),
  });
  const portal = useMutation({
    mutationFn: () => api<{ url: string }>("/me/subscription/portal", { method: "POST" }),
    onSuccess: (r) => window.location.assign(r.url),
  });
  const result = useOrderResult([["subscriptions"], ["points"], ["me"], ["membership"]], { failedInline: true });
  if (result) {
    return (
      <>
        <PageHeader back title={t("membership.title")} />
        {result}
      </>
    );
  }
  const m = mine.data?.membership ?? null;
  const until = subs.data?.items.reduce((max, s) => (s.tier === me?.tier ? Math.max(max, s.end) : max), 0);
  const plans = catalog.data?.plans ?? [];
  const tierInfo = cfg.data?.tiers ?? {};
  const monthly = (tier: number) => plans.find((p) => p.tier === tier && p.period === "month");
  // Yearly saving against twelve monthly periods of the same tier, the best across tiers
  const savingOf = (y: Plan) => {
    const mo = monthly(y.tier);
    return mo ? Math.round((1 - y.priceMinor / (mo.priceMinor * 12)) * 100) : 0;
  };
  const saving = Math.max(0, ...plans.filter((p) => p.period === "year").map(savingOf));
  const shownPeriod = period ?? m?.period ?? "month";
  const tiers = Object.entries(tierInfo).map(([k, info]) => ({ tier: Number(k), info })).filter((x) => plans.some((p) => p.tier === x.tier && p.period === shownPeriod));
  const chosenTier = picked ?? m?.tier ?? tiers.at(-1)?.tier ?? null;
  const plan = plans.find((p) => p.tier === chosenTier && p.period === shownPeriod);
  const yearly = m && m.period === "month" ? plans.find((p) => p.tier === m.tier && p.period === "year") : undefined;
  const failed = order?.status === "failed" && order.kind === "subscription";
  const closeFailed = () => navigate(location.pathname, { replace: true });
  const per = (p: Plan["period"]) => t(p === "month" ? "membership.perMonth" : "membership.perYear");

  let mineLine: string | null = null;
  if (m) {
    const next = m.nextPlanId ? plans.find((p) => p.id === m.nextPlanId) : undefined;
    mineLine = m.cancelAtEnd
      ? t("membership.endsOn", { date: shortDate(until || m.renewsAt) })
      : `${money(m.priceMinor, m.currency)} ${per(m.period)} · ${t("membership.renews", { date: shortDate(m.renewsAt) })}${next ? ` · ${t("membership.downgradeOn", { date: shortDate(m.renewsAt), tier: t(tierName(next.tier)) })}` : ""}`;
  } else if (until) {
    mineLine = t("membership.until", { date: shortDate(until) });
  }

  let buy: ReactNode = null;
  if (plan && me && !(m && plan.id === m.planId && !m.nextPlanId)) {
    const label = { tier: t(tierName(plan.tier)), price: money(plan.priceMinor, plan.currency) };
    if (m) {
      const upgrade = plan.tier > m.tier || (plan.tier === m.tier && plan.period === "year" && m.period === "month");
      buy = (
        <div className="buy-bar">
          <span className="buy-bar__note">{upgrade ? t("membership.changeNow") : t("membership.changeAtRenewal", { date: shortDate(m.renewsAt) })}</span>
          <Button disabled={change.isPending || m.status === "past_due"} onClick={() => change.mutate({ planId: plan.id, locale: document.documentElement.lang })}>{t("membership.changeTo", label)}</Button>
        </div>
      );
    } else {
      buy = (
        <div className="buy-bar">
          <span className="buy-bar__note">{plan.period === "year" ? t("membership.perMonthEquiv", { price: money(Math.round(plan.priceMinor / 12), plan.currency) }) : t("membership.autoRenew")}</span>
          <Button disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "subscription", planId: plan.id })}>{t("membership.subscribeTier", label)}</Button>
        </div>
      );
    }
  }

  return (
    <div className="set-page">
      <PageHeader back title={t("membership.title")} />
      {me && me.tier > 0 && mineLine ? (
        <>
          <div className="plan-mine">
            <div className="plan-card__head"><span className="plan-card__name">{t(tierName(me.tier))}</span>{me.tier >= BLUE_TIER ? <VerifiedBadge kind="blue" size={18} /> : null}</div>
            <div className="plan-mine__line">{mineLine}</div>
            {m?.status === "past_due" ? <div className="plan-mine__warn" role="alert">{t("membership.pastDue", { date: shortDate(until || m.renewsAt) })}</div> : null}
          </div>
          <SetCaption>{t("membership.usage.title")}</SetCaption>
          <MembershipUsageRows />
          <div className="plan-divider" />
        </>
      ) : null}
      {me ? (
        <div className="plan-links">
          {yearly && !m?.cancelAtEnd ? <SetLink icon="calendar" title={t("membership.toYearly")} value={savingOf(yearly) > 0 ? t("membership.save", { n: savingOf(yearly) }) : undefined} onClick={() => setDialog("yearly")} /> : null}
          {m ? <SetLink icon="cash" title={t("membership.payment")} value={m.cardLast4 ? t("membership.card", { last4: m.cardLast4 }) : undefined} disabled={portal.isPending} onClick={() => portal.mutate()} /> : null}
          <SetLink icon="wallet" title={t("membership.billing")} to="/membership/billing" />
          {m ? (
            m.cancelAtEnd
              ? <SetLink icon="refresh" title={t("membership.resume")} disabled={change.isPending} onClick={() => change.mutate({ cancelAtEnd: false })} />
              : <SetLink icon="close" title={t("membership.cancel")} onClick={() => setDialog("cancel")} />
          ) : null}
        </div>
      ) : null}
      {change.error && dialog !== "declined" ? <ErrorView error={change.error} /> : null}
      {portal.error ? <ErrorView error={portal.error} /> : null}
      <div className="chip-row">
        <Chip selected={shownPeriod === "month"} onClick={() => setPeriod("month")}>{t("membership.monthly")}</Chip>
        <Chip selected={shownPeriod === "year"} onClick={() => setPeriod("year")}>{saving > 0 ? t("membership.yearlySave", { n: saving }) : t("membership.yearly")}</Chip>
      </div>
      {cfg.isPending || catalog.isPending ? (
        // Board SkSubscribe: two plan cards
        <div aria-hidden>
          {[0, 1].map((i) => (
            <div key={i} className="plan-skel">
              <Skeleton width={90} height={16} />
              <Skeleton width={110} height={16} />
              <Skeleton width="60%" height={10} />
              <Skeleton width="70%" height={10} />
              <Skeleton width="50%" height={10} />
            </div>
          ))}
        </div>
      ) : cfg.error || catalog.error ? (
        <ErrorView error={cfg.error ?? catalog.error} onRetry={() => void (cfg.error ? cfg.refetch() : catalog.refetch())} />
      ) : (
        <div role="radiogroup" aria-label={t("membership.title")}>
          {tiers.map(({ tier, info }) => {
            const p = plans.find((x) => x.tier === tier && x.period === shownPeriod)!;
            const on = tier === chosenTier;
            return (
              <button key={tier} type="button" role="radio" aria-checked={on} className="plan-card" onClick={() => setPicked(tier)}>
                <span className="plan-card__head">
                  <span className="plan-card__name">{t(tierName(tier))}</span>
                  {info.blueCheck ? <VerifiedBadge kind="blue" size={18} /> : null}
                  {me?.tier === tier ? <span className="plan-card__current">{t("membership.current")}</span> : null}
                  <span className="grow" />
                  <span className={on ? "set-radio set-radio--on" : "set-radio"} aria-hidden="true" />
                </span>
                <span className="plan-card__price"><b>{money(p.priceMinor, p.currency)}</b><span className="muted"> {per(shownPeriod)}</span></span>
                <span className="plan-card__lines">{tierLines(info, t).map((l, i) => <span key={i}>{l}</span>)}</span>
              </button>
            );
          })}
        </div>
      )}
      <Link to="/membership/compare" className="plan-compare">{t("membership.compare")}</Link>
      <div className="page-section"><LegalLink doc="paid-services" /></div>
      {checkout.error ? <ErrorView error={checkout.error} /> : null}
      {buy}
      {dialog === "cancel" && m ? (
        <Dialog title={t("membership.cancelTitle", { tier: t(tierName(m.tier)) })} text={cancelText(t, until || m.renewsAt, Math.max(0, (usage.data?.characters.used ?? 0) - (tierInfo["0"]?.characterSlots ?? 0)), !!tierInfo[String(m.tier)]?.blueCheck)} onClose={() => setDialog(null)}>
          <Button onClick={() => setDialog(null)}>{t("membership.keep")}</Button>
          <Button variant="secondary" disabled={change.isPending} onClick={() => change.mutate({ cancelAtEnd: true })}>{t("membership.confirmCancel")}</Button>
        </Dialog>
      ) : null}
      {dialog === "yearly" && yearly ? (
        <Dialog title={t("membership.yearlyTitle")} text={t("membership.yearlyText", { price: money(yearly.priceMinor, yearly.currency) })} onClose={() => setDialog(null)}>
          <Button disabled={change.isPending} onClick={() => change.mutate({ planId: yearly.id, locale: document.documentElement.lang })}>{t("membership.toYearly")}</Button>
          <Button variant="secondary" onClick={() => setDialog(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
      {dialog === "declined" || failed ? (
        <Dialog title={t("order.failedTitle")} text={t("membership.declinedText")} onClose={() => (failed ? closeFailed() : setDialog(null))}>
          <Button
            disabled={portal.isPending || checkout.isPending}
            onClick={() => (failed ? checkout.mutate({ kind: "subscription", planId: order.sku }) : portal.mutate())}
          >
            {t("membership.changeCard")}
          </Button>
          <Button variant="secondary" onClick={() => (failed ? closeFailed() : setDialog(null))}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </div>
  );
}

/** Board SubscribeCancel: what ends with the membership */
function cancelText(t: ReturnType<typeof useT>, until: number, over: number, blue: boolean): string {
  const date = shortDate(until);
  if (over > 0) return t(blue ? "membership.cancelKeepPausedBlue" : "membership.cancelKeepPaused", { date, n: over });
  return t(blue ? "membership.cancelKeepBlue" : "membership.cancelKeep", { date });
}

/** Board SubscribeMine: what the tier allows and what is used of it */
function MembershipUsageRows() {
  const t = useT();
  const q = useApi<MembershipUsage>(["membership-usage"], "/me/membership/usage");
  if (q.isPending) return <ListSkeleton rows={3} lines={1} avatar={0} />;
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const u = q.data;
  return (
    <>
      <div className="kv"><span>{t("membership.usage.characters")}</span><span>{`${u.characters.used} / ${u.characters.slots}`}</span></div>
      <div className="kv"><span>{t("membership.usage.stories")}</span><span>{`${u.stories.used} / ${u.stories.limit}`}</span></div>
      <div className="kv"><span>{t("membership.usage.granted")}</span><span>{t("membership.usage.grantedValue", { n: u.grantedPoints.toLocaleString() })}</span></div>
    </>
  );
}

/** Billing records: charged orders, newest first */
export function MembershipBilling() {
  const t = useT();
  const kind = (o: OrderView) =>
    o.kind === "points" ? t("membership.order.points", { n: o.quantity }) : o.kind === "subscription" ? t("membership.order.subscription", { n: o.quantity }) : t("membership.order.slot");
  return (
    <div className="set-page">
      <PageHeader back title={t("membership.billing")} />
      <PagedList<OrderView> queryKey={["my-orders"]} path="/me/orders" skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />} empty={<Empty icon="cash" title="membership.billingEmpty" />}>
        {(o) => (
          <MenuRow key={o.id} description={`${shortDate(o.paidAt ?? o.createdAt)}${o.status === "paid" ? "" : ` \u00b7 ${t(`membership.order.status.${o.status === "refunded" ? "refunded" : "disputed"}`)}`}`} trailing={<b>{money(o.amountMinor, o.currency)}</b>}>
            {kind(o)}
          </MenuRow>
        )}
      </PagedList>
    </div>
  );
}

/** Board SubscribeCompare: every tier side by side. */
export function MembershipCompare() {
  const t = useT();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const rows: Array<{ icon: IconName; label: MessageKey; value: (e: TierEntitlements) => ReactNode }> = [
    { icon: "character", label: "membership.cmp.slots", value: (e) => e.characterSlots },
    { icon: "play", label: "membership.cmp.stories", value: (e) => e.storiesPerDay },
    { icon: "calendar", label: "membership.cmp.autoPosts", value: (e) => e.autoPostsPerDay },
    { icon: "play", label: "membership.autoStory", value: (e) => mark(e.autoStory) },
    { icon: "comment", label: "membership.cmp.comments", value: (e) => t(e.proactiveComments ? "membership.cmp.active" : "membership.cmp.passive") },
    { icon: "message", label: "membership.cmp.chat", value: (e) => (e.chatPerDay === null ? t("membership.cmp.unlimited") : e.chatPerDay.toLocaleString()) },
    { icon: "points", label: "membership.monthlyGrant", value: (e) => e.monthlyPoints.toLocaleString() },
    { icon: "edit", label: "membership.cmp.edit", value: (e) => mark(e.editContent) },
    { icon: "sparkle", label: "membership.cmp.priority", value: (e) => mark(e.priority) },
    { icon: "wallet", label: "membership.monetization", value: (e) => mark(e.monetization) },
  ];
  return (
    <>
      <PageHeader back title={t("membership.compareTitle")} />
      <QueryView query={cfg} skeleton={<ListSkeleton rows={8} lines={1} avatar={36} />}>
        {(c) => {
          const tiers = Object.entries(c.tiers).map(([k, e]) => ({ tier: Number(k), e }));
          return (
            <>
              <table className="cmp">
                <thead>
                  <tr>
                    <th scope="col"><span className="sr-only">{t("membership.compareTitle")}</span></th>
                    {tiers.map(({ tier }) => <th key={tier} scope="col">{t(tier === 0 ? "membership.cmp.free" : tier === 1 ? "membership.cmp.basic" : "membership.cmp.blue")}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.label}>
                      <th scope="row"><span className="set-row__icon"><Icon name={r.icon} size={18} /></span>{t(r.label)}</th>
                      {tiers.map(({ tier, e }, i) => <td key={tier} className={i === tiers.length - 1 ? "cmp__top" : undefined}>{r.value(e)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
              <SetNote>{t("membership.goldNote")}</SetNote>
            </>
          );
        }}
      </QueryView>
    </>
  );
}

const mark = (on: boolean) => (on ? <Icon name="sent" size={18} label="✓" /> : <span aria-hidden="true">—</span>);

const LEDGER_FILTERS = ["all", "in", "out"] as const;

/** Boards Points, PointsLedger, PointsLedgerEmpty, PointsDone, SkPoints */
export function PointsScreen() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "ledger" ? 1 : 0;
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const catalog = useApi<Catalog>(["catalog"], "/payments/catalog");
  const [sku, setSku] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof LEDGER_FILTERS)[number]>("all");
  const checkout = useCheckout();
  const result = useOrderResult([["points"]]);
  if (result) {
    return (
      <>
        <PageHeader back title={t("points.title")} />
        {result}
      </>
    );
  }
  const packs = catalog.data?.packs ?? [];
  const pack = packs.find((p) => p.sku === sku) ?? packs[1] ?? packs[0];
  // Bonus relative to the smallest pack's points-per-price
  const base = packs[0] ? packs[0].points / packs[0].priceMinor : 0;
  const prices = cfg.data?.pointPrices;
  const b = balance.data;
  return (
    <div className="set-page">
      <PageHeader back title={t("points.title")} />
      <div className="points-head">
        <div className="points-head__label">
          {t("points.balance")}
          {prices && tab === 0 ? <> · <Points value={1} size={12} /> {t("points.worth", { price: money(prices.centsPerPoint, "USD") })}</> : null}
        </div>
        {balance.isPending ? <span className="wallet-skel__amount" aria-hidden /> : <div className="points-head__value"><Points value={b?.balance ?? 0} size={34} /></div>}
        {b?.granted ? (
          <div className="points-head__grant">
            {t("points.grantSplit", { granted: b.granted.toLocaleString(), bought: (b.balance - b.granted).toLocaleString() })}
            {b.nextExpiry ? ` · ${t("points.grantExpires", { n: b.nextExpiry.points, date: shortDate(b.nextExpiry.at) })}` : ""}
            <br />
            {t("points.grantFirst")}
          </div>
        ) : null}
      </div>
      <Tabs items={[t("points.topup"), t("points.ledger")]} active={tab} onChange={(i) => setParams(i ? { tab: "ledger" } : {}, { replace: true })} />
      {tab === 0 ? (
        <>
          <QueryView query={catalog} skeleton={<div aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="pack-skel" />)}</div>}>
            {(c) => (
              <div role="radiogroup" aria-label={t("points.topup")}>
                {c.packs.map((p) => {
                  const bonus = Math.round((p.points / p.priceMinor / base - 1) * 100);
                  const on = p.sku === pack?.sku;
                  return (
                    <button key={p.sku} type="button" role="radio" aria-checked={on} className="pack-card" onClick={() => setSku(p.sku)}>
                      <span className="grow">
                        <span className="pack-card__points"><Points value={p.points} size={18} /></span>
                        <span className="pack-card__sub">{bonus >= 5 ? t("points.packBonus", { n: bonus }) : prices ? t("points.packImages", { n: Math.floor(p.points / prices.image) }) : null}</span>
                      </span>
                      <b className="tnum">{money(p.priceMinor, p.currency)}</b>
                    </button>
                  );
                })}
              </div>
            )}
          </QueryView>
          {prices && cfg.data ? (
            <>
              <SetCaption>{t("points.uses")}</SetCaption>
              <div className="kv"><span>{t("points.use.image")}</span><span><Points value={prices.image} size={15} /></span></div>
              <div className="kv"><span>{t("points.use.video")}</span><span><Points value={prices.video} size={15} /></span></div>
              <div className="kv"><span>{t("points.use.boost")}</span><span>{t("points.from", { n: cfg.data.boost.minPoints.toLocaleString() })}</span></div>
              <div className="kv"><span>{t("points.use.slot")}</span><span>{t("points.perMonth", { n: cfg.data.extraSlotPoints.toLocaleString() })}</span></div>
            </>
          ) : null}
          <div className="page-section"><LegalLink doc="paid-services" /></div>
          {checkout.error ? <ErrorView error={checkout.error} /> : null}
          {pack ? (
            <div className="buy-bar">
              <span className="buy-bar__note">{t("points.noRefund")}</span>
              <Button disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "points", sku: pack.sku })}>{t("points.topupFor", { price: money(pack.priceMinor, pack.currency) })}</Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="chip-row">
            {LEDGER_FILTERS.map((f) => <Chip key={f} selected={filter === f} onClick={() => setFilter(f)}>{t(`points.filter.${f}`)}</Chip>)}
          </div>
          <PagedList<LedgerEntry>
            key={filter}
            queryKey={["points", "ledger", filter]}
            path={`/me/points/ledger${filter === "all" ? "" : `?direction=${filter}`}`}
            skeleton={<ListSkeleton rows={5} lines={2} avatar={0} />}
            empty={<Empty icon="points" title="points.empty" text="points.emptyText" />}
          >
            {(r) => (
              <div key={r.id} className="ledger-row">
                <span className="grow">
                  <span style={{ display: "block" }}>{r.detail ? t(`points.detail.${r.detail.code}`, r.detail.params) : t(`points.reason.${r.reason}` as MessageKey)}</span>
                  <span className="ledger-row__time">{relativeTime(r.createdAt)}</span>
                </span>
                <b className="tnum"><Points value={Math.abs(r.delta)} sign={r.delta >= 0 ? "+" : "−"} size={15} /></b>
              </div>
            )}
          </PagedList>
        </>
      )}
    </div>
  );
}

/**
 * Wallet: withdrawable and held earnings of the viewer or, with ?account=, of a Character the viewer owns, payouts in
 * USDC/USDT to the viewer's payout address, and the payout history.
 */
/** Board SkWallet: the balance, the withdraw button and the first record rows */
function WalletSkeleton() {
  const t = useT();
  return (
    <div role="status" aria-label={t("common.loading")}>
      <div aria-hidden>
        <div className="stack" style={{ padding: "22px 16px 12px" }}>
          <Skeleton width={110} height={10} />
          <span className="wallet-skel__amount" />
        </div>
        <div style={{ padding: "0 16px 12px" }}><span className="rail-skel__btn" style={{ display: "block", width: "auto", height: 40 }} /></div>
        {([[90, 70], [110, 60], [80, 80], [100, 70], [70, 60]] as const).map(([a, b], i) => (
          <div key={i} className="stats-skel__pair"><Skeleton width={a} height={12} /><Skeleton width={b} height={12} /></div>
        ))}
      </div>
    </div>
  );
}

export function Wallet() {
  const t = useT();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const account = params.get("account");
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const sources = useApi<{ items: PayoutSource[] }>(["payout-sources"], "/me/payouts/sources");
  const payouts = useApi<PayoutList>(["payouts", account], account ? `/me/payouts?account=${encodeURIComponent(account)}` : "/me/payouts");
  // Members removed from the program can still withdraw what they earned
  const open = creator.data?.status === "approved" || creator.data?.status === "suspended";
  const chars = sources.data?.items.filter((x) => x.character) ?? [];
  const tab = params.get("tab") === "records" ? 1 : 0;
  const cents = useApi<PublicConfig>(["config"], "/config").data?.pointPrices?.centsPerPoint;
  return (
    <>
      <PageHeader back title={t("wallet.title")} />
      {creator.data && !open ? (
        <div className="order-result">
          <EmptyState icon="sparkle" title={t("wallet.lockedTitle")} text={t("wallet.locked")}>
            <Button onClick={() => navigate("/creator")}>{t("wallet.learnCreator")}</Button>
          </EmptyState>
        </div>
      ) : (
        <>
          {chars.length ? (
            <div className="page-section row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Chip selected={!account} onClick={() => setParams((p) => (p.delete("account"), p), { replace: true })}>{t("wallet.source.me")}</Chip>
              {chars.map((c) => <Chip key={c.accountId} selected={account === c.accountId} onClick={() => setParams((p) => (p.set("account", c.accountId), p), { replace: true })}>{c.displayName}</Chip>)}
            </div>
          ) : null}
          <QueryView query={payouts} skeleton={<WalletSkeleton />}>
            {(d) => (
              <>
                <WalletBalance d={d} cents={cents}>
                  <Button size="sm" disabled={d.earnings.available <= 0} onClick={() => navigate(account ? `/wallet/withdraw?account=${encodeURIComponent(account)}` : "/wallet/withdraw")}>{t("wallet.withdraw")}</Button>
                </WalletBalance>
                <Tabs items={[t("wallet.tab.income"), t("wallet.tab.records")]} active={tab} onChange={(i) => setParams((p) => (i ? p.set("tab", "records") : p.delete("tab"), p), { replace: true })} />
                {tab === 0 ? (
                  account ? <SetNote>{t("wallet.incomeAll")}</SetNote> : <EarningsSection />
                ) : d.items.length ? (
                  d.items.map((p) => (
                    <MenuRow
                      key={p.id}
                      description={`${relativeTime(p.createdAt)} \u00b7 ${t(`wallet.status.${p.status}`)}${p.token && p.network ? ` \u00b7 ${p.token} ${d.networks.find((n) => n.id === p.network)?.name ?? p.network}` : ""}${p.note && p.status === "rejected" ? ` \u00b7 ${p.note}` : ""}`}
                      trailing={p.explorerUrl ? <a href={p.explorerUrl} target="_blank" rel="noreferrer"><b>{money(p.amountMinor - p.feeMinor, p.currency)}</b></a> : <b>{money(p.amountMinor - p.feeMinor, p.currency)}</b>}
                    >
                      <Points value={p.points} />
                    </MenuRow>
                  ))
                ) : (
                  <Empty icon="cash" title="wallet.empty" />
                )}
              </>
            )}
          </QueryView>
        </>
      )}
    </>
  );
}

/** Withdrawable earnings (with their USD value), the held part and when it frees up */
function WalletBalance({ d, cents, children }: { d: PayoutList; cents: number | undefined; children?: ReactNode }) {
  const t = useT();
  return (
    <div className="page-section card stack" style={{ margin: 16 }}>
      <span className="muted">{cents && d.earnings.available > 0 ? t("wallet.earningsWorth", { price: money(d.earnings.available * cents, "USD") }) : t("wallet.earnings")}</span>
      <div className="row">
        <span className="grow" style={{ fontSize: 32, fontWeight: 800 }}><Points value={d.earnings.available} size={28} /></span>
        {children}
      </div>
      {d.earnings.available < 0 ? <span className="muted">{t("wallet.negative")}</span> : null}
      <div className="row"><span className="grow muted">{t("wallet.pending")}</span><Points value={d.earnings.pending} /></div>
      {d.earnings.nextRelease ? <span className="muted" style={{ fontSize: 13 }}>{t("wallet.nextRelease", { n: d.earnings.nextRelease.points, date: shortDate(d.earnings.nextRelease.at) })}</span> : null}
      <span className="muted" style={{ fontSize: 13 }}>{`${t("wallet.hold.days", { n: d.hold.days })} \u00b7 ${t(`wallet.hold.reason.${d.hold.reason}`)}`}</span>
    </div>
  );
}

/** Board Withdraw: amount, fees and the payout address for the viewer or, with ?account=, a Character it owns */
export function WalletWithdraw() {
  const t = useT();
  const [params] = useSearchParams();
  const account = params.get("account");
  const payouts = useApi<PayoutList>(["payouts", account], account ? `/me/payouts?account=${encodeURIComponent(account)}` : "/me/payouts");
  const cents = useApi<PublicConfig>(["config"], "/config").data?.pointPrices?.centsPerPoint;
  return (
    <>
      <PageHeader back title={t("wallet.withdraw")} />
      <QueryView query={payouts} skeleton={<WalletSkeleton />}>
        {(d) => (
          <>
            <WalletBalance d={d} cents={cents} />
            <WithdrawForm accountId={account} available={d.earnings.available} networks={d.networks} />
          </>
        )}
      </QueryView>
    </>
  );
}

const EARNING_PERIODS = ["month", "lastMonth", "all"] as const;

/** Board Wallet: income by kind with the platform cut for a period (UTC months), split by account; WalletEmpty before any */
function EarningsSection() {
  const t = useT();
  const navigate = useNavigate();
  const [period, setPeriod] = useState(0);
  const key = EARNING_PERIODS[period] ?? "month";
  const now = new Date();
  const monthStart = (back: number) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1);
  const range = [`from=${monthStart(0)}`, `from=${monthStart(1)}&to=${monthStart(0)}`, "from=0"][period];
  const all = useApi<EarningsSummary>(["earnings", "all"], "/me/earnings?from=0");
  const q = useApi<EarningsSummary>(["earnings", key], `/me/earnings?${range}`);
  if (all.data && !all.data.gross) {
    return (
      <EmptyState icon="cash" title={t("wallet.income.emptyTitle")} text={t("wallet.income.empty")}>
        <Button onClick={() => navigate("/settings/messaging")}>{t("wallet.income.setPricing")}</Button>
      </EmptyState>
    );
  }
  const row = (label: string, value: number, sign?: "\u2212") => (
    <div className="row"><span className="grow muted">{label}</span><b className="tnum"><Points value={value} sign={sign} size={15} /></b></div>
  );
  return (
    <section className="page-section stack">
      <Tabs items={EARNING_PERIODS.map((p) => t(`wallet.period.${p}`))} active={period} onChange={setPeriod} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />}>
        {(e) => (
          <>
            {e.items.length ? e.items.map((x) => <div key={x.reason}>{row(t(`wallet.income.${x.reason}`), x.gross)}</div>) : <span className="muted">{t("wallet.income.none")}</span>}
            {e.fee ? row(t("wallet.income.fee", { pct: Math.round((e.fee / e.gross) * 100) }), e.fee, "\u2212") : null}
            {row(t(`wallet.income.net.${key}`), e.total)}
            {e.accounts.length > 1 ? (
              <>
                <h3 style={{ fontSize: 15, margin: "8px 0 0" }}>{t("wallet.income.byAccount")}</h3>
                {e.accounts.map((a) => (
                  <div key={a.accountId} className="row" style={{ gap: 10 }}>
                    <Avatar src={a.avatar} size={28} alt={a.displayName} />
                    <span className="grow">{a.displayName}</span>
                    <b className="tnum"><Points value={a.points} size={15} /></b>
                  </div>
                ))}
              </>
            ) : null}
          </>
        )}
      </QueryView>
    </section>
  );
}

/** Amount, fees and the payout address; the address form shows when none is set or the creator changes it */
function WithdrawForm({ accountId, available, networks }: { accountId: string | null; available: number; networks: PayoutNetworkView[] }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [points, setPoints] = useState(String(Math.max(0, available)));
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [editing, setEditing] = useState(false);
  const n = Math.floor(Number(points)) || 0;
  const method = useApi<{ method: PayoutMethodView | null }>(["payout-method"], "/me/payout-method");
  const quote = useApi<PayoutQuote>(["payout-quote", n], `/me/payouts/quote?points=${n}`);
  const submit = useMutation({
    mutationFn: () => api<{ id: string }>("/me/payouts", { method: "POST", body: { points: n, accountId: accountId ?? undefined }, idempotencyKey: key }),
    onSuccess: () => {
      setKey(crypto.randomUUID());
      void qc.invalidateQueries({ queryKey: ["payouts"] });
      void qc.invalidateQueries({ queryKey: ["payout-sources"] });
      void qc.invalidateQueries({ queryKey: ["points"] });
      void navigate(accountId ? `/wallet?tab=records&account=${encodeURIComponent(accountId)}` : "/wallet?tab=records", { replace: true });
    },
  });
  if (method.isPending) return <ListSkeleton rows={2} lines={1} avatar={0} />;
  if (method.error) return <ErrorView error={method.error} onRetry={() => void method.refetch()} />;
  const m = method.data?.method;
  if (!m || editing) return <PayoutAddressForm current={m ?? null} networks={networks} onDone={() => setEditing(false)} />;
  const network = networks.find((x) => x.id === m.network);
  const held = m.usableAt > Date.now();
  return (
    <section className="page-section stack">
      <TextField label={t("wallet.points")} type="number" inputMode="numeric" value={points} onChange={setPoints} />
      {quote.data ? (
        <>
          <div className="row"><span className="grow muted">{t("wallet.amount")}</span><b>{money(Math.max(0, quote.data.amountMinor - quote.data.feeMinor), quote.data.currency)}</b></div>
          <div className="row"><span className="grow muted">{t("wallet.fee")}</span><span>{money(quote.data.feeMinor - quote.data.networkFeeMinor, quote.data.currency)}</span></div>
          <div className="row"><span className="grow muted">{t("wallet.networkFee")}</span><span>{money(quote.data.networkFeeMinor, quote.data.currency)}</span></div>
        </>
      ) : null}
      <div className="row">
        <span className="grow muted">{t("wallet.method")}</span>
        <span>{`${m.token} \u00b7 ${network?.name ?? m.network}`}</span>
      </div>
      <span style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 13, overflowWrap: "anywhere" }}>{m.address}</span>
      {held ? <span className="muted">{t("wallet.addressHold", { date: shortDate(m.usableAt) })}</span> : null}
      <Button variant="secondary" size="sm" onClick={() => setEditing(true)}>{t("wallet.changeAddress")}</Button>
      {quote.data ? <span className="muted">{t("wallet.minimum", { n: quote.data.minPoints })}</span> : null}
      <Button block disabled={submit.isPending || held || !quote.data || n < quote.data.minPoints || n > available} onClick={() => submit.mutate()}>{t("wallet.submit")}</Button>
      {submit.error ? <ErrorView error={submit.error} /> : null}
    </section>
  );
}

/** Network, token and address; the address is checked against the network's format here and on the server */
function PayoutAddressForm({ current, networks, onDone }: { current: PayoutMethodView | null; networks: PayoutNetworkView[]; onDone: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [network, setNetwork] = useState(current?.network ?? networks[0]?.id ?? "");
  const net = networks.find((x) => x.id === network);
  const [token, setToken] = useState<StableToken>(current?.token ?? net?.tokens[0] ?? "USDC");
  const [address, setAddress] = useState(current?.address ?? "");
  const valid = !!net && net.tokens.includes(token) && isPayoutAddress(net.family, address.trim());
  const save = useMutation({
    mutationFn: () => api<{ method: PayoutMethodView }>("/me/payout-method", { method: "PUT", body: { network, token, address: address.trim() } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["payout-method"] });
      onDone();
    },
  });
  return (
    <section className="page-section stack">
      <b>{t("wallet.address.title")}</b>
      <span className="muted">{t("wallet.address.text")}</span>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        {networks.map((x) => (
          <Chip key={x.id} selected={network === x.id} onClick={() => { setNetwork(x.id); if (!x.tokens.includes(token)) setToken(x.tokens[0]!); }}>{x.name}</Chip>
        ))}
      </div>
      <div className="row" style={{ gap: 8 }}>
        {(net?.tokens ?? []).map((tk) => <Chip key={tk} selected={token === tk} onClick={() => setToken(tk)}>{tk}</Chip>)}
      </div>
      <TextField label={t("wallet.address.label")} value={address} onChange={setAddress} error={address.trim() && !valid ? t("error.payout_address_invalid") : undefined} />
      {current ? <span className="muted">{t("wallet.address.holdNote")}</span> : null}
      <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      {current ? <Button block variant="secondary" onClick={onDone}>{t("common.cancel")}</Button> : null}
      {save.error ? <ErrorView error={save.error} /> : null}
    </section>
  );
}
