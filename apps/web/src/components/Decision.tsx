import { AI_LABELS, REPORT_REASONS, type PenaltyView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { shortDate } from "../lib/format.ts";

const REASONS = new Set<string>(REPORT_REASONS);
const LABELS = new Set<string>(AI_LABELS);
const SUBJECTS = new Set(["post", "story", "comment", "episode", "series", "sound", "group", "media", "answer", "character"]);

/** A decision's reason code (report reason or AI label) as text; unknown codes read as "other" */
export function reasonKey(reason: string): MessageKey {
  if (REASONS.has(reason)) return `report.reason.${reason as (typeof REPORT_REASONS)[number]}`;
  if (LABELS.has(reason)) return `moderation.label.${reason as (typeof AI_LABELS)[number]}`;
  return "report.reason.other";
}

/** "Content removed · Post", "Warning", ... */
export function useDecisionTitle() {
  const t = useT();
  return (d: Pick<PenaltyView, "kind" | "subject">) =>
    d.subject && SUBJECTS.has(d.subject) ? `${t(`standing.kind.${d.kind}`)} · ${t(`standing.subject.${d.subject}` as MessageKey)}` : t(`standing.kind.${d.kind}`);
}

/** The statement of reasons: reason, who decided, appeal state. One line, for lists. */
export function useDecisionLine() {
  const t = useT();
  return (d: PenaltyView) => {
    const parts = [shortDate(d.createdAt), t(reasonKey(d.reason)), t(d.automated ? "standing.automated" : "standing.byStaff")];
    if (d.until) parts.push(t("standing.until", { date: shortDate(d.until) }));
    if (d.reversed) parts.push(t("standing.reversed"));
    else if (d.appeal) parts.push(t(`standing.appealStatus.${d.appeal.status}`));
    return parts.join(" · ");
  };
}

/** Whether an appeal can be filed now */
export const canAppeal = (d: PenaltyView) => !d.appeal && d.appealUntil !== null && d.appealUntil >= Date.now();
