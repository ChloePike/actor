import { useT } from "@app/i18n/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { tierKey } from "./AccountPanel.tsx";
import { ErrorLine } from "./States.tsx";
import { Button, Modal, SegmentedControl, TextField } from "../ui/index.ts";

/** Complimentary membership, or ending every running period (tier 0). Audited with the note. */
export function TierSheet({ id, tier, onDone, onClose }: { id: string; tier: number; onDone: () => void; onClose: () => void }) {
  const t = useT();
  const [next, setNext] = useState<0 | 1 | 2>(tier >= 2 ? 2 : tier === 1 ? 1 : 0);
  const [days, setDays] = useState("30");
  const [note, setNote] = useState("");
  const valid = next === 0 || (/^\d+$/.test(days) && Number(days) >= 1 && Number(days) <= 3660);
  const save = useMutation({ mutationFn: () => adminApi(`/accounts/${id}/tier`, { method: "PUT", body: { tier: next, days: next ? Number(days) : undefined, note: note.trim() || undefined } }), onSuccess: onDone });
  return (
    <Modal title={t("admin.grant.tierTitle")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button></>}>
        <SegmentedControl items={([0, 1, 2] as const).map((k) => ({ key: String(k), label: t(tierKey(k)) }))} value={String(next)} onChange={(k) => setNext(Number(k) as 0 | 1 | 2)} />
        <p className="muted" style={{ margin: 0 }}>{t(next === 0 ? "admin.grant.tierEnd" : "admin.grant.tierHint")}</p>
        {next ? <TextField label={t("admin.plan.days")} inputMode="numeric" value={days} onChange={setDays} /> : null}
        <TextField label={t("admin.note")} value={note} onChange={setNote} multiline />
        <ErrorLine error={save.error} />
    </Modal>
  );
}

/** Grant (positive) or revoke (negative) points. One idempotency key per open sheet, so a retried save cannot pay twice. */
export function PointsSheet({ id, onDone, onClose }: { id: string; onDone: () => void; onClose: () => void }) {
  const t = useT();
  const [key] = useState(() => crypto.randomUUID());
  const [points, setPoints] = useState("");
  const [note, setNote] = useState("");
  const n = /^-?\d+$/.test(points.trim()) ? Number(points) : NaN;
  const valid = Number.isInteger(n) && n !== 0 && Math.abs(n) <= 1_000_000 && note.trim().length > 0;
  const save = useMutation({
    mutationFn: () => adminApi(`/accounts/${id}/points`, { method: "POST", body: { points: n, note: note.trim() }, headers: { "idempotency-key": key } }),
    onSuccess: onDone,
  });
  return (
    <Modal title={t("admin.grant.pointsTitle")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t(n < 0 ? "admin.grant.revoke" : "admin.grant.grant")}</Button></>}>
        <TextField label={t("admin.grant.points")} hint={t("admin.grant.pointsHint")} value={points} onChange={setPoints} />
        <TextField label={t("admin.note")} hint={t("admin.grant.noteHint")} value={note} onChange={setNote} multiline />
        <ErrorLine error={save.error} />
    </Modal>
  );
}
