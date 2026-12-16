import { useT } from "@app/i18n/react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useSaveConfig } from "../lib/config.ts";
import { ChangeConfirm, type Change } from "./ChangeConfirm.tsx";
import { ErrorLine } from "./States.tsx";
import { Button } from "../ui/index.ts";

/** What one editor on the page has pending: the lines of the review, the keys to write and whether its draft is valid */
export interface PageEdit {
  changes: Change[];
  edits: Array<{ key: string; value: unknown }>;
  invalid?: boolean;
  /** Drops the editor's draft: after the save, and on Discard */
  done: () => void;
}

const Ctx = createContext<{ report: (id: string, edit: PageEdit | null) => void } | null>(null);

/**
 * One sticky save bar for every config editor below it: unsaved count, Discard, and Review, which lists all changes
 * old -> new and then writes the changed keys one after the other. Editors register through `usePageEdit`.
 */
export function PageSave({ children }: { children: ReactNode }) {
  return useContext(Ctx) ? <>{children}</> : <Root>{children}</Root>;
}

function Root({ children }: { children: ReactNode }) {
  const t = useT();
  const save = useSaveConfig();
  const entries = useRef(new Map<string, { edit: PageEdit; sig: string }>());
  const [, bump] = useState(0);
  const [review, setReview] = useState(false);
  const [api] = useState(() => ({
    report: (id: string, edit: PageEdit | null) => {
      const prev = entries.current.get(id);
      if (!edit) {
        if (entries.current.delete(id)) bump((n) => n + 1);
        return;
      }
      const sig = JSON.stringify([edit.changes, edit.edits, edit.invalid]);
      entries.current.set(id, { edit, sig });
      if (prev?.sig !== sig) bump((n) => n + 1);
    },
  }));
  const list = [...entries.current.values()].map((e) => e.edit);
  const changes = list.flatMap((e) => e.changes);
  const invalid = list.some((e) => e.invalid);
  const discard = () => list.forEach((e) => e.done());
  const apply = async () => {
    for (const e of list) for (const x of e.edits) await save.mutateAsync(x);
    discard();
    setReview(false);
  };
  return (
    <Ctx.Provider value={api}>
      {children}
      {list.length ? (
        <>
          {review ? null : <ErrorLine error={save.error} />}
          <div className="adm-savebar">
            <span>{t("admin.rules.changed", { n: changes.length })}</span>
            <Button variant="secondary" size="sm" onClick={discard}>{t("admin.rules.discard")}</Button>
            <Button size="sm" disabled={!changes.length || invalid || save.isPending} onClick={() => setReview(true)}>{t("admin.rules.review", { n: changes.length })}</Button>
          </div>
        </>
      ) : null}
      {review ? <ChangeConfirm changes={changes} pending={save.isPending} error={save.error} onConfirm={() => void apply().catch(() => undefined)} onClose={() => setReview(false)} /> : null}
    </Ctx.Provider>
  );
}

/** Registers this editor's pending change (null when it has none) with the page's save bar */
export function usePageEdit(edit: PageEdit | null) {
  const ctx = useContext(Ctx);
  const id = useId();
  useEffect(() => ctx?.report(id, edit));
  useEffect(() => () => ctx?.report(id, null), [ctx, id]);
}
