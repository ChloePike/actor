import type { CreatorStatus, PublicConfig, StudioCharacter, StudioEpisode, StudioEpisodes, StudioSeries, StudioSeriesDetail } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Dialog, IconButton, Menu, Skeleton } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { EPISODE_TABS, EpisodeActions, episodeTab, type EpisodeTab, SERIES_SETTINGS_FORM, SeriesForm, SeriesSettingsForm, StudioEpisodeRow, StudioSeriesRow } from "../components/DramaStudio.tsx";
import { PagedList } from "../components/PagedList.tsx";
import { SeriesAnalytics } from "../components/SeriesAnalytics.tsx";
import { pricingLine } from "../components/Series.tsx";
import { Empty, ListSkeleton, QueryView } from "../components/States.tsx";
import { SaveError, SettingRow } from "../components/Studio.tsx";
import { api } from "../lib/api.ts";
import { plannedTime } from "../lib/format.ts";
import { useApi } from "../lib/hooks.ts";
import { PageHeader } from "../layout/AppShell.tsx";

const FormSkeleton = () => (
  <div className="page-section stack">
    <Skeleton height={128} width={96} />
    <Skeleton width="60%" />
    <ListSkeleton rows={3} lines={2} avatar={18} />
  </div>
);

/** Combines two queries for QueryView */
function both<A, B>(a: { data?: A; isPending: boolean; error: unknown; refetch: () => unknown }, b: { data?: B; isPending: boolean; error: unknown; refetch: () => unknown }) {
  return {
    data: a.data !== undefined && b.data !== undefined ? ([a.data, b.data] as const) : undefined,
    isPending: a.isPending || b.isPending,
    error: a.error ?? b.error,
    refetch: () => Promise.all([a.refetch(), b.refetch()]),
  };
}

/** /studio/drama: the series the account owns (boards DramaManage, DramaManageEmpty). */
export function StudioDramaList() {
  const t = useT();
  const navigate = useNavigate();
  return (
    <>
      <PageHeader back title={t("studio.drama.title")} trailing={<Button size="sm" onClick={() => navigate("/studio/drama/new")}>{t("studio.drama.newShort")}</Button>} />
      <PagedList<StudioSeries>
        queryKey={["drama", "mine"]}
        path="/drama/mine"
        skeleton={<ListSkeleton rows={3} lines={3} avatar={54} />}
        empty={<Empty icon="shorts" title="studio.drama.empty.title" text="studio.drama.empty.text" />}
      >
        {(s) => <StudioSeriesRow key={s.id} item={s} />}
      </PagedList>
    </>
  );
}

/** /studio/drama/new (board DramaCreate). A series needs a Character to star in it. */
export function StudioSeriesNew() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useApi<{ items: StudioCharacter[] }>(["studio", "characters"], "/me/characters");
  return (
    <>
      <PageHeader back title={t("studio.drama.new")} />
      <QueryView
        query={q}
        skeleton={<FormSkeleton />}
        empty={(d) => (d.items.length ? null : <Empty icon="character" title="studio.drama.noCharacters.title" text="studio.drama.noCharacters.text"><Button onClick={() => navigate("/studio/new")}>{t("studio.drama.noCharacters.action")}</Button></Empty>)}
      >
        {(d) => (
          <SeriesForm
            characters={d.items}
            onSaved={(id) => {
              void qc.invalidateQueries({ queryKey: ["drama", "mine"] });
              navigate(`/studio/drama/${id}`, { replace: true });
            }}
          />
        )}
      </QueryView>
    </>
  );
}

