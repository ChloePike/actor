import type { PublicConfig, QuietHours, QuietHoursView } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { MenuRow, Switch, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { api } from "../lib/api.ts";
import { useApi } from "../lib/hooks.ts";
import { disablePush, enablePush, pushState, type PushState } from "../lib/push.ts";
import { ErrorView, ListSkeleton } from "./States.tsx";

/** Web Push on this device (board SetNotif: the top switch) */
export function PushToggle() {
  const t = useT();
  const cfg = useApi<PublicConfig>(["config"], "/config");
  const state = useQuery({ queryKey: ["push-state"], queryFn: pushState });
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (on: boolean) => (on ? enablePush(cfg.data?.vapidPublicKey ?? "") : disablePush()),
    onSuccess: (s) => qc.setQueryData(["push-state"], s),
  });
  // Re-send an existing subscription: the browser may have rotated it since the server last saw it
  useEffect(() => {
    if (state.data === "on" && cfg.data?.vapidPublicKey) void enablePush(cfg.data.vapidPublicKey).catch(() => {});
  }, [state.data === "on", cfg.data?.vapidPublicKey]);
  const s: PushState | undefined = state.data;
  const available = s !== "unsupported" && !!cfg.data?.vapidPublicKey;
  const hint = s === "denied" ? t("push.denied") : available ? t("push.hint") : `${t("push.unsupported")} ${t("push.installHint")}`;
  return (
    <>
      <MenuRow description={hint} trailing={<Switch label={t("push.enable")} checked={s === "on"} disabled={!available || s === "denied" || toggle.isPending} onChange={(on) => toggle.mutate(on)} />}>
        {t("push.enable")}
      </MenuRow>
      {toggle.error ? <ErrorView error={toggle.error} /> : null}
    </>
  );
}

const toInput = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const fromInput = (v: string) => {
  const [h, m] = v.split(":").map(Number);
  return Math.min(1439, (h ?? 0) * 60 + (m ?? 0));
};

export function QuietHoursEditor() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const q = useApi<QuietHoursView>(["quiet-hours"], "/me/quiet-hours");
  const [draft, setDraft] = useState<QuietHours | null>(null);
  const save = useMutation({
    mutationFn: (v: QuietHours) => api<QuietHoursView>("/me/quiet-hours", { method: "PUT", body: v }),
    onSuccess: (v) => {
      qc.setQueryData(["quiet-hours"], v);
      setDraft(null);
    },
  });
  if (q.isPending) return <ListSkeleton rows={1} lines={1} avatar={0} />;
  if (q.error) return <ErrorView error={q.error} onRetry={() => void q.refetch()} />;
  const v = draft ?? q.data;
  const set = (patch: Partial<QuietHours>) => {
    const next = { enabled: v.enabled, start: v.start, end: v.end, ...patch };
    // Switch changes save at once; times save when the field loses focus
    if ("enabled" in patch) save.mutate(next);
    else setDraft(next);
  };
  return (
    <>
      <MenuRow description={t("quiet.hint")} trailing={<Switch label={t("quiet.title")} checked={v.enabled} disabled={save.isPending} onChange={(on) => set({ enabled: on })} />}>
        {t("quiet.title")}
      </MenuRow>
      {v.enabled ? (
        <div className="page-section stack">
          <div className="row" onBlur={() => draft && save.mutate(draft)}>
            <div className="grow"><TextField label={t("quiet.start")} type="time" value={toInput(v.start)} onChange={(s) => set({ start: fromInput(s) })} /></div>
            <div className="grow"><TextField label={t("quiet.end")} type="time" value={toInput(v.end)} onChange={(s) => set({ end: fromInput(s) })} /></div>
          </div>
          <MenuRow onClick={() => navigate("/settings/character-chats")} trailing={<span className="muted">{t("quiet.setZone")}</span>}>
            <span className="muted">{q.data.timeZone ? t("quiet.zone", { zone: q.data.timeZone }) : t("quiet.zoneNone")}</span>
          </MenuRow>
        </div>
      ) : null}
      {save.error ? <ErrorView error={save.error} /> : null}
    </>
  );
}
