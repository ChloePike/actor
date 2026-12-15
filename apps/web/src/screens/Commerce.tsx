import type { Catalog, CheckoutView, CreatorStatus, CreatorView, LedgerEntry, OrderItem, PayoutList, PayoutMethodView, PayoutQuote, Plan, PointsBalance, PublicConfig, SubscriptionView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Dialog, EmptyState, Icon, MenuRow, Points, Tabs, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { MessageKey } from "@app/i18n";
import { OrderStatus } from "../components/OrderStatus.tsx";
import { Empty, ErrorView, ListSkeleton, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { money, relativeTime, shortDate } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";
import { LegalLink } from "../components/LegalLink.tsx";

/** Creates the order and leaves for the provider's hosted checkout; the provider sends the user back with ?order= */
function useCheckout() {
  return useMutation({
    // locale names the purchase on the provider's checkout page
    mutationFn: (item: OrderItem) => api<CheckoutView>("/me/orders", { method: "POST", body: { item, locale: document.documentElement.lang } }),
    onSuccess: (r) => window.location.assign(r.redirectUrl),
  });
}

const TIER_NAMES: MessageKey[] = ["membership.tier0", "membership.tier1", "membership.tier2"];

export function Membership() {
  const t = useT();
  const { me } = useSession();
  const [period, setPeriod] = useState<Plan["period"]>("month");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const catalog = useApi<Catalog>(["catalog"], "/payments/catalog");
  const subs = useApi<{ items: SubscriptionView[] }>(["subscriptions"], "/me/subscriptions", !!me);
  const checkout = useCheckout();
  const until = subs.data?.items.reduce((max, s) => (s.tier === me?.tier ? Math.max(max, s.end) : max), 0);
  return (
    <>
      <PageHeader back title={t("membership.title")} />
      <OrderStatus invalidate={[["subscriptions"], ["points"], ["me"]]} />
      <Tabs items={[t("membership.monthly"), t("membership.yearly")]} active={period === "month" ? 0 : 1} onChange={(i) => setPeriod(i === 0 ? "month" : "year")} />
      <QueryView query={cfg} skeleton={<ListSkeleton rows={3} avatar={0} />}>
        {(c) => (
          <QueryView query={catalog} skeleton={<ListSkeleton rows={3} avatar={0} />}>
            {(cat) =>
              Object.entries(c.tiers).map(([tier, info]) => {
                const plan = cat.plans.find((p) => p.tier === Number(tier) && p.period === period);
                const current = me?.tier === Number(tier);
                return (
                  <section key={tier} className="page-section">
                    <div className="card stack" style={{ gap: 8 }}>
                      <div className="row">
                        <b className="grow" style={{ fontSize: 18 }}>{t(TIER_NAMES[Number(tier)] ?? "membership.tier0")}</b>
                        {plan ? <span><b>{money(plan.priceMinor, plan.currency)}</b> <span className="muted">{t(period === "month" ? "membership.perMonth" : "membership.perYear")}</span></span> : null}
                        {current ? <Chip selected>{t("membership.current")}</Chip> : null}
                      </div>
                      {info.blueCheck ? <div className="row muted"><Icon name="shield" size={18} />{t("membership.blueCheck")}</div> : null}
                      <div className="row muted"><Icon name="character" size={18} />{t("membership.slots", { n: info.characterSlots })}</div>
                      <div className="row muted"><Icon name="images" size={18} />{t("membership.stories", { n: info.storiesPerDay })}</div>
                      <div className="row muted"><Icon name="calendar" size={18} />{t("membership.autoPosts", { n: info.autoPostsPerDay })}</div>
                      {info.autoStory ? <div className="row muted"><Icon name="sparkle" size={18} />{t("membership.autoStory")}</div> : null}
                      {info.proactiveComments ? <div className="row muted"><Icon name="comment" size={18} />{t("membership.proactive")}</div> : null}
                      <div className="row muted"><Icon name="message" size={18} />{info.chatPerDay === null ? t("membership.chatUnlimited") : t("membership.chat", { n: info.chatPerDay })}</div>
                      {info.monthlyPoints ? <div className="row muted"><Points value={info.monthlyPoints} /> {t("membership.monthlyPoints")}</div> : null}
                      {info.editContent ? <div className="row muted"><Icon name="edit" size={18} />{t("membership.edit")}</div> : null}
                      {info.priority ? <div className="row muted"><Icon name="trend" size={18} />{t("membership.priority")}</div> : null}
                      {info.monetization ? <div className="row muted"><Icon name="cash" size={18} />{t("membership.monetization")}</div> : null}
                      {current && until ? <div className="muted">{t("membership.until", { date: shortDate(until) })}</div> : null}
                      {plan && me ? (
                        <Button block disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "subscription", planId: plan.id })}>
                          {t("membership.subscribe", { price: money(plan.priceMinor, plan.currency) })}
                        </Button>
                      ) : null}
                    </div>
                  </section>
                );
              })
            }
          </QueryView>
        )}
      </QueryView>
      <div className="page-section"><LegalLink doc="paid-services" /></div>
      {checkout.error ? <ErrorView error={checkout.error} /> : null}
    </>
  );
}

