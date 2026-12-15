import type { AccountSummary, HighlightView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, IconButton, MenuRow, Sheet, Skeleton, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { ErrorView } from "./States.tsx";

const key = (username: string) => ["profile", username, "highlights"];

function Cover({ h, size = 64 }: { h: HighlightView; size?: number }) {
  const src = h.cover ? (h.cover.kind === "image" ? h.cover.url : h.cover.poster) : undefined;
  return <span className="highlight__cover" style={{ width: size, height: size, backgroundImage: src ? `url("${src}")` : undefined }} aria-hidden />;
}

/** Profile row of Highlights. Nothing is shown when there are none; the owner can reorder and delete them. */
export function HighlightsRow({ username, accountId, canEdit }: { username: string; accountId: string; canEdit: boolean }) {
  const t = useT();
  const q = useApi<{ items: HighlightView[] }>(key(username), `/stories/highlights/u/${encodeURIComponent(username)}`);
  const [editing, setEditing] = useState(false);
  if (q.isPending) {
    return (
      <div className="highlights" aria-label={t("common.loading")} role="status">
        {[0, 1, 2].map((i) => <Skeleton key={i} circle height={64} />)}
      </div>
    );
  }
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data?.items ?? [];
  if (!items.length) return null;
  return (
    <>
      <nav className="highlights" aria-label={t("highlights.title")}>
        {items.map((h) => (
          <Link key={h.id} to={`/stories/highlights/${h.id}`} className="highlight" aria-label={t("highlights.open", { title: h.title })}>
            <Cover h={h} />
            <span className="highlight__title" dir="auto">{h.title}</span>
          </Link>
        ))}
        {canEdit ? <IconButton icon="edit" label={t("highlights.edit")} onClick={() => setEditing(true)} /> : null}
      </nav>
      {editing ? <EditHighlights username={username} accountId={accountId} items={items} onClose={() => setEditing(false)} /> : null}
    </>
  );
}

/** Reorder (move up/down) and delete. Every change is saved at once. */
function EditHighlights({ username, accountId, items, onClose }: { username: string; accountId: string; items: HighlightView[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [order, setOrder] = useState(items);
  const [deleting, setDeleting] = useState<HighlightView | null>(null);
  const save = useMutation({
    mutationFn: (next: HighlightView[]) => api("/stories/highlights/order", { method: "PUT", body: { ids: next.map((h) => h.id), asAccountId: accountId } }),
    onSettled: () => qc.invalidateQueries({ queryKey: key(username) }),
  });
  const remove = useMutation({
    mutationFn: (h: HighlightView) => api(`/stories/highlights/${h.id}`, { method: "DELETE" }),
    onSuccess: (_, h) => setOrder((o) => o.filter((x) => x.id !== h.id)),
    onSettled: () => qc.invalidateQueries({ queryKey: key(username) }),
  });
  const swap = (i: number, j: number) => {
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setOrder(next);
    save.mutate(next);
  };
  return (
    <Sheet title={t("highlights.edit")} onClose={onClose}>
      {order.map((h, i) => (
        <div key={h.id} className="list-row">
          <Cover h={h} size={40} />
          <span className="grow" dir="auto">{h.title}</span>
          <IconButton variant="plain" icon="back" className="highlight__up" label={t("highlights.moveUp")} disabled={i === 0 || save.isPending} onClick={() => swap(i, i - 1)} />
          <IconButton variant="plain" icon="back" className="highlight__down" label={t("highlights.moveDown")} disabled={i === order.length - 1 || save.isPending} onClick={() => swap(i, i + 1)} />
          <IconButton variant="plain" icon="delete" label={t("highlights.delete")} onClick={() => setDeleting(h)} />
        </div>
      ))}
      {save.error || remove.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t("common.error.title")}</div> : null}
      {deleting ? (
        <Dialog title={t("highlights.deleteConfirm")} text={t("highlights.deleteText")} onClose={() => setDeleting(null)}>
          <Button onClick={() => (remove.mutate(deleting), setDeleting(null))}>{t("highlights.delete")}</Button>
          <Button variant="secondary" onClick={() => setDeleting(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </Sheet>
  );
}

/**
 * "Save to Highlight" from the Story viewer: pick one of the author's Highlights or name a new one. Portaled so the
 * sheet takes the app theme instead of the Story stage's.
 */
export function SaveToHighlight({ storyId, account, onClose }: { storyId: string; account: AccountSummary; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useApi<{ items: HighlightView[] }>(key(account.username), `/stories/highlights/u/${encodeURIComponent(account.username)}`);
  const [title, setTitle] = useState("");
  const [done, setDone] = useState(false);
  const save = useMutation({
    mutationFn: (to: { id: string } | { title: string }) =>
      "id" in to
        ? api(`/stories/highlights/${to.id}`, { method: "PATCH", body: { add: [storyId] } })
        : api("/stories/highlights", { method: "POST", body: { title: to.title, storyIds: [storyId], asAccountId: account.id } }),
    onSuccess: () => {
      setDone(true);
      void qc.invalidateQueries({ queryKey: key(account.username) });
    },
  });
  return createPortal(
    <Sheet title={t("highlights.saveTo")} onClose={onClose}>
      {done ? (
        <div className="page-section stack">
          <span role="status">{t("highlights.saved")}</span>
          <Button onClick={onClose}>{t("stories.gotIt")}</Button>
        </div>
      ) : (
        <>
          {q.isPending ? <div className="page-section"><Skeleton height={40} /></div> : null}
          {q.error ? <ErrorView error={q.error} onRetry={() => void q.refetch()} /> : null}
          {q.data?.items.map((h) => (
            <MenuRow key={h.id} description={t("highlights.count", { n: h.count })} trailing={<Cover h={h} size={36} />} onClick={() => save.mutate({ id: h.id })}>
              {h.title}
            </MenuRow>
          ))}
          <form
            className="page-section stack"
            onSubmit={(e) => {
              e.preventDefault();
              if (title.trim()) save.mutate({ title: title.trim() });
            }}
          >
            <TextField label={t("highlights.new")} placeholder={t("highlights.titlePlaceholder")} value={title} onChange={(v) => setTitle(v.slice(0, 30))} />
            <Button type="submit" disabled={!title.trim() || save.isPending}>{t("highlights.create")}</Button>
          </form>
          {save.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t(save.error instanceof ApiError ? save.error.messageKey : "common.error.title")}</div> : null}
        </>
      )}
    </Sheet>,
    document.body,
  );
}

/** Owner's actions on one Story inside a Highlight */
export function HighlightActions({ highlightId, title, storyId, onChanged, onClose }: { highlightId: string; title: string; storyId: string; onChanged: (gone: boolean) => void; onClose: () => void }) {
  const t = useT();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const edit = useMutation({
    mutationFn: (body: object) => api(`/stories/highlights/${highlightId}`, { method: "PATCH", body }),
    onSuccess: () => onChanged(false),
  });
  const remove = useMutation({ mutationFn: () => api(`/stories/highlights/${highlightId}`, { method: "DELETE" }), onSuccess: () => onChanged(true) });
  return (
    <>
      <MenuRow onClick={() => edit.mutate({ remove: [storyId] })}>{t("highlights.removeStory")}</MenuRow>
      <MenuRow onClick={() => edit.mutate({ coverStoryId: storyId })}>{t("highlights.setCover")}</MenuRow>
      <MenuRow onClick={() => setRenaming(title)}>{t("highlights.rename")}</MenuRow>
      <MenuRow onClick={() => setConfirm(true)}>{t("highlights.delete")}</MenuRow>
      {edit.error || remove.error ? <div role="alert" className="page-section" style={{ color: "var(--unread)" }}>{t("common.error.title")}</div> : null}
      {renaming !== null ? (
        <Dialog title={t("highlights.rename")} onClose={() => setRenaming(null)}>
          <TextField label={t("highlights.titleLabel")} value={renaming} onChange={(v) => setRenaming(v.slice(0, 30))} />
          <Button disabled={!renaming.trim()} onClick={() => (edit.mutate({ title: renaming.trim() }), setRenaming(null), onClose())}>{t("common.save")}</Button>
          <Button variant="secondary" onClick={() => setRenaming(null)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
      {confirm ? (
        <Dialog title={t("highlights.deleteConfirm")} text={t("highlights.deleteText")} onClose={() => setConfirm(false)}>
          <Button onClick={() => remove.mutate()}>{t("highlights.delete")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}
