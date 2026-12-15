import { useT } from "@app/i18n/react";
import { Button, Dialog, Icon, IconButton, MenuRow, Sheet } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../lib/api.ts";

type Kind = "block" | "mute";

export function useBlockToggle(accountId: string, onDone: () => void) {
  return useMutation({
    mutationFn: ({ kind, on }: { kind: Kind; on: boolean }) => api(`/accounts/${accountId}/${kind}`, { method: on ? "PUT" : "DELETE" }),
    onSuccess: onDone,
  });
}

/** Visitor's "more" menu on a profile: mute / unmute and block. Blocking asks for confirmation; unblocking is on the profile itself. */
export function AccountActions({ accountId, muting, onChange }: { accountId: string; muting: boolean; onChange: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const m = useBlockToggle(accountId, () => {
    setOpen(false);
    setConfirm(false);
    onChange();
  });
  return (
    <>
      <IconButton icon="more" label={t("common.more")} onClick={() => setOpen(true)} />
      {open ? (
        <Sheet label={t("common.more")} onClose={() => setOpen(false)}>
          <MenuRow onClick={() => m.mutate({ kind: "mute", on: !muting })} description={muting ? undefined : t("profile.muteHint")}>
            <span className="row"><Icon name="eye-off" size={20} />{t(muting ? "profile.unmute" : "profile.mute")}</span>
          </MenuRow>
          <MenuRow onClick={() => setConfirm(true)}>
            <span className="row"><Icon name="shield" size={20} />{t("profile.block")}</span>
          </MenuRow>
        </Sheet>
      ) : null}
      {confirm ? (
        <Dialog title={t("profile.block")} text={t("profile.blockConfirm")} onClose={() => setConfirm(false)}>
          <Button disabled={m.isPending} onClick={() => m.mutate({ kind: "block", on: true })}>{t("profile.block")}</Button>
          <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
        </Dialog>
      ) : null}
    </>
  );
}
