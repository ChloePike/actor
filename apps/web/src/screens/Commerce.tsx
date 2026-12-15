import { isPayoutAddress, type Catalog, type CheckoutView, type CreatorRates, type CreatorStatus, type CreatorView, type LedgerEntry, type OrderItem, type PayoutList, type PayoutMethodView, type PayoutNetworkView, type PayoutQuote, type PayoutSource, type Plan, type PointsBalance, type PublicConfig, type StableToken, type SubscriptionView } from "@app/contracts";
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
                <CreatorRatesCard />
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

/** Boards CreatorJoined: every rate that applies to the creator now (cuts, overrides, payout fee, hold, networks) */
function CreatorRatesCard() {
  const t = useT();
  const q = useApi<CreatorRates>(["creator-rates"], "/me/creator/rates");
  return (
    <QueryView query={q} skeleton={<ListSkeleton rows={4} lines={1} avatar={0} />}>
      {(r) => (
        <div className="card stack" style={{ gap: 8 }}>
          <b>{t("creator.rates.title")}</b>
          {(["tip", "message", "drama"] as const).map((k) => (
            <div key={k} className="row">
              <span className="grow">{t(`creator.rates.cut.${k}`)}</span>
              <span>{t("creator.rates.pct", { n: r.cuts[k].pct })}</span>
              {r.cuts[k].source !== "default" ? <span className="muted" style={{ fontSize: 13 }}>{t(`creator.rates.source.${r.cuts[k].source}`)}</span> : null}
            </div>
          ))}
          <div className="row">
            <span className="grow">{t("creator.rates.payoutFee")}</span>
            <span>{t("creator.rates.pct", { n: r.payoutFeePct })}</span>
            {r.payoutFeeOverride ? <span className="muted" style={{ fontSize: 13 }}>{t("creator.rates.source.override")}</span> : null}
          </div>
          <div className="row">
            <span className="grow">{t("creator.rates.hold")}</span>
            <span>{t("wallet.hold.days", { n: r.hold.days })}</span>
          </div>
          <span className="muted" style={{ fontSize: 13 }}>{t(`wallet.hold.reason.${r.hold.reason}`)}</span>
          <b style={{ marginTop: 8 }}>{t("creator.rates.networks")}</b>
          {r.networks.map((n) => (
            <div key={n.id} className="row">
              <span className="grow">{`${n.name} \u00b7 ${n.tokens.join(" / ")}`}</span>
              <span className="muted" style={{ fontSize: 13 }}>{t("creator.rates.network", { min: n.minPoints, fee: money(n.feeMinor, "USD") })}</span>
            </div>
          ))}
        </div>
      )}
    </QueryView>
  );
}

/**
 * Wallet: withdrawable and held earnings of the viewer or, with ?account=, of a Character the viewer owns, payouts in
 * USDC/USDT to the viewer's payout address, and the payout history.
 */
export function Wallet() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const account = params.get("account");
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const sources = useApi<{ items: PayoutSource[] }>(["payout-sources"], "/me/payouts/sources");
  const payouts = useApi<PayoutList>(["payouts", account], account ? `/me/payouts?account=${encodeURIComponent(account)}` : "/me/payouts");
  // Members removed from the program can still withdraw what they earned
  const open = creator.data?.status === "approved" || creator.data?.status === "suspended";
  const chars = sources.data?.items.filter((x) => x.character) ?? [];
  return (
    <>
      <PageHeader back title={t("wallet.title")} />
      {creator.data && !open ? (
        <EmptyState icon="wallet" title={t("wallet.title")} text={t("wallet.locked")} />
      ) : (
        <>
          {chars.length ? (
            <div className="page-section row" style={{ gap: 8, flexWrap: "wrap" }}>
              <Chip selected={!account} onClick={() => setParams({}, { replace: true })}>{t("wallet.source.me")}</Chip>
              {chars.map((c) => <Chip key={c.accountId} selected={account === c.accountId} onClick={() => setParams({ account: c.accountId }, { replace: true })}>{c.displayName}</Chip>)}
            </div>
          ) : null}
          <QueryView query={payouts} skeleton={<ListSkeleton rows={3} lines={1} avatar={0} />}>
            {(d) => (
              <>
                <div className="page-section card stack" style={{ margin: 16 }}>
                  <span className="muted">{t("wallet.earnings")}</span>
                  <span style={{ fontSize: 32, fontWeight: 800 }}><Points value={d.earnings.available} size={28} /></span>
                  {d.earnings.available < 0 ? <span className="muted">{t("wallet.negative")}</span> : null}
                  <div className="row"><span className="grow muted">{t("wallet.pending")}</span><Points value={d.earnings.pending} /></div>
                  {d.earnings.nextRelease ? <span className="muted" style={{ fontSize: 13 }}>{t("wallet.nextRelease", { n: d.earnings.nextRelease.points, date: shortDate(d.earnings.nextRelease.at) })}</span> : null}
                  <span className="muted" style={{ fontSize: 13 }}>{`${t("wallet.hold.days", { n: d.hold.days })} \u00b7 ${t(`wallet.hold.reason.${d.hold.reason}`)}`}</span>
                </div>
                <WithdrawForm accountId={account} available={d.earnings.available} networks={d.networks} />
                <h2 className="page-section" style={{ fontSize: 18, margin: 0 }}>{t("wallet.records")}</h2>
                {d.items.length ? (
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

/** Amount, fees and the payout address; the address form shows when none is set or the creator changes it */
function WithdrawForm({ accountId, available, networks }: { accountId: string | null; available: number; networks: PayoutNetworkView[] }) {
  const t = useT();
  const qc = useQueryClient();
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
