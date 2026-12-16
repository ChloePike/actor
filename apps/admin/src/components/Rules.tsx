import type { MessageKey } from "@app/i18n";
import { useT } from "@app/i18n/react";
import { Button, Chip, IconButton, Switch, TextField } from "@app/ui";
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
const readRule = (v: Values, r: Rule): unknown => (r.path ? getPath(v[r.key], r.path) : v[r.key]);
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
  if (r.kind === "list") return { ok: true, value: String(d).split(/[,\n]/).map((x) => x.trim()).filter(Boolean) };
  const text = String(d).trim();
  const n = Number(text);
  if (text === "" || !Number.isFinite(n)) return { ok: false, error: "number" };
  if (isInt(r) && !Number.isInteger(n)) return { ok: false, error: "int" };
  if (n < (r.min ?? 0)) return { ok: false, error: "min" };
  const max = r.max ?? (r.unit === "percent" ? 100 : undefined);
  if (max !== undefined && n > max) return { ok: false, error: "max" };
  return { ok: true, value: Math.round((n / (r.factor ?? 1)) * 1e9) / 1e9 };
}

const cx = (...c: Array<string | false | undefined>) => c.filter(Boolean).join(" ");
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
 * Sections of typed rule editors; `title` names the i18n group (admin.rules.section.<title>). Edits are drafts across
 * all sections; one save bar reviews every change as old -> new in a confirmation before anything is written (and
 * audited). `intro` returns the key of a longer explanation, shown behind the "?" next to the section title.
 */
