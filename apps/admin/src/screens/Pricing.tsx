import { CUT_CATEGORIES, HEAT_KINDS, STABLE_TOKENS, type HeatWeights, validPayoutNetworks, type PayoutNetworks, type CutOverrideView, type Page, type StableToken, type TierEntitlements } from "@app/contracts";
import { useLocale, useT } from "@app/i18n/react";
import { Button, Chip, DataTable, Switch, Tag, TextField } from "@app/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CutSheet } from "../components/AccountStanding.tsx";
import { tierKey } from "../components/AccountPanel.tsx";
import { SavedMeta } from "../components/SavedMeta.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Link, useNavigate, useParams } from "react-router";
import { Rules } from "../components/Rules.tsx";
import { ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";
import { useConfigValues, useSaveConfig } from "../lib/config.ts";
import { money, useShortDate } from "../lib/format.ts";

interface Pack { sku: string; points: number; priceMinor: number; currency: string }
type Tiers = Record<string, Record<string, number | boolean | null>>;
const TIER_FIELDS = new Set<string>(["characterSlots", "storiesPerDay", "autoPostsPerDay", "autoStory", "proactiveComments", "chatPerDay", "monthlyPoints", "editContent", "priority", "monetization", "blueCheck"] satisfies Array<keyof TierEntitlements>);
const isInt = (s: string) => /^\d+$/.test(s.trim());

/** Editors for the price and quota config keys (each save applies without a deploy and is audited), and cut overrides. */
export default function Pricing() {
  const t = useT();
  const config = useCan("config");
  const cuts = useCan("cuts");
  const rules = useParams().tab === "rules";
  const navigate = useNavigate();
  return (
    <>
      <PageHeader meta={config ? <SavedMeta keys={[...RATE_KEYS, ...ACTION_KEYS, "points.packs", SLOT_PRICE, "tiers", ...CUT_KEYS, ...HEAT_KEYS, "payout.crypto.networks"]} /> : undefined} />
      {config ? (
        <div className="adm-toolbar">
          <Chip selected={!rules} onClick={() => navigate("/pricing")}>{t("admin.pricing.tab.prices")}</Chip>
          <Chip selected={rules} onClick={() => navigate("/pricing/rules")}>{t("admin.pricing.tab.rules")}</Chip>
        </div>
      ) : null}
      {rules && config ? <Rules /> : (
      <div className="adm-cols">
        <div>
          {config ? <ActionPrices /> : null}
          {config ? <Rates /> : null}
          {config ? <Packs /> : null}
          {config ? <SlotPrice /> : null}
          {config ? <PayoutNetworksEditor /> : null}
        </div>
        <div>
          {config ? <TierQuotas /> : null}
          {config ? <Cuts /> : null}
          {config ? <HeatPool /> : null}
          {cuts ? <CutOverrides /> : null}
        </div>
      </div>
      )}
    </>
  );
}

/** Board AdminPricing "points price per action": what one picture, one video, the smallest boost and an extra slot cost */
const ACTION_KEYS = ["creation.image_points", "creation.video_points", "boost.min_points", "character.extra_slot_points"] as const;
type ActionKey = (typeof ACTION_KEYS)[number];

function ActionPrices() {
  const t = useT();
  const q = useConfigValues<Record<ActionKey, number>>([...ACTION_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Partial<Record<ActionKey, string>>>({});
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.actions")}</h2>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={2} />}>
        {(v) => (
          <>
            <DataTable
              rows={[...ACTION_KEYS]}
              rowKey={(k) => k}
              columns={[
                { key: "action", header: t("admin.pricing.action"), render: (k) => <span className="adm-wrap">{t(`admin.pricing.action.${k}`)}</span> },
                {
                  key: "points",
                  header: t("common.points"),
                  render: (k) => {
                    const value = draft[k] ?? String(v[k]);
                    const ok = isInt(value);
                    return (
                      <div className="row" style={{ flexWrap: "nowrap" }}>
                        <span className="adm-num"><TextField label={t(`admin.pricing.action.${k}`)} inputMode="numeric" value={value} onChange={(x) => setDraft({ ...draft, [k]: x })} /></span>
                        {draft[k] !== undefined ? <Button size="sm" className="adm-btn" disabled={!ok || save.isPending} onClick={() => save.mutate({ key: k, value: Number(value) }, { onSuccess: () => setDraft(({ [k]: _, ...rest }) => rest) })}>{t("common.save")}</Button> : null}
                      </div>
                    );
                  },
                },
              ]}
            />
            <ErrorLine error={save.error} />
          </>
        )}
      </QueryView>
    </section>
  );
}

const RATE_KEYS = ["points.usd_cents_per_point", "payout.fee_pct", "payout.hold_days", "payout.new_hold_days", "payout.new_account_days", "payout.address_change_hold_hours", "boost.points_per_1000", "boost.max_points", "boost.max_days"] as const;
type RateKey = (typeof RATE_KEYS)[number];

function Rates() {
  const t = useT();
  const q = useConfigValues<Record<RateKey, number>>([...RATE_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Partial<Record<RateKey, string>>>({});
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.rates")}</h2>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={3} />}>
        {(v) => (
          <>
            <DataTable
              rows={[...RATE_KEYS]}
              rowKey={(k) => k}
              columns={[
                { key: "rule", header: t("admin.sys.rule"), render: (k) => <span className="adm-wrap">{t(`admin.pricing.${k}`)}</span> },
                {
                  key: "value",
                  header: t("admin.sys.value"),
                  render: (k) => {
                    const value = draft[k] ?? String(v[k]);
                    const ok = Number.isFinite(Number(value)) && Number(value) >= 0 && value.trim() !== "";
                    return (
                      <div className="row" style={{ flexWrap: "nowrap" }}>
                        <span className="adm-num"><TextField label={t(`admin.pricing.${k}`)} inputMode="numeric" value={value} onChange={(x) => setDraft({ ...draft, [k]: x })} /></span>
                        {draft[k] !== undefined ? <Button size="sm" className="adm-btn" disabled={!ok || save.isPending} onClick={() => save.mutate({ key: k, value: Number(value) }, { onSuccess: () => setDraft((d) => ({ ...d, [k]: undefined })) })}>{t("common.save")}</Button> : null}
                      </div>
                    );
                  },
                },
                { key: "hint", header: t("admin.sys.note"), render: (k) => <span className="adm-wrap muted">{t(`admin.pricing.${k}.hint`)}</span> },
              ]}
            />
            <ErrorLine error={save.error} />
          </>
        )}
      </QueryView>
    </section>
  );
}

type PackRow = { sku: string; points: string; priceMinor: string; currency: string };

function Packs() {
  const t = useT();
  const locale = useLocale();
  const q = useConfigValues<{ "points.packs": Pack[] }>(["points.packs"]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<PackRow[] | null>(null);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.packs")}</h2>
      <p className="adm-hint">{t("admin.pricing.packsHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={3} cols={4} />}>
        {(v) => {
          const rows = draft ?? v["points.packs"].map((p) => ({ sku: p.sku, points: String(p.points), priceMinor: String(p.priceMinor), currency: p.currency }));
          const edit = (i: number, patch: Partial<PackRow>) => setDraft(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
          const valid = rows.every((r) => /^[a-z0-9_]{1,40}$/.test(r.sku) && isInt(r.points) && Number(r.points) > 0 && isInt(r.priceMinor) && Number(r.priceMinor) > 0 && /^[A-Z]{3}$/.test(r.currency)) && new Set(rows.map((r) => r.sku)).size === rows.length;
          return (
            <>
              <DataTable
                rows={rows.map((r, i) => ({ ...r, i }))}
                rowKey={(r) => String(r.i)}
                columns={[
                  { key: "sku", header: t("admin.pricing.sku"), render: (r) => <TextField label={t("admin.pricing.sku")} value={r.sku} onChange={(sku) => edit(r.i, { sku: sku.toLowerCase() })} /> },
                  { key: "points", header: t("admin.pricing.points"), render: (r) => <TextField label={t("admin.pricing.points")} inputMode="numeric" value={r.points} onChange={(points) => edit(r.i, { points })} /> },
                  { key: "price", header: t("admin.plan.price"), render: (r) => <TextField label={t("admin.plan.price")} inputMode="numeric" value={r.priceMinor} onChange={(priceMinor) => edit(r.i, { priceMinor })} /> },
                  { key: "shown", header: t("admin.pricing.shown"), render: (r) => (isInt(r.priceMinor) && /^[A-Z]{3}$/.test(r.currency) ? money(Number(r.priceMinor), r.currency, locale) : "—") },
                  { key: "currency", header: t("admin.plan.currency"), render: (r) => <TextField label={t("admin.plan.currency")} value={r.currency} onChange={(currency) => edit(r.i, { currency: currency.toUpperCase() })} /> },
                  { key: "x", header: t("admin.col.actions"), render: (r) => <Button size="sm" variant="secondary" onClick={() => setDraft(rows.filter((_, j) => j !== r.i))}>{t("admin.remove")}</Button> },
                ]}
              />
              <div className="row" style={{ gap: 8, marginTop: 12 }}>
                <Button variant="secondary" onClick={() => setDraft([...rows, { sku: "", points: "", priceMinor: "", currency: "USD" }])}>{t("admin.pricing.addPack")}</Button>
                <Button disabled={!draft || !valid || save.isPending} onClick={() => save.mutate({ key: "points.packs", value: rows.map((r) => ({ sku: r.sku, points: Number(r.points), priceMinor: Number(r.priceMinor), currency: r.currency })) satisfies Pack[] }, { onSuccess: () => setDraft(null) })}>{t("common.save")}</Button>
              </div>
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

const SLOT_PRICE = "character.permanent_slot_price";

/** Price of a permanent extra Character slot, paid once in money (minor units); points slots are under action prices */
function SlotPrice() {
  const t = useT();
  const locale = useLocale();
  const q = useConfigValues<{ [SLOT_PRICE]: { priceMinor: number; currency: string } }>([SLOT_PRICE]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<{ priceMinor: string; currency: string } | null>(null);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.slotPrice")}</h2>
      <p className="adm-hint">{t("admin.pricing.slotPriceHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={1} cols={3} />}>
        {(v) => {
          const d = draft ?? { priceMinor: String(v[SLOT_PRICE].priceMinor), currency: v[SLOT_PRICE].currency };
          const valid = isInt(d.priceMinor) && Number(d.priceMinor) > 0 && /^[A-Z]{3}$/.test(d.currency);
          return (
            <>
              <div className="row" style={{ gap: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
                <span className="adm-num"><TextField label={t("admin.plan.price")} inputMode="numeric" value={d.priceMinor} onChange={(priceMinor) => setDraft({ ...d, priceMinor })} /></span>
                <span className="adm-num"><TextField label={t("admin.plan.currency")} value={d.currency} onChange={(currency) => setDraft({ ...d, currency: currency.toUpperCase() })} /></span>
                <span className="muted">{valid ? money(Number(d.priceMinor), d.currency, locale) : "—"}</span>
                <Button size="sm" className="adm-btn" disabled={!draft || !valid || save.isPending} onClick={() => save.mutate({ key: SLOT_PRICE, value: { priceMinor: Number(d.priceMinor), currency: d.currency } }, { onSuccess: () => setDraft(null) })}>{t("common.save")}</Button>
              </div>
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

/**
 * Entitlements per tier (`tiers`). Fields are read from the stored value so ones added later show up too;
 * a number field left empty is saved as null, which means unlimited where the field allows it (chatPerDay).
 */
function TierQuotas() {
  const t = useT();
  const q = useConfigValues<{ tiers: Tiers }>(["tiers"]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Record<string, Record<string, string | boolean>> | null>(null);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.tiers")}</h2>
      <p className="adm-hint">{t("admin.pricing.tiersHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={8} cols={4} />}>
        {(v) => {
          const tiers = Object.keys(v.tiers).sort();
          const fields = [...new Set(tiers.flatMap((k) => Object.keys(v.tiers[k]!)))];
          const isBool = (f: string) => tiers.some((k) => typeof v.tiers[k]![f] === "boolean");
          const d = draft ?? Object.fromEntries(tiers.map((k) => [k, Object.fromEntries(fields.map((f) => { const x = v.tiers[k]![f]; return [f, typeof x === "boolean" ? x : x === null || x === undefined ? "" : String(x)]; }))]));
          const edit = (tier: string, f: string, x: string | boolean) => setDraft({ ...d, [tier]: { ...d[tier], [f]: x } });
          const valid = tiers.every((k) => fields.every((f) => isBool(f) || d[k]![f] === "" || isInt(String(d[k]![f]))));
          const value = Object.fromEntries(tiers.map((k) => [k, { ...v.tiers[k], ...Object.fromEntries(fields.map((f) => { const x = d[k]![f]!; return [f, typeof x === "boolean" ? x : x === "" ? null : Number(x)]; })) }]));
          return (
            <>
              <DataTable
                rows={fields}
                rowKey={(f) => f}
                columns={[
                  { key: "field", header: t("admin.pricing.field"), render: (f) => (TIER_FIELDS.has(f) ? <span className="adm-wrap">{t(`admin.tier.${f as keyof TierEntitlements}`)}</span> : <span className="adm-mono">{f}</span>) },
                  ...tiers.map((k) => ({
                    key: k,
                    header: t(tierKey(Number(k))),
                    render: (f: string) => {
                      const x = d[k]![f];
                      return typeof x === "boolean" ? <Switch label={`${f} ${k}`} checked={x} onChange={(on) => edit(k, f, on)} /> : <TextField label={`${f} ${k}`} inputMode="numeric" value={x ?? ""} onChange={(s) => edit(k, f, s)} />;
                    },
                  })),
                ]}
              />
              <div className="row" style={{ gap: 8, marginTop: 12 }}>
                <Button disabled={!draft || !valid || save.isPending} onClick={() => save.mutate({ key: "tiers", value }, { onSuccess: () => setDraft(null) })}>{t("common.save")}</Button>
                {draft ? <Button variant="secondary" onClick={() => setDraft(null)}>{t("common.cancel")}</Button> : null}
              </div>
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

const CUT_KEYS = ["commerce.cuts", "commerce.gold_cuts"] as const;
/** Categories with a platform-wide rate; payout cuts exist only as per-account overrides */
const RATE_CATEGORIES = CUT_CATEGORIES.filter((c) => c !== "payout");

/** Platform cut per category, percent: everyone, and gold check accounts. */
function Cuts() {
  const t = useT();
  const q = useConfigValues<Record<(typeof CUT_KEYS)[number], Record<string, number>>>([...CUT_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Record<string, Record<string, string>> | null>(null);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.cuts")}</h2>
      <p className="adm-hint">{t("admin.pricing.cutsHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={3} cols={3} />}>
        {(v) => {
          const d = draft ?? Object.fromEntries(CUT_KEYS.map((k) => [k, Object.fromEntries(RATE_CATEGORIES.map((c) => [c, String(v[k][c] ?? "")]))]));
          const ok = (x: string) => x.trim() !== "" && Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 100;
          const valid = CUT_KEYS.every((k) => RATE_CATEGORIES.every((c) => ok(d[k]![c]!)));
          return (
            <>
              <DataTable
                rows={[...RATE_CATEGORIES]}
                rowKey={(c) => c}
                columns={[
                  { key: "c", header: t("admin.pricing.category"), render: (c) => <span style={{ whiteSpace: "nowrap" }}>{t(`admin.cut.${c}`)}</span> },
                  ...CUT_KEYS.map((k) => ({
                    key: k,
                    header: t(k === "commerce.cuts" ? "admin.pricing.cutAll" : "admin.pricing.cutGold"),
                    render: (c: string) => <TextField label={`${k} ${c}`} inputMode="numeric" value={d[k]![c]!} onChange={(x) => setDraft({ ...d, [k]: { ...d[k], [c]: x } })} />,
                  })),
                ]}
              />
              <div className="row" style={{ gap: 8, marginTop: 12 }}>
                <Button disabled={!draft || !valid || save.isPending} onClick={async () => {
                  for (const k of CUT_KEYS) await save.mutateAsync({ key: k, value: { ...v[k], ...Object.fromEntries(RATE_CATEGORIES.map((c) => [c, Number(d[k]![c])])) } });
                  setDraft(null);
                }}>{t("common.save")}</Button>
                {draft ? <Button variant="secondary" onClick={() => setDraft(null)}>{t("common.cancel")}</Button> : null}
              </div>
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

/** Per-account cut overrides; they are set from the account panel. */
function CutOverrides() {
  const t = useT();
  const short = useShortDate();
  const locale = useLocale();
  const qc = useQueryClient();
  const list = usePaged(["cuts"], (cursor) => adminApi<Page<CutOverrideView>>("/cuts", { query: { cursor } }));
  const remove = useMutation({
    mutationFn: (r: CutOverrideView) => adminApi(`/accounts/${r.accountId}/cuts`, { method: "PUT", body: { category: r.category, pct: null } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["cuts"] }),
  });
  const [adding, setAdding] = useState(false);
  const [account, setAccount] = useState("");
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.cutOverrides")}</h2>
      <PagedView query={list} skeleton={<TableSkeleton rows={3} />} empty={<p className="adm-hint">{t("admin.pricing.noOverrides")}</p>}>
        {(rows) => (
          <DataTable
            rows={rows}
            rowKey={(r) => `${r.accountId}:${r.category}`}
            columns={[
              { key: "a", header: t("admin.col.account"), render: (r) => <Link to={`/accounts?id=${r.accountId}`} className="adm-mono">{r.accountId}</Link> },
              { key: "c", header: t("admin.pricing.category"), render: (r) => t(`admin.cut.${r.category}`) },
              { key: "p", header: t("admin.cut.pct"), render: (r) => `${r.pct}%` },
              { key: "n", header: t("admin.note"), render: (r) => r.note ?? "—" },
              { key: "e", header: t("admin.cut.expires"), render: (r) => (r.expiresAt ? (r.expiresAt <= Date.now() ? <Tag>{t("admin.cut.expired")}</Tag> : short(r.expiresAt)) : t("admin.cut.never")) },
              { key: "u", header: t("admin.config.updated"), render: (r) => short(r.updatedAt) },
              { key: "x", header: t("admin.col.actions"), render: (r) => <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => remove.mutate(r)}>{t("admin.cut.remove")}</Button> },
            ]}
          />
        )}
      </PagedView>
      <ErrorLine error={remove.error} />
      <div className="adm-inline">
        <TextField label={t("admin.cut.accountId")} value={account} onChange={setAccount} />
        <Button variant="secondary" disabled={!account.trim()} onClick={() => setAdding(true)}>{t("admin.cut.add")}</Button>
      </div>
      {adding ? (
        <CutSheet
          id={account.trim()}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            setAccount("");
            void qc.invalidateQueries({ queryKey: ["cuts"] });
          }}
        />
      ) : null}
    </section>
  );
}

/**
 * Stablecoin payout networks (payout.crypto.networks): tokens offered, smallest payout and flat network fee per network.
 * Adding or removing a network, or changing its explorer link, goes through the raw config editor.
 */
function PayoutNetworksEditor() {
  const t = useT();
  const locale = useLocale();
  const q = useConfigValues<{ "payout.crypto.networks": PayoutNetworks }>(["payout.crypto.networks"]);
  const save = useSaveConfig(() => setDraft(null));
  const [draft, setDraft] = useState<Record<string, { tokens: StableToken[]; minPoints: string; feeMinor: string }> | null>(null);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.networks")}</h2>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={4} />}>
        {(cfg) => {
          const stored = cfg["payout.crypto.networks"];
          const rows = draft ?? Object.fromEntries(Object.entries(stored).map(([id, n]) => [id, { tokens: n.tokens, minPoints: String(n.minPoints), feeMinor: String(n.feeMinor) }]));
          const next = Object.fromEntries(Object.entries(stored).map(([id, n]) => [id, { ...n, tokens: rows[id]!.tokens, minPoints: Number(rows[id]!.minPoints), feeMinor: Number(rows[id]!.feeMinor) }]));
          const ok = Object.values(rows).every((r) => isInt(r.minPoints) && isInt(r.feeMinor)) && validPayoutNetworks(next);
          const edit = (id: string, patch: Partial<(typeof rows)[string]>) => setDraft({ ...rows, [id]: { ...rows[id]!, ...patch } });
          return (
            <>
              <DataTable
                rows={Object.keys(stored)}
                rowKey={(id) => id}
                columns={[
                  { key: "network", header: t("admin.pricing.network"), render: (id) => stored[id]!.name },
                  {
                    key: "tokens",
                    header: t("admin.pricing.tokens"),
                    render: (id) => (
                      <span className="row" style={{ gap: 6 }}>
                        {STABLE_TOKENS.map((tk) => {
                          const on = rows[id]!.tokens.includes(tk);
                          return <Chip key={tk} selected={on} onClick={() => edit(id, { tokens: on ? rows[id]!.tokens.filter((x) => x !== tk) : [...rows[id]!.tokens, tk] })}>{tk}</Chip>;
                        })}
                      </span>
                    ),
                  },
                  { key: "min", header: t("admin.pricing.networkMin"), render: (id) => <span className="adm-num"><TextField label={t("admin.pricing.networkMin")} inputMode="numeric" value={rows[id]!.minPoints} onChange={(x) => edit(id, { minPoints: x })} /></span> },
                  {
                    key: "fee",
                    header: t("admin.pricing.networkFee"),
                    render: (id) => (
                      <span className="row" style={{ flexWrap: "nowrap" }}>
                        <span className="adm-num"><TextField label={t("admin.pricing.networkFee")} inputMode="numeric" value={rows[id]!.feeMinor} onChange={(x) => edit(id, { feeMinor: x })} /></span>
                        <span className="muted">{isInt(rows[id]!.feeMinor) ? money(Number(rows[id]!.feeMinor), "USD", locale) : ""}</span>
                      </span>
                    ),
                  },
                ]}
              />
              <p className="muted" style={{ fontSize: 13 }}>{t("admin.pricing.networks.hint")}</p>
              {draft ? <Button size="sm" className="adm-btn" disabled={!ok || save.isPending} onClick={() => save.mutate({ key: "payout.crypto.networks", value: next })}>{t("common.save")}</Button> : null}
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}

const HEAT_KEYS = ["creator.heat_pool.enabled", "creator.heat_pool.share", "creator.heat_pool.gold_share", "creator.heat_pool.min_points", "creator.heat_pool.max_points", "creator.heat_pool.min_score", "creator.heat_pool.weights"] as const;
type HeatValues = {
  "creator.heat_pool.enabled": boolean;
  "creator.heat_pool.share": number;
  "creator.heat_pool.gold_share": number;
  "creator.heat_pool.min_points": number;
  "creator.heat_pool.max_points": number;
  "creator.heat_pool.min_score": number;
  "creator.heat_pool.weights": HeatWeights;
};
const HEAT_NUMBERS = ["creator.heat_pool.min_points", "creator.heat_pool.max_points", "creator.heat_pool.min_score"] as const;

/**
 * Board AdminPayRates "creator share (ad and heat pool)": the share of the platform's monthly fees paid out by heat
 * score, normal and gold, its bounds, the minimum score and the weight of each kind of engagement. Shares are stored
 * as fractions and edited in percent.
 */
function HeatPool() {
  const t = useT();
  const q = useConfigValues<HeatValues>([...HEAT_KEYS]);
  const save = useSaveConfig();
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const pct = (x: number) => String(Math.round(x * 1000) / 10);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.heat")}</h2>
      <p className="adm-hint">{t("admin.pricing.heatHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={6} cols={3} />}>
        {(v) => {
          const initial: Record<string, string> = {
            share: pct(v["creator.heat_pool.share"]),
            gold: pct(v["creator.heat_pool.gold_share"]),
            ...Object.fromEntries(HEAT_NUMBERS.map((k) => [k, String(v[k])])),
            ...Object.fromEntries(HEAT_KINDS.map((k) => [k, String(v["creator.heat_pool.weights"][k] ?? 0)])),
          };
          const d = draft ?? initial;
          const num = (x: string | undefined, max = Infinity) => x !== undefined && x.trim() !== "" && Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= max;
          const valid = num(d.share, 100) && num(d.gold, 100) && HEAT_NUMBERS.every((k) => num(d[k]) && Number.isInteger(Number(d[k]))) && HEAT_KINDS.every((k) => num(d[k]));
          const field = (k: string, label: string) => <span className="adm-num"><TextField label={label} inputMode="text" value={d[k] ?? ""} onChange={(x) => setDraft({ ...d, [k]: x })} /></span>;
          const submit = async () => {
            const next: Array<[string, unknown]> = [
              ["creator.heat_pool.share", Number(d.share) / 100],
              ["creator.heat_pool.gold_share", Number(d.gold) / 100],
              ...HEAT_NUMBERS.map((k): [string, unknown] => [k, Number(d[k])]),
              ["creator.heat_pool.weights", Object.fromEntries(HEAT_KINDS.map((k) => [k, Number(d[k])]))],
            ];
            for (const [key, value] of next) if (JSON.stringify(value) !== JSON.stringify(v[key as keyof HeatValues])) await save.mutateAsync({ key, value });
            setDraft(null);
          };
          return (
            <>
              <div className="row" style={{ gap: 8, marginBottom: 12 }}>
                <span className="grow">{t("admin.pricing.heatEnabled")}</span>
                <Switch label={t("admin.pricing.heatEnabled")} checked={v["creator.heat_pool.enabled"]} disabled={save.isPending} onChange={(on) => save.mutate({ key: "creator.heat_pool.enabled", value: on })} />
              </div>
              <DataTable
                rows={["share"]}
                rowKey={(r) => r}
                columns={[
                  { key: "c", header: t("admin.pricing.category"), render: () => <span className="adm-wrap">{t("admin.pricing.heatShare")}</span> },
                  { key: "all", header: t("admin.pricing.cutAll"), render: () => field("share", `${t("admin.pricing.heatShare")} ${t("admin.pricing.cutAll")}`) },
                  { key: "gold", header: t("admin.pricing.cutGold"), render: () => field("gold", `${t("admin.pricing.heatShare")} ${t("admin.pricing.cutGold")}`) },
                ]}
              />
              <DataTable
                rows={[...HEAT_NUMBERS, ...HEAT_KINDS]}
                rowKey={(k) => k}
                columns={[
                  { key: "rule", header: t("admin.sys.rule"), render: (k) => <span className="adm-wrap">{(HEAT_KINDS as readonly string[]).includes(k) ? t("admin.pricing.heatWeight", { kind: t(`admin.heat.kind.${k as (typeof HEAT_KINDS)[number]}`) }) : t(`admin.pricing.${k as (typeof HEAT_NUMBERS)[number]}`)}</span> },
                  { key: "value", header: t("admin.sys.value"), render: (k) => field(k, k) },
                ]}
              />
              <div className="row" style={{ gap: 8, marginTop: 12 }}>
                <Button disabled={!draft || !valid || save.isPending} onClick={() => void submit()}>{t("common.save")}</Button>
                {draft ? <Button variant="secondary" onClick={() => setDraft(null)}>{t("common.cancel")}</Button> : null}
              </div>
              <ErrorLine error={save.error} />
            </>
          );
        }}
      </QueryView>
    </section>
  );
}
