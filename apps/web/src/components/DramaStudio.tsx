import { DRAMA_GENRES, type DramaCadence, type DramaGenre, type DramaPriceBounds, type DramaPricing, type StudioCharacter, type StudioEpisode, type StudioSeries, type StudioSeriesDetail } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, Menu, MenuRow, Points, Sheet, Switch, Tag, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { compactNumber, localInputValue, plannedTime } from "../lib/format.ts";
import { ImagePicker, SaveError } from "./Studio.tsx";

const CADENCES: DramaCadence[] = ["daily", "twice_weekly", "weekly", "irregular"];
const MODES: Array<DramaPricing["mode"]> = ["free", "per_episode", "series_only"];
const PLANNED = [12, 24, 40];

/** "Episodes 18 / 24 · next Fri 20:00" for a studio row or header */
function progressLine(t: ReturnType<typeof useT>, s: { episodes: number; plannedEpisodes: number | null }, nextAt: number | null): string {
  const parts = [s.plannedEpisodes ? t("studio.drama.progress", { n: s.episodes, total: s.plannedEpisodes }) : t("drama.episodes", { n: s.episodes })];
  if (nextAt) parts.push(t("studio.drama.nextAt", { time: plannedTime(nextAt) }));
  return parts.join(" · ");
}

/** Studio "My dramas" row (board DramaManage); a taken-down series can no longer be managed, so it is not a link. */
export function StudioSeriesRow({ item }: { item: StudioSeries }) {
  const t = useT();
  const unpublished = item.delivered - item.episodes;
  const [before, after = ""] = t("studio.drama.monthEarnings").split("{points}");
  const progress =
    item.status === "draft" && !item.episodes
      ? t("studio.drama.draftDelivered", { n: item.delivered })
      : item.status === "completed"
        ? `${t("drama.episodes", { n: item.episodes })} · ${t("drama.status.completed")}`
        : progressLine(t, item, item.nextEpisodeAt);
  const body = (
    <>
      <span className="series-card__cover studio-series__cover" role="img" aria-label={item.title} style={{ backgroundImage: item.cover ? `url("${item.cover}")` : undefined }} />
      <span className="studio-series__body">
        <span className="studio-series__head">
          <b className="ellipsis" dir="auto">{item.title}</b>
          <span className="status-tag">{t(`drama.status.${item.status}`)}</span>
        </span>
        <span className="studio-series__line">
          {[t("studio.drama.lead", { name: item.lead.displayName }), item.supporting ? t("studio.drama.supportingCount", { n: item.supporting }) : null].filter(Boolean).join(" · ")}
        </span>
        <span className="studio-series__line">
          {progress}
          {item.status !== "draft" && unpublished > 0 ? ` · ${t("studio.drama.unpublishedCount", { n: unpublished })}` : null}
        </span>
        <span className="studio-series__earned">
          {item.status === "draft" && !item.monthEarnings ? "\u2014" : <>{before}<Points value={item.monthEarnings} />{after}</>}
        </span>
      </span>
      {item.status === "removed" ? null : <span className="studio-series__chevron"><Icon name="back" size={18} className="flip" /></span>}
    </>
  );
  return item.status === "removed" ? <div className="studio-series">{body}</div> : <Link to={`/studio/drama/${item.id}`} className="studio-series">{body}</Link>;
}

const count = (v: string, min: number) => (/^\d{1,6}$/.test(v) && Number(v) >= min ? Number(v) : null);

function CharacterChip({ c, selected, disabled, onClick }: { c: StudioCharacter; selected: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <Chip selected={selected} disabled={disabled} onClick={onClick}>
      <span className="row" style={{ gap: 6, opacity: disabled ? 0.5 : 1 }}>
        <Avatar src={c.account.avatar} size={20} alt="" />
        {c.account.displayName}
      </span>
    </Chip>
  );
}

/**
 * New series (board DramaCreate) or the details of an existing one. Cast comes from the Characters the viewer runs;
 * the lead cannot change once the series exists. New series start free: pricing is set on its own screen.
 */
