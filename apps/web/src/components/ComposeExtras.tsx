import { POST_VISIBILITIES, type AccountCard, type PostVisibility, type TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import type { IconName } from "@app/ui";
import { Avatar, Button, MenuRow, NameLine, Sheet, TextField } from "@app/ui";
import { useState } from "react";
import { createPortal } from "react-dom";
import { localInputValue } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { ChoiceRow } from "./Studio.tsx";

export const VISIBILITY_ICON: Record<PostVisibility, IconName> = { public: "language", followers: "people", private: "lock" };

/** The @mention or #topic being typed right before the caret, if any */
export function tokenAt(text: string, caret: number): { trigger: "@" | "#"; query: string; start: number } | null {
  const m = /(^|[^\p{L}\p{N}_])([@#])([\p{L}\p{N}_]{0,30})$/u.exec(text.slice(0, caret));
  if (!m) return null;
  return { trigger: m[2] as "@" | "#", query: m[3]!, start: caret - m[3]!.length - 1 };
}

/** Accounts or topics matching the token being typed; picking one completes it in the text. */
export function TokenSuggestions({ token, onPick }: { token: { trigger: "@" | "#"; query: string }; onPick: (value: string) => void }) {
  const t = useT();
  const q = encodeURIComponent(token.trigger === "@" ? `@${token.query}` : token.query);
  const people = useApi<{ items: AccountCard[] }>(["search", "accounts", token.query], `/search/accounts?q=${q}&limit=6`, token.trigger === "@" && token.query.length > 0);
  const tags = useApi<{ items: TopicView[] }>(["search", "topics", token.query], `/search/topics?q=${q}&limit=6`, token.trigger === "#" && token.query.length > 0);
  const rows =
    token.trigger === "@"
      ? (people.data?.items ?? []).map((a) => (
          <MenuRow key={a.id} onClick={() => onPick(`@${a.username}`)}>
            <span className="row" style={{ gap: 10 }}>
              <Avatar src={a.avatar} size={28} alt={a.displayName} />
              <NameLine name={a.displayName} verified={a.verified} ai={a.kind === "character"} />
              <span className="muted">@{a.username}</span>
            </span>
          </MenuRow>
        ))
      : (tags.data?.items ?? []).map((x) => (
          <MenuRow key={x.tag} onClick={() => onPick(`#${x.tag}`)} trailing={<span className="muted">{t("explore.topicPosts", { n: x.posts })}</span>}>
            #{x.tag}
          </MenuRow>
        ));
  if (!rows.length) return null;
  return (
    <div role="listbox" aria-label={t("compose.suggestions")} style={{ border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
      {rows}
    </div>
  );
}

export function VisibilitySheet({ value, onChange, onClose }: { value: PostVisibility; onChange: (v: PostVisibility) => void; onClose: () => void }) {
  const t = useT();
  return createPortal(
    <Sheet title={t("compose.visibility")} onClose={onClose}>
      {POST_VISIBILITIES.map((v) => (
        <ChoiceRow key={v} label={t(`compose.visibility.${v}`)} selected={v === value} onSelect={() => (onChange(v), onClose())} />
      ))}
    </Sheet>,
    document.body,
  );
}

/** Free-text place label; there is no place search (it would need a geocoding service). */
export function LocationSheet({ value, onChange, onClose }: { value: string; onChange: (v: string) => void; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState(value);
  return createPortal(
    <Sheet title={t("compose.location")} onClose={onClose}>
      <form className="stack" style={{ padding: 16 }} onSubmit={(e) => (e.preventDefault(), onChange(text.trim().slice(0, 60)), onClose())}>
        <TextField label={t("compose.location")} placeholder={t("compose.locationPlaceholder")} value={text} onChange={setText} autoComplete="off" />
        <Button type="submit" block>{t("common.save")}</Button>
        {value ? <Button variant="secondary" block onClick={() => (onChange(""), onClose())}>{t("compose.locationClear")}</Button> : null}
      </form>
    </Sheet>,
    document.body,
  );
}

/** Publish time: empty = now. Times in the past are refused here and by the API. */
export function ScheduleSheet({ value, onChange, onClose }: { value: number | null; onChange: (v: number | null) => void; onClose: () => void }) {
  const t = useT();
  const [when, setWhen] = useState(value ? localInputValue(value) : "");
  const [past, setPast] = useState(false);
  return createPortal(
    <Sheet title={t("compose.schedule")} onClose={onClose}>
      <form
        className="stack"
        style={{ padding: 16 }}
        onSubmit={(e) => {
          e.preventDefault();
          const at = when ? new Date(when).getTime() : null;
          if (at !== null && at <= Date.now()) return setPast(true);
          onChange(at);
          onClose();
        }}
      >
        <TextField label={t("compose.schedule")} type="datetime-local" value={when} onChange={(v) => (setWhen(v), setPast(false))} error={past ? t("compose.scheduleInPast") : undefined} />
        <Button type="submit" block disabled={!when}>{t("compose.scheduleSubmit")}</Button>
        {value ? <Button variant="secondary" block onClick={() => (onChange(null), onClose())}>{t("compose.scheduleClear")}</Button> : null}
      </form>
    </Sheet>,
    document.body,
  );
}
