import type { QueueItem } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, Tabs } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { PagedList } from "../components/PagedList.tsx";
import { Empty, ListSkeleton } from "../components/States.tsx";
import { QueueCard } from "../components/Studio.tsx";
import { api, ApiError } from "../lib/api.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const TABS = ["drafts", "scheduled"] as const;

/** /compose/drafts: the viewer's own drafts and scheduled posts; open one to resume it in the composer. */
export default function Drafts() {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [tab, setTab] = useState<(typeof TABS)[number]>("drafts");
  const [deleting, setDeleting] = useState<QueueItem | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api(`/posts/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: ["drafts"] });
    },
  });
  return (
    <>
      <PageHeader back title={t("drafts.title")}>
        <Tabs items={TABS.map((k) => t(`drafts.tabs.${k}`))} active={TABS.indexOf(tab)} onChange={(i) => setTab(TABS[i]!)} />
      </PageHeader>
      {remove.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(remove.error instanceof ApiError ? remove.error.messageKey : "common.error.title")}</div> : null}
      <PagedList<QueueItem>
        key={tab}
        queryKey={["drafts", tab]}
        path={`/drafts?tab=${tab}`}
        skeleton={<ListSkeleton rows={3} lines={3} avatar={20} />}
        empty={<Empty icon="calendar" title={`drafts.empty.${tab}`} />}
      >
        {(item) => (
          <QueueCard key={item.id} item={item} showAuthor={false}>
            {!item.text && item.media.length ? <span className="muted grow">{t("drafts.images", { n: item.media.length })}</span> : null}
            <Button size="sm" onClick={() => navigate(`/compose?draft=${encodeURIComponent(item.id)}`)}>{t("post.edit")}</Button>
            <Button size="sm" variant="secondary" onClick={() => setDeleting(item)}>{t("drafts.delete")}</Button>
          </QueueCard>
        )}
      </PagedList>
      {deleting
        ? createPortal(
            <Dialog title={t("drafts.deleteTitle")} onClose={() => setDeleting(null)}>
              <Button disabled={remove.isPending} onClick={() => remove.mutate(deleting.id)}>{t("drafts.delete")}</Button>
              <Button variant="secondary" onClick={() => setDeleting(null)}>{t("common.cancel")}</Button>
            </Dialog>,
            document.body,
          )
        : null}
    </>
  );
}
