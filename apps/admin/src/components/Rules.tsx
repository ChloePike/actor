import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Chip, DataTable, Switch, TextField } from "@app/ui";
import { useState } from "react";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";
import { tierKey } from "./AccountPanel.tsx";
import { ErrorLine, QueryView, TableSkeleton } from "./States.tsx";

/**
 * One rule: a config key, or a field of an object-valued key (path). Saving a field writes the whole object back with
 * that field changed, so the other fields keep their stored values.
 */
export type Rule =
  | { id: string; key: string; path?: string; kind: "number"; unit?: "days" | "points" | "years" | "usd" | "percent" | "lines" | "score" | "pictures" | "hours"; factor?: number }
  | { id: string; key: string; path?: string; kind: "list" }
  | { id: string; key: string; path?: string; kind: "bool" }
  | { id: string; key: string; path?: string; kind: "choice"; options: readonly string[] };

export type RuleSection = { title: string; rules: Rule[] };

const SECTIONS: RuleSection[] = [
  {
    title: "signup",
    rules: [
      { id: "minAge", key: "age.min_signup", kind: "number", unit: "years" },
      { id: "usernameDays", key: "account.username_change_days", kind: "number", unit: "days" },
      { id: "deleteUndo", key: "account.delete_undo_days", kind: "number", unit: "days" },
    ],
  },
  {
    title: "character",
    rules: [
      { id: "replies", key: "character.interaction", path: "repliesPerDay", kind: "number", unit: "lines" },
      { id: "costCap", key: "ai.budget", path: "perCharacterDailyUsd", kind: "number", unit: "usd" },
      { id: "autoPause", key: "ai.budget", path: "autoPause", kind: "bool" },
      { id: "overflow", key: "character.slot_overflow", kind: "choice", options: ["pause", "keep"] },
      { id: "reusePaid", key: "chat.asset_reuse_paid", kind: "bool" },
    ],
  },
  {
    title: "boost",
    rules: [
      { id: "boostNsfw", key: "boost.allow_nsfw", kind: "bool" },
      { id: "boostMin", key: "boost.min_points", kind: "number", unit: "points" },
    ],
  },
  {
    title: "messages",
    rules: [
      { id: "startCap", key: "chat.price_caps", path: "start", kind: "number", unit: "points" },
      { id: "perCap", key: "chat.price_caps", path: "perMessage", kind: "number", unit: "points" },
      { id: "paidCounts", key: "chat.paid_counts_toward_cap", kind: "bool" },
      { id: "exemptDefault", key: "chat.exempt_followed_default", kind: "bool" },
    ],
  },
  {
    title: "payout",
    rules: [
      { id: "payoutMin", key: "payout.min_points", kind: "number", unit: "points" },
      { id: "reviewDays", key: "payout.review_days", kind: "number", unit: "days" },
      { id: "payoutFee", key: "payout.fee_pct", kind: "number", unit: "percent" },
    ],
  },
  {
    title: "invite",
    rules: [
      { id: "inviteSignup", key: "invite.signup_points", kind: "number", unit: "points" },
      { id: "inviteSubscribe", key: "invite.subscribe_points", kind: "number", unit: "points" },
      { id: "inviteCap", key: "invite.monthly_cap", kind: "number" },
    ],
  },
];

type Values = Record<string, unknown>;
const read = (v: Values, r: Rule): unknown => (r.path ? (v[r.key] as Record<string, unknown> | null)?.[r.path] : v[r.key]);
const written = (v: Values, r: Rule, x: unknown): unknown => (r.path ? { ...(v[r.key] as Record<string, unknown>), [r.path]: x } : x);

/** The moderation settings in one place (Moderation > Settings): what is checked, by what, and what the checks do */
export const MODERATION_SECTIONS: RuleSection[] = [
  {
    title: "sampling",
    rules: [
      { id: "sampleRate", key: "moderation.sample_rate", kind: "number", unit: "percent", factor: 100 },
      { id: "sampleRateNew", key: "moderation.sample_rate_new", kind: "number", unit: "percent", factor: 100 },
      { id: "newAccountDays", key: "moderation.new_account_days", kind: "number", unit: "days" },
    ],
  },
  { title: "reports", rules: [{ id: "checkOnReport", key: "moderation.check_on_report", kind: "bool" }] },
  {
    title: "spamText",
    rules: [
      { id: "spamThreshold", key: "antispam.text", path: "threshold", kind: "number", unit: "score" },
      { id: "spamMaxLinks", key: "antispam.text", path: "maxLinks", kind: "number" },
      { id: "spamContact", key: "antispam.text", path: "contactWeight", kind: "number", unit: "score" },
      { id: "spamTermWeight", key: "antispam.text", path: "termWeight", kind: "number", unit: "score" },
      { id: "spamRepeat", key: "antispam.text", path: "maxRepeat", kind: "number", unit: "score" },
      { id: "spamTerms", key: "antispam.text", path: "terms", kind: "list" },
      { id: "spamDomains", key: "antispam.text", path: "domains", kind: "list" },
      { id: "spamHandles", key: "antispam.text", path: "handles", kind: "list" },
    ],
  },
  {
    title: "spamPenalty",
    rules: [
      { id: "restrictAfter", key: "antispam.auto_restrict_after", kind: "number" },
      { id: "restrictHours", key: "antispam.restrict_hours", kind: "number", unit: "hours" },
    ],
  },
  {
    title: "imageScan",
    rules: [
      { id: "imageScanOn", key: "antispam.image_scan", path: "enabled", kind: "bool" },
      { id: "imageScanBatch", key: "antispam.image_scan", path: "batch", kind: "number", unit: "pictures" },
      { id: "imageScanExempt", key: "antispam.image_scan", path: "exempt", kind: "list" },
    ],
  },
];

