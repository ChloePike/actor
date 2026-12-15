import { BLUE_TIER, type Catalog, type CheckoutView, type CreatorStatus, type CreatorView, type EarningsSummary, type LedgerEntry, type OrderItem, type PayoutList, type PayoutMethodView, type PayoutQuote, type Plan, type PointsBalance, type PublicConfig, type SubscriptionView, type TierEntitlements } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Dialog, EmptyState, Icon, MenuRow, Points, Skeleton, Tabs, TextField, VerifiedBadge, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import type { MessageKey } from "@app/i18n";
import { useOrderResult } from "../components/OrderStatus.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { SetCaption, SetLink, SetNote } from "../components/SettingsRows.tsx";
import "../components/commerce.css";
import { Empty, ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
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

/** Board Subscribe / SubscribeYear / SubscribeMine: prepaid periods (no auto-renewal), so there is nothing to cancel. */
export function Membership() {
  const t = useT();
  const { me } = useSession();
  const [period, setPeriod] = useState<Plan["period"]>("month");
  const [picked, setPicked] = useState<number | null>(null);
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const catalog = useApi<Catalog>(["catalog"], "/payments/catalog");
  const subs = useApi<{ items: SubscriptionView[] }>(["subscriptions"], "/me/subscriptions", !!me);
  const checkout = useCheckout();
  const result = useOrderResult([["subscriptions"], ["points"], ["me"]]);
  if (result) {
    return (
      <>
        <PageHeader back title={t("membership.title")} />
        {result}
      </>
    );
  }
  const until = subs.data?.items.reduce((max, s) => (s.tier === me?.tier ? Math.max(max, s.end) : max), 0);
  const plans = catalog.data?.plans ?? [];
  const monthly = (tier: number) => plans.find((p) => p.tier === tier && p.period === "month");
  // Yearly saving against twelve monthly periods of the same tier, the best across tiers
  const saving = Math.max(0, ...plans.filter((p) => p.period === "year").map((y) => {
    const m = monthly(y.tier);
    return m ? Math.round((1 - y.priceMinor / (m.priceMinor * 12)) * 100) : 0;
  }));
  const tiers = Object.entries(cfg.data?.tiers ?? {}).map(([k, info]) => ({ tier: Number(k), info })).filter((x) => plans.some((p) => p.tier === x.tier && p.period === period));
  const chosenTier = picked ?? tiers.at(-1)?.tier ?? null;
  const plan = plans.find((p) => p.tier === chosenTier && p.period === period);
  return (
    <div className="set-page">
      <PageHeader back title={t("membership.title")} />
      {me && me.tier > 0 && until ? (
        <div className="plan-mine">
          <div className="plan-card__head"><span className="plan-card__name">{t(tierName(me.tier))}</span>{me.tier >= BLUE_TIER ? <VerifiedBadge kind="blue" size={18} /> : null}</div>
          <div className="muted" style={{ marginTop: 4 }}>{t("membership.until", { date: shortDate(until) })}</div>
        </div>
      ) : null}
      <div className="chip-row">
        <Chip selected={period === "month"} onClick={() => setPeriod("month")}>{t("membership.monthly")}</Chip>
        <Chip selected={period === "year"} onClick={() => setPeriod("year")}>{saving > 0 ? t("membership.yearlySave", { n: saving }) : t("membership.yearly")}</Chip>
      </div>
      {cfg.isPending || catalog.isPending ? (
        <ListSkeleton rows={2} lines={4} avatar={0} />
      ) : cfg.error || catalog.error ? (
        <ErrorView error={cfg.error ?? catalog.error} onRetry={() => void (cfg.error ? cfg.refetch() : catalog.refetch())} />
      ) : (
        <div role="radiogroup" aria-label={t("membership.title")}>
          {tiers.map(({ tier, info }) => {
            const p = plans.find((x) => x.tier === tier && x.period === period)!;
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
                <span className="plan-card__price"><b>{money(p.priceMinor, p.currency)}</b><span className="muted"> {t(period === "month" ? "membership.perMonth" : "membership.perYear")}</span></span>
                <span className="plan-card__lines">{tierLines(info, t).map((l, i) => <span key={i}>{l}</span>)}</span>
              </button>
            );
          })}
        </div>
      )}
      <Link to="/membership/compare" className="plan-compare">{t("membership.compare")}</Link>
      {checkout.error ? <ErrorView error={checkout.error} /> : null}
      {plan && me ? (
        <div className="buy-bar">
          <span className="buy-bar__note">{period === "year" ? t("membership.perMonthEquiv", { price: money(Math.round(plan.priceMinor / 12), plan.currency) }) : t("membership.prepaid")}</span>
          <Button disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "subscription", planId: plan.id })}>
            {t("membership.subscribeTier", { tier: t(tierName(plan.tier)), price: money(plan.priceMinor, plan.currency) })}
          </Button>
        </div>
      ) : null}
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
        {balance.isPending ? <Skeleton width={120} height={40} /> : <div className="points-head__value"><Points value={b?.balance ?? 0} size={34} /></div>}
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
          <QueryView query={catalog} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />}>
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
                  <span style={{ display: "block" }}>{t(`points.reason.${r.reason}` as MessageKey)}</span>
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