export function SeriesForm({ initial, characters, onSaved }: { initial?: StudioSeriesDetail; characters: StudioCharacter[]; onSaved: (id: string) => void }) {
  const t = useT();
  const [title, setTitle] = useState(initial?.title ?? "");
  const [synopsis, setSynopsis] = useState(initial?.synopsis ?? "");
  const [cover, setCover] = useState<{ key?: string; url: string | null }>({ url: initial?.cover ?? null });
  const [lead, setLead] = useState(initial?.lead.id ?? characters[0]?.account.id ?? "");
  const [supporting, setSupporting] = useState<string[]>(initial?.supporting.map((a) => a.id) ?? []);
  const [genre, setGenre] = useState<DramaGenre | null>(initial?.genre ?? null);
  const [planned, setPlanned] = useState(initial?.plannedEpisodes ? String(initial.plannedEpisodes) : "");
  const [custom, setCustom] = useState(!!initial?.plannedEpisodes && !PLANNED.includes(initial.plannedEpisodes));
  const [cadence, setCadence] = useState<DramaCadence | null>(initial?.cadence ?? null);
  const [nsfw, setNsfw] = useState(initial?.nsfw ?? false);
  const [status, setStatus] = useState<"draft" | "ongoing" | "completed">(initial && initial.status !== "removed" ? initial.status : "ongoing");

  const plannedEpisodes = planned ? count(planned, 1) : null;
  const valid = !!title.trim() && !!lead && (!planned || (plannedEpisodes !== null && plannedEpisodes <= 999));
  const save = useMutation({
    mutationFn: async (next: "draft" | "ongoing" | "completed") => {
      const body = {
        title,
        synopsis,
        leadCharacterId: lead,
        supportingCharacterIds: supporting.filter((id) => id !== lead),
        coverKey: cover.key,
        nsfw,
        pricing: initial?.pricing ?? { mode: "free" },
        cadence,
        genre,
        plannedEpisodes,
        status: next,
      };
      return initial
        ? api<{ id: string }>(`/drama/series/${initial.id}`, { method: "PUT", body })
        : api<{ id: string }>("/drama/series", { method: "POST", body });
    },
    onSuccess: (r) => onSaved(r.id),
  });
  // A series viewers can watch does not go back to draft (the server refuses it too).
  const draftLocked = !!initial && initial.status !== "draft" && initial.episodes > 0;

  return (
    <form className="series-form" onSubmit={(e) => { e.preventDefault(); save.mutate(status); }}>
      <div className="series-form__top">
        <div className="series-card__cover series-form__cover" style={{ backgroundImage: cover.url ? `url("${cover.url}")` : undefined }}>
          <ImagePicker overlay label={t(cover.url ? "studio.drama.form.changeCover" : "studio.drama.form.addCover")} onPicked={(key, url) => setCover({ key, url })} />
        </div>
        <div className="grow" style={{ minWidth: 0 }}>
          <TextField label={t("studio.drama.form.title")} hint={`${title.length} / 60`} value={title} onChange={(v) => setTitle(v.slice(0, 60))} />
        </div>
      </div>
      <TextField label={t("studio.drama.form.synopsis")} hint={`${synopsis.length} / 500`} value={synopsis} onChange={(v) => setSynopsis(v.slice(0, 500))} multiline />

      <div className="series-form__label">{t("studio.drama.form.lead")}</div>
      {initial ? (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.form.leadFixed", { name: initial.lead.displayName })}</p>
      ) : (
        <div className="lead-pick" role="radiogroup" aria-label={t("studio.drama.form.lead")}>
          {characters.map((c) => (
            <button key={c.account.id} type="button" role="radio" aria-checked={lead === c.account.id} className="lead-pick__item" onClick={() => setLead(c.account.id)}>
              <span className="lead-pick__avatar"><Avatar src={c.account.avatar} size={52} alt="" /></span>
              <span className="ellipsis">{c.account.displayName}</span>
            </button>
          ))}
        </div>
      )}
      <div className="series-form__label">{t("studio.drama.form.supporting")}</div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {characters.filter((c) => c.account.id !== lead).map((c) => {
          const on = supporting.includes(c.account.id);
          return <CharacterChip key={c.account.id} c={c} selected={on} disabled={!on && supporting.length >= 10} onClick={() => setSupporting(on ? supporting.filter((x) => x !== c.account.id) : [...supporting, c.account.id])} />;
        })}
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.form.castHint")}</p>

      <div className="series-form__label">{t("studio.drama.form.genre")}</div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {DRAMA_GENRES.map((g) => <Chip key={g} selected={genre === g} onClick={() => setGenre(genre === g ? null : g)}>{t(`drama.genre.${g}`)}</Chip>)}
      </div>

      <div className="series-form__label">{t("studio.drama.form.planned")}</div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {PLANNED.map((n) => (
          <Chip key={n} selected={!custom && plannedEpisodes === n} onClick={() => { setCustom(false); setPlanned(plannedEpisodes === n && !custom ? "" : String(n)); }}>
            {t("drama.episodes", { n })}
          </Chip>
        ))}
        <Chip selected={custom} onClick={() => { setCustom(!custom); setPlanned(""); }}>{t("studio.drama.form.custom")}</Chip>
      </div>
      {custom ? <TextField label={t("studio.drama.form.plannedCustom")} inputMode="numeric" value={planned} onChange={setPlanned} /> : null}

      <div className="series-form__label">{t("studio.drama.cadence")}</div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {CADENCES.map((c) => <Chip key={c} selected={cadence === c} onClick={() => setCadence(cadence === c ? null : c)}>{t(`drama.cadence.${c}`)}</Chip>)}
      </div>

      <div className="row">
        <span className="grow" style={{ display: "flex", flexDirection: "column" }}>
          {t("compose.nsfw")}
          <span className="muted" style={{ fontSize: 13 }}>{t("studio.drama.form.nsfwHint")}</span>
        </span>
        <Switch label={t("compose.nsfw")} checked={nsfw} onChange={setNsfw} />
      </div>

      {initial ? (
        <>
          <div className="series-form__label">{t("studio.drama.form.status")}</div>
          <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
            {(["draft", "ongoing", "completed"] as const).map((st) => (
              <Chip key={st} selected={status === st} disabled={st === "draft" && draftLocked} onClick={() => setStatus(st)}>
                <span style={{ opacity: st === "draft" && draftLocked ? 0.5 : 1 }}>{t(`drama.status.${st}`)}</span>
              </Chip>
            ))}
          </div>
          {draftLocked ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.form.draftLocked")}</p> : null}
        </>
      ) : null}

      <SaveError error={save.error} />
      {initial ? (
        <Button type="submit" disabled={!valid || save.isPending}>{t("common.save")}</Button>
      ) : (
        <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <Button variant="secondary" disabled={!valid || save.isPending} onClick={() => save.mutate("draft")}>{t("studio.drama.form.saveDraft")}</Button>
          <Button type="submit" disabled={!valid || save.isPending}>{t("studio.drama.form.publish")}</Button>
        </div>
      )}
      {!initial ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.form.createNote")}</p> : null}
    </form>
  );
}

const clamp = (v: number, b: { min: number; max: number }) => Math.min(Math.max(v, b.min), b.max);

/** Board DramaPricing slider: label and value above, the track, the bounds below */
function RangeField({ label, value, display, min, max, onChange }: { label: string; value: number; display: React.ReactNode; min: number; max: number; onChange: (v: number) => void }) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <div className="price-range">
      <div className="price-range__head">
        <span className="price-range__label">{label}</span>
        <span className="price-range__value">{display}</span>
      </div>
      <input
        type="range"
        className="price-range__input"
        aria-label={label}
        min={min}
        max={max}
        value={value}
        style={{ "--fill": `${fill}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="price-range__bounds"><span>{min.toLocaleString()}</span><span>{max.toLocaleString()}</span></div>
    </div>
  );
}

/** Board DramaPricing toggle card: round icon, label and hint, switch */
function ToggleCard({ icon, label, hint, checked, onChange }: { icon: "wallet" | "member"; label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="price-card price-toggle">
      <span className="price-toggle__icon"><Icon name={icon} size={18} /></span>
      <span className="price-toggle__text">
        <span className="price-toggle__label">{label}</span>
        <span className="price-toggle__hint">{hint}</span>
      </span>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  );
}

export const SERIES_SETTINGS_FORM = "series-settings";

/**
 * Pricing and cadence of one series (boards DramaPricing, DramaPricingFree, DramaPricingLocked). Prices move on
 * sliders inside the admin bounds, which the server enforces too. The screen header's save button submits the form
 * (SERIES_SETTINGS_FORM).
 */
export function SeriesSettingsForm({ series, creator, bounds, onSaved }: { series: StudioSeriesDetail; creator: boolean; bounds: DramaPriceBounds; onSaved: () => void }) {
  const t = useT();
  const p = series.pricing;
  const maxFree = bounds.maxFreeEpisodes ?? Math.max(series.plannedEpisodes ?? 0, series.episodes, 1);
  const [mode, setMode] = useState(p.mode);
  const [free, setFree] = useState(Math.min(p.mode === "per_episode" ? p.freeEpisodes : 0, maxFree));
  const [each, setEach] = useState(clamp(p.mode === "per_episode" ? p.pricePerEpisode : bounds.episodePrice.min, bounds.episodePrice));
  const [whole, setWhole] = useState(clamp(p.mode !== "free" && p.seriesPrice ? p.seriesPrice : bounds.seriesPrice.min, bounds.seriesPrice));
  const [wholeToo, setWholeToo] = useState(p.mode === "per_episode" && p.seriesPrice !== undefined);
  const [tippers, setTippers] = useState(p.mode !== "free" && !!p.freeForTippers);
  const [cadence, setCadence] = useState(series.cadence);

  const pricing: DramaPricing =
    mode === "free"
      ? { mode }
      : mode === "per_episode"
        ? { mode, freeEpisodes: free, pricePerEpisode: each, ...(wholeToo ? { seriesPrice: whole } : {}), freeForTippers: tippers }
        : { mode, seriesPrice: whole, freeForTippers: tippers };
  const save = useMutation({
    mutationFn: () => api(`/drama/series/${series.id}/settings`, { method: "PATCH", body: { pricing, cadence } }),
    onSuccess: onSaved,
  });
  const wholeField = <RangeField label={t("studio.drama.seriesPrice")} value={whole} display={<Points value={whole} size={20} />} min={bounds.seriesPrice.min} max={bounds.seriesPrice.max} onChange={setWhole} />;

  return (
    <form id={SERIES_SETTINGS_FORM} className="price-form" onSubmit={(e) => { e.preventDefault(); if (!save.isPending) save.mutate(); }}>
      <div className="price-form__label">{t("studio.drama.pricing")}</div>
      <div className="price-card" role="radiogroup" aria-label={t("studio.drama.pricing")}>
        {MODES.map((m) => (
          <label key={m} className={`price-mode${m !== "free" && !creator ? " price-mode--off" : ""}`}>
            <input type="radio" name="mode" className="price-mode__input" checked={mode === m} disabled={m !== "free" && !creator} onChange={() => setMode(m)} />
            <span className="price-mode__text">
              <span>{t(`studio.drama.mode.${m}`)}</span>
              <span className="price-mode__hint">{t(`studio.drama.mode.${m}.hint`)}</span>
            </span>
            <span className="price-mode__radio" aria-hidden />
          </label>
        ))}
      </div>
      {!creator && mode === "free" ? (
        <p className="price-note">
          {t("studio.drama.lockedNote")} <Link to="/creator">{t("studio.drama.learnCreator")}</Link>
        </p>
      ) : null}
      {mode === "free" ? <p className="price-note">{t("studio.drama.freeNote")}</p> : null}
      {mode === "per_episode" ? (
        <>
          <RangeField label={t("studio.drama.freeEpisodes")} value={free} display={t("studio.drama.freeValue", { n: free })} min={0} max={maxFree} onChange={setFree} />
          <RangeField label={t("studio.drama.pricePerEpisode")} value={each} display={<Points value={each} size={20} />} min={bounds.episodePrice.min} max={bounds.episodePrice.max} onChange={setEach} />
          <ToggleCard icon="wallet" label={t("studio.drama.wholeToo")} hint={t("studio.drama.wholeTooHint")} checked={wholeToo} onChange={setWholeToo} />
          {wholeToo ? wholeField : null}
        </>
      ) : null}
      {mode === "series_only" ? wholeField : null}
      {mode === "free" ? null : (
        <>
          <ToggleCard icon="member" label={t("studio.drama.tippers")} hint={t("studio.drama.tippersHint")} checked={tippers} onChange={setTippers} />
          <p className="price-note">{t("studio.drama.priceNote")}</p>
        </>
      )}
      <div className="price-form__label">{t("studio.drama.cadence")}</div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8, padding: "0 16px" }}>
        {CADENCES.map((c) => <Chip key={c} selected={cadence === c} onClick={() => setCadence(cadence === c ? null : c)}>{t(`drama.cadence.${c}`)}</Chip>)}
      </div>
      <div style={{ padding: "0 16px" }}><SaveError error={save.error} /></div>
    </form>
  );
}

export const EPISODE_TABS = ["all", "published", "scheduled", "unpublished"] as const;
export type EpisodeTab = (typeof EPISODE_TABS)[number];

export function episodeTab(e: StudioEpisode): Exclude<EpisodeTab, "all"> | null {
  if (e.status === "published") return "published";
  if (e.status === "removed") return null;
  return e.publishAt && e.publishAt > Date.now() ? "scheduled" : "unpublished";
}

function episodeState(t: ReturnType<typeof useT>, e: StudioEpisode): string {
  switch (e.status) {
    case "published": {
      const parts = [t("studio.episode.published"), t("studio.episode.plays", { n: compactNumber(e.views) })];
      if (e.paid) parts.push(t("studio.episode.unlocks", { n: e.unlocks }));
      return parts.join(" · ");
    }
    case "ready":
      return e.publishAt ? t("studio.episode.scheduled", { time: plannedTime(e.publishAt) }) : t("studio.episode.held");
    case "processing":
      return e.publishAt ? `${t("studio.episode.processing")} · ${t("studio.episode.scheduled", { time: plannedTime(e.publishAt) })}` : t("studio.episode.processing");
    case "failed":
      return t("studio.episode.failed");
    case "removed":
      return t("drama.status.removed");
  }
}

/** One delivered episode (board DramaEpisodes) */
export function StudioEpisodeRow({ e, onOpen }: { e: StudioEpisode; onOpen?: () => void }) {
  const t = useT();
  return (
    <button type="button" className="studio-ep" disabled={e.status === "removed"} onClick={onOpen}>
      <span className="studio-ep__idx">{e.idx}</span>
      <span className="studio-ep__poster" style={e.poster ? { backgroundImage: `url("${e.poster}")` } : undefined} />
      <span className="studio-ep__body">
        <strong className="ellipsis">{e.title || t("drama.episode", { n: e.idx })}</strong>
        <span className="studio-ep__state ellipsis">{episodeState(t, e)}</span>
      </span>
      <Tag strong={e.status === "failed"}>{e.paid ? t("drama.paid") : t("drama.free")}</Tag>
    </button>
  );
}

/** What the owner can do with one episode, depending on where it stands. */
export function EpisodeActions({ e, onClose, onDone }: { e: StudioEpisode; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [view, setView] = useState<"menu" | "schedule" | "rename" | "remove">("menu");
  const [when, setWhen] = useState(e.publishAt && e.publishAt > Date.now() ? localInputValue(e.publishAt) : "");
  const [title, setTitle] = useState(e.title);
  const act = useMutation({
    mutationFn: (body: Record<string, unknown>) => api(`/drama/studio/episodes/${e.id}`, { method: "POST", body }),
    onSuccess: onDone,
  });
  const error = act.error instanceof ApiError ? t(act.error.messageKey) : act.error ? t("common.error.title") : null;
  const errorLine = error ? <div role="alert" style={{ color: "var(--unread)" }}>{error}</div> : null;
  const neverWatched = e.status === "processing" || e.status === "failed";

  if (view === "remove") {
    return (
      <Dialog title={t(neverWatched ? "studio.episode.discardTitle" : "studio.episode.removeTitle", { n: e.idx })} text={t(neverWatched ? "studio.episode.discardText" : "studio.episode.removeText")} onClose={onClose}>
        {errorLine}
        <Button disabled={act.isPending} onClick={() => act.mutate({ action: "remove" })}>{t(neverWatched ? "studio.episode.discard" : "studio.episode.remove")}</Button>
        <Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button>
      </Dialog>
    );
  }
  const at = when ? new Date(when).getTime() : NaN;
  if (view === "menu") {
    return (
      <Menu label={t("drama.episode", { n: e.idx })} title={t("drama.episode", { n: e.idx })} onClose={onClose}>
        {e.status === "ready" ? <MenuRow onClick={() => act.mutate({ action: "publish" })}>{t("studio.episode.publishNow")}</MenuRow> : null}
        {e.status === "ready" || e.status === "processing" ? (
          <MenuRow onClick={() => setView("schedule")}>{t(e.publishAt ? "studio.episode.reschedule" : "studio.episode.schedule")}</MenuRow>
        ) : null}
        {e.status === "published" ? <MenuRow description={e.paid ? t("studio.episode.unpublishHint") : undefined} onClick={() => act.mutate({ action: "unpublish" })}>{t("studio.episode.unpublish")}</MenuRow> : null}
        {e.status === "failed" ? <MenuRow description={t("studio.episode.retryHint")} onClick={() => act.mutate({ action: "retry" })}>{t("studio.episode.retry")}</MenuRow> : null}
        <MenuRow onClick={() => setView("rename")}>{t("studio.episode.rename")}</MenuRow>
        <MenuRow onClick={() => setView("remove")}>{t(neverWatched ? "studio.episode.discard" : "studio.episode.remove")}</MenuRow>
        <div style={{ padding: "0 16px" }}>{errorLine}</div>
      </Menu>
    );
  }
  return (
    <Sheet title={t("drama.episode", { n: e.idx })} onClose={onClose}>
      {view === "schedule" ? (
        <form className="stack" style={{ padding: 16 }} onSubmit={(ev) => { ev.preventDefault(); act.mutate({ action: "schedule", at }); }}>
          <TextField label={t("studio.episode.publishAt")} type="datetime-local" value={when} onChange={setWhen} />
          {errorLine}
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="secondary" onClick={() => setView("menu")}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={act.isPending || !(at > Date.now())}>{t("studio.episode.schedule")}</Button>
          </div>
        </form>
      ) : view === "rename" ? (
        <form className="stack" style={{ padding: 16 }} onSubmit={(ev) => { ev.preventDefault(); act.mutate({ action: "rename", title }); }}>
          <TextField label={t("studio.episode.title")} hint={`${title.length} / 80`} value={title} onChange={(v) => setTitle(v.slice(0, 80))} />
          {errorLine}
          <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <Button variant="secondary" onClick={() => setView("menu")}>{t("common.cancel")}</Button>
            <Button type="submit" disabled={act.isPending || !title.trim()}>{t("common.save")}</Button>
          </div>
        </form>
      ) : null}
    </Sheet>
  );
}