/** /studio/drama/:id/edit: title, cover, synopsis, cast, genre, plan, cadence, NSFW, status. */
export function StudioSeriesEdit() {
  const t = useT();
  const id = useParams().id!;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const s = useApi<StudioSeriesDetail>(["studio", "series", id], `/drama/studio/series/${id}`);
  const c = useApi<{ items: StudioCharacter[] }>(["studio", "characters"], "/me/characters");
  return (
    <>
      <PageHeader back title={t("studio.drama.edit")} />
      <QueryView query={both(s, c)} skeleton={<FormSkeleton />}>
        {([series, chars]) => (
          <SeriesForm
            initial={series}
            characters={chars.items}
            onSaved={() => {
              void qc.invalidateQueries({ queryKey: ["studio", "series", id] });
              void qc.invalidateQueries({ queryKey: ["series", id] });
              void qc.invalidateQueries({ queryKey: ["drama", "mine"] });
              navigate(-1);
            }}
          />
        )}
      </QueryView>
    </>
  );
}

/** /studio/drama/:id/pricing: pricing within the admin bounds, and the update schedule. */
export function StudioSeriesSettings() {
  const t = useT();
  const id = useParams().id!;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const s = useApi<StudioSeriesDetail>(["studio", "series", id], `/drama/studio/series/${id}`);
  const creator = useApi<{ status: CreatorStatus }>(["creator"], "/me/creator");
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const q = both(both(s, creator), cfg);
  return (
    <>
      <PageHeader back title={t("studio.drama.settings")} trailing={q.data ? <Button size="sm" type="submit" form={SERIES_SETTINGS_FORM}>{t("common.save")}</Button> : null} />
      <QueryView query={q} skeleton={<div className="page-section stack"><Skeleton width="40%" /><ListSkeleton rows={3} lines={2} avatar={18} /></div>}>
        {([[series, cr], config]) => (
          <SeriesSettingsForm
            series={series}
            creator={cr.status === "approved"}
            bounds={config.dramaPriceBounds}
            onSaved={() => {
              void qc.invalidateQueries({ queryKey: ["studio", "series", id] });
              void qc.invalidateQueries({ queryKey: ["series", id] });
              void qc.invalidateQueries({ queryKey: ["drama", "mine"] });
              navigate(-1);
            }}
          />
        )}
      </QueryView>
    </>
  );
}

/** "Up to 18 / 24" or "3 episodes", the studio header subtitle */
function progressOf(t: ReturnType<typeof useT>, s: StudioSeriesDetail): string {
  return s.plannedEpisodes ? t("studio.drama.progress", { n: s.episodes, total: s.plannedEpisodes }) : t("drama.episodes", { n: s.episodes });
}

/**
 * /studio/drama/:id: the episodes the connected studio delivered (board DramaEpisodes), the series' settings behind
 * the gear. Episodes are made elsewhere; here the owner schedules, publishes, unpublishes and takes them down.
 */
