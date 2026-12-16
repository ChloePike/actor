import { AI_LABELS, CUT_CATEGORIES, REPORT_REASONS, type CutCategory, type PenaltyView } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { dateTime } from "../lib/format.ts";
import { ErrorLine } from "./States.tsx";
import { Badge, Button, Field, SegmentedControl, Modal, Select, TextField } from "../ui/index.ts";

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
      {q.data?.restrictedUntil ? <div><Badge tone="warning">{t("admin.penalty.restrictedUntil", { time: dateTime(q.data.restrictedUntil, locale) })}</Badge></div> : null}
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
        <Button size="sm" variant="secondary" icon="warning" onClick={() => setOpen("warn")}>{t("admin.penalty.warn")}</Button>
        <Button size="sm" variant="secondary" icon="block" onClick={() => setOpen("restrict")}>{t("admin.penalty.restrict")}</Button>
        {q.data?.restrictedUntil ? <Button size="sm" variant="secondary" icon="restore" loading={lift.isPending} onClick={() => lift.mutate()}>{t("admin.penalty.lift")}</Button> : null}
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
    <Modal title={t(kind === "warn" ? "admin.penalty.warn" : "admin.penalty.restrict")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button></>}>
        <Field label={t("admin.report.reason")}>
          {(id) => <Select id={id} value={reason} onChange={setReason}>{REPORT_REASONS.map((r) => <option key={r} value={r}>{t(`report.reason.${r}`)}</option>)}</Select>}
        </Field>
        {kind === "restrict" ? <TextField label={t("admin.penalty.hours")} hint={t("admin.penalty.hoursHint")} inputMode="numeric" value={hours} onChange={setHours} /> : null}
        <TextField label={t("admin.note")} value={note} onChange={setNote} multiline />
        <ErrorLine error={save.error} />
    </Modal>
  );
}

/** The three earning categories at once (board AdminPayRates "all"); the payout fee stays its own */
const ALL_EARNINGS: CutCategory[] = ["tip", "message", "drama"];

/** Per-account cut override for one category (or all earning ones); an empty rate removes it, a date ends it. */
export function CutSheet({ id, onClose, onDone }: { id: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const [category, setCategory] = useState<CutCategory | "all">("tip");
  const [pct, setPct] = useState("");
  const [note, setNote] = useState("");
  const [until, setUntil] = useState("");
  const n = pct.trim() === "" ? null : Number(pct);
  const expiresAt = until ? (/^\d{4}-\d{2}-\d{2}$/.test(until) ? Date.parse(`${until}T00:00:00Z`) : Number.NaN) : null;
  const valid = (n === null || (Number.isFinite(n) && n >= 0 && n <= 100)) && (expiresAt === null || (Number.isFinite(expiresAt) && expiresAt > Date.now()));
  const save = useMutation({
    mutationFn: async () => {
      for (const c of category === "all" ? ALL_EARNINGS : [category]) await adminApi(`/accounts/${id}/cuts`, { method: "PUT", body: { category: c, pct: n, note: note.trim() || undefined, expiresAt } });
    },
    onSuccess: onDone,
  });
  return (
    <Modal title={t("admin.cut.title")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button></>}>
        <SegmentedControl items={[{ key: "all" as const, label: t("admin.cut.all") }, ...CUT_CATEGORIES.map((c) => ({ key: c, label: t(`admin.cut.${c}`) }))]} value={category} onChange={setCategory} />
        <TextField label={t("admin.cut.pct")} hint={t("admin.cut.pctHint")} inputMode="numeric" value={pct} onChange={setPct} />
        <TextField label={t("admin.cut.until")} hint={t("admin.cut.untilHint")} value={until} onChange={(v) => setUntil(v.trim())} />
        <TextField label={t("admin.note")} value={note} onChange={setNote} multiline />
        <ErrorLine error={save.error} />
    </Modal>
  );
}