/** Board AdminRules: typed editors over the config keys behind the platform rules; each save applies at once and is audited. */
export function Rules() {
  return <RuleSections sections={SECTIONS} extraKeys={["tiers"]} />;
}

/** Sections of typed rule editors; `section` names the i18n group (admin.rules.section.<title>) */
export function RuleSections({ sections, extraKeys = [], intro }: { sections: RuleSection[]; extraKeys?: string[]; intro?: (title: string) => React.ReactNode }) {
  const t = useT();
  const q = useConfigValues<Values>([...new Set([...sections.flatMap((s) => s.rules.map((r) => r.key)), ...extraKeys])]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Record<string, string>>({});
  return (
    <QueryView query={q} skeleton={<TableSkeleton rows={8} cols={3} />}>
      {(v) => (
        <>
          {sections.map((s) => (
            <section key={s.title} className="adm-section">
              <h2>{t(`admin.rules.section.${s.title}` as MessageKey)}</h2>
              {intro?.(s.title)}
              <DataTable
                rows={s.rules}
                rowKey={(r) => r.id}
                columns={[
                  { key: "rule", header: t("admin.sys.rule"), render: (r) => <span className="adm-wrap">{t(`admin.rules.${r.id}` as MessageKey)}</span> },
                  { key: "value", header: t("admin.sys.value"), render: (r) => <RuleValue rule={r} value={read(v, r)} draft={draft[r.id]} setDraft={(x) => setDraft((d) => ({ ...d, [r.id]: x }))} onSave={(x) => save.mutate({ key: r.key, value: written(v, r, x) }, { onSuccess: () => setDraft(({ [r.id]: _, ...rest }) => rest) })} pending={save.isPending} /> },
                  { key: "hint", header: t("admin.sys.note"), render: (r) => <span className="adm-wrap muted">{t(`admin.rules.${r.id}.hint` as MessageKey)}</span> },
                ]}
              />
              {s.title === "payout" ? <PayoutTiers tiers={v.tiers as Record<string, { monetization?: boolean }>} onSave={(tiers) => save.mutate({ key: "tiers", value: tiers })} pending={save.isPending} /> : null}
            </section>
          ))}
          <ErrorLine error={save.error} />
        </>
      )}
    </QueryView>
  );
}

function RuleValue({ rule, value, draft, setDraft, onSave, pending }: { rule: Rule; value: unknown; draft: string | undefined; setDraft: (x: string) => void; onSave: (x: unknown) => void; pending: boolean }) {
  const t = useT();
  const label = t(`admin.rules.${rule.id}` as MessageKey);
  if (rule.kind === "bool") return <Switch label={label} checked={value !== false} disabled={pending} onChange={(on) => onSave(on)} />;
  if (rule.kind === "list") {
    const text = draft ?? (Array.isArray(value) ? value.join(", ") : "");
    return (
      <div className="row" style={{ flexWrap: "nowrap" }}>
        <TextField label={label} inputMode="text" value={text} onChange={setDraft} />
        {draft !== undefined ? <Button size="sm" className="adm-btn" disabled={pending} onClick={() => onSave(draft.split(",").map((x) => x.trim()).filter(Boolean))}>{t("common.save")}</Button> : null}
      </div>
    );
  }
  if (rule.kind === "choice")
    return (
      <span className="row" style={{ gap: 6 }}>
        {rule.options.map((o) => <Chip key={o} selected={value === o} onClick={() => value !== o && onSave(o)}>{t(`admin.rules.${rule.id}.${o}` as MessageKey)}</Chip>)}
      </span>
    );
  const factor = rule.factor ?? 1;
  const text = draft ?? (value == null ? "" : String(Math.round(Number(value) * factor * 1e6) / 1e6));
  const ok = text.trim() !== "" && Number.isFinite(Number(text)) && Number(text) >= 0 && (rule.unit === "usd" || rule.unit === "score" || factor !== 1 || Number.isInteger(Number(text)));
  return (
    <div className="row" style={{ flexWrap: "nowrap" }}>
      <span className="adm-num"><TextField label={label} inputMode="numeric" value={text} onChange={setDraft} /></span>
      {rule.unit ? <span className="muted">{t(`admin.rules.unit.${rule.unit}`)}</span> : null}
      {draft !== undefined ? <Button size="sm" className="adm-btn" disabled={!ok || pending} onClick={() => onSave(Number(text) / factor)}>{t("common.save")}</Button> : null}
    </div>
  );
}

/** Which tiers may withdraw: the tiers' monetization entitlement (also editable in the tier quotas table) */
function PayoutTiers({ tiers, onSave, pending }: { tiers: Record<string, { monetization?: boolean }>; onSave: (tiers: Record<string, unknown>) => void; pending: boolean }) {
  const t = useT();
  const keys = Object.keys(tiers).sort();
  return (
    <div className="adm-inline" style={{ marginTop: 12 }}>
      <span>{t("admin.rules.payoutTiers")}</span>
      {keys.map((k) => (
        <Chip key={k} selected={!!tiers[k]!.monetization} onClick={() => !pending && onSave({ ...tiers, [k]: { ...tiers[k], monetization: !tiers[k]!.monetization } })}>{t(tierKey(Number(k)))}</Chip>
      ))}
    </div>
  );
}
