import type { DramaPricing, FollowedSeriesView, SeriesCard as SeriesCardData, SeriesView } from "@app/contracts";
import type { Translate } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Skeleton } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { api } from "../lib/api.ts";
import { useSession } from "../lib/session.tsx";
import { compactNumber, queueDay, relativeTime } from "../lib/format.ts";

/** "24 episodes · up to 18 · 1.3M plays": planned length, progress or completion, plays (boards DramaShelf, DramaSearch) */
export function seriesFacts(t: Translate, s: SeriesCardData, opts: { views?: boolean } = {}): string {
  const parts =
    s.status === "completed"
      ? [t("drama.episodes", { n: s.episodes }), t("drama.status.completed")]
      : [s.plannedEpisodes ? t("drama.episodes", { n: s.plannedEpisodes }) : null, t("drama.upTo", { n: s.episodes })];
  if (opts.views !== false && s.views > 0) parts.push(t("drama.plays", { n: compactNumber(s.views) }));
  return parts.filter(Boolean).join(" · ");
}

/** "Mira Vale stars · Suspense" */
export function starringLine(t: Translate, s: SeriesCardData): string {
  return [t("drama.starring", { name: s.lead.displayName }), s.genre ? t(`drama.genre.${s.genre}`) : null].filter(Boolean).join(" · ");
}

/** Grid tile (boards DramaShelf "new releases", DramaFollowing): 3:4 cover, title, one line of facts */
export function SeriesCard({ series }: { series: SeriesCardData }) {
  const t = useT();
  return (
    <Link to={`/s/${series.id}`} className="series-tile">
      <span className="series-card__cover" role="img" aria-label={series.title} style={{ backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} />
      <span className="series-tile__title" dir="auto">{series.title}</span>
      <span className="series-tile__meta">{seriesFacts(t, series, { views: false })}</span>
    </Link>
  );
}

export function SeriesGrid({ items }: { items: SeriesCardData[] }) {
  return (
    <div className="series-grid">
      {items.map((s) => (
        <SeriesCard key={s.id} series={s} />
      ))}
    </div>
  );
}

export function SeriesGridSkeleton() {
  return (
    <div className="series-grid" aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="stack" style={{ gap: 6 }}>
          <div className="series-card__cover" />
          <Skeleton width="80%" />
        </div>
      ))}
    </div>
  );
}

/**
 * One series as a list row with its follow button (boards DramaShelf weekly chart, DramaSearch): optional rank,
 * 54px cover, title, lead and genre, facts. Signed-out viewers get no button.
 */
export function SeriesListRow({ series, rank, facts, note }: { series: SeriesView; rank?: number; facts?: string; note?: string }) {
  const t = useT();
  const { signedIn } = useSession();
  const [following, setFollowing] = useState(series.following);
  const follow = useMutation({
    mutationFn: (on: boolean) => api(`/drama/series/${series.id}/follow`, { method: on ? "PUT" : "DELETE" }),
    onMutate: setFollowing,
    onError: (_e, on) => setFollowing(!on),
  });
  return (
    <div className="series-row">
      <Link to={`/s/${series.id}`} className="series-row__link">
        {rank !== undefined ? <span className="series-row__rank">{rank}</span> : null}
        <span className="series-card__cover series-row__cover" role="img" aria-label={series.title} style={{ backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} />
        <span className="series-row__body">
          <span className="series-row__title" dir="auto">{series.title}</span>
          <span className="series-row__lead">{starringLine(t, series)}</span>
          <span className="series-row__facts">{facts ?? seriesFacts(t, series)}</span>
          {note ? <span className="series-row__facts">{note}</span> : null}
        </span>
      </Link>
      {signedIn ? (
        <Button size="sm" variant={following ? "secondary" : "primary"} disabled={follow.isPending} onClick={() => follow.mutate(!following)}>
          {t(following ? "drama.unfollow" : "drama.follow")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Drama > Following (board DramaFollowing): followed series in two groups, those with episodes the viewer has not
 * watched and those caught up with; each row says how far the series and the viewer are, and when it updates next.
 */
export function FollowingList({ items }: { items: FollowedSeriesView[] }) {
  const t = useT();
  const behind = (s: FollowedSeriesView) => s.episodes > (s.watched ?? 0);
  const row = (s: FollowedSeriesView) => {
    const progress =
      s.status === "completed" && !behind(s)
        ? `${t("drama.status.completed")} · ${t("drama.episodes", { n: s.episodes })}`
        : [t("drama.following.upTo", { n: s.episodes }), s.watched ? t("drama.following.watched", { n: s.watched }) : t("drama.following.notStarted")].join(" · ");
    const note =
      s.status === "completed" ? (behind(s) ? t("drama.status.completed") : t("drama.following.finished"))
      : s.nextAt ? t("drama.following.next", { time: queueDay(Date.parse(s.nextAt), t).join(" ") })
      : s.lastEpisodeAt ? t("drama.following.updated", { time: relativeTime(s.lastEpisodeAt) })
      : undefined;
    return <SeriesListRow key={s.id} series={s} facts={progress} note={note} />;
  };
  const fresh = items.filter(behind);
  const done = items.filter((s) => !behind(s));
  return (
    <>
      {fresh.length ? <div className="section-head"><h2>{t("drama.following.updates")}</h2></div> : null}
      {fresh.map(row)}
      {done.length ? <div className="section-head"><h2>{t("drama.following.caughtUp")}</h2></div> : null}
      {done.map(row)}
    </>
  );
}

/** One line describing a series' pricing (series page, studio list) */
export function pricingLine(t: Translate, p: DramaPricing): string {
  if (p.mode === "free") return t("drama.pricing.free");
  if (p.mode === "series_only") return t("drama.pricing.seriesOnly", { price: p.seriesPrice });
  const each = t("drama.pricing.perEpisode", { n: p.freeEpisodes, price: p.pricePerEpisode });
  return p.seriesPrice === undefined ? each : `${each} · ${t("drama.pricing.wholeSeries", { price: p.seriesPrice })}`;
}
