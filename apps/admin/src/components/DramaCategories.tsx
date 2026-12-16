import type { DramaCategory, SeriesCard } from "@app/contracts";
import { LOCALES, type Locale } from "@app/i18n";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";
import { Empty, ErrorLine, QueryView, TableSkeleton } from "./States.tsx";
import { Button, IconButton, RowActions, Table, TextField } from "../ui/index.ts";

const LOCALE_KEYS = Object.keys(LOCALES) as Locale[];
const KEY_RE = /^[a-z0-9_]{1,32}$/;

/** Drama shelf categories: defined in config `drama.categories`, series assigned one by one. */
export function DramaCategories() {
  const t = useT();
  const locale = useLocale();
  const q = useConfigValues<{ "drama.categories": DramaCategory[] }>(["drama.categories"]);
  const save = useSaveConfig();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ key: string; names: Record<string, string> }>({ key: "", names: {} });

  return (
    <QueryView query={q} skeleton={<TableSkeleton />}>
      {(v) => {
        const cats = v["drama.categories"];
        const valid = KEY_RE.test(draft.key) && !cats.some((c) => c.key === draft.key) && LOCALE_KEYS.every((l) => draft.names[l]?.trim());
        const put = (next: DramaCategory[]) => save.mutate({ key: "drama.categories", value: next });
        const current = cats.find((c) => c.key === selected) ?? null;
        return (
          <>
            <p className="muted adm-section" style={{ paddingBottom: 0 }}>{t("admin.cat.hint")}</p>
            <div className="adm-section adm-inline">
              <TextField label={t("admin.cat.key")} hint={t("admin.cat.keyHint")} value={draft.key} onChange={(key) => setDraft({ ...draft, key: key.toLowerCase() })} />
              {LOCALE_KEYS.map((l) => (
                <TextField key={l} label={t("admin.cat.name", { locale: LOCALES[l].name })} value={draft.names[l] ?? ""} onChange={(n) => setDraft({ ...draft, names: { ...draft.names, [l]: n } })} />
              ))}
              <Button icon="add" disabled={!valid} loading={save.isPending} onClick={() => { put([...cats, { key: draft.key, names: Object.fromEntries(LOCALE_KEYS.map((l) => [l, draft.names[l]!.trim()])) }]); setDraft({ key: "", names: {} }); }}>{t("admin.cat.add")}</Button>
            </div>
            <ErrorLine error={save.error} />
            {cats.length ? (
              <div className="adm-table-pad">
                <Table
                  rows={cats}
                  rowKey={(c) => c.key}
                  onRowClick={(c) => setSelected(c.key)}
                  selected={selected}
                  columns={[
                    { key: "key", header: t("admin.cat.key"), render: (c) => <span className="adm-mono">{c.key}</span> },
                    { key: "name", header: t("admin.cat.names"), render: (c) => c.names[locale] ?? Object.values(c.names)[0] ?? "" },
                    {
                      key: "actions",
                      header: t("admin.col.actions"),
                      align: "end",
                      render: (c) => (
                        <RowActions>
                          <IconButton icon="view" size="sm" label={t("admin.cat.series")} onClick={() => setSelected(c.key)} />
                          <IconButton icon="remove" size="sm" variant="danger" label={t("admin.cat.delete")} disabled={save.isPending} onClick={() => put(cats.filter((x) => x.key !== c.key))} />
                        </RowActions>
                      ),
                    },
                  ]}
                />
              </div>
            ) : <Empty icon="drama" title="admin.cat.empty" />}
            {current ? <CategorySeries category={current} all={cats} /> : null}
          </>
        );
      }}
    </QueryView>
  );
}

function CategorySeries({ category, all }: { category: DramaCategory; all: DramaCategory[] }) {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const [id, setId] = useState("");
  const q = useQuery({ queryKey: ["drama-category", category.key], queryFn: () => adminApi<{ items: SeriesCard[] }>(`/drama/categories/${category.key}`) });
  const known = new Set(all.map((c) => c.key));
  // A series' categories are replaced as a whole, so read them first.
  const change = useMutation({
    mutationFn: async ({ series, on }: { series: string; on: boolean }) => {
      const { categories } = await adminApi<{ categories: string[] }>(`/series/${encodeURIComponent(series)}/categories`);
      const next = categories.filter((k) => known.has(k) && k !== category.key);
      await adminApi(`/series/${encodeURIComponent(series)}/categories`, { method: "PUT", body: { categories: on ? [...next, category.key] : next } });
    },
    onSuccess: () => { setId(""); void qc.invalidateQueries({ queryKey: ["drama-category", category.key] }); },
  });
  return (
    <section className="adm-section">
      <h2>{t("admin.cat.seriesIn", { name: category.names[locale] ?? category.key })}</h2>
      <div className="adm-inline" style={{ marginBottom: 12 }}>
        <TextField label={t("admin.charts.seriesId")} value={id} onChange={setId} />
        <Button icon="add" disabled={!id.trim()} loading={change.isPending} onClick={() => change.mutate({ series: id.trim(), on: true })}>{t("admin.cat.assign")}</Button>
      </div>
      <ErrorLine error={change.error} />
      <QueryView query={q} skeleton={<TableSkeleton rows={3} />} isEmpty={(d) => !d.items.length} empty={<Empty icon="drama" title="admin.cat.noSeries" />}>
        {(d) => (
          <Table
            rows={d.items}
            rowKey={(s) => s.id}
            columns={[
              { key: "title", header: t("admin.col.series"), render: (s) => s.title },
              { key: "lead", header: t("admin.col.lead"), render: (s) => `@${s.lead.username}` },
              { key: "episodes", header: t("admin.col.episodes"), align: "end", render: (s) => s.episodes },
              { key: "actions", header: t("admin.col.actions"), align: "end", render: (s) => <RowActions><IconButton icon="remove" size="sm" variant="danger" label={t("admin.cat.unassign")} onClick={() => change.mutate({ series: s.id, on: false })} /></RowActions> },
            ]}
          />
        )}
      </QueryView>
    </section>
  );
}
