import { REPORT_REASONS, type ReportView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Tag } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";
import { ErrorLine } from "./States.tsx";

/** Group chats are taken down through the same endpoint (/content/group/:id), held by their Conversation object */
const MODERATED = new Set(["post", "story", "episode", "comment", "sound", "group"]);
const REASONS = new Set<string>(REPORT_REASONS);

/** One open report: what was reported, by whom, and the actions on it. `onDone` refreshes the queue. */
export function ReportCard({ report: r, onDone }: { report: ReportView; onDone: () => void }) {
  const t = useT();
  const locale = useLocale();
  const content = useMutation({ mutationFn: (action: "remove" | "restore") => adminApi(`/content/${r.subject}/${r.subjectId}`, { method: "POST", body: { action } }), onSuccess: onDone });
  const resolve = useMutation({ mutationFn: (action: "actioned" | "dismissed") => adminApi(`/reports/${r.id}`, { method: "POST", body: { action } }), onSuccess: onDone });
  const target = r.target;
  const busy = content.isPending || resolve.isPending;
  return (
    <article className="adm-card">
      {target?.mediaUrl ? <div className="adm-card__media" style={{ backgroundImage: `url(${JSON.stringify(target.mediaUrl)})` }} /> : null}
      <div className="stack grow" style={{ gap: 8 }}>
        <div className="row" style={{ gap: 6 }}>
          <Tag>{t(`admin.subject.${r.subject}`)}</Tag>
          {target?.removed ? <Tag strong>{t(r.subject === "account" ? "admin.status.suspended" : "admin.report.removed")}</Tag> : null}
          <span className="muted">{r.reporterId ? t("admin.report.byUser") : t("admin.report.byAi")} · {dateTime(r.createdAt, locale)}</span>
        </div>
        {/* User reports carry a reason code; AI blocks carry their labels as text. */}
        <div><span className="muted">{t("admin.report.reason")}: </span>{REASONS.has(r.reason) ? t(`report.reason.${r.reason as (typeof REPORT_REASONS)[number]}`) : r.reason}</div>
        {target ? (
          <>
            {target.author ? (
              <Link to={`/accounts?id=${target.author.id}`} className="adm-strong">{target.author.username ? `@${target.author.username}` : target.author.id}</Link>
            ) : null}
            {target.text ? <div className="adm-card__text">{target.text}</div> : null}
            {target.audioUrl ? <audio src={target.audioUrl} controls preload="none" /> : null}
            {target.excerpt?.length ? (
              <div className="stack" style={{ gap: 2 }}>
                <span className="muted">{t("admin.report.groupRecent")}</span>
                {target.excerpt.map((l, i) => (
                  <div key={i} className="adm-card__text"><span className="adm-strong">{l.username ? `@${l.username}` : t("chat.someone")}</span> {l.text}</div>
                ))}
              </div>
            ) : null}
          </>
        ) : r.subject === "message" || r.subject === "group" ? (
          // Deleted conversation, or a report from someone outside it: only the reference is shown
          <div className="stack" style={{ gap: 4 }}>
            <div className="muted">{t(r.subject === "group" ? "admin.report.groupUnavailable" : "admin.report.messageUnavailable")}</div>
            <div className="adm-mono">{r.subjectId}</div>
          </div>
        ) : (
          <div className="muted">{t("admin.report.missing")}</div>
        )}
        <div className="row" style={{ gap: 8 }}>
          {target && MODERATED.has(r.subject) ? (
            target.removed ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => content.mutate("restore")}>{t("admin.content.restore")}</Button>
            ) : (
              <Button size="sm" disabled={busy} onClick={() => content.mutate("remove")}>{t("admin.content.remove")}</Button>
            )
          ) : null}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => resolve.mutate("actioned")}>{t("admin.report.resolve")}</Button>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => resolve.mutate("dismissed")}>{t("admin.dismiss")}</Button>
        </div>
        <ErrorLine error={content.error ?? resolve.error} />
      </div>
    </article>
  );
}
