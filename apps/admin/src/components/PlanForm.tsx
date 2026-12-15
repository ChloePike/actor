import type { AdminPlanView, PlanInput } from "@app/contracts";
import { useT } from "@app/i18n/react";
import { Button, Chip, Sheet, Switch, TextField } from "@app/ui";
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { adminApi } from "../lib/api.ts";
import { ErrorLine } from "./States.tsx";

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
    <Sheet title={t(plan ? "admin.plan.edit" : "admin.plan.new")} onClose={onClose}>
      <div className="adm-form">
        {plan ? null : <TextField label={t("admin.plan.id")} hint={t("admin.plan.idHint")} value={id} onChange={(v) => setId(v.toLowerCase())} />}
        <TextField label={t("admin.col.tier")} hint={t("admin.plan.tierHint")} inputMode="numeric" value={tier} onChange={setTier} />
        <div className="row" style={{ gap: 8 }}>
          {(["month", "year"] as const).map((p) => (
            <Chip key={p} selected={period === p} onClick={() => { setPeriod(p); setDays(String(PERIOD_DAYS[p])); }}>{t(`admin.plan.period.${p}`)}</Chip>
          ))}
        </div>
        <TextField label={t("admin.plan.days")} inputMode="numeric" value={days} onChange={setDays} />
        <TextField label={t("admin.plan.price")} hint={t("admin.plan.priceHint")} inputMode="numeric" value={price} onChange={setPrice} />
        <TextField label={t("admin.plan.currency")} value={currency} onChange={setCurrency} />
        <div className="adm-check">
          <span>{t("admin.plan.active")}</span>
          <Switch label={t("admin.plan.active")} checked={active} onChange={setActive} />
        </div>
        <ErrorLine error={save.error} />
        <Button block disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("common.save")}</Button>
      </div>
    </Sheet>
  );
}
