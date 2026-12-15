import type { DramaCadence, DramaPricing, SeriesDetail, StudioSeries } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Icon, Switch, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api, ApiError } from "../lib/api.ts";
import { pricingLine } from "./Series.tsx";
import { ChoiceRow } from "./Studio.tsx";

const CADENCES: DramaCadence[] = ["daily", "twice_weekly", "weekly", "irregular"];
const MODES: Array<DramaPricing["mode"]> = ["free", "per_episode", "series_only"];

/** Studio "My dramas" row; a taken-down series can no longer be edited, so it is not a link. */
export function StudioSeriesRow({ item }: { item: StudioSeries }) {
  const t = useT();
  const body = (
    <>
      <div className="series-card__cover" style={{ width: 54, flex: "none", backgroundImage: item.cover ? `url("${item.cover}")` : undefined }} />
      <span className="grow" style={{ display: "flex", flexDirection: "column", minWidth: 0 }}>
        <span className="ellipsis">{item.title}</span>
        <span className="muted ellipsis" style={{ fontSize: 14 }}>
          {[t(`drama.status.${item.status}`), t("studio.drama.lead", { name: item.lead.displayName }), t("drama.episodes", { n: item.episodes })].join(" · ")}
        </span>
        <span className="muted ellipsis" style={{ fontSize: 13 }}>
          {[pricingLine(t, item.pricing), item.cadence ? t(`drama.cadence.${item.cadence}`) : null].filter(Boolean).join(" · ")}
        </span>
      </span>
      {item.status === "removed" ? null : <Icon name="settings" size={20} />}
    </>
  );
  return item.status === "removed" ? <div className="list-row">{body}</div> : <Link to={`/studio/drama/${item.id}`} className="list-row">{body}</Link>;
}

const count = (v: string, min: number) => (/^\d{1,6}$/.test(v) && Number(v) >= min ? Number(v) : null);

/** Pricing and cadence of one series (boards DramaPricing, DramaPricingFree, DramaPricingLocked). */
export function SeriesSettingsForm({ series, creator, onSaved }: { series: SeriesDetail; creator: boolean; onSaved: () => void }) {
  const t = useT();
  const p = series.pricing;
  const [mode, setMode] = useState(p.mode);
  const [freeEpisodes, setFreeEpisodes] = useState(String(p.mode === "per_episode" ? p.freeEpisodes : 0));
  const [perEpisode, setPerEpisode] = useState(p.mode === "per_episode" ? String(p.pricePerEpisode) : "");
  const [seriesPrice, setSeriesPrice] = useState(p.mode === "series_only" ? String(p.seriesPrice) : "");
  const [tippers, setTippers] = useState(p.mode !== "free" && !!p.freeForTippers);
  const [cadence, setCadence] = useState(series.cadence);

  const pricing: DramaPricing | null =
    mode === "free"
      ? { mode }
      : mode === "per_episode"
        ? count(freeEpisodes, 0) !== null && count(perEpisode, 1) !== null ? { mode, freeEpisodes: count(freeEpisodes, 0)!, pricePerEpisode: count(perEpisode, 1)!, freeForTippers: tippers } : null
        : count(seriesPrice, 1) !== null ? { mode, seriesPrice: count(seriesPrice, 1)!, freeForTippers: tippers } : null;
  const save = useMutation({
    mutationFn: () => api(`/drama/series/${series.id}/settings`, { method: "PATCH", body: { pricing, cadence } }),
    onSuccess: onSaved,
  });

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
            <TextField label={t("studio.drama.freeEpisodes")} inputMode="numeric" value={freeEpisodes} onChange={setFreeEpisodes} />
            <TextField label={t("studio.drama.pricePerEpisode")} inputMode="numeric" value={perEpisode} onChange={setPerEpisode} />
          </>
        ) : null}
        {mode === "series_only" ? <TextField label={t("studio.drama.seriesPrice")} inputMode="numeric" value={seriesPrice} onChange={setSeriesPrice} /> : null}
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
        {save.error instanceof ApiError ? <div role="alert" style={{ color: "var(--unread)" }}>{t(save.error.messageKey)}</div> : null}
        <Button type="submit" disabled={!pricing || save.isPending}>{t("common.save")}</Button>
      </div>
    </form>
  );
}
