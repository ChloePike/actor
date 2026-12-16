import { heatPoolNotice, postFailedNotice, type EpisodeCommentTarget, type ExportDownloadView, type NotificationView, type TipTarget } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Icon, IconButton, Tabs, Tag } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { FollowButton } from "../components/AccountRow.tsx";
import { reasonKey } from "../components/Decision.tsx";
import { PullToRefresh } from "../components/PullToRefresh.tsx";
import { Empty, NotificationSkeleton, QueryView } from "../components/States.tsx";
import { api, ApiError } from "../lib/api.ts";
import { shortAge } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";
import { PageHeader } from "../layout/AppShell.tsx";

const TABS: Array<{ label: MessageKey; kinds: string[] | null }> = [
  { label: "notifications.tabs.all", kinds: null },
  { label: "notifications.tabs.mentions", kinds: ["mention", "reply", "episode_comment", "story_mention", "story_answer"] },
  { label: "notifications.tabs.follows", kinds: ["follow", "follow_request", "follow_accepted"] },
];

const MENTIONS = 1;

/** Episode comment notices name only the comment; the row asks where it lives before opening its episode. */
const EPISODE_COMMENT_KINDS = new Set(["episode_comment", "episode_comment_like"]);

/** Tip notices name the tip; the row asks what was tipped before opening it. */
function tipPath(r: TipTarget): string {
  if (r.kind === "story") return `/stories/${r.username}?story=${encodeURIComponent(r.storyId)}`;
  if (r.kind === "episode") return `/s/${r.seriesId}/e/${r.idx}`;
  if (r.kind === "post") return `/p/${r.postId}`;
  return `/u/${r.username}`;
}

/**
 * Removed Stories, uploads and comments no longer exist, so those notices lead to a new Story or stay on this page.
 * Answers and reactions to the viewer's Stories open their own reel, where the answers and viewers lists are.
 */
function target(i: NotificationView, username: string | null | undefined): string {
  if (i.kind === "follow_request") return "/settings/follow-requests";
  if (i.kind === "agency_invite") return "/studio";
  if (i.kind === "character_slot_lapsed") return "/studio/slots";
  if (i.kind.startsWith("creator_")) return "/creator";
  if (i.kind === "earnings_clawback" || i.kind === "earnings_restored" || i.kind === "heat_pool_paid" || i.kind === "payout_sent" || i.kind === "payout_method_changed") return "/wallet";
  if (i.kind === "invite_reward") return "/invite";
  if (i.kind === "boost_ended") return `/boosts/${i.subjectId}`;
  if (i.kind.startsWith("ai_images_") || i.kind.startsWith("ai_video_")) return `/ai/images/${i.subjectId}`;
  if (i.kind === "asset_request_failed") return `/messages/${i.subjectId}`;
  // Decisions and appeal outcomes name the decision: its statement of reasons and appeal
  if (i.kind.startsWith("penalty_") || i.kind === "content_removed" || i.kind === "content_restored" || i.kind.startsWith("appeal_")) return `/settings/standing/${i.subjectId}`;
  if (i.kind === "unlock_refunded") return `/s/${i.subjectId}`;
  if ((i.kind === "follow" || i.kind === "follow_accepted") && i.actor) return `/u/${i.actor.username}`;
  if (i.kind === "story_too_long") return "/compose/story";
  if (i.kind === "media_blocked" || i.kind === "nsfw_marked" || i.kind === "comment_flagged" || i.kind === "report_actioned" || i.kind === "report_dismissed" || i.kind === "post_failed") return "/notifications";
  if (i.kind === "post_flagged" || i.kind === "queue_pending") return i.actor ? `/studio/queue?c=${encodeURIComponent(i.actor.id)}` : "/studio";
  if (i.kind === "character_posted") return i.count && i.actor ? `/u/${i.actor.username}` : `/p/${i.subjectId}`;
  if (i.kind === "membership_expiring" || i.kind === "membership_payment_failed") return "/membership";
  if (i.kind === "points_low") return "/points";
  if (i.kind === "story_mention" && i.actor) return `/stories/${i.actor.username}`;
  if ((i.kind === "story_answer" || i.kind === "story_reaction") && username) return `/stories/${username}`;
  return `/p/${i.subjectId}`;
}

/** Notices that ask the owner to act show a "View" button (board Notifications: the content queue) */
const VIEW_KINDS = new Set(["post_flagged", "queue_pending"]);

/** Notices about one of the viewer's Characters: the Character icon and a "Your Character" lead-in, not its avatar */
const OWN_CHARACTER_KINDS = new Set(["character_posted", "queue_pending", "points_low"]);

/** Notices without an actor show an icon in the avatar's place. */
function noticeIcon(kind: string): "gift" | "character" | "bell" | "member" | "points" {
  if (kind === "tip") return "gift";
  if (kind === "heat_pool_paid") return "points";
  if (kind === "membership_expiring" || kind === "membership_payment_failed") return "member";
  if (kind === "points_low") return "points";
  if (kind === "post_flagged" || kind === "agency_invite" || kind === "queue_pending" || kind.startsWith("character_")) return "character";
  return "bell";
}

const NAME = "\u0000";

/** The sentence with the actor's name in bold: the name goes in as a marker, so no translation needs markup. */
function Sentence({ text, name }: { text: string; name: string }) {
  const parts = text.split(NAME);
  return <span className="notice__text">{parts.map((p, n) => (n === 0 ? p : <span key={n}><b>{name}</b>{p}</span>))}</span>;
}

