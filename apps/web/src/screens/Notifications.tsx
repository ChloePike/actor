import type { NotificationView } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Avatar, Tabs } from "@app/ui";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { api } from "../lib/api.ts";
import { relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const TABS: Array<{ label: MessageKey; kinds: string[] | null }> = [
  { label: "notifications.tabs.all", kinds: null },
  { label: "notifications.tabs.mentions", kinds: ["mention", "reply", "story_mention"] },
  { label: "notifications.tabs.follows", kinds: ["follow", "follow_request", "follow_accepted"] },
];

/** Removed Stories and uploads no longer exist, so those notices lead to a new Story or stay on this page. */
function target(i: NotificationView): string {
  if (i.kind === "follow_request") return "/settings/follow-requests";
  if (i.kind === "agency_invite") return "/studio";
  if ((i.kind === "follow" || i.kind === "follow_accepted") && i.actor) return `/u/${i.actor.username}`;
  if (i.kind === "story_too_long") return "/compose/story";
  if (i.kind === "media_blocked") return "/notifications";
  if (i.kind === "post_flagged") return i.actor ? `/studio/queue?c=${encodeURIComponent(i.actor.id)}` : "/studio";
  if (i.kind === "story_mention" && i.actor) return `/stories/${i.actor.username}`;
  return `/p/${i.subjectId}`;
}

export default function Notifications() {
  const t = useT();
  const [tab, setTab] = useState(0);
  const q = useApi<{ items: NotificationView[] }>(["notifications"], "/me/notifications");
  useEffect(() => void api("/me/notifications/read", { method: "POST" }).catch(() => {}), []);
  const kinds = TABS[tab]!.kinds;
  return (
    <>
      <PageHeader title={t("notifications.title")}>
        <Tabs items={TABS.map((x) => t(x.label))} active={tab} onChange={setTab} />
      </PageHeader>
      <QueryView query={q} skeleton={<ListSkeleton />} empty={(d) => (d.items.some((i) => !kinds || kinds.includes(i.kind)) ? null : <Empty icon="bell" title="notifications.empty.title" />)}>
        {(d) =>
          d.items
            .filter((i) => !kinds || kinds.includes(i.kind))
            .map((i) => (
              <Link key={i.id} to={target(i)} className="list-row" style={{ fontWeight: i.read ? 400 : 600 }}>
                <Avatar src={i.actor?.avatar} size={40} alt={i.actor?.displayName} />
                <span className="grow">{t(`notifications.kind.${i.kind}` as MessageKey, { name: i.actor?.displayName ?? "" })}</span>
                <span className="muted" style={{ fontSize: 13 }}>{relativeTime(i.createdAt)}</span>
              </Link>
            ))
        }
      </QueryView>
    </>
  );
}
