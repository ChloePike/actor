import type { CreatorCheck, CreatorRates, CreatorView, EarningsSummary, PointsBalance, PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, EmptyState, Icon, Points, Sheet, Skeleton, Switch, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import type { MessageKey } from "@app/i18n";
import { LegalLink } from "../components/LegalLink.tsx";
import { SetCaption, SetGroup, SetLink, SetNote } from "../components/SettingsRows.tsx";
import { TIP_AMOUNTS } from "../components/TipSheet.tsx";
import "../components/creator.css";
import { ErrorView, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { money, monthYear, queueDay, shortDate } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

// The calculator and the message-price chips illustrate with sample prices; real prices are set per account
const SAMPLE_START = 200;
const SAMPLE_PER_MESSAGE = 5;
const PAYOUT_DAYS = 3;

function Hero({ title, sub, keep, children }: { title: string; sub: string; keep: number | null; children?: ReactNode }) {
  const t = useT();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const slots = cfg.data ? Math.max(...Object.values(cfg.data.tiers).map((x) => x.characterSlots)) : null;
  return (
    <div className="cp-hero">
      <i className="cp-blob cp-b1" aria-hidden />
      <i className="cp-blob cp-b2" aria-hidden />
      <span className="cp-fl cp-fl1" aria-hidden><Avatar size={52} stories={3} unseen={3} /></span>
      <span className="cp-fl cp-fl2" aria-hidden><Avatar size={36} stories={2} unseen={2} /></span>
      <span className="cp-fl cp-fl3" aria-hidden><Avatar size={44} stories={4} unseen={2} /></span>
      <div className="cp-hero__body">
        <div className="cp-badge"><Icon name="sparkle" size={16} />{t("creator.title")}</div>
        <h1 className="cp-title">{title}</h1>
        <div className="cp-sub">{sub}</div>
        <div className="cp-stats">
          {keep !== null ? <div><b>{keep}%</b><span>{t("creator.keep")}</span></div> : null}
          <div><b>{t("creator.stat.days", { n: PAYOUT_DAYS })}</b><span>{t("creator.stat.payout")}</span></div>
          {slots ? <div><b>{t("creator.stat.slots", { n: slots })}</b><span>{t("creator.stat.characters")}</span></div> : null}
        </div>
        {children ? <div className="cp-hero__action">{children}</div> : null}
      </div>
    </div>
  );
}

function Benefit({ icon, title, text, params, wide, half, children }: { icon: IconName; title: MessageKey; text: MessageKey; params?: Record<string, string | number>; wide?: ReactNode; half?: boolean; children?: ReactNode }) {
  const t = useT();
  return (
    <div className={`cp-card${wide ? " cp-card--wide" : half ? " cp-card--half" : ""}`}>
      <div className="cp-card__row">
        <div className="grow">
          <span className="cp-card__icon"><Icon name={icon} size={20} /></span>
          <div className="cp-card__title">{t(title)}</div>
          <div className="cp-card__text">{t(text, params)}</div>
        </div>
        {wide}
      </div>
      {children ? <div className="cp-pills">{children}</div> : null}
    </div>
  );
}

function Benefits({ keep }: { keep: number | null }) {
  const t = useT();
  const heat = useApi<PublicConfig>(["config"], "/config").data?.heatPoolShare;
  return (
    <>
      <h2 className="cp-h2">{t("creator.benefitsTitle")}</h2>
      <div className="cp-grid">
        <Benefit
          icon="wallet"
          title="creator.benefit.wallet"
          text="creator.benefit.walletText"
          wide={keep !== null ? <div className="cp-big"><b>{keep}%</b><span>{t("creator.benefit.keepShort")}</span></div> : null}
        />
        <Benefit icon="gift" title="creator.benefit.tips" text="creator.benefit.tipsText" half>
          {TIP_AMOUNTS.slice(1).map((n, i) => <span key={n} className={`cp-pill${i === 1 ? " cp-pill--on" : ""}`}><Points value={n} size={13} /></span>)}
        </Benefit>
        <Benefit icon="message" title="creator.benefit.paidMessages" text="creator.benefit.paidMessagesText" half>
          <span className="cp-pill">{t("creator.benefit.start")} <Points value={SAMPLE_START} size={13} /></span>
          <span className="cp-pill">{t("creator.benefit.each")} <Points value={SAMPLE_PER_MESSAGE} size={13} /></span>
        </Benefit>
        <Benefit icon="trend" title="creator.benefit.recommend" text="creator.benefit.recommendText" half />
        <Benefit icon="play" title="creator.benefit.dramaPricing" text="creator.benefit.dramaText" half />
        {heat != null ? <Benefit icon="cash" title="creator.benefit.heat" text="creator.benefit.heatText" params={{ n: heat }} half /> : null}
      </div>
    </>
  );
}

function Checks({ checks }: { checks: CreatorCheck[] }) {
  const t = useT();
  const missing = checks.filter((k) => !k.ok).length;
  return (
    <>
      <SetCaption>{t("creator.checks.title")} · {missing ? t("creator.checks.missing", { n: missing }) : t("creator.checks.allMet")}</SetCaption>
      <div className="cp-checks">
        {checks.map((k) => {
          const numeric = k.key === "followers" || k.key === "posts";
          return (
            <div key={k.key} className="cp-check">
              <span className={`cp-check__mark${k.ok ? " cp-check__mark--ok" : ""}`}>
                {k.ok ? <Icon name="sent" size={16} strong label={t("creator.check.met")} /> : null}
              </span>
              <div className="grow">
                <div className="cp-check__line">
                  <span>{t(`creator.check.${k.key}`)}</span>
                  <span className="cp-check__value">
                    {numeric
                      ? k.key === "posts"
                        ? t("creator.check.postsValue", { n: k.value.toLocaleString(), required: k.required.toLocaleString() })
                        : `${k.value.toLocaleString()} / ${k.required.toLocaleString()}`
                      : t(k.ok ? (k.key === "tier" ? "creator.check.on" : "creator.check.yes") : "creator.check.no")}
                  </span>
                </div>
                {numeric && !k.ok ? (
                  <div className="cp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={k.required} aria-valuenow={k.value}>
                    <div style={{ width: `${Math.min(100, (k.value / Math.max(1, k.required)) * 100)}%` }} />
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function Calculator({ cut }: { cut: number }) {
  const t = useT();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const [people, setPeople] = useState(500);
  const net = Math.round(people * SAMPLE_START * (1 - cut / 100));
  const cents = cfg.data?.pointPrices?.centsPerPoint;
  return (
    <>
      <SetCaption>{t("creator.calc.title")}</SetCaption>
      <div className="cp-calc">
        <label className="cp-calc__line">
          <span>{t("creator.calc.if")}</span>
          <b>{t("creator.calc.people", { n: people.toLocaleString() })}</b>
          <input className="cp-range" type="range" min={0} max={1000} step={10} value={people} onChange={(e) => setPeople(Number(e.target.value))} style={{ ["--p" as string]: `${people / 10}%` }} />
        </label>
        <div className="cp-calc__label">{t("creator.calc.net")}</div>
        <div className="cp-calc__value"><Points value={net} size={34} /></div>
        <div className="cp-calc__note">
          {cents ? `${t("points.worth", { price: money(net * cents, "USD") })} · ` : ""}
          {t("creator.calc.note", { price: SAMPLE_START, cut })}
        </div>
      </div>
    </>
  );
}

function Faq() {
  const t = useT();
  return (
    <>
      <SetCaption>{t("creator.faq.title")}</SetCaption>
      <SetGroup>
        {(["cost", "characters", "removal"] as const).map((k) => (
          <SetLink key={k} icon="help" title={t(`creator.faq.${k}`)} sub={t(`creator.faq.${k}Answer`)} chevron={false} />
        ))}
      </SetGroup>
    </>
  );
}

function ApplySheet({ agreement, onClose }: { agreement: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [agreed, setAgreed] = useState(false);
  const apply = useMutation({
    mutationFn: () => api("/me/creator/apply", { method: "POST", body: { agreement } }),
    onSuccess: onClose,
    onSettled: () => qc.invalidateQueries({ queryKey: ["creator"] }),
  });
  return (
    <Sheet title={t("creator.confirm.title")} onClose={onClose}>
      <div className="cp-sheet">
        <p className="cp-sheet__text">{t("creator.confirm.text")}</p>
        <div className="cp-sheet__row">
          <span className="grow">{t("creator.agree", { version: agreement })}</span>
          <Switch checked={agreed} onChange={setAgreed} label={t("creator.agree", { version: agreement })} />
        </div>
        <div className="cp-sheet__link"><LegalLink doc="creator-agreement" /></div>
        {apply.error ? <ErrorView error={apply.error} /> : null}
        <Button block disabled={!agreed || apply.isPending} onClick={() => apply.mutate()}>{t("creator.submit")}</Button>
      </div>
    </Sheet>
  );
}

/** Every rate that applies to the creator now: cuts (with their source), payout fee, earnings hold, payout networks */
function RatesCard() {
  const t = useT();
  const q = useApi<CreatorRates>(["creator-rates"], "/me/creator/rates");
  const line = (key: string, label: string, value: string, sub?: string) => <SetLink key={key} title={label} sub={sub} value={value} chevron={false} />;
  return (
    <QueryView query={q} skeleton={<div className="set-group"><Skeleton height={64} /></div>}>
      {(r) => (
        <>
          <SetCaption>{t("creator.rates.title")}</SetCaption>
          <SetGroup>
            {(["tip", "message", "drama"] as const).map((k) =>
              line(k, t(`creator.rates.cut.${k}`), t("creator.rates.pct", { n: r.cuts[k].pct }), r.cuts[k].source !== "default" ? t(`creator.rates.source.${r.cuts[k].source}`) : undefined),
            )}
            {line("fee", t("creator.rates.payoutFee"), t("creator.rates.pct", { n: r.payoutFeePct }), r.payoutFeeOverride ? t("creator.rates.source.override") : undefined)}
            {line("hold", t("creator.rates.hold"), t("wallet.hold.days", { n: r.hold.days }), t(`wallet.hold.reason.${r.hold.reason}`))}
            {r.heatPool ? line("heat", t("creator.rates.heatPool"), t("creator.rates.pct", { n: r.gold ? r.heatPool.goldShare : r.heatPool.share }), t(r.gold ? "creator.rates.heatPoolGold" : "creator.rates.heatPoolSub")) : null}
          </SetGroup>
          <SetCaption>{t("creator.rates.networks")}</SetCaption>
          <SetGroup>
            {r.networks.map((n) => line(n.id, n.name, n.tokens.join(" / "), t("creator.rates.network", { min: n.minPoints, fee: money(n.feeMinor, "USD") })))}
          </SetGroup>
        </>
      )}
    </QueryView>
  );
}

function Joined({ c, keep }: { c: CreatorView; keep: number | null }) {
  const t = useT();
  const navigate = useNavigate();
  const now = new Date();
  const from = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const month = useApi<EarningsSummary>(["earnings", "month"], `/me/earnings?from=${from}&to=${Date.now() + 60_000}`);
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const cents = cfg.data?.pointPrices?.centsPerPoint;
  const byReason = (r: string) => month.data?.items.find((x) => x.reason === r)?.points ?? 0;
  const tile = (label: MessageKey, value: number | undefined, sub?: string) => (
    <div className="cp-tile">
      <span>{t(label)}</span>
      {value === undefined ? <Skeleton width={90} height={28} /> : <b><Points value={value} size={22} /></b>}
      {sub ? <small>{sub}</small> : null}
    </div>
  );
  const approved = c.status === "approved";
  return (
    <>
      <Hero
        title={t(approved ? "creator.joined.hero" : "creator.status.suspended")}
        sub={approved ? (c.decidedAt ? t("creator.joined.since", { date: monthYear(c.decidedAt) }) : t("creator.status.approved")) : t("creator.suspendedText")}
        keep={keep}
      />
      <div className="cp-tiles">
        {month.error ? null : tile("creator.joined.month", month.data?.total, month.data && cents ? t("points.worth", { price: money(month.data.total * cents, "USD") }) : undefined)}
        {tile("wallet.available", balance.data?.earnings)}
        {month.error ? null : tile("wallet.income.messages", month.data ? byReason("message_received") : undefined)}
        {month.error ? null : tile("wallet.income.tips", month.data ? byReason("tip_received") : undefined)}
      </div>
      <div className="cp-sheet__link"><LegalLink doc="creator-agreement" /></div>
      <RatesCard />
      <SetGroup>
        <SetLink icon="wallet" title={t("creator.benefit.wallet")} onClick={() => navigate("/wallet")} />
        {approved ? (
          <>
            <SetLink icon="message" title={t("creator.benefit.paidMessages")} value={c.pricedAccounts ? t("creator.pricedAccounts", { n: c.pricedAccounts }) : undefined} onClick={() => navigate("/settings/messaging")} />
            <SetLink icon="trend" title={t("analytics.title")} onClick={() => navigate("/analytics")} />
          </>
        ) : null}
      </SetGroup>
    </>
  );
}

/** Boards CreatorProgram, CreatorNotEligible, CreatorApply, CreatorPending, CreatorRejected, CreatorJoined */
export function CreatorProgram() {
  const t = useT();
  const navigate = useNavigate();
  const q = useApi<CreatorView>(["creator"], "/me/creator");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const [confirm, setConfirm] = useState(false);
  const keep = cfg.data ? 100 - (cfg.data.cuts.tip ?? 0) : null;
  return (
    <>
      <PageHeader back title={t("creator.title")} />
      <QueryView query={q} skeleton={<div className="cp-hero"><Skeleton height={46} width={200} /><Skeleton height={20} width={260} /><Skeleton height={44} /></div>}>
        {(c) => {
          if (c.status === "applied") {
            return (
              <div className="order-result">
                <EmptyState icon="sending" title={t("creator.pending.title")} text={c.appliedAt ? t("creator.pending.textAt", { time: queueDay(c.appliedAt, t).join(" ") }) : t("creator.pending.text")}>
                  <Button variant="secondary" onClick={() => navigate(-1)}>{t("common.back")}</Button>
                </EmptyState>
              </div>
            );
          }
          if (c.status === "rejected" && c.reapplyAt && c.reapplyAt > Date.now()) {
            return (
              <div className="order-result">
                <EmptyState icon="failed" title={t("creator.rejected.title")} text={t("creator.rejected.text", { date: shortDate(c.reapplyAt) })}>
                  <Button variant="secondary" onClick={() => navigate(c.strikeId ? `/settings/standing/${c.strikeId}` : "/settings/standing")}>{t(c.strikeId ? "creator.rejected.viewContent" : "standing.title")}</Button>
                </EmptyState>
              </div>
            );
          }
          if (c.status === "approved" || c.status === "suspended") return <Joined c={c} keep={keep} />;
          const missing = c.checks.filter((k) => !k.ok).length;
          return (
            <div className="cp-page">
              <Hero title={t("creator.hero")} sub={t("creator.heroSub")} keep={keep}>
                <Button block disabled={!c.eligible} onClick={() => setConfirm(true)}>
                  {c.eligible ? t("creator.apply") : t("creator.checks.missing", { n: missing })}
                </Button>
              </Hero>
              {c.eligible ? (
                <>
                  <Benefits keep={keep} />
                  <Checks checks={c.checks} />
                </>
              ) : (
                <>
                  <Checks checks={c.checks} />
                  <SetNote>{t("creator.notEligibleHint")}</SetNote>
                  <Benefits keep={keep} />
                </>
              )}
              {cfg.data ? <Calculator cut={cfg.data.cuts.message ?? 0} /> : null}
              <Faq />
              {confirm ? <ApplySheet agreement={c.agreement} onClose={() => setConfirm(false)} /> : null}
            </div>
          );
        }}
      </QueryView>
    </>
  );
}
