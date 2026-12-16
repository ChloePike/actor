import type { MessageKey } from "@app/i18n";
import type { OrderView, PointsBalance, PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, EmptyState } from "@app/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { api, refresh } from "../lib/api.ts";
import { useSession } from "../lib/session.tsx";

/** The order named by ?order= after returning from the provider's checkout; a pending one is polled until it settles */
export function useOrder() {
  const [params] = useSearchParams();
  const id = params.get("order");
  return useQuery({
    queryKey: ["order", id],
    enabled: !!id,
    queryFn: ({ signal }) => api<OrderView>(`/me/orders/${id}`, { signal }),
    refetchInterval: (query) => (query.state.data?.status === "pending" && query.state.dataUpdateCount < 30 ? 2000 : false),
  });
}

/**
 * Result screen after returning from the provider's checkout (?order=ID; boards PointsDone, SubscribeDone,
 * SubscribeFailed). The webhook may land a moment after the redirect, so a pending order is polled until it settles.
 * Returns null without an order in the URL, so the screen renders as usual; with failedInline also for a failed order,
 * which the screen then shows itself (board SubscribeFailed: a dialog over the plans).
 */
export function useOrderResult(invalidate: unknown[][], opts: { failedInline?: boolean } = {}): ReactNode {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { me } = useSession();
  const [params] = useSearchParams();
  const id = params.get("order");
  const q = useOrder();
  const order = q.data;
  const cfg = qc.getQueryData<PublicConfig>(["config"]);
  const status = order?.status;
  const balance = qc.getQueryData<PointsBalance>(["points"]);
  useEffect(() => {
    if (status !== "paid") return;
    // A new access token carries the new membership tier
    void refresh().then(() => Promise.all(invalidate.map((key) => qc.invalidateQueries({ queryKey: key }))));
  }, [status]); // the keys are static per screen
  if (!id || !order || status === "refunded" || (status === "failed" && opts.failedInline)) return null;
  const done = () => navigate(location.pathname, { replace: true });
  let body: ReactNode;
  if (status === "pending") {
    body = <EmptyState icon="sending" title={t("order.pending")} />;
  } else if (status === "failed") {
    body = (
      <EmptyState icon="failed" title={t("order.failedTitle")} text={t("order.failedText")}>
        <Button onClick={done}>{t("order.retry")}</Button>
      </EmptyState>
    );
  } else if (order.kind === "points") {
    body = (
      <EmptyState icon="sent" title={t("order.pointsDone", { n: order.quantity.toLocaleString() })} text={balance ? t("order.pointsBalance", { n: balance.balance.toLocaleString() }) : undefined}>
        <Button onClick={done}>{t("order.done")}</Button>
      </EmptyState>
    );
  } else if (order.kind === "subscription" && me) {
    // Board SubscribeDone: the first monthly grant, then the blue check
    const grant = order.quantity > 0 ? (cfg?.tiers[String(me.tier)]?.monthlyPoints ?? 0) : 0;
    const blue = me.verified === "blue";
    const n = grant.toLocaleString();
    const tierText = grant ? t(blue ? "order.tierPointsBadge" : "order.tierPoints", { n }) : blue ? t("order.tierBadge") : undefined;
    body = (
      <EmptyState icon="sent" title={t("order.tierDone", { tier: t(`membership.tier${me.tier}` as MessageKey) })} text={tierText}>
        <div className="order-actions">
          <Button onClick={() => navigate("/studio/new")}>{t("order.createCharacter")}</Button>
          <Button variant="secondary" onClick={done}>{t("order.done")}</Button>
        </div>
      </EmptyState>
    );
  } else {
    body = (
      <EmptyState icon="sent" title={t("order.paid")}>
        <Button onClick={done}>{t("order.done")}</Button>
      </EmptyState>
    );
  }
  return <div className="order-result" role="status">{body}</div>;
}