const PERIODS = ["month", "last", "all"] as const;
type Period = (typeof PERIODS)[number];
const EARNED_REASONS: Record<string, MessageKey> = { tip_received: "wallet.income.tips", message_received: "wallet.income.messages", unlock_earned: "wallet.income.drama" };

function periodRange(p: Period): string {
  if (p === "all") return "";
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - (p === "last" ? 1 : 0), 1).getTime();
  const end = p === "last" ? new Date(now.getFullYear(), now.getMonth(), 1).getTime() : Date.now() + 60_000;
  return `?from=${start}&to=${end}`;
}

/** Earnings header shared by the wallet and the withdraw form: points that can be withdrawn and roughly what they pay out. */
function EarningsHead({ earnings }: { earnings: number | undefined }) {
  const t = useT();
  const quote = useApi<PayoutQuote>(["payout-quote", earnings], `/me/payouts/quote?points=${earnings}`, !!earnings);
  return (
    <div className="points-head">
      <div className="points-head__label">
        {t("wallet.available")}
        {quote.data ? ` · ${t("points.worth", { price: money(quote.data.amountMinor, quote.data.currency) })}` : null}
      </div>
      {earnings === undefined ? <Skeleton width={120} height={40} /> : <div className="points-head__value"><Points value={earnings} size={34} /></div>}
    </div>
  );
}

/** Boards Wallet, WalletEmpty, WalletLocked, WithdrawRecords, SkWallet */
export function Wallet() {
  const t = useT();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "records" ? 1 : 0;
  const [period, setPeriod] = useState<Period>("month");
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const payouts = useApi<PayoutList>(["payouts"], "/me/payouts");
  const income = useApi<EarningsSummary>(["earnings", period], `/me/earnings${periodRange(period)}`);
  // Members removed from the program can still withdraw what they earned
  const open = creator.data?.status === "approved" || creator.data?.status === "suspended";
  if (creator.data && !open) {
    return (
      <>
        <PageHeader back title={t("wallet.title")} />
        <div className="order-result">
          <EmptyState icon="sparkle" title={t("wallet.lockedTitle")} text={t("wallet.locked")}>
            <Button onClick={() => navigate("/creator")}>{t("wallet.learnCreator")}</Button>
          </EmptyState>
        </div>
      </>
    );
  }
  const earnings = balance.data?.earnings;
  const min = payouts.data?.minPoints ?? 0;
  return (
    <>
      <PageHeader back title={t("wallet.title")} />
      <EarningsHead earnings={earnings} />
      {earnings ? (
        <div className="set-actions" style={{ paddingTop: 4 }}>
          <Button block disabled={earnings < min} onClick={() => navigate("/wallet/withdraw")}>{t("wallet.withdraw")}</Button>
        </div>
      ) : null}
      <Tabs items={[t("wallet.income"), t("wallet.records")]} active={tab} onChange={(i) => setParams(i ? { tab: "records" } : {}, { replace: true })} />
      {tab === 0 ? (
        <>
          <div className="chip-row">
            {PERIODS.map((p) => <Chip key={p} selected={period === p} onClick={() => setPeriod(p)}>{t(`wallet.period.${p}`)}</Chip>)}
          </div>
          <QueryView
            query={income}
            skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />}
            empty={(d) => (d.items.length ? null : (
              <Empty icon="cash" title="wallet.income.empty" text="wallet.income.emptyText">
                <Button variant="secondary" onClick={() => navigate("/settings/messaging")}>{t("wallet.income.setPrices")}</Button>
              </Empty>
            ))}
          >
            {(d) => (
              <>
                {d.items.map((r) => (
                  <div key={r.reason} className="kv"><span>{t(EARNED_REASONS[r.reason] ?? (`points.reason.${r.reason}` as MessageKey))}</span><span><Points value={r.points} size={15} /></span></div>
                ))}
                <div className="kv"><span>{t(`wallet.net.${period}`)}</span><b><Points value={d.total} size={15} /></b></div>
                <SetCaption>{t("wallet.netHint")}</SetCaption>
              </>
            )}
          </QueryView>
        </>
      ) : (
        <QueryView query={payouts} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />} empty={(d) => (d.items.length ? null : <Empty icon="cash" title="wallet.empty" />)}>
          {(d) =>
            d.items.map((p) => (
              <div key={p.id} className="ledger-row">
                <span className="grow">
                  <b className="tnum" style={{ display: "block" }}>{money(p.amountMinor, p.currency)}</b>
                  <span className="ledger-row__time">{shortDate(p.createdAt)} · <Points value={p.points} size={13} /></span>
                </span>
                <span className="status-pill">{t(`wallet.status.${p.status}`)}{p.note && p.status === "rejected" ? ` · ${p.note}` : ""}</span>
              </div>
            ))
          }
        </QueryView>
      )}
    </>
  );
}

