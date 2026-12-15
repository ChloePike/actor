import type { PointsBalance } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Points, Sheet } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";

export const TIP_AMOUNTS = [10, 50, 100, 500];

/**
 * Pick an amount and tip, as a bottom sheet rendered into <body> so it keeps the app theme. `path` is the tip
 * endpoint (an episode's or a Story's); a short balance offers a top-up.
 */
export function TipSheet({ title, path, onSent, onClose }: { title: string; path: string; onSent?: (points: number) => void; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const [amount, setAmount] = useState(TIP_AMOUNTS[1]!);
  // One key per sheet: a retried send cannot tip twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const send = useMutation({
    mutationFn: () => api(path, { method: "POST", body: { points: amount }, idempotencyKey: `${idempotencyKey}:${amount}` }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["points"] });
      onSent?.(amount);
      onClose();
    },
  });
  const short = send.error instanceof ApiError && send.error.code === "payment_required";
  return createPortal(
    <Sheet title={title} onClose={onClose}>
      <div className="stack" style={{ padding: "8px 20px 20px" }}>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {TIP_AMOUNTS.map((n) => (
            <Chip key={n} selected={n === amount} onClick={() => setAmount(n)}>
              <Points value={n} />
            </Chip>
          ))}
        </div>
        {balance.data ? <div className="muted">{t("points.balance")} · <Points value={balance.data.balance} /></div> : null}
        <Button block disabled={send.isPending} onClick={() => send.mutate()}>{t("tip.send", { n: amount })}</Button>
        {send.error ? (
          <div role="alert" className="row">
            <span className="grow">{send.error instanceof ApiError ? t(send.error.messageKey) : t("common.error.title")}</span>
            {short ? <Button variant="secondary" size="sm" onClick={() => navigate("/points")}>{t("points.topup")}</Button> : null}
          </div>
        ) : null}
      </div>
    </Sheet>,
    document.body,
  );
}
