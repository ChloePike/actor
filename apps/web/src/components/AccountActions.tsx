import { useT } from "@app/i18n/react";
import { Button, Dialog, Icon, IconButton, MenuRow, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api.ts";
import { ReportSheet } from "./Report.tsx";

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
 * Visitor's "more" menu on a profile (board ProfileMenu): share, copy link, mute / unmute, block and report.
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
  const act = (f: () => void) => () => {
    close();
    f();
  };
  return (
    <>
      <IconButton icon="more" label={t("common.more")} onClick={() => setOpen("menu")} />
      {open === "menu"
        ? createPortal(
            <Sheet label={t("common.more")} onClose={close}>
              <MenuRow onClick={act(() => shareLink(`/u/${username}`))}>
                <span className="row"><Icon name="share" size={20} />{t("profile.share")}</span>
              </MenuRow>
              <MenuRow onClick={act(() => void navigator.clipboard?.writeText(`${location.origin}/u/${username}`))}>
                <span className="row"><Icon name="link" size={20} />{t("post.copyLink")}</span>
              </MenuRow>
              <MenuRow onClick={() => m.mutate({ kind: "mute", on: !muting })} description={muting ? undefined : t("profile.muteHint")}>
                <span className="row"><Icon name="eye-off" size={20} />{t(muting ? "profile.unmute" : "profile.mute")}</span>
              </MenuRow>
              <MenuRow onClick={() => setOpen("block")}>
                <span className="row"><Icon name="shield" size={20} />{t("profile.block")}</span>
              </MenuRow>
              <MenuRow onClick={() => setOpen("report")}>
                <span className="row"><Icon name="help" size={20} />{t("report.action")}</span>
              </MenuRow>
            </Sheet>,
            document.body,
          )
        : null}
      {open === "block"
        ? createPortal(
            <Dialog title={t("profile.block")} text={t("profile.blockConfirm")} onClose={close}>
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
