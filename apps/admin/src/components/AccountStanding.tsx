import { AI_LABELS, CUT_CATEGORIES, REPORT_REASONS, type CutCategory, type PenaltyView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, Sheet, Tag, TextField } from "@app/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";
import { ErrorLine } from "./States.tsx";

type Standing = { restrictedUntil: number | null; items: PenaltyView[]; next: string | null };

/** Penalty history with warn / rate-limit / lift (moderators too; the API refuses staff targets to moderators). */
export function Penalties({ id }: { id: string }) {
  const t = useT();
  const locale = useLocale();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["penalties", id], queryFn: () => adminApi<Standing>(`/accounts/${id}/penalties`, { query: { limit: 10 } }) });
  const [open, setOpen] = useState<"warn" | "restrict" | null>(null);
  const lift = useMutation({ mutationFn: () => adminApi(`/accounts/${id}/penalties`, { method: "POST", body: { kind: "lift", reason: "other" } }), onSuccess: () => void qc.invalidateQueries({ queryKey: ["penalties", id] }) });
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="adm-strong">{t("admin.penalty.title")}</div>
      {q.data?.restrictedUntil ? <div><Tag strong>{t("admin.penalty.restrictedUntil", { time: dateTime(q.data.restrictedUntil, locale) })}</Tag></div> : null}
      {q.error ? <ErrorLine error={q.error} /> : null}
      {q.data && !q.data.items.length ? <div className="muted">{t("admin.penalty.none")}</div> : null}
      {q.data?.items.map((p) => (
        <div key={p.id} className="muted" style={{ fontSize: 13 }}>
          {dateTime(p.createdAt, locale)} · {t(`admin.penalty.kind.${p.kind}`)} · {REPORT_REASONS.includes(p.reason as never) ? t(`report.reason.${p.reason as (typeof REPORT_REASONS)[number]}`) : AI_LABELS.includes(p.reason as never) ? t(`moderation.label.${p.reason as (typeof AI_LABELS)[number]}`) : p.reason}
          {p.reversed ? ` · ${t("admin.appeals.status.reversed")}` : p.appeal ? ` · ${t(`admin.appeals.status.${p.appeal.status}`)}` : ""}
          {p.until ? ` · ${t("admin.penalty.until", { time: dateTime(p.until, locale) })}` : ""}
          {p.note ? ` · ${p.note}` : ""}
        </div>
      ))}
      <ErrorLine error={lift.error} />
      <div className="row" style={{ gap: 8 }}>
        <Button size="sm" variant="secondary" onClick={() => setOpen("warn")}>{t("admin.penalty.warn")}</Button>
        <Button size="sm" variant="secondary" onClick={() => setOpen("restrict")}>{t("admin.penalty.restrict")}</Button>
        {q.data?.restrictedUntil ? <Button size="sm" variant="secondary" disabled={lift.isPending} onClick={() => lift.mutate()}>{t("admin.penalty.lift")}</Button> : null}
      </div>
      {open ? <PenaltySheet id={id} kind={open} onClose={() => setOpen(null)} onDone={() => { setOpen(null); void qc.invalidateQueries({ queryKey: ["penalties", id] }); }} /> : null}
    </div>
  );
}

function PenaltySheet({ id, kind, onClose, onDone }: { id: string; kind: "warn" | "restrict"; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [reason, setReason] = useState<string>("spam");
  const [hours, setHours] = useState("24");
  const [note, setNote] = useState("");
  const valid = kind === "warn" || (/^\d+$/.test(hours) && Number(hours) >= 1 && Number(hours) <= 24 * 365);
  const save = useMutation({ mutationFn: () => adminApi(`/accounts/${id}/penalties`, { method: "POST", body: { kind, reason, note: note.trim() || undefined, hours: kind === "restrict" ? Number(hours) : undefined } }), onSuccess: onDone });
  return (
    <Sheet title={t(kind === "warn" ? "admin.penalty.warn" : "admin.penalty.restrict")} onClose={onClose}>
      <div className="adm-form">
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          {REPORT_REASONS.map((r) => <Chip key={r} selected={reason === r} onClick={() => setReason(r)}>{t(`report.reason.${r}`)}</Chip>)}
        </div>
        {kind === "restrict" ? <TextField label={t("admin.penalty.hours")} hint={t("admin.penalty.hoursHint")} inputMode="numeric" value={hours} onChange={setHours} /> : null}
        <TextField label={t("admin.note")} value={note} onChange={setNote} multiline />
        <ErrorLine error={save.error} />
        <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </Sheet>
  );
}

/** Per-account cut override for one category; an empty rate removes the override. */
export function CutSheet({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [category, setCategory] = useState<CutCategory>("tip");
  const [pct, setPct] = useState("");
  const [note, setNote] = useState("");
  const n = pct.trim() === "" ? null : Number(pct);
  const valid = n === null || (Number.isFinite(n) && n >= 0 && n <= 100);
  const save = useMutation({ mutationFn: () => adminApi(`/accounts/${id}/cuts`, { method: "PUT", body: { category, pct: n, note: note.trim() || undefined } }), onSuccess: onDone });
  return (
    <Sheet title={t("admin.cut.title")} onClose={onClose}>
      <div className="adm-form">
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          {CUT_CATEGORIES.map((c) => <Chip key={c} selected={category === c} onClick={() => setCategory(c)}>{t(`admin.cut.${c}`)}</Chip>)}
        </div>
        <TextField label={t("admin.cut.pct")} hint={t("admin.cut.pctHint")} inputMode="numeric" value={pct} onChange={setPct} />
        <TextField label={t("admin.note")} value={note} onChange={setNote} multiline />
        <ErrorLine error={save.error} />
        <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </Sheet>
  );
}
