import { REPORT_REASONS, type ReportReason, type ReportSubject } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Icon, MenuRow, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../lib/api.ts";

/** Report sheet (board Report): pick a reason, submit; the report lands in the admin moderation queue. */
export function ReportSheet({ subject, id, onClose }: { subject: ReportSubject; id: string; onClose: () => void }) {
  const t = useT();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const send = useMutation({ mutationFn: (r: ReportReason) => api("/reports", { method: "POST", body: { subject, id, reason: r } }) });
  return createPortal(
    <Sheet title={send.isSuccess ? t("report.done") : t(`report.title.${subject}`)} onClose={onClose}>
      {send.isSuccess ? (
        <div style={{ padding: "8px 20px 20px" }}>
          <Button block variant="secondary" onClick={onClose}>{t("common.close")}</Button>
        </div>
      ) : (
        <>
          <div role="radiogroup" aria-label={t(`report.title.${subject}`)}>
            {REPORT_REASONS.map((r) => (
              <button key={r} type="button" role="radio" aria-checked={reason === r} className="choice-row" onClick={() => setReason(r)}>
                <span className="grow">{t(`report.reason.${r}`)}</span>
                <span className={reason === r ? "radio radio--on" : "radio"} aria-hidden />
              </button>
            ))}
          </div>
          <div className="stack" style={{ padding: "8px 20px 20px", gap: 8 }}>
            <Button block disabled={!reason || send.isPending} onClick={() => reason && send.mutate(reason)}>{t("report.submit")}</Button>
            {send.error ? <div role="alert" className="muted">{t(send.error instanceof ApiError ? send.error.messageKey : "common.error.title")}</div> : null}
          </div>
        </>
      )}
    </Sheet>,
    document.body,
  );
}

/** "More" button that opens a menu with Report, for content the viewer did not write. */
export function ReportMenu({ subject, id, className }: { subject: ReportSubject; id: string; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState<"menu" | "report" | null>(null);
  return (
    <>
      <button type="button" className={className ?? "post__action"} aria-label={t("common.more")} aria-haspopup="dialog" onClick={() => setOpen("menu")}>
        <Icon name="more" size={20} />
      </button>
      {open === "menu"
        ? createPortal(
            <Sheet label={t("common.more")} onClose={() => setOpen(null)}>
              <MenuRow onClick={() => setOpen("report")}>{t("report.action")}</MenuRow>
            </Sheet>,
            document.body,
          )
        : null}
      {open === "report" ? <ReportSheet subject={subject} id={id} onClose={() => setOpen(null)} /> : null}
    </>
  );
}
