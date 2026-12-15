import type { AccountSummary } from "@app/contracts";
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

interface Item { id: string; kind: string; actor: AccountSummary | null; subjectId: string; createdAt: number; read: boolean }

const TABS: Array<{ label: MessageKey; kinds: string[] | null }> = [
  { label: "notifications.tabs.all", kinds: null },
  { label: "notifications.tabs.mentions", kinds: ["mention", "reply"] },
  { label: "notifications.tabs.follows", kinds: ["follow"] },
];

export default function Notifications() {
  const t = useT();
  const [tab, setTab] = useState(0);
  const q = useApi<{ items: Item[] }>(["notifications"], "/me/notifications");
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
              <Link key={i.id} to={i.kind === "follow" && i.actor ? `/u/${i.actor.username}` : `/p/${i.subjectId}`} className="list-row" style={{ fontWeight: i.read ? 400 : 600 }}>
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
