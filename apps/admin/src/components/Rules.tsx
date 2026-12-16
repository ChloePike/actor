import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Chip, DataTable, Switch, TextField } from "@app/ui";
import { useState, type ReactNode } from "react";
import { useConfigDefaults, useConfigValues, useSaveConfig } from "../lib/config.ts";
import { tierKey } from "./AccountPanel.tsx";
import { ChangeConfirm, useReviewedSave, type Change } from "./ChangeConfirm.tsx";
import { RULE_SECTIONS } from "./rule-defs.ts";
import { ErrorLine, QueryView, TableSkeleton } from "./States.tsx";

export type RuleText = (t: ReturnType<typeof useT>) => string;
type Unit = "days" | "points" | "years" | "usd" | "usdCents" | "percent" | "lines" | "score" | "pictures" | "hours" | "minutes" | "seconds" | "mb" | "count" | "perDay";
type Base = { id: string; key: string; path?: string; label?: RuleText; hint?: MessageKey };

/**
 * One rule: a config key, or a field of an object-valued key (path, dots reach deeper). Saving writes the whole object
 * back with the changed fields, so the other fields keep their stored values. Number bounds are in shown units (after
 * `factor`); the default is a minimum of 0 and, for percent, a maximum of 100.
 */
export type Rule = Base &
  (
    | { kind: "number"; unit?: Unit; factor?: number; min?: number; max?: number; int?: boolean }
    | { kind: "list" }
    | { kind: "bool" }
    | { kind: "choice"; options: readonly string[] }
  );

export type RuleSection = { title: string; rules: Rule[] };

type Values = Record<string, unknown>;
type Draft = Record<string, string | boolean>;
type Parsed = { ok: true; value: unknown } | { ok: false; error: string };

const getPath = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Values)[k] : undefined), o);
const setPath = (o: unknown, path: string, x: unknown): unknown => {
  const [k, ...rest] = path.split(".");
  const base = (o && typeof o === "object" ? o : {}) as Values;
  return { ...base, [k!]: rest.length ? setPath(base[k!], rest.join("."), x) : x };
};
const read = (v: Values, r: Rule): unknown => (r.path ? getPath(v[r.key], r.path) : v[r.key]);
const isInt = (r: Rule & { kind: "number" }) => r.int ?? (r.unit !== "usd" && r.unit !== "score" && (r.factor ?? 1) === 1);

/** What the field shows for a stored value */
function shown(r: Rule, value: unknown): string | boolean {
  if (r.kind === "bool") return value !== false;
  if (r.kind === "list") return Array.isArray(value) ? value.join(", ") : "";
  if (r.kind === "choice") return String(value ?? "");
  return value == null ? "" : String(Math.round(Number(value) * (r.factor ?? 1) * 1e6) / 1e6);
}

