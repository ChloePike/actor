import { useT } from "@app/i18n/react";
import { Button, Chip, EmptyState, Icon, MenuRow, Points } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MessageKey } from "@app/i18n";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

interface TierInfo { characterSlots: number; storiesPerDay: number; autoPost: boolean; autoStory: boolean; blueCheck: boolean; monthlyPoints: number }

const TIER_NAMES: MessageKey[] = ["membership.tier0", "membership.tier1", "membership.tier2", "membership.tier3"];

export function Membership() {
  const t = useT();
  const { me } = useSession();
  const q = useApi<{ tiers: Record<string, TierInfo> }>(["config"], "/config");
  return (
    <>
      <PageHeader back title={t("membership.title")} />
      <QueryView query={q} skeleton={<ListSkeleton rows={4} />}>
        {(cfg) =>
          Object.entries(cfg.tiers).map(([tier, info]) => (
            <section key={tier} className="page-section">
              <div className="card stack" style={{ gap: 8 }}>
                <div className="row">
                  <b className="grow" style={{ fontSize: 18 }}>{t(TIER_NAMES[Number(tier)] ?? "membership.tier0")}</b>
                  {me?.tier === Number(tier) ? <Chip selected>{t("membership.current")}</Chip> : null}
                </div>
                <div className="row muted"><Icon name="character" size={18} />{t("membership.slots", { n: info.characterSlots })}</div>
                <div className="row muted"><Icon name="images" size={18} />{t("membership.stories", { n: info.storiesPerDay })}</div>
                {info.autoPost ? <div className="row muted"><Icon name="calendar" size={18} />{t("membership.autoPost")}</div> : null}
                {info.autoStory ? <div className="row muted"><Icon name="sparkle" size={18} />{t("membership.autoStory")}</div> : null}
                {info.blueCheck ? <div className="row muted"><Icon name="shield" size={18} />{t("membership.blueCheck")}</div> : null}
                {info.monthlyPoints ? <div className="row muted"><Points value={info.monthlyPoints} /> {t("membership.monthlyPoints")}</div> : null}
              </div>
            </section>
          ))
        }
      </QueryView>
    </>
  );
}

interface LedgerRow { id: string; delta: number; reason: string; created_at: number }

export function PointsScreen() {
  const t = useT();
  const balance = useApi<{ balance: number; earnings: number }>(["points"], "/me/points");
  const ledger = useApi<{ items: LedgerRow[] }>(["points", "ledger"], "/me/points/ledger");
  return (
    <>
      <PageHeader back title={t("points.title")} />
      <div className="page-section card stack" style={{ margin: 16 }}>
        <span className="muted">{t("points.balance")}</span>
        <span style={{ fontSize: 32, fontWeight: 800 }}><Points value={balance.data?.balance ?? 0} size={28} /></span>
        <Button>{t("points.topup")}</Button>
      </div>
      <QueryView query={ledger} skeleton={<ListSkeleton rows={5} lines={1} avatar={0} />} empty={(d) => (d.items.length ? null : <Empty icon="points" title="points.empty" />)}>
        {(d) =>
          d.items.map((r) => (
            <MenuRow key={r.id} description={relativeTime(r.created_at)} trailing={<Points value={Math.abs(r.delta)} sign={r.delta >= 0 ? "+" : "−"} />}>
              {t(`points.reason.${r.reason}` as MessageKey)}
            </MenuRow>
          ))
        }
      </QueryView>
    </>
  );
}

export function CreatorProgram() {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<{ status: "none" | "applied" | "approved" | "rejected" | "suspended" }>(["creator"], "/me/creator");
  const apply = useMutation({ mutationFn: () => api("/me/creator/apply", { method: "POST" }), onSettled: () => qc.invalidateQueries({ queryKey: ["creator"] }) });
  return (
    <>
      <PageHeader back title={t("creator.title")} />
      <section className="page-section stack" style={{ gap: 16 }}>
        <h1 style={{ margin: 0, fontSize: 28 }}>{t("creator.headline")}</h1>
        <p className="muted" style={{ margin: 0 }}>{t("creator.subhead")}</p>
        {(["wallet", "tips", "paidMessages", "dramaPricing"] as const).map((k) => (
          <div key={k} className="row"><Icon name="sparkle" /><span>{t(`creator.benefit.${k}`)}</span></div>
        ))}
        <QueryView query={q} skeleton={null}>
          {(s) =>
            s.status === "approved" ? <Button variant="secondary" disabled>{t("creator.status.approved")}</Button>
            : s.status === "applied" ? <Button variant="secondary" disabled>{t("creator.status.applied")}</Button>
            : <Button onClick={() => apply.mutate()} disabled={apply.isPending}>{t("creator.join")}</Button>
          }
        </QueryView>
      </section>
    </>
  );
}

export function Wallet() {
  const t = useT();
  const creator = useApi<{ status: string }>(["creator"], "/me/creator");
  const balance = useApi<{ balance: number; earnings: number }>(["points"], "/me/points");
  return (
    <>
      <PageHeader back title={t("wallet.title")} />
      {creator.data && creator.data.status !== "approved" ? (
        <EmptyState icon="wallet" title={t("wallet.title")} text={t("wallet.locked")} />
      ) : (
        <div className="page-section card stack" style={{ margin: 16 }}>
          <span className="muted">{t("wallet.earnings")}</span>
          <span style={{ fontSize: 32, fontWeight: 800 }}><Points value={balance.data?.earnings ?? 0} size={28} /></span>
          <Button>{t("wallet.withdraw")}</Button>
        </div>
      )}
    </>
  );
}
