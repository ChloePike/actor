import { useT } from "@app/i18n/react";
import { useState } from "react";
import { useSaveConfig } from "../lib/config.ts";
import { Confirm } from "./Confirm.tsx";
import { Badge } from "../ui/index.ts";

export interface Change {
  label: string;
  from: string;
  to: string;
  /** A row that is added or removed as a whole; `from` and `to` then describe it in one line (`to`) */
  mark?: "added" | "removed";
}

/** Before a config save: what changes, old to new. Confirming writes it; the audit log keeps the record. */
export function ChangeConfirm({ changes, pending, error, onConfirm, onClose }: { changes: Change[]; pending?: boolean; error?: unknown; onConfirm: () => void; onClose: () => void }) {
  const t = useT();
  return (
    <Confirm title={t("admin.change.title")} text={t("admin.change.text", { n: changes.length })} confirmLabel={t("admin.change.apply")} pending={pending} error={error} onConfirm={onConfirm} onClose={onClose}>
      <ul className="adm-changes">
        {changes.map((c) => (
          <li key={c.label + (c.mark ?? "")} className={c.mark === "removed" ? "adm-changes__removed" : undefined}>
            <strong>{c.label}</strong>
            {c.mark ? (
              <>
                <Badge tone={c.mark === "removed" ? "warning" : "neutral"}>{t(c.mark === "added" ? "admin.change.added" : "admin.change.removed")}</Badge>
                <span className="muted">{c.to}</span>
              </>
            ) : (
              <>
                <span className="muted">{c.from}</span>
                <span aria-hidden>{" -> "}</span>
                <span>{c.to}</span>
              </>
            )}
          </li>
        ))}
      </ul>
    </Confirm>
  );
}

const leaves = (x: unknown, path: string[] = [], out = new Map<string, { path: string[]; text: string }>()) => {
  if (x && typeof x === "object") for (const [k, v] of Object.entries(x)) leaves(v, [...path, k], out);
  else out.set(path.join("\0"), { path, text: x === null || x === undefined ? "-" : String(x) });
  return out;
};

/** The leaf values that differ between two config values, named by `name(path)` */
export function diffValues(before: unknown, after: unknown, name: (path: string[]) => string): Change[] {
  const a = leaves(before);
  const b = leaves(after);
  return [...new Set([...a.keys(), ...b.keys()])].flatMap((k) => {
    const from = a.get(k);
    const to = b.get(k);
    return from?.text === to?.text ? [] : [{ label: name((from ?? to)!.path), from: from?.text ?? "-", to: to?.text ?? "-" }];
  });
}

export interface Edit {
  key: string;
  before: unknown;
  value: unknown;
  /** Maps both values before they are compared, e.g. a list to an object by id */
  view?: (x: unknown) => unknown;
}

/** Saves config keys after the person has seen the old -> new diff; `ask` opens the confirmation, `dialog` is rendered once. */
export function useReviewedSave(name: (path: string[]) => string) {
  const save = useSaveConfig();
  const [open, setOpen] = useState<{ edits: Edit[]; done?: () => void } | null>(null);
  const changes = open ? open.edits.flatMap((e) => diffValues(e.view ? e.view(e.before) : e.before, e.view ? e.view(e.value) : e.value, name)) : [];
  const dialog = open ? (
    <ChangeConfirm
      changes={changes}
      pending={save.isPending}
      error={save.error}
      onClose={() => setOpen(null)}
      onConfirm={() => {
        void (async () => {
          for (const e of open.edits) await save.mutateAsync({ key: e.key, value: e.value });
          open.done?.();
          setOpen(null);
        })().catch(() => undefined);
      }}
    />
  ) : null;
  return { save, ask: (edits: Edit[], done?: () => void) => setOpen({ edits, done }), dialog };
}