export function StudioSeriesHome() {
  const t = useT();
  const id = useParams().id!;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const s = useApi<StudioSeriesDetail>(["studio", "series", id], `/drama/studio/series/${id}`);
  const eps = useApi<StudioEpisodes>(["studio", "episodes", id], `/drama/studio/series/${id}/episodes`);
  const [tab, setTab] = useState<EpisodeTab>("all");
  const [open, setOpen] = useState<StudioEpisode | null>(null);
  const [menu, setMenu] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const takeDown = useMutation({
    mutationFn: () => api(`/drama/series/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["drama", "mine"] });
      navigate("/studio/drama", { replace: true });
    },
  });
  const refresh = () => {
    setOpen(null);
    void qc.invalidateQueries({ queryKey: ["studio", "episodes", id] });
    void qc.invalidateQueries({ queryKey: ["studio", "series", id] });
    void qc.invalidateQueries({ queryKey: ["series", id] });
    void qc.invalidateQueries({ queryKey: ["drama", "mine"] });
  };
  const series = s.data;
  const go = (to: string) => {
    setMenu(false);
    navigate(to);
  };
  return (
    <>
      <PageHeader
        back
        title={series?.title ?? t("studio.drama.title")}
        subtitle={series ? progressOf(t, series) : undefined}
        trailing={series ? <IconButton variant="plain" icon="settings" label={t("studio.drama.menu")} aria-haspopup="menu" onClick={() => setMenu(true)} /> : null}
      />
      <QueryView query={both(s, eps)} skeleton={<ListSkeleton rows={5} lines={2} avatar={44} />}>
        {([series, list]) => {
          const shown = list.items.filter((e) => tab === "all" || episodeTab(e) === tab);
          const next = list.items.filter((e) => e.status === "ready" && e.publishAt && e.publishAt > Date.now()).sort((a, b) => a.publishAt! - b.publishAt!)[0];
          return (
            <>
              <div className="drama-chips studio-ep-tabs" role="group" aria-label={t("studio.episode.heading")}>
                {EPISODE_TABS.map((k) => <Chip key={k} selected={tab === k} onClick={() => setTab(k)}>{t(`studio.episode.tab.${k}`)}</Chip>)}
              </div>
              <div className="stats-label studio-ep-meta">
                {[
                  next ? t("studio.drama.nextAt", { time: plannedTime(next.publishAt!) }) : null,
                  pricingLine(t, series.pricing),
                  series.pricing.mode !== "free" ? t("studio.drama.seriesUnlocks", { n: list.seriesUnlocks }) : null,
                ].filter(Boolean).join(" · ")}
              </div>
              {shown.length ? (
                shown.map((e) => <StudioEpisodeRow key={e.id} e={e} onOpen={() => setOpen(e)} />)
              ) : (
                <Empty icon="video" title={list.items.length ? "studio.episode.emptyTab" : "studio.episode.empty.title"} text={list.items.length ? undefined : "studio.episode.empty.text"} />
              )}
              {open ? <EpisodeActions key={open.id} e={open} onClose={() => setOpen(null)} onDone={refresh} /> : null}
              {menu ? (
                <Menu label={t("studio.drama.menu")} title={t("studio.drama.menu")} onClose={() => setMenu(false)}>
                  <SettingRow icon="edit" label={t("studio.drama.edit")} onClick={() => go(`/studio/drama/${id}/edit`)} />
                  <SettingRow icon="points" label={t("studio.drama.settings")} onClick={() => go(`/studio/drama/${id}/pricing`)} />
                  {series.status === "draft" ? null : <SettingRow icon="trend" label={t("studio.analytics.heading")} onClick={() => go(`/studio/drama/${id}/stats`)} />}
                  {series.status === "draft" ? null : <SettingRow icon="play" label={t("studio.drama.viewPage")} onClick={() => go(`/s/${id}`)} />}
                  <SettingRow icon="delete" label={t("studio.drama.takeDown")} onClick={() => { setMenu(false); takeDown.reset(); setConfirm(true); }} />
                </Menu>
              ) : null}
              {confirm ? (
                <Dialog title={t("studio.drama.takeDownTitle", { title: series.title })} text={t("studio.drama.takeDownText")} onClose={() => setConfirm(false)}>
                  <SaveError error={takeDown.error} />
                  <Button disabled={takeDown.isPending} onClick={() => takeDown.mutate()}>{t("studio.drama.takeDown")}</Button>
                  <Button variant="secondary" onClick={() => setConfirm(false)}>{t("common.cancel")}</Button>
                </Dialog>
              ) : null}
            </>
          );
        }}
      </QueryView>
    </>
  );
}

/** /studio/drama/:id/stats (board DramaStats) */
export function StudioSeriesStats() {
  const t = useT();
  const id = useParams().id!;
  const s = useApi<StudioSeriesDetail>(["studio", "series", id], `/drama/studio/series/${id}`);
  return (
    <>
      <PageHeader back title={s.data?.title ?? t("studio.drama.title")} subtitle={t("studio.analytics.heading")} />
      <QueryView query={s} skeleton={<div className="stat-grid" aria-busy>{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} height={78} />)}</div>}>
        {(series) => <SeriesAnalytics id={id} freeEpisodes={series.pricing.mode === "per_episode" ? series.pricing.freeEpisodes : null} />}
      </QueryView>
    </>
  );
}
