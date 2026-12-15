import { useT } from "@app/i18n/react";
import { Button, Dialog, TextField } from "@app/ui";
import { useEffect, useState, type ReactNode } from "react";
import { ErrorLine } from "./States.tsx";

/** Confirmation for destructive or money-moving actions, with optional fields (children) and an optional note. */
export function Confirm({ title, text, confirmLabel, withNote, pending, error, onConfirm, onClose, children }: {
  title: string;
  text?: string;
  confirmLabel: string;
  withNote?: boolean;
  pending?: boolean;
  error?: unknown;
  onConfirm: (note: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  // The shared Dialog has no Esc handling; a confirmation should close on Esc like the sheets.
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [onClose]);
  return (
    <Dialog title={title} text={text} onClose={onClose}>
      {children}
      {withNote ? <TextField label={t("admin.note")} value={note} onChange={setNote} multiline /> : null}
      <ErrorLine error={error} />
      <Button block disabled={pending} onClick={() => onConfirm(note.trim())}>{confirmLabel}</Button>
      <Button block variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
    </Dialog>
  );
}
