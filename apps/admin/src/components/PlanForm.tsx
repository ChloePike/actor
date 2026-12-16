import type { AdminPlanView, PlanInput } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { ErrorLine } from "./States.tsx";
import { Button, FormRow, Modal, SegmentedControl, TextField, Toggle } from "../ui/index.ts";

const PERIOD_DAYS = { month: 30, year: 365 } as const;
const int = (s: string) => (/^\d+$/.test(s) ? Number(s) : NaN);

/** Create (plan = null) or edit a plan. Prices are entered in minor units, as stored. */
export function PlanForm({ plan, onSaved, onClose }: { plan: AdminPlanView | null; onSaved: () => void; onClose: () => void }) {
  const t = useT();
  const [id, setId] = useState(plan?.id ?? "");
  const [tier, setTier] = useState(String(plan?.tier ?? 1));
  const [period, setPeriod] = useState<PlanInput["period"]>(plan?.period ?? "month");
  const [days, setDays] = useState(String(plan?.periodDays ?? PERIOD_DAYS.month));
  const [price, setPrice] = useState(String(plan?.priceMinor ?? ""));
  const [currency, setCurrency] = useState(plan?.currency ?? "USD");
  const [active, setActive] = useState(plan?.active ?? true);
  const input: PlanInput = { tier: int(tier), period, periodDays: int(days), priceMinor: int(price), currency: currency.trim().toUpperCase(), active };
  const valid = /^[a-z0-9_]{1,40}$/.test(id) && input.tier >= 1 && input.periodDays >= 1 && input.priceMinor >= 1 && /^[A-Z]{3}$/.test(input.currency);
  const save = useMutation({ mutationFn: () => adminApi(`/plans/${encodeURIComponent(id)}`, { method: "PUT", body: input }), onSuccess: onSaved });
  return (
    <Modal title={t(plan ? "admin.plan.edit" : "admin.plan.new")} onClose={onClose} footer={<><Button variant="secondary" onClick={onClose}>{t("common.cancel")}</Button><Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button></>}>
        {plan ? null : <TextField label={t("admin.plan.id")} hint={t("admin.plan.idHint")} value={id} onChange={(v) => setId(v.toLowerCase())} />}
        <TextField label={t("admin.col.tier")} hint={t("admin.plan.tierHint")} inputMode="numeric" value={tier} onChange={setTier} />
        <SegmentedControl items={(["month", "year"] as const).map((p) => ({ key: p, label: t(`admin.plan.period.${p}`) }))} value={period} onChange={(p) => { setPeriod(p); setDays(String(PERIOD_DAYS[p])); }} />
        <TextField label={t("admin.plan.days")} inputMode="numeric" value={days} onChange={setDays} />
        <TextField label={t("admin.plan.price")} hint={t("admin.plan.priceHint")} inputMode="numeric" value={price} onChange={setPrice} />
        <TextField label={t("admin.plan.currency")} value={currency} onChange={setCurrency} />
        <FormRow label={t("admin.plan.active")}><Toggle label={t("admin.plan.active")} checked={active} onChange={setActive} /></FormRow>
        <ErrorLine error={save.error} />
    </Modal>
  );
}