export function PointsScreen() {
  const t = useT();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const ledger = useApi<{ items: LedgerEntry[] }>(["points", "ledger"], "/me/points/ledger");
  const catalog = useApi<Catalog>(["catalog"], "/payments/catalog");
  const [sku, setSku] = useState<string | null>(null);
  const checkout = useCheckout();
  const packs = catalog.data?.packs ?? [];
  const pack = packs.find((p) => p.sku === sku) ?? packs[1] ?? packs[0];
  // Bonus relative to the smallest pack's points-per-price
  const base = packs[0] ? packs[0].points / packs[0].priceMinor : 0;
  return (
    <>
      <PageHeader back title={t("points.title")} />
      <OrderStatus invalidate={[["points"]]} />
      <div className="page-section card stack" style={{ margin: 16 }}>
        <span className="muted">{t("points.balance")}</span>
        <span style={{ fontSize: 32, fontWeight: 800 }}><Points value={balance.data?.balance ?? 0} size={28} /></span>
        {balance.data?.granted ? (
          <>
            <div className="row">
              <span className="grow muted">{t("points.bought")}</span>
              <Points value={balance.data.balance - balance.data.granted} />
            </div>
            <div className="row">
              <span className="grow muted">{t("points.granted")}</span>
              <Points value={balance.data.granted} />
            </div>
            {balance.data.nextExpiry ? <span className="muted">{t("points.grantExpires", { n: balance.data.nextExpiry.points, date: shortDate(balance.data.nextExpiry.at) })}</span> : null}
            <span className="muted">{t("points.grantFirst")}</span>
          </>
        ) : null}
      </div>
      <QueryView query={catalog} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />}>
        {(c) => (
          <section className="page-section stack">
            {c.packs.map((p) => {
              const bonus = Math.round((p.points / p.priceMinor / base - 1) * 100);
              return (
                <button key={p.sku} type="button" className="card option-card" aria-pressed={p.sku === pack?.sku} onClick={() => setSku(p.sku)}>
                  <Points value={p.points} />
                  <span className="grow muted">{bonus >= 5 ? t("points.packBonus", { n: bonus }) : null}</span>
                  <b>{money(p.priceMinor, p.currency)}</b>
                </button>
              );
            })}
            <span className="muted">{t("points.noRefund")}</span>
            <LegalLink doc="paid-services" />
            {pack ? (
              <Button block disabled={checkout.isPending} onClick={() => checkout.mutate({ kind: "points", sku: pack.sku })}>
                {t("points.topupFor", { price: money(pack.priceMinor, pack.currency) })}
              </Button>
            ) : null}
            {checkout.error ? <ErrorView error={checkout.error} /> : null}
          </section>
        )}
      </QueryView>
      <QueryView query={ledger} skeleton={<ListSkeleton rows={5} lines={1} avatar={0} />} empty={(d) => (d.items.length ? null : <Empty icon="points" title="points.empty" />)}>
        {(d) =>
          d.items.map((r) => (
            <MenuRow key={r.id} description={relativeTime(r.createdAt)} trailing={<Points value={Math.abs(r.delta)} sign={r.delta >= 0 ? "+" : "−"} />}>
              {t(`points.reason.${r.reason}` as MessageKey)}
            </MenuRow>
          ))
        }
      </QueryView>
    </>
  );
}

