import { CUT_CATEGORIES, HEAT_KINDS, STABLE_TOKENS, type HeatWeights, validPayoutNetworks, type PayoutNetworks, type CutOverrideView, type Page, type StableToken, type TierEntitlements } from "@app/contracts";
import { ConfirmButton } from "../components/Confirm.tsx";
import { useLocale, useT } from "@app/i18n/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { CutSheet } from "../components/AccountStanding.tsx";
import { tierKey } from "../components/AccountPanel.tsx";
import { SavedMeta } from "../components/SavedMeta.tsx";
import { PageHeader } from "../components/Shell.tsx";
import { Link, useParams } from "react-router";
import { diffValues, type Change } from "../components/ChangeConfirm.tsx";
import { usePageEdit } from "../components/PageSave.tsx";
import { RuleSections, Rules } from "../components/Rules.tsx";
import { PRICE_SECTIONS } from "../components/rule-defs.ts";
import { ErrorLine, PagedView, QueryView, TableSkeleton } from "../components/States.tsx";
import { adminApi } from "../lib/api.ts";
import { usePaged } from "../lib/paged.ts";
import { useCan } from "../lib/session.tsx";
import { useConfigValues } from "../lib/config.ts";
import { money, useShortDate } from "../lib/format.ts";
import { Badge, Button, Chip, Table, TextField, Toggle, IconButton } from "../ui/index.ts";

interface Pack { sku: string; points: number; priceMinor: number; currency: string }
type Tiers = Record<string, Record<string, number | boolean | null>>;
const TIER_FIELDS = new Set<string>(["characterSlots", "storiesPerDay", "autoPostsPerDay", "autoStory", "proactiveComments", "chatPerDay", "monthlyPoints", "editContent", "priority", "monetization", "blueCheck"] satisfies Array<keyof TierEntitlements>);
const isInt = (s: string) => /^\d+$/.test(s.trim());

type TierDraft = Record<string, Record<string, string | boolean>>;
const tierDraftOf = (tiers: Tiers): TierDraft => {
  const fields = [...new Set(Object.values(tiers).flatMap((x) => Object.keys(x)))];
  return Object.fromEntries(Object.keys(tiers).map((k) => [k, Object.fromEntries(fields.map((f) => { const x = tiers[k]![f]; return [f, typeof x === "boolean" ? x : x === null || x === undefined ? "" : String(x)]; }))]));
};

/** Prices, quotas and rates by business area, and cut overrides. Every edit joins the page's one review and save. */
export default function Pricing() {
  const t = useT();
  const config = useCan("config");
  const cuts = useCan("cuts");
  const rules = useParams().tab === "rules";
  const [tierDraft, setTierDraft] = useState<TierDraft | null>(null);
  return (
    <>
      <PageHeader meta={config ? <SavedMeta keys={[...new Set([...PRICE_SECTIONS.flatMap((s) => s.rules.map((r) => r.key)), "points.packs", SLOT_PRICE, "tiers", ...CUT_KEYS, "payout.crypto.networks"])]} /> : undefined} />
      {rules && config ? <Rules /> : config ? (
        <RuleSections
          sections={PRICE_SECTIONS}
          extraKeys={["tiers"]}
          after={(title, v) => {
            if (title === "pricePacks") return <><Packs /><TierQuotas draft={tierDraft} setDraft={setTierDraft} /></>;
            if (title === "priceDrama") return <p className="adm-hint">{t("admin.pricing.dramaNote")} <Link to="/drama">{t("admin.nav.drama")}</Link></p>;
            if (title === "priceCharacters") return <SlotPrice />;
            if (title === "pricePayout") return <><Cuts /><PayoutTiers tiers={v.tiers as Tiers} draft={tierDraft} setDraft={setTierDraft} /><PayoutNetworksEditor />{cuts ? <CutOverrides /> : null}</>;
            return null;
          }}
        />
      ) : null}
    </>
  );
}

type PackRow = { sku: string; points: string; priceMinor: string; currency: string; was: Pack | null; removed: boolean };
const packRows = (packs: Pack[]): PackRow[] => packs.map((p) => ({ sku: p.sku, points: String(p.points), priceMinor: String(p.priceMinor), currency: p.currency, was: p, removed: false }));
const packValid = (r: PackRow) => /^[a-z0-9_]{1,40}$/.test(r.sku) && isInt(r.points) && Number(r.points) > 0 && isInt(r.priceMinor) && Number(r.priceMinor) > 0 && /^[A-Z]{3}$/.test(r.currency);

