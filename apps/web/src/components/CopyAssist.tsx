import { AI_COPY_ACTIONS, type AiCopyAction, type AiCopyResult } from "@app/contracts";
import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Chip, Sheet, Skeleton } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../lib/api.ts";

/**
 * Copywriting help for the draft: rewrite, expand, shorten, or hashtag suggestions. A text suggestion replaces the
 * draft only when taken; hashtags are added one by one or all at once.
 */
export function CopyAssist({ text, onReplace, onAddTags, onClose }: { text: string; onReplace: (text: string) => void; onAddTags: (tags: string[]) => void; onClose: () => void }) {
  const t = useT();
  const [action, setAction] = useState<AiCopyAction | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const ask = useMutation({
    mutationFn: (a: AiCopyAction) => api<AiCopyResult>("/ai/copy", { method: "POST", body: { text, action: a } }),
  });
  const run = (a: AiCopyAction) => {
    setAction(a);
    setAdded([]);
    ask.mutate(a);
  };
  const r = ask.data;
  const add = (tags: string[]) => {
    const fresh = tags.filter((x) => !added.includes(x));
    if (!fresh.length) return;
    setAdded([...added, ...fresh]);
    onAddTags(fresh);
  };
  return createPortal(
    <Sheet title={t("compose.ai.title")} onClose={onClose}>
      <div className="page-section stack">
        <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
          {AI_COPY_ACTIONS.map((a) => (
            <Chip key={a} selected={action === a} disabled={ask.isPending} onClick={() => run(a)}>{t(`compose.ai.${a}` as MessageKey)}</Chip>
          ))}
        </div>
        {!action ? <div className="muted">{t("compose.ai.hint")}</div> : null}
        {ask.isPending ? (
          <div role="status" aria-label={t("common.loading")} className="stack" style={{ gap: 8 }}>
            <Skeleton width="90%" />
            <Skeleton width="70%" />
          </div>
        ) : null}
        {ask.error ? <div role="alert" style={{ color: "var(--unread)" }}>{t(ask.error instanceof ApiError ? ask.error.messageKey : "common.error.title")}</div> : null}
        {r && action !== "hashtags" ? (
          r.text ? (
            <>
              <div dir="auto" style={{ whiteSpace: "pre-wrap", padding: 12, borderRadius: 12, background: "var(--surface)" }}>{r.text}</div>
              <div className="row" style={{ gap: 8 }}>
                <Button variant="secondary" onClick={() => action && run(action)}>{t("compose.ai.again")}</Button>
                <span className="grow" />
                <Button onClick={() => (onReplace(r.text!), onClose())}>{t("compose.ai.use")}</Button>
              </div>
            </>
          ) : (
            <div className="muted">{t("compose.ai.nothing")}</div>
          )
        ) : null}
        {r && action === "hashtags" ? (
          r.hashtags.length ? (
            <>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {r.hashtags.map((tag) => (
                  <Chip key={tag} selected={added.includes(tag)} onClick={() => add([tag])}>#{tag}</Chip>
                ))}
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="grow" />
                <Button variant="secondary" disabled={r.hashtags.every((x) => added.includes(x))} onClick={() => add(r.hashtags)}>{t("compose.ai.addAll")}</Button>
                <Button onClick={onClose}>{t("common.close")}</Button>
              </div>
            </>
          ) : (
            <div className="muted">{t("compose.ai.nothing")}</div>
          )
        ) : null}
      </div>
    </Sheet>,
    document.body,
  );
}