/** Boards CreatorProgram, CreatorNotEligible, CreatorApply, CreatorPending, CreatorRejected, CreatorJoined */
export function CreatorProgram() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useApi<CreatorView>(["creator"], "/me/creator");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const [confirm, setConfirm] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const apply = useMutation({
    mutationFn: (agreement: string) => api("/me/creator/apply", { method: "POST", body: { agreement } }),
    onSuccess: () => setConfirm(false),
    onSettled: () => qc.invalidateQueries({ queryKey: ["creator"] }),
  });
  const keep = cfg.data ? 100 - (cfg.data.cuts.tip ?? 0) : null;
  return (
    <>
      <PageHeader back title={t("creator.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={5} lines={1} avatar={0} />}>
        {(c) => {
          if (c.status === "applied") return <Empty icon="sparkle" title="creator.pending.title" text="creator.pending.text"><Button variant="secondary" onClick={() => navigate(-1)}>{t("common.back")}</Button></Empty>;
          if (c.status === "rejected" && c.reapplyAt) {
            return (
              <EmptyState icon="failed" title={t("creator.rejected.title")} text={t("creator.rejected.text", { date: shortDate(c.reapplyAt) })}>
                <Button variant="secondary" onClick={() => navigate("/settings/standing")}>{t("standing.title")}</Button>
              </EmptyState>
            );
          }
          if (c.status === "approved" || c.status === "suspended") {
            return (
              <section className="page-section stack" style={{ gap: 16 }}>
                <h1 style={{ margin: 0, fontSize: 28 }}>{t(c.status === "approved" ? "creator.joined.title" : "creator.status.suspended")}</h1>
                {c.status === "approved" && c.decidedAt ? <span className="muted">{t("creator.joined.since", { date: shortDate(c.decidedAt) })}</span> : null}
                {c.status === "suspended" ? <span className="muted">{t("creator.suspendedText")}</span> : null}
                <MenuRow onClick={() => navigate("/wallet")} trailing={<Icon name="back" size={18} className="flip" />}><span className="row"><Icon name="wallet" size={20} />{t("creator.benefit.wallet")}</span></MenuRow>
                {c.status === "approved" ? (
                  <>
                    <MenuRow onClick={() => navigate("/settings/messaging")} trailing={<Icon name="back" size={18} className="flip" />}><span className="row"><Icon name="cash" size={20} />{t("creator.benefit.paidMessages")}</span></MenuRow>
                    <MenuRow onClick={() => navigate("/analytics")} trailing={<Icon name="back" size={18} className="flip" />}><span className="row"><Icon name="trend" size={20} />{t("analytics.title")}</span></MenuRow>
                  </>
                ) : null}
              </section>
            );
          }
          const missing = c.checks.filter((k) => !k.ok).length;
          return (
            <section className="page-section stack" style={{ gap: 16 }}>
              <h1 style={{ margin: 0, fontSize: 28 }}>{t("creator.headline")}</h1>
              <p className="muted" style={{ margin: 0 }}>{t("creator.subhead")}</p>
              {keep !== null ? <div className="card"><div style={{ fontSize: 28, fontWeight: 800 }}>{keep}%</div><span className="muted">{t("creator.keep")}</span></div> : null}
              {(["wallet", "tips", "paidMessages", "dramaPricing"] as const).map((k) => (
                <div key={k} className="row"><Icon name="sparkle" /><span>{t(`creator.benefit.${k}`)}</span></div>
              ))}
              <b>{t("creator.checks.title")} {"\u00b7"} {missing ? t("creator.checks.missing", { n: missing }) : t("creator.checks.allMet")}</b>
              {c.checks.map((k) => (
                <div key={k.key} className="row">
                  <Icon name={k.ok ? "read" : "close"} size={18} />
                  <span className="grow">{t(`creator.check.${k.key}`)}</span>
                  <span className="muted">
                    {k.key === "followers" || k.key === "posts" ? `${k.value.toLocaleString()} / ${k.required.toLocaleString()}` : t(k.ok ? "creator.check.yes" : "creator.check.no")}
                  </span>
                </div>
              ))}
              {c.eligible ? <Button onClick={() => setConfirm(true)}>{t("creator.apply")}</Button> : <span className="muted">{t("creator.notEligibleHint")}</span>}
              {confirm ? (
                <Dialog title={t("creator.confirm.title")} text={t("creator.confirm.text")} onClose={() => setConfirm(false)}>
                  <label className="row">
                    <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
                    <span>{t("creator.agree", { version: c.agreement })}</span>
                  </label>
                  <LegalLink doc="creator-agreement" />
                  <Button disabled={!agreed || apply.isPending} onClick={() => apply.mutate(c.agreement)}>{t("creator.submit")}</Button>
                  {apply.error ? <ErrorView error={apply.error} /> : null}
                </Dialog>
              ) : null}
            </section>
          );
        }}
      </QueryView>
    </>
  );
}

export function Wallet() {
  const t = useT();
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const payouts = useApi<PayoutList>(["payouts"], "/me/payouts");
  // Members removed from the program can still withdraw what they earned
  const open = creator.data?.status === "approved" || creator.data?.status === "suspended";
  return (
    <>
      <PageHeader back title={t("wallet.title")} />
      {creator.data && !open ? (
        <EmptyState icon="wallet" title={t("wallet.title")} text={t("wallet.locked")} />
      ) : (
        <>
          <div className="page-section card stack" style={{ margin: 16 }}>
            <span className="muted">{t("wallet.earnings")}</span>
            <span style={{ fontSize: 32, fontWeight: 800 }}><Points value={balance.data?.earnings ?? 0} size={28} /></span>
          </div>
          {payouts.data && balance.data ? <WithdrawForm earnings={balance.data.earnings} minPoints={payouts.data.minPoints} /> : null}
          <h2 className="page-section" style={{ fontSize: 18, margin: 0 }}>{t("wallet.records")}</h2>
          <QueryView query={payouts} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />} empty={(d) => (d.items.length ? null : <Empty icon="cash" title="wallet.empty" />)}>
            {(d) =>
              d.items.map((p) => (
                <MenuRow key={p.id} description={`${relativeTime(p.createdAt)} \u00b7 ${t(`wallet.status.${p.status}`)}${p.note && p.status === "rejected" ? ` \u00b7 ${p.note}` : ""}`} trailing={<b>{money(p.amountMinor, p.currency)}</b>}>
                  <Points value={p.points} />
                </MenuRow>
              ))
            }
          </QueryView>
        </>
      )}
    </>
  );
}

