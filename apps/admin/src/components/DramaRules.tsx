import type { DramaPriceBounds } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Sheet, Skeleton, TextField } from "@app/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { ErrorLine, QueryView } from "./States.tsx";

const int = (s: string) => (/^\d{1,6}$/.test(s) ? Number(s) : NaN);

/**
 * Drama price bounds (board AdminDrama, "Drama rules"). Stored as the config key drama.pricing_bounds; they apply to
 * pricing saved from then on, existing series keep theirs.
 */
export function DramaRules({ onClose }: { onClose: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: ["series", "rules"], queryFn: () => adminApi<DramaPriceBounds>("/series/rules") });
  return (
    <Sheet title={t("admin.drama.rules")} onClose={onClose}>
      <QueryView query={q} skeleton={<div className="adm-form"><Skeleton height={44} /><Skeleton height={44} /><Skeleton height={44} /></div>}>
        {(b) => <RulesForm bounds={b} onSaved={onClose} />}
      </QueryView>
    </Sheet>
  );
}

function RulesForm({ bounds, onSaved }: { bounds: DramaPriceBounds; onSaved: () => void }) {
  const t = useT();
  const [epMin, setEpMin] = useState(String(bounds.episodePrice.min));
  const [epMax, setEpMax] = useState(String(bounds.episodePrice.max));
  const [seMin, setSeMin] = useState(String(bounds.seriesPrice.min));
  const [seMax, setSeMax] = useState(String(bounds.seriesPrice.max));
  const [maxFree, setMaxFree] = useState(bounds.maxFreeEpisodes === null ? "" : String(bounds.maxFreeEpisodes));
  const value: DramaPriceBounds = {
    episodePrice: { min: int(epMin), max: int(epMax) },
    seriesPrice: { min: int(seMin), max: int(seMax) },
    maxFreeEpisodes: maxFree === "" ? null : int(maxFree),
  };
  const ordered = (r: { min: number; max: number }) => r.min >= 1 && r.max >= r.min;
  const valid = ordered(value.episodePrice) && ordered(value.seriesPrice) && (value.maxFreeEpisodes === null || value.maxFreeEpisodes >= 0);
  const save = useMutation({ mutationFn: () => adminApi("/config/drama.pricing_bounds", { method: "PUT", body: { value } }), onSuccess: onSaved });
  return (
    <div className="adm-form">
      <div className="row" style={{ gap: 8 }}>
        <TextField label={t("admin.drama.rules.episodeMin")} inputMode="numeric" value={epMin} onChange={setEpMin} />
        <TextField label={t("admin.drama.rules.episodeMax")} inputMode="numeric" value={epMax} onChange={setEpMax} />
      </div>
      <div className="row" style={{ gap: 8 }}>
        <TextField label={t("admin.drama.rules.seriesMin")} inputMode="numeric" value={seMin} onChange={setSeMin} />
        <TextField label={t("admin.drama.rules.seriesMax")} inputMode="numeric" value={seMax} onChange={setSeMax} />
      </div>
      <TextField label={t("admin.drama.rules.maxFree")} hint={t("admin.drama.rules.maxFreeHint")} inputMode="numeric" value={maxFree} onChange={setMaxFree} />
      <p className="muted" style={{ margin: 0, fontSize: 13 }}>{t("admin.drama.rules.note")}</p>
      <ErrorLine error={save.error} />
      <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
    </div>
  );
}
