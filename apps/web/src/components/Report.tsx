import { REPORT_REASONS, type ReportReason, type ReportSubject } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "../lib/api.ts";

/** Reason picker for a report (board Report): one reason, then submit; `onClose` runs on cancel and after a thank-you. */
export function ReportSheet({ title, subject, id, onClose }: { title: string; subject: ReportSubject; id: string; onClose: () => void }) {
  const t = useT();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const submit = useMutation({ mutationFn: (r: ReportReason) => api("/reports", { method: "POST", body: { subject, id, reason: r } }) });
  if (submit.isSuccess) {
    return (
      <Sheet title={t("report.done.title")} onClose={onClose}>
        <p className="page-section muted" style={{ margin: 0 }}>{t("report.done.text")}</p>
        <div className="stack" style={{ padding: "12px 20px 0" }}>
          <Button onClick={onClose}>{t("common.close")}</Button>
        </div>
      </Sheet>
    );
  }
  return (
    <Sheet title={title} onClose={onClose}>
      <div role="radiogroup" aria-label={title}>
        {REPORT_REASONS.map((r) => (
          <button key={r} type="button" role="radio" aria-checked={reason === r} className="sui-menurow" onClick={() => setReason(r)}>
            <span className="sui-menurow__text">{t(`report.reason.${r}`)}</span>
            <span className={reason === r ? "radio radio--on" : "radio"} aria-hidden />
          </button>
        ))}
      </div>
      {submit.error ? (
        <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>
          {t(submit.error instanceof ApiError ? submit.error.messageKey : "common.error.title")}
        </div>
      ) : null}
      <div className="stack" style={{ padding: "12px 20px 0" }}>
        <Button disabled={!reason || submit.isPending} onClick={() => reason && submit.mutate(reason)}>{t("report.submit")}</Button>
      </div>
    </Sheet>
  );
}
