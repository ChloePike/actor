import type { AccountSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, NameLine, UnreadBadge } from "@app/ui";
import { Link } from "react-router";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { relativeTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

interface Conversation { conversationId: string; preview: string; updatedAt: number; unread: boolean; peer: AccountSummary | null }

export default function Messages() {
  const t = useT();
  const q = useApi<{ items: Conversation[] }>(["conversations"], "/chat/conversations");
  return (
    <>
      <PageHeader title={t("messages.title")} />
      <QueryView query={q} skeleton={<ListSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="message" title="messages.empty.title" text="messages.empty.text" />)}>
        {(d) =>
          d.items.map((c) => (
            <Link key={c.conversationId} to={`/messages/${c.conversationId}`} className="list-row">
              <Avatar src={c.peer?.avatar} size={52} alt={c.peer?.displayName} />
              <div className="grow">
                <div className="row" style={{ gap: 6 }}>
                  <span className="grow"><NameLine name={c.peer?.displayName ?? ""} verified={c.peer?.verified} ai={c.peer?.kind === "character"} /></span>
                  <span className="muted" style={{ fontSize: 13 }}>{relativeTime(c.updatedAt)}</span>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <span className="grow muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: c.unread ? 600 : 400, color: c.unread ? "var(--text)" : undefined }}>
                    {c.preview === "[media]" ? t("chat.media") : c.preview}
                  </span>
                  {c.unread ? <UnreadBadge /> : null}
                </div>
              </div>
            </Link>
          ))
        }
      </QueryView>
    </>
  );
}