function Packs() {
  const t = useT();
  const q = useConfigValues<{ "points.packs": Pack[] }>(["points.packs"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.packs")}</h2>
      <p className="adm-hint">{t("admin.pricing.packsHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={3} cols={4} />}>{(v) => <PacksTable stored={v["points.packs"]} />}</QueryView>
    </section>
  );
}

function PacksTable({ stored }: { stored: Pack[] }) {
  const t = useT();
  const locale = useLocale();
  const [draft, setDraft] = useState<PackRow[] | null>(null);
  const rows = draft ?? packRows(stored);
  const edit = (i: number, patch: Partial<PackRow>) => setDraft(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const kept = rows.filter((r) => !r.removed);
  const valid = kept.every(packValid) && new Set(kept.map((r) => r.sku)).size === kept.length;
  const value = kept.map((r) => ({ sku: r.sku, points: Number(r.points), priceMinor: Number(r.priceMinor), currency: r.currency })) satisfies Pack[];
  const before = new Map(stored.map((p) => [p.sku, p]));
  const after = new Map(value.map((p) => [p.sku, p]));
  const sum = (p: Pack) => `${p.points.toLocaleString(locale)} ${t("common.points")}, ${money(p.priceMinor, p.currency, locale)}`;
  const changes: Change[] = valid
    ? [
        ...stored.flatMap((p) => {
          const n = after.get(p.sku);
          const label = t("admin.pricing.packLabel", { sku: p.sku });
          if (!n) return [{ label, from: "", to: sum(p), mark: "removed" as const }];
          return [
            ...(n.points !== p.points ? [{ label: `${label}: ${t("admin.pricing.points")}`, from: String(p.points), to: String(n.points) }] : []),
            ...(n.priceMinor !== p.priceMinor ? [{ label: `${label}: ${t("admin.plan.price")}`, from: money(p.priceMinor, p.currency, locale), to: money(n.priceMinor, n.currency, locale) }] : []),
            ...(n.currency !== p.currency ? [{ label: `${label}: ${t("admin.plan.currency")}`, from: p.currency, to: n.currency }] : []),
          ];
        }),
        ...value.filter((p) => !before.has(p.sku)).map((p) => ({ label: t("admin.pricing.packLabel", { sku: p.sku }), from: "", to: sum(p), mark: "added" as const })),
      ]
    : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: [{ key: "points.packs", value }], invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <>
      <Table
        rows={rows.map((r, i) => ({ ...r, i }))}
        rowKey={(r) => String(r.i)}
        columns={[
          { key: "sku", header: t("admin.pricing.sku"), render: (r) => <span className={r.removed ? "adm-struck" : undefined}><TextField label={t("admin.pricing.sku")} value={r.sku} onChange={(sku) => edit(r.i, { sku: sku.toLowerCase() })} /></span> },
          { key: "points", header: t("admin.pricing.points"), align: "end", render: (r) => <span className={r.removed ? "adm-struck" : undefined}><TextField label={t("admin.pricing.points")} inputMode="numeric" value={r.points} onChange={(points) => edit(r.i, { points })} /></span> },
          { key: "price", header: t("admin.plan.price"), align: "end", render: (r) => <span className={r.removed ? "adm-struck" : undefined}><TextField label={t("admin.plan.price")} inputMode="numeric" value={r.priceMinor} onChange={(priceMinor) => edit(r.i, { priceMinor })} /></span> },
          { key: "shown", header: t("admin.pricing.shown"), align: "end", render: (r) => <span className={r.removed ? "adm-struck" : undefined}>{isInt(r.priceMinor) && /^[A-Z]{3}$/.test(r.currency) ? money(Number(r.priceMinor), r.currency, locale) : "—"}</span> },
          { key: "currency", header: t("admin.plan.currency"), render: (r) => <span className={r.removed ? "adm-struck" : undefined}><TextField label={t("admin.plan.currency")} value={r.currency} onChange={(currency) => edit(r.i, { currency: currency.toUpperCase() })} /></span> },
          {
            key: "x",
            header: t("admin.col.actions"),
            render: (r) => (
              <span className="row">
                {r.removed ? <Badge tone="warning">{t("admin.pricing.willRemove")}</Badge> : r.was === null ? <Badge>{t("admin.change.added")}</Badge> : null}
                <IconButton icon="remove" label={t(r.removed ? "admin.pricing.keepPack" : "admin.remove")} size="sm" onClick={() => setDraft(r.was === null ? rows.filter((_, j) => j !== r.i) : rows.map((x, j) => (j === r.i ? { ...x, removed: !x.removed } : x)))} />
              </span>
            ),
          },
        ]}
      />
      <div className="adm-bar">
        <Button variant="secondary" size="sm" onClick={() => setDraft([...rows, { sku: "", points: "", priceMinor: "", currency: "USD", was: null, removed: false }])}>{t("admin.pricing.addPack")}</Button>
      </div>
    </>
  );
}

const SLOT_PRICE = "character.permanent_slot_price";
type SlotValue = { priceMinor: number; currency: string };

/** Price of a permanent extra Character slot, paid once in money (minor units); points slots are under action prices */
function SlotPrice() {
  const t = useT();
  const q = useConfigValues<{ [SLOT_PRICE]: SlotValue }>([SLOT_PRICE]);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.slotPrice")}</h2>
      <p className="adm-hint">{t("admin.pricing.slotPriceHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={1} cols={3} />}>{(v) => <SlotForm stored={v[SLOT_PRICE]} />}</QueryView>
    </section>
  );
}

function SlotForm({ stored }: { stored: SlotValue }) {
  const t = useT();
  const locale = useLocale();
  const [draft, setDraft] = useState<{ priceMinor: string; currency: string } | null>(null);
  const d = draft ?? { priceMinor: String(stored.priceMinor), currency: stored.currency };
  const valid = isInt(d.priceMinor) && Number(d.priceMinor) > 0 && /^[A-Z]{3}$/.test(d.currency);
  const value = { priceMinor: Number(d.priceMinor), currency: d.currency };
  const changes = valid ? diffValues(stored, value, (path) => `${t("admin.pricing.slotPrice")}: ${path[0] === "priceMinor" ? t("admin.plan.price") : t("admin.plan.currency")}`) : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: [{ key: SLOT_PRICE, value }], invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <div className="adm-bar">
      <span className="adm-num"><TextField label={t("admin.plan.price")} inputMode="numeric" value={d.priceMinor} onChange={(priceMinor) => setDraft({ ...d, priceMinor })} /></span>
      <span className="adm-num"><TextField label={t("admin.plan.currency")} value={d.currency} onChange={(currency) => setDraft({ ...d, currency: currency.toUpperCase() })} /></span>
      <span className="muted">{valid ? money(value.priceMinor, value.currency, locale) : "—"}</span>
    </div>
  );
}

const tierName = (t: ReturnType<typeof useT>) => (path: string[]) => `${t("admin.pricing.tiers")}: ${t(tierKey(Number(path[0])))} / ${TIER_FIELDS.has(path[1]!) ? t(`admin.tier.${path[1] as keyof TierEntitlements}`) : path[1]}`;

/**
 * Entitlements per tier (`tiers`). Fields are read from the stored value so ones added later show up too;
 * a number field left empty is saved as null, which means unlimited where the field allows it (chatPerDay).
 */
function TierQuotas({ draft, setDraft }: { draft: TierDraft | null; setDraft: (d: TierDraft | null) => void }) {
  const t = useT();
  const q = useConfigValues<{ tiers: Tiers }>(["tiers"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.tiers")}</h2>
      <p className="adm-hint">{t("admin.pricing.tiersHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={8} cols={4} />}>{(v) => <TierTable stored={v.tiers} draft={draft} setDraft={setDraft} />}</QueryView>
    </section>
  );
}

function TierTable({ stored, draft, setDraft }: { stored: Tiers; draft: TierDraft | null; setDraft: (d: TierDraft | null) => void }) {
  const t = useT();
  const tiers = Object.keys(stored).sort();
  const fields = [...new Set(tiers.flatMap((k) => Object.keys(stored[k]!)))];
  const isBool = (f: string) => tiers.some((k) => typeof stored[k]![f] === "boolean");
  const d = draft ?? tierDraftOf(stored);
  const edit = (tier: string, f: string, x: string | boolean) => setDraft({ ...d, [tier]: { ...d[tier], [f]: x } });
  const valid = tiers.every((k) => fields.every((f) => isBool(f) || d[k]![f] === "" || isInt(String(d[k]![f]))));
  const value = Object.fromEntries(tiers.map((k) => [k, { ...stored[k], ...Object.fromEntries(fields.map((f) => { const x = d[k]![f]!; return [f, typeof x === "boolean" ? x : x === "" ? null : Number(x)]; })) }]));
  const changes = valid ? diffValues(stored, value, tierName(t)) : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: [{ key: "tiers", value }], invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <Table
      rows={fields}
      rowKey={(f) => f}
      columns={[
        { key: "field", header: t("admin.pricing.field"), render: (f) => (TIER_FIELDS.has(f) ? <span className="adm-wrap">{t(`admin.tier.${f as keyof TierEntitlements}`)}</span> : <span className="adm-mono">{f}</span>) },
        ...tiers.map((k) => ({
          key: k,
          header: t(tierKey(Number(k))),
          align: "end" as const,
          render: (f: string) => {
            const x = d[k]![f];
            return typeof x === "boolean" ? <Toggle label={`${f} ${k}`} checked={x} onChange={(on) => edit(k, f, on)} /> : <TextField label={`${f} ${k}`} inputMode="numeric" value={x ?? ""} onChange={(s) => edit(k, f, s)} />;
          },
        })),
      ]}
    />
  );
}

/** Which tiers may withdraw: the tiers' monetization entitlement, the same draft as the quota table's row */
function PayoutTiers({ tiers, draft, setDraft }: { tiers: Tiers; draft: TierDraft | null; setDraft: (d: TierDraft | null) => void }) {
  const t = useT();
  const d = draft ?? tierDraftOf(tiers);
  return (
    <div className="adm-bar">
      <span>{t("admin.rules.payoutTiers")}</span>
      {Object.keys(tiers).sort().map((k) => (
        <Chip key={k} selected={d[k]!.monetization === true} onClick={() => setDraft({ ...d, [k]: { ...d[k], monetization: d[k]!.monetization !== true } })}>{t(tierKey(Number(k)))}</Chip>
      ))}
    </div>
  );
}

const CUT_KEYS = ["commerce.cuts", "commerce.gold_cuts"] as const;
/** Categories with a platform-wide rate; payout cuts exist only as per-account overrides */
const RATE_CATEGORIES = CUT_CATEGORIES.filter((c) => c !== "payout");

/** Platform cut per category, percent: everyone, and gold check accounts. */
function Cuts() {
  const t = useT();
  const q = useConfigValues<Record<(typeof CUT_KEYS)[number], Record<string, number>>>([...CUT_KEYS]);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.cuts")}</h2>
      <p className="adm-hint">{t("admin.pricing.cutsHint")}</p>
      <QueryView query={q} skeleton={<TableSkeleton rows={3} cols={3} />}>{(v) => <CutTable stored={v} />}</QueryView>
    </section>
  );
}

function CutTable({ stored }: { stored: Record<(typeof CUT_KEYS)[number], Record<string, number>> }) {
  const t = useT();
  const [draft, setDraft] = useState<Record<string, Record<string, string>> | null>(null);
  const d = draft ?? Object.fromEntries(CUT_KEYS.map((k) => [k, Object.fromEntries(RATE_CATEGORIES.map((c) => [c, String(stored[k][c] ?? "")]))]));
  const ok = (x: string) => x.trim() !== "" && Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 100;
  const valid = CUT_KEYS.every((k) => RATE_CATEGORIES.every((c) => ok(d[k]![c]!)));
  const values = CUT_KEYS.map((k) => ({ key: k, value: { ...stored[k], ...Object.fromEntries(RATE_CATEGORIES.map((c) => [c, Number(d[k]![c])])) } }));
  const changes = valid
    ? CUT_KEYS.flatMap((k, i) => diffValues(stored[k], values[i]!.value, (path) => `${t("admin.pricing.cuts")}: ${t(`admin.cut.${path[0] as (typeof RATE_CATEGORIES)[number]}`)} (${t(k === "commerce.cuts" ? "admin.pricing.cutAll" : "admin.pricing.cutGold")})`))
    : [];
  usePageEdit(draft && (changes.length || !valid) ? { changes, edits: values.filter((x, i) => diffValues(stored[CUT_KEYS[i]!], x.value, () => "").length), invalid: !valid, done: () => setDraft(null) } : null);
  return (
    <Table
      rows={[...RATE_CATEGORIES]}
      rowKey={(c) => c}
      columns={[
        { key: "c", header: t("admin.pricing.category"), render: (c) => <span style={{ whiteSpace: "nowrap" }}>{t(`admin.cut.${c}`)}</span> },
        ...CUT_KEYS.map((k) => ({
          key: k,
          header: t(k === "commerce.cuts" ? "admin.pricing.cutAll" : "admin.pricing.cutGold"),
          align: "end" as const,
          render: (c: string) => <TextField label={`${k} ${c}`} inputMode="numeric" value={d[k]![c]!} onChange={(x) => setDraft({ ...d, [k]: { ...d[k], [c]: x } })} />,
        })),
      ]}
    />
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
          <Table
            rows={rows}
            rowKey={(r) => `${r.accountId}:${r.category}`}
            columns={[
              { key: "a", header: t("admin.col.account"), render: (r) => <Link to={`/accounts?id=${r.accountId}`} className="adm-mono">{r.accountId}</Link> },
              { key: "c", header: t("admin.pricing.category"), render: (r) => t(`admin.cut.${r.category}`) },
              { key: "p", header: t("admin.cut.pct"), render: (r) => `${r.pct}%` },
              { key: "n", header: t("admin.note"), render: (r) => r.note ?? "—" },
              { key: "e", header: t("admin.cut.expires"), render: (r) => (r.expiresAt ? (r.expiresAt <= Date.now() ? <Badge>{t("admin.cut.expired")}</Badge> : short(r.expiresAt)) : t("admin.cut.never")) },
              { key: "u", header: t("admin.config.updated"), render: (r) => short(r.updatedAt) },
              { key: "x", header: t("admin.col.actions"), render: (r) => <ConfirmButton iconOnly danger icon="remove" disabled={remove.isPending} label={t("admin.cut.remove")} title={t("admin.confirm.cut.title")} text={t("admin.confirm.cut.text")} onConfirm={() => remove.mutate(r)} /> },
            ]}
          />
        )}
      </PagedView>
      <ErrorLine error={remove.error} />
      <div className="adm-bar">
        <span className="adm-wide"><TextField label={t("admin.cut.accountId")} value={account} onChange={setAccount} /></span>
        <Button variant="secondary" size="sm" disabled={!account.trim()} onClick={() => setAdding(true)}>{t("admin.cut.add")}</Button>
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
  const q = useConfigValues<{ "payout.crypto.networks": PayoutNetworks }>(["payout.crypto.networks"]);
  return (
    <section className="adm-section">
      <h2>{t("admin.pricing.networks")}</h2>
      <QueryView query={q} skeleton={<TableSkeleton rows={4} cols={4} />}>
        {(cfg) => (
          <>
            <NetworkTable stored={cfg["payout.crypto.networks"]} />
            <p className="muted" style={{ fontSize: 13 }}>{t("admin.pricing.networks.hint")}</p>
          </>
        )}
      </QueryView>
    </section>
  );
}

type NetRow = { tokens: StableToken[]; minPoints: string; feeMinor: string };

function NetworkTable({ stored }: { stored: PayoutNetworks }) {
  const t = useT();
  const locale = useLocale();
  const [draft, setDraft] = useState<Record<string, NetRow> | null>(null);
  const rows = draft ?? Object.fromEntries(Object.entries(stored).map(([id, n]) => [id, { tokens: n.tokens, minPoints: String(n.minPoints), feeMinor: String(n.feeMinor) }]));
  const next = Object.fromEntries(Object.entries(stored).map(([id, n]) => [id, { ...n, tokens: rows[id]!.tokens, minPoints: Number(rows[id]!.minPoints), feeMinor: Number(rows[id]!.feeMinor) }]));
  const ok = Object.values(rows).every((r) => isInt(r.minPoints) && isInt(r.feeMinor)) && validPayoutNetworks(next);
  const edit = (id: string, patch: Partial<NetRow>) => setDraft({ ...rows, [id]: { ...rows[id]!, ...patch } });
  const view = (x: unknown) => Object.fromEntries(Object.entries(x as PayoutNetworks).map(([id, n]) => [id, { tokens: [...n.tokens].sort().join(", ") || "-", minPoints: n.minPoints, feeMinor: n.feeMinor }]));
  const fieldName: Record<string, string> = { tokens: t("admin.pricing.tokens"), minPoints: t("admin.pricing.networkMin"), feeMinor: t("admin.pricing.networkFee") };
  const changes = ok ? diffValues(view(stored), view(next), (path) => `${t("admin.pricing.networks")}: ${stored[path[0]!]?.name ?? path[0]} / ${fieldName[path[1]!] ?? path[1]}`) : [];
  usePageEdit(draft && (changes.length || !ok) ? { changes, edits: [{ key: "payout.crypto.networks", value: next }], invalid: !ok, done: () => setDraft(null) } : null);
  return (
    <Table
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
        { key: "min", header: t("admin.pricing.networkMin"), align: "end", render: (id) => <span className="adm-num"><TextField label={t("admin.pricing.networkMin")} inputMode="numeric" value={rows[id]!.minPoints} onChange={(x) => edit(id, { minPoints: x })} /></span> },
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
  );
}