export default function Notifications() {
  const t = useT();
  const { me } = useSession();
  const [tab, setTab] = useState(0);
  const q = useApi<{ items: NotificationView[] }>(["notifications"], "/me/notifications");
  useEffect(() => void api("/me/notifications/read", { method: "POST" }).catch(() => {}), []);
  const kinds = TABS[tab]!.kinds;
  const navigate = useNavigate();
  const download = useMutation({
    mutationFn: (exportId: string) => api<ExportDownloadView>(`/me/exports/${exportId}/url`),
    onSuccess: (r) => void (location.href = r.url),
  });
  const openComment = useMutation({
    mutationFn: (commentId: string) => api<EpisodeCommentTarget>(`/drama/comments/${commentId}/target`),
    onSuccess: (r) => void navigate(`/s/${r.seriesId}/e/${r.idx}`),
  });
  const openTip = useMutation({
    mutationFn: (tipId: string) => api<TipTarget>(`/me/tips/${tipId}/target`),
    onSuccess: (r) => void navigate(tipPath(r)),
  });
  const openError = openComment.error ?? openTip.error;
  return (
    <>
      <PageHeader title={t("notifications.title")} trailing={<IconButton icon="more" label={t("notifications.settings")} variant="plain" onClick={() => void navigate("/settings/notifications")} />}>
        <Tabs items={TABS.map((x) => t(x.label))} active={tab} onChange={setTab} />
      </PageHeader>
      {download.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(download.error instanceof ApiError && download.error.code === "export_expired" ? download.error.messageKey : "notifications.exportFailed")}</div> : null}
      {openError ? <div role="alert" className="page-section muted">{t(openError instanceof ApiError ? openError.messageKey : "common.error.title")}</div> : null}
      <PullToRefresh onRefresh={() => q.refetch()}>
      <QueryView
        query={q}
        skeleton={<NotificationSkeleton />}
        empty={(d) => (d.items.some((i) => !kinds || kinds.includes(i.kind)) ? null : tab === MENTIONS ? <Empty icon="at-sign" title="notifications.empty.mentions" text="notifications.empty.mentionsText" /> : <Empty icon="bell" title="notifications.empty.title" />)}
      >
        {(d) =>
          d.items
            .filter((i) => !kinds || kinds.includes(i.kind))
            .map((i) => {
              const body = (
                <>
                  <span className={i.read ? "notice__dot" : "notice__dot notice__dot--on"} aria-label={i.read ? undefined : t("notifications.unread")} />
                  {i.actor && !OWN_CHARACTER_KINDS.has(i.kind) ? <Avatar src={i.actor.avatar} size={40} alt={i.actor.displayName} /> : <span className="notice__icon"><Icon name={noticeIcon(i.kind)} size={20} /></span>}
                  <span className="grow">
                    <Sentence
                      text={`${OWN_CHARACTER_KINDS.has(i.kind) ? `${t("notifications.yourCharacter")} ` : ""}${t(`notifications.kind.${i.kind}` as MessageKey, { name: i.actor ? (i.others ? t("notifications.andOthers", { name: NAME, n: i.others }) : NAME) : "", n: i.count ?? 1, ...(i.kind === "heat_pool_paid" ? heatPoolNotice(i.subjectId) : {}), ...(i.kind === "post_failed" ? { reason: t(`error.${postFailedNotice(i.subjectId).code}` as MessageKey) } : {}) })}`}
                      name={i.actor?.displayName ?? ""}
                    />
                    {i.decision ? (
                      <span className="notice__time">
                        {t(reasonKey(i.decision.reason))} · {t(i.decision.automated ? "standing.automated" : "standing.byStaff")}
                      </span>
                    ) : null}
                    <span className="notice__time">{shortAge(i.createdAt)}</span>
                  </span>
                  {i.decision?.appealable ? <Tag>{t("notifications.appeal")}</Tag> : null}
                  {i.thumb ? <span className="notice__thumb" role="img" aria-label={t("notifications.thumb")} style={{ backgroundImage: `url("${i.thumb}")` }} /> : null}
                  {VIEW_KINDS.has(i.kind) ? <span className="sui-btn sui-btn--secondary sui-btn--sm" aria-hidden>{t("notifications.view")}</span> : null}
                </>
              );
              // A follower's notice can follow back from the list; the button sits beside the row's link, not in it
              if (i.followState && i.followState !== "following" && i.actor) {
                return (
                  <div key={i.id} className="notice-row">
                    <Link to={target(i, me?.username)} className="notice notice--action">{body}</Link>
                    <span className="notice-row__action">
                      <FollowButton accountId={i.actor.id} initial={i.followState} back />
                    </span>
                  </div>
                );
              }
              // Exports sit in a private bucket: the row asks for a fresh signed link instead of linking to a page
              if (i.kind === "export_ready") {
                return (
                  <button key={i.id} type="button" className="notice" disabled={download.isPending} onClick={() => download.mutate(i.subjectId)}>
                    {body}
                  </button>
                );
              }
              if (EPISODE_COMMENT_KINDS.has(i.kind) || i.kind === "tip") {
                const open = i.kind === "tip" ? openTip : openComment;
                return (
                  <button key={i.id} type="button" className="notice" disabled={open.isPending} onClick={() => open.mutate(i.subjectId)}>
                    {body}
                  </button>
                );
              }
              return <Link key={i.id} to={target(i, me?.username)} className="notice">{body}</Link>;
            })
        }
      </QueryView>
      </PullToRefresh>
    </>
  );
}
