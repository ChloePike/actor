import { DRAMA_GENRES, type DramaCadence, type DramaGenre, type DramaPriceBounds, type DramaPricing, type StudioCharacter, type StudioEpisode, type StudioSeries, type StudioSeriesDetail } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Avatar, Button, Chip, Dialog, Icon, MenuRow, Sheet, Switch, Tag, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { compactNumber, localInputValue, plannedTime } from "../lib/format.ts";
import { pricingLine } from "./Series.tsx";
import { ChoiceRow, ImagePicker, SaveError } from "./Studio.tsx";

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
  const body = (
    <>
      <div className="series-card__cover" style={{ width: 66, flex: "none", backgroundImage: item.cover ? `url("${item.cover}")` : undefined }} />
      <span className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span className="row" style={{ gap: 6, minWidth: 0 }}>
          <b className="ellipsis">{item.title}</b>
          <span className="status-tag">{t(`drama.status.${item.status}`)}</span>
        </span>
        <span className="muted ellipsis" style={{ fontSize: 13 }}>{t("studio.drama.lead", { name: item.lead.displayName })}</span>
        <span className="muted ellipsis" style={{ fontSize: 13 }}>
          {item.status === "draft" && !item.episodes ? t("studio.drama.draftDelivered", { n: item.delivered }) : progressLine(t, item, item.nextEpisodeAt)}
          {item.status !== "draft" && unpublished > 0 ? ` · ${t("studio.drama.unpublishedCount", { n: unpublished })}` : null}
        </span>
        <span className="muted ellipsis" style={{ fontSize: 13 }}>
          {[pricingLine(t, item.pricing), item.cadence ? t(`drama.cadence.${item.cadence}`) : null].filter(Boolean).join(" · ")}
        </span>
      </span>
      {item.status === "removed" ? null : <Icon name="back" size={18} className="flip" />}
    </>
  );
  return item.status === "removed" ? <div className="list-row">{body}</div> : <Link to={`/studio/drama/${item.id}`} className="list-row">{body}</Link>;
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
    <form className="page-section stack" onSubmit={(e) => { e.preventDefault(); save.mutate(status); }}>
      <div className="row" style={{ alignItems: "flex-end" }}>
        <div className="series-card__cover" style={{ width: 96, flex: "none", backgroundImage: cover.url ? `url("${cover.url}")` : undefined }} />
        <ImagePicker label={t(cover.url ? "studio.drama.form.changeCover" : "studio.drama.form.addCover")} onPicked={(key, url) => setCover({ key, url })} />
      </div>
      <TextField label={t("studio.drama.form.title")} hint={`${title.length} / 60`} value={title} onChange={(v) => setTitle(v.slice(0, 60))} />
      <TextField label={t("studio.drama.form.synopsis")} hint={`${synopsis.length} / 500`} value={synopsis} onChange={(v) => setSynopsis(v.slice(0, 500))} multiline />

      <strong>{t("studio.drama.form.lead")}</strong>
      {initial ? (
        <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.form.leadFixed", { name: initial.lead.displayName })}</p>
      ) : (
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {characters.map((c) => <CharacterChip key={c.account.id} c={c} selected={lead === c.account.id} onClick={() => setLead(c.account.id)} />)}
        </div>
      )}
      <strong>{t("studio.drama.form.supporting")}</strong>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {characters.filter((c) => c.account.id !== lead).map((c) => {
          const on = supporting.includes(c.account.id);
          return <CharacterChip key={c.account.id} c={c} selected={on} disabled={!on && supporting.length >= 10} onClick={() => setSupporting(on ? supporting.filter((x) => x !== c.account.id) : [...supporting, c.account.id])} />;
        })}
      </div>
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.form.castHint")}</p>

      <strong>{t("studio.drama.form.genre")}</strong>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {DRAMA_GENRES.map((g) => <Chip key={g} selected={genre === g} onClick={() => setGenre(genre === g ? null : g)}>{t(`drama.genre.${g}`)}</Chip>)}
      </div>

      <strong>{t("studio.drama.form.planned")}</strong>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        {PLANNED.map((n) => (
          <Chip key={n} selected={!custom && plannedEpisodes === n} onClick={() => { setCustom(false); setPlanned(plannedEpisodes === n && !custom ? "" : String(n)); }}>
            {t("drama.episodes", { n })}
          </Chip>
        ))}
        <Chip selected={custom} onClick={() => { setCustom(!custom); setPlanned(""); }}>{t("studio.drama.form.custom")}</Chip>
      </div>
      {custom ? <TextField label={t("studio.drama.form.plannedCustom")} inputMode="numeric" value={planned} onChange={setPlanned} /> : null}

      <strong>{t("studio.drama.cadence")}</strong>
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
          <strong>{t("studio.drama.form.status")}</strong>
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

