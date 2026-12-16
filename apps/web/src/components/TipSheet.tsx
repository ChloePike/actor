import type { AccountSummary, PointsBalance } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, NameLine, Points, Sheet, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { showToast } from "./Toast.tsx";

export const TIP_AMOUNTS = [10, 50, 100, 500, 1000];
const NOTE_MAX = 60;

type Recipient = Pick<AccountSummary, "displayName" | "avatar" | "verified" | "kind">;

/**
 * Boards Tip, TipNoPoints, TipDone: the recipient with the viewer's balance, preset amounts or a custom one, an
 * optional note, and Tip; a balance short of the amount offers a top-up instead. `path` is the tip endpoint (a post's,
 * an account's, an episode's or a Story's); `title` replaces "Tip" where there is no single recipient (an episode).
 */
export function TipSheet({ to, title, path, onSent, onClose }: { to?: Recipient; title?: string; path: string; onSent?: (points: number) => void; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const balance = useApi<PointsBalance>(["points"], "/me/points");
  const [preset, setPreset] = useState<number | "custom">(TIP_AMOUNTS[1]!);
  const [custom, setCustom] = useState("");
  const [note, setNote] = useState("");
  const amount = preset === "custom" ? Math.floor(Number(custom)) || 0 : preset;
  // One key per sheet: a retried send cannot tip twice.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const send = useMutation({
    mutationFn: () => api(path, { method: "POST", body: { points: amount, note: note.trim() || undefined }, idempotencyKey: `${idempotencyKey}:${amount}` }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["points"] });
      onSent?.(amount);
      showToast(<>{to ? t("tip.doneTo", { name: to.displayName }) : t("tip.done")} <Points value={amount} /></>);
      onClose();
    },
  });
  const have = balance.data?.balance;
  const missing = have !== undefined && amount > have ? amount - have : 0;
  return createPortal(
    <Sheet title={title ?? t("tip.title")} onClose={onClose}>
      {to ? (
        <div className="tip-to">
          <Avatar src={to.avatar} size={44} alt="" />
          <div className="grow">
            <NameLine name={to.displayName} verified={to.verified} ai={to.kind === "character"} />
            {have !== undefined ? <div className="tip-to__balance">{t("points.balance")} <Points value={have} /></div> : null}
          </div>
        </div>
      ) : have !== undefined ? (
        <div className="tip-to tip-to__balance">{t("points.balance")} <Points value={have} /></div>
      ) : null}
      <div className="tip-amounts" role="radiogroup" aria-label={t("tip.amount")}>
        {TIP_AMOUNTS.map((n) => (
          <button key={n} type="button" role="radio" aria-checked={preset === n} className={preset === n ? "tip-amount tip-amount--on" : "tip-amount"} onClick={() => setPreset(n)}>
            {n.toLocaleString()}
          </button>
        ))}
        <button type="button" role="radio" aria-checked={preset === "custom"} className={preset === "custom" ? "tip-amount tip-amount--on" : "tip-amount"} onClick={() => setPreset("custom")}>
          {t("tip.custom")}
        </button>
      </div>
      {preset === "custom" ? (
        <div className="tip-field"><TextField label={t("tip.customLabel")} type="number" inputMode="numeric" value={custom} onChange={(v) => setCustom(v.replace(/\D/g, "").slice(0, 6))} /></div>
      ) : null}
      {missing ? (
        <>
          <div className="tip-short">{t("tip.short")} <Points value={missing} /></div>
          <div className="tip-submit"><Button block onClick={() => void navigate("/points")}>{t("tip.topup")}</Button></div>
        </>
      ) : (
        <>
          <div className="tip-field"><TextField label={t("tip.note")} placeholder={t("tip.notePlaceholder")} hint={`${note.length} / ${NOTE_MAX}`} value={note} onChange={(v) => setNote(v.slice(0, NOTE_MAX))} /></div>
          <div className="tip-submit">
            <Button block disabled={send.isPending || amount < 1} onClick={() => send.mutate()}>{t("tip.title")} <Points value={amount} /></Button>
          </div>
        </>
      )}
      {send.error ? <div role="alert" className="tip-error">{send.error instanceof ApiError ? t(send.error.messageKey) : t("common.error.title")}</div> : null}
      <div style={{ height: 20 }} />
    </Sheet>,
    document.body,
  );
}