function parse(r: Rule, d: string | boolean): Parsed {
  if (r.kind === "bool") return { ok: true, value: d === true };
  if (r.kind === "choice") return { ok: true, value: d };
  if (r.kind === "list") return { ok: true, value: String(d).split(",").map((x) => x.trim()).filter(Boolean) };
  const text = String(d).trim();
  const n = Number(text);
  if (text === "" || !Number.isFinite(n)) return { ok: false, error: "number" };
  if (isInt(r) && !Number.isInteger(n)) return { ok: false, error: "int" };
  if (n < (r.min ?? 0)) return { ok: false, error: "min" };
  const max = r.max ?? (r.unit === "percent" ? 100 : undefined);
  if (max !== undefined && n > max) return { ok: false, error: "max" };
  return { ok: true, value: Math.round((n / (r.factor ?? 1)) * 1e9) / 1e9 };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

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
    title: "retention",
    rules: [
      { id: "appealDays", key: "moderation.appeal_days", kind: "number", unit: "days" },
      { id: "quarantineDays", key: "moderation.quarantine_days", kind: "number", unit: "days" },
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


/** The rules and limits that are not prices (Prices and quotas > Rules) */
export function Rules() {
  return <RuleSections sections={RULE_SECTIONS} />;
}

/**
 * Sections of typed rule editors; `title` names the i18n group (admin.rules.section.<title>). Edits are drafts: each
 * section reviews its changes as old -> new in a confirmation before anything is written (and audited).
 */
export function RuleSections({ sections, extraKeys = [], intro, after }: { sections: RuleSection[]; extraKeys?: string[]; intro?: (title: string) => ReactNode; after?: (title: string, values: Values) => ReactNode }) {
  const t = useT();
  const keys = [...new Set([...sections.flatMap((s) => s.rules.map((r) => r.key)), ...extraKeys])];
  const q = useConfigValues<Values>(keys);
  const defaults = useConfigDefaults<Values>(keys).data ?? {};
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Draft>({});
  const [review, setReview] = useState<string | null>(null);
  const label = (r: Rule) => (r.label ? r.label(t) : t(`admin.rules.${r.id}` as MessageKey));
  const unitOf = (r: Rule) => (r.kind === "number" && r.unit && r.unit !== "count" ? t(`admin.rules.unit.${r.unit}` as MessageKey) : "");
  const display = (r: Rule, value: unknown): string => {
    const s = shown(r, value);
    if (r.kind === "bool") return t(s ? "admin.rules.on" : "admin.rules.off");
    if (r.kind === "choice") return t(`admin.rules.${r.id}.${s}` as MessageKey);
    if (s === "") return "-";
    return r.kind === "number" && r.unit && r.unit !== "count" ? t(`admin.rules.amount.${r.unit}` as MessageKey, { n: Number(s) }) : String(s);
  };
  return (
    <QueryView query={q} skeleton={<TableSkeleton rows={8} cols={3} />}>
      {(v) => (
        <>
          {sections.map((s) => {
            const ids = new Set(s.rules.map((r) => r.id));
            const clear = () => setDraft((d) => Object.fromEntries(Object.entries(d).filter(([id]) => !ids.has(id))));
            const parsed = s.rules.flatMap((r) => (draft[r.id] === undefined ? [] : [{ r, p: parse(r, draft[r.id]!) }]));
            const changed = parsed.flatMap(({ r, p }) => (p.ok && !same(p.value, read(v, r)) ? [{ r, value: p.value }] : []));
            const invalid = parsed.some(({ p }) => !p.ok);
            const changes: Change[] = changed.map(({ r, value }) => ({ label: label(r), from: display(r, read(v, r)), to: display(r, value) }));
            const apply = async () => {
              for (const key of new Set(changed.map(({ r }) => r.key))) {
                let value = v[key];
                for (const c of changed) if (c.r.key === key) value = c.r.path ? setPath(value, c.r.path, c.value) : c.value;
                await save.mutateAsync({ key, value });
              }
              clear();
              setReview(null);
            };
            return (
              <section key={s.title} className="adm-section">
                <h2>{t(`admin.rules.section.${s.title}` as MessageKey)}</h2>
                {intro?.(s.title)}
                {s.rules.length ? (
                  <DataTable
                    rows={s.rules}
                    rowKey={(r) => r.id}
                    columns={[
                      { key: "rule", header: t("admin.sys.rule"), render: (r) => <span className="adm-wrap">{label(r)}</span> },
                      { key: "value", header: t("admin.sys.value"), render: (r) => <RuleValue rule={r} text={label(r)} value={draft[r.id] ?? shown(r, read(v, r))} unit={unitOf(r)} onChange={(x) => setDraft((d) => ({ ...d, [r.id]: x }))} /> },
                      {
                        key: "default",
                        header: t("admin.rules.default"),
                        render: (r) => {
                          const raw = r.path ? getPath(defaults[r.key], r.path) : defaults[r.key];
                          if (raw === undefined || raw === null) return <span className="muted">-</span>;
                          const def = shown(r, raw);
                          return (
                            <span className="adm-default">
                              <span className="muted ellipsis" style={{ maxWidth: 220, display: "inline-block" }} title={display(r, raw)}>{display(r, raw)}</span>
                              {String(draft[r.id] ?? shown(r, read(v, r))) !== String(def) ? <Button size="sm" variant="secondary" className="adm-btn" onClick={() => setDraft((d) => ({ ...d, [r.id]: def }))}>{t("admin.rules.reset")}</Button> : null}
                            </span>
                          );
                        },
                      },
                      { key: "hint", header: t("admin.sys.note"), render: (r) => <span className="adm-wrap muted">{t((r.hint ?? `admin.rules.${r.id}.hint`) as MessageKey)}</span> },
                    ]}
                  />
                ) : null}
                {parsed.length ? (
                  <div className="row" style={{ gap: 8, marginTop: 12 }}>
                    <Button disabled={!changes.length || invalid || save.isPending} onClick={() => setReview(s.title)}>{t("admin.rules.review", { n: changes.length })}</Button>
                    <Button variant="secondary" onClick={clear}>{t("admin.rules.discard")}</Button>
                  </div>
                ) : null}
                {after?.(s.title, v)}
                {review === s.title ? <ChangeConfirm changes={changes} pending={save.isPending} error={save.error} onConfirm={() => void apply().catch(() => undefined)} onClose={() => setReview(null)} /> : null}
              </section>
            );
          })}
          {review ? null : <ErrorLine error={save.error} />}
        </>
      )}
    </QueryView>
  );
}

function RuleValue({ rule, text, value, unit, onChange }: { rule: Rule; text: string; value: string | boolean; unit: string; onChange: (x: string | boolean) => void }) {
  const t = useT();
  if (rule.kind === "bool") return <Switch label={text} checked={value === true} onChange={onChange} />;
  if (rule.kind === "choice")
    return (
      <span className="row" style={{ gap: 6 }}>
        {rule.options.map((o) => <Chip key={o} selected={value === o} onClick={() => onChange(o)}>{t(`admin.rules.${rule.id}.${o}` as MessageKey)}</Chip>)}
      </span>
    );
  if (rule.kind === "list") return <TextField label={text} inputMode="text" value={String(value)} onChange={onChange} />;
  const p = parse(rule, value);
  const error = p.ok ? undefined : t(`admin.rules.err.${p.error}` as MessageKey, { min: rule.min ?? 0, max: rule.max ?? 100 });
  return (
    <div className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
      <span className="adm-num"><TextField label={text} inputMode="numeric" value={String(value)} error={error} onChange={onChange} /></span>
      {unit ? <span className="muted">{unit}</span> : null}
    </div>
  );
}

/** Which tiers may withdraw: the tiers' monetization entitlement (also editable in the tier quotas table); a change is reviewed first */
export function PayoutTiers({ tiers }: { tiers: Record<string, { monetization?: boolean }> }) {
  const t = useT();
  const { save, ask, dialog } = useReviewedSave((path) => `${t("admin.rules.payoutTiers")}: ${t(tierKey(Number(path[0])))}`);
  const keys = Object.keys(tiers).sort();
  return (
    <div className="adm-inline" style={{ marginTop: 12 }}>
      <span>{t("admin.rules.payoutTiers")}</span>
      {keys.map((k) => (
        <Chip key={k} selected={!!tiers[k]!.monetization} onClick={() => !save.isPending && ask([{ key: "tiers", before: tiers, value: { ...tiers, [k]: { ...tiers[k], monetization: !tiers[k]!.monetization } }, view: (x) => Object.fromEntries(Object.entries(x as typeof tiers).map(([id, v]) => [id, { monetization: !!v.monetization }])) }])}>{t(tierKey(Number(k)))}</Chip>
      ))}
      {dialog}
    </div>
  );
}
