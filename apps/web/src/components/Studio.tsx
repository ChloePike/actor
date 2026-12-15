import type { ReactNode } from "react";
import type { AccountSummary, CharacterSettings, QueueItem, StudioCharacter } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Icon, IconButton, MenuRow, NameLine, NsfwMask, Switch, type IconName } from "@app/ui";
import { useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ApiError } from "../lib/api.ts";
import { compactNumber, queueDay } from "../lib/format.ts";
import "./studio.css";
import { completeUpload, probe, upload } from "../lib/upload.ts";

/** Avatar, name with the AI mark, handle and review status, plus a link to the public profile. */
export function CharacterHeader({ settings }: { settings: CharacterSettings }) {
  const t = useT();
  const navigate = useNavigate();
  const a = settings.account;
  return (
    <div className="set-head">
      <Avatar src={a.avatar} size={52} alt={a.displayName} />
      <div className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <NameLine name={a.displayName} verified={a.verified} ai />
        <span className="studio-row__meta ellipsis">@{a.username} · {settings.reviewStatus === "approved" && settings.status !== "active" ? t(`character.state.${settings.status}`) : t(`character.status.${settings.reviewStatus}`)}</span>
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
export function SettingRow({ icon, label, value, onClick }: { icon: Parameters<typeof Icon>[0]["name"]; label: string; value?: ReactNode; onClick: () => void }) {
  return (
    <MenuRow onClick={onClick} trailing={<span className="row muted" style={{ gap: 4 }}>{value}<Icon name="back" size={18} className="flip" /></span>}>
      <span className="row"><Icon name={icon} size={18} />{label}</span>
    </MenuRow>
  );
}

/** One option of a single-choice list with a radio mark (boards Create4, CharComment) */
export function RadioRow({ label, hint, badge, on, disabled, onSelect }: { label: string; hint?: string; badge?: string; on: boolean; disabled?: boolean; onSelect: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} className="wizard-radio" onClick={onSelect}>
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="row" style={{ gap: 6 }}>{label}{badge ? <span className="studio-badge">{badge}</span> : null}</span>
        {hint ? <span className="studio-link__text">{hint}</span> : null}
      </span>
      <span className={on ? "radio radio--on" : "radio"} />
    </button>
  );
}

/** Settings row of the Character menu (board CharSettings): icon in a circle, label, current value, chevron */
export function MenuLink({ icon, label, value, onClick }: { icon: IconName; label: string; value?: string; onClick: () => void }) {
  return (
    <button type="button" className="set-row" onClick={onClick}>
      <span className="set-row__icon"><Icon name={icon} size={18} /></span>
      <span className="set-row__label">{label}</span>
      {value ? <span className="set-row__value">{value}</span> : null}
      <Icon name="back" size={18} className="flip set-row__chev" />
    </button>
  );
}

/** Settings row with a switch and a hint line */
export function ToggleRow({ icon, label, hint, checked, disabled, onChange }: { icon: IconName; label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <div className="set-toggle">
      <span className="set-row__icon"><Icon name={icon} size={18} /></span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="set-row__label">{label}</div>
        {hint ? <div className="set-toggle__hint">{hint}</div> : null}
      </div>
      <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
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

/** Studio list row (board Studio): a Character the viewer owns or manages, its state, audience and review backlog. */
export function StudioRow({ item }: { item: StudioCharacter }) {
  const t = useT();
  const a = item.account;
  const state = item.slotPaused ? t("character.state.slotPaused") : item.status === "active" ? t("studio.running") : t(`character.state.${item.status}`);
  const meta = [t("studio.followers", { n: compactNumber(item.followers) }), t(`studio.mode.${item.publishMode}`)];
  if (item.role) meta.push(t(`studio.role.${item.role}`));
  return (
    <Link to={`/studio/${a.id}`} className="studio-row">
      <Avatar src={a.avatar} size={52} alt={a.displayName} />
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="studio-row__top">
          <NameLine name={a.displayName} verified={a.verified} ai />
          <span className="grow" />
          <span className="studio-pill">{state}</span>
        </span>
        <span className="studio-row__meta">{meta.join(" · ")}</span>
        <span className="studio-row__line">{item.pending ? t("studio.queuePending", { n: item.pending }) : t("studio.queueCount", { n: 0 })}</span>
      </span>
    </Link>
  );
}

/** A row under the Character list: round icon, title, a line of detail, optional value and the chevron */
export function StudioLink({ icon, to, title, text, value }: { icon: IconName; to: string; title: string; text?: string; value?: React.ReactNode }) {
  return (
    <Link to={to} className="studio-link">
      <span className="studio-link__icon"><Icon name={icon} size={18} /></span>
      <span className="grow" style={{ minWidth: 0 }}>
        <span className="studio-link__title">{title}</span>
        {text ? <span className="studio-link__text">{text}</span> : null}
      </span>
      {value ? <span className="studio-link__value">{value}</span> : null}
      <Icon name="back" size={18} className="flip studio-link__chev" />
    </Link>
  );
}


export function QueueThumb({ item, size }: { item: QueueItem; size: number }) {
  const m = item.media[0];
  if (m?.kind !== "image") return null;
  const img = <img src={m.url} alt="" loading="lazy" />;
  return <span className="queue-thumb" style={{ width: size, height: size, borderRadius: size > 50 ? 12 : 8 }}>{item.nsfw ? <NsfwMask>{img}</NsfwMask> : img}</span>;
}

/** A queued post (board Queue): when, text, first image; actions come from the screen. */
export function QueueCard({ item, showAuthor, children }: { item: QueueItem; showAuthor: boolean; children?: React.ReactNode }) {
  const t = useT();
  const at = item.publishAt ? queueDay(Date.parse(item.publishAt), t).join(" ") : null;
  const label = item.status === "published" ? t("studio.queue.publishedAt", { time: at ?? "" }) : at ? t("studio.queue.planned", { time: at }) : t("studio.queue.unplanned");
  return (
    <article className="queue-card">
      <div className="queue-card__meta">
        {showAuthor ? <Avatar src={item.author.avatar} size={16} alt="" /> : null}
        <span className="ellipsis">{showAuthor ? `${item.author.displayName} · ${label}` : label}</span>
      </div>
      {item.ai ? (
        <div className="queue-card__meta" style={{ marginTop: 4, color: item.ai.status === "flagged" ? "var(--unread)" : undefined }}>
          <Icon name={item.ai.status === "flagged" ? "shield" : "sparkle"} size={14} />
          {item.ai.status === "flagged" ? t("studio.queue.ai.flagged", { labels: item.ai.labels.join(", ") }) : t("studio.queue.ai.pending")}
        </div>
      ) : null}
      <div className="queue-card__body">
        <p>{item.text}</p>
        <QueueThumb item={item} size={72} />
      </div>
      {children ? <div className="queue-card__actions">{children}</div> : null}
    </article>
  );
}

/** A scheduled post as one compact line (board QueueScheduled): day and time, text, thumbnail */
export function QueueLine({ item, showAuthor, onOpen }: { item: QueueItem; showAuthor: boolean; onOpen: () => void }) {
  const t = useT();
  const [date, time] = item.publishAt ? queueDay(Date.parse(item.publishAt), t) : [t("studio.queue.unplanned"), ""];
  return (
    <button type="button" className="queue-line" onClick={onOpen}>
      <span className="queue-line__when">{date}<br />{time}</span>
      <span className="queue-line__text">{showAuthor ? `${item.author.displayName} · ` : ""}{item.text}</span>
      <QueueThumb item={item} size={44} />
    </button>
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


export function SaveError({ error }: { error: unknown }) {
  const t = useT();
  return error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(error.messageKey)}</div> : null;
}

/** Uploads an image (avatar, banner, series cover) and hands back its key and a local preview URL. */
/** overlay: a round icon button laid over the picture it replaces (edit profile banner and avatar) */
export function ImagePicker({ label, onPicked, overlay }: { label: string; onPicked: (key: string, url: string) => void; overlay?: boolean }) {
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
      {overlay ? (
        <button type="button" className="pick-overlay" aria-label={label} disabled={busy} onClick={() => input.current?.click()}><Icon name="images" size={20} /></button>
      ) : (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{label}</Button>
      )}
      <input ref={input} type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
      <SaveError error={error} />
    </>
  );
}
