import type { AccountSummary, CharacterSettings, QueueItem, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, IconButton, MenuRow, NameLine, NsfwMask, Sheet, Switch, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { localInputValue, plannedTime } from "../lib/format.ts";
import { completeUpload, probe, upload } from "../lib/upload.ts";

/** Avatar, name with the AI mark, handle and review status, plus a link to the public profile. */
export function CharacterHeader({ settings }: { settings: CharacterSettings }) {
  const t = useT();
  const navigate = useNavigate();
  const a = settings.account;
  return (
    <div className="account-row">
      <Avatar src={a.avatar} size={52} alt={a.displayName} />
      <div className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <NameLine name={a.displayName} verified={a.verified} ai />
        <span className="muted ellipsis" style={{ fontSize: 14 }}>@{a.username} · {t(`character.status.${settings.reviewStatus}`)}</span>
      </div>
      <Button size="sm" variant="secondary" onClick={() => navigate(`/u/${a.username}`)}>{t("character.viewProfile")}</Button>
    </div>
  );
}

/** The AI mark and creator line are always shown; there is deliberately no setting for them. */
export function DisclosureNote({ account }: { account: AccountSummary }) {
  const t = useT();
  return <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("character.disclosure", { creator: account.creator?.username ?? "" })}</p>;
}

/** Settings menu row: icon, label, current value, chevron. */
export function SettingRow({ icon, label, value, onClick }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; value?: string; onClick: () => void }) {
  return (
    <MenuRow onClick={onClick} trailing={<span className="row muted" style={{ gap: 4 }}>{value}<Icon name="back" size={18} className="flip" /></span>}>
      <span className="row"><Icon name={icon} size={18} />{label}</span>
    </MenuRow>
  );
}

/** One option of a single-choice list (publish mode, comment level). */
export function ChoiceRow({ label, hint, selected, badge, disabled, onSelect }: { label: string; hint?: string; selected: boolean; badge?: string; disabled?: boolean; onSelect: () => void }) {
  return (
    <MenuRow onClick={disabled ? undefined : onSelect} description={hint} trailing={selected ? <Icon name="read" size={18} /> : null}>
      <span className="row" style={{ gap: 8, opacity: disabled ? 0.5 : 1 }}>
        {label}
        {badge ? <span className="muted" style={{ fontSize: 13 }}>{badge}</span> : null}
      </span>
    </MenuRow>
  );
}

/** Studio list row: a Character the viewer owns or manages, with its mode and review backlog. */
export function StudioRow({ item }: { item: StudioCharacter }) {
  const t = useT();
  const a = item.account;
  const parts = [t(`studio.mode.${item.publishMode}`), t("studio.pendingCount", { n: item.pending })];
  if (item.role) parts.unshift(t(`studio.role.${item.role}`));
  if (item.slotPaused) parts.unshift(t("character.state.slotPaused"));
  else if (item.status !== "active") parts.unshift(t(`character.state.${item.status}`));
  return (
    <Link to={`/studio/${a.id}`} className="list-row">
      <Avatar src={a.avatar} size={52} alt={a.displayName} />
      <span className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <NameLine name={a.displayName} verified={a.verified} ai />
        <span className="muted ellipsis" style={{ fontSize: 14 }}>{parts.join(" · ")}</span>
      </span>
      <Icon name="settings" size={20} />
    </Link>
  );
}

/** A queued post: who, when, text and first image; actions come from the screen. */
export function QueueCard({ item, showAuthor, children }: { item: QueueItem; showAuthor: boolean; children?: React.ReactNode }) {
  const t = useT();
  const when = item.publishAt ? plannedTime(Date.parse(item.publishAt)) : null;
  const label = item.status === "published" ? t("studio.queue.publishedAt", { time: when ?? "" }) : when ? t("studio.queue.planned", { time: when }) : t("studio.queue.unplanned");
  const m = item.media[0];
  return (
    <article className="page-section stack" style={{ borderBottom: "1px solid var(--line)", gap: 8 }}>
      <div className="row muted" style={{ fontSize: 13, gap: 8 }}>
        {showAuthor ? <Avatar src={item.author.avatar} size={20} alt={item.author.displayName} /> : null}
        <span className="ellipsis">{showAuthor ? `${item.author.displayName} · ${label}` : label}</span>
      </div>
      {item.ai ? (
        <div className="row muted" style={{ fontSize: 13, gap: 6, color: item.ai.status === "flagged" ? "var(--unread)" : undefined }}>
          <Icon name={item.ai.status === "flagged" ? "shield" : "sparkle"} size={16} />
          {item.ai.status === "flagged" ? t("studio.queue.ai.flagged", { labels: item.ai.labels.join(", ") }) : t("studio.queue.ai.pending")}
        </div>
      ) : null}
      {item.text ? <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{item.text}</div> : null}
      {m?.kind === "image" ? (
        <div className="post__media" style={{ aspectRatio: `${m.width || 4} / ${m.height || 5}`, maxHeight: 320, borderRadius: 12, overflow: "hidden" }}>
          {item.nsfw ? <NsfwMask><img src={m.url} alt="" loading="lazy" /></NsfwMask> : <img src={m.url} alt="" loading="lazy" />}
        </div>
      ) : null}
      {children ? <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>{children}</div> : null}
    </article>
  );
}