function WithdrawForm({ earnings, minPoints }: { earnings: number; minPoints: number }) {
  const t = useT();
  const qc = useQueryClient();
  const [points, setPoints] = useState(String(Math.max(minPoints, earnings)));
  const [key, setKey] = useState(() => crypto.randomUUID());
  const n = Math.floor(Number(points)) || 0;
  const method = useApi<{ method: PayoutMethodView | null }>(["payout-method"], "/me/payout-method");
  const quote = useApi<PayoutQuote>(["payout-quote", n], `/me/payouts/quote?points=${n}`);
  const submit = useMutation({
    mutationFn: () => api<{ id: string }>("/me/payouts", { method: "POST", body: { points: n }, idempotencyKey: key }),
    onSuccess: () => {
      setKey(crypto.randomUUID());
      void qc.invalidateQueries({ queryKey: ["payouts"] });
      void qc.invalidateQueries({ queryKey: ["points"] });
    },
  });
  if (method.isPending) return <ListSkeleton rows={2} lines={1} avatar={0} />;
  if (method.error) return <ErrorView error={method.error} onRetry={() => void method.refetch()} />;
  const m = method.data?.method;
  if (!m?.ready) return <PayoutSetup pending={!!m} />;
  return (
    <section className="page-section stack">
      <TextField label={t("wallet.points")} type="number" inputMode="numeric" value={points} onChange={setPoints} />
      {quote.data ? (
        <>
          <div className="row"><span className="grow muted">{t("wallet.amount")}</span><b>{money(quote.data.amountMinor - quote.data.feeMinor, quote.data.currency)}</b></div>
          <div className="row"><span className="grow muted">{t("wallet.fee")}</span><span>{money(quote.data.feeMinor, quote.data.currency)}</span></div>
        </>
      ) : null}
      <div className="row">
        <span className="grow muted">{t("wallet.method")}</span>
        <span>{m.method ? (m.masked ? t("wallet.methodMasked", { method: t(`wallet.method.${m.method}`), last4: m.masked }) : t(`wallet.method.${m.method}`)) : null}</span>
      </div>
      <span className="muted">{t("wallet.minimum", { n: minPoints })}</span>
      <Button block disabled={submit.isPending || n < minPoints || n > earnings} onClick={() => submit.mutate()}>{t("wallet.submit")}</Button>
      {submit.error ? <ErrorView error={submit.error} /> : null}
    </section>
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