/** "5 - 200 points" */
const range = (t: ReturnType<typeof useT>, b: { min: number; max: number }) => t("studio.drama.range", { min: b.min, max: b.max });

/**
 * Pricing and cadence of one series (boards DramaPricing, DramaPricingFree, DramaPricingLocked). Prices outside the
 * admin bounds are shown as errors here and refused by the server.
 */
export function SeriesSettingsForm({ series, creator, bounds, onSaved }: { series: StudioSeriesDetail; creator: boolean; bounds: DramaPriceBounds; onSaved: () => void }) {
  const t = useT();
  const p = series.pricing;
  const [mode, setMode] = useState(p.mode);
  const [freeEpisodes, setFreeEpisodes] = useState(String(p.mode === "per_episode" ? p.freeEpisodes : 0));
  const [perEpisode, setPerEpisode] = useState(p.mode === "per_episode" ? String(p.pricePerEpisode) : "");
  const [seriesPrice, setSeriesPrice] = useState(p.mode !== "free" && p.seriesPrice ? String(p.seriesPrice) : "");
  const [wholeToo, setWholeToo] = useState(p.mode === "per_episode" && p.seriesPrice !== undefined);
  const [tippers, setTippers] = useState(p.mode !== "free" && !!p.freeForTippers);
  const [cadence, setCadence] = useState(series.cadence);

  const inRange = (v: number | null, b: { min: number; max: number }) => v !== null && v >= b.min && v <= b.max;
  const free = count(freeEpisodes, 0);
  const each = count(perEpisode, 1);
  const whole = count(seriesPrice, 1);
  const freeOk = free !== null && (bounds.maxFreeEpisodes === null || free <= bounds.maxFreeEpisodes);
  const eachOk = inRange(each, bounds.episodePrice);
  const wholeOk = inRange(whole, bounds.seriesPrice);
  const pricing: DramaPricing | null =
    mode === "free"
      ? { mode }
      : mode === "per_episode"
        ? freeOk && eachOk && (!wholeToo || wholeOk) ? { mode, freeEpisodes: free!, pricePerEpisode: each!, ...(wholeToo ? { seriesPrice: whole! } : {}), freeForTippers: tippers } : null
        : wholeOk ? { mode, seriesPrice: whole!, freeForTippers: tippers } : null;
  const save = useMutation({
    mutationFn: () => api(`/drama/series/${series.id}/settings`, { method: "PATCH", body: { pricing, cadence } }),
    onSuccess: onSaved,
  });
  const fieldError = (ok: boolean, value: string, msg: string) => (value && !ok ? msg : undefined);
  const seriesField = (
    <TextField
      label={t("studio.drama.seriesPrice")}
      hint={range(t, bounds.seriesPrice)}
      error={fieldError(wholeOk, seriesPrice, t("studio.drama.outOfRange"))}
      inputMode="numeric"
      value={seriesPrice}
      onChange={setSeriesPrice}
    />
  );

  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="page-section"><strong>{t("studio.drama.pricing")}</strong></div>
      {MODES.map((m) => (
        <ChoiceRow key={m} label={t(`studio.drama.mode.${m}`)} hint={t(`studio.drama.mode.${m}.hint`)} selected={mode === m} disabled={m !== "free" && !creator} onSelect={() => setMode(m)} />
      ))}
      <div className="page-section stack">
        {!creator && mode === "free" ? (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            {t("studio.drama.lockedNote")} <Link to="/creator">{t("studio.drama.learnCreator")}</Link>
          </p>
        ) : null}
        {mode === "free" ? <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.freeNote")}</p> : null}
        {mode === "per_episode" ? (
          <>
            <TextField
              label={t("studio.drama.freeEpisodes")}
              hint={bounds.maxFreeEpisodes === null ? undefined : t("studio.drama.maxFree", { n: bounds.maxFreeEpisodes })}
              error={fieldError(freeOk, freeEpisodes, t("studio.drama.outOfRange"))}
              inputMode="numeric"
              value={freeEpisodes}
              onChange={setFreeEpisodes}
            />
            <TextField
              label={t("studio.drama.pricePerEpisode")}
              hint={range(t, bounds.episodePrice)}
              error={fieldError(eachOk, perEpisode, t("studio.drama.outOfRange"))}
              inputMode="numeric"
              value={perEpisode}
              onChange={setPerEpisode}
            />
            <div className="row">
              <span className="grow" style={{ display: "flex", flexDirection: "column" }}>
                {t("studio.drama.wholeToo")}
                <span className="muted" style={{ fontSize: 13 }}>{t("studio.drama.wholeTooHint")}</span>
              </span>
              <Switch label={t("studio.drama.wholeToo")} checked={wholeToo} onChange={setWholeToo} />
            </div>
            {wholeToo ? seriesField : null}
          </>
        ) : null}
        {mode === "series_only" ? seriesField : null}
        {mode === "free" ? null : (
          <>
            <div className="row">
              <span className="grow" style={{ display: "flex", flexDirection: "column" }}>
                {t("studio.drama.tippers")}
                <span className="muted" style={{ fontSize: 13 }}>{t("studio.drama.tippersHint")}</span>
              </span>
              <Switch label={t("studio.drama.tippers")} checked={tippers} onChange={setTippers} />
            </div>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("studio.drama.priceNote")}</p>
          </>
        )}
        <strong>{t("studio.drama.cadence")}</strong>
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          {CADENCES.map((c) => <Chip key={c} selected={cadence === c} onClick={() => setCadence(cadence === c ? null : c)}>{t(`drama.cadence.${c}`)}</Chip>)}
        </div>
        <SaveError error={save.error} />
        <Button type="submit" disabled={!pricing || save.isPending}>{t("common.save")}</Button>
      </div>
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
    <MenuRow
      onClick={e.status === "removed" ? undefined : onOpen}
      description={episodeState(t, e)}
      trailing={<Tag strong={e.status === "failed"}>{e.paid ? t("drama.paid") : t("drama.free")}</Tag>}
    >
      <span className="row" style={{ gap: 10 }}>
        <span className="muted" style={{ minWidth: 28, textAlign: "end" }}>{e.idx}</span>
        <span className="ellipsis">{e.title || t("drama.episode", { n: e.idx })}</span>
      </span>
    </MenuRow>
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
      ) : (
        <div className="stack" style={{ gap: 0, paddingBottom: 8 }}>
          {e.status === "ready" ? <MenuRow onClick={() => act.mutate({ action: "publish" })}>{t("studio.episode.publishNow")}</MenuRow> : null}
          {e.status === "ready" || e.status === "processing" ? (
            <MenuRow onClick={() => setView("schedule")}>{t(e.publishAt ? "studio.episode.reschedule" : "studio.episode.schedule")}</MenuRow>
          ) : null}
          {e.status === "published" ? <MenuRow description={e.paid ? t("studio.episode.unpublishHint") : undefined} onClick={() => act.mutate({ action: "unpublish" })}>{t("studio.episode.unpublish")}</MenuRow> : null}
          {e.status === "failed" ? <MenuRow description={t("studio.episode.retryHint")} onClick={() => act.mutate({ action: "retry" })}>{t("studio.episode.retry")}</MenuRow> : null}
          <MenuRow onClick={() => setView("rename")}>{t("studio.episode.rename")}</MenuRow>
          <MenuRow onClick={() => setView("remove")}>{t(neverWatched ? "studio.episode.discard" : "studio.episode.remove")}</MenuRow>
          <div style={{ padding: "0 16px" }}>{errorLine}</div>
        </div>
      )}
    </Sheet>
  );
}
