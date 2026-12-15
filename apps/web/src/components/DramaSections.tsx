import type { DramaShelfSections, SeriesCard as SeriesCardData } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Icon, IconButton } from "@app/ui";
import { Link, useNavigate } from "react-router";
import { useApi } from "../lib/hooks.ts";
import { SeriesCard } from "./Series.tsx";

function Row({ title, items }: { title: string; items: SeriesCardData[] }) {
  if (!items.length) return null;
  return (
    <section className="drama-row">
      <h2 className="drama-row__title">{title}</h2>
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
          <span className="drama-hero__title">{series.title}</span>
          <span className="drama-hero__meta">{t("drama.starring", { name: series.lead.displayName })} · {t("drama.episodes", { n: series.episodes })}</span>
        </span>
        <span className="drama-hero__play"><Icon name="play" size={16} />{t("drama.watchEpisode", { n: 1 })}</span>
      </span>
    </Link>
  );
}

/**
 * Theater tab sections above the full ranking: featured (staff picks), continue watching, new releases and the
 * curated categories. Empty sections are left out; while loading or on error the ranking below still shows.
 */
export function DramaSections() {
  const t = useT();
  const locale = useLocale();
  const q = useApi<DramaShelfSections>(["drama", "sections", locale], `/drama/sections?locale=${locale}`);
  if (!q.data) return null;
  const d = q.data;
  return (
    <>
      {d.featured[0] ? <Hero series={d.featured[0]} /> : null}
      <Row title={t("drama.sections.featured")} items={d.featured.slice(1)} />
      {d.continueWatching.length ? (
        <section className="drama-row">
          <h2 className="drama-row__title">{t("drama.sections.continue")}</h2>
          <div className="drama-row__items">
            {d.continueWatching.map(({ series, episode }) => (
              <Link key={series.id} to={`/s/${series.id}/e/${episode}`} className="drama-row__item">
                <div className="series-card__cover" style={{ backgroundImage: series.cover ? `url("${series.cover}")` : undefined }} />
                <div className="series-card__title">{series.title}</div>
                <div className="muted" style={{ fontSize: 13 }}>{t("drama.sections.resume", { n: episode })}</div>
              </Link>
            ))}
          </div>
        </section>
      ) : null}
      <Row title={t("drama.sections.new")} items={d.newReleases} />
      {d.categories.map((c) => <Row key={c.key} title={c.name} items={c.items} />)}
      {d.featured.length || d.continueWatching.length || d.newReleases.length || d.categories.length ? <h2 className="drama-row__title" style={{ padding: "20px 16px 0" }}>{t("drama.sections.ranking")}</h2> : null}
    </>
  );
}
