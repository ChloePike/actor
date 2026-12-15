import type { StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Switch } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, ApiError } from "../lib/api.ts";
import { useActing } from "../lib/acting.ts";
import { useApi } from "../lib/hooks.ts";
import { useSession } from "../lib/session.tsx";

/** Post composer: choose identity (self or a managed Character), text, NSFW flag. */
export function ComposeBox({ replyTo, compact, onDone }: { replyTo?: string; compact?: boolean; onDone?: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { me } = useSession();
  const chars = useApi<{ items: StudioCharacter[] }>(["me", "characters"], "/me/characters", !compact);
  const { acting } = useActing();
  // Starts on the account picked in the switcher; an account marked NSFW starts with the flag on.
  const [asId, setAsId] = useState<string | null>(compact ? null : acting?.account.id ?? null);
  const [text, setText] = useState("");
  const [nsfw, setNsfw] = useState(!compact && !acting && !!me?.nsfwAccount);
  const post = useMutation({
    mutationFn: (draft: boolean) => api<{ id: string }>("/posts", { method: "POST", body: { text, nsfw, replyTo, asAccountId: asId ?? undefined, draft } }),
    onSuccess: (_r, draft) => {
      setText("");
      void qc.invalidateQueries({ queryKey: draft ? ["queue"] : replyTo ? ["replies", replyTo] : ["feed"] });
      onDone?.();
    },
  });
  return (
    <div className="page-section stack" style={{ borderBottom: "1px solid var(--line)" }}>
      {!compact && chars.data?.items.length ? (
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="muted">{t("compose.postAs")}</span>
          <Chip selected={!asId} onClick={() => setAsId(null)}>@{me?.username}</Chip>
          {chars.data.items.map(({ account: c }) => (
            <Chip key={c.id} selected={asId === c.id} onClick={() => setAsId(c.id)}>@{c.username}</Chip>
          ))}
        </div>
      ) : null}
      <div className="row" style={{ alignItems: "flex-start" }}>
        <Avatar size={40} alt={me?.displayName} />
        <textarea
          className="grow"
          rows={compact ? 2 : 5}
          value={text}
          dir="auto"
          placeholder={t(replyTo ? "compose.replyPlaceholder" : "compose.placeholder")}
          onChange={(e) => setText(e.target.value)}
          style={{ resize: "none", border: 0, outline: 0, background: "none", color: "var(--text)", font: "inherit", fontSize: 17 }}
        />
      </div>
      <div className="row">
        {!compact ? (
          <label className="row grow muted" style={{ gap: 8 }}>
            <Switch checked={nsfw} onChange={setNsfw} label={t("compose.nsfw")} />
            {t("compose.nsfw")}
          </label>
        ) : <span className="grow" />}
        {!compact && !replyTo ? (
          <Button size="sm" variant="secondary" disabled={!text.trim() || post.isPending} onClick={() => post.mutate(true)}>{t("compose.saveDraft")}</Button>
        ) : null}
        <Button size="sm" disabled={!text.trim() || post.isPending} onClick={() => post.mutate(false)}>{t(replyTo ? "post.reply" : "compose.submit")}</Button>
      </div>
      {post.error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(post.error.messageKey)}</div> : null}
    </div>
  );
}
