import { useT } from "@app/i18n/react";
import { useState, type ReactNode } from "react";
import { Button, IconButton, Modal, TextField, type ButtonProps, type IconName } from "../ui/index.ts";
import { ErrorLine } from "./States.tsx";

/** Confirmation for destructive or money-moving actions, with optional fields (children), an optional note and an optional required field. */
export function Confirm({ title, text, confirmLabel, danger, withNote, field, pending, error, onConfirm, onClose, children }: {
  title: string;
  text?: string;
  confirmLabel: string;
  /** Takedowns, blocks and refunds: the confirm button is red */
  danger?: boolean;
  withNote?: boolean;
  /** A value the action needs (e.g. a transaction hash); confirming stays disabled until it is filled */
  field?: { label: string };
  pending?: boolean;
  error?: unknown;
  onConfirm: (note: string, field: string) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const t = useT();
  const [note, setNote] = useState("");
  const [value, setValue] = useState("");
  return (
    <Modal
      alert
      title={title}
      text={text}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button variant={danger ? "danger" : "primary"} loading={pending} disabled={!!field && !value.trim()} onClick={() => onConfirm(note.trim(), value.trim())}>{confirmLabel}</Button>
        </>
      }
    >
      {children}
      {field ? <TextField label={field.label} value={value} onChange={setValue} /> : null}
      {withNote ? <TextField label={t("admin.note")} value={note} onChange={setNote} multiline /> : null}
      <ErrorLine error={error} />
    </Modal>
  );
}

/** A button that asks first: the dialog says what will happen, and the action runs only after confirming. `iconOnly` makes it a row action. */
export function ConfirmButton({ label, title, text, confirmLabel, withNote, danger, icon, iconOnly, onConfirm, ...button }: Omit<ButtonProps, "onClick" | "children" | "title" | "icon"> & {
  label: string;
  title: string;
  text: string;
  confirmLabel?: string;
  withNote?: boolean;
  danger?: boolean;
  icon?: IconName;
  iconOnly?: boolean;
  onConfirm: (note: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const click = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    setOpen(true);
  };
  return (
    <>
      {iconOnly && icon ? (
        <IconButton icon={icon} label={label} size="sm" variant={danger ? "danger" : "ghost"} disabled={button.disabled} onClick={click} />
      ) : (
        <Button {...button} icon={icon} onClick={click}>{label}</Button>
      )}
      {open ? <Confirm title={title} text={text} confirmLabel={confirmLabel ?? label} danger={danger} withNote={withNote} onConfirm={(note) => { setOpen(false); onConfirm(note); }} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
