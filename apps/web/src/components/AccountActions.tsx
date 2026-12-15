import { useT } from "@app/i18n/react";
import { Button, Dialog, IconButton, MenuRow, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api.ts";
import { useSession } from "../lib/session.tsx";
import { ReportSheet } from "./Report.tsx";
import { showToast } from "./Toast.tsx";

type Kind = "block" | "mute";

export function useBlockToggle(accountId: string, onDone: () => void) {
  return useMutation({
    mutationFn: ({ kind, on }: { kind: Kind; on: boolean }) => api(`/accounts/${accountId}/${kind}`, { method: on ? "PUT" : "DELETE" }),
    onSuccess: onDone,
  });
}

/** Opens the system share sheet, or copies the link where there is none. */
export function shareLink(path: string) {
  const url = `${location.origin}${path}`;
  if (navigator.share) void navigator.share({ url }).catch(() => {});
  else void navigator.clipboard?.writeText(url);
}

/**
 * Visitor's "more" menu on a profile (board ProfileMenu): share, copy link, stop recommending, mute / unmute, block and
 * report.
 * Blocking asks for confirmation; unblocking is on the profile itself.
 */
export function AccountActions({ accountId, username, muting, onChange }: { accountId: string; username: string; muting: boolean; onChange: () => void }) {
  const t = useT();
  const [open, setOpen] = useState<"menu" | "block" | "report" | null>(null);
  const close = () => setOpen(null);
  const m = useBlockToggle(accountId, () => {
    close();
    onChange();
  });
  const stop = useMutation({
    mutationFn: () => api(`/accounts/${accountId}/not-interested`, { method: "POST" }),
    onSuccess: () => showToast(t("profile.stopRecommendingDone", { username })),
  });
  const act = (f: () => void) => () => {
    close();
    f();
  };
  return (
    <>
      <IconButton variant="plain" icon="more" label={t("common.more")} aria-haspopup="dialog" onClick={() => setOpen("menu")} />
      {open === "menu"
        ? createPortal(
            <Sheet label={t("common.more")} onClose={close}>
              <MenuRow onClick={act(() => shareLink(`/u/${username}`))}>{t("profile.share")}</MenuRow>
              <MenuRow onClick={act(() => void navigator.clipboard?.writeText(`${location.origin}/u/${username}`))}>{t("post.copyLink")}</MenuRow>
              <MenuRow onClick={act(() => stop.mutate())}>{t("profile.stopRecommending")}</MenuRow>
              <MenuRow onClick={() => m.mutate({ kind: "mute", on: !muting })}>{t(muting ? "profile.unmute" : "post.muteAuthor", { username })}</MenuRow>
              <MenuRow onClick={() => setOpen("block")}>{t("post.blockAuthor", { username })}</MenuRow>
              <MenuRow onClick={() => setOpen("report")}>{t("report.action")}</MenuRow>
            </Sheet>,
            document.body,
          )
        : null}
      {open === "block"
        ? createPortal(
            <Dialog title={t("post.blockAuthor", { username })} text={t("profile.blockConfirm")} onClose={close}>
              <Button disabled={m.isPending} onClick={() => m.mutate({ kind: "block", on: true })}>{t("profile.block")}</Button>
              <Button variant="secondary" onClick={close}>{t("common.cancel")}</Button>
            </Dialog>,
            document.body,
          )
        : null}
      {open === "report" ? <ReportSheet subject="account" id={accountId} onClose={close} /> : null}
    </>
  );
}

/** Series page "more" (board DramaSeriesMenu): share, copy link, don't recommend this series, report */
export function SeriesActions({ seriesId, title }: { seriesId: string; title: string }) {
  const t = useT();
  const { signedIn } = useSession();
  const [open, setOpen] = useState<"menu" | "report" | null>(null);
  const close = () => setOpen(null);
  const path = `/s/${seriesId}`;
  const stop = useMutation({
    mutationFn: () => api(`/drama/series/${seriesId}/not-interested`, { method: "POST" }),
    onSuccess: () => showToast(t("drama.notInterestedDone", { title })),
  });
  const act = (f: () => void) => () => {
    close();
    f();
  };
  return (
    <>
      <IconButton variant="plain" icon="share" label={t("drama.share")} onClick={() => shareLink(path)} />
      <IconButton variant="plain" icon="more" label={t("common.more")} aria-haspopup="dialog" onClick={() => setOpen("menu")} />
      {open === "menu"
        ? createPortal(
            <Sheet label={t("common.more")} onClose={close}>
              <MenuRow onClick={act(() => shareLink(path))}>{t("drama.share")}</MenuRow>
              <MenuRow onClick={act(() => void navigator.clipboard?.writeText(`${location.origin}${path}`))}>{t("post.copyLink")}</MenuRow>
              {signedIn ? <MenuRow onClick={act(() => stop.mutate())}>{t("drama.notInterested")}</MenuRow> : null}
              {signedIn ? <MenuRow onClick={() => setOpen("report")}>{t("report.action")}</MenuRow> : null}
            </Sheet>,
            document.body,
          )
        : null}
      {open === "report" ? <ReportSheet subject="series" id={seriesId} onClose={close} /> : null}
    </>
  );
}
