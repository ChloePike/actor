import { useT } from "@app/i18n/react";
import { Icon } from "@app/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useSearchParams } from "react-router";
import { api, refresh } from "../lib/api.ts";

interface Order { id: string; status: "pending" | "paid" | "failed" | "refunded" }

/**
 * Result banner after returning from the provider's checkout (?order=ID). The webhook may land
 * a moment after the redirect, so a pending order is polled until it settles.
 */
export function OrderStatus({ invalidate }: { invalidate: unknown[][] }) {
  const t = useT();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const id = params.get("order");
  const q = useQuery({
    queryKey: ["order", id],
    enabled: !!id,
    queryFn: ({ signal }) => api<Order>(`/me/orders/${id}`, { signal }),
    refetchInterval: (query) => (query.state.data?.status === "pending" && query.state.dataUpdateCount < 30 ? 2000 : false),
  });
  const status = q.data?.status;
  useEffect(() => {
    if (status !== "paid") return;
    // A new access token carries the new membership tier
    void refresh().then(() => Promise.all(invalidate.map((key) => qc.invalidateQueries({ queryKey: key }))));
  }, [status]); // the keys are static per screen
  if (!id || !status || status === "refunded") return null;
  return (
    <div className="page-section card row" role="status" style={{ margin: 16 }}>
      <Icon name={status === "paid" ? "read" : status === "failed" ? "failed" : "sending"} />
      <span>{t(`order.${status}`)}</span>
    </div>
  );
}
