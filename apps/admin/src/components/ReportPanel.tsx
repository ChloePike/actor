import { AI_LABELS, type ReportView } from "@app/contracts";
import { ConfirmButton } from "../components/Confirm.tsx";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Tag } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { Link } from "react-router";
import { adminApi } from "../lib/api.ts";
import { useEscape } from "../lib/escape.ts";
import { dateTime } from "../lib/format.ts";
import { ErrorLine } from "./States.tsx";

const LABELS = new Set<string>(AI_LABELS);
/** Subjects that carry the publisher's NSFW mark, by their /content kind */
const NSFW_KIND: Partial<Record<ReportView["subject"], string>> = { post: "post", story: "story", series: "series" };

/** Highest model confidence among the labels, as a percentage; rule-based and older blocks have none */
export function confidence(labels: string[], scores: Record<string, number> | null): string {
  const top = Math.max(...labels.map((l) => scores?.[l] ?? -1));
  return top >= 0 ? `${Math.round(top * 100)}%` : "\u2014";
}

/** Group chats are taken down through the same endpoint (/content/group/:id), held by their Conversation object */
const MODERATED = new Set(["post", "story", "episode", "series", "comment", "sound", "group"]);

/**
 * One open report beside the queue: what was reported, by whom, and the actions on it.
 * `onDone(resolved)` refreshes the queue; resolved reports leave it.
 */
export function ReportPanel({ report: r, reason, onClose, onDone }: { report: ReportView; reason: string; onClose: () => void; onDone: (resolved: boolean) => void }) {
  const t = useT();
  const locale = useLocale();
  useEscape(onClose);
  const content = useMutation({ mutationFn: (action: "remove" | "restore") => adminApi(`/content/${r.subject}/${r.subjectId}`, { method: "POST", body: { action } }), onSuccess: () => onDone(false) });
  const author = r.target?.author ?? null;
  const nsfwKind = NSFW_KIND[r.subject];
  // Marking unmarked adult content is a lighter outcome than a takedown: the item stays and the author is told
  const markNsfw = useMutation({
    mutationFn: async () => {
      await adminApi(`/content/${nsfwKind}/${r.subjectId}/nsfw`, { method: "PUT", body: { nsfw: true, notify: true } });
      await adminApi(`/reports/${r.id}`, { method: "POST", body: { action: "actioned" } });
    },
    onSuccess: () => onDone(true),
  });
  const removeRestrict = useMutation({
    mutationFn: async () => {
      if (!r.target?.removed) await adminApi(`/content/${r.subject}/${r.subjectId}`, { method: "POST", body: { action: "remove" } });
      await adminApi(`/accounts/${author!.id}/penalties`, { method: "POST", body: { kind: "restrict", reason: r.reason.slice(0, 40), hours: 24 } });
    },
    onSuccess: () => onDone(false),
  });
  const resolve = useMutation({ mutationFn: (action: "actioned" | "dismissed") => adminApi(`/reports/${r.id}`, { method: "POST", body: { action } }), onSuccess: () => onDone(true) });
  const target = r.target;
  const busy = content.isPending || resolve.isPending || markNsfw.isPending || removeRestrict.isPending;
  const label = (l: string) => (LABELS.has(l) ? t(`moderation.label.${l as (typeof AI_LABELS)[number]}`) : l);
  return (
    <aside aria-label={t("admin.report.title")}>
      <div className="adm-panel__head">
        <h2>{t("admin.report.title")}</h2>
        <Button size="sm" variant="secondary" onClick={onClose}>{t("common.close")}</Button>
      </div>
      <div className="stack" style={{ padding: 16, gap: 12 }}>
        {target?.mediaUrl ? <div className="adm-preview" style={{ backgroundImage: `url(${JSON.stringify(target.mediaUrl)})` }} /> : null}
        {target ? (
          <>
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
        <dl className="adm-facts">
          <dt>{t("admin.report.subject")}</dt>
          <dd>{t(`admin.subject.${r.subject}`)}{target?.removed ? ` · ${t(r.subject === "account" ? "admin.status.suspended" : "admin.report.removed")}` : ""}</dd>
          {target?.author ? (
            <>
              <dt>{t("admin.col.author")}</dt>
              <dd><Link to={`/accounts?id=${target.author.id}`}>{target.author.username ? `@${target.author.username}` : target.author.id}</Link></dd>
            </>
          ) : null}
          <dt>{t("admin.report.reason")}</dt>
          <dd>{reason}</dd>
          {r.openCount > 1 ? (
            <>
              <dt>{t("admin.report.openCount")}</dt>
              <dd>{r.openCount}</dd>
            </>
          ) : null}
          {r.ai ? (
            <>
              <dt>{t(r.ai.source === "report" ? "admin.report.aiCheck" : "admin.report.aiVerdict")}</dt>
              <dd>
                {r.ai.likely ? <Tag strong>{t("admin.report.aiLikely")}</Tag> : null}{" "}
                {r.ai.labels.map((l) => (r.ai?.scores?.[l] != null ? `${label(l)} ${Math.round(r.ai.scores[l] * 100)}%` : label(l))).join(", ") || t("admin.report.aiNothing")}
              </dd>
            </>
          ) : null}
          {author ? (
            <>
              <dt>{t("admin.report.history")}</dt>
              <dd>{r.history ? <Link to={`/accounts?id=${author.id}`}>{t("admin.report.historyCount", { n: r.history })}</Link> : t("admin.report.historyNone")}</dd>
            </>
          ) : null}
          <dt>{t("admin.report.source")}</dt>
          <dd>{t(r.reporterId ? "admin.report.byUser" : "admin.report.byAi")}</dd>
          <dt>{t("admin.col.time")}</dt>
          <dd>{dateTime(r.createdAt, locale)}</dd>
        </dl>
      </div>
      <div className="stack adm-panel__actions">
        {target && MODERATED.has(r.subject) ? (
          target.removed ? (
            <Button size="sm" variant="secondary" block disabled={busy} onClick={() => content.mutate("restore")}>{t("admin.content.restore")}</Button>
          ) : (
            <ConfirmButton size="sm" block disabled={busy} label={t("admin.report.takeDown")} title={t("admin.confirm.takeDown.title")} text={t("admin.confirm.takeDown.text")} onConfirm={() => content.mutate("remove")} />
          )
        ) : null}
        {target && nsfwKind && !target.removed ? <Button size="sm" variant="secondary" block disabled={busy} onClick={() => markNsfw.mutate()}>{t("admin.report.markNsfw")}</Button> : null}
        {target && author && MODERATED.has(r.subject) ? <ConfirmButton size="sm" variant="secondary" block disabled={busy} label={t("admin.report.removeRestrict")} title={t("admin.confirm.removeRestrict.title")} text={t("admin.confirm.removeRestrict.text")} onConfirm={() => removeRestrict.mutate()} /> : null}
        <Button size="sm" variant="secondary" block disabled={busy} onClick={() => resolve.mutate("actioned")}>{t("admin.report.resolve")}</Button>
        <Button size="sm" variant="secondary" block disabled={busy} onClick={() => resolve.mutate("dismissed")}>{t("admin.report.dismiss")}</Button>
        <ErrorLine error={content.error ?? resolve.error ?? markNsfw.error ?? removeRestrict.error} />
      </div>
    </aside>
  );
}
