import type { ConversationSummary } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { ConversationRow } from "../components/ChatThread.tsx";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

export default function Messages() {
  const t = useT();
  const q = useApi<{ items: ConversationSummary[] }>(["conversations"], "/chat/conversations");
  return (
    <>
      <PageHeader title={t("messages.title")} />
      <QueryView query={q} skeleton={<ListSkeleton />} empty={(d) => (d.items.length ? null : <Empty icon="message" title="messages.empty.title" text="messages.empty.text" />)}>
        {(d) =>
          d.items.map((c) => <ConversationRow key={c.conversationId} item={c} to={`/messages/${c.conversationId}`} />)
        }
      </QueryView>
    </>
  );
}
