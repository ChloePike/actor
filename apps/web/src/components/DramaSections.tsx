import { DRAMA_GENRES, type DramaGenre, type DramaShelfSections, type Page, type SeriesCard as SeriesCardData, type SeriesView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Chip, Icon, IconButton } from "@app/ui";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useApi, usePaged } from "../lib/hooks.ts";
import { SeriesCard, SeriesGrid, SeriesGridSkeleton, SeriesListRow, starringLine } from "./Series.tsx";
import { Empty, ErrorView, ListSkeleton } from "./States.tsx";

function SectionHead({ title, link }: { title: string; link?: { to: string; label: string } }) {
  return (
    <div className="drama-head">
      <h2 className="drama-head__title">{title}</h2>
      {link ? <Link to={link.to} className="drama-head__link">{link.label}</Link> : null}
    </div>
  );
}

function Row({ title, items }: { title: string; items: SeriesCardData[] }) {
  if (!items.length) return null;
  return (
    <section>
      <SectionHead title={title} />
      <div className="drama-row__items">
        {items.map((s) => <div key={s.id} className="drama-row__item"><SeriesCard series={s} /></div>)}
      </div>
    </section>
  );
}

/** Boards DramaFeed / DramaShelf / DramaFollowing: centered text tabs with search on the right */
export function DramaTabs({ active, onChange }: { active: number; onChange: (i: number) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const items = [t("drama.tabs.feed"), t("drama.tabs.following"), t("drama.tabs.shelf")];
  return (
    <div className="drama-tabs">
      <div role="tablist" aria-label={t("nav.drama")} className="drama-tabs__list">
        {items.map((label, i) => (
          <button key={label} type="button" role="tab" aria-selected={i === active} className="drama-tabs__tab" onClick={() => onChange(i)}>{label}</button>
        ))}
      </div>
      {/* Phones have no side nav: Shorts open from here */}
      <IconButton variant="plain" icon="video" label={t("nav.shorts")} className="drama-tabs__shorts" onClick={() => navigate("/shorts")} />
      <IconButton variant="plain" icon="search" label={t("explore.search")} className="drama-tabs__search" onClick={() => navigate("/explore")} />
    </div>
  );
}

/** Board DramaShelf: the first staff pick as a wide cover with its play button */
function Hero({ series }: { series: SeriesCardData }) {
  const t = useT();
  return (
    <Link to={`/s/${series.id}`} className="drama-hero" style={{ backgroundImage: series.cover ? `url("${series.cover}")` : undefined }}>
      <span className="drama-hero__shade">
        <span className="grow">
          <span className="drama-hero__title" dir="auto">{series.title}</span>
          <span className="drama-hero__meta">{[starringLine(t, series), t("drama.upTo", { n: series.episodes })].join(" · ")}</span>
        </span>
        <span className="drama-hero__play"><Icon name="play" size={16} />{t("drama.watchEpisode", { n: 1 })}</span>
      </span>
    </Link>
  );
}

const CHART_TOP = 3;

/** Board DramaShelf "this week": the top of the weekly chart, linking to the full one */
function WeeklyTop() {
  const t = useT();
  const q = useApi<Page<SeriesView>>(["drama", "chart", "top"], `/drama/chart?limit=${CHART_TOP}`);
  if (!q.data?.items.length) return null;
  return (
    <section>
      <SectionHead title={t("drama.sections.weekly")} link={{ to: "/drama/chart", label: t("drama.sections.fullChart") }} />
      {q.data.items.map((s, i) => <SeriesListRow key={s.id} series={s} rank={i + 1} />)}
    </section>
  );
}

/**
 * Theater rows above the full ranking: featured (staff picks), continue watching, the weekly chart, new releases and
 * the curated categories. Empty sections are left out; while loading or on error the ranking below still shows.
 */
function DramaSections() {
  const t = useT();
  const locale = useLocale();
  const q = useApi<DramaShelfSections>(["drama", "sections", locale], `/drama/sections?locale=${locale}`);
  const d = q.data;
  return (
    <>
      {d?.featured[0] ? <Hero series={d.featured[0]} /> : null}
      {d ? <Row title={t("drama.sections.featured")} items={d.featured.slice(1)} /> : null}
      {d?.continueWatching.length ? (
        <section>
          <SectionHead title={t("drama.sections.continue")} />
          <div className="drama-row__items">
            {d.continueWatching.map(({ series, watched, episode }) => (
              <Link key={series.id} to={`/s/${series.id}/e/${episode}`} className="drama-row__item series-tile">
                <span className="series-card__cover" role="img" aria-label={series.title} style={{ backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} />
                <span className="series-tile__title" dir="auto">{series.title}</span>
                <span className="series-tile__meta">
                  {series.status === "completed" && watched >= series.episodes ? t("drama.sections.finished") : t("drama.sections.watched", { n: watched })}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      <WeeklyTop />
      {d?.newReleases.length ? (
        <section>
          <SectionHead title={t("drama.sections.new")} />
          <div className="series-grid">{d.newReleases.map((s) => <SeriesCard key={s.id} series={s} />)}</div>
        </section>
      ) : null}
      {d?.categories.map((c) => <Row key={c.key} title={c.name} items={c.items} />)}
    </>
  );
}

/** Every visible series by rank, all or one genre, as a paged grid */
function ShelfGrid({ genre, title }: { genre: DramaGenre | null; title?: string }) {
  const q = usePaged<SeriesView>(["drama", "shelf", genre], genre ? `/drama/shelf?genre=${genre}` : "/drama/shelf");
  return (
    <section>
      {title && q.items.length ? <SectionHead title={title} /> : null}
      {q.isPending ? (
        <SeriesGridSkeleton />
      ) : q.error ? (
        <ErrorView error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.items.length ? (
        <Empty icon="shorts" title={genre ? "drama.empty.genre" : "drama.empty.shelf"} />
      ) : (
        <>
          <SeriesGrid items={q.items} />
          <div ref={q.sentinel} />
          {q.isFetchingNextPage ? <SeriesGridSkeleton /> : null}
        </>
      )}
    </section>
  );
}

/** Board DramaShelf: genre chips over the theater sections, or one genre's series */
export function DramaShelf() {
  const t = useT();
  const [genre, setGenre] = useState<DramaGenre | null>(null);
  return (
    <>
      <div className="drama-chips" role="group" aria-label={t("studio.drama.form.genre")}>
        <Chip selected={genre === null} onClick={() => setGenre(null)}>{t("drama.genres.all")}</Chip>
        {DRAMA_GENRES.map((g) => <Chip key={g} selected={genre === g} onClick={() => setGenre(g)}>{t(`drama.genre.${g}`)}</Chip>)}
      </div>
      {genre ? (
        <ShelfGrid key={genre} genre={genre} />
      ) : (
        <>
          <DramaSections />
          <ShelfGrid genre={null} title={t("drama.sections.ranking")} />
        </>
      )}
    </>
  );
}

/** /drama/chart: the whole weekly chart */
export function WeeklyChart() {
  const q = usePaged<SeriesView>(["drama", "chart"], "/drama/chart");
  if (q.isPending) return <ListSkeleton rows={6} lines={3} avatar={54} />;
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.items.length) return <Empty icon="shorts" title="drama.chart.empty" />;
  return (
    <>
      {q.items.map((s, i) => <SeriesListRow key={s.id} series={s} rank={i + 1} />)}
      <div ref={q.sentinel} />
      {q.isFetchingNextPage ? <ListSkeleton rows={2} lines={3} avatar={54} /> : null}
    </>
  );
}