export function RuleSections({ sections, extraKeys = [], intro, after }: { sections: RuleSection[]; extraKeys?: string[]; intro?: (title: string) => MessageKey | undefined; after?: (title: string, values: Values) => ReactNode }) {
  const t = useT();
  const keys = [...new Set([...sections.flatMap((s) => s.rules.map((r) => r.key)), ...extraKeys])];
  const q = useConfigValues<Values>(keys);
  const defaults = useConfigDefaults<Values>(keys).data ?? {};
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Draft>({});
  const [review, setReview] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const label = (r: Rule) => (r.label ? r.label(t) : t(`admin.rules.${r.id}` as MessageKey));
  const unitOf = (r: Rule) => (r.kind === "number" && r.unit && r.unit !== "count" ? t(`admin.rules.unit.${r.unit}` as MessageKey) : "");
  const display = (r: Rule, value: unknown): string => {
    const s = shown(r, value);
    if (r.kind === "bool") return t(s ? "admin.rules.on" : "admin.rules.off");
    if (r.kind === "choice") return t(`admin.rules.${r.id}.${s}` as MessageKey);
    if (r.kind === "list") return Array.isArray(value) && value.length ? t("admin.rules.items", { n: value.length }) : "-";
    if (s === "") return "-";
    return r.kind === "number" && r.unit && r.unit !== "count" ? t(`admin.rules.amount.${r.unit}` as MessageKey, { n: Number(s) }) : String(s);
  };
  return (
    <QueryView query={q} skeleton={<TableSkeleton rows={8} cols={3} />}>
      {(stored) => {
        // A key missing from the stored object runs on its shipped default (the server merges them), so show that
        const read = (_: Values, r: Rule): unknown => readRule(stored, r) ?? readRule(defaults, r);
        const v = stored;
        const all = sections.flatMap((s) => s.rules);
        const parsed = all.flatMap((r) => (draft[r.id] === undefined ? [] : [{ r, p: parse(r, draft[r.id]!) }]));
        const changed = parsed.flatMap(({ r, p }) => (p.ok && !same(p.value, read(v, r)) ? [{ r, value: p.value }] : []));
        const invalid = parsed.some(({ p }) => !p.ok);
        const changes: Change[] = changed.map(({ r, value }) => ({ label: label(r), from: display(r, read(v, r)), to: display(r, value) }));
        const clear = () => setDraft({});
        const apply = async () => {
          for (const key of new Set(changed.map(({ r }) => r.key))) {
            let value = v[key];
            for (const c of changed) if (c.r.key === key) value = c.r.path ? setPath(value, c.r.path, c.value) : c.value;
            await save.mutateAsync({ key, value });
          }
          clear();
          setReview(false);
        };
        const dirty = new Set(changed.map(({ r }) => r.id));
        return (
          <div className={sections.length > 3 ? "adm-rules adm-rules--index" : "adm-rules"}>
            {sections.length > 3 ? (
              <nav className="adm-rules__index" aria-label={t("admin.rules.index")}>
                {sections.map((s) => <a key={s.title} href={`#rules-${s.title}`}>{t(`admin.rules.section.${s.title}` as MessageKey)}</a>)}
              </nav>
            ) : null}
            <div className="adm-rules__body">
              {sections.map((s) => {
                const more = intro?.(s.title);
                return (
                  <section key={s.title} id={`rules-${s.title}`} className="adm-rsec">
                    <h2>
                      {t(`admin.rules.section.${s.title}` as MessageKey)}
                      {more ? <IconButton icon="help" variant="plain" label={t("admin.rules.help")} aria-expanded={open === s.title} onClick={() => setOpen(open === s.title ? null : s.title)} /> : null}
                    </h2>
                    {more && open === s.title ? <p className="adm-rsec__help">{t(more)}</p> : null}
                    {s.rules.length ? (
                      <div className="adm-rules__grid">
                        {s.rules.map((r) => {
                          const cur = draft[r.id] ?? shown(r, read(v, r));
                          const raw = r.path ? getPath(defaults[r.key], r.path) : defaults[r.key];
                          const def = raw === undefined || raw === null ? undefined : shown(r, raw);
                          const note = t((r.hint ?? `admin.rules.${r.id}.hint`) as MessageKey);
                          const bad = r.kind === "number" && draft[r.id] !== undefined ? parse(r, draft[r.id]!) : undefined;
                          const err = bad && !bad.ok ? t(`admin.rules.err.${bad.error}` as MessageKey, { min: r.kind === "number" ? r.min ?? 0 : 0, max: r.kind === "number" ? r.max ?? 100 : 100 }) : undefined;
                          return (
                            <div key={r.id} className={cx("adm-rule", r.kind === "list" && "adm-rule--wide", dirty.has(r.id) && "adm-rule--changed")}>
                              <div className="adm-rule__label" title={`${label(r)}\n${note}`}>
                                <span className="adm-ellipsis">{label(r)}</span>
                                {err ? <small className="adm-ellipsis adm-rule__err" role="alert">{err}</small> : <small className="adm-ellipsis muted">{note}</small>}
                              </div>
                              <RuleValue rule={r} text={label(r)} value={cur} unit={unitOf(r)} onChange={(x) => setDraft((d) => ({ ...d, [r.id]: x }))} />
                              <span className="adm-rule__default muted" title={def === undefined ? undefined : display(r, raw)}>
                                {def === undefined ? null : <span className="adm-ellipsis">{t("admin.rules.defaultIs", { v: display(r, raw) })}</span>}
                                {def !== undefined && String(cur) !== String(def) ? <IconButton icon="refresh" variant="plain" label={t("admin.rules.reset")} onClick={() => setDraft((d) => ({ ...d, [r.id]: def }))} /> : null}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                    {after?.(s.title, v)}
                  </section>
                );
              })}
              {review ? null : <ErrorLine error={save.error} />}
            </div>
            {parsed.length ? (
              <div className="adm-savebar">
                <span>{t("admin.rules.changed", { n: changes.length })}</span>
                <Button variant="secondary" size="sm" onClick={clear}>{t("admin.rules.discard")}</Button>
                <Button size="sm" disabled={!changes.length || invalid || save.isPending} onClick={() => setReview(true)}>{t("admin.rules.review", { n: changes.length })}</Button>
              </div>
            ) : null}
            {review ? <ChangeConfirm changes={changes} pending={save.isPending} error={save.error} onConfirm={() => void apply().catch(() => undefined)} onClose={() => setReview(false)} /> : null}
          </div>
        );
      }}
    </QueryView>
  );
}

function RuleValue({ rule, text, value, unit, onChange }: { rule: Rule; text: string; value: string | boolean; unit: string; onChange: (x: string | boolean) => void }) {
  const t = useT();
  if (rule.kind === "bool") return <span className="adm-rule__input"><Switch label={text} checked={value === true} onChange={onChange} /></span>;
  if (rule.kind === "choice")
    return (
      <span className="adm-rule__input">
        {rule.options.map((o) => <Chip key={o} selected={value === o} onClick={() => onChange(o)}>{t(`admin.rules.${rule.id}.${o}` as MessageKey)}</Chip>)}
      </span>
    );
  if (rule.kind === "list") return <span className="adm-rule__input adm-rule__input--list"><TextField label={text} multiline value={String(value)} onChange={onChange} /></span>;
  const bad = !parse(rule, value).ok;
  return (
    <span className="adm-rule__input">
      <span className="adm-num"><TextField label={text} inputMode="numeric" value={String(value)} error={bad ? " " : undefined} onChange={onChange} /></span>
      {unit ? <span className="muted adm-rule__unit">{unit}</span> : null}
    </span>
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
