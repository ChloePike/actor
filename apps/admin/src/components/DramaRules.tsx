import type { DramaPriceBounds } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { DataTable, TextField } from "@app/ui";
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { adminApi } from "../lib/api.ts";
import { useConfigValues } from "../lib/config.ts";
import { diffValues } from "./ChangeConfirm.tsx";
import { usePageEdit } from "./PageSave.tsx";
import { QueryView, TableSkeleton } from "./States.tsx";

const int = (s: string) => (/^\d{1,6}$/.test(s) ? Number(s) : NaN);

/**
 * Drama price bounds, shown under the series list as the board AdminDrama's "Drama rules" table. Stored as the config
 * key drama.pricing_bounds; they apply to pricing saved from then on, existing series keep theirs.
 */
export function DramaRules() {
  const t = useT();
  const q = useQuery({ queryKey: ["series", "rules"], queryFn: () => adminApi<DramaPriceBounds>("/series/rules") });
  return (
    <section className="adm-section">
      <h2>{t("admin.drama.rules")}</h2>
      <QueryView query={q} skeleton={<TableSkeleton rows={3} cols={3} />}>
        {(b) => <RulesForm key={JSON.stringify(b)} bounds={b} />}
      </QueryView>
    </section>
  );
}

function RulesForm({ bounds }: { bounds: DramaPriceBounds }) {
  const t = useT();
  const cuts = useConfigValues<{ "commerce.cuts": Record<string, number> }>(["commerce.cuts"]);
  const [epMin, setEpMin] = useState(String(bounds.episodePrice.min));
  const [epMax, setEpMax] = useState(String(bounds.episodePrice.max));
  const [seMin, setSeMin] = useState(String(bounds.seriesPrice.min));
  const [seMax, setSeMax] = useState(String(bounds.seriesPrice.max));
  const [maxFree, setMaxFree] = useState(bounds.maxFreeEpisodes === null ? "" : String(bounds.maxFreeEpisodes));
  const reset = () => {
    setEpMin(String(bounds.episodePrice.min));
    setEpMax(String(bounds.episodePrice.max));
    setSeMin(String(bounds.seriesPrice.min));
    setSeMax(String(bounds.seriesPrice.max));
    setMaxFree(bounds.maxFreeEpisodes === null ? "" : String(bounds.maxFreeEpisodes));
  };
  const value: DramaPriceBounds = {
    episodePrice: { min: int(epMin), max: int(epMax) },
    seriesPrice: { min: int(seMin), max: int(seMax) },
    maxFreeEpisodes: maxFree === "" ? null : int(maxFree),
  };
  const ordered = (r: { min: number; max: number }) => r.min >= 1 && r.max >= r.min;
  const valid = ordered(value.episodePrice) && ordered(value.seriesPrice) && (value.maxFreeEpisodes === null || value.maxFreeEpisodes >= 0);
  const changed = JSON.stringify(value) !== JSON.stringify(bounds);
  const bound = (path: string[]) => t(path[0] === "maxFreeEpisodes" ? "admin.drama.rules.maxFree" : (`admin.drama.rules.${path[0] === "episodePrice" ? "episode" : "series"}${path[1] === "min" ? "Min" : "Max"}` as "admin.drama.rules.episodeMin"));
  usePageEdit(changed ? { changes: valid ? diffValues(bounds, value, bound) : [], edits: [{ key: "drama.pricing_bounds", value }], invalid: !valid, done: reset } : null);
  const num = (label: string, v: string, set: (s: string) => void, placeholder?: string) => (
    <span className="adm-num"><TextField label={label} inputMode="numeric" value={v} placeholder={placeholder} onChange={set} /></span>
  );
  const range = (minLabel: string, min: string, setMin: (s: string) => void, maxLabel: string, max: string, setMax: (s: string) => void) => (
    <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
      {num(minLabel, min, setMin)} – {num(maxLabel, max, setMax)}
      <span className="muted" style={{ fontSize: 13 }}>{t("common.points")}</span>
    </span>
  );
  const rows: Array<{ key: string; rule: string; value: ReactNode; note: ReactNode }> = [
    {
      key: "episode",
      rule: t("admin.drama.rules.episodeRange"),
      value: range(t("admin.drama.rules.episodeMin"), epMin, setEpMin, t("admin.drama.rules.episodeMax"), epMax, setEpMax),
      note: t("admin.drama.rules.rangeNote"),
    },
    {
      key: "series",
      rule: t("admin.drama.rules.seriesRange"),
      value: range(t("admin.drama.rules.seriesMin"), seMin, setSeMin, t("admin.drama.rules.seriesMax"), seMax, setSeMax),
      note: t("admin.drama.rules.rangeNote"),
    },
    { key: "free", rule: t("admin.drama.rules.maxFree"), value: num(t("admin.drama.rules.maxFree"), maxFree, setMaxFree, t("admin.drama.rules.unlimited")), note: t("admin.drama.rules.maxFreeHint") },
    {
      key: "cut",
      rule: t("admin.drama.rules.unlockCut"),
      value: cuts.data ? `${cuts.data["commerce.cuts"].drama ?? 0}%` : "—",
      note: <Link to="/pricing">{t("admin.drama.rules.unlockCutNote")}</Link>,
    },
  ];
  return (
    <>
      <DataTable
        rows={rows}
        rowKey={(r) => r.key}
        columns={[
          { key: "rule", header: t("admin.sys.rule"), render: (r) => r.rule },
          { key: "value", header: t("admin.sys.value"), render: (r) => r.value },
          { key: "note", header: t("admin.sys.note"), render: (r) => <span className="adm-wrap muted">{r.note}</span> },
        ]}
      />
    </>
  );
}
