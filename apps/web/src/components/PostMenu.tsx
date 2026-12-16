import type { PostView, PostVisibility, PublicConfig } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Dialog, Icon, IconButton, Menu, MenuRow, type IconName } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { useBlockToggle } from "./AccountActions.tsx";
import { VisibilitySheet } from "./ComposeExtras.tsx";
import { ReportSheet } from "./Report.tsx";

/** Why a post left the viewer's screen; the card shows a line in its place. */
export type PostGone = "notInterested" | "muted" | "blocked" | "deleted";

/**
 * The post "more" menu (board PostMenu). Someone else's post: bookmark, copy link, not interested (top-level posts
 * only, since replies are never recommended), mute, block and report. One's own: bookmark, copy link, pin to the
 * profile (top-level posts; unpin where it shows as pinned), edit, who can see it and boost (top-level posts; replies
 * follow their parent) and delete.
 */
export function PostMenu({
  post,
  own,
  pinned,
  canEdit,
  saved,
  onBookmark,
  onEdit,
  onGone,
  onVisibility,
  inline,
}: {
  post: PostView;
  own: boolean;
  pinned: boolean;
  canEdit: boolean;
  saved: boolean;
  onBookmark: (on: boolean) => void;
  onEdit: () => void;
  onGone: (why: PostGone) => void;
  onVisibility: (v: PostVisibility) => void;
  /** Trigger drawn as one of the reply's action buttons instead of the header's plain icon button */
  inline?: boolean;
}) {
  const boostOff = useApi<PublicConfig>(["config"], "/config").data?.features.boost === false;
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState<"menu" | "report" | "block" | "delete" | "visibility" | null>(null);
  const username = post.author.username ?? "";
  const row = (icon: IconName, label: string) => <span className="row" style={{ gap: 12 }}><Icon name={icon} size={18} />{label}</span>;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setOpen(null);
  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    e.stopPropagation();
    setAnchor(e.currentTarget);
    setOpen("menu");
  };
  const graph = useBlockToggle(post.author.id, () => {});
  const notInterested = useMutation({
    mutationFn: () => api(`/posts/${post.id}/not-interested`, { method: "POST" }),
    onSuccess: () => onGone("notInterested"),
  });
  const remove = useMutation({
    mutationFn: () => api(`/posts/${post.id}`, { method: "DELETE" }),
    onSuccess: () => {
      // Not refetched now: on the post's own page that would swap the "deleted" notice for a not-found error
      void qc.invalidateQueries({ queryKey: ["post", post.id], refetchType: "none" });
      onGone("deleted");
    },
  });
  const pin = useMutation({
    mutationFn: (on: boolean) => api(`/posts/${post.id}/pin`, { method: on ? "PUT" : "DELETE" }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["profile", post.author.username] }),
  });
  const audience = useMutation({
    mutationFn: (v: PostVisibility) => api(`/posts/${post.id}/visibility`, { method: "PUT", body: { visibility: v } }),
    onSuccess: (_r, v) => {
      void qc.invalidateQueries({ queryKey: ["post", post.id] });
      onVisibility(v);
    },
  });
  const act = (f: () => void) => () => {
    close();
    f();
  };
  return (
    <>
      {inline ? (
        <button type="button" className="post__action" aria-label={t("common.more")} aria-haspopup="menu" onClick={openMenu}>
          <Icon name="more" size={20} />
        </button>
      ) : (
        <IconButton variant="plain" icon="more" label={t("common.more")} aria-haspopup="menu" onClick={openMenu} />
      )}
      {open === "menu"
        ? createPortal(
            <Menu anchor={anchor} label={t("post.menu")} onClose={close}>
              <MenuRow onClick={act(() => onBookmark(!saved))}>{row("bookmark", t(saved ? "post.unbookmark" : "post.bookmark"))}</MenuRow>
              <MenuRow onClick={act(() => void navigator.clipboard?.writeText(`${location.origin}/p/${post.id}`))}>{row("link", t("post.copyLink"))}</MenuRow>
              {own ? (
                <>
                  {pinned ? <MenuRow onClick={act(() => pin.mutate(false))}>{row("pin", t("post.unpin"))}</MenuRow> : post.replyTo ? null : <MenuRow onClick={act(() => pin.mutate(true))}>{row("pin", t("post.pin"))}</MenuRow>}
                  {canEdit ? <MenuRow onClick={act(onEdit)}>{row("edit", t("post.edit"))}</MenuRow> : null}
                  {post.replyTo || boostOff ? null : <MenuRow onClick={act(() => navigate(`/p/${post.id}/boost`))}>{row("trend", t("post.boost"))}</MenuRow>}
                  {post.replyTo ? null : <MenuRow onClick={() => setOpen("visibility")}>{row("people", t("post.changeVisibility"))}</MenuRow>}
                  <MenuRow onClick={() => setOpen("delete")}>{row("delete", t("post.delete"))}</MenuRow>
                </>
              ) : (
                <>
                  {post.replyTo ? null : <MenuRow onClick={act(() => notInterested.mutate())}>{row("eye-off", t("post.notInterested"))}</MenuRow>}
                  <MenuRow onClick={act(() => graph.mutate({ kind: "mute", on: true }, { onSuccess: () => onGone("muted") }))}>{row("volume-off", t("post.muteAuthor", { username }))}</MenuRow>
                  <MenuRow onClick={() => setOpen("block")}>{row("shield", t("post.blockAuthor", { username }))}</MenuRow>
                  <MenuRow onClick={() => setOpen("report")}>{row("failed", t("report.action"))}</MenuRow>
                </>
              )}
            </Menu>,
            document.body,
          )
        : null}
      {open === "report" ? <ReportSheet subject="post" id={post.id} onClose={close} /> : null}
      {open === "visibility" ? <VisibilitySheet value={post.visibility} onChange={(v) => audience.mutate(v)} onClose={close} /> : null}
      {audience.error ? <span role="alert" className="muted">{t(audience.error instanceof ApiError ? audience.error.messageKey : "common.error.title")}</span> : null}
      {open === "block"
        ? createPortal(
            <Dialog title={t("post.blockAuthor", { username })} text={t("profile.blockConfirm")} onClose={close}>
              <Button disabled={graph.isPending} onClick={() => graph.mutate({ kind: "block", on: true }, { onSuccess: () => onGone("blocked") })}>{t("profile.block")}</Button>
              <Button variant="secondary" onClick={close}>{t("common.cancel")}</Button>
            </Dialog>,
            document.body,
          )
        : null}
      {open === "delete"
        ? createPortal(
            <Dialog title={t("post.deleteTitle")} text={t("post.deleteText")} onClose={close}>
              <Button disabled={remove.isPending} onClick={() => remove.mutate(undefined, { onSuccess: close })}>{t("post.delete")}</Button>
              <Button variant="secondary" onClick={close}>{t("common.cancel")}</Button>
            </Dialog>,
            document.body,
          )
        : null}
    </>
  );
}