/** Board Withdraw */
export function Withdraw() {
  const t = useT();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const payouts = useApi<PayoutList>(["payouts"], "/me/payouts");
  return (
    <div className="set-page">
      <PageHeader back title={t("wallet.withdraw")} />
      <EarningsHead earnings={balance.data?.earnings} />
      {balance.isPending || payouts.isPending ? (
        <ListSkeleton rows={3} lines={1} avatar={0} />
      ) : balance.error || payouts.error ? (
        <ErrorView error={balance.error ?? payouts.error} onRetry={() => void (balance.error ? balance.refetch() : payouts.refetch())} />
      ) : balance.data && payouts.data ? (
        <WithdrawForm earnings={balance.data.earnings} minPoints={payouts.data.minPoints} />
      ) : null}
    </div>
  );
}

function WithdrawForm({ earnings, minPoints }: { earnings: number; minPoints: number }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [points, setPoints] = useState(String(Math.max(minPoints, earnings)));
  const [key, setKey] = useState(() => crypto.randomUUID());
  const n = Math.floor(Number(points)) || 0;
  const method = useApi<{ method: PayoutMethodView | null }>(["payout-method"], "/me/payout-method");
  const quote = useApi<PayoutQuote>(["payout-quote", n], `/me/payouts/quote?points=${n}`, n > 0);
  const submit = useMutation({
    mutationFn: () => api<{ id: string }>("/me/payouts", { method: "POST", body: { points: n }, idempotencyKey: key }),
    onSuccess: async () => {
      setKey(crypto.randomUUID());
      await Promise.all([qc.invalidateQueries({ queryKey: ["payouts"] }), qc.invalidateQueries({ queryKey: ["points"] })]);
      navigate("/wallet?tab=records", { replace: true });
    },
  });
  if (method.isPending) return <ListSkeleton rows={2} lines={1} avatar={0} />;
  if (method.error) return <ErrorView error={method.error} onRetry={() => void method.refetch()} />;
  const m = method.data?.method;
  if (!m?.ready) return <PayoutSetup pending={!!m} />;
  const invalid = n < minPoints ? t("wallet.belowMin", { n: minPoints.toLocaleString() }) : n > earnings ? t("wallet.overBalance") : undefined;
  return (
    <form
      className="set-page"
      style={{ minHeight: 0, flex: 1 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && !submit.isPending) submit.mutate();
      }}
    >
      <div style={{ padding: "4px 16px 0" }}>
        <TextField label={t("wallet.points")} hint={t("common.points")} type="number" inputMode="numeric" value={points} onChange={setPoints} error={points ? invalid : undefined} />
      </div>
      {quote.data && !invalid ? (
        <>
          <div className="kv"><span>{t("wallet.amount")}</span><b className="tnum">{money(quote.data.amountMinor - quote.data.feeMinor, quote.data.currency)}</b></div>
          <div className="kv"><span>{t("wallet.fee")}</span><span>{money(quote.data.feeMinor, quote.data.currency)}</span></div>
        </>
      ) : null}
      <div style={{ height: 1, background: "var(--line)", margin: "8px 0" }} />
      <SetLink
        icon="cash"
        title={t("wallet.method")}
        value={m.method ? (m.masked ? t("wallet.methodMasked", { method: t(`wallet.method.${m.method}`), last4: m.masked }) : t(`wallet.method.${m.method}`)) : null}
      />
      <SetNote>{t("wallet.minimum", { n: minPoints.toLocaleString() })}</SetNote>
      {submit.error ? <ErrorView error={submit.error} /> : null}
      <div className="set-page__foot">
        <Button type="submit" block disabled={submit.isPending || !!invalid}>{t("wallet.submit")}</Button>
      </div>
    </form>
  );
}

/** Payout details are entered on the provider's page; on return (?setup=1) the status is refreshed once */
function PayoutSetup({ pending }: { pending: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const returned = params.get("setup") === "1";
  const refresh = useMutation({
    mutationFn: () => api<{ method: PayoutMethodView | null }>("/me/payout-method/refresh", { method: "POST" }),
    onSettled: () => {
      setParams({}, { replace: true });
      void qc.invalidateQueries({ queryKey: ["payout-method"] });
    },
  });
  useEffect(() => {
    if (returned && !refresh.isPending) refresh.mutate();
  }, [returned]); // once per return from the provider
  const setup = useMutation({
    mutationFn: () => api<{ redirectUrl: string }>("/me/payout-method/setup", { method: "POST" }),
    onSuccess: (r) => window.location.assign(r.redirectUrl),
  });
  if (refresh.isPending) return <ListSkeleton rows={1} lines={1} avatar={0} />;
  return (
    <section className="page-section stack">
      {pending ? <span className="muted">{t("wallet.setupPending")}</span> : null}
      <Button block disabled={setup.isPending} onClick={() => setup.mutate()}>{t(pending ? "wallet.setupResume" : "wallet.setup")}</Button>
      {setup.error ? <ErrorView error={setup.error} /> : null}
    </section>
  );
}
