import { useT } from "@app/i18n/react";
import { Button, Dialog, TextField } from "@app/ui";
import { useState } from "react";
import { ErrorLine } from "./States.tsx";

/** Confirmation for destructive or money-moving actions, with an optional note. */
export function Confirm({ title, text, confirmLabel, withNote, pending, error, onConfirm, onClose }: {
  title: string;
  text?: string;
  confirmLabel: string;
  withNote?: boolean;
  pending?: boolean;
  error?: unknown;
  onConfirm: (note: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  return (
    <Dialog title={title} text={text} onClose={onClose}>
      {withNote ? <TextField label={t("admin.note")} value={note} onChange={setNote} multiline /> : null}
      <ErrorLine error={error} />
      <Button block disabled={pending} onClick={() => onConfirm(note.trim())}>{confirmLabel}</Button>
      <Button block variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
    </Dialog>
  );
}
