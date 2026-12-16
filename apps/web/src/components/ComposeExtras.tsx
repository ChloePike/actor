import { POST_VISIBILITIES, REPLY_POLICIES, type ReplyPolicy, type AccountCard, type PlaceRef, type PlaceView, type PostVisibility, type PublicConfig, type TopicView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import type { IconName } from "@app/ui";
import { Avatar, Button, Icon, MenuRow, NameLine, Sheet, TextField } from "@app/ui";
import { useState } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../lib/api.ts";
import { localInputValue } from "../lib/format.ts";
import { useApi, useDebounced } from "../lib/hooks.ts";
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
  const people = useApi<{ items: AccountCard[] }>(["search", "accounts", token.query, "mention"], `/search/accounts?q=${q}&limit=6&mention=1`, token.trigger === "@" && token.query.length > 0);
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

export const REPLY_POLICY_ICON: Record<ReplyPolicy, IconName> = { everyone: "language", following: "people", mentioned: "at-sign" };

/** Board Compose "who can reply"; replies follow their thread's root */
export function ReplyPolicySheet({ value, onChange, onClose }: { value: ReplyPolicy; onChange: (v: ReplyPolicy) => void; onClose: () => void }) {
  const t = useT();
  return createPortal(
    <Sheet title={t("compose.replyPolicy")} onClose={onClose}>
      {REPLY_POLICIES.map((v) => (
        <ChoiceRow key={v} label={t(`compose.replyPolicy.${v}`)} selected={v === value} onSelect={() => (onChange(v), onClose())} />
      ))}
    </Sheet>,
    document.body,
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

/**
 * The post's place: a typed label, or with place search on (config `placeSearch`) a place picked from the suggestions,
 * which keeps its id and coordinates. Editing the text after a pick makes it a plain label again.
 */
export function LocationSheet({ value, submitLabel, onChange, onClose }: { value: string; submitLabel?: string; onChange: (label: string, place: PlaceRef | null) => void; onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState(value);
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const q = useDebounced(text.trim(), 350);
  const places = useApi<{ items: PlaceView[] }>(["places", q], `/places?q=${encodeURIComponent(q)}`, !!cfg.data?.placeSearch && q.length >= 2 && q !== value);
  const pick = (p: PlaceView) => (onChange(p.name, { id: p.id, lat: p.lat, lng: p.lng }), onClose());
  return createPortal(
    <Sheet title={t("compose.location")} onClose={onClose}>
      <form className="stack" style={{ padding: 16 }} onSubmit={(e) => (e.preventDefault(), onChange(text.trim().slice(0, 60), null), onClose())}>
        <TextField label={t("compose.location")} placeholder={t(cfg.data?.placeSearch ? "compose.locationSearch" : "compose.locationPlaceholder")} value={text} onChange={setText} autoComplete="off" />
        {places.data?.items.length ? (
          <div role="listbox" aria-label={t("compose.locationSuggestions")} style={{ border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
            {places.data.items.map((p) => (
              <MenuRow key={p.id} onClick={() => pick(p)} description={p.detail || undefined}>
                <span className="row"><Icon name="location" size={18} />{p.name}</span>
              </MenuRow>
            ))}
          </div>
        ) : null}
        {places.error ? <span className="muted" role="status">{t(places.error instanceof ApiError ? places.error.messageKey : "compose.locationSearchFailed")}</span> : null}
        <Button type="submit" block>{submitLabel ?? t("common.save")}</Button>
        {value ? <Button variant="secondary" block onClick={() => (onChange("", null), onClose())}>{t("compose.locationClear")}</Button> : null}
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