/** Edit a queued post: text, planned time, NSFW flag (board QueueEdit). */
export function QueueEditor({ item, onClose, onSaved }: { item: QueueItem; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const [text, setText] = useState(item.text);
  const [when, setWhen] = useState(item.publishAt ? localInputValue(Date.parse(item.publishAt)) : "");
  const [nsfw, setNsfw] = useState(item.nsfw);
  const save = useMutation({
    mutationFn: () => api(`/characters/queue/${item.id}`, { method: "PATCH", body: { text, nsfw, publishAt: when ? new Date(when).toISOString() : null } }),
    onSuccess: onSaved,
  });
  return (
    <Sheet title={t("studio.queue.edit")} onClose={onClose}>
      <form className="stack" style={{ padding: 16 }} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        <TextField label={t("studio.queue.text")} hint={`${text.length} / 2000`} value={text} onChange={setText} multiline />
        <TextField label={t("studio.queue.publishAt")} type="datetime-local" value={when} onChange={setWhen} />
        <label className="row">
          <span className="grow" style={{ display: "flex", flexDirection: "column" }}>
            {t("compose.nsfw")}
            <span className="muted" style={{ fontSize: 13 }}>{t("studio.queue.nsfwHint")}</span>
          </span>
          <Switch checked={nsfw} onChange={setNsfw} label={t("compose.nsfw")} />
        </label>
        {save.error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(save.error.messageKey)}</div> : null}
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={save.isPending || (!text.trim() && !item.media.length)}>{t("common.save")}</Button>
        </div>
      </form>
    </Sheet>
  );
}

/** A reference picture with a remove button. */
export function RefThumb({ url, label, onRemove }: { url: string; label: string; onRemove: () => void }) {
  return (
    <span style={{ position: "relative", width: 88, height: 88, borderRadius: 12, overflow: "hidden", display: "inline-block" }}>
      <img src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
      <IconButton icon="close" label={label} onClick={onRemove} style={{ position: "absolute", top: 4, right: 4 }} />
    </span>
  );
}

/** One figure of the analytics dashboard, with an optional line under it. */
export function StatTile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stack" style={{ gap: 2, padding: 12, border: "1px solid var(--line)", borderRadius: 12, minWidth: 0 }}>
      <span className="muted" style={{ fontSize: 13 }}>{label}</span>
      <b style={{ fontSize: 22 }}>{value}</b>
      {sub ? <span className="muted ellipsis" style={{ fontSize: 13 }}>{sub}</span> : null}
    </div>
  );
}

/** Daily values as bars, oldest on the left; the label names the series for screen readers. */
export function DailyBars({ label, values }: { label: string; values: number[] }) {
  const max = Math.max(1, ...values);
  return (
    <div role="img" aria-label={label} style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 80 }}>
      {values.map((v, i) => (
        <span key={i} style={{ flex: 1, height: `${Math.max(2, (v / max) * 100)}%`, background: "var(--primary)", opacity: v ? 0.8 : 0.2, borderRadius: 2 }} />
      ))}
    </div>
  );
}

export function SaveError({ error }: { error: unknown }) {
  const t = useT();
  return error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null;
}

/** Uploads an image (avatar, banner, series cover) and hands back its key and a local preview URL. */
export function ImagePicker({ label, onPicked }: { label: string; onPicked: (key: string, url: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const pick = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      const media = await upload(file, await probe(file));
      await completeUpload(media);
      onPicked(media.key, URL.createObjectURL(file));
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{label}</Button>
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
      <SaveError error={error} />
    </>
  );
}
